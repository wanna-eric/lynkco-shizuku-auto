# -*- coding: utf-8 -*-
"""Task 4 服务端 Pydantic 模型、SSRF 防御、加密应用密钥服务与站长告警离线单测。"""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from pydantic import ValidationError

from server.config import ServerConfig, load_server_config
from server.crypto import CryptoBox
from server.db import Database
from src.lynkco import common


def _make_config(tmp_path: Path, **overrides: str) -> ServerConfig:
    env = {
        "RUN_MODE": "self_hosted",
        "SERVER_MASTER_KEY": (bytes([0x42]) * 32).hex(),
        "SERVER_ADMIN_TOKEN": "AdminToken_Test_Entropy_123456",
        "SERVER_DATA_DIR": str(tmp_path / "data"),
    }
    env.update(overrides)
    return load_server_config(env)


class TestServerSecurityAndServices(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def test_ssrf_webhook_and_bark_validators_block_internal_urls(self) -> None:
        from server.models import (
            AccountSettingsUpdateRequest,
            validate_bark_icon,
            validate_bark_key,
            validate_custom_hhmm,
            validate_mobile,
            validate_password,
            validate_schedule_window,
            validate_username,
            validate_webhook_url,
        )

        # 1. Webhook SSRF / 域外 / userinfo / 非法路径拦截
        blocked_webhooks = [
            ("feishu", "http://127.0.0.1:9999/api"),
            ("feishu", "http://169.254.169.254/latest/meta-data"),
            ("feishu", "https://evil.com/open-apis/bot/v2/hook/abc"),
            ("feishu", "https://open.feishu.cn@evil.com/open-apis/bot/v2/hook/abc"),
            ("feishu", "https://open.feishu.cn:8443/open-apis/bot/v2/hook/abc"),
            ("feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/../../admin"),
            ("feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/%2e%2e/admin"),
            ("feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/abc\n"),
            ("dingtalk", "https://oapi.dingtalk.com/robot/send"),
            ("dingtalk", "https://oapi.dingtalk.com@evil.com/robot/send?access_token=abc"),
            ("dingtalk", "https://oapi.dingtalk.com:9000/robot/send?access_token=abc"),
            ("wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?wrong=1"),
            ("wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/../../send?key=abc"),
        ]
        for channel, bad_url in blocked_webhooks:
            with self.assertRaises(ValueError, msg=f"should block {channel}: {bad_url}"):
                validate_webhook_url(channel, bad_url)

        # 合法官方 Webhook 放行
        self.assertEqual(
            validate_webhook_url(
                "feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-123"
            ),
            "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook-123",
        )
        self.assertEqual(
            validate_webhook_url(
                "feishu", "https://open.larksuite.com/open-apis/bot/v2/hook/test-hook-456"
            ),
            "https://open.larksuite.com/open-apis/bot/v2/hook/test-hook-456",
        )
        self.assertEqual(
            validate_webhook_url(
                "dingtalk", "https://oapi.dingtalk.com/robot/send?access_token=test-token-123"
            ),
            "https://oapi.dingtalk.com/robot/send?access_token=test-token-123",
        )
        self.assertEqual(
            validate_webhook_url(
                "wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key-123"
            ),
            "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key-123",
        )

        # 2. Bark icon SSRF 拦截与放行
        blocked_icons = [
            "http://example.com/icon.png",
            "https://10.0.0.1/icon.png",
            "https://127.0.0.1/icon.png",
            "https://169.254.169.254/icon.png",
            "https://[::1]/icon.png",
            "https://2130706433/icon.png",
            "https://localhost/icon.png",
            "https://svc.local/icon.png",
            "https://meta.internal/icon.png",
            "https://user@example.com/icon.png",
            "https://example.com:8443/icon.png",
            "https://example.com/../secret.png",
        ]
        for bad_icon in blocked_icons:
            with self.assertRaises(ValueError, msg=f"should block icon: {bad_icon}"):
                validate_bark_icon(bad_icon)

        self.assertEqual(validate_bark_icon(""), "")
        self.assertEqual(
            validate_bark_icon("https://example.com/icon.png"),
            "https://example.com/icon.png",
        )

        # 3. Bark key 与常规字段校验
        for bad_key in ("short", "bad\nkey_1234", "bad_key_1234\n", "bad key 1234", "bad/key_1234"):
            with self.assertRaises(ValueError, msg=f"should block barkKey: {bad_key!r}"):
                validate_bark_key(bad_key)
        self.assertEqual(validate_bark_key("Valid_Bark-Key_1234"), "Valid_Bark-Key_1234")

        self.assertEqual(validate_mobile("13800138000"), "13800138000")
        with self.assertRaises(ValueError):
            validate_mobile("23800138000")

        self.assertEqual(validate_username("user_01-a"), "user_01-a")
        self.assertEqual(validate_username("user_13800138"), "user_13800138")
        with self.assertRaises(ValueError):
            validate_username("ab")
        with self.assertRaises(ValueError):
            validate_username("13800138000")

        self.assertEqual(validate_password("Passw0rd!"), "Passw0rd!")
        with self.assertRaises(ValueError):
            validate_password(" Passw0rd! ")

        self.assertEqual(validate_schedule_window("early_morning"), "early_morning")
        with self.assertRaises(ValueError):
            validate_schedule_window("custom", allow_custom=False)
        self.assertEqual(validate_schedule_window("custom", allow_custom=True), "custom")
        self.assertEqual(validate_custom_hhmm("07:45"), (7, 45))
        with self.assertRaises(ValueError):
            validate_custom_hhmm("25:00")

        # 4. AccountSettingsUpdateRequest 支持 paused 与 clear_* 开关
        req = AccountSettingsUpdateRequest(
            paused=True,
            clear_feishu=True,
            bark_key="Valid_Bark-Key_1234",
            bark_icon="https://example.com/icon.png",
        )
        self.assertTrue(req.paused)
        self.assertTrue(req.clear_feishu)
        with self.assertRaises(ValidationError):
            AccountSettingsUpdateRequest(feishu_webhook="http://127.0.0.1:9999/api")

    def test_geetest_api_server_validator_rejects_untrusted_hosts(self) -> None:
        from server.models import validate_geetest_api_server

        blocked = [
            "http://captcha4.geely.com",
            "https://evil.attacker.tld",
            "https://geely.com.evil.tld",
            "https://evilgeely.com",
            "https://captcha4.geely.com:8443",
            "https://captcha4.geely.com:443",
            "https://captcha4.geely.com@evil.com",
            "https://captcha4.geely.com/evil/path",
            "https://captcha4.geely.com?next=https://evil.com",
            "javascript:alert(1)",
        ]
        for bad in blocked:
            with self.assertRaises(ValueError, msg=f"should block apiServer: {bad}"):
                validate_geetest_api_server(bad)

        self.assertEqual(
            validate_geetest_api_server("https://captcha4.geely.com"),
            "https://captcha4.geely.com",
        )
        self.assertEqual(
            validate_geetest_api_server("https://gcaptcha4.geetest.com/"),
            "https://gcaptcha4.geetest.com",
        )
        self.assertEqual(
            validate_geetest_api_server("https://api.lynkco.com"),
            "https://api.lynkco.com",
        )

    def test_app_secrets_service_encrypts_and_refreshes_from_cdn(self) -> None:
        from server.services.app_secrets import AppSecretsService

        cfg = _make_config(self.tmp_path)
        db = Database(cfg.db_path)
        db.init_schema()
        crypto = CryptoBox(cfg.master_key_bytes)
        fixed_clock = lambda: datetime(2026, 12, 17, 10, 0, 0, tzinfo=timezone.utc)
        svc = AppSecretsService(db, crypto, clock=fixed_clock)

        # 未配置初始态
        self.assertIsNone(svc.get_secrets())
        init_status = svc.get_status()
        self.assertFalse(init_status["configured"])
        self.assertFalse(init_status["has_native_app_code"])
        self.assertFalse(init_status["has_login_app_code"])

        # 缺少必填字段必须报 ValueError
        with self.assertRaises(ValueError):
            svc.save_manual({"nativeAppKey": "123456789", "nativeAppSecret": ""})
        with self.assertRaises(ValueError):
            svc.save_manual({"raw_json": json.dumps({"nativeAppSecret": "only_secret"})})

        # 手动导入 JSON + 可选 appCode，验证加密落库与零明文
        manual_secret = "ManualMockAppSecret_32Chars_AbCd"
        manual_native_code = "NativeCode_KeepMe_001"
        manual_login_code = "LoginCode_KeepMe_002"
        manual_status = svc.save_manual(
            {
                "raw_json": json.dumps(
                    {
                        "nativeAppKey": "100000001",
                        "nativeAppSecret": manual_secret,
                    }
                ),
                "nativeAppCode": manual_native_code,
                "loginAppCode": manual_login_code,
            }
        )
        self.assertTrue(manual_status["configured"])
        self.assertTrue(manual_status["has_native_app_code"])
        self.assertTrue(manual_status["has_login_app_code"])
        self.assertEqual(manual_status["source"], "manual")
        self.assertNotIn(manual_secret, json.dumps(manual_status))

        # 检查 SQLite 文件及 WAL 文件不含明文 secret
        with db.connect() as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        raw_db_bytes = cfg.db_path.read_bytes()
        self.assertNotIn(manual_secret.encode("utf-8"), raw_db_bytes)
        self.assertNotIn(manual_native_code.encode("utf-8"), raw_db_bytes)

        # 验证解密还原与日志脱敏注册
        loaded = svc.get_secrets()
        self.assertIsNotNone(loaded)
        assert loaded is not None
        self.assertEqual(loaded["nativeAppKey"], "100000001")
        self.assertEqual(loaded["nativeAppSecret"], manual_secret)
        self.assertEqual(loaded["nativeAppCode"], manual_native_code)
        self.assertEqual(loaded["loginAppCode"], manual_login_code)
        self.assertNotIn(manual_secret, common.redact_text(f"err={manual_secret}"))

        # Mock CDN 切片提取：更新 key/secret 同时保留已有可选 appCode
        cdn_secret = "CdnExtractedSecret_32Chars_XyZw"
        with patch(
            "server.services.app_secrets.fetch_app_secrets_from_official_apk",
            return_value={
                "nativeAppKey": "200000002",
                "nativeAppSecret": cdn_secret,
                "apkVersion": "4.3.3",
                "downloadedBytes": 123456,
                "totalApkBytes": 347000000,
                "matchedOffset": 0x1130,
            },
        ) as mocked_fetch:
            cdn_status = svc.refresh_from_cdn(session="mock-session")
            mocked_fetch.assert_called_once_with(session="mock-session")

        self.assertTrue(cdn_status["configured"])
        self.assertEqual(cdn_status["apk_version"], "4.3.3")
        self.assertEqual(cdn_status["downloaded_bytes"], 123456)
        self.assertEqual(cdn_status["source"], "cdn")
        self.assertTrue(cdn_status["has_native_app_code"])
        self.assertTrue(cdn_status["has_login_app_code"])
        self.assertNotIn(cdn_secret, json.dumps(cdn_status))

        after_cdn = svc.get_secrets()
        assert after_cdn is not None
        self.assertEqual(after_cdn["nativeAppKey"], "200000002")
        self.assertEqual(after_cdn["nativeAppSecret"], cdn_secret)
        self.assertEqual(after_cdn["nativeAppCode"], manual_native_code)
        self.assertEqual(after_cdn["loginAppCode"], manual_login_code)

        # 再次手动导入仅填 key/secret 时保留原有可选 appCode
        svc.save_manual({"nativeAppKey": "300000003", "nativeAppSecret": "ManualOverrideSecret_32Chars"})
        after_partial = svc.get_secrets()
        assert after_partial is not None
        self.assertEqual(after_partial["nativeAppCode"], manual_native_code)
        self.assertEqual(after_partial["loginAppCode"], manual_login_code)

    def test_admin_alert_service_redacts_and_skips_when_unconfigured(self) -> None:
        from server.services.admin_alert import AdminAlertService

        # 未配置任何告警通道 -> 跳过
        unconfigured_cfg = _make_config(self.tmp_path / "none")
        res_skip = AdminAlertService(unconfigured_cfg).send_alert("告警", "详情")
        self.assertEqual(res_skip, {"skipped": True})

        # 配置 admin_bark_key 与飞书 admin_webhook_url
        secret_tok = "bearer_admin_alert_secret_token_999"
        common.register_secret_value(secret_tok)
        bark_key = "AdminBarkKey_12345678"
        feishu_hook = "https://open.feishu.cn/open-apis/bot/v2/hook/admin-hook-abc"

        cfg = _make_config(
            self.tmp_path / "enabled",
            ADMIN_BARK_KEY=bark_key,
            ADMIN_WEBHOOK_URL=feishu_hook,
        )
        svc = AdminAlertService(cfg)

        mock_session = MagicMock()
        mock_session.get.side_effect = RuntimeError(f"bark fail with {secret_tok} and {bark_key}")
        feishu_resp = MagicMock()
        feishu_resp.status_code = 200
        feishu_resp.json.return_value = {"code": 0}
        mock_session.post.return_value = feishu_resp

        res = svc.send_alert(
            f"熔断 {secret_tok}",
            f"原因: token={secret_tok}",
            session=mock_session,
        )
        self.assertFalse(res["skipped"])
        # Bark 异常被隔离且错误文案已脱敏
        bark_res = res["channels"]["bark"]
        self.assertTrue(bark_res["skipped"])
        self.assertNotIn(secret_tok, bark_res["error"])
        self.assertNotIn(bark_key, bark_res["error"])

        # Feishu 仍成功发送，且发出的 JSON 正文已脱敏
        self.assertEqual(res["channels"]["feishu"], {"code": 0})
        posted_kwargs = mock_session.post.call_args.kwargs
        posted_text = json.dumps(posted_kwargs["json"], ensure_ascii=False)
        self.assertNotIn(secret_tok, posted_text)
        self.assertIn("***", posted_text)

        # 验证钉钉与企业微信自动识别
        for hook_url, expected_chan in (
            ("https://oapi.dingtalk.com/robot/send?access_token=dt-tok-123", "dingtalk"),
            ("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wc-key-123", "wecom"),
        ):
            chan_cfg = _make_config(
                self.tmp_path / f"chan_{expected_chan}",
                ADMIN_WEBHOOK_URL=hook_url,
            )
            chan_session = MagicMock()
            ok_resp = MagicMock()
            ok_resp.status_code = 200
            ok_resp.json.return_value = {"errcode": 0}
            chan_session.post.return_value = ok_resp
            chan_res = AdminAlertService(chan_cfg).send_alert(
                "全局熔断", "详情", session=chan_session
            )
            self.assertFalse(chan_res["skipped"])
            self.assertIn(expected_chan, chan_res["channels"])

    def test_pydantic_request_models_validation(self) -> None:
        from server.models import (
            AdminAccountPatchRequest,
            AdminInviteCreateRequest,
            AdminSecretsManualRequest,
            GeetestInitRequest,
            ImportJsonRequest,
            SmsCompleteRequest,
            SmsSendRequest,
        )

        init_req = GeetestInitRequest(mobile="13800138000", legal_accepted=True)
        self.assertEqual(init_req.mode, "register")

        sms_req = SmsSendRequest(
            geetest_session_id="gs-1",
            mobile="13800138000",
            lot_number="lot-1",
            captcha_output="out-1",
            pass_token="pass-1",
            gen_time="1700000000",
        )
        self.assertEqual(sms_req.scene, "mobileLoginSendsms")

        complete_req = SmsCompleteRequest(
            geetest_session_id="gs-1",
            mobile="13800138000",
            verification_code="123456",
            password="ValidPassword1",
            schedule_window="custom",
            custom_hhmm="07:30",
        )
        self.assertEqual(complete_req.custom_hhmm, "07:30")
        with self.assertRaises(ValidationError):
            SmsCompleteRequest(
                geetest_session_id="gs-1",
                mobile="13800138000",
                verification_code="123456",
                password="ValidPassword1",
                schedule_window="custom",
            )

        imp_req = ImportJsonRequest(
            username="user_test_1",
            password="ValidPassword1",
            raw_json='{"refreshToken":"rt"}',
        )
        self.assertEqual(imp_req.schedule_window, "early_morning")

        inv_req = AdminInviteCreateRequest(code="INVITE_2026", max_uses=5, expires_in_days=7)
        self.assertEqual(inv_req.code, "INVITE_2026")
        self.assertEqual(AdminAccountPatchRequest(status="disabled_by_admin").status, "disabled_by_admin")
        sec_req = AdminSecretsManualRequest(nativeAppKey="123456789", nativeAppSecret="secret")
        self.assertEqual(sec_req.nativeAppKey, "123456789")


if __name__ == "__main__":
    unittest.main()
