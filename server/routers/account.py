# -*- coding: utf-8 -*-
"""车友个人操作面板路由：配置、状态查验、立即执行（含冷却与日限流）、导出与物理销毁。"""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response

from server.config import now_shanghai, today_shanghai_str
from server.models import (
    AccountSettingsUpdateRequest,
    ChangePasswordRequest,
    LegalAcceptRequest,
    PasswordConfirmRequest,
    RebindJsonRequest,
)
from server.routers import (
    clear_user_session_cookie,
    get_http_session,
    require_user_any_legal,
    require_user_latest_legal,
    set_user_session_cookie,
)
from server.services.errors import ServiceError

router = APIRouter(prefix="/api/account", tags=["account"])


def _enforce_manual_cooldown(
    app_state: Any,
    *,
    action: str,
    account_id: str,
    message: str,
) -> float:
    now_ts = float(now_shanghai(app_state.clock).timestamp())
    cooldown_sec = int(app_state.config.manual_cooldown_sec)
    if cooldown_sec > 0:
        allowed, retry_after = app_state.limiter.check_and_hit(
            f"manual_cd:{action}:{account_id}",
            limit=1,
            window_sec=cooldown_sec,
            now_ts=now_ts,
        )
        if not allowed:
            raise ServiceError(
                429,
                "manual_cooldown",
                f"{message}（请在 {retry_after} 秒后再试）",
                detail={"retry_after": retry_after},
            )
    return now_ts


@router.get("/me")
def get_me(
    request: Request,
    account: dict[str, Any] = Depends(require_user_any_legal),
) -> dict[str, Any]:
    """返回当前用户脱敏仪表盘摘要（含 legal_reconsent_required 标识）。"""
    return request.app.state.account_svc.get_account_summary(str(account["id"]))


@router.post("/legal/accept")
def accept_legal(
    req: LegalAcceptRequest,
    request: Request,
    account: dict[str, Any] = Depends(require_user_any_legal),
) -> dict[str, Any]:
    """老用户重新确认最新版合规与风险声明以解锁仪表盘操作。"""
    if not req.accepted:
        raise ServiceError(400, "legal_not_accepted", "请先勾选同意全部合规与风险声明")
    return request.app.state.account_svc.accept_legal(str(account["id"]), req.legal_version)


@router.put("/settings")
def update_settings(
    req: AccountSettingsUpdateRequest,
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """增量更新偏好设置与通知渠道（留空保留原密文，仅 clear_* 擦除）。"""
    return request.app.state.account_svc.update_settings(str(account["id"]), req)


@router.put("/password")
def update_password(
    req: ChangePasswordRequest,
    request: Request,
    response: Response,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """修改站内管理密码并用新 token_version 换发会话 Cookie，旧 Cookie 立即作废。"""
    st = request.app.state
    account_id = str(account["id"])
    new_tv = st.account_svc.change_password(account_id, req.old_password, req.new_password)
    set_user_session_cookie(response, st, account_id, new_tv)
    return {"ok": True, "token_version": new_tv}


@router.post("/rebind-json")
async def rebind_json(
    req: RebindJsonRequest,
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """已登录用户粘贴最新迁移 JSON 恢复/更新自身凭据。"""
    st = request.app.state
    http_sess = get_http_session(request)
    return await asyncio.to_thread(
        st.account_svc.rebind_migration_json,
        str(account["id"]),
        req.raw_json,
        session=http_sess,
    )


@router.post("/test-notify")
async def test_notify(
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """发送脱敏测试推送（受 manual_cooldown_sec 冷却限制）。"""
    st = request.app.state
    account_id = str(account["id"])
    _enforce_manual_cooldown(
        st,
        action="test_notify",
        account_id=account_id,
        message="测试推送冷却中",
    )
    http_sess = get_http_session(request)
    return await asyncio.to_thread(st.account_svc.test_notify, account_id, session=http_sess)


@router.post("/status-check")
async def status_check(
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """只读查验线上签到状态与积分（不写防重锁、不发推送，受冷却限制）。"""
    st = request.app.state
    account_id = str(account["id"])
    _enforce_manual_cooldown(
        st,
        action="status_check",
        account_id=account_id,
        message="状态查询冷却中",
    )
    return await st.executor.status_check(account_id)


@router.post("/run-now")
async def run_now(
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """手动立即执行一次每日签到与分享（受冷却与北京时间自然日上限限制）。"""
    st = request.app.state
    account_id = str(account["id"])
    acct_status = str(account.get("status") or "")
    if acct_status in ("auth_invalid", "disabled_by_admin"):
        raise ServiceError(
            409,
            "account_not_active",
            f"账号当前状态为 {acct_status}，无法执行手动任务",
        )

    now_ts = _enforce_manual_cooldown(
        st,
        action="run_now",
        account_id=account_id,
        message="手动执行冷却中",
    )
    today_cst = today_shanghai_str(st.clock)
    daily_limit = int(st.config.manual_daily_limit)
    allowed_daily, retry_after = st.limiter.check_and_hit(
        f"manual_daily:run_now:{today_cst}:{account_id}",
        limit=daily_limit,
        window_sec=86400,
        now_ts=now_ts,
    )
    if not allowed_daily:
        raise ServiceError(
            429,
            "manual_daily_limit_exceeded",
            f"今日手动执行次数已达上限（{daily_limit} 次/天），请明日再试",
            detail={"retry_after": retry_after},
        )

    outcome = await st.executor.execute_account(
        account_id,
        trigger_source="manual",
        force=True,
    )
    return {
        "outcome_kind": outcome.outcome_kind,
        "sign_ok": outcome.sign_ok,
        "share_ok": outcome.share_ok,
        "point_before": outcome.point_before,
        "point_after": outcome.point_after,
        "continue_days": outcome.continue_days,
        "growth_level": outcome.growth_level,
        "growth_value": outcome.growth_value,
        "summary": outcome.summary,
        "biz_date": outcome.biz_date,
        "notify_result": outcome.notify_result,
    }


@router.post("/clear-today-lock")
def clear_today_lock(
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """清除今日完成防重锁与自动重试计时器。"""
    request.app.state.account_svc.clear_today_lock(str(account["id"]))
    return {"ok": True}


@router.get("/logs")
def list_logs(
    request: Request,
    limit: int = Query(default=30, ge=1, le=100),
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """返回最近 N 条脱敏运行日志。"""
    logs = request.app.state.account_svc.list_logs(str(account["id"]), limit=limit)
    return {"logs": logs}


@router.post("/export-migration")
def export_migration(
    req: PasswordConfirmRequest,
    request: Request,
    account: dict[str, Any] = Depends(require_user_latest_legal),
) -> dict[str, Any]:
    """二次验密后导出用户自有迁移 JSON（绝不含服务端 system_secrets）。"""
    return request.app.state.account_svc.export_migration_json(str(account["id"]), req.password)


@router.delete("/me")
def destroy_me(
    req: PasswordConfirmRequest,
    request: Request,
    response: Response,
    account: dict[str, Any] = Depends(require_user_any_legal),
) -> dict[str, Any]:
    """二次验密后物理彻底销毁账号、日志与全部密文并清除会话 Cookie。"""
    st = request.app.state
    st.account_svc.destroy_account(str(account["id"]), req.password)
    clear_user_session_cookie(response, st)
    return {"ok": True, "destroyed": True}
