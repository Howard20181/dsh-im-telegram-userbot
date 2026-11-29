"""The Telethon side of the daemon: one user session, serialized connection, rate-limited operations.

Ported from tgmcfbot (`app/userbot.py`, `app/rate_limiter.py`, `app/media.py`):

- one `TelegramClient` behind an `asyncio.Lock`, so concurrent requests cannot open
  a second connection or race a reconnect;
- `flood_sleep_threshold = 0`, so a `FLOOD_WAIT` surfaces as `FloodWaitError` and is
  backed off here instead of sleeping inside Telethon where no caller can see it;
- every mutating call waits on a per-chat and a global token bucket, and a FloodWait
  doubles the chat's cooldown before the retry;
- `can_delete` is cached per chat because the history scanner asks once per batch.

The daemon keeps platform semantics: chat ids are Telegram's marked ids (supergroups
and channels are negative), messages are described with their entities and media
metadata, and nothing here knows about Satori elements.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, AsyncIterator

from telethon import TelegramClient, events
from telethon.errors import FloodWaitError, RPCError
from telethon.tl import functions, types

from .config import Settings
from .errors import ApiError, bad_request, flood_wait, forbidden, not_found, unavailable
from .events import EventBuffer
from .rate_limiter import RateLimiter

log = logging.getLogger(__name__)

#: A single Telegram text message holds at most 4096 UTF-16 code units; stay clear of the boundary.
TEXT_LIMIT = 4000
#: Caption limit of a media message.
CAPTION_LIMIT = 1000
#: Permission-check cache lifetime, as in tgmcfbot.
PERMISSION_TTL = 60.0
#: Attempts per operation when Telegram answers with a FloodWait.
FLOOD_ATTEMPTS = 3

ENTITY_CLASSES: dict[str, str] = {
    'MessageEntityBold': 'bold',
    'MessageEntityItalic': 'italic',
    'MessageEntityUnderline': 'underline',
    'MessageEntityStrike': 'strike',
    'MessageEntityCode': 'code',
    'MessageEntityPre': 'pre',
    'MessageEntitySpoiler': 'spoiler',
    'MessageEntityBlockquote': 'blockquote',
    'MessageEntityMention': 'mention',
    'MessageEntityMentionName': 'text_mention',
    'MessageEntityHashtag': 'hashtag',
    'MessageEntityBotCommand': 'bot_command',
    'MessageEntityUrl': 'url',
    'MessageEntityTextUrl': 'text_link',
    'MessageEntityEmail': 'email',
    'MessageEntityPhone': 'phone',
    'MessageEntityCashtag': 'cashtag',
    'MessageEntityCustomEmoji': 'custom_emoji',
}


def _display_name(entity: Any) -> str:
    """Best display name of a user, chat or channel; empty when the entity names nobody."""
    if entity is None:
        return ''
    title = getattr(entity, 'title', None)
    if title:
        return str(title)
    parts = [getattr(entity, 'first_name', '') or '', getattr(entity, 'last_name', '') or '']
    return ' '.join(part for part in parts if part).strip()


class UserbotService:
    """One authorized user session plus the operations the adapter needs."""

    def __init__(self, settings: Settings, buffer: EventBuffer) -> None:
        self.settings = settings
        self.buffer = buffer
        self.limiter = RateLimiter(settings.per_chat_rate, settings.global_rate)
        self.read_limiter = RateLimiter(settings.read_per_chat_rate, settings.read_global_rate)
        self._client: TelegramClient | None = None
        self._me: Any = None
        self._error = ''
        self._lock = asyncio.Lock()
        self._handlers_installed = False
        self._peers: dict[int, Any] = {}
        self._permissions: dict[int, tuple[bool, float]] = {}

    # -- lifecycle -------------------------------------------------------------------------------------------

    @property
    def self_id(self) -> int:
        """Numeric id of the authorized account, or 0 before the connection is up."""
        return int(getattr(self._me, 'id', 0) or 0)

    def status(self) -> dict[str, Any]:
        """Connection snapshot; `error` carries the reason the session is unusable."""
        client = self._client
        connected = bool(client is not None and client.is_connected())
        me = self._me if connected else None
        return {
            'configured': True,
            'connected': connected,
            'authorized': me is not None,
            'me': self._describe_self(me) if me is not None else None,
            'cursor': self.buffer.cursor,
            'error': self._error if me is None else '',
        }

    async def connect(self) -> dict[str, Any]:
        """Open the session once and stay connected; returns the status snapshot.

        An unauthorized session is a normal state, not an error: the daemon keeps the
        connection (the login endpoints need it) and reports `authorized: false`.

        Raises:
            ApiError: Telegram could not be reached, or the stored session is unusable.
        """
        async with self._lock:
            client = self._client
            if client is not None and client.is_connected():
                if self._me is not None:
                    return self.status()
                # Connected but unauthorized: keep the client, which the login endpoints use.
                me = await client.get_me()
                if me is None:
                    return self.status()
                self._adopt(client, me)
                return self.status()
            if client is not None:
                await self._disconnect(client)
                self._client = None
                self._me = None
            client = self._new_client()
            try:
                await client.connect()
                me = await client.get_me()
            except Exception as error:  # noqa: BLE001 - the reason is reported to the operator
                self._error = f'连接失败：{type(error).__name__}'
                await self._disconnect(client)
                raise unavailable(self._error) from error
            if me is None:
                self._error = '会话未登录：在 DSH 的插件页或 scripts/login.py 完成登录'
                self._client = client
                self._me = None
                log.warning('用户会话未登录：%s', self.settings.session)
                return self.status()
            self._adopt(client, me)
            return self.status()

    def _adopt(self, client: TelegramClient, me: Any) -> None:
        """Make one authorized client the live session; startup and login completion share this."""
        self._client = client
        self._me = me
        self._error = ''
        self._peers.clear()
        self._permissions.clear()
        self._install_handlers(client)
        log.info('userbot 已连接 id=%s username=%s', me.id, getattr(me, 'username', None) or '-')

    def _new_client(self) -> TelegramClient:
        """A client for the configured session and credentials, with FloodWait surfaced."""
        client = TelegramClient(
            str(self.settings.session),
            self.settings.api_id,
            self.settings.api_hash,
            catch_up=self.settings.catch_up,
            connection_retries=None,
            retry_delay=5,
        )
        # FloodWait must reach `_call`, which owns the backoff and the cooldown.
        client.flood_sleep_threshold = 0
        return client

    async def login_client(self) -> TelegramClient:
        """A connected client for the login conversation, authorized or not."""
        client = self._client
        if client is not None and client.is_connected():
            return client
        client = self._new_client()
        try:
            await client.connect()
        except Exception as error:  # noqa: BLE001 - the page reports the platform's reason
            raise unavailable(f'连接 Telegram 失败：{type(error).__name__}') from error
        self._client = client
        return client

    def adopt_login(self, client: TelegramClient, me: Any) -> None:
        """Make the client authorized by the login conversation the live session."""
        self._adopt(client, me)

    async def close(self) -> None:
        """Disconnect and drop the client."""
        async with self._lock:
            client = self._client
            self._client = None
            self._me = None
            if client is not None:
                await self._disconnect(client)

    @staticmethod
    async def _disconnect(client: TelegramClient) -> None:
        try:
            await client.disconnect()
        except Exception as error:  # noqa: BLE001 - teardown must not mask the original failure
            log.debug('关闭用户会话连接失败: %s', error)

    async def _client_or_raise(self) -> TelegramClient:
        client = self._client
        if client is None or not client.is_connected() or self._me is None:
            await self.connect()
            client = self._client
        if client is None:
            raise unavailable('用户会话未连接')
        return client

    # -- updates ---------------------------------------------------------------------------------------------

    def _install_handlers(self, client: TelegramClient) -> None:
        if self._handlers_installed:
            return
        client.add_event_handler(self._on_message, events.NewMessage(incoming=True))
        client.add_event_handler(self._on_edit, events.MessageEdited(incoming=True))
        client.add_event_handler(self._on_delete, events.MessageDeleted)
        self._handlers_installed = True

    async def _on_message(self, event: events.NewMessage.Event) -> None:
        try:
            await self.buffer.publish({'type': 'message', 'message': self.describe(event.message)})
        except Exception as error:  # noqa: BLE001 - one bad update must not stop the stream
            log.warning('投递入站消息失败: %s', error)

    async def _on_edit(self, event: events.MessageEdited.Event) -> None:
        try:
            await self.buffer.publish({'type': 'edit', 'message': self.describe(event.message)})
        except Exception as error:  # noqa: BLE001
            log.warning('投递编辑事件失败: %s', error)

    async def _on_delete(self, event: events.MessageDeleted.Event) -> None:
        try:
            chat_id = event.chat_id
            if chat_id is None:
                return
            await self.buffer.publish({
                'type': 'delete',
                'chat': {'id': int(chat_id)},
                'messageIds': [int(message_id) for message_id in event.deleted_ids],
            })
        except Exception as error:  # noqa: BLE001
            log.warning('投递删除事件失败: %s', error)

    # -- description -----------------------------------------------------------------------------------------

    def _describe_self(self, me: Any) -> dict[str, Any]:
        return {
            'id': int(getattr(me, 'id', 0) or 0),
            'username': getattr(me, 'username', None) or '',
            'firstName': getattr(me, 'first_name', None) or '',
            'lastName': getattr(me, 'last_name', None) or '',
            'name': _display_name(me),
        }

    def describe(self, message: Any) -> dict[str, Any]:
        """Platform-faithful JSON of one message: ids, sender, text, entities, thread and media."""
        chat_id = int(message.chat_id)
        chat = message.chat
        described: dict[str, Any] = {
            'id': int(message.id),
            'date': int(message.date.timestamp() * 1000) if message.date is not None else int(time.time() * 1000),
            'chat': {
                'id': chat_id,
                'kind': self._chat_kind(message),
                'title': _display_name(chat) or self._sender_name(message),
            },
            'sender': self._describe_sender(message),
            'text': message.message or '',
            'entities': self._describe_entities(message),
            'media': self._describe_media(message),
        }
        reply_id = self._reply_id(message)
        if reply_id is not None:
            described['replyToId'] = reply_id
        thread_id = self._thread_id(message)
        if thread_id is not None:
            described['threadId'] = thread_id
        if getattr(message, 'post', False):
            described['post'] = True
        return described

    @staticmethod
    def _chat_kind(message: Any) -> str:
        if message.is_private:
            return 'user'
        if message.is_channel:
            return 'channel'
        return 'group'

    def _sender_name(self, message: Any) -> str:
        return _display_name(message.sender) or str(message.sender_id or '')

    def _describe_sender(self, message: Any) -> dict[str, Any]:
        sender = message.sender
        sender_id = int(message.sender_id or 0)
        if sender is None and getattr(message, 'post', False):
            # A channel post names no sender: the channel itself is the author.
            return {
                'id': int(message.chat_id),
                'name': _display_name(message.chat) or str(message.chat_id),
                'username': getattr(message.chat, 'username', None) or '',
                'isBot': False,
            }
        if sender is not None:
            sender_id = int(getattr(sender, 'id', sender_id) or sender_id)
        return {
            'id': sender_id,
            'name': _display_name(sender) or (getattr(message, 'post_author', None) or '') or str(sender_id),
            'username': getattr(sender, 'username', None) or '',
            'isBot': bool(getattr(sender, 'bot', False)),
        }

    @staticmethod
    def _describe_entities(message: Any) -> list[dict[str, Any]]:
        described: list[dict[str, Any]] = []
        for entity in message.entities or ():
            kind = ENTITY_CLASSES.get(type(entity).__name__)
            if kind is None:
                continue
            item: dict[str, Any] = {'type': kind, 'offset': entity.offset, 'length': entity.length}
            user_id = getattr(entity, 'user_id', None)
            if user_id is not None:
                item['userId'] = int(user_id)
            url = getattr(entity, 'url', None)
            if url:
                item['url'] = str(url)
            language = getattr(entity, 'language', None)
            if language:
                item['language'] = str(language)
            described.append(item)
        return described

    @staticmethod
    def _describe_media(message: Any) -> dict[str, Any] | None:
        if message.media is None:
            return None
        file = getattr(message, 'file', None)
        if message.photo is not None:
            kind = 'photo'
        elif message.sticker is not None:
            kind = 'sticker'
        elif message.gif is not None:
            kind = 'animation'
        elif message.video_note is not None:
            kind = 'video_note'
        elif message.video is not None:
            kind = 'video'
        elif message.voice is not None:
            kind = 'voice'
        elif message.audio is not None:
            kind = 'audio'
        elif message.document is not None:
            kind = 'document'
        else:
            return None
        media: dict[str, Any] = {'kind': kind}
        if file is not None:
            for key, value in (
                ('name', getattr(file, 'name', None)),
                ('mime', getattr(file, 'mime_type', None)),
                ('size', getattr(file, 'size', None)),
                ('width', getattr(file, 'width', None)),
                ('height', getattr(file, 'height', None)),
                ('duration', getattr(file, 'duration', None)),
            ):
                if value:
                    media[key] = value
        return media

    @staticmethod
    def _reply_id(message: Any) -> int | None:
        header = message.reply_to
        if header is None:
            return None
        reply_id = getattr(header, 'reply_to_msg_id', None)
        return int(reply_id) if reply_id else None

    @staticmethod
    def _thread_id(message: Any) -> int | None:
        header = message.reply_to
        if header is None:
            return None
        top = getattr(header, 'reply_to_top_id', None)
        if top:
            return int(top)
        if getattr(header, 'forum_topic', False):
            reply_id = getattr(header, 'reply_to_msg_id', None)
            return int(reply_id) if reply_id else None
        return None

    # -- addressing ------------------------------------------------------------------------------------------

    async def _entity(self, chat_id: int) -> Any:
        """Resolve a marked chat id to a Telethon entity, cached per process."""
        cached = self._peers.get(chat_id)
        if cached is not None:
            return cached
        client = await self._client_or_raise()
        try:
            entity = await client.get_input_entity(chat_id)
        except (ValueError, TypeError) as error:
            raise bad_request(f'无法解析会话 {chat_id}：{error}') from error
        except RPCError as error:
            raise self._map_rpc(error, chat_id) from error
        self._peers[chat_id] = entity
        return entity

    @staticmethod
    def _map_rpc(error: RPCError, chat_id: int | None = None) -> ApiError:
        """Translate a Telethon RPC error into the daemon's error codes."""
        if isinstance(error, FloodWaitError):
            return flood_wait(int(getattr(error, 'seconds', 1) or 1))
        name = type(error).__name__
        if name in ('ChannelPrivateError', 'ChatAdminRequiredError', 'ChatWriteForbiddenError', 'UserBannedInChannelError'):
            return forbidden(f'{name}：{chat_id}')
        if name in ('MessageIdInvalidError', 'MessageDeleteForbiddenError'):
            return forbidden(f'{name}：{error}')
        if name in ('UsernameNotOccupiedError', 'UsernameInvalidError', 'PeerIdInvalidError'):
            return not_found(f'{name}：{chat_id}')
        return ApiError(502, 'platform_error', f'{name}：{error}')

    # -- operations -------------------------------------------------------------------------------------------

    async def _call(self, chat_id: int, limiter: RateLimiter, operation: Any) -> Any:
        """Run one platform call under the limiter, backing off on FloodWait."""
        for attempt in range(FLOOD_ATTEMPTS):
            await limiter.wait(chat_id)
            try:
                return await operation()
            except FloodWaitError as error:
                seconds = max(int(getattr(error, 'seconds', 0) or 0), 1)
                limiter.mark_429(chat_id, seconds)
                if attempt + 1 >= FLOOD_ATTEMPTS:
                    log.warning('chat=%s 连续触发 FloodWait %ss，放弃', chat_id, seconds)
                    raise self._map_rpc(error, chat_id) from error
                log.warning('chat=%s 触发 FloodWait %ss，第 %d 次重试', chat_id, seconds, attempt + 1)
                await asyncio.sleep(seconds)
            except RPCError as error:
                raise self._map_rpc(error, chat_id) from error
        raise unavailable('操作重试后仍未成功')

    async def send(
        self,
        chat_id: int,
        *,
        text: str = '',
        html: str = '',
        reply_to: int | None = None,
        thread_id: int | None = None,
        silent: bool = False,
        media_path: str | None = None,
        media_kind: str = 'document',
        link_preview: bool = True,
    ) -> dict[str, Any]:
        """Send text and/or one uploaded file as the account; long text is split into parts.

        `html` is what Telegram parses (`parse_mode: 'html'`) and `text` is the plain fallback
        the adapter sends alongside it: when the server refuses the markup, the message still
        goes out readable instead of showing tags.
        """
        entity = await self._entity(chat_id)
        client = await self._client_or_raise()
        reply = self._reply_target(reply_to, thread_id)
        message_ids: list[int] = []
        if media_path is not None:
            caption_html = html or ''
            caption_text = text or ''
            if len(caption_html or caption_text) > CAPTION_LIMIT:
                # A caption cannot carry a long body: publish the text first, then the file.
                for part_html, part_text in self._split_pair(caption_html, caption_text):
                    message = await self._send_text(
                        client, chat_id, entity, part_html, part_text, reply if not message_ids else None, silent,
                    )
                    message_ids.append(int(message.id))
                caption_html = caption_text = ''
            message = await self._call(
                chat_id,
                self.limiter,
                lambda: client.send_file(
                    entity,
                    media_path,
                    caption=(caption_html or caption_text) or None,
                    parse_mode='html' if caption_html else None,
                    reply_to=None if message_ids else reply,
                    silent=silent,
                    force_document=media_kind not in ('photo', 'video', 'animation'),
                ),
            )
            message_ids.append(int(message.id))
        else:
            for index, (part_html, part_text) in enumerate(self._split_pair(html, text)):
                message = await self._send_text(
                    client,
                    chat_id,
                    entity,
                    part_html,
                    part_text,
                    reply if index == 0 else None,
                    silent,
                    link_preview,
                )
                message_ids.append(int(message.id))
        return {
            'chatId': chat_id,
            'messageId': message_ids[-1],
            'messageIds': message_ids,
            'date': int(time.time() * 1000),
        }

    async def _send_text(
        self,
        client: TelegramClient,
        chat_id: int,
        entity: Any,
        html: str,
        text: str,
        reply: Any,
        silent: bool,
        link_preview: bool = True,
    ) -> Any:
        body = html or text
        kwargs: dict[str, Any] = {
            'parse_mode': 'html' if html else None,
            'reply_to': reply,
            'silent': silent,
        }
        if not link_preview:
            kwargs['link_preview'] = False
        try:
            return await self._call(
                chat_id,
                self.limiter,
                lambda: client.send_message(entity, body, **kwargs),
            )
        except ApiError as error:
            # Telegram's HTML parser is strict; a body it refuses still goes out as plain text.
            if error.status != 502 or not html:
                raise
            log.warning('HTML 解析失败，回退纯文本发送：%s', error.message)
            kwargs['parse_mode'] = None
            plain = text or html
            return await self._call(chat_id, self.limiter, lambda: client.send_message(entity, plain, **kwargs))

    @staticmethod
    def _reply_target(reply_to: int | None, thread_id: int | None) -> Any:
        """Topic placement plus optional quote, as Telethon expects it."""
        if thread_id and reply_to and thread_id != reply_to:
            return types.InputReplyToMessage(reply_to_msg_id=reply_to, top_msg_id=thread_id)
        if thread_id and thread_id != reply_to:
            return types.InputReplyToMessage(top_msg_id=thread_id)
        return reply_to

    @staticmethod
    def _split(text: str, limit: int) -> list[str]:
        """Split text on line boundaries into parts no longer than `limit` characters."""
        if len(text) <= limit:
            return [text]
        parts: list[str] = []
        remaining = text
        while len(remaining) > limit:
            cut = remaining.rfind('\n', 0, limit)
            if cut <= 0:
                cut = limit
            parts.append(remaining[:cut])
            remaining = remaining[cut:].lstrip('\n')
        if remaining:
            parts.append(remaining)
        return parts

    def _split_pair(self, html: str, text: str) -> list[tuple[str, str]]:
        """Split a markup body together with its plain fallback.

        A body that fits is sent as is. A body that does not fit cannot be cut without
        possibly breaking a tag, so its plain text is split and the markup is dropped.
        """
        if len(html or text) <= TEXT_LIMIT:
            return [(html, text)]
        if not html:
            return [('', part) for part in self._split(text, TEXT_LIMIT)]
        return [('', part) for part in self._split(text or html, TEXT_LIMIT)]

    async def delete(self, chat_id: int, message_ids: list[int]) -> dict[str, Any]:
        """Revoke messages for everyone (own ones and, as an administrator, others')."""
        if not message_ids:
            return {'deleted': 0}
        entity = await self._entity(chat_id)
        client = await self._client_or_raise()

        async def operation() -> Any:
            return await client.delete_messages(entity, [int(message_id) for message_id in message_ids], revoke=True)

        result = await self._call(chat_id, self.limiter, operation)
        return {'deleted': self._affected(result, len(message_ids))}

    @staticmethod
    def _affected(result: Any, fallback: int) -> int:
        """Count of messages Telegram reported as affected, across the single and batched answers."""
        if isinstance(result, list):
            total = 0
            for item in result:
                total += int(getattr(item, 'pts_count', 0) or 0)
            return total or fallback
        count = int(getattr(result, 'pts_count', 0) or 0)
        return count or fallback

    async def history(
        self,
        chat_id: int,
        *,
        limit: int = 50,
        before_id: int | None = None,
        after_id: int | None = None,
    ) -> dict[str, Any]:
        """One page of chat history, oldest first when `after_id` is given."""
        entity = await self._entity(chat_id)
        client = await self._client_or_raise()

        async def operation() -> list[dict[str, Any]]:
            kwargs: dict[str, Any] = {'limit': limit}
            if before_id:
                kwargs['max_id'] = before_id
            if after_id:
                kwargs['min_id'] = after_id
                kwargs['reverse'] = True
            messages = [message async for message in client.iter_messages(entity, **kwargs) if message is not None]
            messages.sort(key=lambda item: item.id)
            return [self.describe(message) for message in messages]

        described = await self._call(chat_id, self.read_limiter, operation)
        return {'messages': described, 'hasMore': len(described) >= limit}

    async def members(self, chat_id: int, *, limit: int = 200, offset: int = 0) -> dict[str, Any]:
        """One page of chat members with the ids a mention addresses.

        Channels page through `channels.getParticipants`, which is the only route that
        takes an offset in Telethon 1.46; a basic group has no such route, so its list
        is fetched up to `offset + limit` and sliced.
        """
        entity = await self._entity(chat_id)
        client = await self._client_or_raise()

        if isinstance(entity, types.InputPeerChannel):
            async def operation() -> Any:
                return await client(functions.channels.GetParticipantsRequest(
                    channel=entity,
                    filter=types.ChannelParticipantsRecent(),
                    offset=offset,
                    limit=limit,
                    hash=0,
                ))

            result = await self._call(chat_id, self.read_limiter, operation)
            users = {int(user.id): user for user in getattr(result, 'users', ()) or ()}
            members = [
                self._describe_user(users[int(participant.user_id)])
                for participant in getattr(result, 'participants', ()) or ()
                if getattr(participant, 'user_id', None) is not None and int(participant.user_id) in users
            ]
            total = int(getattr(result, 'count', 0) or 0)
            next_offset = offset + len(members)
            return {
                'members': members,
                'total': total,
                'next': next_offset if total and next_offset < total else None,
            }

        async def operation() -> Any:
            return await client.get_participants(entity, limit=offset + limit)

        listed = list(await self._call(chat_id, self.read_limiter, operation))[offset:offset + limit]
        members = [self._describe_user(user) for user in listed]
        total = offset + len(members)
        return {'members': members, 'total': total, 'next': None}

    @staticmethod
    def _describe_user(user: Any) -> dict[str, Any]:
        """Member record: the id a mention addresses, the display name and the bot flag."""
        return {
            'id': int(user.id),
            'name': _display_name(user) or str(user.id),
            'username': getattr(user, 'username', None) or '',
            'isBot': bool(getattr(user, 'bot', False)),
        }

    async def media_info(self, chat_id: int, message_id: int) -> dict[str, Any]:
        """Metadata of one message's media, without downloading it."""
        message = await self._message(chat_id, message_id)
        media = self._describe_media(message)
        if media is None:
            raise not_found(f'消息 {message_id} 没有媒体')
        return media

    async def describe_one(self, chat_id: int, message_id: int) -> dict[str, Any]:
        """One message, described exactly like the messages of the event stream."""
        return self.describe(await self._message(chat_id, message_id))

    async def iter_media(self, chat_id: int, message_id: int) -> AsyncIterator[bytes]:
        """Stream one message's media bytes."""
        message = await self._message(chat_id, message_id)
        if message.media is None:
            raise not_found(f'消息 {message_id} 没有媒体')
        client = await self._client_or_raise()
        async for chunk in client.iter_download(message.media):
            yield chunk

    async def _message(self, chat_id: int, message_id: int) -> Any:
        entity = await self._entity(chat_id)
        client = await self._client_or_raise()

        async def operation() -> Any:
            return await client.get_messages(entity, ids=message_id)

        message = await self._call(chat_id, self.read_limiter, operation)
        if message is None:
            raise not_found(f'找不到消息 {message_id}')
        return message

    async def can_delete(self, chat_id: int, *, force: bool = False) -> bool:
        """Whether the account may delete other people's messages in this chat (cached)."""
        now = time.monotonic()
        if not force:
            cached = self._permissions.get(chat_id)
            if cached is not None and now - cached[1] < PERMISSION_TTL:
                return cached[0]
        allowed = False
        try:
            client = await self._client_or_raise()
            entity = await self._entity(chat_id)
            me = self._me if self._me is not None else await client.get_me()
            permissions = await client.get_permissions(entity, me)
            allowed = bool(
                getattr(permissions, 'is_creator', False)
                or (getattr(permissions, 'is_admin', False) and getattr(permissions, 'delete_messages', False)),
            )
        except ApiError:
            raise
        except Exception as error:  # noqa: BLE001 - a failed probe answers "no", never a 500
            log.warning('检查删除权限失败 chat=%s: %s', chat_id, error)
            allowed = False
        self._permissions[chat_id] = (allowed, time.monotonic())
        return allowed
