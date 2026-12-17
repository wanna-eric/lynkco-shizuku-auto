# -*- coding: utf-8 -*-
"""
服务端业务异常与共享安全辅助函数：
- `ServiceError`: 统一可映射 HTTP 状态码与错误码的业务异常；
- `parse_migration_json`: 16 KB 上限、零原样回显泄露、兼容 Android/iOS 的迁移 JSON 解析；
- `assign_schedule_minute`: 错峰调度窗口与自定义时刻校验/分钟分配；
- `encrypt_account_credentials` & `verify_migration_credentials_online`: 凭据加密与在线核验共享逻辑。
"""
from __future__ import annotations

import json
import random
import secrets as std_secrets
from typing import Any, Mapping

from server.crypto import CryptoBox
from server.models import (
    validate_bark_icon,
    validate_bark_key,
    validate_custom_hhmm,
    validate_schedule_window,
    validate_webhook_url,
)
from src.lynkco import login as lynkco_login
from src.lynkco.common import redact_text, register_secret_value

MAX_MIGRATION_JSON_BYTES = 16 * 1024

_WINDOW_RANGES: dict[str, tuple[int, int]] = {
    "early_morning": (390, 510),  # 06:30 - 08:30
    "morning": (510, 630),        # 08:30 - 10:30
    "noon": (690, 810),           # 11:30 - 13:30
}

NOTIFY_CONFIG_TABLE = "accounts"
NOTIFY_CONFIG_COLUMN = "notify_config_enc"


class ServiceError(Exception):
    """统一业务异常，供服务层抛出并由 HTTP 路由映射为标准 JSON 响应。"""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        detail: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = int(status_code)
        self.code = str(code)
        self.message = str(message)
        self.detail = dict(detail) if detail is not None else None


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"forbidden JSON constant: {token}")


def _has_control_chars(value: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 for ch in value)


def _lookup_raw(
    root: Mapping[str, Any],
    keys: tuple[str, ...],
    nested: Mapping[str, Any] | None = None,
) -> Any:
    for key in keys:
        if key in root and root[key] is not None:
            return root[key]
    if nested is not None:
        for key in keys:
            if key in nested and nested[key] is not None:
                return nested[key]
    return None


def _pick_str(
    root: Mapping[str, Any],
    keys: tuple[str, ...],
    *,
    field_label: str,
    nested: Mapping[str, Any] | None = None,
) -> str:
    raw = _lookup_raw(root, keys, nested=nested)
    if raw is None or isinstance(raw, (bool, dict, list)):
        return ""
    if isinstance(raw, str):
        val = raw.strip()
    elif isinstance(raw, (int, float)):
        val = str(raw).strip()
    else:
        return ""
    if not val:
        return ""
    if _has_control_chars(val):
        raise ServiceError(400, "invalid_json_field", f"字段 {field_label} 包含非法控制字符")
    return val


def _pick_bool(root: Mapping[str, Any], keys: tuple[str, ...]) -> bool | None:
    raw = _lookup_raw(root, keys)
    if raw is None:
        return None
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, int) and raw in (0, 1):
        return bool(raw)
    if isinstance(raw, str):
        lowered = raw.strip().lower()
        if lowered in ("true", "1", "yes", "on"):
            return True
        if lowered in ("false", "0", "no", "off"):
            return False
    return None


def _pick_int(
    root: Mapping[str, Any],
    keys: tuple[str, ...],
    *,
    nested: Mapping[str, Any] | None = None,
) -> int | None:
    raw = _lookup_raw(root, keys, nested=nested)
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float):
        return int(raw) if raw.is_integer() else None
    if isinstance(raw, str):
        cleaned = raw.strip()
        if not cleaned:
            return None
        try:
            return int(cleaned)
        except ValueError:
            return None
    return None


