import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { base64ToBytes, bytesToBase64, sha256Hex } from "../src/core/crypto.js";
import {
  KEYVAULT_ENTRY_PATH,
  KEYVAULT_ENTRY_SIZE,
  KEYVAULT_TABLE_OFFSET,
  extractKeyVaultFromSo,
  fetchAppSecretsFromOfficialApk,
  fetchZipEntryByRange,
  inflateRaw,
} from "../src/core/keyvault.js";
import {
  KEYCHAIN_CONFIG_KEY,
  createScriptableBinaryRangeFetcher,
  runScriptableMain,
} from "../src/hosts/scriptable_app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function buildSyntheticKeyVaultSo(tableOffset = KEYVAULT_TABLE_OFFSET) {
  const totalSize = Math.max(0x4000, tableOffset + 4 * KEYVAULT_ENTRY_SIZE + 64);
  const buf = Buffer.alloc(totalSize, 0xaa);
  const records = [
    { code: "LYNK_PROD", key: "203900001", secret: "SyntheticProdSecretKey32Chars001" },
    { code: "LYNK_UAT", key: "203900002", secret: "SyntheticUatSecretKey32Chars0002" },
    { code: "LYNK_DEV", key: "203900003", secret: "SyntheticDevSecretKey32Chars0003" },
    { code: "LYNK_QA", key: "203900004", secret: "SyntheticQaSecretKey32Chars00004" },
  ];

  for (let i = 0; i < 4; i++) {
    const rec = records[i];
    const e = tableOffset + i * KEYVAULT_ENTRY_SIZE;
    buf.writeUInt32LE(i + 1, e);
    buf.writeUInt32LE(rec.code.length, e + 0x1c);
    buf.writeUInt32LE(rec.key.length, e + 0x34);
    buf.writeUInt32LE(rec.secret.length, e + 0x78);

    for (let j = 0; j < rec.code.length; j++) {
      const mask = (0x31 + i * 7 + j) & 0xff;
      buf[e + 0x0f + j] = mask;
      buf[e + 0x04 + j] = rec.code.charCodeAt(j) ^ mask;
    }
    for (let j = 0; j < rec.key.length; j++) {
      const mask = (0x53 + i * 5 + j) & 0xff;
      buf[e + 0x29 + j] = mask;
      buf[e + 0x20 + j] = rec.key.charCodeAt(j) ^ mask;
    }
    for (let j = 0; j < rec.secret.length; j++) {
      const mask = (0x71 + i * 11 + j) & 0xff;
      buf[e + 0x58 + j] = mask;
      buf[e + 0x38 + j] = rec.secret.charCodeAt(j) ^ mask;
    }
  }
  buf.writeUInt32LE(4, tableOffset + 4 * KEYVAULT_ENTRY_SIZE);
  return { buf: new Uint8Array(buf), records };
}

function buildSyntheticZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, "utf8");
    const rawData = Buffer.from(item.data);
    const method = item.compress ? 8 : 0;
    const payload = method === 8 ? zlib.deflateRawSync(rawData, { level: 6 }) : rawData;

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    localParts.push(lfh, payload);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(rawData.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += lfh.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

test("base64ToBytes and pure-JS inflateRaw match Node zlib across stored, fixed, and dynamic blocks", () => {
  for (const sample of ["", "a", "ab", "abc", "Hello 领克 KeyVault 2026!"]) {
    const raw = Buffer.from(sample, "utf8");
    const b64 = bytesToBase64(new Uint8Array(raw));
    assert.deepEqual(Buffer.from(base64ToBytes(`  ${b64}\n`)), raw);
  }

  // 1) 未压缩存储块（level=0）
  const plainSmall = Buffer.from("Stored deflate block test 1234567890", "utf8");
  const storedComp = zlib.deflateRawSync(plainSmall, { level: 0 });
  assert.deepEqual(Buffer.from(inflateRaw(new Uint8Array(storedComp))), plainSmall);

  // 2) 动态 Huffman 大二进制块（混合重复模式 + 伪随机噪声）
  const big = Buffer.alloc(65536);
  for (let i = 0; i < big.length; i++) {
    big[i] = i % 17 < 10 ? (i * 13) & 0xff : ((i * 251 + 19) ^ (i >> 3)) & 0xff;
  }
  const dynComp = zlib.deflateRawSync(big, { level: 9 });
  const inflated = inflateRaw(new Uint8Array(dynComp), big.length);
  assert.equal(inflated.length, big.length);
  assert.deepEqual(Buffer.from(inflated), big);
});

test("extractKeyVaultFromSo supports both fixed 0x1130 offset and dynamic shifted-offset scanning", () => {
  const fixed = buildSyntheticKeyVaultSo(KEYVAULT_TABLE_OFFSET);
  const res1 = extractKeyVaultFromSo(fixed.buf);
  assert.equal(res1.nativeAppKey, "203900001");
  assert.equal(res1.nativeAppSecret, "SyntheticProdSecretKey32Chars001");
  assert.equal(res1.matchedOffset, KEYVAULT_TABLE_OFFSET);

  const shifted = buildSyntheticKeyVaultSo(0x2240);
  const res2 = extractKeyVaultFromSo(shifted.buf);
  assert.equal(res2.nativeAppKey, "203900001");
  assert.equal(res2.nativeAppSecret, "SyntheticProdSecretKey32Chars001");
  assert.equal(res2.matchedOffset, 0x2240);

  const filtered = extractKeyVaultFromSo(shifted.buf, { appCode: "LYNK_DEV" });
  assert.equal(filtered.nativeAppKey, "203900003");
  assert.equal(filtered.nativeAppSecret, "SyntheticDevSecretKey32Chars0003");
});

test("chunked Range ZIP fetch and Scriptable fetch-secrets store keys in Keychain without leaking secret", async () => {
  const { buf: soBuf } = buildSyntheticKeyVaultSo(KEYVAULT_TABLE_OFFSET);
  const entries = [];
  // 放入若干填充条目，验证中央目录正常扫描且只下载小切片
  for (let i = 0; i < 120; i++) {
    entries.push({
      name: `assets/res_pad_${String(i).padStart(4, "0")}.bin`,
      data: Buffer.alloc(512, i & 0xff),
      compress: false,
    });
  }
  entries.push({ name: KEYVAULT_ENTRY_PATH, data: soBuf, compress: true });
  entries.push({ name: "AndroidManifest.xml", data: Buffer.alloc(4096, 0x55), compress: false });

  const zipBytes = buildSyntheticZip(entries);
  const rangeCalls = [];

  class FakeScriptableRequest {
    constructor(url) {
      this.url = url;
      this.method = "GET";
      this.headers = {};
      this.response = { statusCode: 200, headers: {} };
    }
    async loadString() {
      if (this.url.includes("/app/newest/info")) {
        this.response = { statusCode: 200, headers: {} };
        return JSON.stringify({ code: "success", data: { androidNewestVersion: "V4.3.3" } });
      }
      throw new Error(`Unexpected text url: ${this.url}`);
    }
    async load() {
      const m = /bytes=(\d+)-(\d+)/i.exec(this.headers.Range || "");
      assert.ok(m, `Expected Range header, got ${this.headers.Range}`);
      const start = Number(m[1]);
      const end = Math.min(zipBytes.length - 1, Number(m[2]));
      rangeCalls.push({ url: this.url, start, end });
      const slice = zipBytes.subarray(start, end + 1);
      this.response = {
        statusCode: 206,
        headers: { "Content-Range": `bytes ${start}-${end}/${zipBytes.length}` },
      };
      return { toBase64String: () => bytesToBase64(slice) };
    }
  }

  // 直接校验 fetchAppSecretsFromOfficialApk 与 createScriptableBinaryRangeFetcher
  const fetchRange = createScriptableBinaryRangeFetcher({ Request: FakeScriptableRequest });
  const fetched = await fetchAppSecretsFromOfficialApk({
    fetchJson: async () => ({ data: { androidNewestVersion: "V4.3.3" } }),
    fetchRange,
  });
  assert.equal(fetched.apkVersion, "4.3.3");
  assert.equal(fetched.nativeAppKey, "203900001");
  assert.equal(fetched.nativeAppSecret, "SyntheticProdSecretKey32Chars001");
  assert.ok(fetched.downloadedBytes < zipBytes.length, "切片下载字节数必须小于整包大小");
  assert.ok(rangeCalls.length >= 3);

  // 通过 Scriptable 无头模式 fetch-secrets 端到端写入 Keychain 且输出不含明文 secret
  const kcMap = new Map();
  let shortcutOutput = null;
  await runScriptableMain({
    Request: FakeScriptableRequest,
    Keychain: {
      contains: (k) => kcMap.has(k),
      get: (k) => kcMap.get(k),
      set: (k, v) => kcMap.set(k, v),
      remove: (k) => kcMap.delete(k),
    },
    Script: {
      setShortcutOutput: (o) => {
        shortcutOutput = o;
      },
      complete: () => {},
    },
    config: { runsInWidget: false, runsWithSiri: true },
    args: { shortcutParameter: "fetch-secrets" },
  });

  assert.equal(shortcutOutput.ok, true);
  assert.equal(shortcutOutput.mode, "fetch-secrets");
  assert.equal(shortcutOutput.nativeAppKey, "203900001");
  assert.ok(!JSON.stringify(shortcutOutput).includes("SyntheticProdSecretKey32Chars001"));

  const savedCfg = JSON.parse(kcMap.get(KEYCHAIN_CONFIG_KEY));
  assert.equal(savedCfg.nativeAppKey, "203900001");
  assert.equal(savedCfg.nativeAppSecret, "SyntheticProdSecretKey32Chars001");
});

test("real local LynkCo APK Range slice + pure-JS inflate matches Python appsecret_keyvault byte-for-byte", async (t) => {
  const apkPath = path.join(REPO_ROOT, "lynkco-64-v4.3.1.apk");
  const pyExe = path.join(REPO_ROOT, ".venv", "Scripts", "python.exe");
  const kvDir = path.join(REPO_ROOT, "workspace", "refs", "LynkCoHelper", "LynkCoHelper", "tools");
  if (!fs.existsSync(apkPath) || !fs.existsSync(pyExe) || !fs.existsSync(path.join(kvDir, "appsecret_keyvault.py"))) {
    t.skip("本地未放置 lynkco-64-v4.3.1.apk 或参考提取脚本，跳过实包逐字节一致性校验");
    return;
  }

  const stat = fs.statSync(apkPath);
  const fd = fs.openSync(apkPath, "r");
  let sliceResult;
  try {
    sliceResult = await fetchZipEntryByRange({
      url: "https://local-apk.invalid/lynkco-64-v4.3.1.apk",
      entryName: KEYVAULT_ENTRY_PATH,
      fetchRange: async (_url, start, end) => {
        const clampedEnd = Math.min(stat.size - 1, end);
        const len = clampedEnd - start + 1;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        return {
          status: 206,
          headers: { "Content-Range": `bytes ${start}-${clampedEnd}/${stat.size}` },
          bytes: new Uint8Array(buf),
        };
      },
    });
  } finally {
    fs.closeSync(fd);
  }

  assert.ok(sliceResult.downloadedBytes < 200 * 1024, `期望仅读取 <200 KB，实际 ${sliceResult.downloadedBytes}`);
  const jsExtracted = extractKeyVaultFromSo(sliceResult.bytes);

  const pyHashes = JSON.parse(
    execFileSync(
      pyExe,
      [
        "-c",
        "import hashlib, json, sys; sys.path.insert(0, sys.argv[1]); import appsecret_keyvault as kv; lib = kv.read_library(sys.argv[2]); k, s = kv.extract(sys.argv[2]); print(json.dumps({'libHash': hashlib.sha256(lib).hexdigest(), 'keyHash': hashlib.sha256(k.encode()).hexdigest(), 'secHash': hashlib.sha256(s.encode()).hexdigest()}))",
        kvDir,
        apkPath,
      ],
      { encoding: "utf8" }
    )
  );

  assert.equal(sha256Hex(Buffer.from(sliceResult.bytes).toString("latin1")).length, 64);
  const nodeLibHash = (await import("node:crypto")).createHash("sha256").update(sliceResult.bytes).digest("hex");
  assert.equal(nodeLibHash, pyHashes.libHash, "纯 JS inflateRaw 解压出的 libkeyvault.so 必须与 Python zipfile 逐字节一致");
  assert.equal(sha256Hex(jsExtracted.nativeAppKey), pyHashes.keyHash);
  assert.equal(sha256Hex(jsExtracted.nativeAppSecret), pyHashes.secHash);
});
