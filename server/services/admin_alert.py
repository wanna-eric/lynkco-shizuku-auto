# -*- coding: utf-8 -*-
"""
管理员实时运维告警服务：
- 支持在 `/admin` 后台直接配置并 AES-256-GCM 加密存库，也兼容 `.env.server` 的
  `ADMIN_BARK_KEY` / `ADMIN_WEBHOOK_URL`（数据库配置优先，清库回退环境变量）；
- 支持 Bark（含 iOS Time-Sensitive 锁屏强提醒与点击直达 `/admin#system`）及飞书 / 钉钉 / 企业微信 Webhook；
- 标题、正文与异常日志全量经过 `redact_text` 脱敏，对外状态接口严格零明文。
"""
from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

from loguru import logger

from server.config import ServerConfig, now_shanghai
from src.lynkco.common import redact_text, register_secret_value
from src.lynkco.notify import (
    send_bark_notification,
    send_dingtalk_notification,
    send_feishu_notification,
    send_wecom_notification,
)

_SETTING_BARK_KEY_ENC = "admin_alert_bark_key_enc"
_SETTING_WEBHOOK_ENC = "admin_alert_webhook_url_enc"
_SETTING_BARK_GROUP = "admin_alert_bark_group"
_AAD_BARK_KEY = "system_settings:admin_alert:bark_key"
_AAD_WEBHOOK_URL = "system_settings:admin_alert:webhook_url"
_DEFAULT_BARK_GROUP = "轻云签运维"


def detect_webhook_channel(url: str) -> str | None:
    host = (urlparse(url).hostname or "").lower()
    if host in ("open.feishu.cn", "open.larksuite.com"):
        return "feishu"
    if host == "oapi.dingtalk.com":
        return "dingtalk"
    if host == "qyapi.weixin.qq.com":
        return "wecom"
    return None


_detect_webhook_channel = detect_webhook_channel


