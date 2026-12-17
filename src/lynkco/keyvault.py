# -*- coding: utf-8 -*-
"""
纯 Python 官方 APK 切片密钥提取模块：
1. 分块 HTTP Range 远端 ZIP 切片读取（仅拉取尾部 EOCD + 首段中央目录 + `lib/arm64-v8a/libkeyvault.so`）；
2. 使用标准库 `zlib`（Raw DEFLATE `-15`）解压载荷；
3. 解析领克 4.3.x `libkeyvault.so` 4 槽位 XOR 编码结构（固定偏移 `0x1130` 优先 + 4 字节对齐扫描兜底）；
4. 提取成功后立即注册 `nativeAppSecret` 至 `common.register_secret_value`，错误文案统一走 `redact_text`。
"""
from __future__ import annotations

import re
import struct
import time
from typing import Any, Mapping
import zlib

import requests

from .common import redact_text, register_secret_value

LYNKCO_VERSION_INFO_URL = "https://app-api-gw-toc.lynkco.com/app/newest/info"
LYNKCO_APK_CDN_PREFIX = "https://app-cdn.lynkco.com/android/lynkco-64-v"
KEYVAULT_ENTRY_PATH = "lib/arm64-v8a/libkeyvault.so"
KEYVAULT_TABLE_OFFSET = 0x1130
KEYVAULT_TABLE_COUNT_OFFSET = 0x1320
KEYVAULT_ENTRY_SIZE = 0x7C
DEFAULT_FALLBACK_APK_VERSIONS = ("4.3.3", "4.3.1")

_CONTENT_RANGE_RE = re.compile(r"bytes\s+\d+-\d+/(\d+)", re.IGNORECASE)
_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")
_NINE_DIGITS_RE = re.compile(r"^[0-9]{9}$")
_CD_CHUNK_PLAN = (65536, 262144, 524288, 1048576)
_MAX_PROBE_200_BYTES = 1024 * 1024
_MAX_KEYVAULT_ENTRY_BYTES = 32 * 1024 * 1024
_MAX_RANGE_RESPONSE_BYTES = _MAX_KEYVAULT_ENTRY_BYTES + 1024 * 1024


class _NonRetryableRangeError(RuntimeError):
    """4xx 等不可通过重试恢复的 HTTP 状态异常。"""


def _read_u16_le(buf: bytes, off: int) -> int:
    return struct.unpack_from("<H", buf, off)[0]


def _read_u32_le(buf: bytes, off: int) -> int:
    return struct.unpack_from("<I", buf, off)[0]


def _get_header_ci(headers: Mapping[str, Any] | None, name: str) -> str:
    if not headers:
        return ""
    lowered = name.lower()
    for key, val in headers.items():
        if str(key).lower() == lowered:
            return str(val or "").strip()
    return ""


def _parse_total_size_from_content_range(header_val: str) -> int:
    match = _CONTENT_RANGE_RE.search(str(header_val or ""))
    return int(match.group(1)) if match else 0


def _find_eocd_offset(tail_bytes: bytes) -> int:
    min_pos = max(0, len(tail_bytes) - 65557)
    for i in range(len(tail_bytes) - 22, min_pos - 1, -1):
        if tail_bytes[i : i + 4] == b"PK\x05\x06":
            comment_len = _read_u16_le(tail_bytes, i + 20)
            if i + 22 + comment_len == len(tail_bytes):
                return i
    return -1


def _is_ascii_alnum(byte_val: int) -> bool:
    return (
        (0x30 <= byte_val <= 0x39)
        or (0x41 <= byte_val <= 0x5A)
        or (0x61 <= byte_val <= 0x7A)
    )


