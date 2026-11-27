# -*- coding: utf-8 -*-
"""
实体机自动解锁与任务后息屏闭环模块：
- 支持 `ANDROID_UNLOCK_MODE` 三档：`pin` | `swipe` | `abort`；
- `pin` 模式硬性限制单次运行最多尝试解锁 1 次，失败立即抛出 `DeviceUnlockFailedError`
  由上层中止任务并触发 Bark 告警，绝不循环重试；
- 仅当本次任务由脚本执行了自动解锁且 `ANDROID_LOCK_AFTER_RUN=true` 时，
  跑完后通过 `KEYCODE_SLEEP (223)` 幂等息屏锁屏。
"""
from __future__ import annotations

from dataclasses import dataclass
import time
from typing import Any

from loguru import logger

from .config import UIAutoConfig
from .device import DeviceController, DeviceLockedError


class DeviceUnlockFailedError(DeviceLockedError):
    """自动解锁单次尝试后设备仍处于锁定状态，已硬性中止。"""


@dataclass(frozen=True)
class UnlockOutcome:
    mode: str
    attempted: bool
    unlocked_by_script: bool
    detail: str


def unlock_device_if_needed(
    device: DeviceController,
    config: UIAutoConfig,
    *,
    sleep_fn: Any = time.sleep,
) -> UnlockOutcome:
    """
    根据 `config.unlock_mode` 确保设备处于亮屏解锁态：
    - 已解锁亮屏 -> 直接放行（`unlocked_by_script=False`）；
    - `abort` -> 立即抛 `DeviceLockedError`；
    - `swipe` -> 最多 1 次：亮屏(224) -> 上滑 -> 复检未锁屏；
    - `pin` -> 最多 1 次：亮屏(224) -> 上滑呼出密码界面 -> 注入 PIN 按键码 + 回车 -> 复检未锁屏。
    """
    status = device.check_lock_status()
    if not status.get("is_locked"):
        return UnlockOutcome(
            mode=config.unlock_mode,
            attempted=False,
            unlocked_by_script=False,
            detail="设备已处于亮屏解锁状态，跳过解锁",
        )

    reason = status.get("reason", "unknown")
    mode = config.unlock_mode

    if mode == "abort":
        raise DeviceLockedError(
            f"设备 '{device.serial}' 当前处于息屏/锁屏状态（reason={reason}），"
            "ANDROID_UNLOCK_MODE=abort，已安全中止且未触碰屏幕。"
        )

    if mode == "pin":
        pin = (config.unlock_pin or "").strip()
        if not pin or not pin.isdigit():
            raise DeviceUnlockFailedError(
                "ANDROID_UNLOCK_MODE=pin 但未配置有效的纯数字 ANDROID_UNLOCK_PIN，已安全中止。"
            )
        logger.info(
            "检测到设备处于锁屏态（reason={}），开始执行单次 PIN 自动解锁（最多尝试 1 次）...",
            reason,
        )
        device.wake_screen()
        sleep_fn(0.8)
        device.open_pin_bouncer()
        sleep_fn(1.0)
        device.input_pin_keyevents(pin)
        sleep_fn(1.5)

        after = device.check_lock_status()
        if after.get("is_locked"):
            raise DeviceUnlockFailedError(
                f"设备 '{device.serial}' 单次 PIN 自动解锁失败（当前状态: {after.get('reason')}），"
                "已触发单次护栏立即中止所有后续步骤。"
            )
        logger.info("设备 PIN 自动解锁成功。")
        return UnlockOutcome(
            mode="pin",
            attempted=True,
            unlocked_by_script=True,
            detail="PIN 自动解锁成功（1 次尝试）",
        )

    if mode == "swipe":
        logger.info(
            "检测到设备处于锁屏态（reason={}），开始执行单次滑动亮屏解锁...",
            reason,
        )
        device.wake_screen()
        sleep_fn(0.8)
        device.swipe_up_to_unlock()
        sleep_fn(1.2)

        after = device.check_lock_status()
        if after.get("is_locked"):
            raise DeviceUnlockFailedError(
                f"设备 '{device.serial}' 滑动解锁失败（当前状态: {after.get('reason')}），"
                "请确认已关闭锁屏密码或切回 ANDROID_UNLOCK_MODE=pin。"
            )
        logger.info("设备滑动解锁成功。")
        return UnlockOutcome(
            mode="swipe",
            attempted=True,
            unlocked_by_script=True,
            detail="滑动亮屏解锁成功",
        )

    raise DeviceUnlockFailedError(f"不支持的解锁模式: {mode!r}")


def lock_screen_if_needed(
    device: DeviceController,
    config: UIAutoConfig,
    outcome: UnlockOutcome | None,
) -> bool:
    """若本次任务由脚本自动解锁且启用 `ANDROID_LOCK_AFTER_RUN`，任务结束后自动息屏锁屏。"""
    if not config.lock_after_run:
        return False
    if outcome is None or not outcome.unlocked_by_script:
        return False
    try:
        device.sleep_screen()
        logger.info("任务结束，已通过 KEYCODE_SLEEP 自动息屏锁屏。")
        return True
    except Exception as exc:
        logger.warning("任务结束后自动息屏失败: {}", exc)
        return False
