# -*- coding: utf-8 -*-
"""
领克登录态只读校验 + 平台内手动登出/重新登录领克 App 全链路离线单测：
1. 登录平台只读校验：正常在线 / 官方 App 顶下线（token + refresh 均失效）/ 过期缓存自动静默续期 / 上游 502 抖动不误判；
2. 平台手动登出领克 App：擦除密文、状态置 `lynkco_logged_out`、保留平台账号/通知/日志、调度器静默跳过、手动执行/查验/导出/暂停拦截 409；
3. 平台手动重新登录领克 App（短信滑块免密码免邀请码 & 迁移 JSON）：同 UID 恢复 `active`、跨号 409 拦截、极验会话归属隔离、公开/私有会话防串用；
4. 登录页 `lynkco_logged_out` 再次登录直返 `need_lynkco_login=True`（零外网请求）与静态资源安全校验。
"""
from __future__ import annotations

from datetime import datetime, timedelta
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import MagicMock

from fastapi.testclient import TestClient
import requests

from server.config import SHANGHAI_TZ, ServerConfig, load_server_config
from server.legal import LEGAL_VERSION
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
    if status_code >= 400:
        err = requests.HTTPError(f"HTTP {status_code}", response=resp)
        resp.raise_for_status.side_effect = err
    else:
        resp.raise_for_status.return_value = None
    return resp


def _make_config(tmp_path: Path, **overrides: str) -> ServerConfig:
    env = {
        "RUN_MODE": "public",
        "SERVER_MASTER_KEY": (bytes([0x66]) * 32).hex(),
        "SERVER_ADMIN_TOKEN": "AdminToken_LynkcoLifecycle_999",
        "SERVER_DATA_DIR": str(tmp_path / "data"),
        "MAX_ACCOUNTS": "5",
        "COOKIE_SECURE": "true",
        "MANUAL_COOLDOWN_SEC": "60",
        "MANUAL_DAILY_LIMIT": "5",
    }
    env.update(overrides)
    return load_server_config(env)


