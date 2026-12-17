# -*- coding: utf-8 -*-
"""
离线单元测试：纯 Python 官方 APK 切片密钥提取模块（src/lynkco/keyvault.py）。
"""
from __future__ import annotations

import io
import os
import re
import struct
import unittest
import zipfile
from typing import Any

from src.lynkco import common


def _encode_keyvault_table(
    slots: list[tuple[str, str, str]],
    *,
    table_offset: int = 0x1130,
    total_size: int = 0x3000,
) -> bytes:
    """构造合规 4 槽位 XOR 编码 `libkeyvault.so` 模拟二进制。"""
    entry_size = 0x7C
    min_size = table_offset + len(slots) * entry_size + 4
    buf = bytearray(max(total_size, min_size + 64))

    for idx, (app_code, app_key, app_secret) in enumerate(slots):
        entry = table_offset + idx * entry_size
        code_b = app_code.encode("ascii")
        key_b = app_key.encode("ascii")
        sec_b = app_secret.encode("ascii")

        assert 1 <= len(code_b) <= 11
        assert len(key_b) == 9
        assert len(sec_b) == 32

        struct.pack_into("<I", buf, entry, idx + 1)
        struct.pack_into("<I", buf, entry + 0x1C, len(code_b))
        struct.pack_into("<I", buf, entry + 0x34, len(key_b))
        struct.pack_into("<I", buf, entry + 0x78, len(sec_b))

        # 使用确定性非零伪随机掩码字节执行 XOR 编码
        for i, b in enumerate(code_b):
            mask = (0xA5 + idx * 13 + i * 7) & 0xFF
            buf[entry + 0x0F + i] = mask
            buf[entry + 4 + i] = b ^ mask

        for i, b in enumerate(key_b):
            mask = (0x5A + idx * 17 + i * 11) & 0xFF
            buf[entry + 0x29 + i] = mask
            buf[entry + 0x20 + i] = b ^ mask

        for i, b in enumerate(sec_b):
            mask = (0x3C + idx * 19 + i * 5) & 0xFF
            buf[entry + 0x58 + i] = mask
            buf[entry + 0x38 + i] = b ^ mask

    struct.pack_into("<I", buf, table_offset + len(slots) * entry_size, len(slots))
    return bytes(buf)


def _sample_slots() -> list[tuple[str, str, str]]:
    return [
        ("code_prod_1", "100000001", "TestProdSecret0123456789ABCDEFGH"),
        ("code_slot_2", "200000002", "TestSlot2Secret123456789ABCDEFGH"),
        ("code_slot_3", "300000003", "TestSlot3Secret123456789ABCDEFGH"),
        ("code_slot_4", "400000004", "TestSlot4Secret123456789ABCDEFGH"),
    ]


class _FakeResponse:
    def __init__(
        self,
        status_code: int,
        *,
        content: bytes = b"",
        headers: dict[str, str] | None = None,
        json_data: Any = None,
    ) -> None:
        self.status_code = status_code
        self.content = content
        self.headers = headers or {}
        self._json_data = json_data

    def json(self) -> Any:
        return self._json_data

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")


class _MockRangeSession:
    """支持 HTTP Range 与版本探测 JSON 的离线 Mock Session。"""

    def __init__(
        self,
        *,
        apk_blobs: dict[str, bytes] | None = None,
        version_info: dict[str, Any] | None = None,
    ) -> None:
        self.trust_env = True
        self.apk_blobs = apk_blobs or {}
        self.version_info = version_info
        self.requests_log: list[tuple[str, dict[str, str]]] = []

    def get(
        self,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        timeout: int = 30,
    ) -> _FakeResponse:
        del timeout
        req_headers = dict(headers or {})
        self.requests_log.append((url, req_headers))

        if url.endswith("/app/newest/info"):
            if self.version_info is None:
                return _FakeResponse(404)
            return _FakeResponse(200, json_data=self.version_info)

        blob = self.apk_blobs.get(url)
        if blob is None:
            return _FakeResponse(404)

        range_header = ""
        for k, v in req_headers.items():
            if k.lower() == "range":
                range_header = v
                break

        m = re.fullmatch(r"bytes=(\d+)-(\d+)", range_header.strip(), re.I)
        if not m:
            return _FakeResponse(200, content=blob)

        start = int(m.group(1))
        end = min(int(m.group(2)), len(blob) - 1)
        if start < 0 or start >= len(blob) or end < start:
            return _FakeResponse(416)
        chunk = blob[start : end + 1]
        return _FakeResponse(
            206,
            content=chunk,
            headers={"Content-Range": f"bytes {start}-{end}/{len(blob)}"},
        )

    def close(self) -> None:
        return None


def _build_mock_apk(
    so_bytes: bytes,
    *,
    compression: int,
    entry_name: str = "lib/arm64-v8a/libkeyvault.so",
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=compression) as zf:
        # 写入较大不可压缩前置文件与后置干扰文件，验证 Range 切片不会拉取整包
        zf.writestr("AndroidManifest.xml", b"<manifest package='example.lynkco'/>" * 16)
        zf.writestr("classes.dex", os.urandom(128 * 1024))
        zf.writestr(entry_name, so_bytes)
        zf.writestr("resources.arsc", b"ARSC" * 512)
    return buf.getvalue()


