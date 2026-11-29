"""Entry point of the Telegram userbot daemon.

Boot order is deliberate: configure logging, load configuration, connect the user
session, then bind the loopback socket and publish its port. A daemon that cannot
reach Telegram therefore exits non-zero without ever looking healthy to the adapter.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import sys
from pathlib import Path

from aiohttp import web

from .config import Settings, load_settings
from .errors import ApiError
from .events import EventBuffer
from .server import Daemon
from .userbot import UserbotService

log = logging.getLogger('dsh_tg_userbot')


def configure_logging(settings: Settings) -> None:
    """Log to stderr and, when configured, to a file the adapter can quote in errors."""
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    if settings.log_file is not None:
        settings.log_file.parent.mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(settings.log_file, encoding='utf-8'))
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s %(levelname)s %(name)s %(message)s',
        handlers=handlers,
        force=True,
    )


def write_port_file(path: Path, port: int) -> None:
    """Publish the bound port atomically, so a reader never sees a half-written file."""
    payload = {'port': port, 'pid': os.getpid()}
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(payload), encoding='utf-8')
    temporary.replace(path)


async def run(settings: Settings) -> int:
    """Connect the session, serve HTTP until shutdown, then release everything."""
    buffer = EventBuffer(settings.event_buffer)
    service = UserbotService(settings, buffer)
    daemon = Daemon(settings, service, buffer)
    try:
        status = await service.connect()
    except ApiError as error:
        log.error('用户会话不可用：%s', error.message)
        return 2
    me = status.get('me') or {}
    if me:
        log.info('会话就绪 id=%s', me.get('id'))
    else:
        log.warning('会话未登录：daemon 继续运行，登录接口可用')

    runner = web.AppRunner(daemon.app(), access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, settings.host, settings.port)
    await site.start()
    port = runner.addresses[0][1] if runner.addresses else settings.port
    if settings.port_file is not None:
        settings.port_file.parent.mkdir(parents=True, exist_ok=True)
        write_port_file(settings.port_file, port)
    log.info('监听 http://%s:%d', settings.host, port)

    loop = asyncio.get_running_loop()
    for received in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(received, daemon.stop_event.set)
        except (NotImplementedError, RuntimeError):
            # Windows event loops do not implement signal handlers for every signal.
            pass

    async def sweep() -> None:
        """Reclaim staged uploads the adapter never sent."""
        while True:
            await asyncio.sleep(600)
            await daemon.sweep_uploads()

    sweeper = asyncio.create_task(sweep())
    try:
        await daemon.stop_event.wait()
    finally:
        log.info('正在退出')
        sweeper.cancel()
        if settings.port_file is not None:
            settings.port_file.unlink(missing_ok=True)
        await runner.cleanup()
        await service.close()
    return 0


def main(argv: list[str] | None = None) -> int:
    """Process entry point: `python -m daemon.main`."""
    del argv
    try:
        settings = load_settings()
    except Exception as error:  # noqa: BLE001 - configuration failures must print, not trace
        print(f'dsh-tg-userbot: {error}', file=sys.stderr)
        return 64
    configure_logging(settings)
    try:
        return asyncio.run(run(settings))
    except KeyboardInterrupt:
        return 0


if __name__ == '__main__':
    raise SystemExit(main())
