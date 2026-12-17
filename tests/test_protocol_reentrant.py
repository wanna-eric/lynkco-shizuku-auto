# -*- coding: utf-8 -*-
"""
离线单元测试：src/lynkco/ 多账号可重入显式传参扩展（零全局环境污染）。
"""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import json
import os
import time
import unittest
from unittest import mock
from urllib.parse import quote

import requests

from src.lynkco import common, daily_tasks, login, notify, share, sign


def _mock_json_response(payload: dict, status_code: int = 200) -> mock.MagicMock:
    resp = mock.MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    resp.text = json.dumps(payload, ensure_ascii=False)
    resp.raise_for_status.return_value = None
    return resp


class TestProtocolReentrantLogin(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()

    def tearDown(self) -> None:
        common.clear_registered_secrets()

    def test_geetest_and_refresh_work_with_only_app_key_and_secret_no_env(self) -> None:
        secrets = {
            "nativeAppKey": "123456789",
            "nativeAppSecret": "A" * 32,
        }
        seen_calls: list[tuple[str, str, dict[str, str], dict | None]] = []

        def fake_get(url, params=None, headers=None, timeout=None, **kwargs):
            seen_calls.append(("GET", url, dict(headers or {}), params))
            if url.endswith(login.EP_SECURITY_CONFIG):
                return _mock_json_response(
                    {
                        "code": "success",
                        "data": {"captchaId": "cap-001", "apiServer": "https://captcha4.geely.com"},
                    }
                )
            if url.endswith(login.USER_INFO_PATH):
                return _mock_json_response({"code": "success", "data": {"id": 88990011}})
            if url.endswith(login.EP_REFRESH):
                return _mock_json_response(
                    {
                        "code": "success",
                        "data": {
                            "centerTokenDto": {
                                "token": "bearerNEW-AT-REENTRANT",
                                "refreshToken": "bearerNEW-RT-REENTRANT",
                                "expireAt": 9999999999000,
                                "refreshExpireAt": 9999999999999,
                            }
                        },
                    }
                )
            raise AssertionError(f"Unexpected GET URL: {url}")

        def fake_post(url, params=None, data=None, headers=None, timeout=None, **kwargs):
            seen_calls.append(("POST", url, dict(headers or {}), params))
            if url.endswith(login.EP_GEETEST_VALIDATE):
                return _mock_json_response({"code": "success", "data": {"certifyId": "cert-xyz"}})
            if url.endswith(login.EP_SEND_SMS):
                return _mock_json_response({"code": "success"})
            if url.endswith(login.EP_MOBILE_CODE_LOGIN):
                return _mock_json_response(
                    {
                        "code": "success",
                        "data": {
                            "centerTokenDto": {
                                "token": "bearerLOGIN-AT",
                                "refreshToken": "bearerLOGIN-RT",
                                "expireAt": 9999999999000,
                                "refreshExpireAt": 9999999999999,
                            }
                        },
                    }
                )
            raise AssertionError(f"Unexpected POST URL: {url}")

        sess = mock.MagicMock()
        sess.get.side_effect = fake_get
        sess.post.side_effect = fake_post

        with (
            mock.patch.dict(os.environ, {}, clear=True),
            mock.patch.object(
                common,
                "get_secret",
                side_effect=AssertionError("显式传入 secrets 时严禁调用 common.get_secret"),
            ),
            mock.patch.object(
                common,
                "load_state",
                side_effect=AssertionError("显式传入 secrets 时严禁读取 state.json"),
            ),
            mock.patch.object(
                common,
                "resolve_credentials",
                side_effect=AssertionError("显式传入 device_id/secrets 时严禁调用 resolve_credentials"),
            ),
        ):
            cfg = login.get_security_config("dev-reentrant-01", session=sess, secrets=secrets)
            self.assertEqual(cfg["data"]["captchaId"], "cap-001")

            val = login.validate_geetest(
                "dev-reentrant-01",
                "lot-1",
                "out-1",
                "pass-1",
                "1700000000",
                "mobileLoginSendsms",
                session=sess,
                secrets=secrets,
            )
            self.assertEqual(val["data"]["certifyId"], "cert-xyz")

            sms = login.send_login_sms(
                "dev-reentrant-01", "13800000000", "cert-xyz", session=sess, secrets=secrets
            )
            self.assertEqual(sms["code"], "success")

            logged = login.login_by_mobile_code(
                "dev-reentrant-01", "13800000000", "654321", session=sess, secrets=secrets
            )
            self.assertEqual(logged["token"], "bearerLOGIN-AT")
            self.assertEqual(logged["deviceId"], "dev-reentrant-01")

            user_info = login.get_user_info(
                "bearerLOGIN-AT", "dev-reentrant-01", session=sess, secrets=secrets
            )
            self.assertEqual(user_info["id"], "88990011")

            refreshed = login.refresh_token(
                "bearerLOGIN-RT", "dev-reentrant-01", session=sess, secrets=secrets
            )
            self.assertEqual(refreshed["token"], "bearerNEW-AT-REENTRANT")

        # 无 nativeAppCode 时 refresh_token 直接走 HMAC 签名，整条链路共 6 次请求
        self.assertEqual(len(seen_calls), 6)
        for method, url, headers, _params in seen_calls:
            self.assertEqual(headers["X-Ca-Key"], "123456789", f"{method} {url} missing X-Ca-Key")
            self.assertIn("x-ca-signature", headers)
            self.assertNotIn("x-ca-appcode", headers)
            self.assertEqual(headers["gl_dev_id"], "dev-reentrant-01")

        # 验证注册到全局脱敏表
        self.assertNotIn("A" * 32, common.redact_text("leak=" + "A" * 32))

    def test_explicit_secrets_case_compat_and_empty_secrets_never_falls_back(self) -> None:
        sess = mock.MagicMock()
        sess.get.return_value = _mock_json_response(
            {
                "code": "success",
                "data": {"captchaId": "cap-native"},
            }
        )

        # 环境变量存在干扰值，传 secrets={} 必须报错而非回退 env
        with mock.patch.dict(
            os.environ,
            {
                "LYNKCO_NATIVE_APP_KEY": "999999999",
                "LYNKCO_NATIVE_APP_SECRET": "ENV_TRAP_SECRET_123456",
                "LYNKCO_LOGIN_APP_CODE": "ENV_TRAP_LOGIN_CODE",
                "LYNKCO_NATIVE_APP_CODE": "ENV_TRAP_APP_CODE",
            },
            clear=True,
        ):
            with self.assertRaises(RuntimeError):
                login.get_security_config("dev-empty", session=sess, secrets={})
            with self.assertRaises(RuntimeError):
                login.refresh_token_by_appcode("bearerRT", "dev-empty", session=sess, secrets={"nativeAppKey": "123", "nativeAppSecret": "S" * 32})

            # 大写规格字段 + 显式 loginAppCode 走 native signature
            upper_secrets = {
                "NATIVE_APP_KEY": "777888999",
                "NATIVE_APP_SECRET": "Z" * 32,
                "LOGIN_APP_CODE": "EXPLICIT_LOGIN_CODE",
            }
            login.get_security_config("dev-upper", session=sess, secrets=upper_secrets)
            called_headers = sess.get.call_args.kwargs["headers"]
            self.assertEqual(called_headers["x-ca-key"], "777888999")
            self.assertEqual(called_headers["x-ca-appcode"], "EXPLICIT_LOGIN_CODE")

            # 显式传入 nativeAppCode 时先走 AppCode，失败后回退签名
            sess_rt = mock.MagicMock()
            sess_rt.get.side_effect = [
                requests.exceptions.ConnectionError("appcode down"),
                _mock_json_response(
                    {
                        "code": "success",
                        "data": {
                            "centerTokenDto": {
                                "token": "bearerEXPLICIT-AT",
                                "refreshToken": "bearerEXPLICIT-RT",
                                "expireAt": 9999999999000,
                                "refreshExpireAt": 9999999999999,
                            }
                        },
                    }
                ),
            ]
            res_rt = login.refresh_token(
                "bearerOLD-RT",
                "dev-upper",
                session=sess_rt,
                secrets={
                    "nativeAppKey": "777888999",
                    "nativeAppSecret": "Z" * 32,
                    "nativeAppCode": "EXPLICIT_APP_CODE",
                },
            )
            self.assertEqual(res_rt["token"], "bearerEXPLICIT-AT")
            self.assertEqual(sess_rt.get.call_count, 2)
            first_headers = sess_rt.get.call_args_list[0].kwargs["headers"]
            second_headers = sess_rt.get.call_args_list[1].kwargs["headers"]
            self.assertEqual(first_headers["Authorization"], "APPCODE EXPLICIT_APP_CODE")
            self.assertEqual(second_headers["X-Ca-Key"], "777888999")


class TestProtocolReentrantSignShareAndDailyTasks(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()

    def tearDown(self) -> None:
        common.clear_registered_secrets()

    def _make_session_recorder(self, captured: list[tuple[str, dict[str, str]]]) -> mock.MagicMock:
        def fake_request(method, url, headers=None, timeout=None, **kwargs):
            path = url.replace(common.BASE_URL, "")
            captured.append((path, dict(headers or {})))
            if path == sign.EP_MY_ENERGY:
                return _mock_json_response({"code": "success", "data": {"point": 120}})
            if path == sign.EP_SIGN_DAY_INFO:
                return _mock_json_response({"success": True, "data": {"signStatus": 0}})
            if path == sign.EP_SIGN_UPGRADE:
                return _mock_json_response({"success": True, "data": {"rewardEnergyNumber": 10}})
            if path == sign.EP_CONTINUE_DAYS:
                return _mock_json_response(
                    {"code": "success", "data": {"continueDays": 5, "signCardNumber": 1}}
                )
            if path == sign.EP_MY_GROWTH:
                return _mock_json_response(
                    {"code": "success", "data": {"accountLevelVo": {"name": "一级", "growth": 100}}}
                )
            if path == sign.EP_TASK_LIST:
                return _mock_json_response({"code": "success", "data": []})
            if path == share.EP_EXPLORE_SQUARE_INDEX:
                return _mock_json_response(
                    {
                        "code": "success",
                        "data": [{"articleId": "555666", "contentType": "文章", "title": "测试"}],
                    }
                )
            if path == share.EP_GET_SHARE_CODE:
                return _mock_json_response({"code": "success", "data": "CODE_ABC"})
            if path == share.EP_SHARE_REPORTING_SIMPLE:
                return _mock_json_response({"code": "success", "message": "ok"})
            raise AssertionError(f"Unexpected path: {path}")

        sess = mock.MagicMock()
        sess.request.side_effect = fake_request
        return sess

    def test_sign_share_and_daily_tasks_use_explicit_secrets_and_device_id(self) -> None:
        captured_a: list[tuple[str, dict[str, str]]] = []
        captured_b: list[tuple[str, dict[str, str]]] = []
        sess_a = self._make_session_recorder(captured_a)
        sess_b = self._make_session_recorder(captured_b)

        secrets_a = {"nativeAppKey": "111111111", "nativeAppSecret": "A" * 32}
        secrets_b = {"NATIVE_APP_KEY": "222222222", "NATIVE_APP_SECRET": "B" * 32}

        # 环境变量塞入陷阱密钥与超大 delay，验证完全不被读取
        trap_env = {
            "LYNKCO_NATIVE_APP_KEY": "999999999",
            "LYNKCO_NATIVE_APP_SECRET": "TRAP_SECRET_999999",
            "LYNKCO_DEVICE_ID": "trap-device-id",
            "LYNKCO_ENERGY_DELAY": "999",
        }
        with (
            mock.patch.dict(os.environ, trap_env, clear=True),
            mock.patch.object(time, "sleep", side_effect=AssertionError("energy_delay=0 不应 sleep")),
        ):
            res_a = daily_tasks.run_daily_tasks(
                "bearerTOKEN-A-123",
                do_share=True,
                session=sess_a,
                device_id="dev-account-a",
                secrets=secrets_a,
                energy_delay=0,
            )
            res_b = daily_tasks.run_daily_tasks(
                "bearerTOKEN-B-456",
                do_share=True,
                session=sess_b,
                device_id="dev-account-b",
                secrets=secrets_b,
                energy_delay=0,
            )

        self.assertTrue(res_a["share_result"]["ok"])
        self.assertTrue(res_b["share_result"]["ok"])
        self.assertGreater(len(captured_a), 5)
        self.assertGreater(len(captured_b), 5)

        for path, headers in captured_a:
            self.assertEqual(headers["X-Ca-Key"], "111111111", f"Account A leak on {path}")
            self.assertEqual(headers["gl_dev_id"], "dev-account-a", f"Account A device leak on {path}")
            self.assertEqual(headers["token"], "bearerTOKEN-A-123")
            if "sweet_security_info" in headers:
                sec_info = json.loads(headers["sweet_security_info"])
                self.assertEqual(sec_info["geelyDeviceId"], "dev-account-a")

        for path, headers in captured_b:
            self.assertEqual(headers["X-Ca-Key"], "222222222", f"Account B leak on {path}")
            self.assertEqual(headers["gl_dev_id"], "dev-account-b", f"Account B device leak on {path}")
            self.assertEqual(headers["token"], "bearerTOKEN-B-456")
            if "sweet_security_info" in headers:
                sec_info = json.loads(headers["sweet_security_info"])
                self.assertEqual(sec_info["geelyDeviceId"], "dev-account-b")

        # 并发多线程调用两个独立客户端，确认 HMAC 签名各自用对应 appSecret 计算且无串台
        def call_sign_client(idx: int) -> tuple[str, str, str]:
            local_captured: list[tuple[str, dict[str, str]]] = []
            local_sess = self._make_session_recorder(local_captured)
            key = f"30000000{idx}"
            secret = f"SECRET_{idx}_" + ("X" * 23)
            dev = f"dev-thread-{idx}"
            tok = f"bearerTOK-THREAD-{idx}"
            client = sign.LynkCoSignClient(
                tok,
                session=local_sess,
                device_id=dev,
                secrets={"nativeAppKey": key, "nativeAppSecret": secret},
            )
            client.do_sign()
            _p, hdrs = local_captured[0]
            sts = (
                f"POST\n"
                f"{hdrs['accept']}\n"
                f"{hdrs['content-md5']}\n"
                f"{hdrs['content-type']}\n"
                f"{hdrs['date']}\n"
                f"X-Ca-Key:{key}\n"
                f"X-Ca-Nonce:{hdrs['X-Ca-Nonce']}\n"
                f"X-Ca-Signature-Method:HmacSHA256\n"
                f"X-Ca-Timestamp:{hdrs['X-Ca-Timestamp']}\n"
                f"X-Ca-Version:1\n"
                f"token:{tok}\n"
                f"{sign.EP_SIGN_UPGRADE}"
            )
            expected_sig = base64.b64encode(
                hmac.new(secret.encode("utf-8"), sts.encode("utf-8"), hashlib.sha256).digest()
            ).decode()
            return hdrs["X-Ca-Key"], hdrs["gl_dev_id"], hdrs["x-ca-signature"] == expected_sig

        with mock.patch.dict(os.environ, {}, clear=True):
            with ThreadPoolExecutor(max_workers=4) as pool:
                outcomes = list(pool.map(call_sign_client, range(1, 5)))
        for idx, (seen_key, seen_dev, sig_ok) in enumerate(outcomes, start=1):
            self.assertEqual(seen_key, f"30000000{idx}")
            self.assertEqual(seen_dev, f"dev-thread-{idx}")
            self.assertTrue(sig_ok)

        # 验证 run_status_only 透传显式 secrets 与 device_id
        status_captured: list[tuple[str, dict[str, str]]] = []
        status_sess = self._make_session_recorder(status_captured)
        with mock.patch.dict(os.environ, trap_env, clear=True):
            status_res = daily_tasks.run_status_only(
                token="bearerSTATUS-TOK",
                session=status_sess,
                device_id="dev-status-only",
                secrets={"nativeAppKey": "444555666", "nativeAppSecret": "S" * 32},
            )
        self.assertEqual(status_res["mode"], "status_only")
        for _path, hdrs in status_captured:
            self.assertEqual(hdrs["X-Ca-Key"], "444555666")
            self.assertEqual(hdrs["gl_dev_id"], "dev-status-only")


class TestProtocolReentrantNotifications(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()

    def tearDown(self) -> None:
        common.clear_registered_secrets()

    def test_send_notifications_for_account_never_reads_env_and_disables_redirects(self) -> None:
        trap_env = {
            "LYNKCO_BARK_KEY": "env_trap_bark_key_123",
            "LYNKCO_BARK_GROUP": "env_trap_group",
            "LYNKCO_BARK_TTL": "1234",
            "LYNKCO_BARK_METHOD": "post",
            "LYNKCO_FEISHU_WEBHOOK": "https://open.feishu.cn/open-apis/bot/v2/hook/env_trap",
            "LYNKCO_DINGTALK_WEBHOOK": "https://oapi.dingtalk.com/robot/send?access_token=env_trap",
            "LYNKCO_WECOM_WEBHOOK": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=env_trap",
        }

        sess_empty = mock.MagicMock()
        sess_empty.trust_env = True
        with mock.patch.dict(os.environ, trap_env, clear=True):
            empty_res = notify.send_notifications_for_account(
                "标题", "正文", {}, session=sess_empty
            )

        self.assertEqual(
            empty_res,
            {
                "bark": {"skipped": True},
                "feishu": {"skipped": True},
                "dingtalk": {"skipped": True},
                "wecom": {"skipped": True},
            },
        )
        sess_empty.get.assert_not_called()
        sess_empty.post.assert_not_called()

        sess = mock.MagicMock()
        sess.trust_env = True
        sess.get.return_value = _mock_json_response({"code": 200, "message": "success"})
        sess.post.return_value = _mock_json_response({"code": 0})

        user_cfg = {
            "barkKey": "user_bark_key_01",
            "barkGroup": "user_grp",
            "feishuWebhook": "https://open.feishu.cn/open-apis/bot/v2/hook/user_hook_01",
        }
        with mock.patch.dict(os.environ, trap_env, clear=True):
            res = notify.send_notifications_for_account(
                "领克通知",
                "签到成功",
                user_cfg,
                bark_base_url="https://bark.custom.example/",
                level="timeSensitive",
                open_url="https://lynkco.example.com/status",
                session=sess,
            )

        self.assertFalse(sess.trust_env)
        self.assertEqual(res["bark"]["code"], 200)
        self.assertEqual(res["feishu"]["code"], 0)
        self.assertTrue(res["dingtalk"]["skipped"])
        self.assertTrue(res["wecom"]["skipped"])

        sess.get.assert_called_once()
        get_args, get_kwargs = sess.get.call_args
        self.assertEqual(
            get_args[0],
            f"https://bark.custom.example/user_bark_key_01/{quote('领克通知', safe='')}/{quote('签到成功', safe='')}",
        )
        self.assertFalse(get_kwargs["allow_redirects"])
        self.assertEqual(
            get_kwargs["params"],
            {
                "group": "user_grp",
                "ttl": str(notify.BARK_DEFAULT_TTL),
                "url": "https://lynkco.example.com/status",
                "level": "timeSensitive",
            },
        )

        sess.post.assert_called_once()
        post_args, post_kwargs = sess.post.call_args
        self.assertEqual(
            post_args[0],
            "https://open.feishu.cn/open-apis/bot/v2/hook/user_hook_01",
        )
        self.assertFalse(post_kwargs["allow_redirects"])

    def test_send_notifications_for_account_isolates_single_channel_error(self) -> None:
        sess = mock.MagicMock()
        sess.trust_env = True
        sess.get.side_effect = requests.exceptions.ConnectionError(
            "failed connecting with key user_secret_bark_99"
        )
        sess.post.return_value = _mock_json_response({"code": 0})

        with mock.patch.dict(os.environ, {}, clear=True):
            res = notify.send_notifications_for_account(
                "告警",
                "登录态失效",
                {
                    "barkKey": "user_secret_bark_99",
                    "feishuWebhook": "https://open.feishu.cn/open-apis/bot/v2/hook/ok_hook_88",
                },
                level="timeSensitive",
                session=sess,
            )

        self.assertFalse(sess.trust_env)
        self.assertTrue(res["bark"]["skipped"])
        self.assertIn("error", res["bark"])
        self.assertNotIn("user_secret_bark_99", res["bark"]["error"])
        self.assertIn("***", res["bark"]["error"])
        self.assertEqual(res["feishu"], {"code": 0})
        self.assertTrue(res["dingtalk"]["skipped"])
        self.assertTrue(res["wecom"]["skipped"])

    def test_send_notifications_for_account_post_ttl_zero_dingtalk_wecom_and_redirect_block(self) -> None:
        sess = mock.MagicMock()
        sess.trust_env = True
        sess.post.side_effect = [
            _mock_json_response({"code": 200}),
            _mock_json_response({"errcode": 0}, status_code=302),
            _mock_json_response({"errcode": 0}),
        ]

        with mock.patch.dict(
            os.environ,
            {"LYNKCO_BARK_METHOD": "get", "LYNKCO_BARK_TTL": "999"},
            clear=True,
        ):
            res = notify.send_notifications_for_account(
                "日报",
                "正文",
                {
                    "barkKey": "user_bark_post_01",
                    "barkMethod": "post",
                    "barkTtl": 0,
                    "barkIcon": "https://cdn.example.com/icon.png",
                    "dingtalkWebhook": "https://oapi.dingtalk.com/robot/send?access_token=dt_secret_1",
                    "wecomWebhook": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wc_secret_1",
                },
                bark_base_url="https://bark.internal.example",
                session=sess,
            )

        self.assertEqual(res["bark"], {"code": 200})
        self.assertTrue(res["feishu"]["skipped"])
        # 钉钉遇到 302 重定向必须拦截报错，企微不受影响继续成功
        self.assertTrue(res["dingtalk"]["skipped"])
        self.assertIn("重定向", res["dingtalk"]["error"])
        self.assertEqual(res["wecom"], {"errcode": 0})

        bark_call = sess.post.call_args_list[0]
        self.assertEqual(bark_call.args[0], "https://bark.internal.example/user_bark_post_01")
        self.assertFalse(bark_call.kwargs["allow_redirects"])
        self.assertNotIn("ttl", bark_call.kwargs["json"])
        self.assertEqual(bark_call.kwargs["json"]["icon"], "https://cdn.example.com/icon.png")


if __name__ == "__main__":
    unittest.main()
