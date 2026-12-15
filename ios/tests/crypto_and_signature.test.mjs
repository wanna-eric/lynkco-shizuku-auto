import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  bytesToBase64,
  bytesToHex,
  hmacSha256Base64,
  md5Base64,
  md5Bytes,
  randomDeviceId16,
  randomUuidV4,
  sha256Hex,
  utf8ToBytes,
} from "../src/core/crypto.js";
import {
  buildIosSecurityInfo,
  buildIosSignature,
  buildNativeAppHeaders,
  buildNativeSignature,
  formatGmtDate,
} from "../src/core/signature.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function resolvePythonBin() {
  const winVenv = path.join(REPO_ROOT, ".venv", "Scripts", "python.exe");
  if (fs.existsSync(winVenv)) return winVenv;
  const nixVenv = path.join(REPO_ROOT, ".venv", "bin", "python");
  if (fs.existsSync(nixVenv)) return nixVenv;
  return "python";
}

test("crypto primitives match RFC test vectors", () => {
  assert.equal(bytesToHex(md5Bytes("")), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(bytesToHex(md5Bytes("abc")), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(md5Base64("{}"), "mZFLkyvTelC5g8XnyQrpOw==");

  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  assert.equal(sha256Hex(""), "");

  // RFC 4231 Test Case 2 (Jefe / what do ya want for nothing?)
  assert.equal(
    hmacSha256Base64("Jefe", "what do ya want for nothing?"),
    bytesToBase64(
      Uint8Array.from(
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
          .match(/../g)
          .map((h) => parseInt(h, 16))
      )
    )
  );

  // UTF-8 multi-byte & emoji
  const utf8 = utf8ToBytes("领克🚗");
  assert.deepEqual(Array.from(utf8), Array.from(Buffer.from("领克🚗", "utf8")));

  // UUIDv4 and 16-hex deviceId
  assert.match(
    randomUuidV4(),
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.match(randomDeviceId16(), /^[0-9a-f]{16}$/);
});

test("formatGmtDate matches Python RFC1123 GMT format", () => {
  const fixed = new Date("2026-12-15T13:05:09Z");
  assert.equal(formatGmtDate(fixed), "Tue, 15 Dec 2026 13:05:09 GMT");
});

test("cross-language byte-for-byte parity with Python src/lynkco/common.py", () => {
  const pyCode = `
import json, os, sys
from src.lynkco import common

date_str = "Tue, 15 Dec 2026 13:05:09 GMT"
nonce = "11111111-2222-4333-8444-555555555555"
ts = "1797339909000"
app_key = "203999999"
app_secret = "SyntheticTestSecretKey32Chars123"
token = "bearerTEST-PARITY-TOKEN-001"
dev_id = "dev-parity-001"

out = {
  "sha256": common.sha256_hex("bearerRT-PARITY-中文"),
  "sig_get": common.build_ios_signature(
      "GET", "/up/api/v1/user/sign/day/info",
      token=token, query={"z": "1", "a": "hello", "empty": ""},
      app_key=app_key, app_secret=app_secret,
      nonce=nonce, timestamp=ts, date_str=date_str,
  ),
  "sig_post_empty_json": common.build_ios_signature(
      "POST", "/up/api/v1/user/sign/upgrade",
      token=token, body=b"{}",
      app_key=app_key, app_secret=app_secret,
      nonce=nonce, timestamp=ts, date_str=date_str,
  ),
  "sig_post_utf8": common.build_ios_signature(
      "POST", "/app/v1/task/shareReporting",
      token=token, query={"shareCode": "SC_9988"},
      body='{"businessNo":"123","eventData":{"firstClassification":"文章","secondClassification":""}}'.encode("utf-8"),
      app_key=app_key, app_secret=app_secret,
      nonce=nonce, timestamp=ts, date_str=date_str,
  ),
  "sig_native_geetest": common.build_native_signature(
      "GET", "/auth/v1/security/config",
      query={"type": "GEE_TEST_V4"},
      accept="application/json; charset=utf-8",
      content_type="application/x-www-form-urlencoded; charset=utf-8",
      signature_headers_order="x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
      extra_ca_headers={"x-ca-appcode": "SYNTHETIC_LOGIN_CODE"},
      app_key=app_key, app_secret=app_secret,
      nonce=nonce, timestamp=ts, date_str=date_str,
  ),
  "security_info": common.build_ios_security_info(device_id=dev_id),
  "native_headers": common.build_native_app_headers(device_id=dev_id, token=token, account_id="12345"),
}
out["sig_native_geetest"].pop("_nonce", None)
out["sig_native_geetest"].pop("_timestamp", None)
print(json.dumps(out, ensure_ascii=False))
`;

  const pyOutput = execFileSync(resolvePythonBin(), ["-c", pyCode], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PYTHONIOENCODING: "utf-8",
      LYNKCO_IS_USING_VPN: "false",
      LYNKCO_IS_SET_PROXY: "false",
    },
    encoding: "utf8",
  });
  const py = JSON.parse(pyOutput);

  const dateStr = "Tue, 15 Dec 2026 13:05:09 GMT";
  const nonce = "11111111-2222-4333-8444-555555555555";
  const timestamp = "1797339909000";
  const appKey = "203999999";
  const appSecret = "SyntheticTestSecretKey32Chars123";
  const token = "bearerTEST-PARITY-TOKEN-001";
  const deviceId = "dev-parity-001";

  assert.equal(sha256Hex("bearerRT-PARITY-中文"), py.sha256);

  assert.deepEqual(
    buildIosSignature({
      method: "GET",
      path: "/up/api/v1/user/sign/day/info",
      token,
      query: { z: "1", a: "hello", empty: "" },
      appKey,
      appSecret,
      nonce,
      timestamp,
      dateStr,
    }),
    py.sig_get
  );

  assert.deepEqual(
    buildIosSignature({
      method: "POST",
      path: "/up/api/v1/user/sign/upgrade",
      token,
      body: "{}",
      appKey,
      appSecret,
      nonce,
      timestamp,
      dateStr,
    }),
    py.sig_post_empty_json
  );

  assert.deepEqual(
    buildIosSignature({
      method: "POST",
      path: "/app/v1/task/shareReporting",
      token,
      query: { shareCode: "SC_9988" },
      body: JSON.stringify({
        businessNo: "123",
        eventData: { firstClassification: "文章", secondClassification: "" },
      }),
      appKey,
      appSecret,
      nonce,
      timestamp,
      dateStr,
    }),
    py.sig_post_utf8
  );

  assert.deepEqual(
    buildNativeSignature({
      method: "GET",
      path: "/auth/v1/security/config",
      query: { type: "GEE_TEST_V4" },
      accept: "application/json; charset=utf-8",
      contentType: "application/x-www-form-urlencoded; charset=utf-8",
      signatureHeadersOrder: "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
      extraCaHeaders: { "x-ca-appcode": "SYNTHETIC_LOGIN_CODE" },
      appKey,
      appSecret,
      nonce,
      timestamp,
      dateStr,
    }),
    py.sig_native_geetest
  );

  assert.equal(
    buildIosSecurityInfo({ deviceId, isUsingVpn: false, isSetProxy: false }),
    py.security_info
  );

  assert.deepEqual(
    buildNativeAppHeaders({ deviceId, token, accountId: "12345" }),
    py.native_headers
  );
});