def parse_migration_json(raw_json: str) -> dict[str, Any]:
    """
    安全解析 iOS/Android/Web 迁移 JSON：
    - 强制体积上限 16 KB（UTF-8）；
    - 解析失败或校验异常绝不回显原始敏感粘贴文本；
    - 强校验必须同时含 `refreshToken` 与 `deviceId`，拒绝纯静态 `token`；
    - 校验并抽取可选 `doShare`、`energyDelaySec` 与推送渠道配置。
    """
    if not isinstance(raw_json, str):
        raise ServiceError(400, "invalid_json", "迁移 JSON 必须为文本格式")
    if len(raw_json.encode("utf-8")) > MAX_MIGRATION_JSON_BYTES:
        raise ServiceError(400, "json_too_large", "迁移 JSON 体积超过 16 KB 上限")

    cleaned = raw_json.strip()
    if not cleaned:
        raise ServiceError(400, "invalid_json", "迁移 JSON 不能为空")

    try:
        parsed = json.loads(cleaned, parse_constant=_reject_json_constant)
    except (json.JSONDecodeError, ValueError, TypeError, RecursionError):
        raise ServiceError(
            400,
            "invalid_json",
            "迁移 JSON 格式非法，请确认粘贴了完整且合法的 JSON 对象",
        ) from None

    if not isinstance(parsed, dict):
        raise ServiceError(400, "invalid_json", "迁移 JSON 必须是 JSON 对象（形如 {...}）")

    nested_user = parsed.get("user") if isinstance(parsed.get("user"), dict) else None

    refresh_token = _pick_str(
        parsed,
        ("refreshToken", "LYNKCO_REFRESH_TOKEN"),
        field_label="refreshToken",
        nested=nested_user,
    )
    device_id = _pick_str(
        parsed,
        ("deviceId", "LYNKCO_DEVICE_ID"),
        field_label="deviceId",
        nested=nested_user,
    )
    static_token = _pick_str(
        parsed,
        ("token", "LYNKCO_TOKEN"),
        field_label="token",
        nested=nested_user,
    )

    if refresh_token:
        register_secret_value(refresh_token)
    if static_token:
        register_secret_value(static_token)

    if not refresh_token or not device_id:
        if static_token and not refresh_token:
            raise ServiceError(
                400,
                "missing_refresh_token",
                "迁移 JSON 必须包含 refreshToken 与 deviceId，不支持仅导入短期静态 token",
            )
        raise ServiceError(
            400,
            "missing_credentials",
            "迁移 JSON 缺少必需的 refreshToken 或 deviceId",
        )

    if len(refresh_token) > 4096 or len(device_id) > 256:
        raise ServiceError(
            400,
            "invalid_credentials_format",
            "refreshToken 或 deviceId 长度超出允许范围",
        )

    token_expire_at = _pick_int(parsed, ("tokenExpireAt", "expireAt"), nested=nested_user)
    refresh_expire_at = _pick_int(parsed, ("refreshExpireAt",), nested=nested_user)
    do_share = _pick_bool(parsed, ("doShare", "LYNKCO_DO_SHARE"))

    raw_delay = _pick_int(parsed, ("energyDelaySec", "LYNKCO_ENERGY_DELAY"))
    energy_delay_sec: int | None = None
    if raw_delay is not None:
        energy_delay_sec = max(0, min(300, int(raw_delay)))

    bark_key = _pick_str(parsed, ("barkKey", "LYNKCO_BARK_KEY"), field_label="barkKey")
    bark_group = _pick_str(parsed, ("barkGroup", "LYNKCO_BARK_GROUP"), field_label="barkGroup")
    bark_method = _pick_str(parsed, ("barkMethod", "LYNKCO_BARK_METHOD"), field_label="barkMethod")
    bark_ttl = _pick_int(parsed, ("barkTtl", "LYNKCO_BARK_TTL"))
    bark_icon = _pick_str(parsed, ("barkIcon", "LYNKCO_BARK_ICON"), field_label="barkIcon")
    feishu_webhook = _pick_str(
        parsed,
        ("feishuWebhook", "LYNKCO_FEISHU_WEBHOOK", "PUSH_FEI_SHU_WEBHOOK"),
        field_label="feishuWebhook",
    )
    dingtalk_webhook = _pick_str(
        parsed,
        ("dingtalkWebhook", "LYNKCO_DINGTALK_WEBHOOK", "PUSH_DING_TALK_WEBHOOK"),
        field_label="dingtalkWebhook",
    )
    wecom_webhook = _pick_str(
        parsed,
        ("wecomWebhook", "LYNKCO_WECOM_WEBHOOK", "PUSH_WE_COM_WEBHOOK"),
        field_label="wecomWebhook",
    )

    for secret_val in (bark_key, feishu_webhook, dingtalk_webhook, wecom_webhook):
        if secret_val:
            register_secret_value(secret_val)

    notify_config: dict[str, Any] = {}
    try:
        if bark_key:
            notify_config["barkKey"] = validate_bark_key(bark_key)
        if bark_group:
            if len(bark_group) > 64:
                raise ValueError("barkGroup 长度不能超过 64")
            notify_config["barkGroup"] = bark_group
        if bark_method:
            lowered_method = bark_method.lower()
            if lowered_method not in ("get", "post"):
                raise ValueError("barkMethod 仅支持 get 或 post")
            notify_config["barkMethod"] = lowered_method
        if bark_ttl is not None:
            if not (0 <= bark_ttl <= 86400):
                raise ValueError("barkTtl 必须在 0 到 86400 之间")
            notify_config["barkTtl"] = int(bark_ttl)
        if bark_icon:
            notify_config["barkIcon"] = validate_bark_icon(bark_icon)
        if feishu_webhook:
            notify_config["feishuWebhook"] = validate_webhook_url("feishu", feishu_webhook)
        if dingtalk_webhook:
            notify_config["dingtalkWebhook"] = validate_webhook_url("dingtalk", dingtalk_webhook)
        if wecom_webhook:
            notify_config["wecomWebhook"] = validate_webhook_url("wecom", wecom_webhook)
    except ValueError as exc:
        raise ServiceError(
            400,
            "invalid_notify_config",
            redact_text(str(exc)),
        ) from None

    return {
        "refreshToken": refresh_token,
        "deviceId": device_id,
        "token": static_token,
        "tokenExpireAt": token_expire_at,
        "refreshExpireAt": refresh_expire_at,
        "do_share": do_share,
        "energy_delay_sec": energy_delay_sec,
        "notify_config": notify_config,
    }


