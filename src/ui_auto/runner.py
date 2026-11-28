# -*- coding: utf-8 -*-
"""
Android UI 控件树自动化顶层 CLI：
- `python -m src.ui_auto.runner --test-bark`     发送一条 Bark 连通性测试推送（不连接手机）
- `python -m src.ui_auto.runner --check-device`  只读连通性与锁屏态检测（零点击、不启动 App）
- `python -m src.ui_auto.runner --dry-run`       只读 XML 匹配与红框预览图生成（零点击）
- `python -m src.ui_auto.runner`                 执行完整容错状态机（含自动解锁/弹窗免疫/跑完息屏/通知）
"""
from __future__ import annotations

import argparse
from datetime import datetime
import json
import sys

from loguru import logger

from src.lynkco.common import env_bool_str, env_value, load_project_env, setup_logging
from src.lynkco.notify import send_bark_notification, send_notifications

from .config import UIAutoConfigError, load_rules, load_ui_config
from .daily_state import is_done_today
from .device import (
    AUTO_LOOPBACK_SERIAL,
    DeviceController,
    DeviceError,
    DeviceNotConnectedError,
)
from .workflow import UIWorkflowRunner, run_dry_run


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m src.ui_auto.runner",
        description="ADB + uiautomator2 纯控件树自动化运行入口",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--test-bark",
        action="store_true",
        help="发送一条 Bark 连通性测试消息（校验 group/ttl/GET 参数，不操作手机）",
    )
    mode.add_argument(
        "--notify-adb-offline",
        metavar="REASON",
        default="",
        help="发送回环 ADB 断连告警推送（供 Termux 调度脚本在无可用设备时调用，不连接手机）",
    )
    mode.add_argument(
        "--check-done-only",
        action="store_true",
        help="仅检查 workspace/daily_done.json 今日是否已完成（已完成返回 0，未完成返回 3，不连接设备）",
    )
    mode.add_argument(
        "--check-device",
        action="store_true",
        help="只读校验 ANDROID_SERIAL 连通性、分辨率、当前前台包名与锁屏态（严禁触发点击或启动 App）",
    )
    mode.add_argument(
        "--dry-run",
        action="store_true",
        help="读取当前页面 XML 测试规则匹配并输出红框高亮预览图，严禁执行任何点击",
    )
    parser.add_argument("--serial", default="", help="显式指定设备序列号（或 auto-loopback，覆盖 .env）")
    parser.add_argument("--rules", default="", help="显式指定规则 JSON 路径（默认 src/ui_auto/rules.json）")
    parser.add_argument(
        "--skip-if-done",
        action="store_true",
        help="若 workspace/daily_done.json 记录今日签到与分享均已完成，直接跳过（不连设备、不亮屏解锁）",
    )
    parser.add_argument(
        "--notify-on-skip",
        action="store_true",
        help="配合 --check-done-only 使用：若当日已完成且配置了 UI_NOTIFY_ON_SKIP=true，则发送轻量跳过通知",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="忽略当日完成状态锁，强制重新执行任务",
    )
    parser.add_argument("--no-share", action="store_true", help="跳过帖子转发/分享步骤")
    parser.add_argument("--no-notify", action="store_true", help="跳过通知推送")
    parser.add_argument("--no-file-log", action="store_true", help="仅输出控制台日志，不写日志文件")
    return parser


def run_test_bark() -> int:
    """发送一条 Bark 测试通知（不连接手机）。"""
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    icon = env_value("LYNKCO_BARK_ICON") or None
    resp = send_bark_notification(
        title="领克自动化 / Bark 测试",
        markdown_body=f"连通性测试成功\n时间：{now_str}\n校验参数：group & ttl",
        icon=icon,
    )
    if resp.get("skipped"):
        logger.error("未配置 LYNKCO_BARK_KEY，无法执行 Bark 测试推送。")
        return 1
    logger.info("Bark 测试推送返回: {}", json.dumps(resp, ensure_ascii=False))
    return 0


