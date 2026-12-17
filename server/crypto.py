# -*- coding: utf-8 -*-
"""
密码学与会话安全原语模块：
- 主密钥解码（支持 64 位 Hex 与 32 字节标准/URL-safe Base64）；
- HKDF-SHA256 域分离派生（字段加密 / 盲索引 / 会话签名 / CSRF）；
- AES-256-GCM 字段级强加密（12B 随机 Nonce + 表/行/列 AAD 强绑定）；
- scrypt 管理密码哈希与恒定时间校验；
- HMAC-SHA256 会话 Cookie 签发/验签与 Double-Submit CSRF Token。
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import math
import re
import secrets
import threading
import time
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_HKDF_SALT = b"lynkco-server-hkdf-v1"
_INFO_FIELD_ENC = b"field-encryption-v1"
_INFO_BLIND_IDX = b"blind-index-v1"
_INFO_SESSION_SIGN = b"session-signing-v1"
_INFO_CSRF_TOKEN = b"csrf-token-v1"

_CIPHERTEXT_PREFIX = "v1"
_NONCE_BYTES = 12
_GCM_TAG_BYTES = 16

_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_SALT_BYTES = 16
_SCRYPT_DK_BYTES = 32
_SCRYPT_MAXMEM = 64 * 1024 * 1024
_SCRYPT_SEMAPHORE = threading.Semaphore(3)

_MAX_SESSION_TOKEN_LEN = 4096
_MAX_CSRF_TOKEN_LEN = 256
_HEX_64_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_B64_CHARS_RE = re.compile(r"^[A-Za-z0-9+/_-]+={0,2}$")


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64u_decode(text: str) -> bytes:
    if not isinstance(text, str) or not text:
        raise ValueError("Base64 数据不能为空")
    if not _B64_CHARS_RE.fullmatch(text):
        raise ValueError("非法 Base64 字符")
    normalized = text.replace("-", "+").replace("_", "/")
    padded = normalized + ("=" * (-len(normalized) % 4))
    return base64.b64decode(padded, validate=True)


def decode_master_key(raw: str) -> bytes:
    """
    解码 `SERVER_MASTER_KEY`，支持 64 位 Hex 或 32 字节标准/URL-safe Base64。
    长度必须严格为 32 字节，否则抛出 ValueError 并提示生成命令。
    """
    hint = "请使用 `openssl rand -base64 32`（或 64 位 Hex）生成 32 字节 SERVER_MASTER_KEY"
    if not isinstance(raw, str):
        raise ValueError(f"SERVER_MASTER_KEY 无效：{hint}")
    cleaned = raw.strip()
    if not cleaned:
        raise ValueError(f"SERVER_MASTER_KEY 不能为空：{hint}")

    if _HEX_64_RE.fullmatch(cleaned):
        key_bytes = bytes.fromhex(cleaned)
    else:
        try:
            key_bytes = _b64u_decode(cleaned)
        except (ValueError, binascii.Error) as exc:
            raise ValueError(f"SERVER_MASTER_KEY 格式非法：{hint}") from exc

    if len(key_bytes) != 32:
        raise ValueError(
            f"SERVER_MASTER_KEY 解码长度必须为 32 字节（当前 {len(key_bytes)} 字节）：{hint}"
        )
    return key_bytes


def _hkdf_derive(master_key: bytes, info: bytes) -> bytes:
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=_HKDF_SALT,
        info=info,
    )
    return hkdf.derive(master_key)


def _build_aad(table: str, record_id: str, column: str) -> bytes:
    if not table or not record_id or not column:
        raise ValueError("AAD 绑定参数 table / record_id / column 均不能为空")
    return f"{table}:{record_id}:{column}".encode("utf-8")


class CryptoBox:
    """基于单一 32 字节主密钥的域分离加密与签名容器。"""

    def __init__(self, master_key_bytes: bytes) -> None:
        if not isinstance(master_key_bytes, (bytes, bytearray)) or len(master_key_bytes) != 32:
            raise ValueError("CryptoBox 主密钥必须为恰好 32 字节")
        root = bytes(master_key_bytes)
        self._k_enc = _hkdf_derive(root, _INFO_FIELD_ENC)
        self._k_idx = _hkdf_derive(root, _INFO_BLIND_IDX)
        self._k_sess = _hkdf_derive(root, _INFO_SESSION_SIGN)
        self._k_csrf = _hkdf_derive(root, _INFO_CSRF_TOKEN)
        self._aesgcm = AESGCM(self._k_enc)

    def encrypt_field(
        self,
        plaintext: str,
        *,
        table: str,
        record_id: str,
        column: str,
    ) -> str:
        """使用 AES-256-GCM 加密字符串字段，空串原样返回空串。"""
        if not isinstance(plaintext, str):
            raise TypeError("encrypt_field 仅支持 str 类型明文")
        if plaintext == "":
            return ""
        aad = _build_aad(table, record_id, column)
        nonce = secrets.token_bytes(_NONCE_BYTES)
        ct_tag = self._aesgcm.encrypt(nonce, plaintext.encode("utf-8"), aad)
        return f"{_CIPHERTEXT_PREFIX}:{_b64u_encode(nonce)}:{_b64u_encode(ct_tag)}"

    def decrypt_field(
        self,
        ciphertext: str,
        *,
        table: str,
        record_id: str,
        column: str,
    ) -> str:
        """解密 AES-256-GCM 字段并校验 AAD，空串原样返回空串。"""
        if not isinstance(ciphertext, str):
            raise TypeError("decrypt_field 仅支持 str 类型密文")
        if ciphertext == "":
            return ""
        parts = ciphertext.split(":")
        if len(parts) != 3 or parts[0] != _CIPHERTEXT_PREFIX:
            raise ValueError("密文信封格式非法")
        nonce = _b64u_decode(parts[1])
        ct_tag = _b64u_decode(parts[2])
        if len(nonce) != _NONCE_BYTES or len(ct_tag) < _GCM_TAG_BYTES:
            raise ValueError("密文长度或 Nonce 长度非法")
        aad = _build_aad(table, record_id, column)
        plain_bytes = self._aesgcm.decrypt(nonce, ct_tag, aad)
        return plain_bytes.decode("utf-8")

    def blind_index(self, namespace: str, value: str) -> str:
        """生成带命名空间隔离的 HMAC-SHA256 盲索引（64 位小写 Hex）。"""
        if not namespace:
            raise ValueError("blind_index namespace 不能为空")
        msg = f"{namespace}:{value}".encode("utf-8")
        return hmac.new(self._k_idx, msg, hashlib.sha256).hexdigest()

    @staticmethod
    def hash_password(password: str) -> str:
        """使用 scrypt(n=16384, r=8, p=1) 生成带随机盐的可验证密码哈希。"""
        if not isinstance(password, str) or not password:
            raise ValueError("密码不能为空")
        salt = secrets.token_bytes(_SCRYPT_SALT_BYTES)
        with _SCRYPT_SEMAPHORE:
            dk = hashlib.scrypt(
                password.encode("utf-8"),
                salt=salt,
                n=_SCRYPT_N,
                r=_SCRYPT_R,
                p=_SCRYPT_P,
                maxmem=_SCRYPT_MAXMEM,
                dklen=_SCRYPT_DK_BYTES,
            )
        return (
            f"scrypt$n={_SCRYPT_N}$r={_SCRYPT_R}$p={_SCRYPT_P}"
            f"${_b64u_encode(salt)}${_b64u_encode(dk)}"
        )

    @staticmethod
    def verify_password(password: str, stored: str) -> bool:
        """恒定时间比对 scrypt 密码哈希，格式非法时安全返回 False。"""
        if not isinstance(password, str) or not password:
            return False
        if not isinstance(stored, str) or not stored:
            return False
        parts = stored.split("$")
        if len(parts) != 6 or parts[0] != "scrypt":
            return False
        try:
            n_str, r_str, p_str = parts[1], parts[2], parts[3]
            if not (n_str.startswith("n=") and r_str.startswith("r=") and p_str.startswith("p=")):
                return False
            n_val = int(n_str[2:])
            r_val = int(r_str[2:])
            p_val = int(p_str[2:])
            if (
                n_val < 1024
                or n_val > 65536
                or (n_val & (n_val - 1)) != 0
                or not (1 <= r_val <= 16)
                or not (1 <= p_val <= 8)
                or 128 * n_val * r_val > _SCRYPT_MAXMEM
            ):
                return False
            salt = _b64u_decode(parts[4])
            expected_dk = _b64u_decode(parts[5])
            if not (1 <= len(salt) <= 64) or len(expected_dk) != _SCRYPT_DK_BYTES:
                return False
            with _SCRYPT_SEMAPHORE:
                actual_dk = hashlib.scrypt(
                    password.encode("utf-8"),
                    salt=salt,
                    n=n_val,
                    r=r_val,
                    p=p_val,
                    maxmem=_SCRYPT_MAXMEM,
                    dklen=_SCRYPT_DK_BYTES,
                )
            return hmac.compare_digest(expected_dk, actual_dk)
        except (ValueError, TypeError, binascii.Error):
            return False

    def sign_session(self, payload: dict[str, Any]) -> str:
        """签发带 HMAC-SHA256 完整性的会话 Cookie 载荷。"""
        if not isinstance(payload, dict):
            raise TypeError("session payload 必须为 dict")
        raw = json.dumps(
            payload,
            separators=(",", ":"),
            sort_keys=True,
            ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8")
        body_b64 = _b64u_encode(raw)
        sig = hmac.new(self._k_sess, body_b64.encode("ascii"), hashlib.sha256).digest()
        return f"{body_b64}.{_b64u_encode(sig)}"

    def verify_session(
        self,
        token: str,
        *,
        now_ts: int | None = None,
    ) -> dict[str, Any] | None:
        """验签并检查过期时间，任何畸形/篡改/过期均静默返回 None。"""
        if not isinstance(token, str) or not token or len(token) > _MAX_SESSION_TOKEN_LEN:
            return None
        if "." not in token:
            return None
        body_b64, sig_b64 = token.split(".", 1)
        if not body_b64 or not sig_b64 or "." in sig_b64:
            return None
        try:
            actual_sig = _b64u_decode(sig_b64)
            if len(actual_sig) != 32:
                return None
            expected_sig = hmac.new(
                self._k_sess,
                body_b64.encode("ascii"),
                hashlib.sha256,
            ).digest()
            if not hmac.compare_digest(expected_sig, actual_sig):
                return None
            body_bytes = _b64u_decode(body_b64)
            data = json.loads(body_bytes.decode("utf-8"))
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError, binascii.Error):
            return None

        if not isinstance(data, dict):
            return None

        if "exp" in data:
            exp = data["exp"]
            if isinstance(exp, bool) or not isinstance(exp, (int, float)) or not math.isfinite(exp):
                return None
            current_ts = int(time.time()) if now_ts is None else now_ts
            if current_ts >= exp:
                return None

        return data

    def issue_csrf_token(self) -> str:
        """签发带 K_CSRF HMAC 保护的 Double-Submit CSRF Token。"""
        nonce_b64 = _b64u_encode(secrets.token_bytes(16))
        sig = hmac.new(self._k_csrf, nonce_b64.encode("ascii"), hashlib.sha256).digest()
        return f"{nonce_b64}.{_b64u_encode(sig)}"

    def verify_csrf_token(self, cookie_val: str, header_val: str) -> bool:
        """校验 Cookie 与请求头 CSRF Token 一致性及服务端 HMAC 签名。"""
        if (
            not isinstance(cookie_val, str)
            or not isinstance(header_val, str)
            or not cookie_val
            or not header_val
            or len(cookie_val) > _MAX_CSRF_TOKEN_LEN
            or len(header_val) > _MAX_CSRF_TOKEN_LEN
        ):
            return False
        if not hmac.compare_digest(cookie_val, header_val):
            return False
        if "." not in cookie_val:
            return False
        nonce_b64, sig_b64 = cookie_val.split(".", 1)
        if not nonce_b64 or not sig_b64 or "." in sig_b64:
            return False
        try:
            actual_sig = _b64u_decode(sig_b64)
            if len(actual_sig) != 32:
                return False
            expected_sig = hmac.new(
                self._k_csrf,
                nonce_b64.encode("ascii"),
                hashlib.sha256,
            ).digest()
            return hmac.compare_digest(expected_sig, actual_sig)
        except (ValueError, binascii.Error):
            return False
