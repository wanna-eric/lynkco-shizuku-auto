# -*- coding: utf-8 -*-
"""20 位 Ed25519 加密邀请码、详细遥测日志、运维告警、去支付化与「轻云签」品牌回归测试。"""
from __future__ import annotations

from datetime import datetime, timedelta
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from server.config import SHANGHAI_TZ, ServerConfig, load_server_config
from server.crypto import CryptoBox
from server.db import Database
from server.invite_crypto import InviteCryptoManager, format_invite_code, normalize_invite_code
from server.legal import LEGAL_VERSION
from server.tests.test_server_api import _FakeClock, _make_config, _make_gateway_session, _mock_resp
from src.lynkco import common


def _make_migration_json(tag: str = "0001") -> str:
    return json.dumps(
        {
            "version": 1,
            "token": f"bearerMIG_AT_{tag}",
            "refreshToken": f"MIG_RT_{tag}",
            "deviceId": f"DEV-CLOUDCHECK-{tag}",
            "userId": f"7700{tag}",
            "expireAt": 1900000000000,
            "refreshExpireAt": 1902000000000,
        }
    )


class TestInviteCryptoEngine(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmpdir.name) / "invite.db"
        self.db = Database(self.db_path)
        self.db.init_schema()
        self.crypto = CryptoBox(bytes([0x33]) * 32)
        self.mgr = InviteCryptoManager(self.db, self.crypto)

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def test_issue_decode_verify_and_tamper_detection(self) -> None:
        issued_at = datetime(2026, 12, 19, 10, 30, 15, tzinfo=SHANGHAI_TZ)
        issued = self.mgr.issue_code(plan_type="annual", duration_days=365, issued_at=issued_at)

        self.assertEqual(len(issued.code), 20)
        self.assertEqual(issued.formatted_code, format_invite_code(issued.code))
        self.assertEqual(issued.formatted_code.count("-"), 3)
        self.assertEqual(normalize_invite_code(issued.formatted_code.lower()), issued.code)
        self.assertEqual(issued.plan_label, "年度授权")

        decoded = self.mgr.verify_stored_code(
            issued.code,
            signature_b64=issued.signature_b64,
            key_id=issued.key_id,
            expected_plan_type="annual",
            expected_duration_days=365,
            now_dt=issued_at + timedelta(seconds=10),
        )
        self.assertEqual(decoded.plan_type, "annual")
        self.assertEqual(decoded.duration_days, 365)
        self.assertEqual(int(decoded.issued_at.timestamp()), int(issued_at.timestamp()))

        # 篡改码字符或数据库字段均应拒签
        tampered_char = "0" if issued.code[-1] != "0" else "1"
        tampered_code = issued.code[:-1] + tampered_char
        with self.assertRaises(ValueError):
            self.mgr.verify_stored_code(
                tampered_code,
                signature_b64=issued.signature_b64,
                key_id=issued.key_id,
                expected_plan_type="annual",
                expected_duration_days=365,
                now_dt=issued_at + timedelta(seconds=10),
            )
        with self.assertRaises(ValueError):
            self.mgr.verify_stored_code(
                issued.code,
                signature_b64=issued.signature_b64,
                key_id=issued.key_id,
                expected_plan_type="lifetime",
                expected_duration_days=0,
                now_dt=issued_at + timedelta(seconds=10),
            )

        # 私钥持久化：重新实例化后 key_id 一致且可继续验签
        mgr_reloaded = InviteCryptoManager(self.db, self.crypto)
        self.assertEqual(mgr_reloaded.key_id, self.mgr.key_id)
        mgr_reloaded.verify_stored_code(
            issued.code,
            signature_b64=issued.signature_b64,
            key_id=issued.key_id,
            expected_plan_type="annual",
            expected_duration_days=365,
            now_dt=issued_at + timedelta(seconds=10),
        )

    def test_lifetime_default_label_is_non_commercial(self) -> None:
        issued = self.mgr.issue_code(plan_type="lifetime")
        self.assertEqual(issued.duration_days, 0)
        self.assertEqual(issued.plan_label, "永久成员")


