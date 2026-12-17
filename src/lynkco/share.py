# -*- coding: utf-8 -*-
"""
领克 App 每日帖子/文章分享任务模块：
- 自动翻页拉取探索广场最新「文章」ID，避免固定文章下架失效；
- 优先使用简化两步法（getShareCode -> shareReporting），异常且提供 content_id 时回退三步法。
"""
from __future__ import annotations

import json
import sys
import time
from typing import Any, Mapping

from loguru import logger
import requests

from .common import (
    APP_VERSION,
    BASE_URL,
    build_ios_security_info,
    build_ios_signature,
    load_project_env,
    mask_sensitive,
    register_secret_value,
    request_with_retry,
    setup_logging,
)
from .login import _build_client_native_headers, _resolve_secret_pair, load_token

EP_GET_SHARE_CODE = "/app/v1/task/getShareCode"
EP_SHARE_LOOKUP = "/app/v1/task/shareCodeToUserId"
EP_SHARE_CHECK = "/app/v1/task/shareContentContectCheck"
EP_SHARE_REPORT = "/app/v1/task/shareContentContectReporting"
EP_SHARE_REPORTING_SIMPLE = "/app/v1/task/shareReporting"
EP_EXPLORE_SQUARE_INDEX = "/app/explore/home-page/square/index2"
EXPLORE_SQUARE_PAGE_COUNT = 5

H5_SHARE_ORIGIN = "https://h5.lynkco.com"
DEFAULT_SHARE_ARTICLE_ID = "2075054309774663680"


def article_share_url(article_id: str) -> str:
    """构造文章分享落地页 URL。"""
    return (
        "https://h5.lynkco.com/app-h5/dist/web/pages/exploration/article/index.html"
        f"?id={article_id}&isShare=lynkco%3A%2F%2Fwx%2F%3FrouteUrl%3D%2Fpages%2Fexploration%2Farticle%2Findex.js%3Fid%3D{article_id}"
    )


def _find_article(value: Any) -> dict[str, str]:
    """递归查找广场文章流中第一篇『文章』类型内容。"""
    if isinstance(value, dict):
        article_id = value.get("articleId")
        content_type = value.get("contentType") or value.get("contentTypeCode")
        if article_id and (not content_type or content_type in ("文章", "article")):
            return {"articleId": str(article_id), "title": str(value.get("title") or "")}
        for child in value.values():
            found = _find_article(child)
            if found:
                return found
    elif isinstance(value, list):
        for item in value:
            found = _find_article(item)
            if found:
                return found
    return {}


