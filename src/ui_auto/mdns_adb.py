# -*- coding: utf-8 -*-
"""
纯 Python 标准库 mDNS（DNS-SD）无线调试端口发现工具：
- 解决 Termux 版 `android-tools` 报 `adb: mdns is not supported` 的问题；
- 仅使用标准库 `socket` + `struct` 向 `224.0.0.251:5353` 查询 `_adb-tls-connect._tcp.local.`，
  解析 SRV 记录提取 Android 无线调试当前随机 TLS 端口；
- 支持命令行运行：`python -m src.ui_auto.mdns_adb`（每行输出一个去重端口号）。
"""
from __future__ import annotations

import argparse
import socket
import struct
import sys
import time
from typing import Iterable

MDNS_ADDR = "224.0.0.251"
MDNS_PORT = 5353
ADB_TLS_CONNECT_SERVICE = "_adb-tls-connect._tcp.local."
DNS_TYPE_A = 1
DNS_TYPE_PTR = 12
DNS_TYPE_SRV = 33
DNS_CLASS_IN_UNICAST = 0x8001


def encode_dns_name(name: str) -> bytes:
    """将域名编码为 DNS 标签字节序列。"""
    parts = [p for p in name.strip(".").split(".") if p]
    out = bytearray()
    for part in parts:
        raw = part.encode("utf-8")
        if len(raw) > 63:
            raise ValueError(f"DNS label too long: {part!r}")
        out.append(len(raw))
        out.extend(raw)
    out.append(0)
    return bytes(out)


def build_mdns_ptr_query(
    service_name: str = ADB_TLS_CONNECT_SERVICE,
    *,
    unicast_response: bool = True,
) -> bytes:
    """构造标准 mDNS PTR 查询报文。"""
    qclass = DNS_CLASS_IN_UNICAST if unicast_response else 1
    header = struct.pack("!HHHHHH", 0, 0, 1, 0, 0, 0)
    question = encode_dns_name(service_name) + struct.pack("!HH", DNS_TYPE_PTR, qclass)
    return header + question


def _read_dns_name(data: bytes, offset: int) -> tuple[str, int]:
    """安全解码含压缩指针的 DNS 域名，防循环指针死循环。"""
    labels: list[str] = []
    jumped = False
    return_offset = offset
    visited: set[int] = set()
    n = len(data)

    while 0 <= offset < n:
        if offset in visited:
            break
        visited.add(offset)
        length = data[offset]
        if length == 0:
            offset += 1
            break
        if (length & 0xC0) == 0xC0:
            if offset + 1 >= n:
                offset = n
                break
            ptr = ((length & 0x3F) << 8) | data[offset + 1]
            if not jumped:
                return_offset = offset + 2
                jumped = True
            offset = ptr
            continue
        offset += 1
        end = min(n, offset + length)
        labels.append(data[offset:end].decode("utf-8", errors="replace"))
        offset = end

    return ".".join(labels), (return_offset if jumped else offset)


def parse_adb_srv_ports(
    packet: bytes,
    *,
    service_suffix: str = "_adb-tls-connect._tcp.local",
) -> list[tuple[str, int]]:
    """从单帧 DNS/mDNS 报文中提取所有匹配 `_adb-tls-connect._tcp` 的 (instance_name, port)。"""
    if not isinstance(packet, (bytes, bytearray)) or len(packet) < 12:
        return []

    raw = bytes(packet)
    _tid, _flags, qdcount, ancount, nscount, arcount = struct.unpack("!HHHHHH", raw[:12])
    off = 12
    for _ in range(qdcount):
        if off >= len(raw):
            return []
        _, off = _read_dns_name(raw, off)
        off += 4

    results: list[tuple[str, int]] = []
    suffix_lower = service_suffix.strip(".").lower()
    total_rr = ancount + nscount + arcount
    for _ in range(total_rr):
        if off >= len(raw):
            break
        name, off = _read_dns_name(raw, off)
        if off + 10 > len(raw):
            break
        rtype, _rclass, _ttl, rdlen = struct.unpack("!HHIH", raw[off : off + 10])
        off += 10
        if off + rdlen > len(raw):
            break
        rdata = raw[off : off + rdlen]
        off += rdlen
        if rtype == DNS_TYPE_SRV and rdlen >= 6:
            _prio, _weight, port = struct.unpack("!HHH", rdata[:6])
            if 1 <= port <= 65535 and suffix_lower in name.lower():
                results.append((name, port))
    return results


def _dedupe_and_sort_ports(items: Iterable[tuple[str, int]]) -> list[int]:
    ports = sorted({port for _, port in items if 1 <= port <= 65535})
    return sorted(ports, key=lambda p: (0 if p >= 30000 else 1, p))


def discover_adb_tls_ports(
    *,
    timeout: float = 2.0,
    attempts: int = 2,
    socket_factory: object = socket.socket,
) -> list[int]:
    """
    通过纯标准库 UDP 单播响应 mDNS 查询本机无线调试（`_adb-tls-connect._tcp.local.`）端口。
    出错或超时时返回空列表，绝不抛未捕获异常阻塞调度脚本。
    """
    query = build_mdns_ptr_query(ADB_TLS_CONNECT_SERVICE, unicast_response=True)
    found: list[tuple[str, int]] = []
    sock = None
    try:
        sock = socket_factory(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.settimeout(0.4)
        sock.bind(("", 0))

        for idx in range(max(1, attempts)):
            sock.sendto(query, (MDNS_ADDR, MDNS_PORT))
            if idx + 1 < attempts:
                time.sleep(0.15)

        deadline = time.monotonic() + max(0.2, timeout)
        while time.monotonic() < deadline:
            try:
                data, _addr = sock.recvfrom(4096)
            except socket.timeout:
                if found:
                    break
                continue
            except OSError:
                break
            hits = parse_adb_srv_ports(data)
            if hits:
                found.extend(hits)
    except OSError:
        return []
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    return _dedupe_and_sort_ports(found)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m src.ui_auto.mdns_adb",
        description="通过纯 Python mDNS 自动发现 Android 无线调试随机 TLS 端口",
    )
    parser.add_argument("--timeout", type=float, default=2.0, help="mDNS 等待超时秒数（默认 2.0）")
    args = parser.parse_args(argv)

    for port in discover_adb_tls_ports(timeout=args.timeout):
        print(port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
