"""Configuration of the Telegram userbot daemon: environment variables only.

Every value has an explicit default except the Telegram credentials and the
authorized session, which the daemon refuses to start without (misconfiguration
fails loud at boot rather than at the first message).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


class ConfigError(RuntimeError):
    """A required setting is missing or malformed."""


def _text(env: dict[str, str], name: str, default: str | None = None) -> str:
    """Read a non-empty string setting; a missing default means the setting is required."""
    raw = env.get(name, '').strip()
    if raw:
        return raw
    if default is None:
        raise ConfigError(f'{name} is required')
    return default


def _number(env: dict[str, str], name: str, default: float) -> float:
    """Read a numeric setting, rejecting values that do not parse."""
    raw = env.get(name, '').strip()
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError as error:
        raise ConfigError(f'{name} must be a number, got {raw!r}') from error


@dataclass(frozen=True)
class Settings:
    """Resolved daemon settings."""

    api_id: int
    api_hash: str
    session: Path
    token: str
    host: str
    port: int
    port_file: Path | None
    state_file: Path | None
    log_file: Path | None
    media_dir: Path
    per_chat_rate: float
    global_rate: float
    read_per_chat_rate: float
    read_global_rate: float
    event_buffer: int
    max_upload_bytes: int
    catch_up: bool
    idle_timeout: float


def load_settings(env: dict[str, str] | None = None) -> Settings:
    """Build {@link Settings} from the process environment.

    Raises:
        ConfigError: a required value is missing or malformed.
    """
    values = dict(os.environ if env is None else env)
    try:
        api_id = int(_text(values, 'DSH_TG_API_ID'))
    except ValueError as error:
        raise ConfigError('DSH_TG_API_ID must be an integer') from error
    # The session file may not exist yet: the daemon boots unauthorized and serves the login
    # endpoints instead, so an operator can authorize the account from DSH.
    session = Path(_text(values, 'DSH_TG_SESSION')).expanduser()
    port_file = values.get('DSH_TG_PORT_FILE', '').strip()
    state_file = values.get('DSH_TG_STATE_FILE', '').strip()
    log_file = values.get('DSH_TG_LOG_FILE', '').strip()
    media_dir = Path(_text(values, 'DSH_TG_MEDIA_DIR', str(Path(session).parent / 'media')))
    media_dir.mkdir(parents=True, exist_ok=True)
    return Settings(
        api_id=api_id,
        api_hash=_text(values, 'DSH_TG_API_HASH'),
        session=session,
        token=_text(values, 'DSH_TG_TOKEN'),
        host=_text(values, 'DSH_TG_HOST', '127.0.0.1'),
        port=int(_number(values, 'DSH_TG_PORT', 0)),
        port_file=Path(port_file) if port_file else None,
        state_file=Path(state_file) if state_file else None,
        log_file=Path(log_file) if log_file else None,
        media_dir=media_dir,
        per_chat_rate=_number(values, 'DSH_TG_PER_CHAT_RATE', 1.0),
        global_rate=_number(values, 'DSH_TG_GLOBAL_RATE', 5.0),
        read_per_chat_rate=_number(values, 'DSH_TG_READ_PER_CHAT_RATE', 2.0),
        read_global_rate=_number(values, 'DSH_TG_READ_GLOBAL_RATE', 10.0),
        event_buffer=int(_number(values, 'DSH_TG_EVENT_BUFFER', 2000)),
        max_upload_bytes=int(_number(values, 'DSH_TG_MAX_UPLOAD_BYTES', 2_000_000_000)),
        catch_up=values.get('DSH_TG_CATCH_UP', '1').strip() not in ('0', 'false', 'no'),
        idle_timeout=_number(values, 'DSH_TG_IDLE_TIMEOUT', 300.0),
    )
