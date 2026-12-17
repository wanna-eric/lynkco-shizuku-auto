# -*- coding: utf-8 -*-
"""
领克 App 登录 / Token 自动续期模块：
- 统一入口 `load_token()`：基于 `workspace/state.json` 防回退状态机读取缓存 token 或自动续期；
- `refresh_token()`：AppCode 静态认证优先，HMAC 签名认证兜底，续期后原子回写 `workspace/state.json`；
- 交互登录入口：`python -m src.lynkco.login <手机号>`（仅监听 127.0.0.1 辅助完成极验滑块 + 短信登录，
  全链路日志脱敏并原子持久化到 `workspace/state.json`）。
"""
from __future__ import annotations

import argparse
import http.server
import json
from pathlib import Path
import socketserver
import sys
import threading
import time
from typing import Any, Mapping
import uuid
import webbrowser

from loguru import logger
import requests

from . import common
from .common import (
    APP_VERSION,
    IOS_DEVICE_MODEL,
    NATIVE_BASE_URL,
    build_ios_signature,
    build_native_app_headers,
    build_native_signature,
    get_timeout,
    get_workspace_dir,
    load_project_env,
    mask_mobile,
    mask_sensitive,
    redact_text,
    register_secret_value,
    resolve_credentials,
    save_user_state,
    setup_logging,
)

USER_INFO_PATH = "/auth/user/info"
EP_REFRESH = "/auth/login/refresh"
EP_SECURITY_CONFIG = "/auth/v1/security/config"
EP_GEETEST_VALIDATE = "/auth/v1/security/geeTestV4/validate"
EP_SEND_SMS = "/auth/login/sliding/sendSms"
EP_MOBILE_CODE_LOGIN = "/auth/login/mobileCodeLogin"

TOKEN_CACHE_SAFETY_MARGIN_SEC = 60


def _lookup_explicit_secret(secrets: Mapping[str, Any], spec_name: str) -> str:
    """从显式传入的 secrets 字典按规范键名（兼容 camelCase 与 UPPER_SNAKE）提取密钥。"""
    env_var, json_key = common.SECRET_SPECS[spec_name]
    for candidate in (json_key, spec_name, env_var):
        raw = secrets.get(candidate)
        if raw is not None and not isinstance(raw, bool) and str(raw).strip():
            return str(raw).strip()

    normalized_targets = {
        json_key.lower(),
        spec_name.lower(),
        spec_name.replace("_", "").lower(),
    }
    for key, raw in secrets.items():
        if not isinstance(key, str):
            continue
        if key.replace("_", "").lower() in normalized_targets:
            if raw is not None and not isinstance(raw, bool) and str(raw).strip():
                return str(raw).strip()
    return ""


def _require_secret(secrets: Mapping[str, str] | None, key_name: str) -> str:
    """当显式传入 secrets 时只查该字典并登记脱敏，否则回退 common.get_secret。"""
    if secrets is not None:
        val = _lookup_explicit_secret(secrets, key_name)
        if not val:
            _, json_key = common.SECRET_SPECS[key_name]
            raise RuntimeError(f"缺少必需的签名密钥 {key_name}（请在 secrets 中提供 {json_key}）")
        if key_name != "NATIVE_APP_KEY":
            register_secret_value(val)
        return val
    return common.get_secret(key_name)


def _resolve_secret_pair(secrets: Mapping[str, str] | None) -> tuple[str, str]:
    """解析 (nativeAppKey, nativeAppSecret)；secrets 不为 None 时绝不读取环境变量或 state.json。"""
    return (
        _require_secret(secrets, "NATIVE_APP_KEY"),
        _require_secret(secrets, "NATIVE_APP_SECRET"),
    )


def _optional_secret(secrets: Mapping[str, str] | None, key_name: str) -> str:
    """读取可选密钥（如 NATIVE_APP_CODE / LOGIN_APP_CODE）；缺失时返回空字符串。"""
    if secrets is not None:
        val = _lookup_explicit_secret(secrets, key_name)
        if val and key_name != "NATIVE_APP_KEY":
            register_secret_value(val)
        return val
    try:
        return common.get_secret(key_name)
    except RuntimeError:
        return ""


