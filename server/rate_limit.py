# -*- coding: utf-8 -*-
"""
内存滑动窗口限流器与连续失败锁定模块：
- 线程安全（threading.Lock）；
- 支持按任意时间点 `now_ts` 注入以实现 100% 离线确定性单测；
- 惰性回收过期桶，防止常驻内存随时间无限增长。
"""
from __future__ import annotations

from collections import OrderedDict, deque
import math
import threading
import time
from typing import Callable


class SlidingWindowLimiter:
    """线程安全的内存滑动窗口限流器与失败锁止器。"""

    def __init__(
        self,
        *,
        clock: Callable[[], float] | None = None,
        max_buckets: int = 20_000,
    ) -> None:
        self._clock = clock or time.time
        self._max_buckets = max(1, int(max_buckets))
        self._lock = threading.Lock()
        self._hits: OrderedDict[str, deque[tuple[float, float]]] = OrderedDict()
        self._failures: OrderedDict[str, deque[tuple[float, float]]] = OrderedDict()
        self._locks: OrderedDict[str, float] = OrderedDict()
        self._op_count = 0

    def _now(self, now_ts: float | None) -> float:
        return float(self._clock()) if now_ts is None else float(now_ts)

    @staticmethod
    def _prune_bucket_map(
        mapping: OrderedDict[str, deque[tuple[float, float]]], now: float
    ) -> None:
        to_delete: list[str] = []
        for bucket, dq in mapping.items():
            if not dq:
                to_delete.append(bucket)
                continue
            while dq and dq[0][1] <= now:
                dq.popleft()
            if dq and dq[-1][1] <= now:
                # 兜底清理同一桶内混合不同 window_sec 导致的乱序过期条目
                kept = deque((ts, exp) for ts, exp in dq if exp > now)
                dq.clear()
                dq.extend(kept)
            if not dq:
                to_delete.append(bucket)
        for bucket in to_delete:
            del mapping[bucket]

    def _evict_lru_locked(self, mapping: OrderedDict[str, object]) -> None:
        while len(mapping) > self._max_buckets:
            mapping.popitem(last=False)

    def _prune_expired_locked(self, now: float) -> None:
        expired_locks = [b for b, until in self._locks.items() if until <= now]
        for b in expired_locks:
            del self._locks[b]
        self._prune_bucket_map(self._hits, now)
        self._prune_bucket_map(self._failures, now)

    def _maybe_gc_locked(self, now: float) -> None:
        self._op_count += 1
        if self._op_count % 256 != 0:
            return
        self._prune_expired_locked(now)
        self._evict_lru_locked(self._locks)
        self._evict_lru_locked(self._hits)
        self._evict_lru_locked(self._failures)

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
            dq = self._hits.get(bucket)
            if dq is None:
                if len(self._hits) >= self._max_buckets:
                    self._prune_expired_locked(now)
                    while len(self._hits) >= self._max_buckets:
                        self._hits.popitem(last=False)
                dq = deque()
                self._hits[bucket] = dq
            else:
                self._hits.move_to_end(bucket)

            while dq and dq[0][0] <= cutoff:
                dq.popleft()
            if len(dq) >= limit:
                retry_after = max(1, int(math.ceil((dq[0][0] + float(window_sec)) - now)))
                return False, retry_after
            dq.append((now, now + float(window_sec)))
            return True, 0

    def get_retry_after(
        self,
        bucket: str,
        limit: int,
        window_sec: int,
        *,
        now_ts: float | None = None,
    ) -> int:
        """只读窥视滑动窗口剩余冷却秒数（0 表示立即可用），绝不记录命中。"""
        now = self._now(now_ts)
        if limit <= 0:
            return max(1, int(math.ceil(window_sec)))
        if window_sec <= 0:
            return 0
        cutoff = now - float(window_sec)
        with self._lock:
            dq = self._hits.get(bucket)
            if not dq:
                return 0
            while dq and dq[0][0] <= cutoff:
                dq.popleft()
            if not dq:
                self._hits.pop(bucket, None)
                return 0
            if len(dq) >= limit:
                return max(1, int(math.ceil((dq[0][0] + float(window_sec)) - now)))
            return 0

    def get_hit_count(
        self,
        bucket: str,
        window_sec: int,
        *,
        now_ts: float | None = None,
    ) -> int:
        """只读窥视当前滑动窗口内已累计命中次数（用于展示今日手动执行余量）。"""
        now = self._now(now_ts)
        if window_sec <= 0:
            return 0
        cutoff = now - float(window_sec)
        with self._lock:
            dq = self._hits.get(bucket)
            if not dq:
                return 0
            while dq and dq[0][0] <= cutoff:
                dq.popleft()
            if not dq:
                self._hits.pop(bucket, None)
                return 0
            return len(dq)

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
            self._locks.move_to_end(bucket)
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
                    self._locks.move_to_end(bucket)
                    return True, max(1, int(math.ceil(until - now)))
                del self._locks[bucket]
                self._failures.pop(bucket, None)

            dq = self._failures.get(bucket)
            if dq is None:
                if len(self._failures) >= self._max_buckets:
                    self._prune_expired_locked(now)
                    while len(self._failures) >= self._max_buckets:
                        self._failures.popitem(last=False)
                dq = deque()
                self._failures[bucket] = dq
            else:
                self._failures.move_to_end(bucket)

            cutoff = now - float(window_sec)
            while dq and dq[0][0] <= cutoff:
                dq.popleft()
            dq.append((now, now + float(window_sec)))

            if len(dq) >= max(1, max_failures):
                lock_duration = max(1, int(math.ceil(lock_sec)))
                if bucket not in self._locks and len(self._locks) >= self._max_buckets:
                    self._prune_expired_locked(now)
                    while len(self._locks) >= self._max_buckets:
                        self._locks.popitem(last=False)
                self._locks[bucket] = now + float(lock_duration)
                self._locks.move_to_end(bucket)
                self._failures.pop(bucket, None)
                return True, lock_duration
            return False, 0

    def clear_failures(self, bucket: str) -> None:
        """清除指定 bucket 的失败计数与锁定状态。"""
        with self._lock:
            self._failures.pop(bucket, None)
            self._locks.pop(bucket, None)
