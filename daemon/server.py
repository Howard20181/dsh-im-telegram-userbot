"""HTTP surface of the daemon: the only channel between the Node adapter and Telethon.

Chosen over pipes because the DSH host's sandbox denies a parent's piped stdio to a
child (documented in `~/.dsh/im/tg-presence/README.md`), while a loopback socket works.
The server binds `127.0.0.1` and requires the token the adapter generated, so another
local process cannot drive the account.

Endpoints (all JSON unless noted, all bearer-authenticated):

- `GET  /v1/health`                     → `{ok, status}`; cheap liveness plus session snapshot
- `GET  /v1/events?after=&timeoutMs=`    → `{cursor, events, gap}` long-poll
- `POST /v1/send`                       → `{chatId, messageId, messageIds, date}`
- `POST /v1/delete`                     → `{deleted}`
- `GET  /v1/messages?chatId=&limit=&beforeId=&afterId=` → `{messages, hasMore}`
- `GET  /v1/members?chatId=&limit=&offset=` → `{members, total, next}`
- `GET  /v1/permissions?chatId=`         → `{canDelete}`
- `GET  /v1/media?chatId=&messageId=`    → bytes with content type
- `POST /v1/upload`                      → `{token, name, mime, size}` (multipart field `file`)
- `POST /v1/shutdown`                    → `{ok}` then the process exits
"""

from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import time
import uuid
from pathlib import Path
from typing import Any

from aiohttp import web

from .config import Settings
from .errors import ApiError, bad_request, not_found
from .events import EventBuffer
from .userbot import UserbotService

log = logging.getLogger(__name__)

#: Longest a single `/v1/events` request may block; keeps proxies and shutdown responsive.
MAX_POLL_MS = 60_000
#: Largest JSON body accepted for send/delete requests.
MAX_JSON_BYTES = 1 << 20


