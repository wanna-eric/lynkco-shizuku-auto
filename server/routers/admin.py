# -*- coding: utf-8 -*-
"""管理员控制台路由：零明文总览、CDN/手动应用密钥管理、邀请码、脱敏账号治理与系统设置。"""
from __future__ import annotations

import asyncio
from datetime import timedelta
import hmac
import secrets as std_secrets
import sqlite3
from typing import Any

from fastapi import APIRouter, Depends, Request, Response

from server.config import now_shanghai, today_shanghai_str
from server.models import (
    AdminAccountPatchRequest,
    AdminInviteCreateRequest,
    AdminInvitePatchRequest,
    AdminLoginRequest,
    AdminSecretsManualRequest,
    AdminSettingsUpdateRequest,
)
from server.routers import (
    clear_admin_session_cookie,
    get_http_session,
    require_admin_session,
    resolve_client_ip,
    set_admin_session_cookie,
)
from server.services.errors import ServiceError
from src.lynkco.common import redact_text

router = APIRouter(prefix="/api/admin", tags=["admin"])

_ADMIN_ACCOUNT_COLUMNS = (
    "id, display_label, login_type, mobile_verified, status, "
    "schedule_window, assigned_minute_of_day, last_success_date, "
    "last_run_at, last_run_status, last_point, last_continue_days, created_at"
)


def _format_minute(minute_of_day: int) -> str:
    clamped = max(0, min(1439, int(minute_of_day)))
    return f"{clamped // 60:02d}:{clamped % 60:02d}"


def _serialize_admin_account(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "display_label": str(row["display_label"]),
        "login_type": str(row["login_type"]),
        "mobile_verified": bool(row["mobile_verified"]),
        "status": str(row["status"]),
        "schedule_window": str(row["schedule_window"]),
        "assigned_time": _format_minute(int(row["assigned_minute_of_day"])),
        "last_success_date": row["last_success_date"],
        "last_run_at": row["last_run_at"],
        "last_run_status": row["last_run_status"],
        "last_point": row["last_point"],
        "last_continue_days": row["last_continue_days"],
        "created_at": str(row["created_at"]),
    }


def _serialize_invite(row: sqlite3.Row) -> dict[str, Any]:
    max_uses = int(row["max_uses"])
    used_count = int(row["used_count"])
    return {
        "id": int(row["id"]),
        "code": str(row["code"]),
        "note": str(row["note"] or ""),
        "max_uses": max_uses,
        "used_count": used_count,
        "remaining": max(0, max_uses - used_count),
        "expires_at": row["expires_at"],
        "enabled": bool(row["enabled"]),
        "created_at": str(row["created_at"]),
    }


@router.post("/login")
def admin_login(
    req: AdminLoginRequest,
    request: Request,
    response: Response,
) -> dict[str, Any]:
    """恒定时间校验管理员令牌 + 单 IP 连续 5 次失败锁定 15 分钟。"""
    st = request.app.state
    client_ip = resolve_client_ip(request)
    now_ts = float(now_shanghai(st.clock).timestamp())
    lock_bucket = f"admin_login_fail:ip:{client_ip}"

    locked, retry_after = st.limiter.is_locked(lock_bucket, now_ts=now_ts)
    if locked:
        raise ServiceError(
            429,
            "admin_locked",
            f"管理员登录失败次数过多，请在 {retry_after} 秒后再试",
            detail={"retry_after": retry_after},
        )

    matched = hmac.compare_digest(
        req.token.encode("utf-8"),
        st.config.admin_token.encode("utf-8"),
    )
    if not matched:
        locked_now, wait_sec = st.limiter.record_failure(
            lock_bucket,
            max_failures=5,
            window_sec=900,
            lock_sec=900,
            now_ts=now_ts,
        )
        if locked_now:
            raise ServiceError(
                429,
                "admin_locked",
                f"管理员令牌连续错误 5 次，已锁定 15 分钟，请在 {wait_sec} 秒后再试",
                detail={"retry_after": wait_sec},
            )
        raise ServiceError(401, "invalid_admin_token", "管理员令牌错误")

    st.limiter.clear_failures(lock_bucket)
    set_admin_session_cookie(response, st)
    return {"ok": True}


