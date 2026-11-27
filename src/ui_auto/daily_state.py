# -*- coding: utf-8 -*-
"""
当日幂等状态锁模块（`workspace/daily_done.json`）：
- 仅当当日 `DAILY_SIGN`（`signed` / `already_signed`）与 `POST_SHARE`（`shared`）均成功时写入当天日期；
- 供 `python -m src.ui_auto.runner --skip-if-done` 在连接设备与亮屏解锁之前快速判定跳过；
- 通过原子替换（临时文件 + `os.replace`）写入，杜绝中断导致文件损坏。
"""
from __future__ import annotations

from datetime import datetime
import json
import os
from pathlib import Path
from typing import Any

from loguru import logger

VALID_SIGN_DONE_STATUSES = ("signed", "already_signed")
VALID_SHARE_DONE_STATUSES = ("shared",)


def today_date_str(now: datetime | None = None) -> str:
    """返回本地时区当天日期字符串（YYYY-MM-DD）。"""
    current = now if now is not None else datetime.now().astimezone()
    return current.strftime("%Y-%m-%d")


def load_daily_done(path: Path) -> dict[str, Any]:
    """安全读取当日完成状态文件；文件不存在或损坏时返回空字典。"""
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        logger.warning("读取当日状态文件 {} 失败，已忽略: {}", path, exc)
        return {}


def is_done_today(path: Path, *, today: str | None = None) -> tuple[bool, dict[str, Any]]:
    """
    判断今天是否已完整完成签到与分享任务。
    仅当记录日期匹配今天且 sign_status 与 share_status 均处于成功态时返回 True。
    """
    target_date = today or today_date_str()
    record = load_daily_done(path)
    if not record:
        return False, {}
    done = (
        record.get("date") == target_date
        and record.get("sign_status") in VALID_SIGN_DONE_STATUSES
        and record.get("share_status") in VALID_SHARE_DONE_STATUSES
    )
    return done, record


def should_record_daily_done(result: dict[str, Any]) -> bool:
    """仅当总状态成功且 DAILY_SIGN 与 POST_SHARE 均成功时才允许落盘当日完成锁。"""
    if result.get("status") != "success":
        return False
    sign_status = (result.get("sign") or {}).get("status")
    share_status = (result.get("share") or {}).get("status")
    return (
        sign_status in VALID_SIGN_DONE_STATUSES
        and share_status in VALID_SHARE_DONE_STATUSES
    )


def record_daily_done(
    path: Path,
    result: dict[str, Any],
    *,
    today: str | None = None,
) -> dict[str, Any]:
    """原子写入当日完成状态文件。"""
    now = datetime.now().astimezone()
    payload: dict[str, Any] = {
        "date": today or today_date_str(now),
        "completed_at": now.isoformat(),
        "serial": str(result.get("serial") or ""),
        "run_id": str(result.get("run_id") or ""),
        "sign_status": str((result.get("sign") or {}).get("status") or ""),
        "share_status": str((result.get("share") or {}).get("status") or ""),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    try:
        tmp_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(tmp_path, path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
    logger.info("已写入当日防重状态锁: date={} file={}", payload["date"], path)
    return payload
