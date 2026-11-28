"""Smoke-check an existing Telethon session: connect, read `get_me`, disconnect.

Usage: python scripts/check_session.py <session-file> <env-file>

The env file supplies TG_API_ID / TG_API_HASH. Only the session file is opened;
values read from the env file are never printed.
"""

from __future__ import annotations

import asyncio
import re
import sys
from pathlib import Path

from telethon import TelegramClient


def read_env(path: Path) -> dict[str, str]:
    """Parse KEY=VALUE lines of a dotenv file."""
    values: dict[str, str] = {}
    for line in path.read_text(encoding='utf-8').splitlines():
        match = re.match(r'^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$', line)
        if match:
            values[match.group(1)] = match.group(2).strip().strip('"').strip("'")
    return values


async def main() -> int:
    session = Path(sys.argv[1])
    env = read_env(Path(sys.argv[2]))
    api_id = int(env['TG_API_ID'])
    api_hash = env['TG_API_HASH']
    client = TelegramClient(str(session), api_id, api_hash)
    client.flood_sleep_threshold = 0
    try:
        await client.connect()
        me = await client.get_me()
        if me is None:
            print('NOT AUTHORIZED')
            return 2
        print('AUTHORIZED', 'id=%s' % me.id, 'username=%s' % (me.username or '-'),
              'name=%s' % (me.first_name or '-'))
        return 0
    finally:
        await client.disconnect()


if __name__ == '__main__':
    raise SystemExit(asyncio.run(main()))
