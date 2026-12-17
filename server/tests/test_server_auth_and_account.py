# -*- coding: utf-8 -*-
"""Task 5 认证与账号核心服务（auth_service & account_service）离线单测。"""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import random
import tempfile
import threading
import unittest
from unittest.mock import MagicMock

from loguru import logger
import requests

from server.config import ServerConfig, load_server_config
from server.crypto import CryptoBox
from server.db import Database
from server.legal import LEGAL_VERSION
from server.models import (
    AccountSettingsUpdateRequest,
    GeetestInitRequest,
    ImportJsonRequest,
    LoginRequest,
    SmsCompleteRequest,
    SmsSendRequest,
)
from server.rate_limit import SlidingWindowLimiter
from server.services.app_secrets import AppSecretsService
from src.lynkco import common


class _FakeClock:
    def __init__(self, start_ts: float = 1797508800.0) -> None:
        self.ts = float(start_ts)

    def __call__(self) -> datetime:
        return datetime.fromtimestamp(self.ts, tz=timezone.utc)

    def advance(self, seconds: float) -> None:
        self.ts += float(seconds)


def _mock_response(payload: dict, status_code: int = 200) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    resp.text = json.dumps(payload, ensure_ascii=False)
    resp.raise_for_status.return_value = None
    return resp


def _make_config(tmp_path: Path, **overrides: str) -> ServerConfig:
    env = {
        "RUN_MODE": "public",
        "SERVER_MASTER_KEY": (bytes([0x31]) * 32).hex(),
        "SERVER_ADMIN_TOKEN": "AdminToken_Test_Entropy_Task5_999",
        "SERVER_DATA_DIR": str(tmp_path / "data"),
        "MAX_ACCOUNTS": "5",
    }
    env.update(overrides)
    return load_server_config(env)


def _make_gateway_session(
    *,
    api_server: str = "https://captcha4.geely.com",
    uid_by_token: dict[str, str] | None = None,
    login_counter_prefix: str = "LOGIN",
    refresh_uid: str = "88001122",
) -> MagicMock:
    """构造离线 Mock 领克网关 requests.Session。"""
    lock = threading.Lock()
    counter = {"n": 0}
    uid_map = dict(uid_by_token or {})

    def fake_get(url: str, params=None, headers=None, timeout=None, **kwargs):
        if url.endswith("/auth/v1/security/config"):
            return _mock_response(
                {
                    "code": "success",
                    "data": {"captchaId": "cap-mock-001", "apiServer": api_server},
                }
            )
        if url.endswith("/auth/login/refresh"):
            rt = str((params or {}).get("refreshToken") or "")
            if rt.startswith("bad") or rt == "expired":
                return _mock_response({"code": "fail", "message": "refreshToken expired"})
            tok = f"bearerREFRESH_TOK_{rt}"
            new_rt = f"ROTATED_{rt}"
            uid_map.setdefault(tok, refresh_uid)
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": tok,
                            "refreshToken": new_rt,
                            "expireAt": 1900000000000,
                            "refreshExpireAt": 1902000000000,
                        }
                    },
                }
            )
        if url.endswith("/auth/user/info"):
            tok = str((headers or {}).get("token") or "")
            uid = uid_map.get(tok)
            if not uid:
                return _mock_response({"code": "fail", "message": "invalid token"})
            return _mock_response({"code": "success", "data": {"id": uid}})
        raise AssertionError(f"Unexpected GET {url}")

    def fake_post(url: str, params=None, data=None, headers=None, timeout=None, **kwargs):
        if url.endswith("/auth/v1/security/geeTestV4/validate"):
            return _mock_response({"code": "success", "data": {"certifyId": "cert-mock-1"}})
        if url.endswith("/auth/login/sliding/sendSms"):
            return _mock_response({"code": "success"})
        if url.endswith("/auth/login/mobileCodeLogin"):
            mobile = str((params or {}).get("mobile") or "")
            with lock:
                counter["n"] += 1
                seq = counter["n"]
            tok = f"bearer{login_counter_prefix}_AT_{seq}_{mobile[-4:]}"
            rt = f"{login_counter_prefix}_RT_{seq}_{mobile[-4:]}"
            # 默认以手机号尾号生成唯一模拟 UID，除非显式映射
            uid_map.setdefault(tok, f"9000{mobile[-6:]}")
            return _mock_response(
                {
                    "code": "success",
                    "data": {
                        "centerTokenDto": {
                            "token": tok,
                            "refreshToken": rt,
                            "expireAt": 1900000000000,
                            "refreshExpireAt": 1902000000000,
                        }
                    },
                }
            )
        raise AssertionError(f"Unexpected POST {url}")

    sess = MagicMock()
    sess.get.side_effect = fake_get
    sess.post.side_effect = fake_post
    return sess


