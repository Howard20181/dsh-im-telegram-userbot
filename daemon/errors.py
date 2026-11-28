"""Errors surfaced over the daemon's HTTP API.

Every failure the adapter must tell apart carries a stable `code`: the adapter
maps `flood_wait` onto the IM core's `rate-limit` kind (retry after the platform's
own wait), `forbidden`/`not_found` onto a permanent refusal, and the rest onto
`retryable` or `fatal`.
"""

from __future__ import annotations

from typing import Any


class ApiError(Exception):
    """One refused request, rendered as `{"code": …, "message": …}` with `status`."""

    def __init__(self, status: int, code: str, message: str, **details: Any) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details

    def to_json(self) -> dict[str, Any]:
        """Body of the error response."""
        return {'code': self.code, 'message': self.message, **self.details}


def bad_request(message: str, **details: Any) -> ApiError:
    """The request itself is wrong (unknown chat id, missing field, bad cursor)."""
    return ApiError(400, 'bad_request', message, **details)


def not_found(message: str, **details: Any) -> ApiError:
    """The named message, chat or media does not exist (or is not visible to this account)."""
    return ApiError(404, 'not_found', message, **details)


def forbidden(message: str, **details: Any) -> ApiError:
    """The account may not perform this operation in that chat."""
    return ApiError(403, 'forbidden', message, **details)


def unavailable(message: str, **details: Any) -> ApiError:
    """The userbot session is not connected; the operation could be retried later."""
    return ApiError(503, 'unavailable', message, **details)


def flood_wait(seconds: int) -> ApiError:
    """Telegram's own rate limit; `retryAfterMs` is what the adapter schedules its retry on."""
    return ApiError(
        429,
        'flood_wait',
        f'Telegram asked to wait {seconds}s',
        retryAfterMs=max(seconds, 1) * 1000,
    )
