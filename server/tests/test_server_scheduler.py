# -*- coding: utf-8 -*-
"""Task 6 单账号任务执行器、错误分类与东八区错峰全局熔断调度器离线单测。"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import random
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock
import uuid

import requests

from server.config import SHANGHAI_TZ, ServerConfig, load_server_config
from server.crypto import CryptoBox
from server.db import Database
from server.legal import LEGAL_VERSION
from server.services.admin_alert import AdminAlertService
from server.services.app_secrets import AppSecretsService
from server.services.errors import encrypt_account_credentials
from src.lynkco import common, share, sign


class _FakeClock:
    """可控东八区时钟。"""

    def __init__(self, dt: datetime) -> None:
        self._dt = dt.astimezone(SHANGHAI_TZ)

    def __call__(self) -> datetime:
        return self._dt

    def set_dt(self, dt: datetime) -> None:
        self._dt = dt.astimezone(SHANGHAI_TZ)

    def advance(self, seconds: float) -> None:
        self._dt = self._dt + timedelta(seconds=float(seconds))


def _mock_response(
    payload: dict | None = None,
    *,
    status_code: int = 200,
    text: str | None = None,
    headers: dict[str, str] | None = None,
    raise_http_error: bool = False,
) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = dict(headers or {})
    if payload is not None:
        resp.json.return_value = payload
        resp.text = text if text is not None else json.dumps(payload, ensure_ascii=False)
    else:
        resp.json.side_effect = ValueError("Response is not JSON")
        resp.text = text or ""
    if raise_http_error:
        http_err = requests.HTTPError(f"HTTP {status_code}", response=resp)
        resp.raise_for_status.side_effect = http_err
    else:
        resp.raise_for_status.return_value = None
    return resp


def _make_config(tmp_path: Path, **overrides: str) -> ServerConfig:
    env = {
        "RUN_MODE": "public",
        "SERVER_MASTER_KEY": (bytes([0x55]) * 32).hex(),
        "SERVER_ADMIN_TOKEN": "AdminToken_Test_Entropy_Task6_888",
        "SERVER_DATA_DIR": str(tmp_path / "data"),
        "MAX_ACCOUNTS": "50",
    }
    env.update(overrides)
    return load_server_config(env)


class TestServerSchedulerAndExecutor(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)
        self.clock = _FakeClock(datetime(2026, 12, 17, 7, 30, 0, tzinfo=SHANGHAI_TZ))

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def _bootstrap(self, *, run_mode: str = "public", **env_overrides: str):
        cfg = _make_config(self.tmp_path, RUN_MODE=run_mode, **env_overrides)
        db = Database(cfg.db_path)
        db.init_schema(
            default_settings={
                "max_accounts": str(cfg.max_accounts),
                "scheduler_paused": "0",
                "scheduler_pause_reason": "",
                "require_invite_code": "1" if cfg.require_invite_code else "0",
            }
        )
        crypto = CryptoBox(cfg.master_key_bytes)
        secrets_svc = AppSecretsService(db, crypto, clock=self.clock)
        secrets_svc.save_manual(
            {
                "nativeAppKey": "100000001",
                "nativeAppSecret": "TestAppSecret_Task6_32Chars_0001",
                "nativeAppCode": "TestNativeAppCode_Task6_01",
            }
        )
        admin_alert = AdminAlertService(cfg)
        return cfg, db, crypto, secrets_svc, admin_alert

    def _insert_account(
        self,
        db: Database,
        crypto: CryptoBox,
        *,
        account_id: str | None = None,
        token: str = "bearerINIT-TOKEN-123456",
        refresh_token: str = "bearerINIT-RT-123456",
        device_id: str = "dev-task6-001",
        token_expire_at: int | None = None,
        refresh_expire_at: int | None = None,
        notify_config: dict | None = None,
        do_share: int = 1,
        energy_delay_sec: int = 0,
        assigned_minute_of_day: int = 450,
        status: str = "active",
        legal_accepted_version: str = LEGAL_VERSION,
        last_success_date: str | None = None,
        retry_after_ts: int | None = None,
        retry_date: str | None = None,
        auth_invalid_notified: int = 0,
    ) -> str:
        aid = account_id or str(uuid.uuid4())
        tok_enc, rt_enc, dev_enc = encrypt_account_credentials(
            crypto,
            aid,
            token=token,
            refresh_token=refresh_token,
            device_id=device_id,
        )
        notify_enc = ""
        if notify_config:
            notify_enc = crypto.encrypt_field(
                json.dumps(notify_config, ensure_ascii=False, separators=(",", ":")),
                table="accounts",
                record_id=aid,
                column="notify_config_enc",
            )
        now_iso = self.clock().isoformat()
        uid_hash = crypto.blind_index("uid", f"uid-{aid}")
        login_hash = crypto.blind_index("mobile", f"mob-{aid}")
        with db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO accounts (
                    id, login_type, login_id_hash, lynkco_user_id_hash,
                    mobile_verified, display_label, password_hash, token_version,
                    token_enc, refresh_token_enc, device_id_enc,
                    token_expire_at, refresh_expire_at, notify_config_enc,
                    do_share, energy_delay_sec, schedule_window, assigned_minute_of_day,
                    status, auth_invalid_reason, auth_invalid_notified,
                    last_success_date, retry_after_ts, retry_date,
                    legal_accepted_version, legal_accepted_at,
                    created_at, updated_at
                ) VALUES (
                    ?, 'mobile', ?, ?, 1, ?, 'scrypt$dummy', 1,
                    ?, ?, ?, ?, ?, ?,
                    ?, ?, 'early_morning', ?,
                    ?, '', ?,
                    ?, ?, ?,
                    ?, ?, ?, ?
                )
                """,
                (
                    aid,
                    login_hash,
                    uid_hash,
                    f"138****{aid[-4:]}",
                    tok_enc,
                    rt_enc,
                    dev_enc,
                    token_expire_at,
                    refresh_expire_at,
                    notify_enc,
                    do_share,
                    energy_delay_sec,
                    assigned_minute_of_day,
                    status,
                    auth_invalid_notified,
                    last_success_date,
                    retry_after_ts,
                    retry_date,
                    legal_accepted_version,
                    now_iso,
                    now_iso,
                    now_iso,
                ),
            )
        return aid

    def _make_standard_session(
        self,
        *,
        on_refresh=None,
        on_sign_day=None,
        on_do_sign=None,
        on_share=None,
        on_notify_get=None,
        on_notify_post=None,
        energy_points=(100, 120),
    ) -> MagicMock:
        lock = threading.Lock()
        energy_calls = {"n": 0}

        def fake_get(url: str, params=None, headers=None, timeout=None, **kwargs):
            if "api.day.app" in url:
                if on_notify_get:
                    return on_notify_get(url, params=params, headers=headers, **kwargs)
                return _mock_response({"code": 200, "message": "success"})
            if url.endswith("/auth/login/refresh"):
                if on_refresh:
                    return on_refresh(url, params=params, headers=headers, **kwargs)
                rt = str((params or {}).get("refreshToken") or "")
                return _mock_response(
                    {
                        "code": "success",
                        "data": {
                            "centerTokenDto": {
                                "token": f"bearerNEW_AT_{rt}",
                                "refreshToken": f"bearerROTATED_RT_{rt}",
                                "expireAt": int(self.clock().timestamp() * 1000) + 3600_000,
                                "refreshExpireAt": int(self.clock().timestamp() * 1000) + 86400_000,
                            }
                        },
                    }
                )
            raise AssertionError(f"Unexpected GET {url}")

        def fake_post(url: str, params=None, json=None, headers=None, timeout=None, **kwargs):
            if on_notify_post:
                return on_notify_post(url, params=params, json=json, headers=headers, **kwargs)
            return _mock_response({"code": 0})

        def fake_request(method: str, url: str, headers=None, timeout=None, **kwargs):
            path = url.replace(common.BASE_URL, "")
            if path == sign.EP_MY_ENERGY:
                with lock:
                    idx = min(energy_calls["n"], len(energy_points) - 1)
                    energy_calls["n"] += 1
                return _mock_response({"code": "success", "data": {"point": energy_points[idx]}})
            if path == sign.EP_SIGN_DAY_INFO:
                if on_sign_day:
                    return on_sign_day(method, path, headers=headers, **kwargs)
                return _mock_response({"success": True, "data": {"signStatus": 0}})
            if path == sign.EP_SIGN_UPGRADE:
                if on_do_sign:
                    return on_do_sign(method, path, headers=headers, **kwargs)
                return _mock_response({"success": True, "data": {"rewardEnergyNumber": 10}})
            if path == sign.EP_CONTINUE_DAYS:
                return _mock_response(
                    {"code": "success", "data": {"continueDays": 9, "signCardNumber": 1}}
                )
            if path == sign.EP_MY_GROWTH:
                return _mock_response(
                    {"code": "success", "data": {"accountLevelVo": {"name": "三级", "growth": 880}}}
                )
            if path == sign.EP_TASK_LIST:
                return _mock_response({"code": "success", "data": []})
            if path == share.EP_EXPLORE_SQUARE_INDEX:
                return _mock_response(
                    {
                        "code": "success",
                        "data": [{"articleId": "778899", "contentType": "文章", "title": "每日好文"}],
                    }
                )
            if path == share.EP_GET_SHARE_CODE:
                if on_share:
                    return on_share(method, path, headers=headers, **kwargs)
                return _mock_response({"code": "success", "data": "SC_MOCK_001"})
            if path == share.EP_SHARE_REPORTING_SIMPLE:
                if on_share:
                    return on_share(method, path, headers=headers, **kwargs)
                return _mock_response({"code": "success", "message": "ok"})
            raise AssertionError(f"Unexpected request {method} {url}")

        sess = MagicMock()
        sess.get.side_effect = fake_get
        sess.post.side_effect = fake_post
        sess.request.side_effect = fake_request
        return sess

    def test_execute_account_refreshes_token_atomically_and_records_success(self) -> None:
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, _alert = self._bootstrap()
        expired_ms = int(self.clock().timestamp() * 1000) - 60_000
        old_token = "bearerEXPIRED-OLD-TOKEN-999"
        old_rt = "bearerINITIAL-REFRESH-TOKEN-111"
        new_token = "bearerATOMIC-NEW-TOKEN-222"
        new_rt = "bearerATOMIC-ROTATED-RT-333"
        bark_key = "BarkSecretKey_Task6_01"

        aid = self._insert_account(
            db,
            crypto,
            token=old_token,
            refresh_token=old_rt,
            token_expire_at=expired_ms,
            refresh_expire_at=expired_ms + 86400_000,
            notify_config={"barkKey": bark_key, "barkGroup": "lynkco"},
        )

        # 预填 30 条历史 run_logs，验证执行后滚动修剪仍保留上限 30 条
        with db.transaction() as conn:
            for i in range(30):
                conn.execute(
                    """
                    INSERT INTO run_logs (
                        account_id, biz_date, trigger_source, status,
                        sign_ok, share_ok, point_before, point_after,
                        continue_days, summary, created_at
                    ) VALUES (?, '2026-11-01', 'scheduled', 'success', 1, 1, '10', '20', 1, ?, ?)
                    """,
                    (aid, f"old-log-{i}", "2026-11-01T07:30:00+08:00"),
                )

        notify_calls: list[str] = []

        def fake_refresh(url, params=None, headers=None, **kwargs):
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": new_token,
                            "refreshToken": new_rt,
                            "expireAt": int(self.clock().timestamp() * 1000) + 7200_000,
                            "refreshExpireAt": int(self.clock().timestamp() * 1000) + 2592000_000,
                        }
                    },
                }
            )

        def fake_notify_get(url, params=None, headers=None, **kwargs):
            notify_calls.append(url)
            return _mock_response({"code": 200, "message": "success"})

        sess = self._make_standard_session(on_refresh=fake_refresh, on_notify_get=fake_notify_get)
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )

        outcome = asyncio.run(executor.execute_account(aid, trigger_source="scheduled"))
        self.assertEqual(outcome.outcome_kind, "success")
        self.assertTrue(outcome.sign_ok)
        self.assertTrue(outcome.share_ok)
        self.assertEqual(outcome.point_before, "100")
        self.assertEqual(outcome.point_after, "120")
        self.assertEqual(outcome.continue_days, 9)
        self.assertEqual(outcome.biz_date, "2026-12-17")
        self.assertEqual(len(notify_calls), 1)
        self.assertNotIn(new_token, outcome.summary)
        self.assertNotIn(new_rt, outcome.summary)
        self.assertNotIn(bark_key, outcome.summary)

        # 验证 DB 原子写入新 token/refreshToken 与 last_success_date
        with db.connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid,)).fetchone()
            dec_tok = crypto.decrypt_field(
                row["token_enc"], table="accounts", record_id=aid, column="token_enc"
            )
            dec_rt = crypto.decrypt_field(
                row["refresh_token_enc"],
                table="accounts",
                record_id=aid,
                column="refresh_token_enc",
            )
            self.assertEqual(dec_tok, new_token)
            self.assertEqual(dec_rt, new_rt)
            self.assertEqual(row["last_success_date"], "2026-12-17")
            self.assertIsNone(row["retry_after_ts"])
            self.assertEqual(row["last_point"], "120")
            self.assertEqual(row["last_continue_days"], 9)

            logs = conn.execute(
                "SELECT * FROM run_logs WHERE account_id = ? ORDER BY id DESC", (aid,)
            ).fetchall()
            self.assertEqual(len(logs), 30)
            self.assertEqual(logs[0]["biz_date"], "2026-12-17")
            self.assertEqual(logs[0]["status"], "success")
            self.assertEqual(logs[0]["summary"], outcome.summary)
            # 最早的 old-log-0 应已被滚动清除
            summaries = {r["summary"] for r in logs}
            self.assertNotIn("old-log-0", summaries)

        # status_check 只读：绝不覆盖 last_success_date，绝不触发推送
        # 清掉 last_success_date 验证 status_check 不会补写它
        with db.transaction() as conn:
            conn.execute("UPDATE accounts SET last_success_date = NULL WHERE id = ?", (aid,))
        before_notify_count = len(notify_calls)
        status_res = asyncio.run(executor.status_check(aid))
        self.assertFalse(status_res["already_signed"])
        self.assertEqual(status_res["point"], "120")
        self.assertEqual(len(notify_calls), before_notify_count)
        with db.connect() as conn:
            row_after_check = conn.execute(
                "SELECT last_success_date FROM accounts WHERE id = ?", (aid,)
            ).fetchone()
            self.assertIsNone(row_after_check["last_success_date"])

        # 续期成功但后续签到遇网关错误时，新 refreshToken 仍必须保留不丢失
        rotated_rt_2 = "bearerATOMIC-ROTATED-RT-444"
        new_token_2 = "bearerATOMIC-NEW-TOKEN-555"
        aid2 = self._insert_account(
            db,
            crypto,
            token="bearerOLD-TOK-X",
            refresh_token="bearerOLD-RT-X",
            token_expire_at=expired_ms,
        )

        def fake_refresh_2(url, params=None, headers=None, **kwargs):
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": new_token_2,
                            "refreshToken": rotated_rt_2,
                            "expireAt": int(self.clock().timestamp() * 1000) + 7200_000,
                            "refreshExpireAt": int(self.clock().timestamp() * 1000) + 2592000_000,
                        }
                    },
                }
            )

        sess_fail_after = self._make_standard_session(on_refresh=fake_refresh_2)
        sess_fail_after.request.side_effect = requests.exceptions.ConnectionError("gw down")
        exec2 = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_fail_after
        )
        out2 = asyncio.run(exec2.execute_account(aid2, trigger_source="scheduled"))
        self.assertEqual(out2.outcome_kind, "gateway_error")
        with db.connect() as conn:
            row2 = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid2,)).fetchone()
            self.assertEqual(row2["status"], "active")
            self.assertEqual(
                crypto.decrypt_field(
                    row2["refresh_token_enc"],
                    table="accounts",
                    record_id=aid2,
                    column="refresh_token_enc",
                ),
                rotated_rt_2,
            )

    def test_partial_failure_schedules_one_retry_and_cross_midnight_uses_actual_cst_date(self) -> None:
        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor

        # 场景 A：2026-12-17 23:45 签到成功但分享失败 -> 写 retry_after_ts=now+1800, retry_date="2026-12-17"
        # 次日 2026-12-18 00:16 重试成功 -> 按实际东八区日期 "2026-12-18" 记账与落锁
        self.clock.set_dt(datetime(2026, 12, 17, 23, 45, 0, tzinfo=SHANGHAI_TZ))
        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(run_mode="self_hosted")
        valid_exp = int(self.clock().timestamp() * 1000) + 86400_000
        leaked_tok = "bearerSECRET_LEAK_GUARD_9988"

        aid_cross = self._insert_account(
            db,
            crypto,
            token=leaked_tok,
            refresh_token="bearerRT-CROSS-1",
            token_expire_at=valid_exp,
            assigned_minute_of_day=23 * 60 + 45,
            notify_config={"barkKey": "CrossMidnightBarkKey1"},
        )

        share_state = {"fail": True}
        notify_payloads_a: list[str] = []

        def fake_share_a(method, path, headers=None, **kwargs):
            if path == share.EP_GET_SHARE_CODE:
                return _mock_response({"code": "success", "data": "SC_CROSS_001"})
            if share_state["fail"]:
                return _mock_response({"code": "500", "message": f"分享失败 token={leaked_tok}"})
            return _mock_response({"code": "success", "message": "ok"})

        def fake_notify_a(url, params=None, headers=None, **kwargs):
            notify_payloads_a.append(url)
            return _mock_response({"code": 200})

        sess_a = self._make_standard_session(on_share=fake_share_a, on_notify_get=fake_notify_a)
        executor_a = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_a
        )

        async def noop_sleep(_sec: float) -> None:
            return None

        scheduler_a = StaggeredScheduler(
            cfg,
            db,
            executor_a,
            admin_alert,
            clock=self.clock,
            sleep_fn=noop_sleep,
            rng=random.Random(1),
        )

        tick1 = asyncio.run(scheduler_a.run_tick())
        self.assertEqual(tick1["executed"], 1)
        self.assertEqual(tick1["outcomes"][0].outcome_kind, "partial_failed")
        self.assertEqual(len(notify_payloads_a), 0)
        self.assertNotIn(leaked_tok, tick1["outcomes"][0].summary)

        expected_retry_ts = int(self.clock().timestamp()) + 1800
        with db.connect() as conn:
            row_a = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid_cross,)).fetchone()
            self.assertIsNone(row_a["last_success_date"])
            self.assertEqual(row_a["retry_after_ts"], expected_retry_ts)
            self.assertEqual(row_a["retry_date"], "2026-12-17")
            self.assertEqual(row_a["status"], "active")

        # 拨至 2026-12-18 00:10（未到 00:15），不应提前执行
        self.clock.set_dt(datetime(2026, 12, 18, 0, 10, 0, tzinfo=SHANGHAI_TZ))
        tick_early = asyncio.run(scheduler_a.run_tick())
        self.assertEqual(tick_early["executed"], 0)

        # 拨至 2026-12-18 00:16，分享恢复，按实际 CST 日期 "2026-12-18" 落锁
        share_state["fail"] = False
        self.clock.set_dt(datetime(2026, 12, 18, 0, 16, 0, tzinfo=SHANGHAI_TZ))
        tick2 = asyncio.run(scheduler_a.run_tick())
        self.assertEqual(tick2["executed"], 1)
        self.assertEqual(tick2["outcomes"][0].biz_date, "2026-12-18")
        self.assertEqual(tick2["outcomes"][0].outcome_kind, "success")
        self.assertEqual(len(notify_payloads_a), 1)

        with db.connect() as conn:
            row_a2 = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid_cross,)).fetchone()
            self.assertEqual(row_a2["last_success_date"], "2026-12-18")
            self.assertIsNone(row_a2["retry_after_ts"])
            latest_log = conn.execute(
                "SELECT * FROM run_logs WHERE account_id = ? ORDER BY id DESC LIMIT 1",
                (aid_cross,),
            ).fetchone()
            self.assertEqual(latest_log["biz_date"], "2026-12-18")
            self.assertEqual(latest_log["trigger_source"], "retry")

        # 场景 B：当日重试耗尽仍失败 -> 清 retry_after_ts，发 1 条脱敏报告，不再死循环重试
        self.clock.set_dt(datetime(2026, 12, 18, 7, 30, 0, tzinfo=SHANGHAI_TZ))
        aid_exhaust = self._insert_account(
            db,
            crypto,
            token="bearerEXHAUST_TOK_888",
            refresh_token="bearerRT-EXHAUST-1",
            token_expire_at=int(self.clock().timestamp() * 1000) + 86400_000,
            assigned_minute_of_day=7 * 60 + 30,
            notify_config={"barkKey": "ExhaustBarkKey_001"},
        )
        notify_urls_b: list[str] = []

        def fake_share_always_fail(method, path, headers=None, **kwargs):
            if path == share.EP_GET_SHARE_CODE:
                return _mock_response({"code": "success", "data": "SC_EXHAUST_001"})
            return _mock_response({"code": "500", "message": "share fail with bearerEXHAUST_TOK_888"})

        def fake_notify_b(url, params=None, headers=None, **kwargs):
            notify_urls_b.append(url)
            return _mock_response({"code": 200})

        sess_b = self._make_standard_session(
            on_share=fake_share_always_fail, on_notify_get=fake_notify_b
        )
        exec_b = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_b
        )
        sched_b = StaggeredScheduler(
            cfg, db, exec_b, admin_alert, clock=self.clock, sleep_fn=noop_sleep
        )
        # 禁用 aid_cross 避免干扰计数
        with db.transaction() as conn:
            conn.execute("UPDATE accounts SET status = 'paused_by_user' WHERE id = ?", (aid_cross,))

        t_init = asyncio.run(sched_b.run_tick())
        self.assertEqual(t_init["executed"], 1)
        self.assertEqual(len(notify_urls_b), 0)

        # 未到 08:00 不可提前重跑
        self.clock.advance(900)  # 07:45
        self.assertEqual(asyncio.run(sched_b.run_tick())["executed"], 0)

        # 08:01 重试仍失败 -> 耗尽，清 retry_after_ts，发 1 条脱敏报告，保持 active
        self.clock.advance(960)  # 08:01
        t_retry = asyncio.run(sched_b.run_tick())
        self.assertEqual(t_retry["executed"], 1)
        self.assertEqual(len(notify_urls_b), 1)
        self.assertNotIn("bearerEXHAUST_TOK_888", notify_urls_b[0])
        self.assertNotIn("ExhaustBarkKey_001", t_retry["outcomes"][0].summary)

        with db.connect() as conn:
            row_b = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid_exhaust,)).fetchone()
            self.assertEqual(row_b["status"], "active")
            self.assertIsNone(row_b["last_success_date"])
            self.assertIsNone(row_b["retry_after_ts"])

        # 08:02 再次扫描不可死循环重复跑
        self.clock.advance(60)
        self.assertEqual(asyncio.run(sched_b.run_tick())["executed"], 0)

    def test_single_account_auth_invalid_marks_account_and_notifies_once_only(self) -> None:
        from unittest.mock import patch

        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor, lynkco_login

        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(run_mode="self_hosted")
        future_exp = int(self.clock().timestamp() * 1000) + 3600_000
        secret_rt = "bearerDEAD-REFRESH-SECRET-777"
        aid = self._insert_account(
            db,
            crypto,
            token="bearerSTALE-CACHED-TOK-777",
            refresh_token=secret_rt,
            token_expire_at=future_exp,
            assigned_minute_of_day=7 * 60 + 30,
            notify_config={"barkKey": "AuthInvalidBark_01"},
        )

        notify_calls: list[dict] = []

        def fake_sign_day(method, path, headers=None, **kwargs):
            return _mock_response(
                {"success": False, "code": "401", "message": "账号已在其他设备登录，请重新登录"}
            )

        def fake_refresh_fail(url, params=None, headers=None, **kwargs):
            return _mock_response(
                {"code": "fail", "message": f"refreshToken expired: {secret_rt}"}
            )

        def fake_notify_get(url, params=None, headers=None, **kwargs):
            notify_calls.append({"url": url, "params": dict(params or {})})
            return _mock_response({"code": 200})

        sess = self._make_standard_session(
            on_sign_day=fake_sign_day,
            on_refresh=fake_refresh_fail,
            on_notify_get=fake_notify_get,
        )
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )

        async def noop_sleep(_sec: float) -> None:
            return None

        scheduler = StaggeredScheduler(
            cfg, db, executor, admin_alert, clock=self.clock, sleep_fn=noop_sleep
        )

        # 缓存 token 失效时，先补试 1 次 refresh_token 仍失败才判 auth_invalid
        with patch.object(
            lynkco_login, "refresh_token", wraps=lynkco_login.refresh_token
        ) as refresh_spy:
            out1 = asyncio.run(executor.execute_account(aid, trigger_source="scheduled"))
            self.assertEqual(refresh_spy.call_count, 1)

        self.assertEqual(out1.outcome_kind, "auth_invalid")
        self.assertEqual(len(notify_calls), 1)
        self.assertEqual(notify_calls[0]["params"].get("level"), "timeSensitive")

        with db.connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid,)).fetchone()
            self.assertEqual(row["status"], "auth_invalid")
            self.assertEqual(row["auth_invalid_notified"], 1)
            self.assertNotIn(secret_rt, row["auth_invalid_reason"])
            self.assertIn("***", row["auth_invalid_reason"])

        # 再次调用与调度器扫描均跳过且绝不重复告警
        out2 = asyncio.run(executor.execute_account(aid, trigger_source="scheduled"))
        self.assertEqual(out2.outcome_kind, "skipped")
        tick = asyncio.run(scheduler.run_tick())
        self.assertEqual(tick["executed"], 0)
        self.assertEqual(len(notify_calls), 1)

        # 额外验证：缓存 token 遇 200 业务鉴权失败但强制 refresh_token 成功时，自动续期落库并成功完成
        aid_recover = self._insert_account(
            db,
            crypto,
            token="bearerSTALE-REC-OLD",
            refresh_token="bearerVALID-REC-RT",
            token_expire_at=future_exp,
        )

        def fake_sign_day_by_token(method, path, headers=None, **kwargs):
            tok = (headers or {}).get("token", "")
            if "STALE-REC-OLD" in tok:
                return _mock_response({"success": False, "code": "401", "message": "token invalid"})
            return _mock_response({"success": True, "data": {"signStatus": 0}})

        sess_rec = self._make_standard_session(on_sign_day=fake_sign_day_by_token)
        exec_rec = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_rec
        )
        out_rec = asyncio.run(exec_rec.execute_account(aid_recover, trigger_source="scheduled"))
        self.assertEqual(out_rec.outcome_kind, "success")
        with db.connect() as conn:
            rec_row = conn.execute("SELECT status, last_success_date FROM accounts WHERE id = ?", (aid_recover,)).fetchone()
            self.assertEqual(rec_row["status"], "active")
            self.assertEqual(rec_row["last_success_date"], "2026-12-17")

    def test_global_circuit_breaker_on_3_consecutive_gateway_errors(self) -> None:
        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(
            run_mode="public",
            ADMIN_BARK_KEY="AdminBarkKey_CircuitBreaker",
        )
        valid_exp = int(self.clock().timestamp() * 1000) + 86400_000
        aids = [
            self._insert_account(
                db,
                crypto,
                token=f"bearerGW-TOK-{i}",
                refresh_token=f"bearerGW-RT-{i}",
                token_expire_at=valid_exp,
                assigned_minute_of_day=420 + i,
            )
            for i in range(4)
        ]

        call_idx = {"n": 0}
        req_lock = threading.Lock()
        admin_alert_calls: list[tuple[str, str]] = []

        def spy_alert(title: str, body: str, *, session=None):
            admin_alert_calls.append((title, body))
            return {"skipped": False, "channels": {"bark": {"code": 200}}}

        admin_alert.send_alert = spy_alert  # type: ignore[method-assign]

        def make_gateway_failing_session():
            sess = self._make_standard_session()

            def fake_request(method, url, headers=None, timeout=None, **kwargs):
                with req_lock:
                    cur = call_idx["n"]
                    call_idx["n"] += 1
                if cur == 0:
                    return _mock_response(
                        None, status_code=403, text="<html>WAF Forbidden</html>"
                    )
                if cur == 1:
                    raise requests.exceptions.ReadTimeout("upstream timeout")
                return _mock_response({"code": "InvalidSignature", "message": "InvalidSignature"})

            sess.request.side_effect = fake_request
            return sess

        sleeps: list[float] = []

        async def record_sleep(sec: float) -> None:
            sleeps.append(sec)

        executor = TaskExecutor(
            cfg,
            db,
            crypto,
            secrets_svc,
            clock=self.clock,
            session_factory=make_gateway_failing_session,
        )
        scheduler = StaggeredScheduler(
            cfg,
            db,
            executor,
            admin_alert,
            clock=self.clock,
            sleep_fn=record_sleep,
            rng=random.Random(42),
        )

        tick = asyncio.run(scheduler.run_tick())
        self.assertTrue(tick["circuit_breaker_tripped"])
        self.assertEqual(tick["executed"], 3)  # 第 4 个账号在熔断后立即停止执行
        self.assertEqual(len(admin_alert_calls), 1)
        # public 模式应执行了首次随机抖动与账号间串行间隔
        self.assertGreaterEqual(len(sleeps), 3)

        # 3 个账号均保持 active，绝不被误判 auth_invalid
        with db.connect() as conn:
            statuses = {
                r["id"]: r["status"]
                for r in conn.execute("SELECT id, status FROM accounts").fetchall()
            }
        for aid in aids:
            self.assertEqual(statuses[aid], "active")

        self.assertEqual(db.get_setting("scheduler_paused"), "1")
        self.assertTrue(db.get_setting("scheduler_pause_reason"))

        # 暂停态下再跑 tick 必须直接跳过
        tick_paused = asyncio.run(scheduler.run_tick())
        self.assertTrue(tick_paused["paused"])
        self.assertEqual(tick_paused["executed"], 0)

    def test_global_circuit_breaker_on_5_mass_auth_invalid_rolls_back_and_alerts(self) -> None:
        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(
            run_mode="self_hosted",
            ADMIN_BARK_KEY="AdminBarkKey_MassAuth",
        )
        expired_ms = int(self.clock().timestamp() * 1000) - 10_000
        aids = [
            self._insert_account(
                db,
                crypto,
                token=f"bearerMASS-TOK-{i}",
                refresh_token=f"bearerMASS-RT-{i}",
                token_expire_at=expired_ms,
                assigned_minute_of_day=400 + i,
            )
            for i in range(6)
        ]

        alert_calls: list[tuple[str, str]] = []
        admin_alert.send_alert = lambda t, b, session=None: (  # type: ignore[method-assign]
            alert_calls.append((t, b)) or {"skipped": False}
        )

        def fake_refresh_auth_fail(url, params=None, headers=None, **kwargs):
            return _mock_response({"code": "fail", "message": "refreshToken expired"})

        sess = self._make_standard_session(on_refresh=fake_refresh_auth_fail)
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )

        async def noop_sleep(_sec: float) -> None:
            return None

        scheduler = StaggeredScheduler(
            cfg, db, executor, admin_alert, clock=self.clock, sleep_fn=noop_sleep
        )

        tick = asyncio.run(scheduler.run_tick())
        self.assertTrue(tick["circuit_breaker_tripped"])
        self.assertEqual(tick["executed"], 5)
        self.assertEqual(len(alert_calls), 1)
        self.assertEqual(db.get_setting("scheduler_paused"), "1")

        # 10 分钟窗口内这 5 个被标 auth_invalid 的账号必须回滚为 active 且重置 auth_invalid_notified=0
        with db.connect() as conn:
            rows = conn.execute(
                "SELECT id, status, auth_invalid_reason, auth_invalid_notified FROM accounts"
            ).fetchall()
        for row in rows:
            self.assertEqual(row["status"], "active")
            self.assertEqual(row["auth_invalid_reason"], "")
            self.assertEqual(row["auth_invalid_notified"], 0)

        # 管理员重置熔断器后测试 10 分钟滑动窗口过期不会误熔断，并测试 start/stop 生命周期
        db.set_setting("scheduler_paused", "0")
        scheduler.reset_circuit_breaker()
        with db.transaction() as conn:
            conn.execute("UPDATE accounts SET status = 'paused_by_user'")
            for aid in aids[:4]:
                conn.execute("UPDATE accounts SET status = 'active' WHERE id = ?", (aid,))
        tick_4 = asyncio.run(scheduler.run_tick())
        self.assertFalse(tick_4["circuit_breaker_tripped"])
        self.assertEqual(tick_4["executed"], 4)
        self.assertEqual(db.get_setting("scheduler_paused"), "0")

        # 推进超过 10 分钟（+605s），再触发第 5 个账号，仅在窗口内累计 1 个，不触发群体熔断
        self.clock.advance(605)
        with db.transaction() as conn:
            conn.execute("UPDATE accounts SET status = 'active' WHERE id = ?", (aids[4],))
        tick_5_after_window = asyncio.run(scheduler.run_tick())
        self.assertFalse(tick_5_after_window["circuit_breaker_tripped"])
        self.assertEqual(tick_5_after_window["executed"], 1)
        self.assertEqual(db.get_setting("scheduler_paused"), "0")

        async def test_lifecycle():
            scheduler.start()
            self.assertTrue(scheduler.is_running())
            await asyncio.sleep(0)
            await scheduler.stop()
            self.assertFalse(scheduler.is_running())

        asyncio.run(test_lifecycle())

    def test_legacy_legal_version_account_still_runs_scheduled_checkin(self) -> None:
        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(run_mode="public")
        valid_exp = int(self.clock().timestamp() * 1000) + 86400_000
        aid = self._insert_account(
            db,
            crypto,
            token="bearerLEGACY-LEGAL-TOK-1",
            refresh_token="bearerLEGACY-LEGAL-RT-1",
            token_expire_at=valid_exp,
            assigned_minute_of_day=450,
            legal_accepted_version="2025-01-01-old",
        )
        self.assertNotEqual("2025-01-01-old", LEGAL_VERSION)

        sess = self._make_standard_session()
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )

        async def noop_sleep(_sec: float) -> None:
            return None

        scheduler = StaggeredScheduler(
            cfg,
            db,
            executor,
            admin_alert,
            clock=self.clock,
            sleep_fn=noop_sleep,
            rng=random.Random(7),
        )

        tick = asyncio.run(scheduler.run_tick())
        self.assertEqual(tick["executed"], 1)
        self.assertEqual(tick["outcomes"][0].outcome_kind, "success")
        with db.connect() as conn:
            row = conn.execute("SELECT last_success_date FROM accounts WHERE id = ?", (aid,)).fetchone()
            self.assertEqual(row["last_success_date"], "2026-12-17")

    def test_per_account_lock_prevents_concurrent_double_refresh(self) -> None:
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, _alert = self._bootstrap(run_mode="self_hosted")
        expired_ms = int(self.clock().timestamp() * 1000) - 60_000
        aid_scheduled = self._insert_account(
            db,
            crypto,
            token="bearerCONC-OLD-1",
            refresh_token="bearerCONC-RT-1",
            token_expire_at=expired_ms,
        )
        aid_forced = self._insert_account(
            db,
            crypto,
            token="bearerCONC-OLD-2",
            refresh_token="bearerCONC-RT-2",
            token_expire_at=expired_ms,
        )

        refresh_counts = {aid_scheduled: 0, aid_forced: 0}
        cnt_lock = threading.Lock()

        def fake_refresh(url, params=None, headers=None, **kwargs):
            rt = str((params or {}).get("refreshToken") or "")
            time.sleep(0.05)
            with cnt_lock:
                if "RT-1" in rt:
                    refresh_counts[aid_scheduled] += 1
                    idx = refresh_counts[aid_scheduled]
                else:
                    refresh_counts[aid_forced] += 1
                    idx = refresh_counts[aid_forced]
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": f"bearerCONC_NEW_AT_{rt}_{idx}",
                            "refreshToken": f"bearerCONC_ROTATED_RT_{rt}_{idx}",
                            "expireAt": int(self.clock().timestamp() * 1000) + 3600_000,
                            "refreshExpireAt": int(self.clock().timestamp() * 1000) + 86400_000,
                        }
                    },
                }
            )

        sess = self._make_standard_session(on_refresh=fake_refresh)
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )

        async def run_concurrent():
            res1 = await asyncio.gather(
                executor.execute_account(aid_scheduled, trigger_source="scheduled"),
                executor.execute_account(aid_scheduled, trigger_source="scheduled"),
            )
            res2 = await asyncio.gather(
                executor.execute_account(aid_forced, trigger_source="manual", force=True),
                executor.execute_account(aid_forced, trigger_source="manual", force=True),
            )
            return res1, res2

        res1, res2 = asyncio.run(run_concurrent())
        self.assertEqual(refresh_counts[aid_scheduled], 1)
        self.assertEqual(refresh_counts[aid_forced], 1)
        self.assertEqual(sorted([r.outcome_kind for r in res1]), ["skipped", "success"])
        self.assertEqual([r.outcome_kind for r in res2], ["success", "success"])

    def test_refresh_http_200_numeric_server_error_classified_as_gateway_error(self) -> None:
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, _alert = self._bootstrap(run_mode="self_hosted")
        expired_ms = int(self.clock().timestamp() * 1000) - 60_000
        aid_json_text = self._insert_account(
            db,
            crypto,
            token="bearerOLD-200-500-A",
            refresh_token="bearerRT-200-500-A",
            token_expire_at=expired_ms,
            notify_config={"barkKey": "ServerErrBark_01"},
        )
        aid_no_text = self._insert_account(
            db,
            crypto,
            token="bearerOLD-200-500-B",
            refresh_token="bearerRT-200-500-B",
            token_expire_at=expired_ms,
            notify_config={"barkKey": "ServerErrBark_02"},
        )

        notify_calls: list[str] = []

        def fake_notify_get(url, params=None, headers=None, **kwargs):
            notify_calls.append(url)
            return _mock_response({"code": 200})

        # 路径 1：HTTP 200 + 标准 JSON 文本 {"code": "500", "message": "内部错误"}
        def fake_refresh_200_500(url, params=None, headers=None, **kwargs):
            return _mock_response({"code": "500", "message": "内部错误"}, status_code=200)

        sess1 = self._make_standard_session(
            on_refresh=fake_refresh_200_500, on_notify_get=fake_notify_get
        )
        exec1 = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess1
        )
        out1 = asyncio.run(exec1.execute_account(aid_json_text, trigger_source="scheduled"))
        self.assertEqual(out1.outcome_kind, "gateway_error")

        # 路径 2：Mock 响应未设置 .text 字符串，验证 _classify_exception 兜底解析 {"code": "500", "message": "内部错误"}
        def fake_refresh_mock_no_text(url, params=None, headers=None, **kwargs):
            resp = MagicMock()
            resp.status_code = 200
            resp.headers = {}
            resp.json.return_value = {"code": "500", "message": "内部错误。请稍后再试"}
            resp.raise_for_status.return_value = None
            return resp

        sess2 = self._make_standard_session(
            on_refresh=fake_refresh_mock_no_text, on_notify_get=fake_notify_get
        )
        exec2 = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess2
        )
        out2 = asyncio.run(exec2.execute_account(aid_no_text, trigger_source="scheduled"))
        self.assertEqual(out2.outcome_kind, "gateway_error")

        self.assertEqual(len(notify_calls), 0)
        with db.connect() as conn:
            for aid in (aid_json_text, aid_no_text):
                row = conn.execute("SELECT * FROM accounts WHERE id = ?", (aid,)).fetchone()
                self.assertEqual(row["status"], "active")
                self.assertEqual(row["auth_invalid_notified"], 0)
                self.assertEqual(row["last_run_status"], "failed")
                self.assertIsNotNone(row["retry_after_ts"])

    def test_concurrent_hard_delete_during_execution_and_run_tick_exception_isolation(self) -> None:
        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(run_mode="self_hosted")
        valid_exp = int(self.clock().timestamp() * 1000) + 86400_000
        expired_ms = int(self.clock().timestamp() * 1000) - 60_000

        # 场景 A：执行 run_daily_tasks 期间账号被并发物理销毁 -> 静默返回 skipped，不抛 IntegrityError，不写 run_logs，不发通知
        aid_del_task = self._insert_account(
            db,
            crypto,
            token="bearerDEL-TASK-TOK",
            refresh_token="bearerDEL-TASK-RT",
            token_expire_at=valid_exp,
            notify_config={"barkKey": "DeletedBark_01"},
        )
        notify_calls: list[str] = []

        def fake_do_sign_with_concurrent_delete(method, path, headers=None, **kwargs):
            db.hard_delete_account(aid_del_task)
            return _mock_response({"success": True, "data": {"rewardEnergyNumber": 10}})

        def fake_notify_get(url, params=None, headers=None, **kwargs):
            notify_calls.append(url)
            return _mock_response({"code": 200})

        sess_del_task = self._make_standard_session(
            on_do_sign=fake_do_sign_with_concurrent_delete,
            on_notify_get=fake_notify_get,
        )
        exec_del = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_del_task
        )
        out_del_task = asyncio.run(exec_del.execute_account(aid_del_task, trigger_source="scheduled"))
        self.assertEqual(out_del_task.outcome_kind, "skipped")

        # 场景 B：refresh_token 期间账号被并发物理销毁 -> _persist_refreshed_tokens 安全识别 rowcount==0 并返回 skipped
        aid_del_refresh = self._insert_account(
            db,
            crypto,
            token="bearerDEL-REF-TOK",
            refresh_token="bearerDEL-REF-RT",
            token_expire_at=expired_ms,
            notify_config={"barkKey": "DeletedBark_02"},
        )

        def fake_refresh_with_concurrent_delete(url, params=None, headers=None, **kwargs):
            db.hard_delete_account(aid_del_refresh)
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": "bearerNEW-AFTER-DEL",
                            "refreshToken": "bearerNEW-RT-AFTER-DEL",
                            "expireAt": valid_exp,
                            "refreshExpireAt": valid_exp + 86400_000,
                        }
                    },
                }
            )

        sess_del_ref = self._make_standard_session(
            on_refresh=fake_refresh_with_concurrent_delete,
            on_notify_get=fake_notify_get,
        )
        exec_del_ref = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_del_ref
        )
        out_del_ref = asyncio.run(
            exec_del_ref.execute_account(aid_del_refresh, trigger_source="scheduled")
        )
        self.assertEqual(out_del_ref.outcome_kind, "skipped")
        self.assertEqual(len(notify_calls), 0)
        with db.connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM run_logs").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0], 0)

        # 场景 C：run_tick 对单账号未预期异常（如密文损坏触发 ValueError）隔离，不影响同一轮次其余待执行账号
        aid_corrupt = self._insert_account(
            db,
            crypto,
            token="bearerCORRUPT-TOK",
            refresh_token="bearerCORRUPT-RT",
            token_expire_at=valid_exp,
            assigned_minute_of_day=400,
        )
        with db.transaction() as conn:
            conn.execute(
                "UPDATE accounts SET token_enc = 'v1:corrupted:ciphertext' WHERE id = ?",
                (aid_corrupt,),
            )

        aid_healthy = self._insert_account(
            db,
            crypto,
            token="bearerHEALTHY-TOK",
            refresh_token="bearerHEALTHY-RT",
            token_expire_at=valid_exp,
            assigned_minute_of_day=410,
        )

        sess_ok = self._make_standard_session()
        exec_sched = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess_ok
        )

        async def noop_sleep(_sec: float) -> None:
            return None

        scheduler = StaggeredScheduler(
            cfg, db, exec_sched, admin_alert, clock=self.clock, sleep_fn=noop_sleep
        )
        tick = asyncio.run(scheduler.run_tick())
        self.assertEqual(tick["due_count"], 2)
        self.assertEqual(tick["error_count"], 1)
        self.assertEqual(tick["executed"], 1)
        self.assertEqual(tick["outcomes"][0].outcome_kind, "success")
        with db.connect() as conn:
            healthy_row = conn.execute(
                "SELECT last_success_date FROM accounts WHERE id = ?", (aid_healthy,)
            ).fetchone()
            self.assertEqual(healthy_row["last_success_date"], "2026-12-17")

    def test_cancelled_refresh_still_persists_rotated_refresh_token(self) -> None:
        from server.services.task_executor import TaskExecutor

        cfg, db, crypto, secrets_svc, _alert = self._bootstrap(run_mode="self_hosted")
        expired_ms = int(self.clock().timestamp() * 1000) - 60_000
        old_tok = "bearerCANCEL-OLD-TOK"
        old_rt = "bearerCANCEL-OLD-RT"
        new_tok = "bearerCANCEL-NEW-TOK"
        rotated_rt = "bearerCANCEL-ROTATED-RT"
        aid = self._insert_account(
            db,
            crypto,
            token=old_tok,
            refresh_token=old_rt,
            token_expire_at=expired_ms,
        )

        refresh_entered = threading.Event()
        allow_refresh_return = threading.Event()
        persist_finished = threading.Event()

        def fake_refresh(url, params=None, headers=None, **kwargs):
            refresh_entered.set()
            allow_refresh_return.wait(timeout=5.0)
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": new_tok,
                            "refreshToken": rotated_rt,
                            "expireAt": int(self.clock().timestamp() * 1000) + 7200_000,
                            "refreshExpireAt": int(self.clock().timestamp() * 1000) + 2592000_000,
                        }
                    },
                }
            )

        sess = self._make_standard_session(on_refresh=fake_refresh)
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )
        orig_persist = executor._persist_refreshed_tokens

        def wrapped_persist(*args, **kwargs):
            try:
                return orig_persist(*args, **kwargs)
            finally:
                persist_finished.set()

        executor._persist_refreshed_tokens = wrapped_persist  # type: ignore[method-assign]

        async def run_cancelled_case() -> None:
            task = asyncio.create_task(executor.execute_account(aid, trigger_source="scheduled"))
            deadline = time.monotonic() + 3.0
            while not refresh_entered.is_set():
                if time.monotonic() > deadline:
                    self.fail("refresh_token worker did not start in time")
                await asyncio.sleep(0.005)
            task.cancel()
            allow_refresh_return.set()
            with self.assertRaises(asyncio.CancelledError):
                await task

        asyncio.run(run_cancelled_case())
        self.assertTrue(persist_finished.wait(timeout=3.0))

        with db.connect() as conn:
            row = conn.execute(
                "SELECT token_enc, refresh_token_enc FROM accounts WHERE id = ?", (aid,)
            ).fetchone()
        self.assertEqual(
            crypto.decrypt_field(row["token_enc"], table="accounts", record_id=aid, column="token_enc"),
            new_tok,
        )
        self.assertEqual(
            crypto.decrypt_field(
                row["refresh_token_enc"],
                table="accounts",
                record_id=aid,
                column="refresh_token_enc",
            ),
            rotated_rt,
        )

    def test_stale_retry_after_ts_across_multiday_pause_preserves_day4_schedule_and_retry_budget(
        self,
    ) -> None:
        from server.models import AccountSettingsUpdateRequest
        from server.services.account_service import AccountService
        from server.services.scheduler import StaggeredScheduler
        from server.services.task_executor import TaskExecutor

        # Day 1: 2026-12-17 07:30 失败后遗留 retry_date=2026-12-17, retry_after_ts=08:00
        day1_retry_ts = int(datetime(2026, 12, 17, 8, 0, 0, tzinfo=SHANGHAI_TZ).timestamp())
        self.clock.set_dt(datetime(2026, 12, 20, 6, 0, 0, tzinfo=SHANGHAI_TZ))
        cfg, db, crypto, secrets_svc, admin_alert = self._bootstrap(run_mode="self_hosted")
        valid_exp = int(self.clock().timestamp() * 1000) + 7 * 86400_000

        aid_outage = self._insert_account(
            db,
            crypto,
            token="bearerDAY4-TOK-1",
            refresh_token="bearerDAY4-RT-1",
            token_expire_at=valid_exp,
            assigned_minute_of_day=7 * 60 + 30,
            status="active",
            retry_after_ts=day1_retry_ts,
            retry_date="2026-12-17",
        )
        aid_paused = self._insert_account(
            db,
            crypto,
            token="bearerDAY4-TOK-2",
            refresh_token="bearerDAY4-RT-2",
            token_expire_at=valid_exp,
            assigned_minute_of_day=7 * 60 + 30,
            status="paused_by_user",
            retry_after_ts=day1_retry_ts,
            retry_date="2026-12-17",
        )

        acct_svc = AccountService(cfg, db, crypto, secrets_svc, clock=self.clock)
        unpaused = acct_svc.update_settings(aid_paused, AccountSettingsUpdateRequest(paused=False))
        self.assertEqual(unpaused["status"], "active")
        self.assertIsNone(acct_svc.get_account_row(aid_paused)["retry_after_ts"])

        def fake_share_fail(method, path, headers=None, **kwargs):
            if path == share.EP_GET_SHARE_CODE:
                return _mock_response({"code": "success", "data": "SC_DAY4"})
            return _mock_response({"code": "500", "message": "temporary share fail"})

        sess = self._make_standard_session(on_share=fake_share_fail)
        executor = TaskExecutor(
            cfg, db, crypto, secrets_svc, clock=self.clock, session_factory=lambda: sess
        )

        async def noop_sleep(_sec: float) -> None:
            return None

        scheduler = StaggeredScheduler(
            cfg, db, executor, admin_alert, clock=self.clock, sleep_fn=noop_sleep
        )

        # Day 4 06:00（早于 07:30）：过期 3 天的 retry_after_ts 绝不可提前以 "retry" 身份抢跑
        tick_early = asyncio.run(scheduler.run_tick())
        self.assertEqual(tick_early["due_count"], 0)
        self.assertEqual(tick_early["executed"], 0)

        # Day 4 07:30：按正常 scheduled 触发，且分享失败后仍保留 Day 4 的自动重试预算
        self.clock.set_dt(datetime(2026, 12, 20, 7, 30, 0, tzinfo=SHANGHAI_TZ))
        tick_due = asyncio.run(scheduler.run_tick())
        self.assertEqual(tick_due["executed"], 2)
        expected_day4_retry_ts = int(self.clock().timestamp()) + 1800

        with db.connect() as conn:
            for aid in (aid_outage, aid_paused):
                row = conn.execute(
                    "SELECT retry_after_ts, retry_date FROM accounts WHERE id = ?", (aid,)
                ).fetchone()
                self.assertEqual(row["retry_date"], "2026-12-20")
                self.assertEqual(row["retry_after_ts"], expected_day4_retry_ts)
                log_row = conn.execute(
                    "SELECT trigger_source, biz_date FROM run_logs WHERE account_id = ? ORDER BY id DESC LIMIT 1",
                    (aid,),
                ).fetchone()
                self.assertEqual(log_row["trigger_source"], "scheduled")
                self.assertEqual(log_row["biz_date"], "2026-12-20")


if __name__ == "__main__":
    unittest.main()