class AdminAlertService:
    """面向管理员的全局熔断与运维异常实时告警发送器。"""

    def __init__(
        self,
        config: ServerConfig,
        *,
        db: Any = None,
        crypto: Any = None,
        clock: Any = None,
    ) -> None:
        self.config = config
        self.db = db
        self.crypto = crypto
        self.clock = clock
        if config.admin_bark_key:
            register_secret_value(config.admin_bark_key)
        if config.admin_webhook_url:
            register_secret_value(config.admin_webhook_url)
        # 预加载已入库的密文并注册脱敏缓存
        self._load_effective_channels()

    def _decrypt_setting(self, key: str, column: str, conn: Any = None) -> str:
        if self.db is None or self.crypto is None:
            return ""
        blob = self.db.get_setting(key, "", conn=conn).strip()
        if not blob:
            return ""
        try:
            plain = self.crypto.decrypt_field(
                blob,
                table="system_settings",
                record_id="admin_alert",
                column=column,
            ).strip()
            if plain:
                register_secret_value(plain)
            return plain
        except Exception as exc:
            logger.warning("解密管理员提醒通道 {} 失败（已忽略）: {}", key, redact_text(str(exc)))
            return ""

    def _load_effective_channels(self, conn: Any = None) -> dict[str, Any]:
        db_bark = self._decrypt_setting(_SETTING_BARK_KEY_ENC, "bark_key", conn=conn)
        db_webhook = self._decrypt_setting(_SETTING_WEBHOOK_ENC, "webhook_url", conn=conn)
        env_bark = (self.config.admin_bark_key or "").strip()
        env_webhook = (self.config.admin_webhook_url or "").strip()

        bark_key = db_bark or env_bark
        bark_source = "db" if db_bark else ("env" if env_bark else "")
        webhook_url = db_webhook or env_webhook
        webhook_source = "db" if db_webhook else ("env" if env_webhook else "")

        bark_group = _DEFAULT_BARK_GROUP
        if self.db is not None:
            raw_group = self.db.get_setting(_SETTING_BARK_GROUP, "", conn=conn).strip()
            if raw_group:
                bark_group = raw_group

        return {
            "bark_key": bark_key,
            "bark_source": bark_source,
            "webhook_url": webhook_url,
            "webhook_source": webhook_source,
            "webhook_channel": detect_webhook_channel(webhook_url) if webhook_url else "",
            "bark_group": bark_group,
        }

    def get_status(self, conn: Any = None) -> dict[str, Any]:
        """返回严格零明文的管理员运维告警通道配置状态。"""
        eff = self._load_effective_channels(conn=conn)
        return {
            "bark_configured": bool(eff["bark_key"]),
            "bark_source": eff["bark_source"],
            "bark_group": eff["bark_group"],
            "webhook_configured": bool(eff["webhook_url"]),
            "webhook_channel": eff["webhook_channel"],
            "webhook_source": eff["webhook_source"],
            "any_configured": bool(eff["bark_key"] or eff["webhook_url"]),
        }

    def update_channels(
        self,
        *,
        bark_key: str | None = None,
        clear_bark: bool = False,
        bark_group: str | None = None,
        webhook_url: str | None = None,
        clear_webhook: bool = False,
    ) -> dict[str, Any]:
        """在数据库中加密保存或清空管理员运维告警通道（留空保留原值）。"""
        if self.db is None or self.crypto is None:
            raise RuntimeError("当前实例未启用数据库存储，无法在线保存提醒通道")
        now_iso = now_shanghai(self.clock).isoformat()
        with self.db.transaction() as conn:
            if clear_bark:
                self.db.set_setting(_SETTING_BARK_KEY_ENC, "", conn=conn, updated_at=now_iso)
            elif bark_key is not None and bark_key.strip():
                cleaned_bark = bark_key.strip()
                register_secret_value(cleaned_bark)
                enc_bark = self.crypto.encrypt_field(
                    cleaned_bark,
                    table="system_settings",
                    record_id="admin_alert",
                    column="bark_key",
                )
                self.db.set_setting(_SETTING_BARK_KEY_ENC, enc_bark, conn=conn, updated_at=now_iso)

            if bark_group is not None:
                self.db.set_setting(
                    _SETTING_BARK_GROUP,
                    bark_group.strip() or _DEFAULT_BARK_GROUP,
                    conn=conn,
                    updated_at=now_iso,
                )

            if clear_webhook:
                self.db.set_setting(_SETTING_WEBHOOK_ENC, "", conn=conn, updated_at=now_iso)
            elif webhook_url is not None and webhook_url.strip():
                cleaned_hook = webhook_url.strip()
                register_secret_value(cleaned_hook)
                enc_hook = self.crypto.encrypt_field(
                    cleaned_hook,
                    table="system_settings",
                    record_id="admin_alert",
                    column="webhook_url",
                )
                self.db.set_setting(_SETTING_WEBHOOK_ENC, enc_hook, conn=conn, updated_at=now_iso)

            return self.get_status(conn=conn)

    def send_alert(
        self,
        title: str,
        body: str,
        *,
        open_url: str | None = None,
        level: str = "active",
        session: Any = None,
    ) -> dict[str, Any]:
        """发送站长实时推送提醒；未配置任何通道时返回 `{"skipped": True}`。"""
        eff = self._load_effective_channels()
        bark_key = eff["bark_key"]
        webhook_url = eff["webhook_url"]
        if not bark_key and not webhook_url:
            return {"skipped": True}

        extra_secrets = tuple(val for val in (bark_key, webhook_url) if val)
        for val in extra_secrets:
            register_secret_value(val)

        safe_title = redact_text(str(title or ""), extra_secrets=extra_secrets)
        safe_body = redact_text(str(body or ""), extra_secrets=extra_secrets)
        results: dict[str, Any] = {}

        if bark_key:
            try:
                bark_kwargs: dict[str, Any] = {
                    "bark_key": bark_key,
                    "base_url": self.config.self_hosted_bark_base_url or None,
                    "session": session,
                }
                if eff["bark_group"]:
                    bark_kwargs["group"] = eff["bark_group"]
                if open_url:
                    bark_kwargs["open_url"] = open_url
                if level and level != "active":
                    bark_kwargs["level"] = level
                results["bark"] = send_bark_notification(
                    safe_title,
                    safe_body,
                    **bark_kwargs,
                )
            except Exception as exc:
                safe_err = redact_text(str(exc), extra_secrets=extra_secrets)
                logger.warning("站长 Bark 告警发送失败（已忽略）: {}", safe_err)
                results["bark"] = {"skipped": True, "error": safe_err}

        if webhook_url:
            channel = detect_webhook_channel(webhook_url)
            if channel is None:
                err_msg = "未识别的管理员 Webhook 域名，已跳过推送"
                logger.warning(err_msg)
                results["webhook"] = {"skipped": True, "error": err_msg}
            else:
                sender_map = {
                    "feishu": send_feishu_notification,
                    "dingtalk": send_dingtalk_notification,
                    "wecom": send_wecom_notification,
                }
                sender = sender_map[channel]
                try:
                    wh_kwargs: dict[str, Any] = {
                        "webhook": webhook_url,
                        "session": session,
                    }
                    if open_url:
                        wh_kwargs["open_url"] = open_url
                    results[channel] = sender(
                        safe_title,
                        safe_body,
                        **wh_kwargs,
                    )
                except Exception as exc:
                    safe_err = redact_text(str(exc), extra_secrets=extra_secrets)
                    logger.warning("站长 {} 告警发送失败（已忽略）: {}", channel, safe_err)
                    results[channel] = {"skipped": True, "error": safe_err}

        return {"skipped": False, "channels": results}
