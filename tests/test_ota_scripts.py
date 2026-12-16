import hashlib
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = ROOT / "scripts" / "android"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


class _FakeHttpResponse:
    def __init__(self, status: int, body: bytes = b"", headers: dict | None = None, url: str = "https://example.test"):
        self.status = status
        self._body = body
        self.headers = headers or {}
        self._url = url

    def read(self, n: int = -1) -> bytes:
        return self._body if n < 0 else self._body[:n]

    def geturl(self) -> str:
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class TestAndroidOtaScripts(unittest.TestCase):
    def test_generate_ota_manifest_computes_sha256_and_orders_mirrors(self):
        import generate_ota_manifest as gen

        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "lynkco-shizuku-auto-v1.1.0-arm64.apk"
            payload = b"PK\x03\x04synthetic-release-apk-bytes-123456"
            apk.write_bytes(payload)
            expected_sha = hashlib.sha256(payload).hexdigest()
            cert_sha = "9770133efb966225605ee1e4f6f17b8c6a1ca9cfac6b2a2f0bf444d71cc17da1"

            manifest = gen.build_manifest(
                apk_path=apk,
                version_code=6,
                version_name="1.1.0",
                min_sdk=29,
                release_notes="双模式 + 在线 OTA",
                github_url="https://github.com/zimiaonei/lynkco-shizuku-auto/releases/download/v1.1.0/lynkco-shizuku-auto-v1.1.0-arm64.apk",
                cnb_url="https://cnb.cool/zimiaonei/lynkco-shizuku-auto/-/releases/download/v1.1.0/lynkco-shizuku-auto-v1.1.0-arm64.apk",
                cert_sha256=cert_sha,
                published_at_iso="2026-12-16T14:30:00Z",
            )

            self.assertEqual(manifest["schemaVersion"], 1)
            self.assertEqual(manifest["versionCode"], 6)
            self.assertEqual(manifest["versionName"], "1.1.0")
            self.assertEqual(manifest["minSdk"], 29)
            self.assertEqual(manifest["apkFile"], apk.name)
            self.assertEqual(manifest["sha256"], expected_sha)
            self.assertEqual(manifest["bytes"], len(payload))
            self.assertEqual(manifest["certSha256"], cert_sha)
            self.assertEqual([m["id"] for m in manifest["mirrors"]], ["cnb-release", "github-release"])

            # Without CNB mirror, GitHub Release alone is still valid
            manifest_gh_only = gen.build_manifest(
                apk_path=apk,
                version_code=6,
                version_name="1.1.0",
                min_sdk=29,
                release_notes="",
                github_url="https://github.com/zimiaonei/lynkco-shizuku-auto/releases/download/v1.1.0/lynkco-shizuku-auto-v1.1.0-arm64.apk",
                cnb_url="",
                cert_sha256=cert_sha,
                published_at_iso="2026-12-16T14:30:00Z",
            )
            self.assertEqual([m["id"] for m in manifest_gh_only["mirrors"]], ["github-release"])

    def test_publish_cnb_release_creates_uploads_confirms_and_probes_anonymously(self):
        import publish_cnb_release as pub

        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "lynkco-shizuku-auto-v1.1.0-arm64.apk"
            apk.write_bytes(b"PK\x03\x04release-apk-data")

            calls: list[tuple[str, str, dict]] = []

            def fake_urlopen(req, timeout=30):
                method = req.get_method()
                url = req.full_url
                hdrs = {k.lower(): v for k, v in req.header_items()}
                calls.append((method, url, hdrs))

                if method == "GET" and url.endswith("/-/releases/tags/v1.1.0"):
                    raise urllib.error.HTTPError(url, 404, "Not Found", {}, io.BytesIO(b"{}"))
                if method == "POST" and url.endswith("/-/releases"):
                    return _FakeHttpResponse(201, json.dumps({"id": "rel_123"}).encode("utf-8"))
                if method == "POST" and url.endswith("/-/releases/rel_123/asset-upload-url"):
                    return _FakeHttpResponse(
                        200,
                        json.dumps(
                            {
                                "upload_url": "https://cos.example.test/presigned-put",
                                "verify_url": "https://api.cnb.cool/zimiaonei/lynkco-shizuku-auto/-/releases/rel_123/asset-upload-confirmation/tok1/path1",
                            }
                        ).encode("utf-8"),
                    )
                if method == "PUT" and url == "https://cos.example.test/presigned-put":
                    # Pre-signed COS upload must NOT send CNB Bearer Authorization header
                    self.assertNotIn("authorization", hdrs)
                    return _FakeHttpResponse(200, b"")
                if method == "POST" and "/asset-upload-confirmation/" in url:
                    self.assertIn("authorization", hdrs)
                    return _FakeHttpResponse(200, b"{}")
                if method == "GET" and "/-/releases/download/v1.1.0/" in url:
                    self.assertNotIn("authorization", hdrs)
                    self.assertEqual(hdrs.get("range"), "bytes=0-31")
                    return _FakeHttpResponse(
                        206,
                        b"PK\x03\x04\x14\x00\x00\x00\x08\x00synthetic-apk-hdr",
                        headers={"Content-Type": "application/vnd.android.package-archive"},
                    )
                raise AssertionError(f"Unexpected request: {method} {url}")

            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                url = pub.publish_cnb_release_asset(
                    repo_slug="zimiaonei/lynkco-shizuku-auto",
                    token="SYNTHETIC_CNB_TOKEN",
                    tag="v1.1.0",
                    commitish="master",
                    title="v1.1.0",
                    body="Release notes",
                    apk_path=apk,
                    prerelease=False,
                )

            self.assertEqual(
                url,
                "https://cnb.cool/zimiaonei/lynkco-shizuku-auto/-/releases/download/v1.1.0/lynkco-shizuku-auto-v1.1.0-arm64.apk",
            )
            self.assertEqual([c[0] for c in calls], ["GET", "POST", "POST", "PUT", "POST", "GET"])

    def test_publish_cnb_release_rejects_html_anonymous_probe_and_403_token(self):
        import publish_cnb_release as pub

        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / "app.apk"
            apk.write_bytes(b"PK\x03\x04abc")

            def fake_403(req, timeout=30):
                raise urllib.error.HTTPError(req.full_url, 403, "Forbidden", {}, io.BytesIO(b"missing repo-release:rw"))

            with mock.patch("urllib.request.urlopen", side_effect=fake_403):
                with self.assertRaises(pub.CnbPermissionError):
                    pub.publish_cnb_release_asset(
                        repo_slug="zimiaonei/lynkco-shizuku-auto",
                        token="SYNTHETIC_TOKEN",
                        tag="v1.1.0",
                        commitish="master",
                        title="v1.1.0",
                        body="",
                        apk_path=apk,
                    )

            def fake_html_probe(req, timeout=30):
                return _FakeHttpResponse(200, b"<html>login</html>", headers={"Content-Type": "application/octet-stream"})

            with mock.patch("urllib.request.urlopen", side_effect=fake_html_probe):
                self.assertFalse(pub.probe_anonymous_download("https://cnb.cool/org/repo/-/releases/download/v1/a.apk"))


if __name__ == "__main__":
    unittest.main()