class LynkCoShareClient:
    """每日分享任务客户端。"""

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
        json_body = kwargs.pop("json", None)
        body = (
            json.dumps(json_body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            if json_body is not None
            else None
        )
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
                    body=body,
                    app_key=app_key,
                    app_secret=app_secret,
                ),
                "ca_version": "1",
                "x-requiretoken": "false",
                **_build_client_native_headers(
                    device_id=self.device_id, secrets=self.secrets, token=self.token
                ),
                "Origin": "https://h5.lynkco.cn",
                "Referer": "https://h5.lynkco.cn/",
                **extra_headers,
            },
            data=body,
            **kwargs,
        )
        try:
            resp.json()
        except ValueError:
            logger.warning(
                "[H5 {} {}] 接口未返回有效 JSON（HTTP {}），前200字符: {!r}",
                method,
                path,
                resp.status_code,
                resp.text[:200],
            )
        return resp

    def _native_request(
        self,
        method: str,
        path: str,
        extra_headers: dict[str, str] | None = None,
        **kwargs: Any,
    ) -> requests.Response:
        extra = extra_headers or {}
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
                "appversion": APP_VERSION,
                **_build_client_native_headers(
                    device_id=self.device_id, secrets=self.secrets, token=self.token
                ),
                **extra,
            },
            **kwargs,
        )
        try:
            resp.json()
        except ValueError:
            logger.warning(
                "[Native {} {}] 接口未返回有效 JSON（HTTP {}），前200字符: {!r}",
                method,
                path,
                resp.status_code,
                resp.text[:200],
            )
        return resp

    def get_latest_article(self) -> dict[str, str]:
        """翻页查找探索广场最新『文章』内容，未命中返回空 dict。"""
        for page_no in range(1, EXPLORE_SQUARE_PAGE_COUNT + 1):
            try:
                body = {
                    "dynamicSort": "new",
                    "uniqueId": "",
                    "refreshType": "MORE",
                    "pageNo": page_no,
                }
                resp = self._request("POST", EP_EXPLORE_SQUARE_INDEX, json=body)
                resp_json = resp.json()
                found = _find_article(resp_json)
                if found:
                    return found
                logger.warning(
                    "get_latest_article: 第 {} 页未命中文章，code={!r}",
                    page_no,
                    resp_json.get("code"),
                )
            except Exception as exc:
                logger.warning("get_latest_article: 第 {} 页请求异常: {}", page_no, exc)
                continue
        logger.warning(
            "get_latest_article: 翻完 {} 页未命中文章，回退默认文章 ID",
            EXPLORE_SQUARE_PAGE_COUNT,
        )
        return {}

    def get_share_code(
        self, article_id: str | None = None, account_id: str | None = None
    ) -> dict[str, Any]:
        """获取本次分享的一次性 shareCode。"""
        target_article = article_id or DEFAULT_SHARE_ARTICLE_ID
        share_content_url = article_share_url(target_article)
        risk_request_info = json.dumps(
            {
                "openTimeStamp": time.strftime("%Y-%m-%d %H:%M:%S"),
                "shareContentType": 1,
                "shareContentURL": share_content_url,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        if self.secrets is None or (self.device_id and self.device_id.strip()):
            security_info = build_ios_security_info(device_id=self.device_id)
        else:
            sec_payload = json.loads(build_ios_security_info(device_id="_"))
            sec_payload["geelyDeviceId"] = ""
            sec_payload["deviceUUID"] = ""
            security_info = json.dumps(sec_payload, ensure_ascii=False, separators=(",", ":"))
        extra_headers = {
            "risk_type": "1",
            "risk_request_info": risk_request_info,
            "sweet_security_info": security_info,
            "os": "13",
        }
        if account_id:
            extra_headers["gl_user_id"] = account_id
        return self._native_request("GET", EP_GET_SHARE_CODE, extra_headers=extra_headers).json()

    def share_reporting(
        self,
        share_code: str,
        business_no: str | None = None,
        first_classification: str = "文章",
        second_classification: str = "",
    ) -> dict[str, Any]:
        """简化版单账号分享上报。"""
        target_business_no = business_no or DEFAULT_SHARE_ARTICLE_ID
        body = {
            "businessNo": target_business_no,
            "eventData": {
                "firstClassification": first_classification,
                "secondClassification": second_classification,
            },
        }
        resp = self._request(
            "POST",
            EP_SHARE_REPORTING_SIMPLE,
            params={"shareCode": share_code},
            json=body,
            extra_headers={"Origin": H5_SHARE_ORIGIN, "Referer": H5_SHARE_ORIGIN + "/"},
        )
        return resp.json()

    def share_lookup(self, share_code: str) -> dict[str, Any]:
        return self._request("POST", EP_SHARE_LOOKUP, json={"shareCode": share_code}).json()

    def share_check(self, content_id: str, share_code: str) -> dict[str, Any]:
        return self._request(
            "POST",
            EP_SHARE_CHECK,
            json={"contentId": content_id, "shareCode": share_code},
        ).json()

    def share_report(self, content_id: str, share_code: str) -> dict[str, Any]:
        return self._request(
            "POST",
            EP_SHARE_REPORT,
            json={"contentId": content_id, "shareCode": share_code},
        ).json()

    def do_share(
        self,
        article_id: str | None = None,
        account_id: str | None = None,
        content_id: str | None = None,
        use_simple: bool = True,
    ) -> dict[str, Any]:
        """执行完整分享任务：优先简化两步法，失败且提供 content_id 时回退三步法。"""
        article_title = ""
        if not article_id:
            latest = self.get_latest_article()
            article_id = latest.get("articleId") or DEFAULT_SHARE_ARTICLE_ID
            article_title = latest.get("title", "")
            if latest and not article_title:
                logger.warning("动态获取到文章 articleId={}，但 title 为空", article_id)
            elif not latest:
                logger.warning("未获取到动态文章，回退使用默认文章 ID={}", article_id)

        if use_simple:
            try:
                code_info = self.get_share_code(article_id=article_id, account_id=account_id)
                share_code = code_info.get("data") or ""
                if not share_code:
                    raise RuntimeError(f"getShareCode 未返回有效 shareCode: {mask_sensitive(code_info)}")

                result = self.share_reporting(share_code, business_no=article_id)
                if str(result.get("code")) in ("200", "success"):
                    return {
                        "ok": True,
                        "via": "simple",
                        "articleId": article_id,
                        "articleTitle": article_title,
                        "detail": {"getShareCode": code_info, "shareReporting": result},
                    }
                msg = str(result.get("message") or "")
                if any(k in msg for k in ("已分享", "已领取", "今日已", "已结束")):
                    return {
                        "ok": True,
                        "via": "simple",
                        "articleId": article_id,
                        "articleTitle": article_title,
                        "detail": {"getShareCode": code_info, "shareReporting": result},
                    }
            except Exception as exc:
                if not content_id:
                    return {
                        "ok": False,
                        "via": "simple",
                        "detail": {"message": f"简化两步法失败: {exc}"},
                    }
                logger.warning("简化两步法异常，尝试回退三步法: {}", exc)

        share_code_for_full = ""
        try:
            share_code_for_full = (
                self.get_share_code(article_id=article_id, account_id=account_id).get("data") or ""
            )
        except Exception:
            pass

        if not content_id:
            return {
                "ok": False,
                "via": "simple",
                "detail": {"message": "简化两步法未成功，且未提供 content_id 无法回退三步法"},
            }

        lookup_result = self.share_lookup(share_code_for_full)
        check_result = self.share_check(content_id, share_code_for_full)
        report_result = self.share_report(content_id, share_code_for_full)
        ok = str(report_result.get("code")) in ("200", "success")
        msg = str(report_result.get("message") or "")
        if not ok and any(k in msg for k in ("已分享", "已领取", "今日已", "已结束")):
            ok = True
        return {
            "ok": ok,
            "via": "full",
            "articleId": article_id,
            "articleTitle": article_title,
            "detail": {"lookup": lookup_result, "check": check_result, "report": report_result},
        }


def run_auto_share(
    token: str,
    *,
    session: requests.Session | None = None,
    device_id: str | None = None,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """执行一次分享并输出脱敏日志。"""
    logger.info("开始执行分享任务...")
    client = LynkCoShareClient(token, session=session, device_id=device_id, secrets=secrets)
    try:
        share_result = client.do_share()
        logger.info("分享结果: {}", json.dumps(mask_sensitive(share_result), ensure_ascii=False))
        return share_result
    except Exception as exc:
        logger.warning("分享任务执行失败: {}", exc)
        return {"ok": False, "detail": {"message": str(exc)}}


def main() -> int:
    load_project_env()
    setup_logging()
    try:
        token = load_token()
    except RuntimeError as exc:
        logger.error("加载凭据失败: {}", exc)
        return 1
    result = run_auto_share(token)
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
