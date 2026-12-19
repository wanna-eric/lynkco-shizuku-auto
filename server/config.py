# -*- coding: utf-8 -*-
"""
服务端配置解析与安全校验模块：
- 统一东八区（Asia/Shanghai，UTC+8）自然日时钟（Windows 缺 tzdata 自动回退固定 +08:00）；
- `RUN_MODE=public` 与 `RUN_MODE=self_hosted` 双模式强边界校验；
- 自部署 Bark 基础地址校验（允许局域网/Docker 内部地址，始终阻断云元数据 SSRF）。
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone, tzinfo
import ipaddress
import os
from pathlib import Path
import socket
from typing import Callable, Mapping
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from server.crypto import decode_master_key
from src.lynkco.common import register_secret_value

PROJECT_ROOT = Path(__file__).resolve().parents[1]

_VALID_RUN_MODES = ("self_hosted", "public")
_METADATA_HOSTNAMES = frozenset(
    {
        "169.254.169.254",
        "metadata.google.internal",
        "metadata.goog",
        "metadata",
        "instance-data",
        "100.100.100.200",
        "fd00:ec2::254",
    }
)
_WEAK_ADMIN_TOKENS = frozenset(
    {
        "changeme-changeme-changeme",
        "replace-with-your-admin-token",
        "your-admin-token-placeholder",
        "admin-token-placeholder-1234",
    }
)


def _resolve_shanghai_tz() -> tzinfo:
    try:
        return ZoneInfo("Asia/Shanghai")
    except (ZoneInfoNotFoundError, ModuleNotFoundError):
        return timezone(timedelta(hours=8), name="Asia/Shanghai")


SHANGHAI_TZ: tzinfo = _resolve_shanghai_tz()


def now_shanghai(clock: Callable[[], datetime | float | int] | None = None) -> datetime:
    """获取当前北京时间（Asia/Shanghai），支持测试注入自定义时钟。"""
    if clock is None:
        return datetime.now(SHANGHAI_TZ)
    val = clock()
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        return datetime.fromtimestamp(val, tz=SHANGHAI_TZ)
    if isinstance(val, datetime):
        if val.tzinfo is None:
            return val.replace(tzinfo=SHANGHAI_TZ)
        return val.astimezone(SHANGHAI_TZ)
    raise TypeError("clock 必须返回 datetime 或 Unix 时间戳")


def today_shanghai_str(clock: Callable[[], datetime | float | int] | None = None) -> str:
    """返回北京时间 YYYY-MM-DD 日期字符串。"""
    return now_shanghai(clock).strftime("%Y-%m-%d")


def _check_not_cloud_metadata_host(raw_host: str) -> None:
    host = raw_host.strip("[]").rstrip(".").lower()
    if not host:
        raise ValueError("URL 缺少有效主机名")
    if host in _METADATA_HOSTNAMES or host.endswith(".metadata.google.internal"):
        raise ValueError(f"禁止访问云元数据主机：{host}")

    ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address | None = None
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        # 兜底识别十进制整数 / 十六进制 / 八进制 IPv4 变形（如 2852039166 / 0xa9fea9fe）
        try:
            packed = socket.inet_aton(host)
            ip_obj = ipaddress.IPv4Address(packed)
        except OSError:
            ip_obj = None

    if ip_obj is not None:
        if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
            ip_obj = ip_obj.ipv4_mapped
        if (
            ip_obj.is_link_local
            or ip_obj.is_unspecified
            or ip_obj.is_multicast
            or str(ip_obj) in _METADATA_HOSTNAMES
        ):
            raise ValueError(f"禁止使用链路本地/元数据或未指定 IP 地址：{ip_obj}")


def validate_self_hosted_bark_url(url: str) -> str:
    """
    校验 `SELF_HOSTED_BARK_BASE_URL`：
    仅允许 http:// 或 https://，允许局域网与 Docker 内部主机名，
    但始终阻断 169.254.169.254 / metadata.google.internal 等云元数据地址。
    """
    if not isinstance(url, str):
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 必须为字符串")
    cleaned = url.strip()
    if not cleaned:
        return ""
    if any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 包含非法空白或控制字符")

    parsed = urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 仅允许 http:// 或 https:// 协议")
    if parsed.username or parsed.password or "@" in parsed.netloc:
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 不允许携带内嵌凭据")
    if parsed.query or parsed.fragment:
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 不允许包含查询参数或片段")

    hostname = parsed.hostname
    if not hostname:
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 缺少主机名")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 端口号非法") from exc
    if port is not None and not (1 <= port <= 65535):
        raise ValueError("SELF_HOSTED_BARK_BASE_URL 端口号超出范围")

    _check_not_cloud_metadata_host(hostname)

    normalized_path = parsed.path.rstrip("/")
    return f"{scheme}://{parsed.netloc}{normalized_path}"


def _validate_http_url(url: str, *, env_name: str) -> str:
    cleaned = url.strip()
    if not cleaned:
        return ""
    if any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise ValueError(f"{env_name} 包含非法空白或控制字符")
    parsed = urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        raise ValueError(f"{env_name} 仅允许 http:// 或 https://")
    if parsed.username or parsed.password or "@" in parsed.netloc:
        raise ValueError(f"{env_name} 不允许包含内嵌凭据")
    if not parsed.hostname:
        raise ValueError(f"{env_name} 缺少主机名")
    _check_not_cloud_metadata_host(parsed.hostname)
    return cleaned.rstrip("/")


def _env_str(source: Mapping[str, str], name: str, default: str = "") -> str:
    raw = source.get(name)
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    return default


def _env_bool(source: Mapping[str, str], name: str, default: bool) -> bool:
    raw = _env_str(source, name).lower()
    if not raw:
        return default
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    raise ValueError(f"环境变量 {name} 布尔值非法：{raw}")


def _env_int(
    source: Mapping[str, str],
    name: str,
    default: int,
    *,
    min_value: int = 1,
) -> int:
    raw = _env_str(source, name)
    if not raw:
        return default
    try:
        parsed = int(raw)
    except ValueError as exc:
        raise ValueError(f"环境变量 {name} 必须为整数：{raw}") from exc
    if parsed < min_value:
        raise ValueError(f"环境变量 {name} 不能小于 {min_value}")
    return parsed


def _resolve_path(raw: str, default_path: Path) -> Path:
    if not raw:
        return default_path
    candidate = Path(raw)
    return candidate if candidate.is_absolute() else (PROJECT_ROOT / candidate).resolve()


def _validate_admin_token(token: str, *, run_mode: str) -> str:
    hint = "请使用 `openssl rand -base64 32` 生成高熵 SERVER_ADMIN_TOKEN"
    if not token:
        raise ValueError(f"SERVER_ADMIN_TOKEN 不能为空：{hint}")
    if any(ch.isspace() for ch in token):
        raise ValueError("SERVER_ADMIN_TOKEN 不能包含空白字符")
    if run_mode == "public":
        if len(token) < 24:
            raise ValueError(f"public 模式要求 SERVER_ADMIN_TOKEN 长度至少 24 字符：{hint}")
        if len(set(token)) < 8 or token.lower() in _WEAK_ADMIN_TOKENS:
            raise ValueError(f"public 模式拒绝低熵或占位 SERVER_ADMIN_TOKEN：{hint}")
    return token


@dataclass(frozen=True)
class ServerConfig:
    run_mode: str
    master_key_bytes: bytes
    admin_token: str
    data_dir: Path
    db_path: Path
    log_dir: Path
    public_base_url: str
    require_invite_code: bool
    max_accounts: int
    cookie_secure: bool
    self_hosted_bark_base_url: str
    admin_bark_key: str
    admin_webhook_url: str
    manual_cooldown_sec: int
    manual_daily_limit: int
    scheduler_poll_interval_sec: int
    invite_ed25519_private_key: str = ""


def load_server_config(env: Mapping[str, str] | None = None) -> ServerConfig:
    """从环境变量映射解析并校验服务端配置，不合规时 fail-fast 抛 ValueError。"""
    source = os.environ if env is None else env

    run_mode = _env_str(source, "RUN_MODE", "self_hosted").lower()
    if run_mode not in _VALID_RUN_MODES:
        raise ValueError(f"RUN_MODE 必须为 self_hosted 或 public，当前值：{run_mode!r}")

    raw_master_key = _env_str(source, "SERVER_MASTER_KEY")
    master_key_bytes = decode_master_key(raw_master_key)
    if run_mode == "public" and master_key_bytes == b"\x00" * 32:
        raise ValueError("public 模式拒绝全零 SERVER_MASTER_KEY：请使用 `openssl rand -base64 32` 生成")
    admin_token = _validate_admin_token(
        _env_str(source, "SERVER_ADMIN_TOKEN"),
        run_mode=run_mode,
    )

    data_dir = _resolve_path(_env_str(source, "SERVER_DATA_DIR"), PROJECT_ROOT / "data")
    db_path = _resolve_path(_env_str(source, "SERVER_DB_PATH"), data_dir / "lynkco_server.db")
    log_dir = _resolve_path(_env_str(source, "SERVER_LOG_DIR"), data_dir / "logs")

    raw_public_url = _env_str(source, "PUBLIC_BASE_URL") or _env_str(
        source, "SERVER_PUBLIC_BASE_URL"
    )
    public_base_url = _validate_http_url(raw_public_url, env_name="PUBLIC_BASE_URL")

    is_public = run_mode == "public"
    require_invite_code = True if is_public else _env_bool(source, "REQUIRE_INVITE_CODE", False)
    cookie_secure = True if is_public else _env_bool(source, "COOKIE_SECURE", False)
    max_accounts = _env_int(
        source,
        "MAX_ACCOUNTS",
        50 if is_public else 20,
        min_value=1,
    )

    raw_bark_base = _env_str(source, "SELF_HOSTED_BARK_BASE_URL")
    validated_bark_base = validate_self_hosted_bark_url(raw_bark_base) if raw_bark_base else ""
    self_hosted_bark_base_url = "" if is_public else validated_bark_base

    admin_bark_key = _env_str(source, "ADMIN_BARK_KEY")
    raw_admin_webhook = _env_str(source, "ADMIN_WEBHOOK_URL")
    admin_webhook_url = (
        _validate_http_url(raw_admin_webhook, env_name="ADMIN_WEBHOOK_URL")
        if raw_admin_webhook
        else ""
    )

    manual_cooldown_sec = _env_int(
        source,
        "MANUAL_COOLDOWN_SEC",
        180 if is_public else 30,
        min_value=0,
    )
    if is_public and manual_cooldown_sec < 180:
        manual_cooldown_sec = 180
    manual_daily_limit = _env_int(
        source,
        "MANUAL_DAILY_LIMIT",
        5 if is_public else 50,
        min_value=1,
    )
    if is_public and manual_daily_limit > 5:
        manual_daily_limit = 5

    scheduler_poll_interval_sec = _env_int(
        source,
        "SCHEDULER_POLL_INTERVAL_SEC",
        30,
        min_value=1,
    )

    invite_ed25519_private_key = _env_str(source, "INVITE_ED25519_PRIVATE_KEY")

    for secret_val in (
        raw_master_key,
        admin_token,
        admin_bark_key,
        admin_webhook_url,
        invite_ed25519_private_key,
    ):
        if secret_val:
            register_secret_value(secret_val)

    return ServerConfig(
        run_mode=run_mode,
        master_key_bytes=master_key_bytes,
        admin_token=admin_token,
        data_dir=data_dir,
        db_path=db_path,
        log_dir=log_dir,
        public_base_url=public_base_url,
        require_invite_code=require_invite_code,
        max_accounts=max_accounts,
        cookie_secure=cookie_secure,
        self_hosted_bark_base_url=self_hosted_bark_base_url,
        admin_bark_key=admin_bark_key,
        admin_webhook_url=admin_webhook_url,
        manual_cooldown_sec=manual_cooldown_sec,
        manual_daily_limit=manual_daily_limit,
        scheduler_poll_interval_sec=scheduler_poll_interval_sec,
        invite_ed25519_private_key=invite_ed25519_private_key,
    )
