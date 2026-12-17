# -*- coding: utf-8 -*-
"""Task 3 服务端核心基础设施（配置、加密、合规、SQLite WAL、限流）离线单测。"""
from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest

from src.lynkco import common


def _make_b64_key(seed_byte: int = 0x42) -> str:
    return base64.b64encode(bytes([seed_byte]) * 32).decode("ascii")


def _make_urlsafe_b64_key(seed_byte: int = 0xFB) -> str:
    return base64.urlsafe_b64encode(bytes([seed_byte]) * 32).decode("ascii").rstrip("=")


def _make_hex_key(seed_byte: int = 0x5A) -> str:
    return (bytes([seed_byte]) * 32).hex()


class TestServerCore(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self._tmpdir.name)

    def tearDown(self) -> None:
        common.clear_registered_secrets()
        self._tmpdir.cleanup()

    def test_config_fail_fast_in_public_mode_and_metadata_ssrf_blocked(self) -> None:
        from server.config import (
            SHANGHAI_TZ,
            load_server_config,
            now_shanghai,
            today_shanghai_str,
            validate_self_hosted_bark_url,
        )

        valid_key = _make_b64_key(0x21)
        valid_admin = "AdminToken_HighEntropy_2026_XYZ!"

        # public 模式缺失/短密钥或弱管理员令牌均须 fail-fast 抛 ValueError
        with self.assertRaises(ValueError) as ctx_missing_key:
            load_server_config(
                {
                    "RUN_MODE": "public",
                    "SERVER_ADMIN_TOKEN": valid_admin,
                    "SERVER_DATA_DIR": str(self.tmp_path / "d1"),
                }
            )
        self.assertIn("openssl rand -base64 32", str(ctx_missing_key.exception))

        with self.assertRaises(ValueError):
            load_server_config(
                {
                    "RUN_MODE": "public",
                    "SERVER_MASTER_KEY": base64.b64encode(b"short-key").decode("ascii"),
                    "SERVER_ADMIN_TOKEN": valid_admin,
                }
            )

        with self.assertRaises(ValueError):
            load_server_config(
                {
                    "RUN_MODE": "public",
                    "SERVER_MASTER_KEY": valid_key,
                    "SERVER_ADMIN_TOKEN": "too_short_admin_token",
                }
            )

        with self.assertRaises(ValueError):
            load_server_config(
                {
                    "RUN_MODE": "public",
                    "SERVER_MASTER_KEY": valid_key,
                    "SERVER_ADMIN_TOKEN": "aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                }
            )

        # public 模式强制 require_invite_code=True 与 cookie_secure=True（即使试图关闭）
        pub_cfg = load_server_config(
            {
                "RUN_MODE": "public",
                "SERVER_MASTER_KEY": _make_hex_key(0x33),
                "SERVER_ADMIN_TOKEN": valid_admin,
                "SERVER_DATA_DIR": str(self.tmp_path / "pub"),
                "REQUIRE_INVITE_CODE": "false",
                "COOKIE_SECURE": "false",
                "PUBLIC_BASE_URL": "https://lynkco.example.com/",
            }
        )
        self.assertEqual(pub_cfg.run_mode, "public")
        self.assertEqual(len(pub_cfg.master_key_bytes), 32)
        self.assertTrue(pub_cfg.require_invite_code)
        self.assertTrue(pub_cfg.cookie_secure)
        self.assertEqual(pub_cfg.max_accounts, 50)
        self.assertEqual(pub_cfg.manual_cooldown_sec, 180)
        self.assertEqual(pub_cfg.manual_daily_limit, 5)
        self.assertEqual(pub_cfg.scheduler_poll_interval_sec, 30)
        self.assertEqual(pub_cfg.public_base_url, "https://lynkco.example.com")
        self.assertEqual(pub_cfg.db_path, pub_cfg.data_dir / "lynkco_server.db")

        # self_hosted 模式默认值及非空校验
        with self.assertRaises(ValueError):
            load_server_config(
                {
                    "RUN_MODE": "self_hosted",
                    "SERVER_MASTER_KEY": valid_key,
                    "SERVER_ADMIN_TOKEN": "",
                }
            )

        sh_cfg = load_server_config(
            {
                "SERVER_MASTER_KEY": _make_urlsafe_b64_key(0x7A),
                "SERVER_ADMIN_TOKEN": "self-hosted-secret",
                "SERVER_DATA_DIR": str(self.tmp_path / "sh"),
                "SELF_HOSTED_BARK_BASE_URL": "http://bark:8080/",
            }
        )
        self.assertEqual(sh_cfg.run_mode, "self_hosted")
        self.assertFalse(sh_cfg.require_invite_code)
        self.assertFalse(sh_cfg.cookie_secure)
        self.assertEqual(sh_cfg.max_accounts, 20)
        self.assertEqual(sh_cfg.manual_cooldown_sec, 30)
        self.assertEqual(sh_cfg.manual_daily_limit, 50)
        self.assertEqual(sh_cfg.self_hosted_bark_base_url, "http://bark:8080")

        # 云元数据与非法协议必须始终阻断，局域网/Docker 地址在 self_hosted 下允许
        self.assertEqual(validate_self_hosted_bark_url("http://bark:8080/"), "http://bark:8080")
        self.assertEqual(
            validate_self_hosted_bark_url("https://192.168.10.20:8443"),
            "https://192.168.10.20:8443",
        )
        for blocked in (
            "http://169.254.169.254/latest",
            "http://169.254.169.254/latest/meta-data/",
            "http://[::ffff:169.254.169.254]/latest",
            "http://[::ffff:100.100.100.200]/latest",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://100.100.100.200/latest/meta-data",
            "http://2852039166/latest",
            "ftp://bark:8080",
            "javascript:alert(1)",
        ):
            with self.assertRaises(ValueError, msg=f"should block {blocked}"):
                validate_self_hosted_bark_url(blocked)

        with self.assertRaises(ValueError):
            load_server_config(
                {
                    "RUN_MODE": "self_hosted",
                    "SERVER_MASTER_KEY": valid_key,
                    "SERVER_ADMIN_TOKEN": valid_admin,
                    "SELF_HOSTED_BARK_BASE_URL": "http://169.254.169.254/latest",
                }
            )

        # 统一东八区业务时钟（跨 UTC 午夜验证）
        utc_clock = lambda: datetime(2026, 12, 17, 16, 30, 0, tzinfo=timezone.utc)
        cst_dt = now_shanghai(utc_clock)
        self.assertEqual(cst_dt.utcoffset().total_seconds(), 8 * 3600)
        self.assertEqual(cst_dt.tzinfo, SHANGHAI_TZ)
        self.assertEqual(today_shanghai_str(utc_clock), "2026-12-18")

    def test_crypto_hkdf_aes_gcm_aad_tamper_fails(self) -> None:
        from server.crypto import CryptoBox, decode_master_key

        key1 = decode_master_key(_make_b64_key(0x11))
        key2 = decode_master_key(_make_hex_key(0x22))
        key3 = decode_master_key(_make_urlsafe_b64_key(0xFA))
        self.assertEqual(len(key1), 32)
        self.assertEqual(len(key2), 32)
        self.assertEqual(len(key3), 32)

        with self.assertRaises(ValueError):
            decode_master_key("not-valid-key")
        with self.assertRaises(ValueError):
            decode_master_key("ab" * 31)

        box1 = CryptoBox(key1)
        box2 = CryptoBox(key2)

        # 空串保持空串
        self.assertEqual(box1.encrypt_field("", table="accounts", record_id="r1", column="token_enc"), "")
        self.assertEqual(box1.decrypt_field("", table="accounts", record_id="r1", column="token_enc"), "")

        plaintext = "bearer_mock_access_token_中文_123"
        ct_a = box1.encrypt_field(plaintext, table="accounts", record_id="rec-1", column="token_enc")
        ct_b = box1.encrypt_field(plaintext, table="accounts", record_id="rec-1", column="token_enc")
        self.assertTrue(ct_a.startswith("v1:"))
        self.assertNotEqual(ct_a, ct_b)  # 随机 Nonce
        self.assertEqual(
            box1.decrypt_field(ct_a, table="accounts", record_id="rec-1", column="token_enc"),
            plaintext,
        )

        # AAD 强绑定：跨行、跨列、跨表均必须失败
        with self.assertRaises(Exception):
            box1.decrypt_field(ct_a, table="accounts", record_id="rec-2", column="token_enc")
        with self.assertRaises(Exception):
            box1.decrypt_field(ct_a, table="accounts", record_id="rec-1", column="refresh_token_enc")
        with self.assertRaises(Exception):
            box1.decrypt_field(ct_a, table="run_logs", record_id="rec-1", column="token_enc")
        with self.assertRaises(Exception):
            box2.decrypt_field(ct_a, table="accounts", record_id="rec-1", column="token_enc")

        # 密文单字节篡改必须失败
        prefix, nonce_b64, body_b64 = ct_a.split(":")
        flipped_char = "A" if body_b64[0] != "A" else "B"
        tampered_ct = f"{prefix}:{nonce_b64}:{flipped_char}{body_b64[1:]}"
        with self.assertRaises(Exception):
            box1.decrypt_field(tampered_ct, table="accounts", record_id="rec-1", column="token_enc")

        # 盲索引 namespace 域隔离
        idx_mobile = box1.blind_index("mobile", "13800138000")
        idx_user = box1.blind_index("user", "13800138000")
        self.assertEqual(len(idx_mobile), 64)
        self.assertNotEqual(idx_mobile, idx_user)
        self.assertEqual(idx_mobile, box1.blind_index("mobile", "13800138000"))
        self.assertNotEqual(idx_mobile, box2.blind_index("mobile", "13800138000"))

    def test_crypto_scrypt_and_session_cookie_tamper_or_expiry(self) -> None:
        from server.crypto import CryptoBox, decode_master_key

        box = CryptoBox(decode_master_key(_make_b64_key(0x55)))
        other_box = CryptoBox(decode_master_key(_make_b64_key(0x66)))

        pw_hash = box.hash_password("MyStrongPass_2026")
        self.assertTrue(pw_hash.startswith("scrypt$n=16384$r=8$p=1$"))
        self.assertTrue(box.verify_password("MyStrongPass_2026", pw_hash))
        self.assertFalse(box.verify_password("WrongPass_2026", pw_hash))
        self.assertFalse(box.verify_password("MyStrongPass_2026", "malformed$hash"))

        payload = {"role": "user", "sub": "acc-uuid-1", "tv": 2, "exp": 2000}
        cookie = box.sign_session(payload)
        self.assertIsNotNone(cookie)
        self.assertEqual(box.verify_session(cookie, now_ts=1999), payload)

        # 过期 Cookie 返回 None
        self.assertIsNone(box.verify_session(cookie, now_ts=2000))
        self.assertIsNone(box.verify_session(cookie, now_ts=2500))

        # 篡改 Cookie 载荷或签名、截断或跨密钥均返回 None（Review Focus #5）
        body_b64, sig_b64 = cookie.split(".")
        tampered_sig = f"{body_b64}.{'A' if sig_b64[0] != 'A' else 'B'}{sig_b64[1:]}"
        self.assertIsNone(box.verify_session(tampered_sig, now_ts=1000))

        forged_body = base64.urlsafe_b64encode(
            json.dumps({"role": "admin", "sub": "acc-uuid-1", "tv": 2, "exp": 9999}).encode("utf-8")
        ).decode("ascii").rstrip("=")
        self.assertIsNone(box.verify_session(f"{forged_body}.{sig_b64}", now_ts=1000))
        self.assertIsNone(box.verify_session("not-a-session-cookie", now_ts=1000))
        self.assertIsNone(box.verify_session("", now_ts=1000))
        self.assertIsNone(other_box.verify_session(cookie, now_ts=1000))
        with self.assertRaises(ValueError):
            box.sign_session({"exp": float("nan")})

        # CSRF Double-Submit 签发与校验
        csrf_tok = box.issue_csrf_token()
        self.assertTrue(box.verify_csrf_token(csrf_tok, csrf_tok))
        self.assertFalse(box.verify_csrf_token(csrf_tok, csrf_tok + "x"))
        self.assertFalse(box.verify_csrf_token("forged.token", "forged.token"))
        self.assertFalse(box.verify_csrf_token("", ""))

    def test_db_schema_zero_plaintext_and_hard_delete(self) -> None:
        from server.crypto import CryptoBox, decode_master_key
        from server.db import Database

        db_path = self.tmp_path / "db" / "lynkco_server.db"
        db = Database(db_path)
        db.init_schema(
            default_settings={
                "max_accounts": "50",
                "scheduler_paused": "0",
                "require_invite_code": "1",
            }
        )

        # 验证 WAL、外键、表清单及 accounts 全部 35 个必填列
        with db.connect() as conn:
            journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
            fk_enabled = conn.execute("PRAGMA foreign_keys").fetchone()[0]
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            account_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(accounts)").fetchall()
            }

        self.assertEqual(str(journal_mode).lower(), "wal")
        self.assertEqual(fk_enabled, 1)
        self.assertTrue(
            {"system_settings", "system_secrets", "invite_codes", "accounts", "run_logs"}.issubset(
                tables
            )
        )
        expected_account_cols = {
            "id",
            "login_type",
            "login_id_hash",
            "lynkco_user_id_hash",
            "mobile_verified",
            "display_label",
            "password_hash",
            "token_version",
            "token_enc",
            "refresh_token_enc",
            "device_id_enc",
            "token_expire_at",
            "refresh_expire_at",
            "notify_config_enc",
            "do_share",
            "energy_delay_sec",
            "schedule_window",
            "assigned_minute_of_day",
            "status",
            "auth_invalid_reason",
            "auth_invalid_notified",
            "last_success_date",
            "retry_after_ts",
            "retry_date",
            "last_point",
            "last_growth_level",
            "last_growth_value",
            "last_continue_days",
            "last_run_at",
            "last_run_status",
            "invite_code_id",
            "legal_accepted_version",
            "legal_accepted_at",
            "created_at",
            "updated_at",
        }
        self.assertEqual(expected_account_cols - account_cols, set())

        # 配置读写及重入初始化不覆盖已修改设置
        self.assertEqual(db.get_setting("max_accounts"), "50")
        db.set_setting("max_accounts", "60")
        db.init_schema(default_settings={"max_accounts": "50"})
        self.assertEqual(db.get_setting("max_accounts"), "60")

        # 写入加密高敏账号数据与运行日志
        box = CryptoBox(decode_master_key(_make_b64_key(0x77)))
        acc_id = "11111111-2222-4333-8444-555555555555"
        secret_mobile = "13812345678"
        secret_token = "bearer_dummy_access_token_998877"
        secret_refresh = "bearer_dummy_refresh_token_665544"
        secret_dev = "dev_id_dummy_001122"
        secret_bark = "bark_secret_key_dummy_abc"
        secret_feishu = "https://open.feishu.cn/open-apis/bot/v2/hook/dummy_hook_123"

        notify_json = json.dumps({"barkKey": secret_bark, "feishuWebhook": secret_feishu})
        now_iso = "2026-12-17T10:00:00+08:00"

        with db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO invite_codes (code, note, max_uses, used_count, enabled, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("INV-TEST-01", "test", 5, 1, 1, now_iso),
            )
            invite_id = conn.execute("SELECT id FROM invite_codes WHERE code='INV-TEST-01'").fetchone()[0]
            conn.execute(
                """
                INSERT INTO accounts (
                    id, login_type, login_id_hash, lynkco_user_id_hash,
                    mobile_verified, display_label, password_hash,
                    token_enc, refresh_token_enc, device_id_enc,
                    notify_config_enc, assigned_minute_of_day,
                    invite_code_id, legal_accepted_version, legal_accepted_at,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    acc_id,
                    "mobile",
                    box.blind_index("mobile", secret_mobile),
                    box.blind_index("uid", "99887766"),
                    1,
                    "138****5678",
                    box.hash_password("UserPass123"),
                    box.encrypt_field(secret_token, table="accounts", record_id=acc_id, column="token_enc"),
                    box.encrypt_field(secret_refresh, table="accounts", record_id=acc_id, column="refresh_token_enc"),
                    box.encrypt_field(secret_dev, table="accounts", record_id=acc_id, column="device_id_enc"),
                    box.encrypt_field(notify_json, table="accounts", record_id=acc_id, column="notify_config_enc"),
                    420,
                    invite_id,
                    "2026-12-17-v1",
                    now_iso,
                    now_iso,
                    now_iso,
                ),
            )
            conn.execute(
                """
                INSERT INTO run_logs (
                    account_id, biz_date, trigger_source, status,
                    sign_ok, share_ok, point_before, point_after,
                    continue_days, summary, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (acc_id, "2026-12-17", "scheduled", "success", 1, 1, "100", "110", 3, "ok", now_iso),
            )

        # 直接扫描 SQLite 二进制文件及 WAL（如有），绝不允许出现明文凭据或手机号
        raw_bytes = db_path.read_bytes()
        wal_path = db_path.with_name(db_path.name + "-wal")
        if wal_path.exists():
            raw_bytes += wal_path.read_bytes()

        for forbidden in (
            secret_mobile,
            secret_token,
            secret_refresh,
            secret_dev,
            secret_bark,
            secret_feishu,
            "99887766",
            "UserPass123",
        ):
            self.assertNotIn(forbidden.encode("utf-8"), raw_bytes)

        # 事务异常必须回滚
        with self.assertRaises(RuntimeError):
            with db.transaction() as conn:
                db.set_setting("max_accounts", "999", conn=conn)
                raise RuntimeError("boom")
        self.assertEqual(db.get_setting("max_accounts"), "60")

        # 物理彻底删除：覆写清空密文并删除账号与全部日志，同时擦除底层空闲页残留
        with db.connect() as conn:
            saved_token_enc = conn.execute(
                "SELECT token_enc FROM accounts WHERE id = ?",
                (acc_id,),
            ).fetchone()[0]
        self.assertTrue(db.hard_delete_account(acc_id))
        self.assertFalse(db.hard_delete_account(acc_id))
        with db.connect() as conn:
            acc_cnt = conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]
            log_cnt = conn.execute("SELECT COUNT(*) FROM run_logs").fetchone()[0]
            inv_cnt = conn.execute("SELECT COUNT(*) FROM invite_codes").fetchone()[0]
        self.assertEqual(acc_cnt, 0)
        self.assertEqual(log_cnt, 0)
        self.assertEqual(inv_cnt, 1)

        post_del_bytes = db_path.read_bytes()
        post_del_wal = db_path.with_name(db_path.name + "-wal")
        if post_del_wal.exists():
            post_del_bytes += post_del_wal.read_bytes()
        self.assertNotIn(b"138****5678", post_del_bytes)
        self.assertNotIn(saved_token_enc.encode("utf-8"), post_del_bytes)

        # 并发独占事务串行扣减单次邀请码
        with db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO invite_codes (code, note, max_uses, used_count, enabled, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                ("INV-RACE-01", "race", 1, 0, 1, now_iso),
            )

        barrier = threading.Barrier(4)
        winners: list[int] = []
        win_lock = threading.Lock()

        def _claim_invite() -> None:
            barrier.wait()
            with db.transaction() as c:
                cur = c.execute(
                    """
                    UPDATE invite_codes
                    SET used_count = used_count + 1
                    WHERE code = ? AND enabled = 1 AND used_count < max_uses
                    """,
                    ("INV-RACE-01",),
                )
                if cur.rowcount == 1:
                    with win_lock:
                        winners.append(1)

        threads = [threading.Thread(target=_claim_invite) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)
        self.assertEqual(len(winners), 1)

    def test_rate_limiter_sliding_window_and_lockout(self) -> None:
        from server.rate_limit import SlidingWindowLimiter

        limiter = SlidingWindowLimiter()

        # 滑动窗口限流：每 60 秒最多 3 次
        self.assertEqual(limiter.check_and_hit("ip:1.2.3.4", 3, 60, now_ts=100.0), (True, 0))
        self.assertEqual(limiter.check_and_hit("ip:1.2.3.4", 3, 60, now_ts=110.0), (True, 0))
        self.assertEqual(limiter.check_and_hit("ip:1.2.3.4", 3, 60, now_ts=120.0), (True, 0))
        allowed, retry_after = limiter.check_and_hit("ip:1.2.3.4", 3, 60, now_ts=130.0)
        self.assertFalse(allowed)
        self.assertEqual(retry_after, 30)

        # 窗口滑动过期后恢复
        self.assertEqual(limiter.check_and_hit("ip:1.2.3.4", 3, 60, now_ts=160.1), (True, 0))

        # 连续失败 5 次触发 15 分钟（900s）锁定
        bucket = "login:hash123"
        for i in range(4):
            locked, wait_sec = limiter.record_failure(
                bucket, max_failures=5, window_sec=900, lock_sec=900, now_ts=1000.0 + i
            )
            self.assertFalse(locked)
            self.assertEqual(wait_sec, 0)
            self.assertEqual(limiter.is_locked(bucket, now_ts=1000.0 + i), (False, 0))

        locked, wait_sec = limiter.record_failure(
            bucket, max_failures=5, window_sec=900, lock_sec=900, now_ts=1010.0
        )
        self.assertTrue(locked)
        self.assertEqual(wait_sec, 900)
        self.assertEqual(limiter.is_locked(bucket, now_ts=1020.0), (True, 890))

        # 15 分钟后自动解除锁定，或 clear_failures 立即解锁
        self.assertEqual(limiter.is_locked(bucket, now_ts=1910.0), (False, 0))
        limiter.record_failure(bucket, max_failures=1, window_sec=900, lock_sec=900, now_ts=2000.0)
        self.assertTrue(limiter.is_locked(bucket, now_ts=2001.0)[0])
        limiter.clear_failures(bucket)
        self.assertEqual(limiter.is_locked(bucket, now_ts=2001.0), (False, 0))

    def test_rate_limiter_gc_evicts_expired_buckets_and_enforces_lru_cap(self) -> None:
        from server.rate_limit import SlidingWindowLimiter

        limiter = SlidingWindowLimiter(max_buckets=100)
        for i in range(5):
            limiter.check_and_hit(f"hit:{i}", 5, 60, now_ts=100.0)
            limiter.record_failure(
                f"fail:{i}", max_failures=5, window_sec=60, lock_sec=60, now_ts=100.0
            )
        for i in range(2):
            limiter.record_failure(
                f"lock:{i}", max_failures=1, window_sec=60, lock_sec=60, now_ts=100.0
            )
        self.assertEqual(len(limiter._hits), 5)
        self.assertEqual(len(limiter._failures), 5)
        self.assertEqual(len(limiter._locks), 2)

        # 推进至过期后触发一次 GC 周期（256 次操作），非空过期桶应全部被主动回收
        for i in range(256):
            limiter.check_and_hit("active:gc", 1000, 60, now_ts=200.0 + i * 0.01)

        for i in range(5):
            self.assertNotIn(f"hit:{i}", limiter._hits)
            self.assertNotIn(f"fail:{i}", limiter._failures)
        for i in range(2):
            self.assertNotIn(f"lock:{i}", limiter._locks)
        self.assertIn("active:gc", limiter._hits)

        # 验证 max_buckets LRU 上限淘汰最久未使用的桶
        lru_limiter = SlidingWindowLimiter(max_buckets=3)
        for k in ("b1", "b2", "b3"):
            lru_limiter.check_and_hit(k, 5, 60, now_ts=1000.0)
        # 刷新 b1 为最近使用，此时 b2 成为最旧桶
        lru_limiter.check_and_hit("b1", 5, 60, now_ts=1001.0)
        lru_limiter.check_and_hit("b4", 5, 60, now_ts=1002.0)

        self.assertEqual(len(lru_limiter._hits), 3)
        self.assertNotIn("b2", lru_limiter._hits)
        self.assertEqual(set(lru_limiter._hits.keys()), {"b1", "b3", "b4"})

        for k in ("f1", "f2", "f3", "f4"):
            lru_limiter.record_failure(k, max_failures=5, window_sec=60, lock_sec=60, now_ts=1000.0)
        self.assertEqual(len(lru_limiter._failures), 3)
        self.assertNotIn("f1", lru_limiter._failures)

    def test_crypto_scrypt_concurrency_bounded_by_semaphore(self) -> None:
        import hashlib
        from unittest.mock import patch

        from server.crypto import CryptoBox

        pw_hash = CryptoBox.hash_password("BoundTestPass_1")
        active = 0
        max_active = 0
        guard = threading.Lock()
        orig_scrypt = hashlib.scrypt

        def tracked_scrypt(*args, **kwargs):
            nonlocal active, max_active
            with guard:
                active += 1
                max_active = max(max_active, active)
            try:
                # 稍微停顿以重叠多线程并发窗口
                import time

                time.sleep(0.02)
                return orig_scrypt(*args, **kwargs)
            finally:
                with guard:
                    active -= 1

        barrier = threading.Barrier(6)
        results: list[bool] = []
        res_lock = threading.Lock()

        def _worker() -> None:
            barrier.wait()
            ok = CryptoBox.verify_password("BoundTestPass_1", pw_hash)
            with res_lock:
                results.append(ok)

        with patch("server.crypto.hashlib.scrypt", side_effect=tracked_scrypt):
            threads = [threading.Thread(target=_worker) for _ in range(6)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=15)

        self.assertEqual(results, [True] * 6)
        self.assertGreaterEqual(max_active, 2)
        self.assertLessEqual(max_active, 3)

    def test_legal_document_contains_four_required_sections(self) -> None:
        from server.legal import LEGAL_SECTIONS, LEGAL_VERSION, get_legal_document

        self.assertEqual(LEGAL_VERSION, "2026-12-17-v1")
        self.assertEqual(len(LEGAL_SECTIONS), 4)

        doc = get_legal_document()
        self.assertEqual(doc["version"], LEGAL_VERSION)
        self.assertEqual(len(doc["sections"]), 4)

        # 返回副本应防外部原地修改污染常量
        doc["sections"][0]["title"] = "mutated"
        self.assertNotEqual(LEGAL_SECTIONS[0]["title"], "mutated")

        flattened = json.dumps(LEGAL_SECTIONS, ensure_ascii=False)
        self.assertIn("单设备互斥登录", flattened)
        self.assertIn("物理销毁", flattened)
        self.assertIn("AES-256-GCM", flattened)
        self.assertIn("不存储完整明文手机号", flattened)


if __name__ == "__main__":
    unittest.main()
