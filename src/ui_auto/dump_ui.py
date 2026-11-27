# -*- coding: utf-8 -*-
"""
真实页面控件树采集辅助脚本：
手动在手机上打开目标页面（home / sign / post / share_sheet）后执行：
    python -m src.ui_auto.dump_ui --tag home
将当前页面完整原生 XML、截屏、元信息及交互节点摘要导出至 `workspace/ui_dumps/`，
绝不执行任何点击或启动 App 操作。
"""
from __future__ import annotations

import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import sys
from typing import Any

from loguru import logger

from src.lynkco.common import load_project_env, setup_logging

from .config import UIAutoConfigError, load_ui_config
from .device import DeviceController, DeviceError
from .selectors import extract_nodes_summary

_SAFE_TAG_RE = re.compile(r"[^A-Za-z0-9_-]+")


def sanitize_tag(tag: str) -> str:
    cleaned = _SAFE_TAG_RE.sub("_", (tag or "").strip()).strip("_")
    return cleaned or "page"


def dump_current_ui(
    device: DeviceController,
    *,
    tag: str,
    dumps_dir: Path,
) -> dict[str, Any]:
    """只读导出当前界面 XML、截屏、元数据与交互节点摘要。"""
    safe_tag = sanitize_tag(tag)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_dir = dumps_dir / f"{ts}_{safe_tag}"
    out_dir.mkdir(parents=True, exist_ok=True)

    snapshot = device.get_device_snapshot()
    xml_text = device.dump_hierarchy(compressed=False)
    nodes_summary = extract_nodes_summary(xml_text)

    xml_path = out_dir / "hierarchy.xml"
    img_path = out_dir / "screen.png"
    summary_path = out_dir / "nodes_summary.json"
    meta_path = out_dir / "meta.json"

    xml_path.write_text(xml_text, encoding="utf-8")
    shot_saved = device.save_screenshot(img_path)
    summary_path.write_text(
        json.dumps(nodes_summary, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    meta = {
        "tag": safe_tag,
        "captured_at": datetime.now().astimezone().isoformat(),
        "snapshot": snapshot,
        "summary_node_count": len(nodes_summary),
        "files": {
            "hierarchy": str(xml_path),
            "screenshot": str(img_path) if shot_saved else "",
            "nodes_summary": str(summary_path),
        },
    }
    meta_path.write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    logger.info(
        "页面采集完成: tag={} package={} activity={} interactive_nodes={} out_dir={}",
        safe_tag,
        snapshot["current_app"].get("package", ""),
        snapshot["current_app"].get("activity", ""),
        len(nodes_summary),
        out_dir,
    )
    return {
        "out_dir": str(out_dir),
        "meta_path": str(meta_path),
        "xml_path": str(xml_path),
        "screenshot_path": str(img_path),
        "summary_path": str(summary_path),
        "summary_node_count": len(nodes_summary),
        "snapshot": snapshot,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m src.ui_auto.dump_ui",
        description="只读导出当前安卓页面原生 XML 控件树、截屏与节点摘要（零点击）",
    )
    parser.add_argument(
        "--tag",
        required=True,
        help="页面标签，建议依次使用：home / sign / post / share_sheet",
    )
    parser.add_argument("--serial", default="", help="覆盖 .env 中的 ANDROID_SERIAL")
    parser.add_argument("--no-file-log", action="store_true", help="仅控制台输出，不写日志文件")
    return parser


def main(argv: list[str] | None = None) -> int:
    load_project_env()
    parser = build_parser()
    args = parser.parse_args(argv)
    setup_logging(enable_file=not args.no_file_log)

    try:
        cfg = load_ui_config(serial_override=args.serial or None)
        device = DeviceController.connect(cfg.serial)
        dump_current_ui(device, tag=args.tag, dumps_dir=cfg.dumps_dir)
        return 0
    except (UIAutoConfigError, DeviceError) as exc:
        logger.error("采集失败: {}", exc)
        return 1
    except Exception:
        logger.exception("采集出现未捕获异常")
        return 1


if __name__ == "__main__":
    sys.exit(main())