def _try_parse_keyvault_at(
    lib_bytes: bytes, table_offset: int, expected_count: int = 4
) -> tuple[int, int, list[dict[str, Any]]] | None:
    count_offset = table_offset + expected_count * KEYVAULT_ENTRY_SIZE
    if table_offset < 0 or count_offset + 4 > len(lib_bytes):
        return None

    count = _read_u32_le(lib_bytes, count_offset)
    if count != expected_count:
        return None

    records: list[dict[str, Any]] = []
    for index in range(count):
        entry = table_offset + index * KEYVAULT_ENTRY_SIZE
        slot = _read_u32_le(lib_bytes, entry)
        code_len = _read_u32_le(lib_bytes, entry + 0x1C)
        key_len = _read_u32_le(lib_bytes, entry + 0x34)
        sec_len = _read_u32_le(lib_bytes, entry + 0x78)

        if (
            slot != index + 1
            or code_len <= 0
            or code_len > 11
            or key_len <= 0
            or key_len > 9
            or sec_len != 32
        ):
            return None

        code_chars: list[str] = []
        for i in range(code_len):
            ch = lib_bytes[entry + 4 + i] ^ lib_bytes[entry + 0x0F + i]
            if ch < 0x20 or ch > 0x7E:
                return None
            code_chars.append(chr(ch))

        key_chars: list[str] = []
        for i in range(key_len):
            ch = lib_bytes[entry + 0x20 + i] ^ lib_bytes[entry + 0x29 + i]
            if ch < 0x30 or ch > 0x39:
                return None
            key_chars.append(chr(ch))
        key_str = "".join(key_chars)
        if not _NINE_DIGITS_RE.fullmatch(key_str):
            return None

        secret_chars: list[str] = []
        for i in range(sec_len):
            ch = lib_bytes[entry + 0x38 + i] ^ lib_bytes[entry + 0x58 + i]
            if not _is_ascii_alnum(ch):
                return None
            secret_chars.append(chr(ch))

        records.append(
            {
                "slot": slot,
                "appCode": "".join(code_chars),
                "nativeAppKey": key_str,
                "nativeAppSecret": "".join(secret_chars),
            }
        )

    return table_offset, count, records


def extract_keyvault_from_so(
    lib_bytes: bytes, *, app_key: str = "", app_code: str = ""
) -> dict[str, Any]:
    """
    从 `libkeyvault.so` 原始字节中解析生产槽位的 `nativeAppKey` 与 `nativeAppSecret`。
    优先校验 4.3.x 固定偏移 `0x1130`，若偏移变化则执行 4 字节对齐结构扫描。
    """
    if not isinstance(lib_bytes, (bytes, bytearray, memoryview)):
        raise RuntimeError("libkeyvault.so 输入必须为字节序列")
    data = bytes(lib_bytes) if not isinstance(lib_bytes, bytes) else lib_bytes

    parsed = _try_parse_keyvault_at(data, KEYVAULT_TABLE_OFFSET, 4)
    if parsed is None:
        limit = len(data) - (4 * KEYVAULT_ENTRY_SIZE + 4)
        for off in range(0, limit + 1, 4):
            if _read_u32_le(data, off) != 1:
                continue
            if _read_u32_le(data, off + 0x78) != 32:
                continue
            if _read_u32_le(data, off + 4 * KEYVAULT_ENTRY_SIZE) != 4:
                continue
            candidate = _try_parse_keyvault_at(data, off, 4)
            if candidate is not None:
                parsed = candidate
                break

    if parsed is None or not parsed[2]:
        raise RuntimeError("未能从 libkeyvault.so 识别到受支持的 KeyVault 槽位结构")

    matched_offset, count, records = parsed
    wanted_key = (app_key or "").strip()
    wanted_code = (app_code or "").strip()
    chosen = records[0]
    if wanted_key or wanted_code:
        hits = [
            rec
            for rec in records
            if (not wanted_key or rec["nativeAppKey"] == wanted_key)
            and (not wanted_code or rec["appCode"] == wanted_code)
        ]
        if len(hits) != 1:
            raise RuntimeError("KeyVault 槽位未唯一匹配指定筛选条件")
        chosen = hits[0]

    return {
        "nativeAppKey": chosen["nativeAppKey"],
        "nativeAppSecret": chosen["nativeAppSecret"],
        "slotCount": count,
        "matchedOffset": matched_offset,
    }