class TestCloudCheckApiAndRebrand(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)
        self.clock = _FakeClock(datetime(2026, 12, 19, 9, 0, 0, tzinfo=SHANGHAI_TZ))
        self.gateway_session = _make_gateway_session()

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def _build_app(self, *, run_mode: str = "public", **env_overrides: str):
        from server.main import create_app

        cfg = _make_config(
            self.tmp_path,
            RUN_MODE=run_mode,
            PUBLIC_BASE_URL="https://cloudcheck.example.com",
            **env_overrides,
        )
        app = create_app(
            cfg,
            session_factory=lambda: self.gateway_session,
            clock=self.clock,
            start_scheduler=False,
        )
        return cfg, app

    @staticmethod
    def _csrf(client: TestClient) -> dict[str, str]:
        csrf = client.cookies.get("lky_csrf")
        if not csrf:
            client.get("/api/public/info")
            csrf = client.cookies.get("lky_csrf")
        assert csrf
        return {"X-CSRF-Token": csrf}

    def _admin_bootstrap(self, client: TestClient, cfg: ServerConfig) -> dict[str, str]:
        headers = self._csrf(client)
        r = client.post("/api/admin/login", json={"token": cfg.admin_token}, headers=headers)
        self.assertEqual(r.status_code, 200, r.text)
        r_sec = client.put(
            "/api/admin/secrets/manual",
            json={
                "nativeAppKey": "100000001",
                "nativeAppSecret": "CloudCheckMockSecret_32Chars_01",
                "nativeAppCode": "CloudCheckNative_001",
                "loginAppCode": "CloudCheckLogin_002",
            },
            headers=headers,
        )
        self.assertEqual(r_sec.status_code, 200, r_sec.text)
        return headers

    def test_payment_routes_removed_and_rebrand_assets_served(self) -> None:
        _cfg, app = self._build_app(run_mode="public")
        with TestClient(app, base_url="https://cloudcheck.example.com") as client:
            headers = self._csrf(client)

            # 所有支付/订阅/订单/收款码接口均已彻底移除（404）
            for method, path in (
                ("GET", "/pricing"),
                ("GET", "/api/public/plans"),
                ("POST", "/api/pricing/orders"),
                ("POST", "/api/pricing/ltzf/notify"),
                ("GET", "/api/admin/pricing"),
                ("GET", "/api/admin/orders"),
                ("GET", "/api/admin/ltzf"),
            ):
                resp = (
                    client.get(path)
                    if method == "GET"
                    else client.post(path, json={}, headers=headers)
                )
                self.assertEqual(resp.status_code, 404, f"{method} {path} expected 404, got {resp.status_code}")

            # 品牌 favicon 与页面校验
            r_fav = client.get("/static/favicon.svg")
            self.assertEqual(r_fav.status_code, 200)
            self.assertIn("image/svg+xml", r_fav.headers.get("content-type", ""))
            self.assertIn("<svg", r_fav.text)

            for page_path in ("/", "/admin"):
                r_page = client.get(page_path)
                self.assertEqual(r_page.status_code, 200)
                self.assertIn("轻云签", r_page.text)
                self.assertIn("favicon.svg", r_page.text)
                for forbidden in ("领克云签", "蓝兔", "收款码", "订阅方案", "/pricing"):
                    self.assertNotIn(forbidden, r_page.text, f"{page_path} leaked {forbidden}")

            # 公开信息不含商业化字段
            r_pub = client.get("/api/public/info")
            self.assertEqual(r_pub.status_code, 200)
            pub_data = r_pub.json()
            self.assertNotIn("payment_enabled", pub_data)
            self.assertNotIn("pricing_summary", pub_data)

            # 静态 JS 无 innerHTML
            static_dir = Path(__file__).resolve().parents[1] / "static"
            for js_file in sorted(static_dir.glob("*.js")):
                js_text = js_file.read_text(encoding="utf-8")
                self.assertNotIn("innerHTML", js_text, f"{js_file.name} must not use innerHTML")

    def test_invite_lifecycle_redeem_tamper_and_expired_schedule_skip(self) -> None:
        cfg, app = self._build_app(run_mode="public")
        with TestClient(app, base_url="https://cloudcheck.example.com") as client:
            headers = self._admin_bootstrap(client, cfg)

            r_pk = client.get("/api/admin/invites/public-key")
            self.assertEqual(r_pk.status_code, 200, r_pk.text)
            self.assertEqual(r_pk.json()["code_length"], 20)
            self.assertIn("BEGIN PUBLIC KEY", r_pk.json()["public_key_pem"])

            # 签发 1 枚 31 天月度授权码与 1 枚用于篡改校验的码
            r_inv1 = client.post(
                "/api/admin/invites",
                json={"plan_type": "monthly", "duration_days": 31, "max_uses": 1, "note": "family-1"},
                headers=headers,
            )
            self.assertEqual(r_inv1.status_code, 200, r_inv1.text)
            inv1_code = r_inv1.json()["code"]
            self.assertEqual(len(inv1_code), 20)

            r_inv2 = client.post(
                "/api/admin/invites",
                json={"plan_type": "annual", "duration_days": 365, "max_uses": 1, "note": "renew-1"},
                headers=headers,
            )
            self.assertEqual(r_inv2.status_code, 200, r_inv2.text)
            inv2_code = r_inv2.json()["code"]

            r_inv_bad = client.post(
                "/api/admin/invites",
                json={"plan_type": "trial", "duration_days": 7, "max_uses": 1, "note": "tamper"},
                headers=headers,
            )
            self.assertEqual(r_inv_bad.status_code, 200, r_inv_bad.text)
            bad_code = r_inv_bad.json()["code"]

            # 管理员验签接口
            r_ins = client.post(
                "/api/admin/invites/inspect",
                json={"code": r_inv1.json()["formatted_code"]},
                headers=headers,
            )
            self.assertEqual(r_ins.status_code, 200, r_ins.text)
            self.assertTrue(r_ins.json()["in_database"])
            self.assertTrue(r_ins.json()["signature_valid"])
            self.assertEqual(r_ins.json()["decoded"]["plan_label"], "月度授权")

            # 使用 20 位加密邀请码注册（导入迁移 JSON）
            r_reg = client.post(
                "/api/auth/import-json",
                json={
                    "username": "family_member_01",
                    "password": "StrongPassword!123",
                    "invite_code": r_inv1.json()["formatted_code"],
                    "legal_accepted": True,
                    "legal_version": LEGAL_VERSION,
                    "raw_json": _make_migration_json("1001"),
                },
                headers=headers,
            )
            self.assertEqual(r_reg.status_code, 200, r_reg.text)
            account_id = r_reg.json()["account_id"]

            # 使用第 2 枚邀请码延期
            r_redeem = client.post(
                "/api/account/redeem-code",
                json={"code": inv2_code},
                headers=headers,
            )
            self.assertEqual(r_redeem.status_code, 200, r_redeem.text)
            self.assertGreater(r_redeem.json()["account"]["subscription_remaining_days"], 365)

            # 篡改数据库记录后应被拒签（403）
            with app.state.db.transaction() as conn:
                conn.execute(
                    "UPDATE invite_codes SET duration_days = 999 WHERE code = ?",
                    (bad_code,),
                )
            r_tampered = client.post(
                "/api/account/redeem-code",
                json={"code": bad_code},
                headers=headers,
            )
            self.assertEqual(r_tampered.status_code, 403, r_tampered.text)

            # 过期账号在 public 模式下会被调度器跳过
            past_exp = (self.clock() - timedelta(days=2)).isoformat()
            with app.state.db.transaction() as conn:
                conn.execute(
                    "UPDATE accounts SET subscription_expires_at = ?, assigned_minute_of_day = 0 WHERE id = ?",
                    (past_exp, account_id),
                )
            due = app.state.scheduler._find_due_accounts(
                today_cst=self.clock().strftime("%Y-%m-%d"),
                now_ts=self.clock().timestamp(),
                now_minute_cst=self.clock().hour * 60 + self.clock().minute,
            )
            self.assertEqual(due, [])

    def test_detailed_telemetry_and_admin_alert_channels(self) -> None:
        cfg, app = self._build_app(run_mode="public")
        with TestClient(app, base_url="https://cloudcheck.example.com") as client:
            headers = self._admin_bootstrap(client, cfg)

            r_inv = client.post(
                "/api/admin/invites",
                json={"plan_type": "lifetime", "max_uses": 2, "note": "tele"},
                headers=headers,
            )
            self.assertEqual(r_inv.status_code, 200, r_inv.text)

            # 配置管理员告警通道（验证严格零明文与 /admin#system 直达）
            secret_bark_key = "MockAdminBarkKey_ZeroLeak_98765"
            r_alert_put = client.put(
                "/api/admin/alert-channels",
                json={"bark_key": secret_bark_key, "bark_group": "轻云签运维"},
                headers=headers,
            )
            self.assertEqual(r_alert_put.status_code, 200, r_alert_put.text)
            self.assertTrue(r_alert_put.json()["admin_alert"]["bark_configured"])
            self.assertNotIn(secret_bark_key, r_alert_put.text)

            with patch("server.services.admin_alert.send_bark_notification") as mock_bark:
                mock_bark.return_value = {"code": 200}
                r_alert_test = client.post("/api/admin/alert-channels/test", headers=headers)
                self.assertEqual(r_alert_test.status_code, 200, r_alert_test.text)
                self.assertNotIn(secret_bark_key, r_alert_test.text)
                mock_bark.assert_called_once()
                self.assertEqual(
                    mock_bark.call_args.kwargs.get("open_url"),
                    "https://cloudcheck.example.com/admin#system",
                )
                self.assertIn("轻云签", mock_bark.call_args.args[0])

            # 管理员概览包含 total_invites
            r_ov = client.get("/api/admin/overview")
            self.assertEqual(r_ov.status_code, 200)
            self.assertEqual(r_ov.json()["stats"]["total_invites"], 1)

            # 注册用户并执行 status-check 与 run-now，验证详尽参数与落库 detail_json
            r_reg = client.post(
                "/api/auth/import-json",
                json={
                    "username": "tele_user_01",
                    "password": "StrongPassword!123",
                    "invite_code": r_inv.json()["code"],
                    "legal_accepted": True,
                    "legal_version": LEGAL_VERSION,
                    "raw_json": _make_migration_json("2002"),
                },
                headers=headers,
            )
            self.assertEqual(r_reg.status_code, 200, r_reg.text)

            r_status = client.post("/api/account/status-check", headers=headers)
            self.assertEqual(r_status.status_code, 200, r_status.text)
            st_data = r_status.json()
            self.assertIn("point", st_data)
            self.assertIn("growth_level", st_data)
            self.assertIn("steps", st_data)
            self.assertIn("cooldown", st_data)
            self.assertGreater(st_data["cooldown"]["retry_after_sec"], 0)

            r_run = client.post("/api/account/run-now", headers=headers)
            self.assertEqual(r_run.status_code, 200, r_run.text)
            run_data = r_run.json()
            self.assertEqual(run_data["outcome_kind"], "success")
            self.assertIn("steps", run_data)
            self.assertIn("tasks_after", run_data)
            self.assertIn("duration_ms", run_data)
            self.assertEqual(run_data["cooldown"]["daily_used"], 1)

            # /api/account/me 返回实时冷却余量
            r_me = client.get("/api/account/me")
            self.assertEqual(r_me.status_code, 200)
            self.assertGreater(r_me.json()["cooldowns"]["status_check_retry_after"], 0)

            # run_logs.detail_json 落库成功
            with app.state.db.connect() as conn:
                row = conn.execute(
                    "SELECT detail_json FROM run_logs ORDER BY id DESC LIMIT 1"
                ).fetchone()
            self.assertIsNotNone(row)
            detail = json.loads(row["detail_json"] or "{}")
            self.assertIn("steps", detail)


if __name__ == "__main__":
    unittest.main()