class Daemon:
    """The HTTP application plus the process state it owns."""

    def __init__(self, settings: Settings, service: UserbotService, buffer: EventBuffer) -> None:
        self.settings = settings
        self.service = service
        self.buffer = buffer
        self.stop_event = asyncio.Event()
        self.started_at = time.monotonic()
        self._uploads: dict[str, Path] = {}

    # -- middleware ------------------------------------------------------------------------------------------

    @web.middleware
    async def _guard(self, request: web.Request, handler: Any) -> web.StreamResponse:
        """Authenticate, then render every `ApiError` as its JSON body."""
        if request.headers.get('Authorization', '') != f'Bearer {self.settings.token}':
            return web.json_response({'code': 'unauthorized', 'message': 'missing or wrong bearer token'}, status=401)
        try:
            return await handler(request)
        except ApiError as error:
            return web.json_response(error.to_json(), status=error.status)
        except asyncio.CancelledError:
            raise
        except (asyncio.TimeoutError, TimeoutError):
            return web.json_response({'code': 'timeout', 'message': 'platform request timed out'}, status=504)
        except Exception as error:  # noqa: BLE001 - the adapter needs a code, not a stack trace
            log.exception('处理请求失败 %s %s', request.method, request.path)
            return web.json_response({'code': 'internal_error', 'message': str(error)}, status=500)

    def app(self) -> web.Application:
        """Build the aiohttp application."""
        app = web.Application(middlewares=[self._guard], client_max_size=MAX_JSON_BYTES)
        app.add_routes([
            web.get('/v1/health', self.health),
            web.get('/v1/events', self.events),
            web.post('/v1/send', self.send),
            web.post('/v1/delete', self.delete),
            web.get('/v1/messages', self.messages),
            web.get('/v1/message', self.message),
            web.get('/v1/members', self.members),
            web.get('/v1/permissions', self.permissions),
            web.get('/v1/media', self.media),
            web.post('/v1/upload', self.upload),
            web.post('/v1/shutdown', self.shutdown),
        ])
        return app

    # -- handlers --------------------------------------------------------------------------------------------

    async def health(self, request: web.Request) -> web.StreamResponse:
        """Liveness plus the session snapshot the adapter logs at connect time."""
        return web.json_response({'ok': True, 'status': self.service.status()})

    async def events(self, request: web.Request) -> web.StreamResponse:
        """Long-poll the event ring after `after`."""
        after = _int_query(request, 'after', 0)
        timeout_ms = min(max(_int_query(request, 'timeoutMs', 25_000), 0), MAX_POLL_MS)
        if timeout_ms == 0:
            found, cursor, gap = self.buffer.since(after)
        else:
            found, cursor, gap = await self.buffer.wait(after, timeout_ms / 1000)
        return web.json_response({'cursor': cursor, 'events': found, 'gap': gap})

    async def send(self, request: web.Request) -> web.StreamResponse:
        """Publish one message as the account."""
        body = await _json(request)
        chat_id = _required_int(body, 'chatId')
        media_token = body.get('mediaToken')
        media_path = None
        media_kind = str(body.get('mediaKind') or 'document')
        if media_token is not None:
            media_path = self._upload_path(str(media_token))
        result = await self.service.send(
                chat_id,
                text=str(body.get('text') or ''),
                html=str(body.get('html') or ''),
                reply_to=_optional_int(body, 'replyTo'),
                thread_id=_optional_int(body, 'threadId'),
                silent=bool(body.get('silent')),
                media_path=str(media_path) if media_path is not None else None,
                media_kind=media_kind,
                link_preview=body.get('linkPreview') is not False,
        )
        return web.json_response(result)

    async def delete(self, request: web.Request) -> web.StreamResponse:
        """Revoke messages for everyone."""
        body = await _json(request)
        chat_id = _required_int(body, 'chatId')
        ids = [_int_value(value, 'ids') for value in body.get('messageIds') or ()]
        if not ids:
            raise bad_request('messageIds must list at least one id')
        return web.json_response(await self.service.delete(chat_id, ids))

    async def messages(self, request: web.Request) -> web.StreamResponse:
        """One page of platform history."""
        chat_id = _int_query(request, 'chatId', None)
        if chat_id is None:
            raise bad_request('chatId is required')
        limit = min(max(_int_query(request, 'limit', 50), 1), 200)
        page = await self.service.history(
            chat_id,
            limit=limit,
            before_id=_optional_int_query(request, 'beforeId'),
            after_id=_optional_int_query(request, 'afterId'),
        )
        return web.json_response(page)

    async def members(self, request: web.Request) -> web.StreamResponse:
        """One page of chat members."""
        chat_id = _int_query(request, 'chatId', None)
        if chat_id is None:
            raise bad_request('chatId is required')
        limit = min(max(_int_query(request, 'limit', 200), 1), 1000)
        offset = max(_int_query(request, 'offset', 0), 0)
        return web.json_response(await self.service.members(chat_id, limit=limit, offset=offset))

    async def message(self, request: web.Request) -> web.StreamResponse:
        """One platform message, described like an event."""
        chat_id = _int_query(request, 'chatId', None)
        message_id = _int_query(request, 'messageId', None)
        if chat_id is None or message_id is None:
            raise bad_request('chatId and messageId are required')
        return web.json_response({'message': await self.service.describe_one(chat_id, message_id)})

    async def permissions(self, request: web.Request) -> web.StreamResponse:
        """Whether the account may delete other people's messages here."""
        chat_id = _int_query(request, 'chatId', None)
        if chat_id is None:
            raise bad_request('chatId is required')
        force = request.query.get('force') == '1'
        return web.json_response({'canDelete': await self.service.can_delete(chat_id, force=force)})

    async def media(self, request: web.Request) -> web.StreamResponse:
        """Stream one message's media bytes."""
        chat_id = _int_query(request, 'chatId', None)
        message_id = _int_query(request, 'messageId', None)
        if chat_id is None or message_id is None:
            raise bad_request('chatId and messageId are required')
        info = await self.service.media_info(chat_id, message_id)
        response = web.StreamResponse(headers={
            'content-type': info.get('mime') or mimetypes.guess_type(str(info.get('name') or ''))[0] or 'application/octet-stream',
            **({'content-length': str(info['size'])} if info.get('size') else {}),
            'cache-control': 'no-store',
        })
        await response.prepare(request)
        try:
            async for chunk in self.service.iter_media(chat_id, message_id):
                await response.write(chunk)
        except (ConnectionResetError, asyncio.CancelledError):
            return response
        await response.write_eof()
        return response

    async def upload(self, request: web.Request) -> web.StreamResponse:
        """Accept bytes the adapter fetched, staged for one later `send`."""
        reader = await request.multipart()
        part = await reader.next()
        if part is None or part.name != 'file':
            raise bad_request('multipart field "file" is required')
        token = uuid.uuid4().hex
        target = self.settings.media_dir / f'{token}.bin'
        size = 0
        with target.open('wb') as handle:
            while True:
                chunk = await part.read_chunk()
                if not chunk:
                    break
                size += len(chunk)
                if size > self.settings.max_upload_bytes:
                    handle.close()
                    target.unlink(missing_ok=True)
                    raise ApiError(413, 'too_large', 'upload exceeds max_upload_bytes')
                handle.write(chunk)
        self._uploads[token] = target
        return web.json_response({
            'token': token,
            'name': part.filename or target.name,
            'mime': part.headers.get('Content-Type') or 'application/octet-stream',
            'size': size,
        })

    async def shutdown(self, request: web.Request) -> web.StreamResponse:
        """Ask the process to exit after the response is written."""
        self.stop_event.set()
        return web.json_response({'ok': True})

    # -- upload staging --------------------------------------------------------------------------------------

    def _upload_path(self, token: str) -> Path:
        """The staged file of one upload token."""
        path = self._uploads.get(token)
        if path is None or not path.is_file():
            raise not_found(f'unknown upload token {token}')
        return path

    async def sweep_uploads(self, max_age_seconds: float = 3600.0) -> None:
        """Drop staged uploads older than `max_age_seconds`.

        Staged files outlive their `send` on purpose: the IM core retries a refused
        publication with the same payload, and a token that vanished would turn a retry into
        a hard failure.
        """
        now = time.time()
        for token, path in list(self._uploads.items()):
            try:
                age = now - path.stat().st_mtime
            except OSError:
                self._uploads.pop(token, None)
                continue
            if age > max_age_seconds:
                self._uploads.pop(token, None)
                path.unlink(missing_ok=True)


