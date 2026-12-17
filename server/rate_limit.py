# -*- coding: utf-8 -*-
"""
内存滑动窗口限流器与连续失败锁定模块：
- 线程安全（threading.Lock）；
- 支持按任意时间点 `now_ts` 注入以实现 100% 离线确定性单测；
- 惰性回收过期桶，防止常驻内存随时间无限增长。
"""
from __future__ import annotations

from collections import deque
import math
import threading
import time
from typing import Callable


class SlidingWindowLimiter:
    """线程安全的内存滑动窗口限流器与失败锁止器。"""

    def __init__(self, *, clock: Callable[[], float] | None = None) -> None:
        self._clock = clock or time.time
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}
        self._failures: dict[str, deque[float]] = {}
        self._locks: dict[str, float] = {}
        self._op_count = 0

    def _now(self, now_ts: float | None) -> float:
        return float(self._clock()) if now_ts is None else float(now_ts)

    def _maybe_gc_locked(self, now: float) -> None:
        self._op_count += 1
        if self._op_count % 256 != 0:
            return
        expired_locks = [b for b, until in self._locks.items() if until <= now]
        for b in expired_locks:
            del self._locks[b]
        empty_hits = [b for b, dq in self._hits.items() if not dq]
        for b in empty_hits:
            del self._hits[b]
        empty_fails = [b for b, dq in self._failures.items() if not dq]
        for b in empty_fails:
            del self._failures[b]

    def check_and_hit(
        self,
        bucket: str,
        limit: int,
        window_sec: int,
        *,
        now_ts: float | None = None,
    ) -> tuple[bool, int]:
        """
        检查滑动窗口是否放行：
        - 未超限时记录本次命中并返回 `(True, 0)`；
        - 超限时返回 `(False, retry_after_sec)`（不计入本次命中）。
        """
        now = self._now(now_ts)
        if limit <= 0:
            return False, max(1, int(math.ceil(window_sec)))
        if window_sec <= 0:
            return True, 0

        cutoff = now - float(window_sec)
        with self._lock:
            self._maybe_gc_locked(now)
            dq = self._hits.setdefault(bucket, deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= limit:
                retry_after = max(1, int(math.ceil((dq[0] + float(window_sec)) - now)))
                return False, retry_after
            dq.append(now)
            return True, 0

    def is_locked(
        self,
        bucket: str,
        *,
        now_ts: float | None = None,
    ) -> tuple[bool, int]:
        """查询 bucket 当前是否处于失败锁定中，返回 `(locked, retry_after_sec)`。"""
        now = self._now(now_ts)
        with self._lock:
            until = self._locks.get(bucket)
            if until is None:
                return False, 0
            if until <= now:
                del self._locks[bucket]
                self._failures.pop(bucket, None)
                return False, 0
            return True, max(1, int(math.ceil(until - now)))

    def record_failure(
        self,
        bucket: str,
        *,
        max_failures: int = 5,
        window_sec: int = 900,
        lock_sec: int = 900,
        now_ts: float | None = None,
    ) -> tuple[bool, int]:
        """
        记录一次认证失败；若累计达到 `max_failures` 则触发 `lock_sec` 秒锁定。
        返回 `(is_locked_now, retry_after_sec)`。
        """
        now = self._now(now_ts)
        with self._lock:
            self._maybe_gc_locked(now)
            until = self._locks.get(bucket)
            if until is not None:
                if until > now:
                    return True, max(1, int(math.ceil(until - now)))
                del self._locks[bucket]
                self._failures.pop(bucket, None)

            dq = self._failures.setdefault(bucket, deque())
            cutoff = now - float(window_sec)
            while dq and dq[0] <= cutoff:
                dq.popleft()
            dq.append(now)

            if len(dq) >= max(1, max_failures):
                lock_duration = max(1, int(math.ceil(lock_sec)))
                self._locks[bucket] = now + float(lock_duration)
                dq.clear()
                return True, lock_duration
            return False, 0

    def clear_failures(self, bucket: str) -> None:
        """清除指定 bucket 的失败计数与锁定状态。"""
        with self._lock:
            self._failures.pop(bucket, None)
            self._locks.pop(bucket, None)
