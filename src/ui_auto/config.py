# -*- coding: utf-8 -*-
"""
UI 自动化配置加载与规则 Schema 校验：
- 强制要求显式配置 `ANDROID_SERIAL`（来自命令行 `--serial` 或 `.env`），杜绝多设备串线；
- 支持 `ANDROID_UNLOCK_MODE`（`pin` | `swipe` | `abort`）、`ANDROID_UNLOCK_PIN` 与 `ANDROID_LOCK_AFTER_RUN`；
- 复用 `src.lynkco.common` 的 `.env` 加载、日志配置与 `workspace/` 路径约定。
"""
from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any

from src.lynkco.common import PROJECT_ROOT, env_bool_str, env_value, get_workspace_dir

DEFAULT_RULES_FILE = PROJECT_ROOT / "src" / "ui_auto" / "rules.json"
RULES_SCHEMA_VERSION = 1
VALID_UNLOCK_MODES = ("pin", "swipe", "abort")


class UIAutoConfigError(RuntimeError):
    """UI 自动化配置缺失或格式非法。"""


@dataclass(frozen=True)
class UIAutoConfig:
    serial: str
    app_package: str
    rules_file: Path
    step_timeout: float
    max_popup_dismiss: int
    max_fallback_retries: int
    dumps_dir: Path
    runs_dir: Path
    unlock_mode: str = "pin"
    unlock_pin: str = ""
    lock_after_run: bool = True
    daily_state_file: Path | None = None


def _parse_positive_float(name: str, default: float) -> float:
    raw = env_value(name)
    if not raw:
        return default
    try:
        val = float(raw)
        return val if val > 0 else default
    except ValueError:
        return default


def _parse_non_negative_int(name: str, default: int) -> int:
    raw = env_value(name)
    if not raw:
        return default
    try:
        val = int(raw)
        return val if val >= 0 else default
    except ValueError:
        return default


def resolve_rules_file(rules_file_override: Path | str | None = None) -> Path:
    if rules_file_override is not None and str(rules_file_override).strip():
        candidate = Path(rules_file_override)
        return candidate if candidate.is_absolute() else (PROJECT_ROOT / candidate).resolve()
    configured = env_value("UI_RULES_FILE")
    if configured:
        candidate = Path(configured)
        return candidate if candidate.is_absolute() else (PROJECT_ROOT / candidate).resolve()
    return DEFAULT_RULES_FILE


def load_rules(rules_path: Path | str | None = None) -> dict[str, Any]:
    """读取并规范化 `rules.json`（兼容旧版 `popups` 与扩展版 `popup_dismiss_rules` / `popup_exclude_markers`）。"""
    path = resolve_rules_file(rules_path)
    if not path.is_file():
        raise UIAutoConfigError(f"未找到控件规则文件: {path}")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        raise UIAutoConfigError(f"读取控件规则文件失败 ({path}): {exc}") from exc

    if not isinstance(raw, dict):
        raise UIAutoConfigError(f"控件规则文件根节点必须为 JSON 对象: {path}")

    popups = raw.get("popups") if isinstance(raw.get("popups"), list) else []
    popup_dismiss_rules = (
        raw.get("popup_dismiss_rules")
        if isinstance(raw.get("popup_dismiss_rules"), list)
        else []
    )
    popup_exclude_markers = (
        raw.get("popup_exclude_markers")
        if isinstance(raw.get("popup_exclude_markers"), list)
        else []
    )
    pages = raw.get("pages") if isinstance(raw.get("pages"), dict) else {}
    steps = raw.get("steps") if isinstance(raw.get("steps"), dict) else {}

    return {
        "schema_version": int(raw.get("schema_version") or RULES_SCHEMA_VERSION),
        "description": str(raw.get("description") or ""),
        "app_package": str(raw.get("app_package") or "").strip(),
        "popups": popups,
        "popup_dismiss_rules": popup_dismiss_rules,
        "popup_exclude_markers": popup_exclude_markers,
        "pages": pages,
        "steps": steps,
    }


def load_ui_config(
    *,
    serial_override: str | None = None,
    rules_file_override: Path | str | None = None,
    require_rules: bool = False,
) -> UIAutoConfig:
    """加载 UI 自动化配置并强制校验 `ANDROID_SERIAL` 与 `ANDROID_UNLOCK_MODE`。"""
    serial = (serial_override or "").strip() or env_value("ANDROID_SERIAL")
    if not serial:
        raise UIAutoConfigError(
            "缺少必需的设备序列号 ANDROID_SERIAL。请在根目录 .env 中显式配置 "
            "ANDROID_SERIAL=<目标设备序列号>（或传 --serial），严禁盲连默认设备。"
        )

    unlock_mode = env_value("ANDROID_UNLOCK_MODE", "pin").lower()
    if unlock_mode not in VALID_UNLOCK_MODES:
        raise UIAutoConfigError(
            f"ANDROID_UNLOCK_MODE 配置值非法: {unlock_mode!r}，仅支持 {', '.join(VALID_UNLOCK_MODES)}。"
        )
    unlock_pin = env_value("ANDROID_UNLOCK_PIN")
    lock_after_run = env_bool_str("ANDROID_LOCK_AFTER_RUN", default=True) == "true"

    rules_file = resolve_rules_file(rules_file_override)
    rules_app_pkg = ""
    if rules_file.is_file():
        rules_app_pkg = load_rules(rules_file).get("app_package", "")
    elif require_rules:
        raise UIAutoConfigError(f"未找到控件规则文件: {rules_file}")

    app_package = env_value("UI_APP_PACKAGE") or rules_app_pkg
    workspace = get_workspace_dir()

    return UIAutoConfig(
        serial=serial,
        app_package=app_package,
        rules_file=rules_file,
        step_timeout=_parse_positive_float("UI_STEP_TIMEOUT", 20.0),
        max_popup_dismiss=_parse_non_negative_int("UI_MAX_POPUP_DISMISS", 5),
        max_fallback_retries=_parse_non_negative_int("UI_MAX_FALLBACK_RETRIES", 2),
        dumps_dir=workspace / "ui_dumps",
        runs_dir=workspace / "ui_runs",
        unlock_mode=unlock_mode,
        unlock_pin=unlock_pin,
        lock_after_run=lock_after_run,
        daily_state_file=workspace / "daily_done.json",
    )