def fetch_zip_entry_by_range(
    url: str,
    entry_name: str = KEYVAULT_ENTRY_PATH,
    *,
    session: requests.Session | None = None,
    timeout: int = 30,
    retries: int = 2,
    retry_delay: float = 0.5,
) -> dict[str, Any]:
    """
    通过分块 HTTP Range 从远端 ZIP/APK 中仅下载并解压目标条目（无需下载整包）。
    """
    own_session = session is None
    sess = session if session is not None else requests.Session()
    sess.trust_env = False

    downloaded_bytes = 0
    max_retries = max(0, int(retries))

    def _range_with_retry(
        start: int,
        end: int,
        *,
        max_bytes: int = _MAX_RANGE_RESPONSE_BYTES,
    ) -> tuple[int, Mapping[str, Any], bytes]:
        nonlocal downloaded_bytes
        last_exc: Exception | None = None
        for attempt in range(max_retries + 1):
            resp: Any = None
            try:
                get_kwargs: dict[str, Any] = {
                    "headers": {"Range": f"bytes={start}-{end}"},
                    "timeout": timeout,
                }
                if isinstance(sess, requests.Session):
                    get_kwargs["stream"] = True
                resp = sess.get(url, **get_kwargs)
                status = int(getattr(resp, "status_code", 0))
                if status not in (200, 206):
                    msg = f"远端切片请求失败（HTTP {status}）"
                    if 400 <= status < 500 and status not in (408, 429):
                        raise _NonRetryableRangeError(msg)
                    raise RuntimeError(msg)

                resp_headers = getattr(resp, "headers", {}) or {}
                raw_cl = _get_header_ci(resp_headers, "content-length")
                if raw_cl:
                    try:
                        if int(raw_cl) > max_bytes:
                            raise _NonRetryableRangeError(
                                f"远端响应体积过大（Content-Length={raw_cl}，上限 {max_bytes} 字节），已中止下载"
                            )
                    except ValueError:
                        pass

                if isinstance(resp, requests.Response):
                    parts: list[bytes] = []
                    read_len = 0
                    for piece in resp.iter_content(chunk_size=65536):
                        if not piece:
                            continue
                        read_len += len(piece)
                        if read_len > max_bytes:
                            raise _NonRetryableRangeError(
                                f"远端响应体积超出安全上限（>{max_bytes} 字节），已中止下载"
                            )
                        parts.append(piece)
                    chunk = b"".join(parts)
                else:
                    raw = getattr(resp, "content", b"")
                    chunk = bytes(raw) if not isinstance(raw, bytes) else raw
                    if len(chunk) > max_bytes:
                        raise _NonRetryableRangeError(
                            f"远端响应体积超出安全上限（{len(chunk)}>{max_bytes} 字节），已中止下载"
                        )

                downloaded_bytes += len(chunk)
                return status, resp_headers, chunk
            except _NonRetryableRangeError:
                raise
            except Exception as exc:
                last_exc = exc
                if attempt < max_retries:
                    if retry_delay > 0:
                        time.sleep(retry_delay * (attempt + 1))
                    continue
                raise
            finally:
                close_fn = getattr(resp, "close", None)
                if callable(close_fn):
                    try:
                        close_fn()
                    except Exception:
                        pass
        assert last_exc is not None
        raise last_exc

    try:
        # 1. 探测文件总长度并校验 ZIP 魔数 PK\x03\x04
        probe_status, probe_headers, probe_bytes = _range_with_retry(
            0, 3, max_bytes=_MAX_PROBE_200_BYTES
        )
        if probe_status == 200 and len(probe_bytes) > _MAX_PROBE_200_BYTES:
            raise RuntimeError("远端 CDN 不支持 HTTP Range（返回过大 HTTP 200 响应），已中止下载")
        if len(probe_bytes) < 4 or probe_bytes[:4] != b"PK\x03\x04":
            raise RuntimeError("远端文件不是有效的 APK/ZIP 安装包")

        total_size = _parse_total_size_from_content_range(
            _get_header_ci(probe_headers, "content-range")
        )
        if not total_size and probe_status == 200:
            total_size = len(probe_bytes)
        if not total_size or total_size < 64:
            raise RuntimeError("远端 CDN 未返回 Content-Range 总长度，无法执行切片下载")

        # 2. 拉取尾部 EOCD（先拉 4 KB，若有超长注释再回退 64 KB）
        tail_len = min(4096, total_size)
        _, _, tail = _range_with_retry(
            total_size - tail_len, total_size - 1, max_bytes=_MAX_PROBE_200_BYTES
        )
        eocd_off = _find_eocd_offset(tail)
        if eocd_off < 0 and total_size > tail_len:
            tail_len = min(65557, total_size)
            _, _, tail = _range_with_retry(
                total_size - tail_len, total_size - 1, max_bytes=_MAX_PROBE_200_BYTES
            )
            eocd_off = _find_eocd_offset(tail)
        if eocd_off < 0:
            raise RuntimeError("未在 APK 尾部定位到 ZIP EOCD 目录索引")

        cd_size = _read_u32_le(tail, eocd_off + 12)
        cd_offset = _read_u32_le(tail, eocd_off + 16)
        if cd_size == 0xFFFFFFFF or cd_offset == 0xFFFFFFFF or cd_offset + cd_size > total_size:
            raise RuntimeError("APK 中央目录偏移异常或为不支持的 ZIP64 格式")

        # 3. 分块扫描中央目录
        scanned = 0
        chunk_idx = 0
        target_entry: dict[str, int] | None = None

        while scanned < cd_size and target_entry is None:
            step = min(
                _CD_CHUNK_PLAN[min(chunk_idx, len(_CD_CHUNK_PLAN) - 1)],
                cd_size - scanned,
            )
            chunk_idx += 1
            _, _, chunk = _range_with_retry(
                cd_offset + scanned,
                cd_offset + scanned + step - 1,
                max_bytes=max(_MAX_PROBE_200_BYTES, step + 4096),
            )
            if not chunk:
                break
            pos = 0
            while pos + 46 <= len(chunk):
                if _read_u32_le(chunk, pos) != 0x02014B50:
                    raise RuntimeError("APK 中央目录签名校验失败")
                compression_method = _read_u16_le(chunk, pos + 10)
                compressed_size = _read_u32_le(chunk, pos + 20)
                uncompressed_size = _read_u32_le(chunk, pos + 24)
                name_len = _read_u16_le(chunk, pos + 28)
                extra_len = _read_u16_le(chunk, pos + 30)
                comment_len = _read_u16_le(chunk, pos + 32)
                local_header_offset = _read_u32_le(chunk, pos + 42)
                rec_len = 46 + name_len + extra_len + comment_len
                if pos + rec_len > len(chunk):
                    break
                name = chunk[pos + 46 : pos + 46 + name_len].decode(
                    "utf-8", errors="replace"
                )
                if name == entry_name:
                    target_entry = {
                        "compressionMethod": compression_method,
                        "compressedSize": compressed_size,
                        "uncompressedSize": uncompressed_size,
                        "localHeaderOffset": local_header_offset,
                    }
                    break
                pos += rec_len

            if pos == 0:
                if step >= cd_size - scanned or step >= _CD_CHUNK_PLAN[-1]:
                    raise RuntimeError("APK 中央目录解析失败：单条记录超出分块上限或响应不完整")
                continue
            scanned += pos

        if target_entry is None:
            raise RuntimeError(f"APK 中未找到目标文件: {entry_name}")

        if (
            target_entry["compressedSize"] > _MAX_KEYVAULT_ENTRY_BYTES
            or target_entry["uncompressedSize"] > _MAX_KEYVAULT_ENTRY_BYTES
        ):
            raise RuntimeError(
                f"目标条目体积过大（compressed={target_entry['compressedSize']}, "
                f"uncompressed={target_entry['uncompressedSize']}），超出安全上限 {_MAX_KEYVAULT_ENTRY_BYTES} 字节"
            )
        if target_entry["localHeaderOffset"] >= total_size:
            raise RuntimeError("目标条目的 ZIP 本地文件头偏移越界")

        # 4. 拉取目标条目的本地文件头与压缩载荷
        initial_slack = 30 + len(entry_name.encode("utf-8")) + 512
        first_end = min(
            total_size - 1,
            target_entry["localHeaderOffset"]
            + initial_slack
            + target_entry["compressedSize"]
            - 1,
        )
        _, _, entry_buf = _range_with_retry(
            target_entry["localHeaderOffset"],
            first_end,
            max_bytes=_MAX_KEYVAULT_ENTRY_BYTES + 65536,
        )
        if len(entry_buf) < 30 or _read_u32_le(entry_buf, 0) != 0x04034B50:
            raise RuntimeError("目标条目的 ZIP 本地文件头校验失败")

        lfh_name_len = _read_u16_le(entry_buf, 26)
        lfh_extra_len = _read_u16_le(entry_buf, 28)
        payload_start = 30 + lfh_name_len + lfh_extra_len
        payload_end = payload_start + target_entry["compressedSize"]
        if target_entry["localHeaderOffset"] + payload_end > total_size:
            raise RuntimeError("目标条目的 ZIP 压缩载荷超出 APK 总大小")
        if payload_end > len(entry_buf):
            _, _, entry_buf = _range_with_retry(
                target_entry["localHeaderOffset"],
                target_entry["localHeaderOffset"] + payload_end - 1,
                max_bytes=_MAX_KEYVAULT_ENTRY_BYTES + 65536,
            )
            if payload_end > len(entry_buf):
                raise RuntimeError("目标条目的 ZIP 压缩载荷读取不完整")

        raw_payload = entry_buf[payload_start:payload_end]

        # 5. 解压并返回目标文件内容（限制最大解压输出防 Zip 炸弹 OOM）
        method = target_entry["compressionMethod"]
        if method == 0:
            file_bytes = raw_payload
        elif method == 8:
            try:
                decomp = zlib.decompressobj(-15)
                file_bytes = decomp.decompress(raw_payload, _MAX_KEYVAULT_ENTRY_BYTES + 1)
                if len(file_bytes) > _MAX_KEYVAULT_ENTRY_BYTES or decomp.unconsumed_tail:
                    raise RuntimeError(
                        f"DEFLATE 载荷解压后体积超出安全上限 {_MAX_KEYVAULT_ENTRY_BYTES} 字节"
                    )
                tail_bytes = decomp.flush()
                if len(file_bytes) + len(tail_bytes) > _MAX_KEYVAULT_ENTRY_BYTES:
                    raise RuntimeError(
                        f"DEFLATE 载荷解压后体积超出安全上限 {_MAX_KEYVAULT_ENTRY_BYTES} 字节"
                    )
                file_bytes += tail_bytes
            except zlib.error as exc:
                raise RuntimeError(f"DEFLATE 载荷解压失败: {exc}") from exc
        else:
            raise RuntimeError(f"不支持的 ZIP 压缩方式: {method}")

        if (
            target_entry["uncompressedSize"] > 0
            and len(file_bytes) != target_entry["uncompressedSize"]
        ):
            raise RuntimeError(
                f"解压长度不一致（期望 {target_entry['uncompressedSize']}，实际 {len(file_bytes)}）"
            )

        return {
            "bytes": file_bytes,
            "downloadedBytes": downloaded_bytes,
            "totalApkBytes": total_size,
            "compressedSize": target_entry["compressedSize"],
        }
    finally:
        if own_session:
            sess.close()


