"""List the dialogs of a userbot session (read-only): id, kind, title, unread count.

Usage: python scripts/list_dialogs.py <session-file> <env-file> [limit]
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from telethon import TelegramClient


from check_session import read_env


def kind_of(dialog) -> str:
    """Classify one dialog through Telethon's typed accessors."""
    if dialog.is_user:
        return 'user'
    if dialog.is_group:
        return 'group'
    if dialog.is_channel:
        return 'channel'
    return 'unknown'


async def main() -> int:
    session = Path(sys.argv[1])
    env = read_env(Path(sys.argv[2]))
    limit = int(sys.argv[3]) if len(sys.argv) > 3 else 50
    client = TelegramClient(str(session), int(env['TG_API_ID']), env['TG_API_HASH'])
    client.flood_sleep_threshold = 0
    try:
        await client.connect()
        async for dialog in client.iter_dialogs(limit=limit):
            print('%-12s %-14s %s' % (kind_of(dialog), dialog.id, (dialog.name or '-')[:60]))
    finally:
        await client.disconnect()
    return 0


if __name__ == '__main__':
    raise SystemExit(asyncio.run(main()))
