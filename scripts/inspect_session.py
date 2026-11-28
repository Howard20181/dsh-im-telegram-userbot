"""Read-only inspection of Telethon session files (no network, no writes)."""

import sqlite3
from pathlib import Path

FILES = [
    Path(r'C:\dev\repo\tgmcfbot\data\user.session'),
    Path(r'C:\Users\WuHao\.dsh\im\tg-presence\user.session'),
]

QUERY_TABLES = "select name, sql from sqlite_master where type='table'"

for path in FILES:
    print(path, path.stat().st_size)
    if not path.exists():
        print('  missing')
        continue
    con = sqlite3.connect(f'file:{path.as_posix()}?immutable=1', uri=True)
    for name, sql in con.execute(QUERY_TABLES):
        print(' ', name, '|', (sql or '').replace('\n', ' ')[:120])
    try:
        rows = list(con.execute('select dc_id, server_address, port, length(auth_key) from sessions'))
        print('  sessions:', [(dc, addr, port, n) for dc, addr, port, n in rows])
    except sqlite3.Error as error:
        print('  sessions read failed:', error)
    con.close()