# -- request helpers -----------------------------------------------------------------------------------------


async def _json(request: web.Request) -> dict[str, Any]:
    """Parse a JSON object body."""
    try:
        body = await request.json()
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise bad_request(f'invalid JSON body: {error}') from error
    if not isinstance(body, dict):
        raise bad_request('JSON body must be an object')
    return body


def _int_value(value: Any, name: str) -> int:
    """Read one integer field, refusing a value that is not a plain integer."""
    try:
        return int(value)
    except (TypeError, ValueError) as error:
        raise bad_request(f'{name} must be an integer') from error


def _required_int(body: dict[str, Any], name: str) -> int:
    """Read a required integer field of a JSON body."""
    if name not in body:
        raise bad_request(f'{name} is required')
    return _int_value(body[name], name)


def _optional_int(body: dict[str, Any], name: str) -> int | None:
    """Read an optional integer field of a JSON body."""
    value = body.get(name)
    return None if value is None else _int_value(value, name)


def _int_query(request: web.Request, name: str, default: int | None) -> int:
    """Read an integer query parameter, falling back to `default`."""
    raw = request.query.get(name)
    if raw is None or raw == '':
        if default is None:
            raise bad_request(f'{name} is required')
        return default
    return _int_value(raw, name)


def _optional_int_query(request: web.Request, name: str) -> int | None:
    """Read an optional integer query parameter."""
    raw = request.query.get(name)
    return None if raw in (None, '') else _int_value(raw, name)
