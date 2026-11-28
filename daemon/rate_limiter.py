"""Per-chat and global token buckets with FloodWait cooldowns.

Ported from tgmcfbot (`app/rate_limiter.py`): a `TokenBucket` refills at `rate`
tokens per second up to `capacity`, and `RateLimiter` pairs one bucket per chat
with a global bucket so a burst in one chat cannot exhaust the account's shared
budget. Telegram answers a violated limit with `FLOOD_WAIT_<n>`; the caller marks
the chat's cooldown through {@link RateLimiter.mark_429} and retries after it.
"""

from __future__ import annotations

import asyncio
import time


class TokenBucket:
    """Refill at `rate` tokens/s up to `capacity`; `acquire` waits for one token."""

    def __init__(self, rate: float, capacity: float) -> None:
        self.rate = max(rate, 0.05)
        self.capacity = max(capacity, 1.0)
        self.tokens = self.capacity
        self.updated = time.monotonic()
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        """Take one token, sleeping until the bucket has refilled enough."""
        while True:
            async with self._lock:
                now = time.monotonic()
                self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.rate)
                self.updated = now
                if self.tokens >= 1.0:
                    self.tokens -= 1.0
                    return
                wait = (1.0 - self.tokens) / self.rate
            await asyncio.sleep(wait)


class RateLimiter:
    """Per-chat plus global buckets, with a per-chat cooldown set by a FloodWait."""

    def __init__(self, per_chat_rate: float, global_rate: float) -> None:
        self.per_chat_rate = per_chat_rate
        self.global_bucket = TokenBucket(global_rate, max(global_rate, 1.0))
        self._chat_buckets: dict[int, TokenBucket] = {}
        self._chat_cooldown_until: dict[int, float] = {}
        self._lock = asyncio.Lock()

    async def _bucket(self, chat_id: int) -> TokenBucket:
        async with self._lock:
            bucket = self._chat_buckets.get(chat_id)
            if bucket is None:
                bucket = TokenBucket(self.per_chat_rate, max(self.per_chat_rate * 2, 1.0))
                self._chat_buckets[chat_id] = bucket
            return bucket

    async def wait(self, chat_id: int) -> None:
        """Block until this chat's cooldown and both buckets allow one operation."""
        cooldown = self._chat_cooldown_until.get(chat_id, 0.0)
        now = time.monotonic()
        if cooldown > now:
            await asyncio.sleep(cooldown - now)
        await (await self._bucket(chat_id)).acquire()
        await self.global_bucket.acquire()

    def mark_429(self, chat_id: int, retry_after: float) -> None:
        """Hold this chat back for twice the platform's wait, so the retry does not hit it again."""
        cooldown = time.monotonic() + max(retry_after * 2, 1.0)
        self._chat_cooldown_until[chat_id] = max(self._chat_cooldown_until.get(chat_id, 0.0), cooldown)
