"""Authorize a Telethon user session for the daemon.

Usage:
    .venv\\Scripts\\python.exe scripts\\login.py [--session PATH] [--env-file PATH]

Credentials come from `DSH_TG_API_ID` / `DSH_TG_API_HASH`, or from a dotenv file that
holds `TG_API_ID` / `TG_API_HASH` (default: `.env` beside the project). Telethon prompts
for the phone number, the login code and the 2FA password on the terminal; the resulting
session file is as sensitive as the account itself — never commit it.

An existing session is kept unless `--force` is given, so an authorized account is not
logged out by accident.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import re
import sys
from pathlib import Path

from telethon import TelegramClient

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SESSION = ROOT / 'state' / 'user.session'
DEFAULT_ENV = ROOT / '.env'


def read_env(path: Path) -> dict[str, str]:
    """Parse `KEY=VALUE` lines of a dotenv file."""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for line in path.read_text(encoding='utf-8').splitlines():
        match = re.match(r'^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*$', line)
        if match:
            values[match.group(1)] = match.group(2).strip('"').strip("'")
    return values


def credentials(env_file: Path) -> tuple[int, str]:
    """Resolve the api id/hash from the environment, falling back to the dotenv file."""
    dotenv = read_env(env_file)
    api_id = os.environ.get('DSH_TG_API_ID') or dotenv.get('TG_API_ID')
    api_hash = os.environ.get('DSH_TG_API_HASH') or dotenv.get('TG_API_HASH')
    if not api_id or not api_hash:
        raise SystemExit(
            'TG_API_ID / TG_API_HASH are missing: put them in the environment or in '
            f'{env_file} (create the application at https://my.telegram.org)',
        )
    return int(api_id), api_hash


async def login(session: Path, api_id: int, api_hash: str) -> int:
    """Run the interactive login and report the authorized identity."""
    session.parent.mkdir(parents=True, exist_ok=True)
    client = TelegramClient(str(session), api_id, api_hash)
    try:
        await client.start()
        me = await client.get_me()
        if me is None:
            print('登录未完成：会话未授权', file=sys.stderr)
            return 2
        print(f'登录成功：{me.first_name or "-"} id={me.id} username={me.username or "-"}')
        print(f'会话文件：{session}')
        return 0
    finally:
        await client.disconnect()


def main(argv: list[str] | None = None) -> int:
    """Command entry point."""
    parser = argparse.ArgumentParser(description='Authorize the Telegram userbot session.')
    parser.add_argument('--session', type=Path, default=Path(os.environ.get('DSH_TG_SESSION', DEFAULT_SESSION)))
    parser.add_argument('--env-file', type=Path, default=DEFAULT_ENV)
    parser.add_argument('--force', action='store_true', help='log in again even if the session exists')
    args = parser.parse_args(argv)

    if args.session.with_suffix('.session').is_file() and not args.force:
        print(f'会话文件已存在：{args.session}（如需重新登录请加 --force）')
        return 0
    api_id, api_hash = credentials(args.env_file)
    return asyncio.run(login(args.session, api_id, api_hash))


if __name__ == '__main__':
    raise SystemExit(main())
