# -*- coding: utf-8 -*-
"""
领克 App 每日签到与状态查询模块。
"""
from __future__ import annotations

import json
import sys
from typing import Any, Mapping

from loguru import logger
import requests

from .common import (
    BASE_URL,
    build_ios_signature,
    load_project_env,
    mask_sensitive,
    register_secret_value,
    request_with_retry,
    setup_logging,
)
from .login import _build_client_native_headers, _resolve_secret_pair, load_token

EP_SIGN_DAY_INFO = "/up/api/v1/user/sign/day/info"
EP_SIGN_UPGRADE = "/up/api/v1/user/sign/upgrade"
EP_CONTINUE_DAYS = "/up/api/v1/userReward/getContinueDaysAndSignCard"
EP_MY_GROWTH = "/app/energy/my/growth"
EP_TASK_LIST = "/up/api/v1/userReward/getTaskList"
EP_MY_ENERGY = "/app/energy/myEnergy"


class LynkCoSignClient:
    """每日签到与 Co客积分 / 能量体 / 签到任务查询客户端。"""

    def __init__(
        self,
        token: str,
        *,
        session: requests.Session | None = None,
        device_id: str | None = None,
        secrets: Mapping[str, str] | None = None,
    ) -> None:
        if not token:
            raise ValueError("token 不能为空")
        self.token = token if token.startswith("bearer") else f"bearer{token}"
        register_secret_value(self.token)
        self.device_id = device_id
        self.secrets = dict(secrets) if secrets is not None else None
        if self.secrets is not None:
            _resolve_secret_pair(self.secrets)
        self.session = session if session is not None else requests.Session()

    def _request(self, method: str, path: str, **kwargs: Any) -> requests.Response:
        extra_headers = kwargs.pop("extra_headers", {})
        app_key, app_secret = _resolve_secret_pair(self.secrets)
        url = BASE_URL + path
        resp = request_with_retry(
            self.session,
            method,
            url,
            build_headers=lambda: {
                **build_ios_signature(
                    method,
                    path,
                    token=self.token,
                    query=kwargs.get("params"),
                    accept="application/json",
                    content_type="application/json; charset=UTF-8",
                    app_key=app_key,
                    app_secret=app_secret,
                ),
                "ca_version": "1",
                "x-requiretoken": "false",
                **_build_client_native_headers(
                    device_id=self.device_id, secrets=self.secrets
                ),
                **extra_headers,
            },
            **kwargs,
        )
        try:
            resp.json()
        except ValueError:
            raise RuntimeError(
                f"[{method} {path}] 接口未返回有效 JSON（HTTP {resp.status_code}），"
                f"响应体前200字符: {resp.text[:200]!r}"
            )
        return resp

    def _native_request(
        self, method: str, path: str, body: bytes | None = None, **kwargs: Any
    ) -> requests.Response:
        extra_headers = kwargs.pop("extra_headers", {})
        app_key, app_secret = _resolve_secret_pair(self.secrets)
        url = BASE_URL + path
        resp = request_with_retry(
            self.session,
            method,
            url,
            build_headers=lambda: {
                **build_ios_signature(
                    method,
                    path,
                    token=self.token,
                    accept="application/json",
                    content_type="application/json; charset=UTF-8",
                    body=body,
                    app_key=app_key,
                    app_secret=app_secret,
                ),
                "ca_version": "1",
                "x-requiretoken": "false",
                **_build_client_native_headers(
                    device_id=self.device_id, secrets=self.secrets
                ),
                **extra_headers,
            },
            data=body,
            **kwargs,
        )
        try:
            resp.json()
        except ValueError:
            raise RuntimeError(
                f"[Native {method} {path}] 接口未返回有效 JSON（HTTP {resp.status_code}），"
                f"响应体前200字符: {resp.text[:200]!r}"
            )
        return resp

    def get_my_energy(self) -> dict[str, Any]:
        """查询当前账号 Co客积分（/app/energy/myEnergy）。"""
        return self._request("GET", EP_MY_ENERGY).json()

    def get_sign_day_info(self) -> dict[str, Any]:
        """查询今日签到状态。"""
        return self._request("GET", EP_SIGN_DAY_INFO).json()

    def do_sign(self) -> dict[str, Any]:
        """执行签到（POST /up/api/v1/user/sign/upgrade，空体 `{}` 参与 Content-MD5）。"""
        return self._native_request("POST", EP_SIGN_UPGRADE, body=b"{}").json()

    def get_continue_days(self) -> dict[str, Any]:
        """查询连续签到天数和补签卡数量。"""
        return self._request("GET", EP_CONTINUE_DAYS).json()

    def get_growth(self) -> dict[str, Any]:
        """查询当前账号能量体及对应等级（/app/energy/my/growth）。"""
        return self._request("GET", EP_MY_GROWTH).json()

    def get_task_list(self) -> dict[str, Any]:
        """查询签到里程碑任务进度（/up/api/v1/userReward/getTaskList）。"""
        return self._request("GET", EP_TASK_LIST).json()


def main() -> int:
    load_project_env()
    setup_logging()
    try:
        token = load_token()
    except RuntimeError as exc:
        logger.error("加载凭据失败: {}", exc)
        return 1

    client = LynkCoSignClient(token)
    try:
        day_info = client.get_sign_day_info()
        logger.info("签到状态: {}", json.dumps(mask_sensitive(day_info), ensure_ascii=False))
    except Exception as exc:
        logger.error("查询签到状态失败: {}", exc)
        return 1

    if not day_info.get("success"):
        logger.error("token 可能已失效，请重新登录更新凭据。")
        return 1

    if (day_info.get("data") or {}).get("signStatus") == 1:
        logger.info("今日已签到，无需重复签到。")
    else:
        try:
            sign_result = client.do_sign()
            logger.info("签到结果: {}", json.dumps(mask_sensitive(sign_result), ensure_ascii=False))
        except Exception as exc:
            logger.error("执行签到失败: {}", exc)
            return 1

    try:
        continue_info = client.get_continue_days()
        logger.info(
            "连续签到信息: {}", json.dumps(mask_sensitive(continue_info), ensure_ascii=False)
        )
    except Exception as exc:
        logger.warning("查询连续签到信息失败: {}", exc)

    from .share import run_auto_share

    run_auto_share(token)
    return 0


if __name__ == "__main__":
    sys.exit(main())