class _ControllableGateway:
    """可动态切换领克在线态 / 顶下线 / 网关 502 的离线 Mock 网关。"""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.seq = 0
        self.uid_map: dict[str, str] = {}
        self.day_info_mode = "ok"  # "ok" | "kicked" | "gateway_502" | "timeout"
        self.refresh_mode = "ok"  # "ok" | "kicked" | "gateway_502"
        self.day_info_calls = 0
        self.refresh_calls = 0
        self.bark_calls = 0
        self.kicked_tokens: set[str] = set()
        self.session = self._build_session()

    def _build_session(self) -> MagicMock:
        def fake_get(url: str, params=None, headers=None, timeout=None, **kwargs):
            if url.endswith("/auth/v1/security/config"):
                return _mock_resp(
                    {
                        "code": "success",
                        "data": {"captchaId": "cap-lc-001", "apiServer": "https://captcha4.geely.com"},
                    }
                )
            if url.endswith("/auth/login/refresh"):
                self.refresh_calls += 1
                rt = str((params or {}).get("refreshToken") or "")
                if self.refresh_mode == "gateway_502":
                    return _mock_resp({"code": "fail", "message": "502 Bad Gateway"}, status_code=502)
                if self.refresh_mode == "kicked" or rt.startswith("kicked"):
                    return _mock_resp({"code": "401", "message": "refreshToken expired or kicked out"})
                tok = f"bearerREFRESH_AT_{rt}"
                new_rt = f"ROTATED_{rt}"
                self.uid_map.setdefault(tok, f"9900{rt[-6:]}")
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
                uid = self.uid_map.get(tok, "9900000001")
                return _mock_resp({"code": "success", "data": {"id": uid}})
            if "/up/api/v1/user/sign/day/info" in url:
                self.day_info_calls += 1
                tok = str((headers or {}).get("token") or "")
                if self.day_info_mode == "timeout":
                    raise requests.Timeout("upstream gateway timeout")
                if self.day_info_mode == "gateway_502":
                    return _mock_resp({"code": "fail", "message": "gateway error"}, status_code=502)
                if self.day_info_mode == "kicked" or tok in self.kicked_tokens:
                    return _mock_resp({"code": "401", "message": "token invalid, please relogin"})
                return _mock_resp({"code": "success", "data": {"signStatus": 0}})
            if "/app/energy/myEnergy" in url:
                return _mock_resp({"code": "success", "data": {"point": "512"}})
            if "/up/api/v1/userReward/getContinueDaysAndSignCard" in url:
                return _mock_resp({"code": "success", "data": {"continueDays": 5, "signCardNumber": 1}})
            if "/app/energy/my/growth" in url:
                return _mock_resp(
                    {"code": "success", "data": {"accountLevelVo": {"name": "Lv4", "growth": "680"}}}
                )
            if "/up/api/v1/userReward/getTaskList" in url:
                return _mock_resp({"code": "success", "data": []})
            if "/app/explore/home-page/square/index2" in url:
                return _mock_resp(
                    {
                        "code": "success",
                        "data": {"records": [{"articleId": "1001", "contentType": "文章", "title": "测试帖"}]},
                    }
                )
            if "/app/v1/task/getShareCode" in url:
                return _mock_resp({"code": "success", "data": {"shareCode": "SC001"}})
            if "api.day.app" in url:
                self.bark_calls += 1
                return _mock_resp({"code": 200, "message": "success"})
            raise AssertionError(f"Unexpected GET {url}")

        def fake_post(url: str, params=None, data=None, json=None, headers=None, timeout=None, **kwargs):
            if url.endswith("/auth/v1/security/geeTestV4/validate"):
                return _mock_resp({"code": "success", "data": {"certifyId": "cert-lc-01"}})
            if url.endswith("/auth/login/sliding/sendSms"):
                return _mock_resp({"code": "success"})
            if url.endswith("/auth/login/mobileCodeLogin"):
                mobile = str((params or {}).get("mobile") or "")
                with self.lock:
                    self.seq += 1
                    seq = self.seq
                tok = f"bearerSMS_AT_{seq}_{mobile[-4:]}"
                rt = f"SMS_RT_{seq}_{mobile[-4:]}"
                self.uid_map[tok] = f"9900{mobile[-6:]}"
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
            if "/app/v1/task/share" in url:
                return _mock_resp({"code": "success", "success": True, "data": {"ok": True}})
            if "api.day.app" in url:
                self.bark_calls += 1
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