def assign_schedule_minute(
    run_mode: str,
    window: str,
    custom_hhmm: str | None = None,
    *,
    rng: random.Random | None = None,
) -> tuple[str, int]:
    """校验调度窗口与当前运行模式边界，并分配北京时间一天中的分钟偏移 `[0..1439]`。"""
    allow_custom = run_mode == "self_hosted"
    try:
        normalized_window = validate_schedule_window(window, allow_custom=allow_custom)
    except ValueError as exc:
        raise ServiceError(400, "invalid_schedule_window", str(exc)) from None

    if normalized_window == "custom":
        if not custom_hhmm:
            raise ServiceError(400, "invalid_schedule_window", "custom 调度窗口必须提供 custom_hhmm")
        try:
            hour, minute = validate_custom_hhmm(custom_hhmm)
        except ValueError as exc:
            raise ServiceError(400, "invalid_schedule_window", str(exc)) from None
        return normalized_window, hour * 60 + minute

    low, high = _WINDOW_RANGES[normalized_window]
    chosen_rng = rng if rng is not None else std_secrets.SystemRandom()
    return normalized_window, int(chosen_rng.randint(low, high))


def encrypt_account_credentials(
    crypto: CryptoBox,
    account_id: str,
    *,
    token: str,
    refresh_token: str,
    device_id: str,
) -> tuple[str, str, str]:
    """使用严格表/行/列 AAD 绑定加密用户高敏凭据字段。"""
    token_enc = crypto.encrypt_field(
        token,
        table="accounts",
        record_id=account_id,
        column="token_enc",
    )
    refresh_token_enc = crypto.encrypt_field(
        refresh_token,
        table="accounts",
        record_id=account_id,
        column="refresh_token_enc",
    )
    device_id_enc = crypto.encrypt_field(
        device_id,
        table="accounts",
        record_id=account_id,
        column="device_id_enc",
    )
    return token_enc, refresh_token_enc, device_id_enc


def verify_migration_credentials_online(
    refresh_token_value: str,
    device_id: str,
    *,
    secrets: Mapping[str, str],
    session: Any = None,
) -> tuple[dict[str, Any], str]:
    """
    在线静默续期校验 `refreshToken + deviceId`，再调用 `get_user_info` 获取唯一领克账号 ID。
    返回 `(refreshed_auth_dict, lynkco_user_id)`。
    """
    try:
        refreshed = lynkco_login.refresh_token(
            refresh_token_value,
            device_id,
            session=session,
            secrets=secrets,
        )
    except Exception as exc:
        safe_msg = redact_text(str(exc), extra_secrets=(refresh_token_value,))
        raise ServiceError(
            401,
            "invalid_credentials",
            f"迁移 JSON 中的 refreshToken 在线校验失败或已过期：{safe_msg}",
        ) from None

    active_token = str(refreshed.get("token") or "").strip()
    if not active_token:
        raise ServiceError(401, "invalid_credentials", "续期未返回有效的 access token")

    try:
        user_info = lynkco_login.get_user_info(
            active_token,
            device_id,
            session=session,
            secrets=secrets,
        )
    except Exception as exc:
        safe_msg = redact_text(str(exc), extra_secrets=(refresh_token_value, active_token))
        raise ServiceError(
            401,
            "invalid_credentials",
            f"无法查询领克账号信息，请确认凭据有效：{safe_msg}",
        ) from None

    lynkco_uid = str(user_info.get("id") or "").strip()
    if not lynkco_uid:
        raise ServiceError(502, "user_info_failed", "领克接口未返回有效的账号标识")

    return refreshed, lynkco_uid
