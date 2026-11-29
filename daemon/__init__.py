"""Telegram userbot daemon: one authorized MTProto session behind a loopback HTTP API.

Run with `python -m daemon.main` from the project root after installing
`daemon/requirements.txt`; configuration comes from `DSH_TG_*` environment variables
(see `daemon/config.py`) and the session must already be authorized by `scripts/login.py`.
"""

__all__ = ['config', 'errors', 'events', 'login', 'main', 'rate_limiter', 'server', 'userbot']
