# -*- coding: utf-8 -*-
"""
20 位公私钥（Ed25519）+ 秒级时间戳 SIV 加密注册码引擎：
- 严格 20 位 Crockford Base32 字符（100 bit，剔除易混淆字符 I/L/O/U，支持展示分组 XXXXX-XXXXX-XXXXX-XXXXX）；
- 60-bit 载荷明文（协议版本 2b + 套餐类型 3b + 相对 2025-01-01T00:00:00Z 秒级时间戳 30b + 授权天数 11b + 随机盐 14b）；
- Ed25519 私钥签发完整 64 字节（512 bit）确定性数字签名并随码入库防篡改；
- 40-bit 签名绑定标签 `SHA256("LKY-TAG-V1|" || sig)[:5]` 作为合成 IV 对 60-bit 载荷执行 SIV 流加密，外观完全随机不可预测；
- 验签同时校验：20 位格式解密、版本与时钟合理性、40-bit 标签绑定、Ed25519 公钥完整非对称验签及库内套餐/天数一致性。
"""
from __future__ import annotations

import base64
import binascii
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import re
import secrets as std_secrets
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from server.config import SHANGHAI_TZ, now_shanghai
from server.crypto import CryptoBox
from server.db import Database
from src.lynkco.common import register_secret_value

_CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_CROCKFORD_DECODE_MAP: dict[str, int] = {ch: idx for idx, ch in enumerate(_CROCKFORD_ALPHABET)}
_CROCKFORD_DECODE_MAP.update({"O": 0, "I": 1, "L": 1})