@router.post("/logout")
def admin_logout(request: Request, response: Response) -> dict[str, Any]:
    """清除管理员会话 Cookie。"""
    clear_admin_session_cookie(response, request.app.state)
    return {"ok": True}


@router.get("/overview")
def admin_overview(
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """返回名额、今日执行健康度统计、熔断状态与脱敏应用密钥状态。"""
    st = request.app.state
    today_cst = today_shanghai_str(st.clock)
    today_prefix = f"{today_cst}%"

    with st.db.connect() as conn:
        total_accounts = int(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0])
        max_accounts = st.auth_svc.get_max_accounts(conn=conn)

        status_rows = conn.execute(
            "SELECT status, COUNT(*) AS cnt FROM accounts GROUP BY status"
        ).fetchall()
        status_counts = {str(r["status"]): int(r["cnt"]) for r in status_rows}

        today_success = int(
            conn.execute(
                "SELECT COUNT(*) FROM accounts WHERE last_success_date = ?",
                (today_cst,),
            ).fetchone()[0]
        )
        today_partial_failed = int(
            conn.execute(
                "SELECT COUNT(*) FROM accounts WHERE last_run_at LIKE ? AND last_run_status = 'partial_failed'",
                (today_prefix,),
            ).fetchone()[0]
        )
        today_failed = int(
            conn.execute(
                "SELECT COUNT(*) FROM accounts WHERE last_run_at LIKE ? AND last_run_status = 'failed'",
                (today_prefix,),
            ).fetchone()[0]
        )
        scheduler_paused = (
            st.db.get_setting("scheduler_paused", "0", conn=conn).strip().lower()
            in ("1", "true", "yes", "on")
        )
        pause_reason = redact_text(st.db.get_setting("scheduler_pause_reason", "", conn=conn))
        announcement = st.db.get_setting("announcement", "", conn=conn)

    return {
        "today_cst": today_cst,
        "quota": {
            "accounts_count": total_accounts,
            "max_accounts": max_accounts,
            "remaining_slots": max(0, max_accounts - total_accounts),
        },
        "stats": {
            "active": status_counts.get("active", 0),
            "paused_by_user": status_counts.get("paused_by_user", 0),
            "disabled_by_admin": status_counts.get("disabled_by_admin", 0),
            "auth_invalid": status_counts.get("auth_invalid", 0),
            "today_success": today_success,
            "today_partial_failed": today_partial_failed,
            "today_failed": today_failed,
        },
        "scheduler": {
            "running": st.scheduler.is_running(),
            "paused": scheduler_paused,
            "pause_reason": pause_reason,
        },
        "secrets": st.secrets_svc.get_status(),
        "settings": {
            "run_mode": st.config.run_mode,
            "max_accounts": max_accounts,
            "require_invite_code": st.auth_svc.is_invite_required(),
            "announcement": announcement,
            "allow_custom_time": st.config.run_mode == "self_hosted",
        },
    }


