"""Bounded ring of platform events with a monotonic cursor and long-poll waiters.

The Node adapter reads updates with `GET /v1/events?after=<cursor>`. A reader that
falls further behind than the ring keeps gets a `gap` marker instead of silently
missing messages: the adapter can then re-read history through
`GET /v1/messages` before advancing its cursor.
"""

from __future__ import annotations

import asyncio
from collections import deque
from typing import Any


class EventBuffer:
    """Append-only event log with a bounded history and awaitable reads."""

    def __init__(self, limit: int) -> None:
        self._events: deque[dict[str, Any]] = deque(maxlen=max(limit, 1))
        self._cursor = 0
        self._condition = asyncio.Condition()

    @property
    def cursor(self) -> int:
        """Cursor of the newest published event (`0` before the first one)."""
        return self._cursor

    @property
    def oldest(self) -> int:
        """Cursor of the oldest retained event, or {@link cursor} when the ring is empty."""
        return self._events[0]['cursor'] if self._events else self._cursor

    async def publish(self, event: dict[str, Any]) -> int:
        """Append one event and wake every waiter."""
        async with self._condition:
            self._cursor += 1
            record = {**event, 'cursor': self._cursor}
            self._events.append(record)
            self._condition.notify_all()
            return self._cursor

    def since(self, after: int) -> tuple[list[dict[str, Any]], int, bool]:
        """Events after `after`, the cursor to resume from, and whether a gap was skipped."""
        kept = [event for event in self._events if event['cursor'] > after]
        if kept:
            return kept, kept[-1]['cursor'], after < self.oldest - 1 and after != 0
        return [], max(after, self._cursor), False

    async def wait(self, after: int, timeout: float) -> tuple[list[dict[str, Any]], int, bool]:
        """Block until events exist after `after` or `timeout` seconds pass."""
        deadline = asyncio.get_running_loop().time() + timeout
        async with self._condition:
            while not any(event['cursor'] > after for event in self._events):
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining <= 0:
                    return [], self._cursor, False
                try:
                    await asyncio.wait_for(self._condition.wait(), timeout=remaining)
                except TimeoutError:
                    return [], self._cursor, False
        return self.since(after)