def send_adb_offline_alert(reason: str) -> int:
    """通过 src.lynkco.notify 发送回环 ADB 断连/不可用告警，避免定时任务静默失效。"""
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    icon = env_value("LYNKCO_BARK_ICON") or None
    body = (
        f"时间：{now_str}\n"
        f"原因：{reason}\n"
        "建议：打开手机「设置 -> 开发者选项 -> 无线调试」，确认端口后在 Termux 重新执行 adb connect 127.0.0.1:<端口>。"
    )
    results = send_notifications(
        title="领克App · 回环ADB断连告警",
        markdown_body=body,
        icon=icon,
    )
    logger.info("ADB 断连告警推送结果: {}", json.dumps(results, ensure_ascii=False))
    sent_any = any(not item.get("skipped") for item in results.values())
    return 0 if sent_any else 1


def send_daily_skip_notice_if_enabled(record: dict[str, object]) -> dict[str, object]:
    """当 UI_NOTIFY_ON_SKIP=true 时，命中当日防重跳过后发送轻量通知（不连设备、不亮屏）。"""
    if env_bool_str("UI_NOTIFY_ON_SKIP", default=False) != "true":
        return {"skipped": True}
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    icon = env_value("LYNKCO_BARK_ICON") or None
    body = (
        f"状态：skipped_already_done\n"
        f"日期：{record.get('date', '')}\n"
        f"上次完成：{record.get('completed_at') or record.get('run_id') or ''}\n"
        f"触发时间：{now_str}\n"
        "说明：命中当日防重状态锁，已跳过未触发亮屏解锁。"
    )
    results = send_notifications(
        title="领克App · 今日任务已跳过",
        markdown_body=body,
        icon=icon,
    )
    logger.info("当日跳过轻量通知推送结果: {}", json.dumps(results, ensure_ascii=False))
    return results


def main(argv: list[str] | None = None) -> int:
    load_project_env()
    parser = build_parser()
    args = parser.parse_args(argv)
    setup_logging(enable_file=not args.no_file_log)

    try:
        if args.test_bark:
            return run_test_bark()

        if args.notify_adb_offline:
            return send_adb_offline_alert(args.notify_adb_offline)

        cfg = load_ui_config(
            serial_override=args.serial or None,
            rules_file_override=args.rules or None,
            require_rules=not (args.check_device or args.check_done_only),
        )
        state_file = cfg.daily_state_file or (cfg.runs_dir.parent / "daily_done.json")

        if args.check_done_only:
            done, record = is_done_today(state_file)
            if done:
                logger.info("今日任务已完成（date={} run_id={}）。", record.get("date"), record.get("run_id"))
                if args.notify_on_skip and not args.no_notify:
                    send_daily_skip_notice_if_enabled(record)
                return 0
            return 3

        if (
            args.skip_if_done
            and not args.force
            and not args.check_device
            and not args.dry_run
        ):
            done, record = is_done_today(state_file)
            if done:
                logger.info(
                    "今日（{}）签到与分享均已完成（run_id={}），--skip-if-done 生效，直接退出（未连接设备、未亮屏解锁）。",
                    record.get("date"),
                    record.get("run_id"),
                )
                if not args.no_notify:
                    send_daily_skip_notice_if_enabled(record)
                return 0

        try:
            device = DeviceController.connect(cfg.serial)
        except DeviceNotConnectedError as exc:
            if (
                cfg.serial.lower() == AUTO_LOOPBACK_SERIAL
                and not args.check_device
                and not args.dry_run
                and not args.no_notify
            ):
                send_adb_offline_alert(str(exc))
            raise

        if args.check_device:
            snapshot = device.get_device_snapshot()
            logger.info(
                "只读设备连通性检查通过:\n{}",
                json.dumps(snapshot, ensure_ascii=False, indent=2),
            )
            return 0

        rules_doc = load_rules(cfg.rules_file)
        if args.dry_run:
            run_dry_run(device, rules_doc, runs_dir=cfg.runs_dir)
            return 0

        runner = UIWorkflowRunner(device, cfg, rules_doc)
        result = runner.run(do_share=not args.no_share, do_notify=not args.no_notify)
        return 0 if result["status"] == "success" else 1
    except (UIAutoConfigError, DeviceError) as exc:
        logger.error("执行中止: {}", exc)
        return 1
    except Exception:
        logger.exception("运行出现未捕获异常")
        return 1


if __name__ == "__main__":
    sys.exit(main())
