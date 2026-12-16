#!/usr/bin/env python3
"""Generate android/update-manifest.json for Android full-APK online OTA."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
from pathlib import Path

SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")


def compute_sha256(file_path: Path) -> str:
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        while True:
            chunk = f.read(64 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def _validate_https(url: str, label: str) -> str:
    cleaned = url.strip()
    if not cleaned.lower().startswith("https://"):
        raise ValueError(f"{label} must be an https:// URL, got: {url!r}")
    return cleaned


def build_manifest(
    *,
    apk_path: Path,
    version_code: int,
    version_name: str,
    min_sdk: int,
    release_notes: str,
    github_url: str,
    cnb_url: str = "",
    extra_cn_url: str = "",
    cert_sha256: str = "",
    published_at_iso: str = "",
) -> dict:
    if not apk_path.is_file():
        raise FileNotFoundError(f"APK file not found: {apk_path}")
    if version_code <= 0:
        raise ValueError(f"version_code must be positive, got {version_code}")
    clean_ver = version_name.strip().lstrip("vV")
    if not clean_ver:
        raise ValueError("version_name must not be empty")

    clean_cert = cert_sha256.strip().replace(":", "").lower()
    if clean_cert and not SHA256_RE.match(clean_cert):
        raise ValueError(f"Invalid cert_sha256: {cert_sha256!r}")

    mirrors: list[dict] = []
    if cnb_url.strip():
        mirrors.append(
            {
                "id": "cnb-release",
                "name": "腾讯 CNB Release（国内骨干直连）",
                "region": "cn",
                "url": _validate_https(cnb_url, "cnb_url"),
            }
        )
    if extra_cn_url.strip():
        mirrors.append(
            {
                "id": "extra-cn-mirror",
                "name": "国内高速镜像源",
                "region": "cn",
                "url": _validate_https(extra_cn_url, "extra_cn_url"),
            }
        )
    mirrors.append(
        {
            "id": "github-release",
            "name": "GitHub Releases（全球官方源）",
            "region": "global",
            "url": _validate_https(github_url, "github_url"),
        }
    )

    iso_ts = published_at_iso.strip() or dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    return {
        "schemaVersion": 1,
        "versionCode": int(version_code),
        "versionName": clean_ver,
        "minSdk": int(min_sdk),
        "publishedAtIso": iso_ts,
        "releaseNotes": release_notes.strip(),
        "apkFile": apk_path.name,
        "sha256": compute_sha256(apk_path),
        "bytes": apk_path.stat().st_size,
        "certSha256": clean_cert,
        "mirrors": mirrors,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate Android OTA update-manifest.json")
    parser.add_argument("--apk", required=True, help="Path to signed Release APK")
    parser.add_argument("--version-code", required=True, type=int)
    parser.add_argument("--version-name", required=True)
    parser.add_argument("--min-sdk", type=int, default=29)
    parser.add_argument("--release-notes", default="")
    parser.add_argument("--github-url", required=True)
    parser.add_argument("--cnb-url", default="")
    parser.add_argument("--cnb-url-file", default="")
    parser.add_argument("--extra-cn-url", default="")
    parser.add_argument("--cert-sha256", default="")
    parser.add_argument("--published-at", default="")
    parser.add_argument("--output", required=True, help="Output path for update-manifest.json")
    args = parser.parse_args()

    cnb_url = args.cnb_url.strip()
    if not cnb_url and args.cnb_url_file:
        p = Path(args.cnb_url_file)
        if p.is_file():
            cnb_url = p.read_text(encoding="utf-8").strip()

    manifest = build_manifest(
        apk_path=Path(args.apk),
        version_code=args.version_code,
        version_name=args.version_name,
        min_sdk=args.min_sdk,
        release_notes=args.release_notes,
        github_url=args.github_url,
        cnb_url=cnb_url,
        extra_cn_url=args.extra_cn_url,
        cert_sha256=args.cert_sha256,
        published_at_iso=args.published_at,
    )

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[OK] Generated {out_path} (version={manifest['versionName']}, code={manifest['versionCode']}, mirrors={len(manifest['mirrors'])})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
