# -*- coding: utf-8 -*-
"""
站长运维告警服务：
- 仅在 `ADMIN_BARK_KEY` 或 `ADMIN_WEBHOOK_URL` 配置时触发推送；
- 自动识别飞书 / 钉钉 / 企业微信 Webhook；
- 标题、正文与异常日志全量经过 `redact_text` 脱敏，单渠道异常隔离不外泄。
"""
from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

from loguru import logger

from server.config import ServerConfig
from src.lynkco.common import redact_text, register_secret_value
from src.lynkco.notify import (
    send_bark_notification,
    send_dingtalk_notification,
    send_feishu_notification,
    send_wecom_notification,
)


def _detect_webhook_channel(url: str) -> str | None:
    host = (urlparse(url).hostname or "").lower()
    if host in ("open.feishu.cn", "open.larksuite.com"):
        return "feishu"
    if host == "oapi.dingtalk.com":
        return "dingtalk"
    if host == "qyapi.weixin.qq.com":
        return "wecom"
    return None


class AdminAlertService:
    """面向实例运维站长的脱敏告警发送器。"""

    def __init__(self, config: ServerConfig) -> None:
        self.config = config
        if config.admin_bark_key:
            register_secret_value(config.admin_bark_key)
        if config.admin_webhook_url:
            register_secret_value(config.admin_webhook_url)

    def send_alert(self, title: str, body: str, *, session=None) -> dict[str, Any]:
        """发送站长运维告警；未配置任何管理员通道时返回 `{"skipped": True}`。"""
        bark_key = (self.config.admin_bark_key or "").strip()
        webhook_url = (self.config.admin_webhook_url or "").strip()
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
                results["bark"] = send_bark_notification(
                    safe_title,
                    safe_body,
                    bark_key=bark_key,
                    base_url=self.config.self_hosted_bark_base_url or None,
                    session=session,
                )
            except Exception as exc:
                safe_err = redact_text(str(exc), extra_secrets=extra_secrets)
                logger.warning("站长 Bark 告警发送失败（已忽略）: {}", safe_err)
                results["bark"] = {"skipped": True, "error": safe_err}

        if webhook_url:
            channel = _detect_webhook_channel(webhook_url)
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
                    results[channel] = sender(
                        safe_title,
                        safe_body,
                        webhook=webhook_url,
                        session=session,
                    )
                except Exception as exc:
                    safe_err = redact_text(str(exc), extra_secrets=extra_secrets)
                    logger.warning("站长 {} 告警发送失败（已忽略）: {}", channel, safe_err)
                    results[channel] = {"skipped": True, "error": safe_err}

        return {"skipped": False, "channels": results}
