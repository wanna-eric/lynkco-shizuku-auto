# -*- coding: utf-8 -*-
"""Task 7 FastAPI 路由、安全/CSRF/合规守卫与端到端业务闭环离线测试。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from server.config import SHANGHAI_TZ, ServerConfig, load_server_config
from src.lynkco import common


class _FakeClock:
    def __init__(self, dt: datetime) -> None:
        self._dt = dt.astimezone(SHANGHAI_TZ)

    def __call__(self) -> datetime:
        return self._dt

    def advance(self, seconds: float) -> None:
        self._dt = self._dt + timedelta(seconds=float(seconds))


def _mock_resp(payload: dict, status_code: int = 200) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = {}
    resp.json.return_value = payload
    resp.text = json.dumps(payload, ensure_ascii=False)
    resp.raise_for_status.return_value = None
    return resp


def _make_config(tmp_path: Path, **overrides: str) -> ServerConfig:
    env = {
        "RUN_MODE": "public",
        "SERVER_MASTER_KEY": (bytes([0x55]) * 32).hex(),
        "SERVER_ADMIN_TOKEN": "AdminToken_Task7_Test_Entropy_987",
        "SERVER_DATA_DIR": str(tmp_path / "data"),
        "MAX_ACCOUNTS": "3",
        "COOKIE_SECURE": "true",
        "MANUAL_COOLDOWN_SEC": "180",
        "MANUAL_DAILY_LIMIT": "5",
    }
    env.update(overrides)
    return load_server_config(env)


def _make_gateway_session() -> MagicMock:
    """构造完全离线的 Mock 领克网关 + 推送渠道 Session。"""
    lock = threading.Lock()
    state = {"seq": 0}
    uid_map: dict[str, str] = {}

    def fake_get(url: str, params=None, headers=None, timeout=None, **kwargs):
        if url.endswith("/auth/v1/security/config"):
            return _mock_resp(
                {
                    "code": "success",
                    "data": {"captchaId": "cap-task7-001", "apiServer": "https://captcha4.geely.com"},
                }
            )
        if url.endswith("/auth/login/refresh"):
            rt = str((params or {}).get("refreshToken") or "")
            if rt.startswith("bad"):
                return _mock_resp({"code": "fail", "message": "refreshToken expired"})
            tok = f"bearerREFRESH_AT_{rt}"
            new_rt = f"ROTATED_{rt}"
            uid_map.setdefault(tok, f"8800{rt[-4:]}")
            return _mock_resp(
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
            uid = uid_map.get(tok, "88009001")
            return _mock_resp({"code": "success", "data": {"id": uid}})
        if "/app/energy/myEnergy" in url:
            return _mock_resp({"code": "success", "data": {"point": "320"}})
        if "/up/api/v1/user/sign/day/info" in url:
            return _mock_resp({"code": "success", "data": {"signStatus": 0}})
        if "/up/api/v1/userReward/getContinueDaysAndSignCard" in url:
            return _mock_resp({"code": "success", "data": {"continueDays": 7, "signCardNumber": 2}})
        if "/app/energy/my/growth" in url:
            return _mock_resp(
                {"code": "success", "data": {"accountLevelVo": {"name": "Lv3", "growth": "450"}}}
            )
        if "/up/api/v1/userReward/getTaskList" in url:
            return _mock_resp(
                {
                    "code": "success",
                    "data": [
                        {"taskName": "每日签到", "taskProcess": "1/1", "rewardContent": ["+10"]}
                    ],
                }
            )
        if "/app/explore/home-page/square/index2" in url:
            return _mock_resp(
                {
                    "code": "success",
                    "data": {"records": [{"articleId": "2075054309774663680", "contentType": "文章", "title": "测试分享文章"}]},
                }
            )
        if "/app/v1/task/getShareCode" in url:
            return _mock_resp({"code": "success", "data": {"shareCode": "SHARE123"}})
        if "api.day.app" in url:
            return _mock_resp({"code": 200, "message": "success"})
        raise AssertionError(f"Unexpected GET {url}")

    def fake_post(url: str, params=None, data=None, json=None, headers=None, timeout=None, **kwargs):
        if url.endswith("/auth/v1/security/geeTestV4/validate"):
            return _mock_resp({"code": "success", "data": {"certifyId": "cert-task7-01"}})
        if url.endswith("/auth/login/sliding/sendSms"):
            return _mock_resp({"code": "success"})
        if url.endswith("/auth/login/mobileCodeLogin"):
            mobile = str((params or {}).get("mobile") or "")
            with lock:
                state["seq"] += 1
                seq = state["seq"]
            tok = f"bearerSMS_AT_{seq}_{mobile[-4:]}"
            rt = f"SMS_RT_{seq}_{mobile[-4:]}"
            uid_map[tok] = f"9900{mobile[-6:]}"
            return _mock_resp(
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
        if "/up/api/v1/user/sign/upgrade" in url:
            return _mock_resp({"code": "success", "success": True, "data": {"rewardEnergyNumber": 10}})
        if "/app/explore/home-page/square/index2" in url:
            return _mock_resp(
                {
                    "code": "success",
                    "data": {"records": [{"articleId": "2075054309774663680", "contentType": "文章", "title": "测试分享文章"}]},
                }
            )
        if "/app/v1/task/share" in url:
            return _mock_resp({"code": "success", "success": True, "data": {"ok": True}})
        if "api.day.app" in url:
            return _mock_resp({"code": 200, "message": "success"})
        raise AssertionError(f"Unexpected POST {url}")

    def fake_request(method: str, url: str, **kwargs):
        if method.upper() == "GET":
            return fake_get(url, **kwargs)
        return fake_post(url, **kwargs)

    sess = MagicMock()
    sess.get.side_effect = fake_get
    sess.post.side_effect = fake_post
    sess.request.side_effect = fake_request
    return sess


class TestServerAPI(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)
        self.clock = _FakeClock(datetime(2026, 12, 17, 10, 0, 0, tzinfo=SHANGHAI_TZ))
        self.gateway_session = _make_gateway_session()

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def _build_app(self, *, run_mode: str = "public", **env_overrides: str):
        from server.main import create_app

        cfg = _make_config(
            self.tmp_path,
            RUN_MODE=run_mode,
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
    def _csrf_headers(client: TestClient) -> dict[str, str]:
        csrf = client.cookies.get("lky_csrf")
        if not csrf:
            client.get("/api/public/info")
            csrf = client.cookies.get("lky_csrf")
        assert csrf, "lky_csrf cookie should be seeded on GET"
        return {"X-CSRF-Token": csrf}

    def _admin_login_and_bootstrap(self, client: TestClient, cfg: ServerConfig) -> str:
        headers = self._csrf_headers(client)
        r_login = client.post(
            "/api/admin/login",
            json={"token": cfg.admin_token},
            headers=headers,
        )
        self.assertEqual(r_login.status_code, 200, r_login.text)
        # 配置应用密钥
        r_sec = client.put(
            "/api/admin/secrets/manual",
            json={
                "nativeAppKey": "100000001",
                "nativeAppSecret": "Task7MockAppSecret_32Chars_Keep0",
                "nativeAppCode": "Task7NativeCode_001",
                "loginAppCode": "Task7LoginCode_002",
            },
            headers=headers,
        )
        self.assertEqual(r_sec.status_code, 200, r_sec.text)
        r_inv = client.post(
            "/api/admin/invites",
            json={"code": "INV_TASK7_01", "note": "e2e", "max_uses": 5},
            headers=headers,
        )
        self.assertEqual(r_inv.status_code, 200, r_inv.text)
        return "INV_TASK7_01"

    def _register_sms_user(
        self,
        client: TestClient,
        *,
        mobile: str,
        invite_code: str,
        password: str = "UserPass_2026!",
    ) -> dict:
        from server.legal import LEGAL_VERSION

        headers = self._csrf_headers(client)
        r_init = client.post(
            "/api/auth/geetest/init",
            json={
                "mobile": mobile,
                "mode": "register",
                "invite_code": invite_code,
                "legal_accepted": True,
                "legal_version": LEGAL_VERSION,
            },
            headers=headers,
        )
        self.assertEqual(r_init.status_code, 200, r_init.text)
        sid = r_init.json()["geetest_session_id"]

        r_send = client.post(
            "/api/auth/sms/send",
            json={
                "geetest_session_id": sid,
                "mobile": mobile,
                "lot_number": "lot-7",
                "captcha_output": "out-7",
                "pass_token": "pass-7",
                "gen_time": "1700000000",
            },
            headers=headers,
        )
        self.assertEqual(r_send.status_code, 200, r_send.text)

        r_comp = client.post(
            "/api/auth/sms/complete",
            json={
                "geetest_session_id": sid,
                "mobile": mobile,
                "verification_code": "123456",
                "password": password,
                "schedule_window": "early_morning",
                "do_share": True,
                "energy_delay_sec": 0,
            },
            headers=headers,
        )
        self.assertEqual(r_comp.status_code, 200, r_comp.text)
        return r_comp.json()

    def test_lazy_import_has_zero_side_effects(self) -> None:
        """导入 server.main 不应触发环境变量校验或建库副作用。"""
        import server.main as main_mod

        self.assertTrue(callable(main_mod.create_app))
        self.assertNotIn("app", main_mod.__dict__)

    def test_public_info_health_and_security_headers(self) -> None:
        """场景 1：/、/admin、/api/public/info、/api/health 返回 200 且带完整安全响应头。"""
        _, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            for path in ("/", "/admin", "/api/public/info", "/api/health"):
                resp = client.get(path)
                self.assertEqual(resp.status_code, 200, f"{path}: {resp.text}")
                self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertEqual(resp.headers.get("X-Frame-Options"), "DENY")
                self.assertEqual(resp.headers.get("Referrer-Policy"), "no-referrer")
                csp = resp.headers.get("Content-Security-Policy", "")
                self.assertIn("https://captcha4.geely.com", csp)
                self.assertIn("https://static.geetest.com", csp)
                self.assertIn("https://gcaptcha4.geetest.com", csp)
                self.assertIn("https://*.lynkco.com", csp)
                self.assertNotIn("'unsafe-inline'", csp.split("script-src", 1)[-1].split(";", 1)[0])

            index_html = client.get("/").text
            self.assertIn('id="captcha-box"', index_html)
            app_js = client.get("/static/app.js").text
            self.assertIn("initGeetest", app_js)
            self.assertIn("apiServers", app_js)
            self.assertIn("showBox", app_js)
            styles_css = client.get("/static/styles.css").text
            self.assertIn(
                ".field:has(:is(input, select, textarea):is(:user-invalid, .user-invalid-fallback)) .error-msg",
                styles_css,
            )

            info = client.get("/api/public/info").json()
            self.assertEqual(info["run_mode"], "public")
            self.assertTrue(info["require_invite_code"])
            self.assertEqual(info["max_accounts"], 3)
            self.assertEqual(info["remaining_slots"], 3)
            self.assertFalse(info["allow_custom_time"])
            self.assertEqual(info["manual_cooldown_sec"], 180)
            self.assertEqual(info["manual_daily_limit"], 5)
            self.assertIn("version", info["legal"])
            self.assertEqual(len(info["legal"]["sections"]), 4)

            for static_path in ("/static/styles.css", "/static/app.js", "/static/admin.js"):
                s_resp = client.get(static_path)
                self.assertEqual(s_resp.status_code, 200, static_path)
                self.assertEqual(s_resp.headers.get("X-Content-Type-Options"), "nosniff")
                self.assertNotIn("innerHTML", s_resp.text)

            health = client.get("/api/health").json()
            self.assertTrue(health["ok"])
            self.assertTrue(client.cookies.get("lky_csrf"))

    def test_csrf_enforced_on_mutating_endpoints(self) -> None:
        """场景 2：缺失/不匹配 X-CSRF-Token 或非法 Origin 时所有变更接口均拦截 403。"""
        cfg, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            # 1. 未拿 CSRF Token 直接 POST login -> 403
            r_no_csrf = client.post("/api/admin/login", json={"token": cfg.admin_token})
            self.assertEqual(r_no_csrf.status_code, 403)

            # 2. 拿到 lky_csrf 后，错头 / 错 Origin 仍拦截 403
            headers = self._csrf_headers(client)
            r_bad_hdr = client.post(
                "/api/admin/login",
                json={"token": cfg.admin_token},
                headers={"X-CSRF-Token": "tampered.token"},
            )
            self.assertEqual(r_bad_hdr.status_code, 403)

            r_bad_origin = client.post(
                "/api/admin/login",
                json={"token": cfg.admin_token},
                headers={**headers, "Origin": "https://evil.example.net"},
            )
            self.assertEqual(r_bad_origin.status_code, 403)

            # 3. 登录后对 /api/account/run-now 与 /api/admin/settings 缺 CSRF 同样 403
            invite = self._admin_login_and_bootstrap(client, cfg)
            self._register_sms_user(client, mobile="13800138001", invite_code=invite)

            r_run_no_csrf = client.post("/api/account/run-now")
            self.assertEqual(r_run_no_csrf.status_code, 403)
            r_adm_no_csrf = client.put("/api/admin/settings", json={"announcement": "hi"})
            self.assertEqual(r_adm_no_csrf.status_code, 403)

    def test_admin_bootstrap_secrets_invites_and_zero_plaintext_guarantee(self) -> None:
        """场景 3：CDN 刷新 + 邀请码 + 用户注册与配置 Bark 后，/admin 全接口零明文泄露。"""
        cfg, app = self._build_app()
        mobile = "13912345678"
        bark_key = "AdminTestBarkKey_Secret99"
        cdn_secret = "CdnExtractedSecret_Task7_XYZ_01"

        with TestClient(app, base_url="https://lynkco.example.com") as client:
            headers = self._csrf_headers(client)
            self.assertEqual(
                client.post("/api/admin/login", json={"token": cfg.admin_token}, headers=headers).status_code,
                200,
            )

            with patch(
                "server.services.app_secrets.fetch_app_secrets_from_official_apk",
                return_value={
                    "nativeAppKey": "200000002",
                    "nativeAppSecret": cdn_secret,
                    "apkVersion": "4.3.3",
                    "downloadedBytes": 131072,
                    "totalApkBytes": 347000000,
                    "matchedOffset": 0x1130,
                },
            ):
                r_cdn = client.post("/api/admin/secrets/refresh-cdn", headers=headers)
                self.assertEqual(r_cdn.status_code, 200, r_cdn.text)
                self.assertTrue(r_cdn.json()["configured"])
                self.assertNotIn(cdn_secret, r_cdn.text)

            r_inv = client.post(
                "/api/admin/invites",
                json={"note": "zero-plaintext", "max_uses": 2},
                headers=headers,
            )
            self.assertEqual(r_inv.status_code, 200, r_inv.text)
            invite_code = r_inv.json()["code"]

            # 车友注册并绑定 Bark
            self._register_sms_user(client, mobile=mobile, invite_code=invite_code)
            r_set = client.put(
                "/api/account/settings",
                json={"bark_key": bark_key},
                headers=headers,
            )
            self.assertEqual(r_set.status_code, 200, r_set.text)

            # 管理员查询总览与账号列表：绝不能出现手机号、token、refreshToken、barkKey 或 appSecret
            r_ov = client.get("/api/admin/overview")
            self.assertEqual(r_ov.status_code, 200, r_ov.text)
            r_accts = client.get("/api/admin/accounts")
            self.assertEqual(r_accts.status_code, 200, r_accts.text)

            combined = r_ov.text + "\n" + r_accts.text + "\n" + r_cdn.text
            for forbidden in (mobile, bark_key, cdn_secret, "SMS_AT_", "SMS_RT_", "bearer"):
                self.assertNotIn(forbidden, combined)

            acct_item = r_accts.json()["accounts"][0]
            self.assertEqual(acct_item["display_label"], "139****5678")
            self.assertIn("assigned_time", acct_item)
            for forbidden_field in (
                "token_enc",
                "refresh_token_enc",
                "device_id_enc",
                "notify_config_enc",
                "password_hash",
                "login_id_hash",
            ):
                self.assertNotIn(forbidden_field, acct_item)

    def test_public_mode_full_user_lifecycle_and_hard_destroy(self) -> None:
        """场景 4：合规拦截 -> 邀请码拦截 -> 滑块短信注册 -> 设置留空保密 -> 测试推送 -> 查状态 -> 立即执行(含冷却) -> 导出 -> 销毁释放名额。"""
        from server.legal import LEGAL_VERSION

        cfg, app = self._build_app(MAX_ACCOUNTS="1")
        mobile = "13700137000"
        bark_key = "LifecycleBarkKey_8888"

        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            headers = self._csrf_headers(client)

            # 未勾选合规拒绝初始化
            r_no_legal = client.post(
                "/api/auth/geetest/init",
                json={
                    "mobile": mobile,
                    "mode": "register",
                    "invite_code": invite,
                    "legal_accepted": False,
                    "legal_version": LEGAL_VERSION,
                },
                headers=headers,
            )
            self.assertEqual(r_no_legal.status_code, 400)

            # 无效邀请码拒绝
            r_bad_inv = client.post(
                "/api/auth/geetest/init",
                json={
                    "mobile": mobile,
                    "mode": "register",
                    "invite_code": "WRONG_CODE",
                    "legal_accepted": True,
                    "legal_version": LEGAL_VERSION,
                },
                headers=headers,
            )
            self.assertEqual(r_bad_inv.status_code, 403)

            # 完整短信注册
            self._register_sms_user(client, mobile=mobile, invite_code=invite, password="UserPass_123!")

            # 验证个人仪表盘（名额已满）
            me = client.get("/api/account/me").json()
            self.assertEqual(me["display_label"], "137****7000")
            self.assertFalse(me["legal_reconsent_required"])
            self.assertEqual(client.get("/api/public/info").json()["remaining_slots"], 0)

            # 写入 Bark Key 后再留空更新 do_share=False，确认 Bark 密文未丢失
            self.assertEqual(
                client.put("/api/account/settings", json={"bark_key": bark_key}, headers=headers).status_code,
                200,
            )
            r_upd = client.put(
                "/api/account/settings",
                json={"do_share": False, "schedule_window": "morning"},
                headers=headers,
            )
            self.assertEqual(r_upd.status_code, 200)
            self.assertTrue(r_upd.json()["notify_channels"]["bark"])
            self.assertFalse(r_upd.json()["do_share"])
            self.assertEqual(r_upd.json()["schedule_window"], "morning")

            # 测试推送
            r_test_notify = client.post("/api/account/test-notify", headers=headers)
            self.assertEqual(r_test_notify.status_code, 200, r_test_notify.text)
            self.assertTrue(r_test_notify.json()["any_sent"])

            # 只读查状态
            r_status = client.post("/api/account/status-check", headers=headers)
            self.assertEqual(r_status.status_code, 200, r_status.text)
            self.assertEqual(r_status.json()["point"], "320")

            # 立即执行成功，第 2 次立刻触发 180s 冷却拦截 429
            r_run1 = client.post("/api/account/run-now", headers=headers)
            self.assertEqual(r_run1.status_code, 200, r_run1.text)
            self.assertTrue(r_run1.json()["sign_ok"])

            r_run2 = client.post("/api/account/run-now", headers=headers)
            self.assertEqual(r_run2.status_code, 429)

            # 清今日锁 + 运行日志可见
            self.assertEqual(
                client.post("/api/account/clear-today-lock", headers=headers).status_code,
                200,
            )
            logs = client.get("/api/account/logs").json()["logs"]
            self.assertGreaterEqual(len(logs), 1)

            # 二次验密导出迁移 JSON（含自有凭据与 Bark，绝不含 system_secrets）
            self.assertEqual(
                client.post(
                    "/api/account/export-migration",
                    json={"password": "WrongPassword_9"},
                    headers=headers,
                ).status_code,
                401,
            )
            r_exp = client.post(
                "/api/account/export-migration",
                json={"password": "UserPass_123!"},
                headers=headers,
            )
            self.assertEqual(r_exp.status_code, 200, r_exp.text)
            exported = r_exp.json()
            self.assertEqual(exported["barkKey"], bark_key)
            for secret_k in ("nativeAppKey", "nativeAppSecret", "nativeAppCode", "loginAppCode"):
                self.assertNotIn(secret_k, exported)
            self.assertNotIn("Task7MockAppSecret_32Chars_Keep0", r_exp.text)

            # 一键物理销毁：销毁后 Cookie 立即失效且名额恢复为 1
            r_del = client.request(
                "DELETE",
                "/api/account/me",
                json={"password": "UserPass_123!"},
                headers=headers,
            )
            self.assertEqual(r_del.status_code, 200, r_del.text)
            self.assertEqual(client.get("/api/account/me").status_code, 401)
            self.assertEqual(client.get("/api/public/info").json()["remaining_slots"], 1)

    def test_legal_version_upgrade_blocks_dashboard_actions_until_reaccepted(self) -> None:
        """场景 5：合规版本落后时 /me 返回需重签，其余操作 403，/legal/accept 与 DELETE 放行。"""
        from server.legal import LEGAL_VERSION

        cfg, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            reg = self._register_sms_user(client, mobile="13600136000", invite_code=invite)
            acc_id = reg["account_id"]

            # 降级数据库中的合规版本号模拟条款更新
            with app.state.db.transaction() as conn:
                conn.execute(
                    "UPDATE accounts SET legal_accepted_version = '2025-01-01-v0' WHERE id = ?",
                    (acc_id,),
                )

            me = client.get("/api/account/me")
            self.assertEqual(me.status_code, 200)
            self.assertTrue(me.json()["legal_reconsent_required"])

            headers = self._csrf_headers(client)
            r_run = client.post("/api/account/run-now", headers=headers)
            self.assertEqual(r_run.status_code, 403)
            self.assertEqual(r_run.json()["code"], "legal_reconsent_required")

            r_upd = client.put("/api/account/settings", json={"do_share": False}, headers=headers)
            self.assertEqual(r_upd.status_code, 403)
            self.assertEqual(r_upd.json()["code"], "legal_reconsent_required")

            # 重新签署后立即解锁
            r_acc = client.post(
                "/api/account/legal/accept",
                json={"legal_version": LEGAL_VERSION, "accepted": True},
                headers=headers,
            )
            self.assertEqual(r_acc.status_code, 200, r_acc.text)
            self.assertFalse(r_acc.json()["legal_reconsent_required"])
            self.assertEqual(client.post("/api/account/run-now", headers=headers).status_code, 200)

            # 再验证未签新版时 DELETE /api/account/me 仍允许自助销毁
            with app.state.db.transaction() as conn:
                conn.execute(
                    "UPDATE accounts SET legal_accepted_version = '2025-01-01-v0' WHERE id = ?",
                    (acc_id,),
                )
            r_del = client.request(
                "DELETE",
                "/api/account/me",
                json={"password": "UserPass_2026!"},
                headers=headers,
            )
            self.assertEqual(r_del.status_code, 200, r_del.text)

    def test_stale_token_version_cookie_rejected_after_password_change(self) -> None:
        """场景 6：修改密码后旧 lky_user_session Cookie 立即 401，新 Cookie 正常。"""
        cfg, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            self._register_sms_user(client, mobile="13500135000", invite_code=invite, password="OldPass_2026!")

            old_cookie = client.cookies.get("lky_user_session")
            self.assertTrue(old_cookie)
            headers = self._csrf_headers(client)

            r_pw = client.put(
                "/api/account/password",
                json={"old_password": "OldPass_2026!", "new_password": "NewPass_2027!"},
                headers=headers,
            )
            self.assertEqual(r_pw.status_code, 200, r_pw.text)
            new_cookie = client.cookies.get("lky_user_session")
            self.assertTrue(new_cookie)
            self.assertNotEqual(new_cookie, old_cookie)

            # 新 Cookie 有效
            self.assertEqual(client.get("/api/account/me").status_code, 200)

            # 重放旧 Cookie 必须立即 401
            with TestClient(app, base_url="https://lynkco.example.com") as stale_client:
                stale_client.cookies.set("lky_user_session", old_cookie)
                r_stale = stale_client.get("/api/account/me")
                self.assertEqual(r_stale.status_code, 401)

    def test_admin_circuit_breaker_resume_and_account_disable(self) -> None:
        """场景 7：熔断暂停状态管理员可一键恢复（清空原因+重置熔断器），并支持禁用与删除账号。"""
        cfg, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            reg = self._register_sms_user(client, mobile="13400134000", invite_code=invite)
            acc_id = reg["account_id"]

            # 模拟触发全局熔断
            app.state.db.set_setting("scheduler_paused", "1")
            app.state.db.set_setting("scheduler_pause_reason", "全局熔断：连续 3 个账号网关异常")
            app.state.scheduler._consecutive_gateway_accounts.extend(["a1", "a2", "a3"])

            headers = self._csrf_headers(client)
            r_resume = client.put(
                "/api/admin/settings",
                json={"scheduler_paused": False, "announcement": "已恢复服务"},
                headers=headers,
            )
            self.assertEqual(r_resume.status_code, 200, r_resume.text)
            ov = client.get("/api/admin/overview").json()
            self.assertFalse(ov["scheduler"]["paused"])
            self.assertEqual(ov["scheduler"]["pause_reason"], "")
            self.assertEqual(ov["settings"]["announcement"], "已恢复服务")
            self.assertEqual(app.state.scheduler._consecutive_gateway_accounts, [])

            # 禁用账号 -> 手动 run-now 被 409 拒绝；再物理删除
            r_dis = client.patch(
                f"/api/admin/accounts/{acc_id}",
                json={"status": "disabled_by_admin"},
                headers=headers,
            )
            self.assertEqual(r_dis.status_code, 200, r_dis.text)
            self.assertEqual(r_dis.json()["status"], "disabled_by_admin")
            self.assertEqual(client.post("/api/account/run-now", headers=headers).status_code, 409)

            r_del = client.request("DELETE", f"/api/admin/accounts/{acc_id}", headers=headers)
            self.assertEqual(r_del.status_code, 200, r_del.text)
            self.assertEqual(len(client.get("/api/admin/accounts").json()["accounts"]), 0)

    def test_malformed_json_and_ssrf_webhook_return_clean_4xx(self) -> None:
        """场景 8：畸形迁移 JSON 与 SSRF Webhook 返回干净 4xx 且不泄露敏感原文。"""
        cfg, app = self._build_app()
        leaked_marker = "SECRET_SHOULD_NOT_ECHO_BACK_999"
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            headers = self._csrf_headers(client)

            r_bad_json = client.post(
                "/api/auth/import-json",
                json={
                    "username": "bad_json_u1",
                    "password": "ValidPassword_1",
                    "raw_json": f'{{"refreshToken":"{leaked_marker}", broken',
                    "invite_code": invite,
                    "legal_accepted": True,
                    "legal_version": "2026-12-17-v1",
                },
                headers=headers,
            )
            self.assertEqual(r_bad_json.status_code, 400)
            self.assertNotIn(leaked_marker, r_bad_json.text)

            # 注册后测试 SSRF Webhook 返回 422（干净 JSON，非 500）
            self._register_sms_user(client, mobile="13300133000", invite_code=invite)
            r_ssrf = client.put(
                "/api/account/settings",
                json={"feishu_webhook": "http://127.0.0.1:9999/hook"},
                headers=headers,
            )
            self.assertIn(r_ssrf.status_code, (400, 422))
            self.assertIn("code", r_ssrf.json())

    def test_password_login_logout_import_json_and_rebind(self) -> None:
        """补充：JSON 导入、登出、密码登录、重新绑定与 Cookie 安全属性。"""
        from server.legal import LEGAL_VERSION

        cfg, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            headers = self._csrf_headers(client)

            r_imp = client.post(
                "/api/auth/import-json",
                json={
                    "username": "json_user_7",
                    "password": "JsonUserPass_1",
                    "raw_json": json.dumps({"refreshToken": "RT_INIT_0001", "deviceId": "DEV_0001"}),
                    "invite_code": invite,
                    "legal_accepted": True,
                    "legal_version": LEGAL_VERSION,
                    "schedule_window": "noon",
                },
                headers=headers,
            )
            self.assertEqual(r_imp.status_code, 200, r_imp.text)
            set_cookie_hdr = "; ".join(r_imp.headers.get_list("set-cookie")).lower()
            self.assertIn("lky_user_session=", set_cookie_hdr)
            self.assertIn("httponly", set_cookie_hdr)
            self.assertIn("samesite=lax", set_cookie_hdr)
            self.assertIn("secure", set_cookie_hdr)

            # 登出后访问 /api/account/me 返回 401
            self.assertEqual(client.post("/api/auth/logout", headers=headers).status_code, 200)
            self.assertEqual(client.get("/api/account/me").status_code, 401)

            # 使用用户名 + 密码重新登录，然后 rebind-json（同 UID_RT_0001）
            r_login = client.post(
                "/api/auth/login",
                json={"identifier": "json_user_7", "password": "JsonUserPass_1"},
                headers=headers,
            )
            self.assertEqual(r_login.status_code, 200, r_login.text)
            r_rebind = client.post(
                "/api/account/rebind-json",
                json={"raw_json": json.dumps({"refreshToken": "RT_NEW_0001", "deviceId": "DEV_0001"})},
                headers=headers,
            )
            self.assertEqual(r_rebind.status_code, 200, r_rebind.text)

    def test_admin_lockout_invites_crud_and_self_hosted_settings(self) -> None:
        """补充：管理员 5 次错令牌锁定、邀请码 CRUD 与双模式 invite 开关边界。"""
        cfg, app = self._build_app(run_mode="public")
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            headers = self._csrf_headers(client)
            # 不同 X-Real-IP 测试代理头解析与管理员 5 次错密锁定
            proxy_headers = {**headers, "X-Real-IP": "203.0.113.77"}
            for _ in range(4):
                self.clock.advance(1)
                r_bad = client.post("/api/admin/login", json={"token": "wrong"}, headers=proxy_headers)
                self.assertEqual(r_bad.status_code, 401)
            self.clock.advance(1)
            r_lock = client.post("/api/admin/login", json={"token": "wrong"}, headers=proxy_headers)
            self.assertEqual(r_lock.status_code, 429)
            self.assertTrue(r_lock.headers.get("Retry-After"))

            # 从另一 IP 登录成功，检验 public 拒绝关闭邀请码及邀请码 CRUD
            other_ip_headers = {**headers, "X-Real-IP": "203.0.113.88"}
            self.assertEqual(
                client.post(
                    "/api/admin/login",
                    json={"token": cfg.admin_token},
                    headers=other_ip_headers,
                ).status_code,
                200,
            )
            self.assertEqual(
                client.put(
                    "/api/admin/settings",
                    json={"require_invite_code": False},
                    headers=other_ip_headers,
                ).status_code,
                400,
            )

            created = client.post(
                "/api/admin/invites",
                json={"note": "crud", "max_uses": 2, "expires_in_days": 7},
                headers=other_ip_headers,
            ).json()
            inv_id = created["id"]
            self.assertEqual(len(client.get("/api/admin/invites").json()["invites"]), 1)
            patched = client.patch(
                f"/api/admin/invites/{inv_id}",
                json={"enabled": False, "max_uses": 5},
                headers=other_ip_headers,
            ).json()
            self.assertFalse(patched["enabled"])
            self.assertEqual(patched["max_uses"], 5)
            self.assertEqual(
                client.request("DELETE", f"/api/admin/invites/{inv_id}", headers=other_ip_headers).status_code,
                200,
            )
            self.assertEqual(client.post("/api/admin/logout", headers=other_ip_headers).status_code, 200)
            self.assertEqual(client.get("/api/admin/overview").status_code, 401)

        # 验证 self_hosted 模式允许关闭邀请码并支持 custom_hhmm
        sh_dir = self.tmp_path / "self_hosted"
        sh_cfg = _make_config(sh_dir, RUN_MODE="self_hosted", COOKIE_SECURE="false")
        from server.main import create_app

        sh_app = create_app(
            sh_cfg,
            session_factory=lambda: self.gateway_session,
            clock=self.clock,
            start_scheduler=False,
        )
        with TestClient(sh_app) as sh_client:
            sh_headers = self._csrf_headers(sh_client)
            self.assertEqual(
                sh_client.post("/api/admin/login", json={"token": sh_cfg.admin_token}, headers=sh_headers).status_code,
                200,
            )
            r_sh = sh_client.put(
                "/api/admin/settings",
                json={"require_invite_code": False},
                headers=sh_headers,
            )
            self.assertEqual(r_sh.status_code, 200, r_sh.text)
            self.assertFalse(r_sh.json()["settings"]["require_invite_code"])
            pub = sh_client.get("/api/public/info").json()
            self.assertTrue(pub["allow_custom_time"])
            self.assertFalse(pub["require_invite_code"])

    def test_manual_daily_limit_in_public_mode(self) -> None:
        """补充：public 模式当日最多手动 run-now 5 次，第 6 次 429，跨北京时间自然日重置。"""
        cfg, app = self._build_app(run_mode="public", MANUAL_COOLDOWN_SEC="180", MANUAL_DAILY_LIMIT="5")
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            self._register_sms_user(client, mobile="13200132000", invite_code=invite)
            headers = self._csrf_headers(client)

            for idx in range(5):
                if idx > 0:
                    self.clock.advance(185)
                r = client.post("/api/account/run-now", headers=headers)
                self.assertEqual(r.status_code, 200, f"run {idx + 1}: {r.text}")

            self.clock.advance(185)
            r_6 = client.post("/api/account/run-now", headers=headers)
            self.assertEqual(r_6.status_code, 429)
            self.assertEqual(r_6.json()["code"], "manual_daily_limit_exceeded")

            # 跨自然日（+24 小时）后恢复
            self.clock.advance(86400)
            r_next_day = client.post("/api/account/run-now", headers=headers)
            self.assertEqual(r_next_day.status_code, 200, r_next_day.text)

    def test_unexpected_500_error_retains_security_headers_and_redacts(self) -> None:
        """未捕获异常返回脱敏 500 JSON 时仍必须保留完整安全响应头。"""
        _, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com", raise_server_exceptions=False) as client:
            headers = self._csrf_headers(client)
            with patch.object(
                app.state.auth_svc,
                "check_invite",
                side_effect=RuntimeError("unexpected_internal_secret_999"),
            ):
                resp = client.post(
                    "/api/auth/invite/check",
                    json={"code": "TEST_500"},
                    headers=headers,
                )
            self.assertEqual(resp.status_code, 500)
            self.assertEqual(resp.json()["code"], "internal_error")
            self.assertNotIn("unexpected_internal_secret_999", resp.text)
            self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
            self.assertEqual(resp.headers.get("X-Frame-Options"), "DENY")
            self.assertIn("https://*.lynkco.com", resp.headers.get("Content-Security-Policy", ""))
            self.assertEqual(resp.headers.get("Cache-Control"), "no-store")

    def test_admin_re_enable_account_clears_retry_after_ts(self) -> None:
        """管理员重新启用账号为 active 时必须清理残留 retry_after_ts。"""
        cfg, app = self._build_app()
        with TestClient(app, base_url="https://lynkco.example.com") as client:
            invite = self._admin_login_and_bootstrap(client, cfg)
            reg = self._register_sms_user(client, mobile="13100131000", invite_code=invite)
            acc_id = reg["account_id"]

            with app.state.db.transaction() as conn:
                conn.execute(
                    "UPDATE accounts SET status = 'disabled_by_admin', retry_after_ts = 1700000000 WHERE id = ?",
                    (acc_id,),
                )

            headers = self._csrf_headers(client)
            r_enable = client.patch(
                f"/api/admin/accounts/{acc_id}",
                json={"status": "active"},
                headers=headers,
            )
            self.assertEqual(r_enable.status_code, 200, r_enable.text)
            with app.state.db.connect() as conn:
                row = conn.execute(
                    "SELECT status, retry_after_ts FROM accounts WHERE id = ?", (acc_id,)
                ).fetchone()
                self.assertEqual(row["status"], "active")
                self.assertIsNone(row["retry_after_ts"])


if __name__ == "__main__":
    unittest.main()