class TestServerAuthAndAccount(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)
        self.clock = _FakeClock()

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def _bootstrap(self, *, run_mode: str = "public", max_accounts: str = "5", **env_overrides: str):
        from server.services.account_service import AccountService
        from server.services.auth_service import AuthService

        cfg = _make_config(
            self.tmp_path,
            RUN_MODE=run_mode,
            MAX_ACCOUNTS=max_accounts,
            **env_overrides,
        )
        db = Database(cfg.db_path)
        db.init_schema(
            default_settings={
                "max_accounts": str(cfg.max_accounts),
                "scheduler_paused": "0",
                "require_invite_code": "1" if cfg.require_invite_code else "0",
            }
        )
        crypto = CryptoBox(cfg.master_key_bytes)
        secrets_svc = AppSecretsService(db, crypto, clock=self.clock)
        secrets_svc.save_manual(
            {
                "nativeAppKey": "100000001",
                "nativeAppSecret": "TestAppSecret_32Chars_DoNotUse01",
                "nativeAppCode": "TestNativeAppCode_001",
                "loginAppCode": "TestLoginAppCode_002",
            }
        )
        limiter = SlidingWindowLimiter(clock=lambda: self.clock.ts)
        rng = random.Random(20261217)
        auth_svc = AuthService(cfg, db, crypto, secrets_svc, limiter, clock=self.clock, rng=rng)
        acct_svc = AccountService(cfg, db, crypto, secrets_svc, clock=self.clock, rng=rng)
        return cfg, db, crypto, secrets_svc, limiter, auth_svc, acct_svc

    def _create_invite(self, db: Database, code: str, *, max_uses: int = 5, enabled: int = 1, expires_at: str | None = None) -> int:
        now_iso = "2026-12-17T10:00:00+08:00"
        with db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO invite_codes (code, note, max_uses, used_count, expires_at, enabled, created_at)
                VALUES (?, ?, ?, 0, ?, ?, ?)
                """,
                (code, "test-note", max_uses, expires_at, enabled, now_iso),
            )
            row = conn.execute("SELECT id FROM invite_codes WHERE code = ?", (code,)).fetchone()
            return int(row["id"])

    def _register_sms_account(
        self,
        auth_svc,
        *,
        mobile: str,
        invite_code: str,
        password: str = "Passw0rd!2026",
        session=None,
        schedule_window: str = "early_morning",
        custom_hhmm: str | None = None,
    ) -> dict:
        gw = session or _make_gateway_session()
        init_res = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile=mobile,
                mode="register",
                invite_code=invite_code,
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.10",
            session=gw,
        )
        auth_svc.send_sms(
            SmsSendRequest(
                geetest_session_id=init_res["geetest_session_id"],
                mobile=mobile,
                lot_number="lot-1",
                captcha_output="out-1",
                pass_token="pass-1",
                gen_time="1700000000",
            ),
            "198.51.100.10",
            session=gw,
        )
        return auth_svc.complete_sms_login(
            SmsCompleteRequest(
                geetest_session_id=init_res["geetest_session_id"],
                mobile=mobile,
                verification_code="123456",
                password=password,
                schedule_window=schedule_window,
                custom_hhmm=custom_hhmm,
            ),
            "198.51.100.10",
            session=gw,
        )

    def test_sms_register_flow_and_concurrency_cap_with_single_slot(self) -> None:
        from server.services.errors import ServiceError

        cfg, db, crypto, _sec, _lim, auth_svc, _acct = self._bootstrap(
            run_mode="public", max_accounts="1"
        )
        self._create_invite(db, "INV_RACE_ONE", max_uses=1)

        chk = auth_svc.check_invite("INV_RACE_ONE", "198.51.100.1")
        self.assertTrue(chk["valid"])
        self.assertEqual(chk["remaining"], 1)

        # 未勾选合规声明必须拒绝
        with self.assertRaises(ServiceError) as ctx_legal:
            auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile="13800138001",
                    mode="register",
                    invite_code="INV_RACE_ONE",
                    legal_accepted=False,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.2",
                session=_make_gateway_session(),
            )
        self.assertEqual(ctx_legal.exception.status_code, 400)

        # 两个并发线程均先通过极验+发短信，然后同时争抢唯一 1 个名额 & 1 次邀请码
        gw = _make_gateway_session()
        init_1 = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13800138001",
                mode="register",
                invite_code="INV_RACE_ONE",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.11",
            session=gw,
        )
        init_2 = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13800138002",
                mode="register",
                invite_code="INV_RACE_ONE",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.12",
            session=gw,
        )
        auth_svc.send_sms(
            SmsSendRequest(
                geetest_session_id=init_1["geetest_session_id"],
                mobile="13800138001",
                lot_number="l1",
                captcha_output="o1",
                pass_token="p1",
                gen_time="1700000001",
            ),
            "198.51.100.11",
            session=gw,
        )
        auth_svc.send_sms(
            SmsSendRequest(
                geetest_session_id=init_2["geetest_session_id"],
                mobile="13800138002",
                lot_number="l2",
                captcha_output="o2",
                pass_token="p2",
                gen_time="1700000002",
            ),
            "198.51.100.12",
            session=gw,
        )

        barrier = threading.Barrier(2)
        successes: list[dict] = []
        conflicts: list[ServiceError] = []
        other_errors: list[Exception] = []
        res_lock = threading.Lock()

        def _worker(sid: str, mobile: str, ip: str) -> None:
            barrier.wait()
            try:
                out = auth_svc.complete_sms_login(
                    SmsCompleteRequest(
                        geetest_session_id=sid,
                        mobile=mobile,
                        verification_code="123456",
                        password="StrongPassword_1",
                    ),
                    ip,
                    session=gw,
                )
                with res_lock:
                    successes.append(out)
            except ServiceError as exc:
                with res_lock:
                    conflicts.append(exc)
            except Exception as exc:  # pragma: no cover
                with res_lock:
                    other_errors.append(exc)

        t1 = threading.Thread(target=_worker, args=(init_1["geetest_session_id"], "13800138001", "198.51.100.11"))
        t2 = threading.Thread(target=_worker, args=(init_2["geetest_session_id"], "13800138002", "198.51.100.12"))
        t1.start()
        t2.start()
        t1.join(timeout=15)
        t2.join(timeout=15)

        self.assertEqual(other_errors, [])
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(conflicts[0].status_code, 409)

        with db.connect() as conn:
            acc_cnt = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
            used_cnt = conn.execute("SELECT used_count FROM invite_codes WHERE code = 'INV_RACE_ONE'").fetchone()[0]
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        self.assertEqual(acc_cnt, 1)
        self.assertEqual(used_cnt, 1)

        # 验证极验 session 已销毁，重放必须被拒
        with self.assertRaises(ServiceError) as ctx_replay:
            auth_svc.complete_sms_login(
                SmsCompleteRequest(
                    geetest_session_id=init_1["geetest_session_id"],
                    mobile="13800138001",
                    verification_code="123456",
                    password="StrongPassword_1",
                ),
                "198.51.100.11",
                session=gw,
            )
        self.assertEqual(ctx_replay.exception.status_code, 400)

        # 验证 SQLite 文件无明文手机号与凭据，且密文与账号 ID/列名 AAD 强绑定
        raw_bytes = cfg.db_path.read_bytes()
        self.assertNotIn(b"13800138001", raw_bytes)
        self.assertNotIn(b"13800138002", raw_bytes)
        self.assertNotIn(b"StrongPassword_1", raw_bytes)

        winner_id = successes[0]["account_id"]
        with db.connect() as conn:
            win_row = conn.execute(
                "SELECT token_enc, refresh_token_enc, device_id_enc FROM accounts WHERE id = ?",
                (winner_id,),
            ).fetchone()
        self.assertTrue(
            crypto.decrypt_field(
                win_row["refresh_token_enc"],
                table="accounts",
                record_id=winner_id,
                column="refresh_token_enc",
            )
        )
        with self.assertRaises(Exception):
            crypto.decrypt_field(
                win_row["refresh_token_enc"],
                table="accounts",
                record_id="wrong-account-id",
                column="refresh_token_enc",
            )

        # 当名额充足（max_accounts=5）而仅剩 1 次邀请码时，并发同样只能 1 胜 1 败 409
        db.set_setting("max_accounts", "5")
        self._create_invite(db, "INV_SINGLE_USE", max_uses=1)
        init_3 = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13800138003",
                mode="register",
                invite_code="INV_SINGLE_USE",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.13",
            session=gw,
        )
        init_4 = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13800138004",
                mode="register",
                invite_code="INV_SINGLE_USE",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.14",
            session=gw,
        )
        barrier2 = threading.Barrier(2)
        s2: list[dict] = []
        c2: list[ServiceError] = []

        def _worker2(sid: str, mobile: str, ip: str) -> None:
            barrier2.wait()
            try:
                out = auth_svc.complete_sms_login(
                    SmsCompleteRequest(
                        geetest_session_id=sid,
                        mobile=mobile,
                        verification_code="123456",
                        password="StrongPassword_2",
                    ),
                    ip,
                    session=gw,
                )
                with res_lock:
                    s2.append(out)
            except ServiceError as exc:
                with res_lock:
                    c2.append(exc)

        t3 = threading.Thread(target=_worker2, args=(init_3["geetest_session_id"], "13800138003", "198.51.100.13"))
        t4 = threading.Thread(target=_worker2, args=(init_4["geetest_session_id"], "13800138004", "198.51.100.14"))
        t3.start()
        t4.start()
        t3.join(timeout=15)
        t4.join(timeout=15)
        self.assertEqual(len(s2), 1)
        self.assertEqual(len(c2), 1)
        self.assertEqual(c2[0].status_code, 409)

    def test_geetest_init_rejects_untrusted_api_server(self) -> None:
        from server.services.errors import ServiceError

        _cfg, db, _crypto, _sec, _lim, auth_svc, _acct = self._bootstrap(run_mode="public")
        self._create_invite(db, "INV_GT_01", max_uses=5)

        for bad_api_server in (
            "https://evil.example",
            "http://captcha4.geely.com",
            "https://geely.com.attacker.tld",
            "https://captcha4.geely.com:8443",
        ):
            gw = _make_gateway_session(api_server=bad_api_server)
            with self.assertRaises(ServiceError, msg=f"should reject {bad_api_server}"):
                auth_svc.init_geetest(
                    GeetestInitRequest(
                        mobile="13900139000",
                        mode="register",
                        invite_code="INV_GT_01",
                        legal_accepted=True,
                        legal_version=LEGAL_VERSION,
                    ),
                    "198.51.100.20",
                    session=gw,
                )

        # public 模式不允许 custom 窗口
        with self.assertRaises(ServiceError) as ctx_custom:
            auth_svc.assign_window_minute("custom", "07:30")
        self.assertEqual(ctx_custom.exception.status_code, 400)

        # 验证极验会话 TTL（5分钟过期）与 500 条容量上限，以及短信 60s 冷却与 24h<=5 限流
        gw_ok = _make_gateway_session()
        ttl_init = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13900139001",
                mode="register",
                invite_code="INV_GT_01",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.21",
            session=gw_ok,
        )
        self.clock.advance(301)
        with self.assertRaises(ServiceError) as ctx_exp:
            auth_svc.send_sms(
                SmsSendRequest(
                    geetest_session_id=ttl_init["geetest_session_id"],
                    mobile="13900139001",
                    lot_number="l",
                    captcha_output="o",
                    pass_token="p",
                    gen_time="1700000000",
                ),
                "198.51.100.21",
                session=gw_ok,
            )
        self.assertEqual(ctx_exp.exception.status_code, 400)

        # 60 秒冷却 & 24h 5 次上限
        for idx in range(5):
            if idx > 0:
                self.clock.advance(61)
            s_init = auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile="13900139002",
                    mode="register",
                    invite_code="INV_GT_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                f"198.51.100.{70 + idx}",
                session=gw_ok,
            )
            auth_svc.send_sms(
                SmsSendRequest(
                    geetest_session_id=s_init["geetest_session_id"],
                    mobile="13900139002",
                    lot_number="l",
                    captcha_output="o",
                    pass_token="p",
                    gen_time="1700000000",
                ),
                f"198.51.100.{70 + idx}",
                session=gw_ok,
            )
        # 60s 内再发必触发 429
        s_cd = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13900139002",
                mode="register",
                invite_code="INV_GT_01",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.78",
            session=gw_ok,
        )
        with self.assertRaises(ServiceError) as ctx_cd:
            auth_svc.send_sms(
                SmsSendRequest(
                    geetest_session_id=s_cd["geetest_session_id"],
                    mobile="13900139002",
                    lot_number="l",
                    captcha_output="o",
                    pass_token="p",
                    gen_time="1700000000",
                ),
                "198.51.100.78",
                session=gw_ok,
            )
        self.assertEqual(ctx_cd.exception.status_code, 429)
        # 过 61s 后第 6 次触发 24h 上限 429
        self.clock.advance(61)
        with self.assertRaises(ServiceError) as ctx_24h:
            auth_svc.send_sms(
                SmsSendRequest(
                    geetest_session_id=s_cd["geetest_session_id"],
                    mobile="13900139002",
                    lot_number="l",
                    captcha_output="o",
                    pass_token="p",
                    gen_time="1700000000",
                ),
                "198.51.100.78",
                session=gw_ok,
            )
        self.assertEqual(ctx_24h.exception.status_code, 429)
        # 校验 geetest_sessions 500 条容量上限保护（不泄露明文且返回 503）
        for i in range(500):
            auth_svc._geetest_sessions[f"dummy-{i}"] = auth_svc._geetest_sessions.get(
                f"dummy-{i}",
                type("_GS", (), {"expires_at": self.clock.ts + 200.0})(),
            )
        with self.assertRaises(ServiceError) as ctx_cap:
            auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile="13900139003",
                    mode="register",
                    invite_code="INV_GT_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.79",
                session=gw_ok,
            )
        self.assertEqual(ctx_cap.exception.status_code, 503)

    def test_import_json_requires_refresh_token_and_prevents_duplicate_lynkco_uid(self) -> None:
        from server.services.errors import ServiceError

        _cfg, db, _crypto, _sec, _lim, auth_svc, _acct = self._bootstrap(run_mode="public")
        self._create_invite(db, "INV_IMP_01", max_uses=5)

        gw = _make_gateway_session(refresh_uid="77889900")

        # 1. 纯静态 token（缺少 refreshToken）必须拒绝
        with self.assertRaises(ServiceError) as ctx_static:
            auth_svc.import_migration_json(
                ImportJsonRequest(
                    username="json_user_a",
                    password="ValidPassword_1",
                    raw_json=json.dumps({"token": "bearerSTATIC_ONLY", "deviceId": "dev-1"}),
                    invite_code="INV_IMP_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.30",
                session=gw,
            )
        self.assertEqual(ctx_static.exception.status_code, 400)

        # 2. 畸形/截断 JSON 与超长（>16KB）JSON 必须返回干净 400 且日志和错误文案绝不泄露敏感文本
        leaked_logs: list[str] = []
        sink_id = logger.add(lambda msg: leaked_logs.append(str(msg)), level="DEBUG")
        try:
            secret_paste = "PASTE_SECRET_DO_NOT_LEAK_XYZ123"
            truncated_json = f'{{"refreshToken": "{secret_paste}", "deviceId": "dev-1"'  # 故意缺少右括号
            with self.assertRaises(ServiceError) as ctx_bad:
                auth_svc.import_migration_json(
                    ImportJsonRequest(
                        username="json_user_b",
                        password="ValidPassword_1",
                        raw_json=truncated_json,
                        invite_code="INV_IMP_01",
                        legal_accepted=True,
                        legal_version=LEGAL_VERSION,
                    ),
                    "198.51.100.31",
                    session=gw,
                )
            self.assertEqual(ctx_bad.exception.status_code, 400)
            self.assertNotIn(secret_paste, ctx_bad.exception.message)

            oversized_json = json.dumps(
                {
                    "refreshToken": secret_paste,
                    "deviceId": "dev-1",
                    "padding": "A" * 17000,
                }
            )
            with self.assertRaises(ServiceError) as ctx_big:
                auth_svc.import_migration_json(
                    ImportJsonRequest(
                        username="json_user_c",
                        password="ValidPassword_1",
                        raw_json=oversized_json,
                        invite_code="INV_IMP_01",
                        legal_accepted=True,
                        legal_version=LEGAL_VERSION,
                    ),
                    "198.51.100.32",
                    session=gw,
                )
            self.assertEqual(ctx_big.exception.status_code, 400)
            self.assertNotIn(secret_paste, "\n".join(leaked_logs))
        finally:
            logger.remove(sink_id)

        # 3. 合法迁移 JSON（兼容 ProtocolConfigImporter.kt 别名）成功入库
        valid_payload = {
            "LYNKCO_REFRESH_TOKEN": "rt_from_android_export_001",
            "LYNKCO_DEVICE_ID": "dev_android_001",
            "doShare": False,
            "energyDelaySec": 9,
            "LYNKCO_BARK_KEY": "JsonBarkKey_123456",
            "LYNKCO_FEISHU_WEBHOOK": "https://open.feishu.cn/open-apis/bot/v2/hook/json-hook-01",
        }
        res_imp = auth_svc.import_migration_json(
            ImportJsonRequest(
                username="Alice_99",
                password="ValidPassword_1",
                raw_json=json.dumps(valid_payload),
                invite_code="INV_IMP_01",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.33",
            session=gw,
        )
        self.assertEqual(res_imp["display_label"], "JSON:Al***")
        self.assertEqual(res_imp["login_type"], "username")

        with db.connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (res_imp["account_id"],)).fetchone()
        self.assertEqual(row["login_type"], "username")
        self.assertEqual(row["mobile_verified"], 0)
        self.assertEqual(row["do_share"], 0)
        self.assertEqual(row["energy_delay_sec"], 9)

        # 4. 同一领克账号（UID=77889900）再次用不同用户名导入必须拒绝 409
        with self.assertRaises(ServiceError) as ctx_dup:
            auth_svc.import_migration_json(
                ImportJsonRequest(
                    username="Bob_Other",
                    password="ValidPassword_2",
                    raw_json=json.dumps({"refreshToken": "rt_other_002", "deviceId": "dev_other_002"}),
                    invite_code="INV_IMP_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.34",
                session=gw,
            )
        self.assertEqual(ctx_dup.exception.status_code, 409)

        # 5. 迁移 JSON 中的 SSRF 恶意 Webhook URL 必须拦截且不泄露密钥
        with self.assertRaises(ServiceError) as ctx_ssrf:
            auth_svc.import_migration_json(
                ImportJsonRequest(
                    username="Carol_SSRF",
                    password="ValidPassword_3",
                    raw_json=json.dumps(
                        {
                            "refreshToken": "rt_ssrf_003",
                            "deviceId": "dev_ssrf_003",
                            "feishuWebhook": "http://127.0.0.1:8080/hook",
                        }
                    ),
                    invite_code="INV_IMP_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.35",
                session=gw,
            )
        self.assertEqual(ctx_ssrf.exception.status_code, 400)

        # 6. 用户名登录（大小写不敏感）与合规版本重签门禁
        login_res = auth_svc.login_with_password(
            LoginRequest(identifier="alice_99", password="ValidPassword_1"),
            "198.51.100.36",
        )
        self.assertEqual(login_res["account_id"], res_imp["account_id"])
        self.assertFalse(login_res["legal_reconsent_required"])

    def test_sms_takeover_of_json_account_clears_notify_and_rotates_token_version(self) -> None:
        _cfg, db, crypto, _sec, _lim, auth_svc, acct_svc = self._bootstrap(run_mode="public")
        self._create_invite(db, "INV_TAKE_01", max_uses=5)

        shared_uid = "66554433"
        gw_import = _make_gateway_session(refresh_uid=shared_uid)
        imp = auth_svc.import_migration_json(
            ImportJsonRequest(
                username="json_victim",
                password="OldPassword_1",
                raw_json=json.dumps(
                    {
                        "refreshToken": "rt_victim_001",
                        "deviceId": "dev_victim_001",
                        "barkKey": "AttackerBarkKey_999",
                    }
                ),
                invite_code="INV_TAKE_01",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.40",
            session=gw_import,
        )
        acc_id = imp["account_id"]
        self.assertEqual(imp["token_version"], 1)

        # 模拟账号此前被标为 auth_invalid
        with db.transaction() as conn:
            conn.execute(
                "UPDATE accounts SET status = 'auth_invalid', auth_invalid_reason = 'expired', auth_invalid_notified = 1 WHERE id = ?",
                (acc_id,),
            )

        # 真机主通过短信找回/登录（返回同一 lynkco_user_id）
        real_mobile = "13700137000"
        gw_sms = _make_gateway_session(
            uid_by_token={"bearerTAKEOVER_AT_1_7000": shared_uid},
            login_counter_prefix="TAKEOVER",
        )
        init_res = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile=real_mobile,
                mode="reset_password",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.41",
            session=gw_sms,
        )
        auth_svc.send_sms(
            SmsSendRequest(
                geetest_session_id=init_res["geetest_session_id"],
                mobile=real_mobile,
                lot_number="lot-tk",
                captcha_output="out-tk",
                pass_token="pass-tk",
                gen_time="1700000100",
            ),
            "198.51.100.41",
            session=gw_sms,
        )
        takeover = auth_svc.complete_sms_login(
            SmsCompleteRequest(
                geetest_session_id=init_res["geetest_session_id"],
                mobile=real_mobile,
                verification_code="654321",
                password="NewOwnerPass_2026",
            ),
            "198.51.100.41",
            session=gw_sms,
        )

        self.assertEqual(takeover["account_id"], acc_id)
        self.assertTrue(takeover["is_takeover"])
        self.assertTrue(takeover["notify_cleared"])
        self.assertEqual(takeover["token_version"], 2)
        self.assertEqual(takeover["display_label"], "137****7000")

        with db.connect() as conn:
            row = conn.execute("SELECT * FROM accounts WHERE id = ?", (acc_id,)).fetchone()
        self.assertEqual(row["login_type"], "mobile")
        self.assertEqual(row["mobile_verified"], 1)
        self.assertEqual(row["notify_config_enc"], "")
        self.assertEqual(row["status"], "active")
        self.assertEqual(row["auth_invalid_notified"], 0)
        self.assertTrue(crypto.verify_password("NewOwnerPass_2026", row["password_hash"]))
        self.assertFalse(crypto.verify_password("OldPassword_1", row["password_hash"]))

        # 原 JSON 用户名不能再登录，必须用新手机号 + 新密码登录
        summary = acct_svc.get_account_summary(acc_id)
        self.assertFalse(summary["notify_channels"]["bark"])

        # 同手机号本人重新找回：应保留原 notify_config_enc 且 is_takeover=False, notify_cleared=False
        self.clock.advance(61)
        acct_svc.update_settings(
            acc_id,
            AccountSettingsUpdateRequest(bark_key="OwnerBarkKey_12345"),
        )
        init_self = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile=real_mobile,
                mode="reset_password",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.42",
            session=gw_sms,
        )
        auth_svc.send_sms(
            SmsSendRequest(
                geetest_session_id=init_self["geetest_session_id"],
                mobile=real_mobile,
                lot_number="lot-self",
                captcha_output="out-self",
                pass_token="pass-self",
                gen_time="1700000200",
            ),
            "198.51.100.42",
            session=gw_sms,
        )
        gw_sms_self = _make_gateway_session(
            uid_by_token={"bearerSELF_AT_1_7000": shared_uid},
            login_counter_prefix="SELF",
        )
        self_rec = auth_svc.complete_sms_login(
            SmsCompleteRequest(
                geetest_session_id=init_self["geetest_session_id"],
                mobile=real_mobile,
                verification_code="112233",
                password="OwnerPass_V3_2026",
            ),
            "198.51.100.42",
            session=gw_sms_self,
        )
        self.assertFalse(self_rec["is_takeover"])
        self.assertFalse(self_rec["notify_cleared"])
        self.assertEqual(self_rec["token_version"], 3)
        self.assertTrue(acct_svc.get_account_summary(acc_id)["notify_channels"]["bark"])

        # 若账号已被管理员禁用（disabled_by_admin），短信恢复与重绑不得绕过解禁
        with db.transaction() as conn:
            conn.execute("UPDATE accounts SET status = 'disabled_by_admin' WHERE id = ?", (acc_id,))
        self.clock.advance(61)
        init_dis = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile=real_mobile,
                mode="reset_password",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.43",
            session=gw_sms_self,
        )
        gw_dis = _make_gateway_session(
            uid_by_token={"bearerDIS_AT_1_7000": shared_uid},
            login_counter_prefix="DIS",
        )
        auth_svc.complete_sms_login(
            SmsCompleteRequest(
                geetest_session_id=init_dis["geetest_session_id"],
                mobile=real_mobile,
                verification_code="998877",
                password="OwnerPass_V4_2026",
            ),
            "198.51.100.43",
            session=gw_dis,
        )
        self.assertEqual(acct_svc.get_account_summary(acc_id)["status"], "disabled_by_admin")

        # reset_password 模式不允许为未托管的新账号绕过邀请码直接建账
        from server.services.errors import ServiceError

        init_new = auth_svc.init_geetest(
            GeetestInitRequest(
                mobile="13700137999",
                mode="reset_password",
                legal_accepted=True,
                legal_version=LEGAL_VERSION,
            ),
            "198.51.100.44",
            session=gw_sms_self,
        )
        with self.assertRaises(ServiceError) as ctx_not_found:
            auth_svc.complete_sms_login(
                SmsCompleteRequest(
                    geetest_session_id=init_new["geetest_session_id"],
                    mobile="13700137999",
                    verification_code="654321",
                    password="BypassAttempt_1",
                ),
                "198.51.100.44",
                session=gw_sms_self,
            )
        self.assertEqual(ctx_not_found.exception.status_code, 404)

    def test_update_settings_preserves_existing_secrets_when_blank_and_clears_on_flag(self) -> None:
        from server.services.errors import ServiceError

        _cfg, db, crypto, _sec, _lim, auth_svc, acct_svc = self._bootstrap(
            run_mode="self_hosted",
            SELF_HOSTED_BARK_BASE_URL="http://bark.lan:8080/",
        )
        reg = self._register_sms_account(
            auth_svc,
            mobile="13600136000",
            invite_code="",
            schedule_window="custom",
            custom_hhmm="07:25",
        )
        acc_id = reg["account_id"]

        # 1. 保存 Bark + 飞书配置
        bark_secret = "MySecretBarkKey_12345"
        feishu_secret = "https://open.feishu.cn/open-apis/bot/v2/hook/my-feishu-hook-99"
        s1 = acct_svc.update_settings(
            acc_id,
            AccountSettingsUpdateRequest(
                bark_key=bark_secret,
                bark_group="cars",
                bark_method="post",
                bark_ttl=1200,
                feishu_webhook=feishu_secret,
            ),
        )
        self.assertTrue(s1["notify_channels"]["bark"])
        self.assertTrue(s1["notify_channels"]["feishu"])
        self.assertEqual(s1["bark_group"], "cars")
        self.assertEqual(s1["bark_method"], "post")
        self.assertEqual(s1["bark_ttl"], 1200)
        self.assertEqual(s1["estimated_run_time"], "07:25")
        # 摘要绝不返回密钥明文
        self.assertNotIn(bark_secret, json.dumps(s1))
        self.assertNotIn(feishu_secret, json.dumps(s1))

        # 2. 仅改 do_share=False，所有推送字段留空（None 或空串）-> 原密文完整保留
        blank_req = AccountSettingsUpdateRequest.model_construct(
            do_share=False,
            schedule_window="noon",
            bark_key="",
            feishu_webhook="",
            clear_bark=False,
            clear_feishu=False,
            clear_dingtalk=False,
            clear_wecom=False,
        )
        s2 = acct_svc.update_settings(acc_id, blank_req)
        self.assertFalse(s2["do_share"])
        self.assertEqual(s2["schedule_window"], "noon")
        self.assertTrue(s2["notify_channels"]["bark"])
        self.assertTrue(s2["notify_channels"]["feishu"])

        row2 = acct_svc.get_account_row(acc_id)
        dec2 = json.loads(
            crypto.decrypt_field(
                row2["notify_config_enc"],
                table="accounts",
                record_id=acc_id,
                column="notify_config_enc",
            )
        )
        self.assertEqual(dec2["barkKey"], bark_secret)
        self.assertEqual(dec2["feishuWebhook"], feishu_secret)

        # 3. 仅设置 clear_bark=True -> 清空 Bark 同时保留飞书
        s3 = acct_svc.update_settings(acc_id, AccountSettingsUpdateRequest(clear_bark=True))
        self.assertFalse(s3["notify_channels"]["bark"])
        self.assertTrue(s3["notify_channels"]["feishu"])
        row3 = acct_svc.get_account_row(acc_id)
        dec3 = json.loads(
            crypto.decrypt_field(
                row3["notify_config_enc"],
                table="accounts",
                record_id=acc_id,
                column="notify_config_enc",
            )
        )
        self.assertNotIn("barkKey", dec3)
        self.assertEqual(dec3["feishuWebhook"], feishu_secret)

        # 4. paused 切换（active <-> paused_by_user），且不可绕过 auth_invalid
        s4 = acct_svc.update_settings(acc_id, AccountSettingsUpdateRequest(paused=True))
        self.assertEqual(s4["status"], "paused_by_user")
        s5 = acct_svc.update_settings(acc_id, AccountSettingsUpdateRequest(paused=False))
        self.assertEqual(s5["status"], "active")

        with db.transaction() as conn:
            conn.execute("UPDATE accounts SET status = 'auth_invalid' WHERE id = ?", (acc_id,))
        with self.assertRaises(ServiceError) as ctx_locked:
            acct_svc.update_settings(acc_id, AccountSettingsUpdateRequest(paused=False))
        self.assertEqual(ctx_locked.exception.status_code, 409)
        self.assertEqual(acct_svc.get_account_summary(acc_id)["status"], "auth_invalid")

        # 5. rebind_migration_json 校验同 UID 并恢复 active
        gw_wrong = _make_gateway_session(refresh_uid="11111111")
        with self.assertRaises(ServiceError) as ctx_uid:
            acct_svc.rebind_migration_json(
                acc_id,
                json.dumps({"refreshToken": "rt_wrong_uid", "deviceId": "dev-w"}),
                session=gw_wrong,
            )
        self.assertEqual(ctx_uid.exception.status_code, 409)

        gw_ok = _make_gateway_session(refresh_uid="9000136000")
        rebound = acct_svc.rebind_migration_json(
            acc_id,
            json.dumps({"refreshToken": "rt_rebind_ok", "deviceId": "dev-rebind"}),
            session=gw_ok,
        )
        self.assertEqual(rebound["status"], "active")

        # 测试合规版本升级提示与补签
        with db.transaction() as conn:
            conn.execute(
                "UPDATE accounts SET legal_accepted_version = '2025-01-01-old' WHERE id = ?",
                (acc_id,),
            )
        self.assertTrue(acct_svc.get_account_summary(acc_id)["legal_reconsent_required"])
        accepted = acct_svc.accept_legal(acc_id, LEGAL_VERSION)
        self.assertFalse(accepted["legal_reconsent_required"])

        # 6. test_notify（含自部署 Bark 基础地址）与 clear_today_lock
        with db.transaction() as conn:
            conn.execute(
                "UPDATE accounts SET last_success_date = '2026-12-17', retry_after_ts = 123, retry_date = '2026-12-17' WHERE id = ?",
                (acc_id,),
            )
        acct_svc.clear_today_lock(acc_id)
        row_clr = acct_svc.get_account_row(acc_id)
        self.assertIsNone(row_clr["last_success_date"])
        self.assertIsNone(row_clr["retry_after_ts"])
        self.assertIsNone(row_clr["retry_date"])

        acct_svc.update_settings(
            acc_id,
            AccountSettingsUpdateRequest(bark_key="LanBarkKey_12345", bark_method="post"),
        )
        notify_sess = MagicMock()
        notify_sess.post.return_value = _mock_response({"code": 0})
        notify_res = acct_svc.test_notify(acc_id, session=notify_sess)
        self.assertTrue(notify_res["any_sent"])
        self.assertTrue(notify_res["channels"]["bark"]["ok"])
        self.assertTrue(notify_res["channels"]["feishu"]["ok"])
        self.assertNotIn(feishu_secret, json.dumps(notify_res))
        self.assertNotIn("LanBarkKey_12345", json.dumps(notify_res))
        posted_urls = [c.args[0] for c in notify_sess.post.call_args_list]
        self.assertTrue(any(u.startswith("http://bark.lan:8080/") for u in posted_urls))

    def test_export_migration_requires_password_and_excludes_system_secrets(self) -> None:
        from server.services.errors import ServiceError

        _cfg, db, _crypto, _sec, _lim, auth_svc, acct_svc = self._bootstrap(run_mode="public")
        self._create_invite(db, "INV_EXP_01", max_uses=5)
        reg = self._register_sms_account(
            auth_svc,
            mobile="13500135000",
            invite_code="INV_EXP_01",
            password="ExportPass_2026",
        )
        acc_id = reg["account_id"]
        acct_svc.update_settings(
            acc_id,
            AccountSettingsUpdateRequest(
                do_share=False,
                energy_delay_sec=12,
                bark_key="ExportBarkKey_888",
                bark_group="lynkco",
            ),
        )

        with self.assertRaises(ServiceError) as ctx_bad_pw:
            acct_svc.export_migration_json(acc_id, "WrongPassword_999")
        self.assertEqual(ctx_bad_pw.exception.status_code, 401)

        exported = acct_svc.export_migration_json(acc_id, "ExportPass_2026")
        self.assertTrue(exported["refreshToken"])
        self.assertTrue(exported["deviceId"])
        self.assertFalse(exported["doShare"])
        self.assertEqual(exported["energyDelaySec"], 12)
        self.assertEqual(exported["barkKey"], "ExportBarkKey_888")
        self.assertEqual(exported["barkGroup"], "lynkco")

        # 绝不含任何 system_secrets
        for forbidden_key in (
            "nativeAppKey",
            "nativeAppSecret",
            "nativeAppCode",
            "loginAppCode",
            "appSecrets",
            "LYNKCO_APP_SECRETS",
        ):
            self.assertNotIn(forbidden_key, exported)
        exported_str = json.dumps(exported)
        self.assertNotIn("TestAppSecret_32Chars_DoNotUse01", exported_str)
        self.assertNotIn("TestNativeAppCode_001", exported_str)
        self.assertNotIn("TestLoginAppCode_002", exported_str)

    def test_destroy_account_wipes_all_data_and_frees_quota(self) -> None:
        from server.services.errors import ServiceError

        cfg, db, _crypto, _sec, _lim, auth_svc, acct_svc = self._bootstrap(
            run_mode="public", max_accounts="1"
        )
        self._create_invite(db, "INV_DEL_01", max_uses=5)

        reg1 = self._register_sms_account(
            auth_svc,
            mobile="13400134000",
            invite_code="INV_DEL_01",
            password="DestroyPass_1",
        )
        acc_id = reg1["account_id"]

        # 写入运行日志并验证 list_logs
        with db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO run_logs (
                    account_id, biz_date, trigger_source, status,
                    sign_ok, share_ok, point_before, point_after,
                    continue_days, summary, created_at
                ) VALUES (?, '2026-12-17', 'scheduled', 'success', 1, 1, '10', '20', 2, 'ok', '2026-12-17T08:00:00+08:00')
                """,
                (acc_id,),
            )
        self.assertEqual(len(acct_svc.list_logs(acc_id)), 1)

        # 名额已满时拒绝新注册
        with self.assertRaises(ServiceError) as ctx_full:
            auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile="13400134999",
                    mode="register",
                    invite_code="INV_DEL_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.50",
                session=_make_gateway_session(),
            )
        self.assertEqual(ctx_full.exception.status_code, 409)

        # 错密码拒绝销毁
        with self.assertRaises(ServiceError) as ctx_bad_pw:
            acct_svc.destroy_account(acc_id, "WrongPass_123")
        self.assertEqual(ctx_bad_pw.exception.status_code, 401)

        # 正确密码销毁后数据库与日志归零，且名额立即释放
        acct_svc.destroy_account(acc_id, "DestroyPass_1")
        with db.connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM run_logs").fetchone()[0], 0)
        self.assertNotIn(b"134****4000", cfg.db_path.read_bytes())

        reg2 = self._register_sms_account(
            auth_svc,
            mobile="13400134999",
            invite_code="INV_DEL_01",
            password="DestroyPass_2",
        )
        self.assertTrue(reg2["account_id"])

    def test_password_login_lockout_after_five_failures(self) -> None:
        from server.services.errors import ServiceError

        _cfg, db, _crypto, _sec, _lim, auth_svc, acct_svc = self._bootstrap(run_mode="public")
        self._create_invite(db, "INV_LOCK_01", max_uses=5)

        reg = self._register_sms_account(
            auth_svc,
            mobile="13300133000",
            invite_code="INV_LOCK_01",
            password="CorrectPass_1",
        )
        acc_id = reg["account_id"]

        # 正确密码可登录
        ok_login = auth_svc.login_with_password(
            LoginRequest(identifier="13300133000", password="CorrectPass_1"),
            "198.51.100.60",
        )
        self.assertEqual(ok_login["account_id"], acc_id)
        self.assertEqual(ok_login["token_version"], 1)
        self.assertFalse(ok_login["legal_reconsent_required"])

        # 连续输错 4 次返回 401，第 5 次触发 15 分钟锁定（429）
        for attempt in range(4):
            self.clock.advance(1)
            with self.assertRaises(ServiceError, msg=f"attempt {attempt + 1}") as ctx_fail:
                auth_svc.login_with_password(
                    LoginRequest(identifier="13300133000", password="WrongPassword!"),
                    "198.51.100.60",
                )
            self.assertEqual(ctx_fail.exception.status_code, 401)

        self.clock.advance(1)
        with self.assertRaises(ServiceError) as ctx_lock:
            auth_svc.login_with_password(
                LoginRequest(identifier="13300133000", password="WrongPassword!"),
                "198.51.100.60",
            )
        self.assertEqual(ctx_lock.exception.status_code, 429)

        # 锁定期间即使输入正确密码也必须拒绝 429
        self.clock.advance(60)
        with self.assertRaises(ServiceError) as ctx_still_locked:
            auth_svc.login_with_password(
                LoginRequest(identifier="13300133000", password="CorrectPass_1"),
                "198.51.100.60",
            )
        self.assertEqual(ctx_still_locked.exception.status_code, 429)

        # 满 15 分钟（900s）后自动解锁
        self.clock.advance(900)
        unlocked_login = auth_svc.login_with_password(
            LoginRequest(identifier="13300133000", password="CorrectPass_1"),
            "198.51.100.60",
        )
        self.assertEqual(unlocked_login["account_id"], acc_id)

        # 验证改密递增 token_version
        new_tv = acct_svc.change_password(acc_id, "CorrectPass_1", "NewPass_2027!")
        self.assertEqual(new_tv, 2)

    def test_sms_upstream_http_errors_never_leak_mobile_or_otp(self) -> None:
        from server.services.errors import ServiceError

        _cfg, db, _crypto, _sec, _lim, auth_svc, _acct = self._bootstrap(run_mode="public")
        self._create_invite(db, "INV_REDACT_01", max_uses=5)

        captured_logs: list[str] = []
        sink_id = logger.add(lambda msg: captured_logs.append(str(msg)), level="DEBUG")
        try:
            # 1. complete_sms_login 上游 HTTPError 含明文手机号与 6 位/4 位验证码均必须全量脱敏
            mobile_1 = "13800138001"
            otp_6 = "123456"
            otp_4 = "4927"

            gw_init = _make_gateway_session()
            init_res = auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile=mobile_1,
                    mode="register",
                    invite_code="INV_REDACT_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.80",
                session=gw_init,
            )

            def _post_http_error(url: str, params=None, data=None, headers=None, timeout=None, **kwargs):
                if url.endswith("/auth/login/mobileCodeLogin"):
                    code = (params or {}).get("verificationCode", "")
                    resp = MagicMock()
                    resp.status_code = 400
                    resp.raise_for_status.side_effect = requests.HTTPError(
                        f"400 Client Error: Bad Request for url: "
                        f"https://app-services.lynkco.com.cn/auth/login/mobileCodeLogin"
                        f"?deviceType=IOS&mobile={mobile_1}&verificationCode={code}"
                    )
                    return resp
                raise AssertionError(f"Unexpected POST {url}")

            gw_err = MagicMock()
            gw_err.post.side_effect = _post_http_error

            for otp in (otp_6, otp_4):
                with self.assertRaises(ServiceError) as ctx_login:
                    auth_svc.complete_sms_login(
                        SmsCompleteRequest(
                            geetest_session_id=init_res["geetest_session_id"],
                            mobile=mobile_1,
                            verification_code=otp,
                            password="SafePassword_1",
                        ),
                        "198.51.100.80",
                        session=gw_err,
                    )
                self.assertEqual(ctx_login.exception.status_code, 401)
                self.assertNotIn(mobile_1, ctx_login.exception.message)
                self.assertNotIn(otp, ctx_login.exception.message)

            # 2. send_sms 上游异常与响应 message 回显明文手机号均必须脱敏
            mobile_2 = "13800138002"
            init_2 = auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile=mobile_2,
                    mode="register",
                    invite_code="INV_REDACT_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.81",
                session=gw_init,
            )

            def _post_sms_http_err(url: str, params=None, data=None, headers=None, timeout=None, **kwargs):
                if url.endswith("/auth/v1/security/geeTestV4/validate"):
                    return _mock_response({"code": "success", "data": {"certifyId": "cert-1"}})
                if url.endswith("/auth/login/sliding/sendSms"):
                    resp = MagicMock()
                    resp.status_code = 502
                    resp.raise_for_status.side_effect = requests.HTTPError(
                        f"502 Bad Gateway for mobile={mobile_2} ({mobile_2})"
                    )
                    return resp
                raise AssertionError(f"Unexpected POST {url}")

            gw_sms_err = MagicMock()
            gw_sms_err.post.side_effect = _post_sms_http_err

            with self.assertRaises(ServiceError) as ctx_sms_exc:
                auth_svc.send_sms(
                    SmsSendRequest(
                        geetest_session_id=init_2["geetest_session_id"],
                        mobile=mobile_2,
                        lot_number="lot-1",
                        captcha_output="out-1",
                        pass_token="pass-1",
                        gen_time="1700000000",
                    ),
                    "198.51.100.81",
                    session=gw_sms_err,
                )
            self.assertEqual(ctx_sms_exc.exception.status_code, 502)
            self.assertNotIn(mobile_2, ctx_sms_exc.exception.message)

            mobile_3 = "13800138003"
            init_3 = auth_svc.init_geetest(
                GeetestInitRequest(
                    mobile=mobile_3,
                    mode="register",
                    invite_code="INV_REDACT_01",
                    legal_accepted=True,
                    legal_version=LEGAL_VERSION,
                ),
                "198.51.100.82",
                session=gw_init,
            )

            def _post_sms_biz_err(url: str, params=None, data=None, headers=None, timeout=None, **kwargs):
                if url.endswith("/auth/v1/security/geeTestV4/validate"):
                    return _mock_response({"code": "success", "data": {"certifyId": "cert-2"}})
                if url.endswith("/auth/login/sliding/sendSms"):
                    return _mock_response({"code": "fail", "message": f"手机号 {mobile_3} 发送受限"})
                raise AssertionError(f"Unexpected POST {url}")

            gw_sms_biz = MagicMock()
            gw_sms_biz.post.side_effect = _post_sms_biz_err

            with self.assertRaises(ServiceError) as ctx_sms_msg:
                auth_svc.send_sms(
                    SmsSendRequest(
                        geetest_session_id=init_3["geetest_session_id"],
                        mobile=mobile_3,
                        lot_number="lot-2",
                        captcha_output="out-2",
                        pass_token="pass-2",
                        gen_time="1700000000",
                    ),
                    "198.51.100.82",
                    session=gw_sms_biz,
                )
            self.assertEqual(ctx_sms_msg.exception.status_code, 400)
            self.assertNotIn(mobile_3, ctx_sms_msg.exception.message)

            joined_logs = "\n".join(captured_logs)
            for forbidden in (mobile_1, mobile_2, mobile_3, otp_6, otp_4):
                self.assertNotIn(forbidden, joined_logs)
            self.assertIn("138****8001", joined_logs)
            self.assertIn("138****8002", joined_logs)
        finally:
            logger.remove(sink_id)


if __name__ == "__main__":
    unittest.main()