_EPOCH_UTC = datetime(2025, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
_EPOCH_TS = int(_EPOCH_UTC.timestamp())
_MAX_OFFSET_SEC = (1 << 30) - 1  # ~34 年（2025-01-01 至 2059-01）
_MAX_DURATION_DAYS = (1 << 11) - 1  # 2047 天
_MAX_NONCE = (1 << 14) - 1
_SCHEMA_VERSION = 1

_SIGN_DOMAIN = b"LKY-INVITE-V1|"
_TAG_DOMAIN = b"LKY-TAG-V1|"
_MASK_DOMAIN = b"LKY-MASK-V1|"
_KID_DOMAIN = b"LKY-KID-V1|"

_SETTING_PRIV_ENC_KEY = "invite_ed25519_priv_enc"
_HEX_64_RE = re.compile(r"^[0-9a-fA-F]{64}$")

PLAN_CODE_TO_NAME: dict[int, str] = {
    1: "monthly",
    2: "annual",
    3: "trial",
    4: "custom",
    5: "lifetime",
}
PLAN_NAME_TO_CODE: dict[str, int] = {name: code for code, name in PLAN_CODE_TO_NAME.items()}
PLAN_LABELS: dict[str, str] = {
    "monthly": "月度授权",
    "annual": "年度授权",
    "trial": "短期体验",
    "custom": "自定义时长",
    "lifetime": "永久成员",
    "legacy": "永久成员",
}
PLAN_DEFAULT_DAYS: dict[str, int] = {
    "monthly": 31,
    "annual": 365,
    "trial": 7,
    "custom": 30,
    "lifetime": 0,
}


@dataclass(frozen=True)
class DecodedInviteCode:
    code: str
    formatted_code: str
    version: int
    plan_type: str
    plan_label: str
    issued_at: datetime
    issued_ts: int
    duration_days: int
    nonce: int
    tag_bytes: bytes
    payload_bytes: bytes


@dataclass(frozen=True)
class IssuedInviteCode:
    code: str
    formatted_code: str
    plan_type: str
    plan_label: str
    duration_days: int
    issued_at: str
    signature_b64: str
    key_id: str


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64u_decode(text: str) -> bytes:
    cleaned = (text or "").strip()
    if not cleaned:
        raise ValueError("Base64 字符串不能为空")
    norm = cleaned.replace("-", "+").replace("_", "/")
    padded = norm + ("=" * (-len(norm) % 4))
    return base64.b64decode(padded, validate=True)


def format_invite_code(code: str) -> str:
    """将 20 位注册码格式化为 4 组 XXXXX-XXXXX-XXXXX-XXXXX 便于阅读，其他旧码原样返回。"""
    cleaned = str(code or "").strip()
    compact = re.sub(r"[\s-]+", "", cleaned).upper()
    if len(compact) == 20 and all(ch in _CROCKFORD_DECODE_MAP for ch in compact):
        canonical = "".join(_CROCKFORD_ALPHABET[_CROCKFORD_DECODE_MAP[ch]] for ch in compact)
        return "-".join(canonical[i : i + 5] for i in range(0, 20, 5))
    return cleaned


def normalize_invite_code(raw: str) -> str:
    """
    规范化用户输入的注册码：
    - 若去除空白与连字符后为 20 位有效 Crockford Base32 字符，归一化为严格 20 位大写标准码；
    - 否则保持原样去首尾空白（用于向后兼容历史自定义旧码）。
    """
    cleaned = str(raw or "").strip()
    if not cleaned:
        return ""
    compact = re.sub(r"[\s-]+", "", cleaned).upper()
    if len(compact) == 20 and all(ch in _CROCKFORD_DECODE_MAP for ch in compact):
        return "".join(_CROCKFORD_ALPHABET[_CROCKFORD_DECODE_MAP[ch]] for ch in compact)
    return cleaned


def looks_like_encrypted_code(code: str) -> bool:
    """判断归一化后的注册码是否符合 20 位 Crockford Base32 形态。"""
    norm = normalize_invite_code(code)
    return len(norm) == 20 and all(ch in _CROCKFORD_ALPHABET for ch in norm)


def _encode_base32_100bit(val: int) -> str:
    if val < 0 or val >= (1 << 100):
        raise ValueError("100-bit 编码值越界")
    return "".join(_CROCKFORD_ALPHABET[(val >> (5 * (19 - i))) & 0x1F] for i in range(20))


def _decode_base32_100bit(code: str) -> int:
    norm = normalize_invite_code(code)
    if len(norm) != 20:
        raise ValueError("加密注册码长度必须为 20 位")
    val = 0
    for ch in norm:
        digit = _CROCKFORD_DECODE_MAP.get(ch)
        if digit is None:
            raise ValueError(f"注册码包含非法字符：{ch}")
        val = (val << 5) | digit
    return val


def _pack_payload(
    *,
    version: int,
    plan_code: int,
    issued_offset_sec: int,
    duration_days: int,
    nonce: int,
) -> int:
    if not (0 <= version <= 3):
        raise ValueError("协议版本越界")
    if plan_code not in PLAN_CODE_TO_NAME:
        raise ValueError("无效套餐编码")
    if not (0 <= issued_offset_sec <= _MAX_OFFSET_SEC):
        raise ValueError("签发时间戳超出 30-bit 编码范围")
    if not (0 <= duration_days <= _MAX_DURATION_DAYS):
        raise ValueError(f"授权天数须在 0-{_MAX_DURATION_DAYS} 之间")
    if not (0 <= nonce <= _MAX_NONCE):
        raise ValueError("随机盐超出范围")
    return (
        ((version & 0x3) << 58)
        | ((plan_code & 0x7) << 55)
        | ((issued_offset_sec & _MAX_OFFSET_SEC) << 25)
        | ((duration_days & _MAX_DURATION_DAYS) << 14)
        | (nonce & _MAX_NONCE)
    )


def _unpack_payload(payload_60: int) -> tuple[int, int, int, int, int]:
    version = (payload_60 >> 58) & 0x3
    plan_code = (payload_60 >> 55) & 0x7
    issued_offset_sec = (payload_60 >> 25) & _MAX_OFFSET_SEC
    duration_days = (payload_60 >> 14) & _MAX_DURATION_DAYS
    nonce = payload_60 & _MAX_NONCE
    return version, plan_code, issued_offset_sec, duration_days, nonce


def _derive_key_id(pubkey_raw: bytes) -> bytes:
    return hashlib.sha256(_KID_DOMAIN + pubkey_raw).digest()[:8]


def _derive_mask_60(pubkey_raw: bytes, tag_bytes: bytes) -> int:
    digest = hashlib.sha256(_MASK_DOMAIN + pubkey_raw + tag_bytes).digest()[:8]
    return int.from_bytes(digest, "big") >> 4


def _derive_tag_40(sig_bytes: bytes) -> bytes:
    return hashlib.sha256(_TAG_DOMAIN + sig_bytes).digest()[:5]


def _parse_private_key_input(raw: str) -> Ed25519PrivateKey:
    cleaned = (raw or "").strip()
    if not cleaned:
        raise ValueError("Ed25519 私钥不能为空")
    if "BEGIN PRIVATE KEY" in cleaned:
        key = serialization.load_pem_private_key(cleaned.encode("utf-8"), password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError("PEM 私钥不是有效的 Ed25519 私钥")
        return key
    if _HEX_64_RE.fullmatch(cleaned):
        raw_bytes = bytes.fromhex(cleaned)
    else:
        raw_bytes = _b64u_decode(cleaned)
    if len(raw_bytes) != 32:
        raise ValueError("Ed25519 原始私钥种子必须为 32 字节")
    return Ed25519PrivateKey.from_private_bytes(raw_bytes)


class InviteCryptoManager:
    """管理 Ed25519 邀请码公私钥对持久化、20 位加密签发、时间戳解密与公钥防篡改验签。"""

    def __init__(
        self,
        db: Database,
        crypto: CryptoBox,
        *,
        env_private_key: str = "",
    ) -> None:
        self._db = db
        self._crypto = crypto
        self._private_key = self._load_or_init_private_key(env_private_key)
        self._public_key: Ed25519PublicKey = self._private_key.public_key()
        self._pubkey_raw: bytes = self._public_key.public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        self._key_id_bytes: bytes = _derive_key_id(self._pubkey_raw)
        self._key_id: str = self._key_id_bytes.hex()

    def _load_or_init_private_key(self, env_private_key: str) -> Ed25519PrivateKey:
        cleaned_env = (env_private_key or "").strip()
        if cleaned_env:
            register_secret_value(cleaned_env)
            return _parse_private_key_input(cleaned_env)

        stored_enc = self._db.get_setting(_SETTING_PRIV_ENC_KEY, "")
        if stored_enc:
            seed_b64 = self._crypto.decrypt_field(
                stored_enc,
                table="system_settings",
                record_id=_SETTING_PRIV_ENC_KEY,
                column="value",
            )
            seed_bytes = _b64u_decode(seed_b64)
            return Ed25519PrivateKey.from_private_bytes(seed_bytes)

        generated = Ed25519PrivateKey.generate()
        seed_bytes = generated.private_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PrivateFormat.Raw,
            encryption_algorithm=serialization.NoEncryption(),
        )
        seed_b64 = _b64u_encode(seed_bytes)
        register_secret_value(seed_b64)
        enc_val = self._crypto.encrypt_field(
            seed_b64,
            table="system_settings",
            record_id=_SETTING_PRIV_ENC_KEY,
            column="value",
        )
        now_iso = now_shanghai().isoformat()
        with self._db.transaction() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO system_settings (key, value, updated_at)
                VALUES (?, ?, ?)
                """,
                (_SETTING_PRIV_ENC_KEY, enc_val, now_iso),
            )
            final_enc = self._db.get_setting(_SETTING_PRIV_ENC_KEY, "", conn=conn)
        final_seed = _b64u_decode(
            self._crypto.decrypt_field(
                final_enc,
                table="system_settings",
                record_id=_SETTING_PRIV_ENC_KEY,
                column="value",
            )
        )
        return Ed25519PrivateKey.from_private_bytes(final_seed)

    @property
    def key_id(self) -> str:
        return self._key_id

    @property
    def public_key_raw(self) -> bytes:
        return self._pubkey_raw

    def get_public_key_info(self) -> dict[str, Any]:
        """导出非敏感的 Ed25519 公钥元信息供管理员控制台展示或外部验签核对。"""
        pem_text = self._public_key.public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("ascii")
        return {
            "algorithm": "Ed25519 + SIV-60/Tag-40 (Crockford Base32 20-char)",
            "key_id": self._key_id,
            "public_key_hex": self._pubkey_raw.hex(),
            "public_key_pem": pem_text.strip(),
            "code_length": 20,
            "epoch_utc": _EPOCH_UTC.isoformat(),
        }

    def issue_code(
        self,
        *,
        plan_type: str = "monthly",
        duration_days: int | None = None,
        issued_at: datetime | None = None,
    ) -> IssuedInviteCode:
        """使用 Ed25519 私钥 + 秒级时间戳签发严格 20 位加密注册码及完整 64B 非对称签名。"""
        plan_norm = str(plan_type or "custom").strip().lower()
        if plan_norm not in PLAN_NAME_TO_CODE:
            raise ValueError(f"不支持的套餐类型：{plan_type}")
        plan_code = PLAN_NAME_TO_CODE[plan_norm]

        resolved_days = (
            PLAN_DEFAULT_DAYS[plan_norm] if duration_days is None else int(duration_days)
        )
        if plan_norm == "lifetime":
            resolved_days = 0
        if not (0 <= resolved_days <= _MAX_DURATION_DAYS):
            raise ValueError(f"授权天数须在 0-{_MAX_DURATION_DAYS} 之间")

        now_dt = issued_at if issued_at is not None else now_shanghai()
        if now_dt.tzinfo is None:
            now_dt = now_dt.replace(tzinfo=SHANGHAI_TZ)
        now_cst = now_dt.astimezone(SHANGHAI_TZ)
        issued_ts = int(now_cst.timestamp())
        offset_sec = issued_ts - _EPOCH_TS
        if offset_sec < 0 or offset_sec > _MAX_OFFSET_SEC:
            raise ValueError("签发时间超出注册码编码纪元范围（2025-2059）")

        nonce = std_secrets.randbelow(_MAX_NONCE + 1)
        payload_60 = _pack_payload(
            version=_SCHEMA_VERSION,
            plan_code=plan_code,
            issued_offset_sec=offset_sec,
            duration_days=resolved_days,
            nonce=nonce,
        )
        payload_bytes = payload_60.to_bytes(8, "big")
        sign_msg = _SIGN_DOMAIN + self._key_id_bytes + payload_bytes
        sig_bytes = self._private_key.sign(sign_msg)
        tag_bytes = _derive_tag_40(sig_bytes)
        mask_60 = _derive_mask_60(self._pubkey_raw, tag_bytes)
        cipher_60 = payload_60 ^ mask_60
        token_100 = (cipher_60 << 40) | int.from_bytes(tag_bytes, "big")
        code_20 = _encode_base32_100bit(token_100)

        return IssuedInviteCode(
            code=code_20,
            formatted_code=format_invite_code(code_20),
            plan_type=plan_norm,
            plan_label=PLAN_LABELS[plan_norm],
            duration_days=resolved_days,
            issued_at=now_cst.isoformat(),
            signature_b64=_b64u_encode(sig_bytes),
            key_id=self._key_id,
        )

    def decode_code(
        self,
        code: str,
        *,
        now_dt: datetime | None = None,
        max_future_skew_sec: int = 300,
    ) -> DecodedInviteCode:
        """解密 20 位密文码，还原版本、套餐、秒级时间戳、授权天数与绑定标签。"""
        norm = normalize_invite_code(code)
        token_100 = _decode_base32_100bit(norm)
        cipher_60 = token_100 >> 40
        tag_int = token_100 & ((1 << 40) - 1)
        tag_bytes = tag_int.to_bytes(5, "big")
        mask_60 = _derive_mask_60(self._pubkey_raw, tag_bytes)
        payload_60 = cipher_60 ^ mask_60

        version, plan_code, issued_offset_sec, duration_days, nonce = _unpack_payload(payload_60)
        if version != _SCHEMA_VERSION:
            raise ValueError("注册码版本不合法或密文校验失败")
        plan_type = PLAN_CODE_TO_NAME.get(plan_code)
        if plan_type is None:
            raise ValueError("注册码套餐字段不合法或密文校验失败")

        issued_ts = _EPOCH_TS + issued_offset_sec
        issued_cst = datetime.fromtimestamp(issued_ts, tz=SHANGHAI_TZ)
        if now_dt is not None:
            ref_dt = now_dt if now_dt.tzinfo is not None else now_dt.replace(tzinfo=SHANGHAI_TZ)
            if issued_ts > int(ref_dt.timestamp()) + int(max_future_skew_sec):
                raise ValueError("注册码内嵌时间戳超前于当前时钟，疑似篡改")

        return DecodedInviteCode(
            code=norm,
            formatted_code=format_invite_code(norm),
            version=version,
            plan_type=plan_type,
            plan_label=PLAN_LABELS[plan_type],
            issued_at=issued_cst,
            issued_ts=issued_ts,
            duration_days=duration_days,
            nonce=nonce,
            tag_bytes=tag_bytes,
            payload_bytes=payload_60.to_bytes(8, "big"),
        )

    def verify_stored_code(
        self,
        code: str,
        *,
        signature_b64: str,
        key_id: str,
        expected_plan_type: str | None = None,
        expected_duration_days: int | None = None,
        now_dt: datetime | None = None,
    ) -> DecodedInviteCode:
        """
        使用 Ed25519 公钥执行完整三层防篡改验签：
        1. 解密 20 位密文码并校验时间戳；
        2. 验证 64B Ed25519 非对称数字签名及 40-bit 签名绑定标签；
        3. 校验数据库套餐/授权天数与密文内嵌声明严格一致。
        """
        if not key_id or not hmac.compare_digest(str(key_id), self._key_id):
            raise ValueError("注册码密钥指纹（key_id）不匹配")
        decoded = self.decode_code(code, now_dt=now_dt)
        try:
            sig_bytes = _b64u_decode(signature_b64)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("注册码签名格式损坏") from exc
        if len(sig_bytes) != 64:
            raise ValueError("Ed25519 签名长度非法")

        expected_tag = _derive_tag_40(sig_bytes)
        if not hmac.compare_digest(expected_tag, decoded.tag_bytes):
            raise ValueError("注册码 40-bit 密文标签与数字签名不匹配")

        sign_msg = _SIGN_DOMAIN + self._key_id_bytes + decoded.payload_bytes
        try:
            self._public_key.verify(sig_bytes, sign_msg)
        except InvalidSignature as exc:
            raise ValueError("Ed25519 公钥验签失败，注册码或签名已被篡改") from exc

        if expected_plan_type is not None and decoded.plan_type != str(expected_plan_type):
            raise ValueError("注册码套餐字段与密文签发声明不一致")
        if expected_duration_days is not None and decoded.duration_days != int(expected_duration_days):
            raise ValueError("注册码授权天数与密文签发声明不一致")
        return decoded