@router.post("/secrets/refresh-cdn")
async def refresh_secrets_from_cdn(
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """一键从领克官方 CDN 按需切片提取最新应用签名密钥并加密入库。"""
    st = request.app.state
    http_sess = get_http_session(request)
    try:
        return await asyncio.to_thread(st.secrets_svc.refresh_from_cdn, session=http_sess)
    except Exception as exc:
        safe_err = redact_text(str(exc))
        raise ServiceError(502, "cdn_refresh_failed", f"CDN 提取应用密钥失败：{safe_err}") from None


@router.put("/secrets/manual")
def save_secrets_manual(
    req: AdminSecretsManualRequest,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """手动导入或覆盖应用级签名密钥（绝不回传明文）。"""
    st = request.app.state
    try:
        return st.secrets_svc.save_manual(req.model_dump())
    except ValueError as exc:
        raise ServiceError(400, "invalid_secrets", redact_text(str(exc))) from None


@router.get("/invites")
def list_invites(
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """列出全部邀请码及其使用余量。"""
    with request.app.state.db.connect() as conn:
        rows = conn.execute(
            """
            SELECT id, code, note, max_uses, used_count, expires_at, enabled, created_at
            FROM invite_codes
            ORDER BY id DESC
            """
        ).fetchall()
    return {"invites": [_serialize_invite(r) for r in rows]}


@router.post("/invites")
def create_invite(
    req: AdminInviteCreateRequest,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """生成新邀请码（支持自定义前缀/编码、有效期天数与使用上限）。"""
    st = request.app.state
    now_dt = now_shanghai(st.clock)
    now_iso = now_dt.isoformat()
    code = req.code or f"LKY-{std_secrets.token_hex(5).upper()}"
    expires_at = (
        (now_dt + timedelta(days=int(req.expires_in_days))).isoformat()
        if req.expires_in_days is not None
        else None
    )

    try:
        with st.db.transaction() as conn:
            cur = conn.execute(
                """
                INSERT INTO invite_codes (code, note, max_uses, used_count, expires_at, enabled, created_at)
                VALUES (?, ?, ?, 0, ?, 1, ?)
                """,
                (code, req.note, int(req.max_uses), expires_at, now_iso),
            )
            row = conn.execute(
                """
                SELECT id, code, note, max_uses, used_count, expires_at, enabled, created_at
                FROM invite_codes
                WHERE id = ?
                """,
                (cur.lastrowid,),
            ).fetchone()
    except sqlite3.IntegrityError:
        raise ServiceError(409, "invite_code_exists", "该邀请码已存在，请更换编码") from None

    assert row is not None
    return _serialize_invite(row)


@router.patch("/invites/{invite_id}")
def patch_invite(
    invite_id: int,
    req: AdminInvitePatchRequest,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """启停邀请码或调整可用次数/备注。"""
    updates: list[str] = []
    params: list[Any] = []
    if req.enabled is not None:
        updates.append("enabled = ?")
        params.append(1 if req.enabled else 0)
    if req.max_uses is not None:
        updates.append("max_uses = ?")
        params.append(int(req.max_uses))
    if req.note is not None:
        updates.append("note = ?")
        params.append(req.note)

    with request.app.state.db.transaction() as conn:
        if updates:
            cur = conn.execute(
                f"UPDATE invite_codes SET {', '.join(updates)} WHERE id = ?",
                (*params, invite_id),
            )
            if cur.rowcount == 0:
                raise ServiceError(404, "invite_not_found", "邀请码不存在")
        row = conn.execute(
            """
            SELECT id, code, note, max_uses, used_count, expires_at, enabled, created_at
            FROM invite_codes
            WHERE id = ?
            """,
            (invite_id,),
        ).fetchone()
    if row is None:
        raise ServiceError(404, "invite_not_found", "邀请码不存在")
    return _serialize_invite(row)


@router.delete("/invites/{invite_id}")
def delete_invite(
    invite_id: int,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """删除指定邀请码。"""
    with request.app.state.db.transaction() as conn:
        cur = conn.execute("DELETE FROM invite_codes WHERE id = ?", (invite_id,))
        if cur.rowcount == 0:
            raise ServiceError(404, "invite_not_found", "邀请码不存在")
    return {"ok": True}


@router.get("/accounts")
def list_admin_accounts(
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """返回全量脱敏账号列表（绝不读取或返回任何密文、手机号、Token 或推送密钥）。"""
    with request.app.state.db.connect() as conn:
        rows = conn.execute(
            f"""
            SELECT {_ADMIN_ACCOUNT_COLUMNS}
            FROM accounts
            ORDER BY created_at DESC
            """
        ).fetchall()
    return {"accounts": [_serialize_admin_account(r) for r in rows]}


@router.patch("/accounts/{account_id}")
def patch_admin_account(
    account_id: str,
    req: AdminAccountPatchRequest,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """管理员紧急禁用或恢复托管账号状态。"""
    st = request.app.state
    now_iso = now_shanghai(st.clock).isoformat()
    with st.db.transaction() as conn:
        if req.status == "active":
            cur = conn.execute(
                """
                UPDATE accounts
                SET status = ?,
                    retry_after_ts = NULL,
                    updated_at = ?
                WHERE id = ?
                """,
                (req.status, now_iso, account_id),
            )
        else:
            cur = conn.execute(
                """
                UPDATE accounts
                SET status = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (req.status, now_iso, account_id),
            )
        if cur.rowcount == 0:
            raise ServiceError(404, "account_not_found", "账号不存在或已销毁")
        row = conn.execute(
            f"SELECT {_ADMIN_ACCOUNT_COLUMNS} FROM accounts WHERE id = ?",
            (account_id,),
        ).fetchone()
    assert row is not None
    return _serialize_admin_account(row)


@router.delete("/accounts/{account_id}")
def delete_admin_account(
    account_id: str,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """管理员强制物理彻底销毁指定账号及其日志。"""
    if not request.app.state.db.hard_delete_account(account_id):
        raise ServiceError(404, "account_not_found", "账号不存在或已销毁")
    return {"ok": True, "destroyed": True}


@router.put("/settings")
def update_admin_settings(
    req: AdminSettingsUpdateRequest,
    request: Request,
    _: dict[str, Any] = Depends(require_admin_session),
) -> dict[str, Any]:
    """更新全局名额、公告、邀请码开关及暂停/恢复调度器（解除熔断）。"""
    st = request.app.state
    if req.require_invite_code is False and st.config.run_mode == "public":
        raise ServiceError(
            400,
            "public_mode_requires_invite",
            "公网模式强制开启邀请码准入，不允许关闭",
        )

    now_iso = now_shanghai(st.clock).isoformat()
    with st.db.transaction() as conn:
        if req.max_accounts is not None:
            st.db.set_setting(
                "max_accounts", str(int(req.max_accounts)), conn=conn, updated_at=now_iso
            )
        if req.announcement is not None:
            st.db.set_setting("announcement", req.announcement, conn=conn, updated_at=now_iso)
        if req.require_invite_code is not None:
            st.db.set_setting(
                "require_invite_code",
                "1" if req.require_invite_code else "0",
                conn=conn,
                updated_at=now_iso,
            )
        if req.scheduler_paused is not None:
            if req.scheduler_paused:
                st.db.set_setting("scheduler_paused", "1", conn=conn, updated_at=now_iso)
                if not st.db.get_setting("scheduler_pause_reason", "", conn=conn):
                    st.db.set_setting(
                        "scheduler_pause_reason",
                        "管理员手动暂停后台调度",
                        conn=conn,
                        updated_at=now_iso,
                    )
            else:
                st.db.set_setting("scheduler_paused", "0", conn=conn, updated_at=now_iso)
                st.db.set_setting("scheduler_pause_reason", "", conn=conn, updated_at=now_iso)

        paused_now = (
            st.db.get_setting("scheduler_paused", "0", conn=conn).strip().lower()
            in ("1", "true", "yes", "on")
        )
        pause_reason_now = redact_text(
            st.db.get_setting("scheduler_pause_reason", "", conn=conn)
        )
        announcement_now = st.db.get_setting("announcement", "", conn=conn)
        max_accounts_now = st.auth_svc.get_max_accounts(conn=conn)

    if req.scheduler_paused is False:
        st.scheduler.reset_circuit_breaker()

    return {
        "ok": True,
        "scheduler": {
            "running": st.scheduler.is_running(),
            "paused": paused_now,
            "pause_reason": pause_reason_now,
        },
        "settings": {
            "run_mode": st.config.run_mode,
            "max_accounts": max_accounts_now,
            "require_invite_code": st.auth_svc.is_invite_required(),
            "announcement": announcement_now,
            "allow_custom_time": st.config.run_mode == "self_hosted",
        },
    }