class TestKeyVaultExtractor(unittest.TestCase):
    def setUp(self) -> None:
        common.clear_registered_secrets()

    def tearDown(self) -> None:
        common.clear_registered_secrets()

    def test_extract_keyvault_fixed_offset_and_fallback_scan(self) -> None:
        from src.lynkco.keyvault import extract_keyvault_from_so

        slots = _sample_slots()

        # 1) 固定偏移 0x1130 精确命中槽位 1
        so_fixed = _encode_keyvault_table(slots, table_offset=0x1130)
        res_fixed = extract_keyvault_from_so(so_fixed)
        self.assertEqual(res_fixed["nativeAppKey"], "100000001")
        self.assertEqual(res_fixed["nativeAppSecret"], "TestProdSecret0123456789ABCDEFGH")
        self.assertEqual(res_fixed["slotCount"], 4)
        self.assertEqual(res_fixed["matchedOffset"], 0x1130)

        # 2) 漂移偏移 0x1540 触发 4 字节对齐扫描并支持 app_key / app_code 筛选
        so_shifted = _encode_keyvault_table(slots, table_offset=0x1540)
        res_shifted = extract_keyvault_from_so(so_shifted)
        self.assertEqual(res_shifted["nativeAppKey"], "100000001")
        self.assertEqual(res_shifted["matchedOffset"], 0x1540)

        res_filtered = extract_keyvault_from_so(
            so_shifted, app_key="300000003", app_code="code_slot_3"
        )
        self.assertEqual(res_filtered["nativeAppKey"], "300000003")
        self.assertEqual(res_filtered["nativeAppSecret"], "TestSlot3Secret123456789ABCDEFGH")

    def test_fetch_zip_entry_by_range_stored_and_deflated(self) -> None:
        from src.lynkco.keyvault import KEYVAULT_ENTRY_PATH, fetch_zip_entry_by_range

        so_bytes = _encode_keyvault_table(_sample_slots(), table_offset=0x1130)
        for compression in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            with self.subTest(compression=compression):
                apk_bytes = _build_mock_apk(so_bytes, compression=compression)
                apk_url = "https://app-cdn.lynkco.com/android/lynkco-64-v4.3.3.apk"
                session = _MockRangeSession(apk_blobs={apk_url: apk_bytes})

                result = fetch_zip_entry_by_range(
                    apk_url,
                    KEYVAULT_ENTRY_PATH,
                    session=session,
                    retry_delay=0.0,
                )
                self.assertEqual(result["bytes"], so_bytes)
                self.assertEqual(result["totalApkBytes"], len(apk_bytes))
                self.assertGreater(result["downloadedBytes"], 0)
                self.assertLess(result["downloadedBytes"], len(apk_bytes) // 2)
                self.assertFalse(session.trust_env)

    def test_fetch_app_secrets_version_probe_fallback_and_secret_registered(self) -> None:
        from src.lynkco.keyvault import (
            LYNKCO_APK_CDN_PREFIX,
            fetch_app_secrets_from_official_apk,
        )

        so_bytes = _encode_keyvault_table(_sample_slots(), table_offset=0x1130)
        apk_433 = _build_mock_apk(so_bytes, compression=zipfile.ZIP_DEFLATED)
        url_433 = f"{LYNKCO_APK_CDN_PREFIX}4.3.3.apk"
        session = _MockRangeSession(
            apk_blobs={url_433: apk_433},
            version_info={"code": 0, "data": {"androidNewestVersion": "v4.4.0"}},
        )

        result = fetch_app_secrets_from_official_apk(
            session=session,
            preferred_versions=("4.3.3", "4.3.1"),
            retry_delay=0.0,
        )
        self.assertEqual(result["apkVersion"], "4.3.3")
        self.assertEqual(result["nativeAppKey"], "100000001")
        self.assertEqual(result["nativeAppSecret"], "TestProdSecret0123456789ABCDEFGH")
        self.assertEqual(result["matchedOffset"], 0x1130)

        # 验证版本探测确有先尝试 4.4.0 再回退 4.3.3
        requested_urls = [url for url, _ in session.requests_log]
        self.assertTrue(
            any(u.endswith("lynkco-64-v4.4.0.apk") for u in requested_urls)
        )
        self.assertTrue(
            any(u.endswith("lynkco-64-v4.3.3.apk") for u in requested_urls)
        )

        # 验证提取出的 nativeAppSecret 已立即注册到 common.redact_text 脱敏表
        scrubbed = common.redact_text(
            f"secret leaked: {result['nativeAppSecret']}"
        )
        self.assertNotIn(result["nativeAppSecret"], scrubbed)
        self.assertIn("***", scrubbed)

    def test_extract_keyvault_invalid_so_raises_runtime_error(self) -> None:
        from src.lynkco.keyvault import extract_keyvault_from_so

        with self.assertRaises(RuntimeError):
            extract_keyvault_from_so(b"\x00" * 16)

        with self.assertRaises(RuntimeError):
            extract_keyvault_from_so(b"\x00" * 0x2000)

    def test_malformed_large_cd_signature_raises_immediately_without_looping(self) -> None:
        from src.lynkco.keyvault import KEYVAULT_ENTRY_PATH, fetch_zip_entry_by_range

        # 构造 >1 MiB 的中央目录，首字节魔数损坏（非 PK\x01\x02），验证 1 次 CD Range 即抛错不死循环
        cd_offset = 1024
        cd_size = 1_500_000
        eocd_offset = cd_offset + cd_size
        blob = bytearray(eocd_offset + 22)
        blob[0:4] = b"PK\x03\x04"
        blob[cd_offset : cd_offset + 4] = b"BAD!"
        struct.pack_into("<I", blob, eocd_offset, 0x06054B50)
        struct.pack_into("<HH", blob, eocd_offset + 8, 1, 1)
        struct.pack_into("<II", blob, eocd_offset + 12, cd_size, cd_offset)

        apk_url = "https://app-cdn.lynkco.com/android/malformed-cd.apk"
        session = _MockRangeSession(apk_blobs={apk_url: bytes(blob)})
        with self.assertRaises(RuntimeError):
            fetch_zip_entry_by_range(
                apk_url,
                KEYVAULT_ENTRY_PATH,
                session=session,
                retry_delay=0.0,
            )
        # 仅发起 3 次请求：probe(0-3) + EOCD tail + 1 次 CD 分块
        self.assertEqual(len(session.requests_log), 3)

    def test_oversized_entry_sizes_rejected_before_payload_fetch(self) -> None:
        from src.lynkco.keyvault import KEYVAULT_ENTRY_PATH, fetch_zip_entry_by_range

        so_bytes = _encode_keyvault_table(_sample_slots(), table_offset=0x1130)
        base_apk = bytearray(_build_mock_apk(so_bytes, compression=zipfile.ZIP_STORED))
        eocd_off = base_apk.rfind(b"PK\x05\x06")
        self.assertGreater(eocd_off, 0)
        cd_offset = struct.unpack_from("<I", base_apk, eocd_off + 16)[0]
        cd_size = struct.unpack_from("<I", base_apk, eocd_off + 12)[0]

        # 定位目标条目中央目录记录并篡改 compressedSize / uncompressedSize > 32 MiB
        pos = cd_offset
        entry_pos = -1
        while pos < cd_offset + cd_size:
            self.assertEqual(struct.unpack_from("<I", base_apk, pos)[0], 0x02014B50)
            nlen, elen, clen = struct.unpack_from("<HHH", base_apk, pos + 28)
            name = bytes(base_apk[pos + 46 : pos + 46 + nlen]).decode("utf-8")
            if name == KEYVAULT_ENTRY_PATH:
                entry_pos = pos
                break
            pos += 46 + nlen + elen + clen
        self.assertGreaterEqual(entry_pos, 0)

        for field_offset, label in ((20, "compressedSize"), (24, "uncompressedSize")):
            with self.subTest(field=label):
                tampered = bytearray(base_apk)
                struct.pack_into("<I", tampered, entry_pos + field_offset, 33 * 1024 * 1024)
                apk_url = f"https://app-cdn.lynkco.com/android/oversize-{label}.apk"
                session = _MockRangeSession(apk_blobs={apk_url: bytes(tampered)})
                with self.assertRaises(RuntimeError):
                    fetch_zip_entry_by_range(
                        apk_url,
                        KEYVAULT_ENTRY_PATH,
                        session=session,
                        retry_delay=0.0,
                    )
                # 仅允许 probe + EOCD + CD 扫描（3 次），绝不能发起载荷 Range 下载
                self.assertEqual(len(session.requests_log), 3)

    def test_oversized_non_range_200_probe_rejected(self) -> None:
        from src.lynkco.keyvault import KEYVAULT_ENTRY_PATH, fetch_zip_entry_by_range

        oversize_probe = b"PK\x03\x04" + b"\x00" * (1024 * 1024 + 16)
        sess = _MockRangeSession()

        def fake_get(url: str, *, headers=None, timeout=30):
            sess.requests_log.append((url, dict(headers or {})))
            return _FakeResponse(
                200,
                content=oversize_probe,
                headers={"Content-Length": str(len(oversize_probe))},
            )

        sess.get = fake_get  # type: ignore[method-assign]
        with self.assertRaises(RuntimeError):
            fetch_zip_entry_by_range(
                "https://app-cdn.lynkco.com/android/no-range.apk",
                KEYVAULT_ENTRY_PATH,
                session=sess,
                retries=2,
                retry_delay=0.0,
            )
        self.assertEqual(len(sess.requests_log), 1)


if __name__ == "__main__":
    unittest.main()
