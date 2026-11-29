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
from .login import LoginFlow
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
        self.last_request = self.started_at
        self._uploads: dict[str, Path] = {}
        self.login = LoginFlow(service)

    # -- middleware ------------------------------------------------------------------------------------------

    @web.middleware
    async def _guard(self, request: web.Request, handler: Any) -> web.StreamResponse:
        """Authenticate, then render every `ApiError` as its JSON body."""
        self.last_request = time.monotonic()
        authorized = request.headers.get('Authorization', '') == f'Bearer {self.settings.token}'
        # The browser page carries the token in its URL: it is opened from the DSH Plugins page
        # with that token in the link, so the operator never types it.
        if not authorized and request.path == '/login':
            authorized = request.query.get('token') == self.settings.token
        if not authorized:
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
            web.get('/login', self.login_page),
            web.get('/v1/login', self.login_status),
            web.post('/v1/login/start', self.login_start),
            web.post('/v1/login/code', self.login_code),
            web.post('/v1/login/password', self.login_password),
            web.post('/v1/login/cancel', self.login_cancel),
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

    async def watch_idle(self) -> None:
        """Exit once no adapter has talked to this daemon for `idle_timeout` seconds.

        The daemon outlives an adapter reload on purpose (another instance attaches to it), so
        it is the idle timer, not the adapter's teardown, that ends the process.
        """
        timeout = self.settings.idle_timeout
        if timeout <= 0:
            return
        while True:
            await asyncio.sleep(max(min(30.0, timeout / 2), 1.0))
            if time.monotonic() - self.last_request >= timeout:
                log.info('超过 %.0f 秒没有请求，daemon 退出', timeout)
                self.stop_event.set()
                return

    # -- handlers --------------------------------------------------------------------------------------------

    async def health(self, request: web.Request) -> web.StreamResponse:
        """Liveness plus the session snapshot the adapter logs at connect time."""
        return web.json_response({'ok': True, 'status': self.service.status()})

    async def login_page(self, request: web.Request) -> web.StreamResponse:
        """The authorization page the DSH Plugins page opens (phone → code → 2FA password)."""
        return web.Response(text=LOGIN_PAGE.replace('__TOKEN__', self.settings.token), content_type='text/html')

    async def login_status(self, request: web.Request) -> web.StreamResponse:
        """Current state of the login conversation."""
        return web.json_response(self.login.status())

    async def login_start(self, request: web.Request) -> web.StreamResponse:
        """Ask Telegram to send a login code to the submitted phone number."""
        body = await _json(request)
        return web.json_response(await self.login.start(str(body.get('phone') or '')))

    async def login_code(self, request: web.Request) -> web.StreamResponse:
        """Submit the login code; answers `password_required` for a 2FA account."""
        body = await _json(request)
        return web.json_response(await self.login.submit_code(str(body.get('code') or '')))

    async def login_password(self, request: web.Request) -> web.StreamResponse:
        """Submit the two-step verification password."""
        body = await _json(request)
        return web.json_response(await self.login.submit_password(str(body.get('password') or '')))

    async def login_cancel(self, request: web.Request) -> web.StreamResponse:
        """Forget the pending login conversation."""
        self.login.reset()
        return web.json_response(self.login.status())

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


LOGIN_PAGE = """<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Telegram 用户会话登录</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 48px 20px; }
  main { max-width: 420px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p.hint { opacity: .72; margin: 0 0 24px; }
  label { display: block; font-size: 13px; opacity: .72; margin: 16px 0 6px; }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; font: inherit;
          border: 1px solid color-mix(in srgb, currentColor 24%, transparent);
          border-radius: 8px; background: transparent; color: inherit; }
  button { margin-top: 20px; width: 100%; padding: 11px 16px; font: inherit; font-weight: 600;
           border: 0; border-radius: 8px; background: #2563eb; color: #fff; cursor: pointer; }
  button[disabled] { opacity: .5; cursor: default; }
  .status { margin-top: 20px; padding: 12px 14px; border-radius: 8px; background: color-mix(in srgb, currentColor 6%, transparent); }
  .error { color: #dc2626; }
  .ok { color: #16a34a; }
</style>
</head>
<body>
<main>
  <h1>Telegram 用户会话登录</h1>
  <p class="hint">这是 DSH 的 Telegram 适配器发出的本地授权页。验证码会发到 Telegram 客户端，不要把它填到别处。</p>
  <div id="form"></div>
  <div id="status" class="status">正在读取登录状态…</div>
</main>
<script>
const token = new URLSearchParams(location.search).get('token') || '';
const form = document.getElementById('form');
const statusBox = document.getElementById('status');
let state = 'idle';

const api = async (path, body) => {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || ('HTTP ' + response.status));
  return data;
};

const field = (label, type, id) =>
  '<label for="' + id + '">' + label + '</label><input id="' + id + '" type="' + type + '" autocomplete="off">';

function render(next) {
  state = next.state;
  if (state === 'authorized') {
    form.innerHTML = '';
    statusBox.className = 'status ok';
    statusBox.textContent = '已登录：' + (next.me?.name || next.me?.username || next.me?.id || '');
    return;
  }
  if (state === 'password_required') {
    form.innerHTML = field('两步验证密码', 'password', 'password') + '<button id="go">登录</button>';
    document.getElementById('go').onclick = () => run(() => api('/v1/login/password', { password: document.getElementById('password').value }));
  } else if (state === 'code_sent') {
    form.innerHTML = '<p class="hint">验证码已发到 ' + (next.phoneMasked || '该账号') + '</p>'
      + field('登录验证码', 'text', 'code') + '<button id="go">确认</button>';
    document.getElementById('go').onclick = () => run(() => api('/v1/login/code', { code: document.getElementById('code').value }));
  } else {
    form.innerHTML = field('手机号（国际格式）', 'tel', 'phone') + '<button id="go">发送验证码</button>';
    document.getElementById('go').onclick = () => run(() => api('/v1/login/start', { phone: document.getElementById('phone').value }));
  }
  statusBox.className = 'status' + (next.error ? ' error' : '');
  statusBox.textContent = next.error || (state === 'code_sent' ? '等待验证码' : state === 'password_required' ? '等待两步验证密码' : '未登录');
}

async function run(action) {
  const button = document.getElementById('go');
  if (button) button.disabled = true;
  try {
    render(await action());
  } catch (error) {
    statusBox.className = 'status error';
    statusBox.textContent = error.message;
  } finally {
    const again = document.getElementById('go');
    if (again) again.disabled = false;
  }
}

async function poll() {
  try {
    const next = await api('/v1/login');
    if (next.state !== state || next.error) render(next);
  } catch (error) {
    statusBox.className = 'status error';
    statusBox.textContent = error.message;
  }
}

poll();
setInterval(poll, 3000);
</script>
</body>
</html>
"""