def _build_client_native_headers(
    *,
    device_id: str | None,
    secrets: Mapping[str, str] | None,
    token: str | None = None,
) -> dict[str, str]:
    """构造原生设备请求头；显式传入 secrets 且未指定 device_id 时不回退读取全局状态。"""
    if secrets is None or (device_id and device_id.strip()):
        return build_native_app_headers(device_id=device_id, token=token)
    headers = build_native_app_headers(device_id="_", token=token)
    headers["gl_dev_id"] = ""
    return headers


def get_user_info(
    token: str,
    device_id: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """通过原生接口查询当前账号标识。"""
    if not isinstance(token, str) or not token.strip():
        raise ValueError("token 不能为空")
    if not isinstance(device_id, str) or not device_id.strip():
        raise ValueError("device_id 不能为空")

    cleaned_token = token.strip()
    if not cleaned_token.lower().startswith("bearer"):
        cleaned_token = f"bearer{cleaned_token}"
    register_secret_value(cleaned_token)

    app_key, app_secret = _resolve_secret_pair(secrets)
    headers = build_ios_signature(
        "GET",
        USER_INFO_PATH,
        token=cleaned_token,
        accept="application/json",
        content_type="application/json; charset=UTF-8",
        app_key=app_key,
        app_secret=app_secret,
    )
    headers.update(build_native_app_headers(device_id=device_id.strip(), token=cleaned_token))

    sess = session if session is not None else requests.Session()
    try:
        response = sess.get(
            NATIVE_BASE_URL + USER_INFO_PATH, headers=headers, timeout=get_timeout()
        )
    except requests.exceptions.RequestException:
        raise RuntimeError("user info request failed") from None

    if response.status_code != 200:
        raise RuntimeError(f"user info HTTP status {response.status_code}")
    try:
        payload = response.json()
    except ValueError:
        raise RuntimeError("user info response was not JSON") from None
    if not isinstance(payload, dict) or payload.get("code") != "success":
        raise RuntimeError("user info response was unsuccessful")

    data = payload.get("data")
    account_id = data.get("id") if isinstance(data, dict) else None
    if isinstance(account_id, bool) or not str(account_id or "").strip().isdigit():
        raise RuntimeError("user info did not contain a numeric id")
    return {"id": str(account_id).strip()}


def _parse_refresh_response(data: dict[str, Any], refresh_token_value: str) -> dict[str, Any]:
    """解析 `/auth/login/refresh` 或短信登录返回的 `centerTokenDto`。"""
    if data.get("code") != "success":
        safe_data = mask_sensitive(data)
        raise RuntimeError(
            f"refreshToken 续期失败，接口返回: {safe_data}。"
            "可能是 refreshToken 已过期（约 30 天有效），请重新登录更新凭据。"
        )

    token_dto = (data.get("data") or {}).get("centerTokenDto") or {}
    token = token_dto.get("token")
    if not token:
        raise RuntimeError(f"refreshToken 续期响应异常，未找到 token 字段: {mask_sensitive(data)}")

    new_refresh_token = token_dto.get("refreshToken") or refresh_token_value
    register_secret_value(token)
    register_secret_value(new_refresh_token)
    return {
        "token": token,
        "refreshToken": new_refresh_token,
        "expireAt": token_dto.get("expireAt"),
        "refreshExpireAt": token_dto.get("refreshExpireAt"),
    }


def refresh_token_by_appcode(
    refresh_token_value: str,
    device_id: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """方案一（优先）：使用 AppCode 静态认证续期 token。"""
    register_secret_value(refresh_token_value)
    app_code = _require_secret(secrets, "NATIVE_APP_CODE")
    query = {
        "refreshToken": refresh_token_value,
        "deviceId": device_id,
        "deviceType": "IOS",
        "appVersion": APP_VERSION,
    }
    headers = {
        "Authorization": f"APPCODE {app_code}",
        "accept": "application/json",
        "content-type": "application/json; charset=UTF-8",
        "token": "",
        "x-ca-version": "1",
    }
    headers.update(_build_client_native_headers(device_id=device_id, secrets=secrets))

    sess = session if session is not None else requests.Session()
    resp = sess.get(
        NATIVE_BASE_URL + EP_REFRESH,
        params=query,
        headers=headers,
        timeout=get_timeout(),
    )
    resp.raise_for_status()
    return _parse_refresh_response(resp.json(), refresh_token_value)


def refresh_token_by_signature(
    refresh_token_value: str,
    device_id: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """方案二（兜底）：使用 AppKey/AppSecret HMAC 签名认证续期 token。"""
    register_secret_value(refresh_token_value)
    app_key, app_secret = _resolve_secret_pair(secrets)
    query = {"deviceId": device_id, "refreshToken": refresh_token_value}
    headers = build_ios_signature(
        "GET",
        EP_REFRESH,
        query=query,
        token="",
        app_key=app_key,
        app_secret=app_secret,
    )
    headers["ca_version"] = "1"
    headers["x-requiretoken"] = "false"
    headers["oauth"] = "false"
    headers.update(_build_client_native_headers(device_id=device_id, secrets=secrets))

    sess = session if session is not None else requests.Session()
    resp = sess.get(
        NATIVE_BASE_URL + EP_REFRESH,
        params=query,
        headers=headers,
        timeout=get_timeout(),
    )
    resp.raise_for_status()
    return _parse_refresh_response(resp.json(), refresh_token_value)


def refresh_token(
    refresh_token_value: str,
    device_id: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """依次尝试 AppCode 静态认证（若配置）与 HMAC 签名认证换取新 token。"""
    native_app_code = _optional_secret(secrets, "NATIVE_APP_CODE")
    exc_appcode: Exception | None = None
    if native_app_code:
        try:
            return refresh_token_by_appcode(
                refresh_token_value, device_id, session=session, secrets=secrets
            )
        except Exception as exc:
            exc_appcode = exc
            logger.warning("AppCode 续期方案失败，尝试回退 HMAC 签名方案: {}", redact_text(str(exc)))

    try:
        return refresh_token_by_signature(
            refresh_token_value, device_id, session=session, secrets=secrets
        )
    except Exception as exc_sig:
        if exc_appcode is not None:
            raise RuntimeError(
                "refreshToken 续期失败，两套认证方案均未成功。"
                f" 方案一(AppCode)报错: {redact_text(str(exc_appcode))} | 方案二(HMAC签名)报错: {redact_text(str(exc_sig))}"
            ) from exc_sig
        raise RuntimeError(f"refreshToken HMAC 签名续期失败: {redact_text(str(exc_sig))}") from exc_sig


def _cached_token_valid(token: str, expire_at: Any, now_ms: float | None = None) -> str:
    """若 state.json 中缓存的 token 距 tokenExpireAt 仍有 60s 余量，返回该 token。"""
    if not token or not expire_at:
        return ""
    try:
        current_ms = now_ms if now_ms is not None else (time.time() * 1000)
        remain_sec = (float(expire_at) - current_ms) / 1000.0
    except (TypeError, ValueError):
        return ""
    if remain_sec > TOKEN_CACHE_SAFETY_MARGIN_SEC:
        logger.info("命中本地缓存 token，距过期剩余约 {} 秒，跳过续期请求。", int(remain_sec))
        return token.strip()
    return ""


def _save_refreshed_token(
    refreshed: dict[str, Any],
    device_id: str,
    *,
    state_path: Path | str | None = None,
) -> None:
    """续期成功后原子回写 state.json（不改动 lastEnvRefreshTokenHash）。"""
    fields: dict[str, Any] = {
        "token": refreshed["token"],
        "deviceId": device_id,
    }
    if refreshed.get("refreshToken"):
        fields["refreshToken"] = refreshed["refreshToken"]
    if refreshed.get("expireAt") is not None:
        fields["tokenExpireAt"] = refreshed["expireAt"]
    if refreshed.get("refreshExpireAt") is not None:
        fields["refreshExpireAt"] = refreshed["refreshExpireAt"]
    save_user_state(fields, source="refresh", snapshot_env_hash=False, state_path=state_path)


def load_token(
    *,
    session: requests.Session | None = None,
    state_path: Path | str | None = None,
    force_refresh: bool = False,
) -> str:
    """
    统一 token 获取入口：
    1. 通过 `resolve_credentials(persist=True)` 协调 `workspace/state.json` 与 `.env`；
    2. 命中未过期缓存 token 时直接复用；
    3. 存在 `refreshToken` + `deviceId` 时自动续期并原子回写 `workspace/state.json`；
    4. 退回静态 token（`state.json` 或 `LYNKCO_TOKEN`）。
    """
    creds = resolve_credentials(state_path=state_path, persist=True)

    if not force_refresh:
        cached = _cached_token_valid(creds.get("stateToken", ""), creds.get("tokenExpireAt"))
        if cached:
            register_secret_value(cached)
            return cached

    refresh_token_value = creds.get("refreshToken", "")
    device_id = creds.get("deviceId", "")

    if refresh_token_value and device_id:
        try:
            refreshed = refresh_token(refresh_token_value, device_id, session=session)
            _save_refreshed_token(refreshed, device_id, state_path=state_path)
            logger.info("已使用 refreshToken 自动续期并原子更新状态文件。")
            return refreshed["token"]
        except Exception as exc:
            logger.warning("refreshToken 自动续期失败: {}，尝试回退静态 token。", exc)

    static_token = creds.get("token", "")
    if static_token:
        register_secret_value(static_token)
        return static_token

    raise RuntimeError(
        "未找到有效的凭据。请配置 .env 中的 LYNKCO_REFRESH_TOKEN + LYNKCO_DEVICE_ID（推荐），"
        "或运行 `python -m src.lynkco.login <手机号>` 完成交互登录。"
    )


# ------------------------- 短信验证码 + 极验滑块交互登录 -------------------------

def _build_geetest_headers(
    method: str,
    path: str,
    device_id: str,
    *,
    query: dict[str, Any] | None = None,
    body: bytes | None = None,
    native_content_type: str = "application/x-www-form-urlencoded; charset=utf-8",
    secrets: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """构造极验配置/校验签名头；有 loginAppCode 走 Native 签名，否则回退 iOS HMAC 签名。"""
    app_key, app_secret = _resolve_secret_pair(secrets)
    login_app_code = _optional_secret(secrets, "LOGIN_APP_CODE")
    if login_app_code:
        headers = build_native_signature(
            method,
            path,
            query=query,
            accept="application/json; charset=utf-8",
            content_type=native_content_type,
            signature_headers_order="x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
            body=body,
            extra_ca_headers={"x-ca-appcode": login_app_code},
            app_key=app_key,
            app_secret=app_secret,
        )
    else:
        headers = build_ios_signature(
            method,
            path,
            query=query,
            body=body,
            token="",
            app_key=app_key,
            app_secret=app_secret,
        )
    headers["ca_version"] = "1"
    headers["tenantid"] = "569001643002"
    headers["x-refresh-token"] = "true"
    headers.update(_build_client_native_headers(device_id=device_id, secrets=secrets))
    return headers


def get_security_config(
    device_id: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """第 1 步：获取极验(Geetest v4)配置。"""
    query = {"type": "GEE_TEST_V4"}
    headers = _build_geetest_headers(
        "GET",
        EP_SECURITY_CONFIG,
        device_id,
        query=query,
        native_content_type="application/x-www-form-urlencoded; charset=utf-8",
        secrets=secrets,
    )

    sess = session if session is not None else requests.Session()
    resp = sess.get(
        NATIVE_BASE_URL + EP_SECURITY_CONFIG,
        params=query,
        headers=headers,
        timeout=get_timeout(),
    )
    resp.raise_for_status()
    return resp.json()


def validate_geetest(
    device_id: str,
    lot_number: str,
    captcha_output: str,
    pass_token: str,
    gen_time: str,
    scene: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """第 3 步：校验极验滑块结果，成功后返回 certifyId。"""
    body_dict = {
        "passToken": pass_token,
        "lotNumber": lot_number,
        "genTime": gen_time,
        "captchaOutput": captcha_output,
        "scene": scene,
    }
    body_bytes = json.dumps(body_dict, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    headers = _build_geetest_headers(
        "POST",
        EP_GEETEST_VALIDATE,
        device_id,
        body=body_bytes,
        native_content_type="application/json; charset=utf-8",
        secrets=secrets,
    )

    sess = session if session is not None else requests.Session()
    resp = sess.post(
        NATIVE_BASE_URL + EP_GEETEST_VALIDATE,
        data=body_bytes,
        headers=headers,
        timeout=get_timeout(),
    )
    resp.raise_for_status()
    return resp.json()


def send_login_sms(
    device_id: str,
    mobile: str,
    certify_id: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """第 4 步：凭 certifyId 给手机号发送登录短信验证码。"""
    app_key, app_secret = _resolve_secret_pair(secrets)
    body_dict = {"mobile": mobile, "challenge": certify_id}
    body_bytes = json.dumps(body_dict, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    headers = build_ios_signature(
        "POST",
        EP_SEND_SMS,
        body=body_bytes,
        accept="application/json",
        content_type="application/json; charset=UTF-8",
        app_key=app_key,
        app_secret=app_secret,
    )
    headers["ca_version"] = "1"
    headers.update(_build_client_native_headers(device_id=device_id, secrets=secrets))

    sess = session if session is not None else requests.Session()
    resp = sess.post(
        NATIVE_BASE_URL + EP_SEND_SMS,
        data=body_bytes,
        headers=headers,
        timeout=get_timeout(),
    )
    resp.raise_for_status()
    return resp.json()


def login_by_mobile_code(
    device_id: str,
    mobile: str,
    verification_code: str,
    session: requests.Session | None = None,
    *,
    secrets: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """第 5 步：手机号 + 短信验证码完成登录。"""
    app_key, app_secret = _resolve_secret_pair(secrets)
    query = {
        "deviceType": "IOS",
        "appVersion": APP_VERSION,
        "hardwareDeviceId": device_id,
        "mobile": mobile,
        "deviceModel": IOS_DEVICE_MODEL,
        "verificationCode": verification_code,
    }
    body_bytes = b"{}"

    headers = build_ios_signature(
        "POST",
        EP_MOBILE_CODE_LOGIN,
        query=query,
        body=body_bytes,
        accept="application/json",
        content_type="application/json; charset=UTF-8",
        app_key=app_key,
        app_secret=app_secret,
    )
    headers["certifyid"] = ""
    headers["ca_version"] = "1"
    headers.update(_build_client_native_headers(device_id=device_id, secrets=secrets))

    sess = session if session is not None else requests.Session()
    resp = sess.post(
        NATIVE_BASE_URL + EP_MOBILE_CODE_LOGIN,
        params=query,
        data=body_bytes,
        headers=headers,
        timeout=get_timeout(),
    )
    resp.raise_for_status()
    result = _parse_refresh_response(resp.json(), refresh_token_value="")
    result["deviceId"] = device_id
    return result


def login_with_geetest_and_sms(
    mobile: str,
    verification_code: str,
    device_id: str | None = None,
    *,
    session: requests.Session | None = None,
    state_path: Path | str | None = None,
) -> dict[str, Any]:
    """
    完成短信验证码登录，并原子写入 `workspace/state.json`。
    同时快照当前 `.env` 的 `LYNKCO_REFRESH_TOKEN` 指纹，避免下次运行时被旧 `.env` 回退。
    """
    resolved_dev_id = device_id or uuid.uuid4().hex[:16]
    result = login_by_mobile_code(resolved_dev_id, mobile, verification_code, session=session)
    save_user_state(
        {
            "token": result["token"],
            "refreshToken": result.get("refreshToken", ""),
            "deviceId": resolved_dev_id,
            "tokenExpireAt": result.get("expireAt"),
            "refreshExpireAt": result.get("refreshExpireAt"),
        },
        source="login",
        snapshot_env_hash=True,
        state_path=state_path,
    )
    return result


_GEETEST_HTML_TEMPLATE = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>LynkCo 极验滑块辅助验证</title>
<script src="{api_server}/www/gt4.js"></script>
<style>
  body {{ font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
         background: #0f172a; color: #e2e8f0; display: flex; flex-direction: column;
         align-items: center; padding: 40px 16px; }}
  h2 {{ margin-bottom: 4px; }}
  .hint {{ color: #94a3b8; margin-bottom: 24px; text-align: center; }}
  #captcha-box {{ margin: 16px 0; }}
  #result-box {{ width: 100%; max-width: 640px; margin-top: 24px; display: none; }}
  textarea {{ width: 100%; height: 120px; box-sizing: border-box; background: #1e293b;
             color: #4ade80; border: 1px solid #334155; border-radius: 8px; padding: 12px;
             font-family: Menlo, Consolas, monospace; font-size: 13px; }}
  button {{ margin-top: 12px; padding: 10px 20px; border: none; border-radius: 6px;
           background: #3b82f6; color: white; font-size: 14px; cursor: pointer; }}
  #copied-tip {{ color: #4ade80; margin-left: 12px; display: none; }}
  #error-box {{ color: #f87171; margin-top: 16px; display: none; max-width: 640px; text-align: center; }}
</style>
</head>
<body>
  <h2>LynkCo 领克 App 登录 · 极验滑块验证</h2>
  <p class="hint">场景：<b>{scene}</b> ｜ 请完成下方滑块拖动后复制 JSON 粘贴回终端。</p>
  <div id="captcha-box"></div>
  <div id="result-box">
    <textarea id="result-text" readonly></textarea><br />
    <button onclick="copyResult()">复制结果 JSON</button>
    <span id="copied-tip">已复制</span>
  </div>
  <div id="error-box">加载极验 SDK 失败，请更换浏览器或重试。</div>
<script>
  var geetestConfig = {{
    captchaId: "{captcha_id}",
    apiServers: ["{api_server_host}"],
    protocol: "https://",
  }};
  function onGeetestSuccess(captchaObj) {{
    captchaObj.onSuccess(function () {{
      var result = captchaObj.getValidate();
      var payload = {{
        lotNumber: result.lot_number,
        captchaOutput: result.captcha_output,
        passToken: result.pass_token,
        genTime: result.gen_time,
        scene: "{scene}",
      }};
      document.getElementById("result-text").value = JSON.stringify(payload);
      document.getElementById("result-box").style.display = "block";
    }});
    captchaObj.onError(function () {{
      document.getElementById("error-box").style.display = "block";
    }});
    captchaObj.onClose(function () {{
      document.getElementById("captcha-box").innerHTML =
        '<button onclick="window.__captchaObj.showBox()">重新打开滑块验证</button>';
    }});
    window.__captchaObj = captchaObj;
    captchaObj.appendTo("#captcha-box");
    captchaObj.showBox();
  }}
  function copyResult() {{
    var textarea = document.getElementById("result-text");
    textarea.select();
    document.execCommand("copy");
    var tip = document.getElementById("copied-tip");
    tip.style.display = "inline";
    setTimeout(function () {{ tip.style.display = "none"; }}, 1500);
  }}
  if (typeof initGeetest === "function") {{
    initGeetest(geetestConfig, onGeetestSuccess);
  }} else {{
    document.getElementById("error-box").style.display = "block";
  }}
</script>
</body>
</html>
"""


def generate_geetest_html(
    scene: str,
    config: dict[str, Any] | None = None,
    device_id: str | None = None,
    output_dir: Path | str | None = None,
) -> Path:
    """生成本地极验滑块辅助页面（写入 workspace 目录，不污染 src/）。"""
    if config is None:
        resolved_dev_id = device_id or uuid.uuid4().hex[:16]
        config = get_security_config(resolved_dev_id)

    data = config.get("data") or {}
    captcha_id = data.get("captchaId")
    api_server = data.get("apiServer") or "https://captcha4.geely.com"
    api_server_host = api_server.split("://", 1)[-1].rstrip("/")
    if not captcha_id:
        raise RuntimeError(f"极验配置响应中未找到 captchaId: {mask_sensitive(config)}")

    html = _GEETEST_HTML_TEMPLATE.format(
        api_server=api_server,
        api_server_host=api_server_host,
        captcha_id=captcha_id,
        scene=scene,
    )

    target_dir = Path(output_dir) if output_dir is not None else get_workspace_dir()
    target_dir.mkdir(parents=True, exist_ok=True)
    html_path = target_dir / "geetest_helper.html"
    html_path.write_text(html, encoding="utf-8")
    return html_path


def _parse_geetest_result_json(raw: str) -> dict[str, Any]:
    raw_cleaned = raw.strip()
    result = json.loads(raw_cleaned)
    required = ("lotNumber", "captchaOutput", "passToken", "genTime", "scene")
    missing = [k for k in required if not result.get(k)]
    if missing:
        raise ValueError(f"粘贴的 JSON 缺少必要字段: {missing}")
    return result


def serve_geetest_html(html_path: Path | str):
    """启动仅监听 127.0.0.1 的临时 HTTP 服务提供滑块页面。"""
    path = Path(html_path)
    directory = str(path.parent)
    filename = path.name

    class _Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, directory=directory, **kwargs)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    httpd = socketserver.TCPServer(("127.0.0.1", 0), _Handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread, f"http://127.0.0.1:{port}/{filename}"


def _cleanup_geetest_resources(httpd: Any, html_path: Path | None) -> None:
    if httpd is not None:
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass
    if html_path is not None and html_path.exists():
        try:
            html_path.unlink()
        except OSError:
            pass


def format_safe_login_summary(result: dict[str, Any]) -> dict[str, Any]:
    """构造登录成功后的安全脱敏摘要（强制脱敏 token 与 refreshToken）。"""
    safe = mask_sensitive(result)
    if isinstance(safe, dict):
        if "token" in safe:
            safe["token"] = "***"
        if "refreshToken" in safe:
            safe["refreshToken"] = "***"
    return safe


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m src.lynkco.login",
        description="领克 App 交互式登录工具（极验滑块 + 短信验证码，写入 workspace/state.json）",
    )
    parser.add_argument("mobile", help="领克账号手机号")
    parser.add_argument(
        "--device-id",
        default="",
        help="可选，显式指定本次登录使用的 deviceId（留空自动生成 16 位随机值）",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    load_project_env()
    setup_logging()

    parser = build_parser()
    args = parser.parse_args(argv)

    mobile = args.mobile.strip()
    device_id = args.device_id.strip() or uuid.uuid4().hex[:16]
    logger.info("启动交互登录流程：mobile={} deviceId={}", mask_mobile(mobile), device_id)

    try:
        config = get_security_config(device_id)
        logger.info("极验配置获取成功: {}", json.dumps(mask_sensitive(config), ensure_ascii=False))
    except Exception as exc:
        logger.error("获取极验配置失败: {}", exc)
        return 1

    html_path: Path | None = None
    httpd = None
    try:
        try:
            html_path = generate_geetest_html("mobileLoginSendsms", config=config)
            httpd, _thread, url = serve_geetest_html(html_path)
            logger.info("滑块辅助页面已就绪: {}", url)
            webbrowser.open(url)
        except Exception as exc:
            logger.warning("自动生成/打开辅助页面失败，可退回手动粘贴结果 JSON: {}", exc)

        raw_json = input("完成滑块后，请粘贴结果 JSON 并回车 > ").strip()
        try:
            geetest_result = _parse_geetest_result_json(raw_json)
        except Exception as exc:
            logger.error("解析滑块结果 JSON 失败: {}", exc)
            return 1

        try:
            validate_result = validate_geetest(
                device_id,
                geetest_result["lotNumber"],
                geetest_result["captchaOutput"],
                geetest_result["passToken"],
                geetest_result["genTime"],
                geetest_result["scene"],
            )
            logger.info(
                "极验校验响应: {}", json.dumps(mask_sensitive(validate_result), ensure_ascii=False)
            )
            certify_id = (validate_result.get("data") or {}).get("certifyId")
            if not certify_id:
                logger.error("极验校验响应中未找到 certifyId")
                return 1
        except Exception as exc:
            logger.error("极验校验失败: {}", exc)
            return 1

        try:
            sms_result = send_login_sms(device_id, mobile, certify_id)
            logger.info(
                "短信发送响应: {}", json.dumps(mask_sensitive(sms_result), ensure_ascii=False)
            )
        except Exception as exc:
            logger.error("发送短信验证码失败: {}", exc)
            return 1

        verification_code = input("请输入收到的短信验证码 > ").strip()
        try:
            result = login_with_geetest_and_sms(mobile, verification_code, device_id=device_id)
            safe_summary = format_safe_login_summary(result)
            logger.info(
                "登录成功，凭据已原子写入 state.json: {}",
                json.dumps(safe_summary, ensure_ascii=False),
            )
            return 0
        except Exception as exc:
            logger.error("登录失败: {}", exc)
            return 1
    finally:
        _cleanup_geetest_resources(httpd, html_path)


if __name__ == "__main__":
    sys.exit(main())