class TestLynkcoSessionLifecycle(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)
        self.clock = _FakeClock(datetime(2026, 12, 19, 10, 0, 0, tzinfo=SHANGHAI_TZ))
        self.gw = _ControllableGateway()

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def _build_app(self, **env_overrides: str):
        from server.main import create_app

        cfg = _make_config(self.tmp_path, **env_overrides)
        app = create_app(
            cfg,
            session_factory=lambda: self.gw.session,
            clock=self.clock,
            start_scheduler=False,
        )
        return cfg, app

    @staticmethod
    def _csrf(client: TestClient) -> dict[str, str]:
        token = client.cookies.get("lky_csrf")
        if not token:
            client.get("/api/public/info")
            token = client.cookies.get("lky_csrf")
        assert token
        return {"X-CSRF-Token": token}

    def _bootstrap_and_register(
        self,
        client: TestClient,
        cfg: ServerConfig,
        *,
        mobile: str = "13800138001",
        password: str = "UserPass_2026!",
    ) -> dict:
        headers = self._csrf(client)
        self.assertEqual(
            client.post("/api/admin/login", json={"token": cfg.admin_token}, headers=headers).status_code,
            200,
        )
        self.assertEqual(
            client.put(
                "/api/admin/secrets/manual",
                json={
                    "nativeAppKey": "100000001",
                    "nativeAppSecret": "LifecycleSecret_32Chars_Test0001",
                    "nativeAppCode": "LifecycleNative_001",
                    "loginAppCode": "LifecycleLogin_002",
                },
                headers=headers,
            ).status_code,
            200,
        )
        inv = client.post(
            "/api/admin/invites",
            json={"code": "INV_LC_001", "note": "lc", "max_uses": 5},
            headers=headers,
        )
        self.assertEqual(inv.status_code, 200, inv.text)

        r_init = client.post(
            "/api/auth/geetest/init",
            json={
                "mobile": mobile,
                "mode": "register",
                "invite_code": "INV_LC_001",
                "legal_accepted": True,
                "legal_version": LEGAL_VERSION,
            },
            headers=headers,
        )
        self.assertEqual(r_init.status_code, 200, r_init.text)
        sid = r_init.json()["geetest_session_id"]
        self.assertEqual(
            client.post(
                "/api/auth/sms/send",
                json={
                    "geetest_session_id": sid,
                    "mobile": mobile,
                    "lot_number": "lot-1",
                    "captcha_output": "out-1",
                    "pass_token": "pass-1",
                    "gen_time": "1700000000",
                },
                headers=headers,
            ).status_code,
            200,
        )
        r_comp = client.post(
            "/api/auth/sms/complete",
            json={
                "geetest_session_id": sid,
                "mobile": mobile,
                "verification_code": "123456",
                "password": password,
                "schedule_window": "early_morning",
                "energy_delay_sec": 0,
            },
            headers=headers,
        )
        self.assertEqual(r_comp.status_code, 200, r_comp.text)
        return r_comp.json()

    def test_login_readonly_probe_detects_official_app_kickout_and_handles_gateway_errors(self) -> None:
        """登录平台时只读校验领克登录态：正常放行、网关抖动不误判、官方 App 顶下线标 auth_invalid 并触发前端弹窗信号。"""
        cfg, app = self._build_app()
        mobile = "13800138011"
        password = "UserPass_2026!"

        with TestClient(app, base_url="https://lynkco.example.com") as client:
            reg = self._bootstrap_and_register(client, cfg, mobile=mobile, password=password)
            acc_id = reg["account_id"]
            headers = self._csrf(client)

            # 配置 Bark，确认登录只读探测绝不发 Bark 告警，也不写 run_logs
            self.assertEqual(
                client.put("/api/account/settings", json={"bark_key": "ProbeBarkKey_8888"}, headers=headers).status_code,
                200,
            )
            client.post("/api/auth/logout", headers=headers)

            # 1) 领克在线正常 -> 登录返回 need_lynkco_login=False, state='valid'
            r_ok = client.post(
                "/api/auth/login",
                json={"identifier": mobile, "password": password},
                headers=headers,
            )
            self.assertEqual(r_ok.status_code, 200, r_ok.text)
            body_ok = r_ok.json()
            self.assertFalse(body_ok["need_lynkco_login"])
            self.assertEqual(body_ok["lynkco_check"]["state"], "valid")
            self.assertEqual(body_ok["status"], "active")
            self.assertGreaterEqual(self.gw.day_info_calls, 1)

            # 2) 上游 502 / 超时抖动 -> 不得误判 auth_invalid，保留 active
            self.gw.day_info_mode = "timeout"
            client.post("/api/auth/logout", headers=headers)
            r_net = client.post(
                "/api/auth/login",
                json={"identifier": mobile, "password": password},
                headers=headers,
            )
            self.assertEqual(r_net.status_code, 200, r_net.text)
            body_net = r_net.json()
            self.assertFalse(body_net["need_lynkco_login"])
            self.assertEqual(body_net["lynkco_check"]["state"], "check_failed")
            self.assertEqual(body_net["status"], "active")

            # 3) 缓存 token 本地过期但 refreshToken 有效 -> 静默续期并校验通过
            self.gw.day_info_mode = "ok"
            self.gw.refresh_mode = "ok"
            with app.state.db.transaction() as conn:
                conn.execute(
                    "UPDATE accounts SET token_expire_at = 1000 WHERE id = ?",
                    (acc_id,),
                )
            client.post("/api/auth/logout", headers=headers)
            prev_refresh_calls = self.gw.refresh_calls
            r_ref = client.post(
                "/api/auth/login",
                json={"identifier": mobile, "password": password},
                headers=headers,
            )
            self.assertEqual(r_ref.status_code, 200, r_ref.text)
            body_ref = r_ref.json()
            self.assertFalse(body_ref["need_lynkco_login"])
            self.assertEqual(body_ref["lynkco_check"]["state"], "valid")
            self.assertTrue(body_ref["lynkco_check"]["token_refreshed"])
            self.assertEqual(self.gw.refresh_calls, prev_refresh_calls + 1)

            # 4) 模拟用户在手机官方领克 App 手动登录把云端顶下线（token & refreshToken 双双失效）
            self.gw.day_info_mode = "kicked"
            self.gw.refresh_mode = "kicked"
            client.post("/api/auth/logout", headers=headers)
            r_kick = client.post(
                "/api/auth/login",
                json={"identifier": mobile, "password": password},
                headers=headers,
            )
            self.assertEqual(r_kick.status_code, 200, r_kick.text)
            body_kick = r_kick.json()
            self.assertTrue(body_kick["need_lynkco_login"])
            self.assertEqual(body_kick["lynkco_check"]["state"], "auth_invalid")
            self.assertEqual(body_kick["status"], "auth_invalid")

            # 确认：只读校验绝不写 run_logs，绝不写 last_success_date，也不额外发 Bark 告警
            self.assertEqual(self.gw.bark_calls, 0)
            with app.state.db.connect() as conn:
                row = conn.execute(
                    "SELECT status, last_success_date FROM accounts WHERE id = ?",
                    (acc_id,),
                ).fetchone()
                log_cnt = conn.execute(
                    "SELECT COUNT(*) FROM run_logs WHERE account_id = ?",
                    (acc_id,),
                ).fetchone()[0]
            self.assertEqual(row["status"], "auth_invalid")
            self.assertIsNone(row["last_success_date"])
            self.assertEqual(log_cnt, 0)

    def test_manual_lynkco_logout_and_sms_relogin_lifecycle(self) -> None:
        """平台内手动登出领克 App + 调度跳过 + 免密码免邀请码短信重登领克 + 跨号防护。"""
        cfg, app = self._build_app()
        mobile = "13800138022"
        other_mobile = "13800138099"
        password = "UserPass_2026!"
        bark_key = "KeepMyBarkKey_7777"

        with TestClient(app, base_url="https://lynkco.example.com") as client:
            reg = self._bootstrap_and_register(client, cfg, mobile=mobile, password=password)
            acc_id = reg["account_id"]
            headers = self._csrf(client)

            # 绑定 Bark，确认手动登出/重登领克期间通知配置与 token_version 均不受损
            self.assertEqual(
                client.put("/api/account/settings", json={"bark_key": bark_key}, headers=headers).status_code,
                200,
            )
            cookie_before = client.cookies.get("lky_user_session")

            # 1) 手动登出领克 App
            r_out = client.post("/api/account/lynkco/logout", headers=headers)
            self.assertEqual(r_out.status_code, 200, r_out.text)
            out_acc = r_out.json()["account"]
            self.assertEqual(out_acc["status"], "lynkco_logged_out")
            self.assertFalse(out_acc["lynkco_connected"])
            self.assertTrue(out_acc["lynkco_logged_out"])
            self.assertTrue(out_acc["notify_channels"]["bark"])

            # 数据库领克密文已清空，平台密码与 Bark 密文保留
            with app.state.db.connect() as conn:
                row = conn.execute(
                    """
                    SELECT status, token_enc, refresh_token_enc, device_id_enc,
                           token_expire_at, refresh_expire_at, notify_config_enc, token_version
                    FROM accounts WHERE id = ?
                    """,
                    (acc_id,),
                ).fetchone()
            self.assertEqual(row["status"], "lynkco_logged_out")
            self.assertEqual(row["token_enc"], "")
            self.assertEqual(row["refresh_token_enc"], "")
            self.assertEqual(row["device_id_enc"], "")
            self.assertIsNone(row["token_expire_at"])
            self.assertIsNone(row["refresh_expire_at"])
            self.assertTrue(row["notify_config_enc"])
            self.assertEqual(row["token_version"], 1)

            # 平台会话仍有效，而手动执行 / 只读检查 / 导出 / 暂停切换均返回 409
            self.assertEqual(client.get("/api/account/me").status_code, 200)
            self.assertEqual(client.post("/api/account/run-now", headers=headers).status_code, 409)
            self.assertEqual(client.post("/api/account/status-check", headers=headers).status_code, 409)
            self.assertEqual(
                client.put("/api/account/settings", json={"paused": False}, headers=headers).status_code,
                409,
            )
            self.assertEqual(
                client.post(
                    "/api/account/export-migration",
                    json={"password": password},
                    headers=headers,
                ).status_code,
                409,
            )

            # 管理员概览统计包含 lynkco_logged_out
            ov = client.get("/api/admin/overview").json()
            self.assertEqual(ov["stats"]["lynkco_logged_out"], 1)

            # 登出平台后再登录平台：应零外网直返 need_lynkco_login=True（state='logged_out'）
            client.post("/api/auth/logout", headers=headers)
            day_calls_before = self.gw.day_info_calls
            r_login = client.post(
                "/api/auth/login",
                json={"identifier": mobile, "password": password},
                headers=headers,
            )
            self.assertEqual(r_login.status_code, 200, r_login.text)
            self.assertTrue(r_login.json()["need_lynkco_login"])
            self.assertEqual(r_login.json()["lynkco_check"]["state"], "logged_out")
            self.assertEqual(self.gw.day_info_calls, day_calls_before)

            # 2) 尝试用另一个手机号（不同领克 UID）重新登录领克 -> 必须 409 禁止跨号覆盖
            self.clock.advance(70)
            r_init_bad = client.post(
                "/api/account/lynkco/geetest/init",
                json={"mobile": other_mobile},
                headers=headers,
            )
            self.assertEqual(r_init_bad.status_code, 200, r_init_bad.text)
            bad_sid = r_init_bad.json()["geetest_session_id"]

            # 公开 /api/auth/sms/send 不得消费已登录账号专属的 relogin 极验会话
            r_cross_pub = client.post(
                "/api/auth/sms/send",
                json={
                    "geetest_session_id": bad_sid,
                    "mobile": other_mobile,
                    "lot_number": "l1",
                    "captcha_output": "o1",
                    "pass_token": "p1",
                    "gen_time": "1700000001",
                },
                headers=headers,
            )
            self.assertEqual(r_cross_pub.status_code, 400)

            self.assertEqual(
                client.post(
                    "/api/account/lynkco/sms/send",
                    json={
                        "geetest_session_id": bad_sid,
                        "mobile": other_mobile,
                        "lot_number": "l1",
                        "captcha_output": "o1",
                        "pass_token": "p1",
                        "gen_time": "1700000001",
                    },
                    headers=headers,
                ).status_code,
                200,
            )
            r_comp_bad = client.post(
                "/api/account/lynkco/sms/complete",
                json={
                    "geetest_session_id": bad_sid,
                    "mobile": other_mobile,
                    "verification_code": "123456",
                },
                headers=headers,
            )
            self.assertEqual(r_comp_bad.status_code, 409)
            self.assertEqual(r_comp_bad.json()["code"], "lynkco_account_mismatch")

            # 3) 使用原绑定手机号免密码免邀请码重新登录领克 App -> 恢复 active 且保留 Bark 与原 Cookie 版本
            self.clock.advance(70)
            r_init_ok = client.post(
                "/api/account/lynkco/geetest/init",
                json={"mobile": mobile},
                headers=headers,
            )
            self.assertEqual(r_init_ok.status_code, 200, r_init_ok.text)
            ok_sid = r_init_ok.json()["geetest_session_id"]
            self.assertEqual(
                client.post(
                    "/api/account/lynkco/sms/send",
                    json={
                        "geetest_session_id": ok_sid,
                        "mobile": mobile,
                        "lot_number": "l2",
                        "captcha_output": "o2",
                        "pass_token": "p2",
                        "gen_time": "1700000002",
                    },
                    headers=headers,
                ).status_code,
                200,
            )
            r_comp_ok = client.post(
                "/api/account/lynkco/sms/complete",
                json={
                    "geetest_session_id": ok_sid,
                    "mobile": mobile,
                    "verification_code": "654321",
                },
                headers=headers,
            )
            self.assertEqual(r_comp_ok.status_code, 200, r_comp_ok.text)
            res_acc = r_comp_ok.json()["account"]
            self.assertEqual(res_acc["status"], "active")
            self.assertTrue(res_acc["lynkco_connected"])
            self.assertFalse(res_acc["lynkco_logged_out"])
            self.assertTrue(res_acc["notify_channels"]["bark"])

            # 手动只读检测领克登录态接口正常返回 valid
            r_chk = client.post("/api/account/lynkco/check", headers=headers)
            self.assertEqual(r_chk.status_code, 200, r_chk.text)
            self.assertEqual(r_chk.json()["lynkco_check"]["state"], "valid")
            self.assertFalse(r_chk.json()["lynkco_check"]["need_lynkco_login"])

            # 校验原 token_version 未变更（旧登录态未受破坏）
            with app.state.db.connect() as conn:
                tv = conn.execute("SELECT token_version FROM accounts WHERE id = ?", (acc_id,)).fetchone()[0]
            self.assertEqual(tv, 1)
            self.assertTrue(cookie_before)

    def test_manual_lynkco_rebind_json_and_admin_restore_logged_out_account(self) -> None:
        """手动登出领克后：管理员禁用再恢复保持 lynkco_logged_out；通过 /lynkco/rebind-json 可恢复 active。"""
        cfg, app = self._build_app()
        mobile = "13800138033"
        password = "UserPass_2026!"

        with TestClient(app, base_url="https://lynkco.example.com") as client:
            reg = self._bootstrap_and_register(client, cfg, mobile=mobile, password=password)
            acc_id = reg["account_id"]
            headers = self._csrf(client)

            # 手动登出领克
            self.assertEqual(client.post("/api/account/lynkco/logout", headers=headers).status_code, 200)

            # 管理员禁用再恢复：因无领克凭据，必须恢复为 lynkco_logged_out 而非 active
            self.assertEqual(
                client.patch(
                    f"/api/admin/accounts/{acc_id}",
                    json={"status": "disabled_by_admin"},
                    headers=headers,
                ).status_code,
                200,
            )
            r_rest = client.patch(
                f"/api/admin/accounts/{acc_id}",
                json={"status": "active"},
                headers=headers,
            )
            self.assertEqual(r_rest.status_code, 200, r_rest.text)
            self.assertEqual(r_rest.json()["status"], "lynkco_logged_out")

            # 通过迁移 JSON 恢复同 UID 账号（尾号 138033 -> UID 9900138033）
            r_rebind = client.post(
                "/api/account/lynkco/rebind-json",
                json={"raw_json": json.dumps({"refreshToken": "RT_RESTORE_138033", "deviceId": "DEV_138033"})},
                headers=headers,
            )
            self.assertEqual(r_rebind.status_code, 200, r_rebind.text)
            self.assertEqual(r_rebind.json()["account"]["status"], "active")
            self.assertTrue(r_rebind.json()["account"]["lynkco_connected"])

            # 静态前端检查：零 innerHTML 且包含新弹窗与按钮 ID
            html = client.get("/").text
            self.assertIn('id="lynkco-auth-dialog"', html)
            self.assertIn('id="lynkco-logout-dialog"', html)
            self.assertIn('id="btn-lynkco-logout-hero"', html)
            self.assertIn('id="btn-lynkco-login-hero"', html)
            for js_path in ("/static/app.js", "/static/admin.js"):
                self.assertNotIn("innerHTML", client.get(js_path).text)


if __name__ == "__main__":
    unittest.main()