def fetch_app_secrets_from_official_apk(
    *,
    session: requests.Session | None = None,
    preferred_versions: tuple[str, ...] = DEFAULT_FALLBACK_APK_VERSIONS,
    timeout: int = 30,
    retries: int = 2,
    retry_delay: float = 0.5,
) -> dict[str, Any]:
    """
    从领克官方公开 CDN 按需切片提取 `nativeAppKey` 与 `nativeAppSecret`：
    1. 先探测最新官方 Android 版本号（失败自动回退 `preferred_versions`）；
    2. 逐候选版本发起 HTTP Range 切片，解压 `libkeyvault.so` 并解析槽位；
    3. 提取成功后立即调用 `register_secret_value` 注册 `nativeAppSecret` 防日志泄漏。
    """
    own_session = session is None
    sess = session if session is not None else requests.Session()
    sess.trust_env = False

    try:
        candidates: list[str] = []
        try:
            resp = sess.get(LYNKCO_VERSION_INFO_URL, timeout=timeout)
            resp.raise_for_status()
            info = resp.json()
            data = info.get("data") if isinstance(info, dict) else None
            latest_raw = data.get("androidNewestVersion") if isinstance(data, dict) else None
            latest_ver = re.sub(r"^v", "", str(latest_raw or "").strip(), flags=re.IGNORECASE)
            if _VERSION_RE.fullmatch(latest_ver):
                candidates.append(latest_ver)
        except Exception:
            # 版本探测失败时静默回退到已验证版本列表
            pass

        for ver in preferred_versions or ():
            clean = re.sub(r"^v", "", str(ver or "").strip(), flags=re.IGNORECASE)
            if clean and clean not in candidates:
                candidates.append(clean)

        if not candidates:
            candidates.append("4.3.1")

        errors: list[str] = []
        for ver in candidates:
            apk_url = f"{LYNKCO_APK_CDN_PREFIX}{ver}.apk"
            try:
                slice_res = fetch_zip_entry_by_range(
                    apk_url,
                    KEYVAULT_ENTRY_PATH,
                    session=sess,
                    timeout=timeout,
                    retries=retries,
                    retry_delay=retry_delay,
                )
                extracted = extract_keyvault_from_so(slice_res["bytes"])
                register_secret_value(extracted["nativeAppSecret"])
                return {
                    "nativeAppKey": extracted["nativeAppKey"],
                    "nativeAppSecret": extracted["nativeAppSecret"],
                    "apkVersion": ver,
                    "downloadedBytes": slice_res["downloadedBytes"],
                    "totalApkBytes": slice_res["totalApkBytes"],
                    "matchedOffset": extracted["matchedOffset"],
                }
            except Exception as exc:
                errors.append(f"v{ver}: {redact_text(str(exc))}")

        raise RuntimeError(
            redact_text(f"官方 APK 切片提取失败（{'；'.join(errors)}）。")
        )
    finally:
        if own_session:
            sess.close()
