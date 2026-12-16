// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: car;
/**
 * Lynk & Co iOS Auto (Scriptable 全功能独立版 v1.0.0-beta.1)
 * 零外部依赖 · 密钥存 iOS Keychain · 支持桌面小组件 + 快捷指令每日自动运行 + 内置滑块短信登录
 * Source: https://github.com/zimiaonei/lynkco-shizuku-auto
 */
await (async function (globalScope) {
  "use strict";
  const __m = Object.create(null);

  __m["core/crypto.js"] = (function () {
    /**
     * 纯 JavaScript 零外部依赖密码学与编码工具：
     * - 完整兼容 iOS JavaScriptCore（Scriptable / Loon / Surge / Stash / Quantumult X / Shadowrocket）与 Node.js；
     * - 严禁依赖 Node `crypto`、浏览器 `SubtleCrypto` 或外网 CryptoJS CDN。
     */

    const BASE64_ALPHABET =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    /**
     * 将字符串编码为 UTF-8 字节数组（Uint8Array）。
     * @param {string} str
     * @returns {Uint8Array}
     */
    function utf8ToBytes(str) {
      const input = String(str ?? "");
      const out = [];
      for (let i = 0; i < input.length; i++) {
        let code = input.charCodeAt(i);
        if (code < 0x80) {
          out.push(code);
        } else if (code < 0x800) {
          out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if ((code & 0xfc00) === 0xd800 && i + 1 < input.length) {
          const next = input.charCodeAt(i + 1);
          if ((next & 0xfc00) === 0xdc00) {
            i += 1;
            code = 0x10000 + (((code & 0x3ff) << 10) | (next & 0x3ff));
            out.push(
              0xf0 | (code >> 18),
              0x80 | ((code >> 12) & 0x3f),
              0x80 | ((code >> 6) & 0x3f),
              0x80 | (code & 0x3f)
            );
          } else {
            out.push(0xef, 0xbf, 0xbd);
          }
        } else {
          out.push(
            0xe0 | (code >> 12),
            0x80 | ((code >> 6) & 0x3f),
            0x80 | (code & 0x3f)
          );
        }
      }
      return new Uint8Array(out);
    }

    /**
     * 将输入统一转为 Uint8Array。
     * @param {string | Uint8Array | ArrayLike<number>} input
     * @returns {Uint8Array}
     */
    function toBytes(input) {
      if (input instanceof Uint8Array) {
        return input;
      }
      if (typeof input === "string") {
        return utf8ToBytes(input);
      }
      if (input && typeof input.length === "number") {
        return Uint8Array.from(input);
      }
      return new Uint8Array(0);
    }

    /**
     * 将字节数组编码为标准 Base64 字符串。
     * @param {Uint8Array} bytes
     * @returns {string}
     */
    function bytesToBase64(bytes) {
      const arr = toBytes(bytes);
      let out = "";
      for (let i = 0; i < arr.length; i += 3) {
        const b0 = arr[i];
        const has1 = i + 1 < arr.length;
        const has2 = i + 2 < arr.length;
        const b1 = has1 ? arr[i + 1] : 0;
        const b2 = has2 ? arr[i + 2] : 0;
        const triple = (b0 << 16) | (b1 << 8) | b2;
        out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
        out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
        out += has1 ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : "=";
        out += has2 ? BASE64_ALPHABET[triple & 0x3f] : "=";
      }
      return out;
    }

    const BASE64_DECODE_MAP = (() => {
      const table = new Int16Array(128).fill(-1);
      for (let i = 0; i < BASE64_ALPHABET.length; i++) {
        table[BASE64_ALPHABET.charCodeAt(i)] = i;
      }
      return table;
    })();

    /**
     * 将标准 Base64 字符串解码为 Uint8Array（纯 JS 零依赖，兼容 iOS Scriptable `Data.toBase64String()`）。
     * @param {string} b64
     * @returns {Uint8Array}
     */
    function base64ToBytes(b64) {
      const clean = String(b64 ?? "").replace(/[\r\n\s]+/g, "");
      if (!clean) {
        return new Uint8Array(0);
      }
      let pad = 0;
      if (clean.endsWith("==")) pad = 2;
      else if (clean.endsWith("=")) pad = 1;
      const outLen = Math.max(0, Math.floor((clean.length * 3) / 4) - pad);
      const out = new Uint8Array(outLen);
      let outPos = 0;
      for (let i = 0; i < clean.length; i += 4) {
        const c0 = clean.charCodeAt(i);
        const c1 = clean.charCodeAt(i + 1);
        const c2 = i + 2 < clean.length ? clean.charCodeAt(i + 2) : 61;
        const c3 = i + 3 < clean.length ? clean.charCodeAt(i + 3) : 61;
        const v0 = c0 < 128 ? BASE64_DECODE_MAP[c0] : -1;
        const v1 = c1 < 128 ? BASE64_DECODE_MAP[c1] : -1;
        const v2 = c2 === 61 ? 0 : c2 < 128 ? BASE64_DECODE_MAP[c2] : -1;
        const v3 = c3 === 61 ? 0 : c3 < 128 ? BASE64_DECODE_MAP[c3] : -1;
        if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
          throw new Error("Base64 解码失败：包含非法字符");
        }
        const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        if (outPos < outLen) out[outPos++] = (triple >> 16) & 0xff;
        if (outPos < outLen) out[outPos++] = (triple >> 8) & 0xff;
        if (outPos < outLen) out[outPos++] = triple & 0xff;
      }
      return out;
    }

    /**
     * 将字节数组编码为小写十六进制字符串。
     * @param {Uint8Array} bytes
     * @returns {string}
     */
    function bytesToHex(bytes) {
      const arr = toBytes(bytes);
      let out = "";
      for (let i = 0; i < arr.length; i++) {
        out += arr[i].toString(16).padStart(2, "0");
      }
      return out;
    }

    // ------------------------- MD5 (RFC 1321) -------------------------

    const MD5_SHIFTS = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];

    const MD5_K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) {
      MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
    }

    function rotl32(val, shift) {
      return ((val << shift) | (val >>> (32 - shift))) >>> 0;
    }

    function rotr32(val, shift) {
      return ((val >>> shift) | (val << (32 - shift))) >>> 0;
    }

    /**
     * 计算 MD5 16 字节摘要（RFC 1321）。
     * @param {string | Uint8Array} input
     * @returns {Uint8Array}
     */
    function md5Bytes(input) {
      const msg = toBytes(input);
      const origLen = msg.length;
      const bitLenLo = (origLen * 8) >>> 0;
      const bitLenHi = Math.floor((origLen * 8) / 0x100000000) >>> 0;

      const padLen = ((56 - ((origLen + 1) % 64)) + 64) % 64;
      const totalLen = origLen + 1 + padLen + 8;
      const buf = new Uint8Array(totalLen);
      buf.set(msg, 0);
      buf[origLen] = 0x80;

      const view = new DataView(buf.buffer);
      view.setUint32(totalLen - 8, bitLenLo, true);
      view.setUint32(totalLen - 4, bitLenHi, true);

      let a0 = 0x67452301;
      let b0 = 0xefcdab89;
      let c0 = 0x98badcfe;
      let d0 = 0x10325476;

      const M = new Uint32Array(16);
      for (let offset = 0; offset < totalLen; offset += 64) {
        for (let j = 0; j < 16; j++) {
          M[j] = view.getUint32(offset + j * 4, true);
        }

        let A = a0;
        let B = b0;
        let C = c0;
        let D = d0;

        for (let i = 0; i < 64; i++) {
          let F = 0;
          let g = 0;
          if (i < 16) {
            F = (B & C) | (~B & D);
            g = i;
          } else if (i < 32) {
            F = (D & B) | (~D & C);
            g = (5 * i + 1) % 16;
          } else if (i < 48) {
            F = B ^ C ^ D;
            g = (3 * i + 5) % 16;
          } else {
            F = C ^ (B | ~D);
            g = (7 * i) % 16;
          }
          F = (F + A + MD5_K[i] + M[g]) >>> 0;
          A = D;
          D = C;
          C = B;
          B = (B + rotl32(F, MD5_SHIFTS[i])) >>> 0;
        }

        a0 = (a0 + A) >>> 0;
        b0 = (b0 + B) >>> 0;
        c0 = (c0 + C) >>> 0;
        d0 = (d0 + D) >>> 0;
      }

      const digest = new Uint8Array(16);
      const outView = new DataView(digest.buffer);
      outView.setUint32(0, a0, true);
      outView.setUint32(4, b0, true);
      outView.setUint32(8, c0, true);
      outView.setUint32(12, d0, true);
      return digest;
    }

    /**
     * 计算 MD5 摘要的 Base64 表示（用于阿里云 API 网关 `content-md5`）。
     * @param {string | Uint8Array} input
     * @returns {string}
     */
    function md5Base64(input) {
      return bytesToBase64(md5Bytes(input));
    }

    // ------------------------- SHA-256 (FIPS 180-4) -------------------------

    const SHA256_K = new Uint32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
      0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
      0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
      0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
      0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
      0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]);

    /**
     * 计算 SHA-256 32 字节摘要（FIPS 180-4）。
     * @param {string | Uint8Array} input
     * @returns {Uint8Array}
     */
    function sha256Bytes(input) {
      const msg = toBytes(input);
      const origLen = msg.length;
      const bitLenHi = Math.floor((origLen * 8) / 0x100000000) >>> 0;
      const bitLenLo = (origLen * 8) >>> 0;

      const padLen = ((56 - ((origLen + 1) % 64)) + 64) % 64;
      const totalLen = origLen + 1 + padLen + 8;
      const buf = new Uint8Array(totalLen);
      buf.set(msg, 0);
      buf[origLen] = 0x80;

      const view = new DataView(buf.buffer);
      view.setUint32(totalLen - 8, bitLenHi, false);
      view.setUint32(totalLen - 4, bitLenLo, false);

      let h0 = 0x6a09e667;
      let h1 = 0xbb67ae85;
      let h2 = 0x3c6ef372;
      let h3 = 0xa54ff53a;
      let h4 = 0x510e527f;
      let h5 = 0x9b05688c;
      let h6 = 0x1f83d9ab;
      let h7 = 0x5be0cd19;

      const W = new Uint32Array(64);
      for (let offset = 0; offset < totalLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
          W[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
          const s0 = rotr32(W[i - 15], 7) ^ rotr32(W[i - 15], 18) ^ (W[i - 15] >>> 3);
          const s1 = rotr32(W[i - 2], 17) ^ rotr32(W[i - 2], 19) ^ (W[i - 2] >>> 10);
          W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }

        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        let f = h5;
        let g = h6;
        let h = h7;

        for (let i = 0; i < 64; i++) {
          const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
          const ch = (e & f) ^ (~e & g);
          const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
          const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const temp2 = (S0 + maj) >>> 0;

          h = g;
          g = f;
          f = e;
          e = (d + temp1) >>> 0;
          d = c;
          c = b;
          b = a;
          a = (temp1 + temp2) >>> 0;
        }

        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
      }

      const digest = new Uint8Array(32);
      const outView = new DataView(digest.buffer);
      outView.setUint32(0, h0, false);
      outView.setUint32(4, h1, false);
      outView.setUint32(8, h2, false);
      outView.setUint32(12, h3, false);
      outView.setUint32(16, h4, false);
      outView.setUint32(20, h5, false);
      outView.setUint32(24, h6, false);
      outView.setUint32(28, h7, false);
      return digest;
    }

    /**
     * 计算字符串的 SHA-256 十六进制指纹（空字符串返回空串，与 Python `sha256_hex` 对齐）。
     * @param {string} value
     * @returns {string}
     */
    function sha256Hex(value) {
      if (!value) {
        return "";
      }
      return bytesToHex(sha256Bytes(String(value)));
    }

    // ------------------------- HMAC-SHA256 (RFC 2104) -------------------------

    /**
     * 计算 HMAC-SHA256 32 字节摘要（RFC 2104）。
     * @param {string | Uint8Array} key
     * @param {string | Uint8Array} message
     * @returns {Uint8Array}
     */
    function hmacSha256Bytes(key, message) {
      const blockSize = 64;
      let keyBytes = toBytes(key);
      if (keyBytes.length > blockSize) {
        keyBytes = sha256Bytes(keyBytes);
      }
      const paddedKey = new Uint8Array(blockSize);
      paddedKey.set(keyBytes, 0);

      const oKeyPad = new Uint8Array(blockSize);
      const iKeyPad = new Uint8Array(blockSize);
      for (let i = 0; i < blockSize; i++) {
        oKeyPad[i] = paddedKey[i] ^ 0x5c;
        iKeyPad[i] = paddedKey[i] ^ 0x36;
      }

      const msgBytes = toBytes(message);
      const inner = new Uint8Array(blockSize + msgBytes.length);
      inner.set(iKeyPad, 0);
      inner.set(msgBytes, blockSize);
      const innerHash = sha256Bytes(inner);

      const outer = new Uint8Array(blockSize + innerHash.length);
      outer.set(oKeyPad, 0);
      outer.set(innerHash, blockSize);
      return sha256Bytes(outer);
    }

    /**
     * 计算 HMAC-SHA256 摘要的 Base64 表示（用于阿里云 API 网关 `x-ca-signature`）。
     * @param {string | Uint8Array} key
     * @param {string | Uint8Array} message
     * @returns {string}
     */
    function hmacSha256Base64(key, message) {
      return bytesToBase64(hmacSha256Bytes(key, message));
    }

    // ------------------------- 随机标识符 -------------------------

    function randomBytes(length) {
      const arr = new Uint8Array(length);
      if (
        typeof globalThis !== "undefined" &&
        globalThis.crypto &&
        typeof globalThis.crypto.getRandomValues === "function"
      ) {
        globalThis.crypto.getRandomValues(arr);
        return arr;
      }
      let seed = Date.now() ^ 0x5f3759df;
      for (let i = 0; i < length; i++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const r = Math.floor(Math.random() * 256);
        arr[i] = (r ^ ((seed >>> 16) & 0xff)) & 0xff;
      }
      return arr;
    }

    /**
     * 生成标准 RFC 4122 UUID v4。
     * @returns {string}
     */
    function randomUuidV4() {
      const b = randomBytes(16);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = bytesToHex(b);
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
    }

    /**
     * 生成 16 位小写十六进制随机 deviceId（对齐 Python `uuid.uuid4().hex[:16]`）。
     * @returns {string}
     */
    function randomDeviceId16() {
      return bytesToHex(randomBytes(8));
    }

    return { utf8ToBytes, toBytes, bytesToBase64, base64ToBytes, bytesToHex, md5Bytes, md5Base64, sha256Bytes, sha256Hex, hmacSha256Bytes, hmacSha256Base64, randomUuidV4, randomDeviceId16 };
  })();

  __m["core/signature.js"] = (function () {
    /**
     * 阿里云 API 网关 HMAC-SHA256 签名与领克 App iOS 原生请求头构造模块。
     * 与 `src/lynkco/common.py` 逐字节对齐，并由 `ios/tests/crypto_and_signature.test.mjs` 做跨语言验证。
     */

    const { hmacSha256Base64, md5Base64, randomUuidV4 } = __m["core/crypto.js"];

    const BASE_URL = "https://app-api-gw-toc.lynkco.com";
    const NATIVE_BASE_URL = "https://app-services.lynkco.com.cn";
    const NATIVE_APP_UA = "CA_iOS_SDK_2.0";

    const APP_VERSION = "4.2.8";
    const APP_BUILD = "40208072";
    const IOS_DEVICE_NAME = "iPhone";
    const IOS_DEVICE_MODEL = "iPhone 15 Pro";
    const IOS_OS_VERSION = "27.0.1";
    const IOS_SIGNATURE_HEADERS =
      "X-Ca-Key,X-Ca-Nonce,X-Ca-Signature-Method,X-Ca-Timestamp,X-Ca-Version,token";

    const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];

    /**
     * 格式化 RFC 1123 GMT 时间戳，与 Python `time.strftime("%a, %d %b %Y %H:%M:%S GMT", gmtime)` 一致。
     * @param {Date} [date]
     * @returns {string}
     */
    function formatGmtDate(date = new Date()) {
      const d = date instanceof Date ? date : new Date(date);
      const pad2 = (n) => String(n).padStart(2, "0");
      return (
        `${WEEKDAYS[d.getUTCDay()]}, ${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ` +
        `${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} GMT`
      );
    }

    /**
     * 格式化本地（或东八区）`YYYY-MM-DD HH:MM:SS` 时间戳，用于 `openTimeStamp`。
     * @param {Date} [date]
     * @returns {string}
     */
    function formatLocalDateTime(date = new Date()) {
      const d = date instanceof Date ? date : new Date(date);
      const pad2 = (n) => String(n).padStart(2, "0");
      return (
        `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
        `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
      );
    }

    /**
     * 将布尔配置归一化为字符串 `"true"` 或 `"false"`。
     * @param {unknown} value
     * @param {boolean} [defaultVal=false]
     * @returns {"true" | "false"}
     */
    function normalizeBoolString(value, defaultVal = false) {
      if (typeof value === "boolean") {
        return value ? "true" : "false";
      }
      const raw = String(value ?? "").trim().toLowerCase();
      if (!raw) {
        return defaultVal ? "true" : "false";
      }
      if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") {
        return "true";
      }
      if (raw === "0" || raw === "false" || raw === "no" || raw === "off") {
        return "false";
      }
      return defaultVal ? "true" : "false";
    }

    /**
     * 规范化 Bearer token（若缺失前缀则自动补齐 `bearer`）。
     * @param {string} token
     * @returns {string}
     */
    function normalizeBearerToken(token) {
      const cleaned = String(token ?? "").trim();
      if (!cleaned) {
        return "";
      }
      return cleaned.toLowerCase().startsWith("bearer") ? cleaned : `bearer${cleaned}`;
    }

    /**
     * 构造通用原生 App 请求头集合。
     */
    function buildNativeAppHeaders({
      deviceId = "",
      token = "",
      accountId = "",
      extra = null,
    } = {}) {
      const headers = {
        "User-Agent": NATIVE_APP_UA,
        appVersionCode: APP_VERSION,
        appVersionName: APP_BUILD,
        publicPlatform: "iOS",
        gl_dev_name: IOS_DEVICE_NAME,
        gl_dev_model: IOS_DEVICE_MODEL,
        gl_dev_brand: "Apple",
        gl_dev_platform: "iOS",
        gl_os_version: IOS_OS_VERSION,
        gl_app_version: APP_VERSION,
        gl_app_build: APP_BUILD,
        gl_dev_id: String(deviceId ?? "").trim(),
      };
      if (token) {
        headers.svcsid = token;
      }
      if (accountId) {
        headers.gl_user_id = accountId;
      }
      if (extra && typeof extra === "object") {
        Object.assign(headers, extra);
      }
      return headers;
    }

    /**
     * 构造分享接口所需的非敏感风控元数据 JSON。
     * `isUsingVpn` / `isSetProxy` 默认 `"false"`，避免硬编码 true 触发风控。
     */
    function buildIosSecurityInfo({
      deviceId = "",
      isUsingVpn = false,
      isSetProxy = false,
    } = {}) {
      const devId = String(deviceId ?? "").trim();
      return JSON.stringify({
        osVersion: IOS_OS_VERSION,
        platform: "ios",
        os: "iOS",
        brand: "Apple",
        model: IOS_DEVICE_MODEL,
        appVersion: APP_VERSION,
        isUsingVpn: normalizeBoolString(isUsingVpn, false),
        isSetProxy: normalizeBoolString(isSetProxy, false),
        isJailbreak: "false",
        isCharging: "4",
        battery: "95",
        networkType: "NETWORK_5G",
        screenResolution: "1179 * 2556",
        channel: "ios%E5%AE%98%E6%96%B9",
        geelyDeviceId: devId,
        deviceUUID: devId,
        deviceToken: "",
      });
    }

    /**
     * 构造按字典序拼接的查询字符串（忽略 null/undefined/空串），对齐 Python `build_native_signature`。
     * 注意：签名串使用未 URL 编码的原始值（与 Python `f"{k}={v}"` 保持一致）。
     * @param {Record<string, unknown> | null | undefined} query
     * @returns {string}
     */
    function buildSortedRawQuery(query) {
      if (!query || typeof query !== "object") {
        return "";
      }
      const keys = Object.keys(query).sort();
      const pairs = [];
      for (const k of keys) {
        const v = query[k];
        if (v !== null && v !== undefined && v !== "") {
          pairs.push(`${k}=${String(v)}`);
        }
      }
      return pairs.join("&");
    }

    /**
     * 构造实际发送的 URL（带标准 URL 编码 query 参数）。
     * @param {string} baseUrl
     * @param {string} path
     * @param {Record<string, unknown> | null | undefined} query
     * @returns {string}
     */
    function buildRequestUrl(baseUrl, path, query) {
      const url = `${baseUrl}${path}`;
      if (!query || typeof query !== "object") {
        return url;
      }
      const parts = [];
      for (const [k, v] of Object.entries(query)) {
        if (v !== null && v !== undefined) {
          parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
        }
      }
      if (parts.length === 0) {
        return url;
      }
      return url.includes("?") ? `${url}&${parts.join("&")}` : `${url}?${parts.join("&")}`;
    }

    /**
     * 阿里云 API 网关标准 HMAC-SHA256 请求签名：
     * METHOD\nAccept\nContent-MD5\nContent-Type\nDate\n(header:value\n)*path(?sorted_query)
     */
    function buildNativeSignature({
      method,
      path,
      query = null,
      accept = "application/json; charset=utf-8",
      contentType = "application/x-www-form-urlencoded; charset=utf-8",
      signatureHeadersOrder = "x-ca-nonce,x-ca-timestamp,x-ca-key",
      body = null,
      extraCaHeaders = null,
      signatureHeaderItems = null,
      appKey = "",
      appSecret = "",
      nonce = "",
      timestamp = "",
      dateStr = "",
    }) {
      if (!appSecret) {
        throw new Error("缺少 NATIVE_APP_SECRET，无法生成阿里云 API 网关签名");
      }
      const resolvedNonce = nonce || randomUuidV4();
      const resolvedTimestamp = timestamp || String(Date.now());
      const resolvedDate = dateStr || formatGmtDate();

      let contentMd5 = "";
      if (body !== null && body !== undefined && body.length > 0) {
        contentMd5 = md5Base64(body);
      }

      const parts = [
        String(method || "GET").toUpperCase(),
        "\n",
        accept,
        "\n",
        contentMd5,
        "\n",
        contentType,
        "\n",
        resolvedDate,
        "\n",
      ];

      const resultHeaders = {};
      if (signatureHeaderItems !== null && signatureHeaderItems !== undefined) {
        const items =
          typeof signatureHeaderItems === "function"
            ? signatureHeaderItems(resolvedNonce, resolvedTimestamp)
            : signatureHeaderItems;
        for (const [headerName, headerVal] of items) {
          parts.push(`${headerName}:${headerVal}`);
          parts.push("\n");
          resultHeaders[headerName] = headerVal;
        }
      } else {
        if (!appKey) {
          throw new Error("缺少 NATIVE_APP_KEY，无法生成阿里云 API 网关签名");
        }
        const caHeaders = {
          "x-ca-key": appKey,
          "x-ca-nonce": resolvedNonce,
          "x-ca-timestamp": resolvedTimestamp,
        };
        if (extraCaHeaders && typeof extraCaHeaders === "object") {
          Object.assign(caHeaders, extraCaHeaders);
        }
        for (const k of Object.keys(caHeaders).sort()) {
          parts.push(`${k}:${caHeaders[k]}`);
          parts.push("\n");
        }
        Object.assign(resultHeaders, caHeaders);
      }

      parts.push(path);
      const sortedQuery = buildSortedRawQuery(query);
      if (sortedQuery) {
        parts.push("?");
        parts.push(sortedQuery);
      }

      const stringToSign = parts.join("");
      const signature = hmacSha256Base64(appSecret, stringToSign);

      const result = {
        ...resultHeaders,
        "x-ca-signature-headers": signatureHeadersOrder,
        "x-ca-signature": signature,
        date: resolvedDate,
        accept,
        "content-type": contentType,
      };
      if (contentMd5) {
        result["content-md5"] = contentMd5;
      }
      return result;
    }

    /**
     * 构造领克 App iOS 网关标准签名请求头集合。
     */
    function buildIosSignature({
      method,
      path,
      token = "",
      query = null,
      body = null,
      accept = "application/json",
      contentType = "application/json; charset=UTF-8",
      appKey = "",
      appSecret = "",
      nonce = "",
      timestamp = "",
      dateStr = "",
    }) {
      if (!appKey) {
        throw new Error("缺少 NATIVE_APP_KEY，无法生成 iOS 网关签名");
      }
      const normalizedToken = token || "";
      return buildNativeSignature({
        method,
        path,
        query,
        accept,
        contentType,
        body,
        signatureHeadersOrder: IOS_SIGNATURE_HEADERS,
        signatureHeaderItems: (curNonce, curTimestamp) => [
          ["X-Ca-Key", appKey],
          ["X-Ca-Nonce", curNonce],
          ["X-Ca-Signature-Method", "HmacSHA256"],
          ["X-Ca-Timestamp", curTimestamp],
          ["X-Ca-Version", "1"],
          ["token", normalizedToken],
        ],
        appKey,
        appSecret,
        nonce,
        timestamp,
        dateStr,
      });
    }

    return { BASE_URL, NATIVE_BASE_URL, NATIVE_APP_UA, APP_VERSION, APP_BUILD, IOS_DEVICE_NAME, IOS_DEVICE_MODEL, IOS_OS_VERSION, IOS_SIGNATURE_HEADERS, formatGmtDate, formatLocalDateTime, normalizeBoolString, normalizeBearerToken, buildNativeAppHeaders, buildIosSecurityInfo, buildSortedRawQuery, buildRequestUrl, buildNativeSignature, buildIosSignature };
  })();

  __m["core/state.js"] = (function () {
    /**
     * 配置解析、凭据防回退状态机、当日幂等防重锁与运行历史环缓模块。
     * - 密钥优先级：独立字段 > 整合 JSON（appSecrets）；
     * - 凭据防回退：自动续期轮换产生的新 refreshToken 永不被旧手动配置回退，仅在手动配置值指纹变化时覆盖。
     */

    const { sha256Hex } = __m["core/crypto.js"];

    const STATE_SCHEMA_VERSION = 1;
    const DEFAULT_HISTORY_LIMIT = 20;

    function createEmptyState() {
      return {
        schemaVersion: STATE_SCHEMA_VERSION,
        user: {
          token: "",
          refreshToken: "",
          deviceId: "",
          tokenExpireAt: null,
          refreshExpireAt: null,
        },
        meta: {
          lastConfigRefreshTokenHash: "",
          source: "",
          updatedAt: "",
          lastGoodUpdateUrl: "",
        },
        dailyDone: {
          date: "",
          completedAt: "",
          alreadySigned: false,
          signOk: false,
          shareOk: false,
          pointBefore: "",
          pointAfter: "",
          growthBefore: "",
          growthAfter: "",
          growthLevel: "",
          continueDays: null,
        },
        lastRun: null,
        history: [],
      };
    }

    /**
     * 归一化读取到的状态对象，避免旧版或部分字段缺失引发异常。
     * @param {unknown} raw
     */
    function normalizeState(raw) {
      const base = createEmptyState();
      if (!raw || typeof raw !== "object") {
        return base;
      }
      const src = raw;
      if (src.user && typeof src.user === "object") {
        base.user = {
          token: String(src.user.token ?? "").trim(),
          refreshToken: String(src.user.refreshToken ?? "").trim(),
          deviceId: String(src.user.deviceId ?? "").trim(),
          tokenExpireAt: src.user.tokenExpireAt ?? null,
          refreshExpireAt: src.user.refreshExpireAt ?? null,
        };
      }
      if (src.meta && typeof src.meta === "object") {
        base.meta = {
          lastConfigRefreshTokenHash: String(
            src.meta.lastConfigRefreshTokenHash ?? src.meta.lastEnvRefreshTokenHash ?? ""
          ).trim(),
          source: String(src.meta.source ?? "").trim(),
          updatedAt: String(src.meta.updatedAt ?? "").trim(),
          lastGoodUpdateUrl: String(src.meta.lastGoodUpdateUrl ?? "").trim(),
        };
      }
      if (src.dailyDone && typeof src.dailyDone === "object") {
        base.dailyDone = {
          ...base.dailyDone,
          ...src.dailyDone,
        };
      }
      if (src.lastRun && typeof src.lastRun === "object") {
        base.lastRun = src.lastRun;
      }
      if (Array.isArray(src.history)) {
        base.history = src.history.slice(0, DEFAULT_HISTORY_LIMIT);
      }
      return base;
    }

    /**
     * 解析应用级签名密钥（独立字段优先于整合 JSON `appSecrets`）。
     * @param {Record<string, unknown>} config
     */
    function resolveSecrets(config = {}) {
      let bundled = {};
      const rawBundled = config.appSecrets ?? config.LYNKCO_APP_SECRETS ?? "";
      if (typeof rawBundled === "string" && rawBundled.trim()) {
        try {
          const parsed = JSON.parse(rawBundled.trim());
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            bundled = parsed;
          }
        } catch {
          // 畸形 JSON 不抛出未捕获异常，由状态检查清晰提示
        }
      } else if (rawBundled && typeof rawBundled === "object" && !Array.isArray(rawBundled)) {
        bundled = rawBundled;
      }

      const pick = (directKeys, bundledKey) => {
        for (const k of directKeys) {
          const val = String(config[k] ?? "").trim();
          if (val) {
            return { value: val, source: "direct" };
          }
        }
        const bVal = String(bundled[bundledKey] ?? "").trim();
        if (bVal) {
          return { value: bVal, source: "appSecrets" };
        }
        return { value: "", source: "missing" };
      };

      const nativeAppKey = pick(["nativeAppKey", "LYNKCO_NATIVE_APP_KEY"], "nativeAppKey");
      const nativeAppSecret = pick(["nativeAppSecret", "LYNKCO_NATIVE_APP_SECRET"], "nativeAppSecret");
      const nativeAppCode = pick(["nativeAppCode", "LYNKCO_NATIVE_APP_CODE"], "nativeAppCode");
      const loginAppCode = pick(["loginAppCode", "LYNKCO_LOGIN_APP_CODE"], "loginAppCode");

      return {
        nativeAppKey: nativeAppKey.value,
        nativeAppSecret: nativeAppSecret.value,
        nativeAppCode: nativeAppCode.value,
        loginAppCode: loginAppCode.value,
        status: {
          NATIVE_APP_KEY: { configured: Boolean(nativeAppKey.value), source: nativeAppKey.source },
          NATIVE_APP_SECRET: {
            configured: Boolean(nativeAppSecret.value),
            source: nativeAppSecret.source,
          },
          NATIVE_APP_CODE: { configured: Boolean(nativeAppCode.value), source: nativeAppCode.source },
          LOGIN_APP_CODE: { configured: Boolean(loginAppCode.value), source: loginAppCode.source },
        },
      };
    }

    /**
     * 凭据防回退状态机：
     * 1. 当手动配置的 refreshToken 存在且其 SHA-256 指纹与上次不同，认定用户显式更新了凭据，覆盖运行态并清空旧 accessToken；
     * 2. 当指纹一致，沿用运行态持久化中已续期轮换出的最新 refreshToken / token / deviceId，严禁回退；
     * 3. 若无 refreshToken，支持静态兜底 token。
     */
    function resolveCredentials(config = {}, rawState = null) {
      const state = normalizeState(rawState);
      const cfgRt = String(config.refreshToken ?? config.LYNKCO_REFRESH_TOKEN ?? "").trim();
      const cfgDev = String(config.deviceId ?? config.LYNKCO_DEVICE_ID ?? "").trim();
      const cfgTok = String(config.token ?? config.LYNKCO_TOKEN ?? "").trim();

      const cfgRtHash = sha256Hex(cfgRt);
      const lastHash = state.meta.lastConfigRefreshTokenHash;
      const configRefreshTokenUpdated = Boolean(cfgRt && cfgRtHash !== lastHash);

      let mutated = false;
      let decision = "state";

      if (configRefreshTokenUpdated) {
        state.user.refreshToken = cfgRt;
        if (cfgDev) {
          state.user.deviceId = cfgDev;
        }
        state.user.token = "";
        state.user.tokenExpireAt = null;
        state.user.refreshExpireAt = null;
        state.meta.lastConfigRefreshTokenHash = cfgRtHash;
        state.meta.source = "config";
        state.meta.updatedAt = new Date().toISOString();
        mutated = true;
        decision = "config_override";
      } else {
        if (!state.user.refreshToken && cfgRt) {
          state.user.refreshToken = cfgRt;
          mutated = true;
          decision = "config_recover";
        }
        if (!state.user.deviceId && cfgDev) {
          state.user.deviceId = cfgDev;
          mutated = true;
        }
        if (!state.user.refreshToken && !state.user.token && cfgTok) {
          decision = "config_static_token";
        } else if (!state.user.refreshToken && !state.user.token && !cfgTok) {
          decision = "missing";
        } else if (decision !== "config_recover") {
          decision = "state";
        }
      }

      return {
        state,
        mutated,
        decision,
        configRefreshTokenUpdated,
        refreshToken: state.user.refreshToken,
        deviceId: state.user.deviceId,
        stateToken: state.user.token,
        token: state.user.token || cfgTok,
        tokenExpireAt: state.user.tokenExpireAt,
        refreshExpireAt: state.user.refreshExpireAt,
      };
    }

    /**
     * 续期成功后更新状态（保留 `lastConfigRefreshTokenHash` 防止下次被旧手动配置回退）。
     */
    function applyRefreshedCredentials(rawState, refreshed, deviceId) {
      const state = normalizeState(rawState);
      state.user.token = String(refreshed.token ?? "").trim();
      if (deviceId) {
        state.user.deviceId = String(deviceId).trim();
      }
      if (refreshed.refreshToken) {
        state.user.refreshToken = String(refreshed.refreshToken).trim();
      }
      if (refreshed.expireAt !== undefined && refreshed.expireAt !== null) {
        state.user.tokenExpireAt = refreshed.expireAt;
      }
      if (refreshed.refreshExpireAt !== undefined && refreshed.refreshExpireAt !== null) {
        state.user.refreshExpireAt = refreshed.refreshExpireAt;
      }
      state.meta.source = "refresh";
      state.meta.updatedAt = new Date().toISOString();
      return state;
    }

    /**
     * 交互登录或 MITM 捕获新凭据后更新状态，并快照当前手动配置的 refreshToken 指纹防回退。
     */
    function applyCapturedOrLoginCredentials(
      rawState,
      fields,
      { source = "login", configRefreshToken = "" } = {}
    ) {
      const state = normalizeState(rawState);
      if (fields.token !== undefined) {
        state.user.token = String(fields.token ?? "").trim();
      }
      if (fields.refreshToken !== undefined && String(fields.refreshToken).trim()) {
        state.user.refreshToken = String(fields.refreshToken).trim();
      }
      if (fields.deviceId !== undefined && String(fields.deviceId).trim()) {
        state.user.deviceId = String(fields.deviceId).trim();
      }
      if (fields.expireAt !== undefined) {
        state.user.tokenExpireAt = fields.expireAt;
      } else if (fields.tokenExpireAt !== undefined) {
        state.user.tokenExpireAt = fields.tokenExpireAt;
      }
      if (fields.refreshExpireAt !== undefined) {
        state.user.refreshExpireAt = fields.refreshExpireAt;
      }
      state.meta.source = source;
      state.meta.updatedAt = new Date().toISOString();
      if (configRefreshToken) {
        state.meta.lastConfigRefreshTokenHash = sha256Hex(String(configRefreshToken).trim());
      }
      return state;
    }

    /**
     * 计算东八区（北京时间 UTC+8）自然日键 `YYYY-MM-DD`，保证全球任意时区按领克业务日幂等。
     * @param {Date | number} [now]
     * @returns {string}
     */
    function getChinaDateKey(now = new Date()) {
      const ms = now instanceof Date ? now.getTime() : Number(now);
      const shanghai = new Date(ms + 8 * 3600 * 1000);
      const y = shanghai.getUTCFullYear();
      const m = String(shanghai.getUTCMonth() + 1).padStart(2, "0");
      const d = String(shanghai.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    }

    function isTodayDone(rawState, now = new Date()) {
      const state = normalizeState(rawState);
      return state.dailyDone.date === getChinaDateKey(now);
    }

    function markTodayDone(rawState, summary = {}, now = new Date()) {
      const state = normalizeState(rawState);
      const dateKey = getChinaDateKey(now);
      state.dailyDone = {
        date: dateKey,
        completedAt: new Date(now instanceof Date ? now.getTime() : Number(now)).toISOString(),
        alreadySigned: Boolean(summary.alreadySigned),
        signOk: Boolean(summary.signOk),
        shareOk: Boolean(summary.shareOk),
        pointBefore: String(summary.pointBefore ?? ""),
        pointAfter: String(summary.pointAfter ?? ""),
        growthBefore: String(summary.growthBefore ?? ""),
        growthAfter: String(summary.growthAfter ?? ""),
        growthLevel: String(summary.growthLevel ?? ""),
        continueDays: summary.continueDays ?? null,
      };
      return state;
    }

    function clearTodayDone(rawState) {
      const state = normalizeState(rawState);
      state.dailyDone = createEmptyState().dailyDone;
      return state;
    }

    function appendRunHistory(rawState, record, maxItems = DEFAULT_HISTORY_LIMIT) {
      const state = normalizeState(rawState);
      state.lastRun = record;
      state.history = [record, ...(state.history || [])].slice(0, maxItems);
      return state;
    }

    return { STATE_SCHEMA_VERSION, DEFAULT_HISTORY_LIMIT, createEmptyState, normalizeState, resolveSecrets, resolveCredentials, applyRefreshedCredentials, applyCapturedOrLoginCredentials, getChinaDateKey, isTodayDone, markTodayDone, clearTodayDone, appendRunHistory };
  })();

  __m["core/client.js"] = (function () {
    /**
     * 领克 App 协议 API 核心客户端（登录/续期/签到/成长/任务/动态探索文章/两步与三步分享）。
     * 所有网络调用均通过外部注入的 `httpRequest` 适配器完成，天然兼容 Scriptable、各代理客户端与 Node 测试。
     */

    const { randomDeviceId16 } = __m["core/crypto.js"];
    const { APP_VERSION, BASE_URL, IOS_DEVICE_MODEL, NATIVE_BASE_URL, buildIosSecurityInfo, buildIosSignature, buildNativeAppHeaders, buildNativeSignature, buildRequestUrl, formatLocalDateTime, normalizeBearerToken } = __m["core/signature.js"];
    const { applyCapturedOrLoginCredentials, applyRefreshedCredentials, resolveCredentials, resolveSecrets } = __m["core/state.js"];

    const EP_USER_INFO = "/auth/user/info";
    const EP_REFRESH = "/auth/login/refresh";
    const EP_SECURITY_CONFIG = "/auth/v1/security/config";
    const EP_GEETEST_VALIDATE = "/auth/v1/security/geeTestV4/validate";
    const EP_SEND_SMS = "/auth/login/sliding/sendSms";
    const EP_MOBILE_CODE_LOGIN = "/auth/login/mobileCodeLogin";

    const EP_SIGN_DAY_INFO = "/up/api/v1/user/sign/day/info";
    const EP_SIGN_UPGRADE = "/up/api/v1/user/sign/upgrade";
    const EP_CONTINUE_DAYS = "/up/api/v1/userReward/getContinueDaysAndSignCard";
    const EP_MY_GROWTH = "/app/energy/my/growth";
    const EP_TASK_LIST = "/up/api/v1/userReward/getTaskList";
    const EP_MY_ENERGY = "/app/energy/myEnergy";

    const EP_GET_SHARE_CODE = "/app/v1/task/getShareCode";
    const EP_SHARE_LOOKUP = "/app/v1/task/shareCodeToUserId";
    const EP_SHARE_CHECK = "/app/v1/task/shareContentContectCheck";
    const EP_SHARE_REPORT = "/app/v1/task/shareContentContectReporting";
    const EP_SHARE_REPORTING_SIMPLE = "/app/v1/task/shareReporting";
    const EP_EXPLORE_SQUARE_INDEX = "/app/explore/home-page/square/index2";

    const H5_SHARE_ORIGIN = "https://h5.lynkco.com";
    const DEFAULT_SHARE_ARTICLE_ID = "2075054309774663680";
    const EXPLORE_SQUARE_PAGE_COUNT = 5;
    const TOKEN_CACHE_SAFETY_MARGIN_MS = 60 * 1000;

    function articleShareUrl(articleId) {
      return (
        "https://h5.lynkco.com/app-h5/dist/web/pages/exploration/article/index.html" +
        `?id=${articleId}&isShare=lynkco%3A%2F%2Fwx%2F%3FrouteUrl%3D%2Fpages%2Fexploration%2Farticle%2Findex.js%3Fid%3D${articleId}`
      );
    }

    /**
     * 递归查找广场文章流中第一篇『文章』类型内容。
     */
    function findArticle(value) {
      if (!value || typeof value !== "object") {
        return {};
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findArticle(item);
          if (found.articleId) {
            return found;
          }
        }
        return {};
      }
      const articleId = value.articleId;
      const contentType = value.contentType || value.contentTypeCode;
      if (articleId && (!contentType || contentType === "文章" || contentType === "article")) {
        return {
          articleId: String(articleId),
          title: String(value.title || ""),
        };
      }
      for (const child of Object.values(value)) {
        const found = findArticle(child);
        if (found.articleId) {
          return found;
        }
      }
      return {};
    }

    function parseJsonStrict(resp, label) {
      if (resp.json && typeof resp.json === "object") {
        return resp.json;
      }
      try {
        return JSON.parse(resp.text || "");
      } catch {
        const snippet = String(resp.text || "").slice(0, 200);
        throw new Error(`[${label}] 接口未返回有效 JSON（HTTP ${resp.status}），响应体前200字符: ${snippet}`);
      }
    }

    function parseRefreshResponse(data, fallbackRefreshToken, redactor) {
      if (!data || data.code !== "success") {
        const safe = redactor ? JSON.stringify(redactor.maskSensitive(data)) : "[redacted]";
        throw new Error(
          `refreshToken 续期失败，接口返回: ${safe}。可能是 refreshToken 已过期（约 30 天有效），请重新登录或重新捕获凭据。`
        );
      }
      const tokenDto = (data.data && data.data.centerTokenDto) || {};
      const token = tokenDto.token;
      if (!token) {
        throw new Error("refreshToken 续期响应异常，未找到 centerTokenDto.token 字段");
      }
      const newRefreshToken = tokenDto.refreshToken || fallbackRefreshToken || "";
      if (redactor) {
        redactor.register(token);
        redactor.register(newRefreshToken);
      }
      return {
        token: String(token),
        refreshToken: String(newRefreshToken),
        expireAt: tokenDto.expireAt ?? null,
        refreshExpireAt: tokenDto.refreshExpireAt ?? null,
      };
    }

    function isRetryableNetworkError(err) {
      if (!err) {
        return false;
      }
      if (err.retryable === true) {
        return true;
      }
      const msg = String(err.message || err).toLowerCase();
      return (
        msg.includes("timeout") ||
        msg.includes("timed out") ||
        msg.includes("network") ||
        msg.includes("connection") ||
        msg.includes("econnreset") ||
        msg.includes("socket") ||
        msg.includes("offline")
      );
    }

    /**
     * 带重试的 HTTP 请求封装：每次重试都会重新调用 `buildHeaders()` 生成全新 nonce 与时间戳签名。
     */
    async function requestWithRetry({
      httpRequest,
      method,
      url,
      buildHeaders,
      body = null,
      retries = 2,
      timeoutMs = 30000,
      retryDelayMs = 3000,
      sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      onRetry = null,
    }) {
      let lastErr = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        const headers = buildHeaders();
        try {
          return await httpRequest({
            method,
            url,
            headers,
            body,
            timeoutMs,
          });
        } catch (err) {
          lastErr = err;
          if (attempt < retries && isRetryableNetworkError(err)) {
            if (typeof onRetry === "function") {
              onRetry(attempt + 1, retries, err);
            }
            if (retryDelayMs > 0) {
              await sleep(retryDelayMs);
            }
            continue;
          }
          throw err;
        }
      }
      throw lastErr;
    }

    /**
     * 领克 App 协议客户端。
     */
    class LynkCoClient {
      constructor({
        httpRequest,
        secrets,
        deviceId = "",
        token = "",
        redactor = null,
        sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        timeoutMs = 30000,
        retries = 2,
        retryDelayMs = 3000,
        isUsingVpn = false,
        isSetProxy = false,
        logger = null,
      }) {
        if (typeof httpRequest !== "function") {
          throw new Error("LynkCoClient 需要有效的 httpRequest 传输函数");
        }
        this.httpRequest = httpRequest;
        this.secrets = secrets || {};
        this.deviceId = String(deviceId || "").trim();
        this.token = normalizeBearerToken(token);
        this.redactor = redactor;
        this.sleep = sleep;
        this.timeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000;
        this.retries = Number(retries) >= 0 ? Number(retries) : 2;
        this.retryDelayMs = Number(retryDelayMs) >= 0 ? Number(retryDelayMs) : 3000;
        this.isUsingVpn = isUsingVpn;
        this.isSetProxy = isSetProxy;
        this.logger = logger;

        if (this.redactor) {
          this.redactor.registerMany([
            this.token,
            this.secrets.nativeAppSecret,
            this.secrets.nativeAppCode,
            this.secrets.loginAppCode,
          ]);
        }
      }

      setToken(token) {
        this.token = normalizeBearerToken(token);
        if (this.redactor) {
          this.redactor.register(this.token);
        }
      }

      setDeviceId(deviceId) {
        this.deviceId = String(deviceId || "").trim();
      }

      _requireSecret(field, label) {
        const val = String(this.secrets[field] || "").trim();
        if (!val) {
          throw new Error(`未配置 ${label}，请先在配置面板/脚本设置中补齐领克应用签名密钥`);
        }
        return val;
      }

      async _send({
        baseUrl = BASE_URL,
        method,
        path,
        query = null,
        body = null,
        buildHeaders,
        expectStatus2xx = false,
        label = `${method} ${path}`,
      }) {
        const url = buildRequestUrl(baseUrl, path, query);
        const resp = await requestWithRetry({
          httpRequest: this.httpRequest,
          method,
          url,
          body,
          buildHeaders,
          retries: this.retries,
          timeoutMs: this.timeoutMs,
          retryDelayMs: this.retryDelayMs,
          sleep: this.sleep,
          onRetry: (attempt, max, err) => {
            if (this.logger) {
              this.logger.warn(
                `请求超时/断连，重试第 ${attempt}/${max} 次: ${
                  this.redactor ? this.redactor.redactText(String(err.message || err)) : err.message
                }`
              );
            }
          },
        });
        if (expectStatus2xx && (resp.status < 200 || resp.status >= 300)) {
          throw new Error(`[${label}] HTTP 状态码异常: ${resp.status}`);
        }
        return parseJsonStrict(resp, label);
      }

      // ------------------------- 登录与 Token 续期 -------------------------

      async refreshTokenByAppCode(refreshTokenValue, deviceId = this.deviceId) {
        const appCode = this._requireSecret("nativeAppCode", "NATIVE_APP_CODE");
        const query = {
          refreshToken: refreshTokenValue,
          deviceId,
          deviceType: "IOS",
          appVersion: APP_VERSION,
        };
        const data = await this._send({
          baseUrl: NATIVE_BASE_URL,
          method: "GET",
          path: EP_REFRESH,
          query,
          expectStatus2xx: true,
          label: "AppCode Refresh",
          buildHeaders: () => ({
            Authorization: `APPCODE ${appCode}`,
            accept: "application/json",
            "content-type": "application/json; charset=UTF-8",
            token: "",
            "x-ca-version": "1",
            ...buildNativeAppHeaders({ deviceId }),
          }),
        });
        return parseRefreshResponse(data, refreshTokenValue, this.redactor);
      }

      async refreshTokenBySignature(refreshTokenValue, deviceId = this.deviceId) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        const query = { deviceId, refreshToken: refreshTokenValue };
        const data = await this._send({
          baseUrl: NATIVE_BASE_URL,
          method: "GET",
          path: EP_REFRESH,
          query,
          expectStatus2xx: true,
          label: "HMAC Refresh",
          buildHeaders: () => ({
            ...buildIosSignature({
              method: "GET",
              path: EP_REFRESH,
              query,
              token: "",
              appKey,
              appSecret,
            }),
            ca_version: "1",
            "x-requiretoken": "false",
            oauth: "false",
            ...buildNativeAppHeaders({ deviceId }),
          }),
        });
        return parseRefreshResponse(data, refreshTokenValue, this.redactor);
      }

      async refreshToken(refreshTokenValue, deviceId = this.deviceId) {
        let appCodeErr = null;
        if (this.secrets.nativeAppCode) {
          try {
            return await this.refreshTokenByAppCode(refreshTokenValue, deviceId);
          } catch (err) {
            appCodeErr = err;
            if (this.logger) {
              this.logger.warn(
                `AppCode 续期失败，自动回退 HMAC 签名方案: ${
                  this.redactor ? this.redactor.redactText(String(err.message || err)) : err.message
                }`
              );
            }
          }
        }
        try {
          return await this.refreshTokenBySignature(refreshTokenValue, deviceId);
        } catch (sigErr) {
          const m1 = appCodeErr ? String(appCodeErr.message || appCodeErr) : "未配置 nativeAppCode";
          const m2 = String(sigErr.message || sigErr);
          throw new Error(
            `refreshToken 续期失败，两套认证方案均未成功。方案一(AppCode): ${m1} | 方案二(HMAC签名): ${m2}`
          );
        }
      }

      async getSecurityConfig(deviceId = this.deviceId || randomDeviceId16()) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        const loginAppCode = String(this.secrets.loginAppCode || "").trim();
        const query = { type: "GEE_TEST_V4" };
        return this._send({
          baseUrl: NATIVE_BASE_URL,
          method: "GET",
          path: EP_SECURITY_CONFIG,
          query,
          expectStatus2xx: true,
          label: "Geetest Config",
          buildHeaders: () => {
            const sigHeaders = loginAppCode
              ? buildNativeSignature({
                  method: "GET",
                  path: EP_SECURITY_CONFIG,
                  query,
                  accept: "application/json; charset=utf-8",
                  contentType: "application/x-www-form-urlencoded; charset=utf-8",
                  signatureHeadersOrder: "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
                  extraCaHeaders: { "x-ca-appcode": loginAppCode },
                  appKey,
                  appSecret,
                })
              : buildIosSignature({
                  method: "GET",
                  path: EP_SECURITY_CONFIG,
                  query,
                  token: "",
                  appKey,
                  appSecret,
                });
            return {
              ...sigHeaders,
              ca_version: "1",
              tenantid: "569001643002",
              "x-refresh-token": "true",
              ...buildNativeAppHeaders({ deviceId }),
            };
          },
        });
      }

      async validateGeetest(
        deviceId,
        { lotNumber, captchaOutput, passToken, genTime, scene = "mobileLoginSendsms" }
      ) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        const loginAppCode = String(this.secrets.loginAppCode || "").trim();
        const body = JSON.stringify({
          passToken,
          lotNumber,
          genTime,
          captchaOutput,
          scene,
        });
        return this._send({
          baseUrl: NATIVE_BASE_URL,
          method: "POST",
          path: EP_GEETEST_VALIDATE,
          body,
          expectStatus2xx: true,
          label: "Geetest Validate",
          buildHeaders: () => {
            const sigHeaders = loginAppCode
              ? buildNativeSignature({
                  method: "POST",
                  path: EP_GEETEST_VALIDATE,
                  accept: "application/json; charset=utf-8",
                  contentType: "application/json; charset=utf-8",
                  signatureHeadersOrder: "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
                  body,
                  extraCaHeaders: { "x-ca-appcode": loginAppCode },
                  appKey,
                  appSecret,
                })
              : buildIosSignature({
                  method: "POST",
                  path: EP_GEETEST_VALIDATE,
                  body,
                  token: "",
                  appKey,
                  appSecret,
                });
            return {
              ...sigHeaders,
              ca_version: "1",
              tenantid: "569001643002",
              "x-refresh-token": "true",
              ...buildNativeAppHeaders({ deviceId }),
            };
          },
        });
      }

      async sendLoginSms(deviceId, mobile, certifyId) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        const body = JSON.stringify({ mobile, challenge: certifyId });
        return this._send({
          baseUrl: NATIVE_BASE_URL,
          method: "POST",
          path: EP_SEND_SMS,
          body,
          expectStatus2xx: true,
          label: "Send SMS",
          buildHeaders: () => ({
            ...buildIosSignature({
              method: "POST",
              path: EP_SEND_SMS,
              body,
              accept: "application/json",
              contentType: "application/json; charset=UTF-8",
              appKey,
              appSecret,
            }),
            ca_version: "1",
            ...buildNativeAppHeaders({ deviceId }),
          }),
        });
      }

      async loginByMobileCode(deviceId, mobile, verificationCode) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        const query = {
          deviceType: "IOS",
          appVersion: APP_VERSION,
          hardwareDeviceId: deviceId,
          mobile,
          deviceModel: IOS_DEVICE_MODEL,
          verificationCode,
        };
        const body = "{}";
        const data = await this._send({
          baseUrl: NATIVE_BASE_URL,
          method: "POST",
          path: EP_MOBILE_CODE_LOGIN,
          query,
          body,
          expectStatus2xx: true,
          label: "Mobile Login",
          buildHeaders: () => ({
            ...buildIosSignature({
              method: "POST",
              path: EP_MOBILE_CODE_LOGIN,
              query,
              body,
              accept: "application/json",
              contentType: "application/json; charset=UTF-8",
              appKey,
              appSecret,
            }),
            certifyid: "",
            ca_version: "1",
            ...buildNativeAppHeaders({ deviceId }),
          }),
        });
        const parsed = parseRefreshResponse(data, "", this.redactor);
        return { ...parsed, deviceId };
      }

      // ------------------------- 每日签到与状态查询 -------------------------

      _signedGatewayRequest({ method, path, query = null, body = null, extraHeaders = null, includeTokenInNativeHeaders = false }) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        if (!this.token) {
          throw new Error("token 不能为空");
        }
        return this._send({
          baseUrl: BASE_URL,
          method,
          path,
          query,
          body,
          buildHeaders: () => ({
            ...buildIosSignature({
              method,
              path,
              token: this.token,
              query,
              body,
              accept: "application/json",
              contentType: "application/json; charset=UTF-8",
              appKey,
              appSecret,
            }),
            ca_version: "1",
            "x-requiretoken": "false",
            ...buildNativeAppHeaders({
              deviceId: this.deviceId,
              token: includeTokenInNativeHeaders ? this.token : "",
            }),
            ...(extraHeaders || {}),
          }),
        });
      }

      async getMyEnergy() {
        return this._signedGatewayRequest({ method: "GET", path: EP_MY_ENERGY });
      }

      async getSignDayInfo() {
        return this._signedGatewayRequest({ method: "GET", path: EP_SIGN_DAY_INFO });
      }

      async doSign() {
        return this._signedGatewayRequest({
          method: "POST",
          path: EP_SIGN_UPGRADE,
          body: "{}",
        });
      }

      async getContinueDays() {
        return this._signedGatewayRequest({ method: "GET", path: EP_CONTINUE_DAYS });
      }

      async getGrowth() {
        return this._signedGatewayRequest({ method: "GET", path: EP_MY_GROWTH });
      }

      async getTaskList() {
        return this._signedGatewayRequest({ method: "GET", path: EP_TASK_LIST });
      }

      // ------------------------- 每日文章分享 -------------------------

      async _h5Request({ method, path, query = null, jsonBody = null, extraHeaders = null }) {
        const body = jsonBody !== null ? JSON.stringify(jsonBody) : null;
        return this._signedGatewayRequest({
          method,
          path,
          query,
          body,
          includeTokenInNativeHeaders: true,
          extraHeaders: {
            Origin: "https://h5.lynkco.cn",
            Referer: "https://h5.lynkco.cn/",
            ...(extraHeaders || {}),
          },
        });
      }

      async _nativeShareRequest({ method, path, query = null, extraHeaders = null }) {
        const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
        const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
        return this._send({
          baseUrl: BASE_URL,
          method,
          path,
          query,
          buildHeaders: () => ({
            ...buildIosSignature({
              method,
              path,
              token: this.token,
              query,
              accept: "application/json",
              contentType: "application/json; charset=UTF-8",
              appKey,
              appSecret,
            }),
            ca_version: "1",
            appversion: APP_VERSION,
            ...buildNativeAppHeaders({ deviceId: this.deviceId, token: this.token }),
            ...(extraHeaders || {}),
          }),
        });
      }

      async getLatestArticle() {
        for (let pageNo = 1; pageNo <= EXPLORE_SQUARE_PAGE_COUNT; pageNo++) {
          try {
            const respJson = await this._h5Request({
              method: "POST",
              path: EP_EXPLORE_SQUARE_INDEX,
              jsonBody: {
                dynamicSort: "new",
                uniqueId: "",
                refreshType: "MORE",
                pageNo,
              },
            });
            const found = findArticle(respJson);
            if (found.articleId) {
              return found;
            }
          } catch (err) {
            if (this.logger) {
              this.logger.warn(`拉取第 ${pageNo} 页广场文章异常: ${err.message || err}`);
            }
          }
        }
        return {};
      }

      async getShareCode(articleId = DEFAULT_SHARE_ARTICLE_ID, accountId = "") {
        const targetArticle = articleId || DEFAULT_SHARE_ARTICLE_ID;
        const riskRequestInfo = JSON.stringify({
          openTimeStamp: formatLocalDateTime(),
          shareContentType: 1,
          shareContentURL: articleShareUrl(targetArticle),
        });
        const extraHeaders = {
          risk_type: "1",
          risk_request_info: riskRequestInfo,
          sweet_security_info: buildIosSecurityInfo({
            deviceId: this.deviceId,
            isUsingVpn: this.isUsingVpn,
            isSetProxy: this.isSetProxy,
          }),
          os: "13",
        };
        if (accountId) {
          extraHeaders.gl_user_id = accountId;
        }
        return this._nativeShareRequest({
          method: "GET",
          path: EP_GET_SHARE_CODE,
          extraHeaders,
        });
      }

      async shareReporting(
        shareCode,
        businessNo = DEFAULT_SHARE_ARTICLE_ID,
        firstClassification = "文章",
        secondClassification = ""
      ) {
        return this._h5Request({
          method: "POST",
          path: EP_SHARE_REPORTING_SIMPLE,
          query: { shareCode },
          jsonBody: {
            businessNo: businessNo || DEFAULT_SHARE_ARTICLE_ID,
            eventData: {
              firstClassification,
              secondClassification,
            },
          },
          extraHeaders: {
            Origin: H5_SHARE_ORIGIN,
            Referer: `${H5_SHARE_ORIGIN}/`,
          },
        });
      }

      async shareLookup(shareCode) {
        return this._h5Request({
          method: "POST",
          path: EP_SHARE_LOOKUP,
          jsonBody: { shareCode },
        });
      }

      async shareCheck(contentId, shareCode) {
        return this._h5Request({
          method: "POST",
          path: EP_SHARE_CHECK,
          jsonBody: { contentId, shareCode },
        });
      }

      async shareReport(contentId, shareCode) {
        return this._h5Request({
          method: "POST",
          path: EP_SHARE_REPORT,
          jsonBody: { contentId, shareCode },
        });
      }

      async doShare({
        articleId = "",
        accountId = "",
        contentId = "",
        useSimple = true,
      } = {}) {
        let targetArticleId = articleId;
        let articleTitle = "";
        if (!targetArticleId) {
          const latest = await this.getLatestArticle();
          targetArticleId = latest.articleId || DEFAULT_SHARE_ARTICLE_ID;
          articleTitle = latest.title || "";
        }

        const isAlreadyDoneMsg = (msg) =>
          ["已分享", "已领取", "今日已", "已结束"].some((kw) => String(msg || "").includes(kw));

        if (useSimple) {
          try {
            const codeInfo = await this.getShareCode(targetArticleId, accountId);
            const shareCode = (codeInfo && codeInfo.data) || "";
            if (!shareCode) {
              throw new Error("getShareCode 未返回有效 shareCode");
            }
            const result = await this.shareReporting(shareCode, targetArticleId);
            const codeStr = String((result && result.code) ?? "");
            const msg = String((result && result.message) || "");
            if (codeStr === "200" || codeStr === "success" || isAlreadyDoneMsg(msg)) {
              return {
                ok: true,
                via: "simple",
                articleId: targetArticleId,
                articleTitle,
                detail: { getShareCode: codeInfo, shareReporting: result },
              };
            }
            if (!contentId) {
              return {
                ok: false,
                via: "simple",
                articleId: targetArticleId,
                articleTitle,
                detail: { message: msg || `分享上报返回 code=${codeStr}`, shareReporting: result },
              };
            }
          } catch (err) {
            if (!contentId) {
              return {
                ok: false,
                via: "simple",
                articleId: targetArticleId,
                articleTitle,
                detail: { message: `简化两步法失败: ${err.message || err}` },
              };
            }
          }
        }

        if (!contentId) {
          return {
            ok: false,
            via: "simple",
            articleId: targetArticleId,
            articleTitle,
            detail: { message: "简化两步法未成功，且未提供 contentId 无法回退三步法" },
          };
        }

        let shareCodeForFull = "";
        try {
          const info = await this.getShareCode(targetArticleId, accountId);
          shareCodeForFull = (info && info.data) || "";
        } catch {
          // 保留空串交给后端错误透传
        }
        const lookup = await this.shareLookup(shareCodeForFull);
        const check = await this.shareCheck(contentId, shareCodeForFull);
        const report = await this.shareReport(contentId, shareCodeForFull);
        const codeStr = String((report && report.code) ?? "");
        const msg = String((report && report.message) || "");
        const ok = codeStr === "200" || codeStr === "success" || isAlreadyDoneMsg(msg);
        return {
          ok,
          via: "full",
          articleId: targetArticleId,
          articleTitle,
          detail: { lookup, check, report },
        };
      }
    }

    /**
     * 统一 Token 加载与自动续期（带过期缓存与防回退持久化）。
     */
    async function loadOrRefreshToken({
      config,
      state,
      saveState,
      httpRequest,
      redactor = null,
      sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      nowMs = Date.now(),
      forceRefresh = false,
      logger = null,
    }) {
      const secrets = resolveSecrets(config);
      const resolved = resolveCredentials(config, state);
      let activeState = resolved.state;
      if (resolved.mutated && typeof saveState === "function") {
        await saveState(activeState);
      }

      if (redactor) {
        redactor.registerMany([
          resolved.refreshToken,
          resolved.token,
          secrets.nativeAppSecret,
          secrets.nativeAppCode,
          secrets.loginAppCode,
        ]);
      }

      // 1. 优先命中未过期缓存 token（距过期剩余 > 60 秒）
      if (!forceRefresh && resolved.stateToken && resolved.tokenExpireAt) {
        const remainMs = Number(resolved.tokenExpireAt) - Number(nowMs);
        if (Number.isFinite(remainMs) && remainMs > TOKEN_CACHE_SAFETY_MARGIN_MS) {
          if (logger) {
            logger.info(`命中缓存 token（距过期约 ${Math.floor(remainMs / 1000)} 秒），跳过续期。`);
          }
          return {
            token: normalizeBearerToken(resolved.stateToken),
            deviceId: resolved.deviceId,
            state: activeState,
            source: "cache",
          };
        }
      }

      // 2. 使用 refreshToken + deviceId 自动续期
      if (resolved.refreshToken && resolved.deviceId) {
        const client = new LynkCoClient({
          httpRequest,
          secrets,
          deviceId: resolved.deviceId,
          redactor,
          sleep,
          timeoutMs: config.timeoutMs,
          retries: config.retries,
          logger,
        });
        try {
          const refreshed = await client.refreshToken(resolved.refreshToken, resolved.deviceId);
          activeState = applyRefreshedCredentials(activeState, refreshed, resolved.deviceId);
          if (typeof saveState === "function") {
            await saveState(activeState);
          }
          if (logger) {
            logger.info("已通过 refreshToken 自动续期并持久化最新凭据。");
          }
          return {
            token: normalizeBearerToken(refreshed.token),
            deviceId: resolved.deviceId,
            state: activeState,
            source: "refresh",
          };
        } catch (err) {
          if (logger) {
            logger.warn(
              `refreshToken 自动续期失败，尝试回退静态 token: ${
                redactor ? redactor.redactText(String(err.message || err)) : err.message
              }`
            );
          }
          if (!resolved.token) {
            throw err;
          }
        }
      }

      // 3. 回退静态 token
      if (resolved.token) {
        return {
          token: normalizeBearerToken(resolved.token),
          deviceId: resolved.deviceId,
          state: activeState,
          source: "static",
        };
      }

      throw new Error(
        "未找到有效的领克凭据。请先配置 refreshToken + deviceId，或在 Scriptable 中使用「短信+滑块登录」/ 在代理工具中开启一次 MITM 自动捕获。"
      );
    }

    /**
     * 构造移动端自适应的极验 v4 滑块验证 HTML（供 Scriptable 内置 WebView 使用）。
     */
    function buildGeetestMobileHtml({
      apiServer = "https://captcha4.geely.com",
      captchaId,
      scene = "mobileLoginSendsms",
    }) {
      const safeApiServer = String(apiServer || "https://captcha4.geely.com").replace(/\/+$/, "");
      const host = safeApiServer.replace(/^https?:\/\//i, "");
      const esc = (s) =>
        String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      return `<!DOCTYPE html>
    <html lang="zh-CN">
    <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
    <title>领克登录 · 滑块验证</title>
    <script src="${esc(safeApiServer)}/www/gt4.js"></script>
    <style>
      body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0f172a; color: #f8fafc;
             display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; box-sizing: border-box; }
      h2 { font-size: 18px; margin: 0 0 8px; }
      p { font-size: 13px; color: #94a3b8; margin: 0 0 20px; text-align: center; }
      #status { margin-top: 16px; font-size: 14px; color: #4ade80; text-align: center; }
      #err { margin-top: 16px; font-size: 14px; color: #f87171; display: none; text-align: center; }
      button { margin-top: 14px; padding: 10px 18px; border: 0; border-radius: 10px; background: #3b82f6; color: #fff; font-size: 15px; }
    </style>
    </head>
    <body>
      <h2>领克 App 短信登录验证</h2>
      <p>请完成下方极验滑块，通过后点击右上角「完成」即可自动发短信。</p>
      <div id="captcha-box"></div>
      <div id="status"></div>
      <div id="err">加载极验组件失败，请检查网络后重试。</div>
    <script>
      window.__GEETEST_RESULT__ = null;
      var cfg = {
        captchaId: ${JSON.stringify(String(captchaId || ""))},
        apiServers: [${JSON.stringify(host)}],
        protocol: "https://"
      };
      if (typeof initGeetest === "function") {
        initGeetest(cfg, function (captchaObj) {
          captchaObj.onSuccess(function () {
            var r = captchaObj.getValidate();
            window.__GEETEST_RESULT__ = {
              lotNumber: r.lot_number,
              captchaOutput: r.captcha_output,
              passToken: r.pass_token,
              genTime: r.gen_time,
              scene: ${JSON.stringify(String(scene))}
            };
            document.getElementById("status").textContent = "滑块验证已通过！请点击左上角/右上角关闭窗口以自动发送短信。";
            window.location.href = "lynkco-geetest://done?data=" + encodeURIComponent(JSON.stringify(window.__GEETEST_RESULT__));
          });
          captchaObj.onError(function () {
            document.getElementById("err").style.display = "block";
          });
          captchaObj.onClose(function () {
            document.getElementById("captcha-box").innerHTML = '<button onclick="window.__c.showBox()">重新打开滑块</button>';
          });
          window.__c = captchaObj;
          captchaObj.appendTo("#captcha-box");
          captchaObj.showBox();
        });
      } else {
        document.getElementById("err").style.display = "block";
      }
    </script>
    </body>
    </html>`;
    }



    return { EP_USER_INFO, EP_REFRESH, EP_SECURITY_CONFIG, EP_GEETEST_VALIDATE, EP_SEND_SMS, EP_MOBILE_CODE_LOGIN, EP_SIGN_DAY_INFO, EP_SIGN_UPGRADE, EP_CONTINUE_DAYS, EP_MY_GROWTH, EP_TASK_LIST, EP_MY_ENERGY, EP_GET_SHARE_CODE, EP_SHARE_LOOKUP, EP_SHARE_CHECK, EP_SHARE_REPORT, EP_SHARE_REPORTING_SIMPLE, EP_EXPLORE_SQUARE_INDEX, H5_SHARE_ORIGIN, DEFAULT_SHARE_ARTICLE_ID, EXPLORE_SQUARE_PAGE_COUNT, TOKEN_CACHE_SAFETY_MARGIN_MS, articleShareUrl, findArticle, requestWithRetry, LynkCoClient, loadOrRefreshToken, buildGeetestMobileHtml, applyCapturedOrLoginCredentials };
  })();

  __m["core/keyvault.js"] = (function () {
    /**
     * 零外部依赖纯 JS 官方 APK 切片提取模块（免下载完整 400MB 安装包 · 免电脑 · 免抓包）：
     * 1. 纯 JS RFC 1951 Raw DEFLATE 解压（支持 Stored / Fixed Huffman / Dynamic Huffman）；
     * 2. 分块 HTTP Range 远端 ZIP 切片读取（仅拉取尾部 EOCD + 首段中央目录 + `lib/arm64-v8a/libkeyvault.so`，通常约 130 KB）；
     * 3. 解析领克 4.3.x `libkeyvault.so` 槽位（固定偏移优先 + 4 字节对齐动态结构扫描兜底）；
     * 4. 严禁内置或打印任何真实密钥，由用户设备按需从领克官方公开 CDN 拉取切片后直接写入本机安全存储。
     */

    const LYNKCO_VERSION_INFO_URL = "https://app-api-gw-toc.lynkco.com/app/newest/info";
    const LYNKCO_APK_CDN_PREFIX = "https://app-cdn.lynkco.com/android/lynkco-64-v";
    const KEYVAULT_ENTRY_PATH = "lib/arm64-v8a/libkeyvault.so";
    const KEYVAULT_TABLE_OFFSET = 0x1130;
    const KEYVAULT_TABLE_COUNT_OFFSET = 0x1320;
    const KEYVAULT_ENTRY_SIZE = 0x7c;
    const DEFAULT_FALLBACK_APK_VERSIONS = ["4.3.3", "4.3.1"];

    // ------------------------- RFC 1951 Raw DEFLATE Inflate -------------------------

    const LEN_BASE = new Uint16Array([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
      35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
    ]);
    const LEN_EXTRA = new Uint8Array([
      0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
      3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
    ]);
    const DIST_BASE = new Uint16Array([
      1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
      257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ]);
    const DIST_EXTRA = new Uint8Array([
      0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
      7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
    ]);
    const CL_ORDER = new Uint8Array([
      16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ]);

    function buildHuffmanTable(lengths, count) {
      let maxBits = 0;
      for (let i = 0; i < count; i++) {
        if (lengths[i] > maxBits) maxBits = lengths[i];
      }
      if (maxBits === 0) {
        return { maxBits: 1, counts: new Int32Array(2), symbols: new Int32Array(1) };
      }
      const counts = new Int32Array(maxBits + 1);
      for (let i = 0; i < count; i++) {
        const len = lengths[i];
        if (len > 0) counts[len] += 1;
      }
      const offsets = new Int32Array(maxBits + 1);
      let total = 0;
      for (let bits = 1; bits <= maxBits; bits++) {
        offsets[bits] = total;
        total += counts[bits];
      }
      const symbols = new Int32Array(total);
      for (let sym = 0; sym < count; sym++) {
        const len = lengths[sym];
        if (len > 0) {
          symbols[offsets[len]++] = sym;
        }
      }
      return { maxBits, counts, symbols };
    }

    const FIXED_LIT_TABLE = (() => {
      const lens = new Uint8Array(288);
      for (let i = 0; i <= 143; i++) lens[i] = 8;
      for (let i = 144; i <= 255; i++) lens[i] = 9;
      for (let i = 256; i <= 279; i++) lens[i] = 7;
      for (let i = 280; i <= 287; i++) lens[i] = 8;
      return buildHuffmanTable(lens, 288);
    })();

    const FIXED_DIST_TABLE = (() => {
      const lens = new Uint8Array(32);
      lens.fill(5);
      return buildHuffmanTable(lens, 32);
    })();

    /**
     * 纯 JS RFC 1951 Raw DEFLATE 解压。
     * @param {Uint8Array} src
     * @param {number} [expectedSize]
     * @returns {Uint8Array}
     */
    function inflateRaw(src, expectedSize = 0) {
      const input = src instanceof Uint8Array ? src : Uint8Array.from(src || []);
      let bytePos = 0;
      let bitBuf = 0;
      let bitCount = 0;

      let out = new Uint8Array(expectedSize > 0 ? expectedSize : Math.max(1024, input.length * 3));
      let outPos = 0;

      function ensureCapacity(extra) {
        const needed = outPos + extra;
        if (needed <= out.length) return;
        let nextCap = out.length * 2;
        while (nextCap < needed) nextCap *= 2;
        const grown = new Uint8Array(nextCap);
        grown.set(out.subarray(0, outPos), 0);
        out = grown;
      }

      function readBits(n) {
        while (bitCount < n) {
          if (bytePos >= input.length) {
            throw new Error("DEFLATE 流意外结束");
          }
          bitBuf |= input[bytePos++] << bitCount;
          bitCount += 8;
        }
        const val = bitBuf & ((1 << n) - 1);
        bitBuf >>>= n;
        bitCount -= n;
        return val;
      }

      function decodeSymbol(table) {
        let code = 0;
        let first = 0;
        let index = 0;
        for (let len = 1; len <= table.maxBits; len++) {
          code |= readBits(1);
          const cnt = table.counts[len];
          if (code - cnt < first) {
            return table.symbols[index + (code - first)];
          }
          index += cnt;
          first = (first + cnt) << 1;
          code <<= 1;
        }
        throw new Error("DEFLATE Huffman 解码失败：无效码字");
      }

      let isFinal = 0;
      while (!isFinal) {
        isFinal = readBits(1);
        const blockType = readBits(2);

        if (blockType === 0) {
          // 未压缩块：丢弃当前字节剩余位
          bitBuf = 0;
          bitCount = 0;
          if (bytePos + 4 > input.length) {
            throw new Error("DEFLATE 未压缩块头部截断");
          }
          const len = input[bytePos] | (input[bytePos + 1] << 8);
          const nlen = input[bytePos + 2] | (input[bytePos + 3] << 8);
          bytePos += 4;
          if ((len ^ 0xffff) !== nlen) {
            throw new Error("DEFLATE 未压缩块长度校验失败");
          }
          if (bytePos + len > input.length) {
            throw new Error("DEFLATE 未压缩块数据截断");
          }
          ensureCapacity(len);
          out.set(input.subarray(bytePos, bytePos + len), outPos);
          bytePos += len;
          outPos += len;
        } else if (blockType === 1 || blockType === 2) {
          let litTable = FIXED_LIT_TABLE;
          let distTable = FIXED_DIST_TABLE;

          if (blockType === 2) {
            const hlit = readBits(5) + 257;
            const hdist = readBits(5) + 1;
            const hclen = readBits(4) + 4;

            const clLens = new Uint8Array(19);
            for (let i = 0; i < hclen; i++) {
              clLens[CL_ORDER[i]] = readBits(3);
            }
            const clTable = buildHuffmanTable(clLens, 19);

            const totalCodes = hlit + hdist;
            const allLens = new Uint8Array(totalCodes);
            let idx = 0;
            while (idx < totalCodes) {
              const sym = decodeSymbol(clTable);
              if (sym < 16) {
                allLens[idx++] = sym;
              } else if (sym === 16) {
                if (idx === 0) throw new Error("DEFLATE 动态表重复码位置异常");
                const rep = readBits(2) + 3;
                const prev = allLens[idx - 1];
                for (let r = 0; r < rep && idx < totalCodes; r++) allLens[idx++] = prev;
              } else if (sym === 17) {
                const rep = readBits(3) + 3;
                for (let r = 0; r < rep && idx < totalCodes; r++) allLens[idx++] = 0;
              } else if (sym === 18) {
                const rep = readBits(7) + 11;
                for (let r = 0; r < rep && idx < totalCodes; r++) allLens[idx++] = 0;
              } else {
                throw new Error(`DEFLATE 动态表非法符号: ${sym}`);
              }
            }
            litTable = buildHuffmanTable(allLens.subarray(0, hlit), hlit);
            distTable = buildHuffmanTable(allLens.subarray(hlit, totalCodes), hdist);
          }

          while (true) {
            const sym = decodeSymbol(litTable);
            if (sym < 256) {
              ensureCapacity(1);
              out[outPos++] = sym;
            } else if (sym === 256) {
              break;
            } else {
              const lenIdx = sym - 257;
              if (lenIdx < 0 || lenIdx >= LEN_BASE.length) {
                throw new Error(`DEFLATE 非法长度符号: ${sym}`);
              }
              const length = LEN_BASE[lenIdx] + (LEN_EXTRA[lenIdx] ? readBits(LEN_EXTRA[lenIdx]) : 0);
              const distSym = decodeSymbol(distTable);
              if (distSym < 0 || distSym >= DIST_BASE.length) {
                throw new Error(`DEFLATE 非法距离符号: ${distSym}`);
              }
              const dist = DIST_BASE[distSym] + (DIST_EXTRA[distSym] ? readBits(DIST_EXTRA[distSym]) : 0);
              if (dist > outPos) {
                throw new Error("DEFLATE 滑动窗口回溯越界");
              }
              ensureCapacity(length);
              let copyFrom = outPos - dist;
              for (let k = 0; k < length; k++) {
                out[outPos++] = out[copyFrom++];
              }
            }
          }
        } else {
          throw new Error(`DEFLATE 非法块类型: ${blockType}`);
        }
      }

      return out.subarray(0, outPos);
    }

    // ------------------------- 二进制读取与 ZIP 切片解析 -------------------------

    function readU16LE(buf, off) {
      return (buf[off] | (buf[off + 1] << 8)) >>> 0;
    }

    function readU32LE(buf, off) {
      return (
        (buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24)) >>> 0
      );
    }

    function bytesToAscii(buf, start, len) {
      let s = "";
      for (let i = 0; i < len; i++) {
        s += String.fromCharCode(buf[start + i]);
      }
      return s;
    }

    function getHeaderCaseInsensitive(headers, name) {
      if (!headers || typeof headers !== "object") return "";
      const lower = name.toLowerCase();
      for (const [k, v] of Object.entries(headers)) {
        if (String(k).toLowerCase() === lower) {
          return String(v ?? "").trim();
        }
      }
      return "";
    }

    function parseTotalSizeFromContentRange(headerVal) {
      const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(String(headerVal || ""));
      return m ? Number(m[1]) : 0;
    }

    function findEocdOffset(tailBytes) {
      const minPos = Math.max(0, tailBytes.length - 65557);
      for (let i = tailBytes.length - 22; i >= minPos; i--) {
        if (
          tailBytes[i] === 0x50 &&
          tailBytes[i + 1] === 0x4b &&
          tailBytes[i + 2] === 0x05 &&
          tailBytes[i + 3] === 0x06
        ) {
          const commentLen = readU16LE(tailBytes, i + 20);
          if (i + 22 + commentLen === tailBytes.length) {
            return i;
          }
        }
      }
      return -1;
    }

    /**
     * 通过分块 HTTP Range 从远端 ZIP/APK 中仅下载目标条目（通常约 130 KB，无需下载 400 MB 整包）。
     * @param {object} opts
     * @param {string} opts.url
     * @param {string} [opts.entryName]
     * @param {(url: string, start: number, end: number) => Promise<{status: number, headers: Record<string, string>, bytes: Uint8Array}>} opts.fetchRange
     * @param {number} [opts.retries]
     * @param {(ms: number) => Promise<void>} [opts.sleep]
     */
    async function fetchZipEntryByRange({
      url,
      entryName = KEYVAULT_ENTRY_PATH,
      fetchRange,
      retries = 2,
      sleep = async () => {},
    }) {
      if (typeof fetchRange !== "function") {
        throw new Error("缺少 fetchRange 二进制切片传输函数");
      }

      let downloadedBytes = 0;

      async function rangeWithRetry(start, end) {
        let lastErr = null;
        for (let attempt = 0; attempt <= retries; attempt++) {
          try {
            const res = await fetchRange(url, start, end);
            if (res.status !== 206 && res.status !== 200) {
              throw new Error(`远端切片请求失败（HTTP ${res.status}）`);
            }
            const bytes = res.bytes instanceof Uint8Array ? res.bytes : Uint8Array.from(res.bytes || []);
            downloadedBytes += bytes.length;
            return { ...res, bytes };
          } catch (err) {
            lastErr = err;
            if (attempt < retries) {
              await sleep(800 * (attempt + 1));
              continue;
            }
            throw err;
          }
        }
        throw lastErr;
      }

      // 1. 探测文件总长度并校验 ZIP 魔数 PK\x03\x04
      const probe = await rangeWithRetry(0, 3);
      if (
        probe.bytes.length < 4 ||
        probe.bytes[0] !== 0x50 ||
        probe.bytes[1] !== 0x4b ||
        probe.bytes[2] !== 0x03 ||
        probe.bytes[3] !== 0x04
      ) {
        throw new Error("远端文件不是有效的 APK/ZIP 安装包");
      }
      let totalSize = parseTotalSizeFromContentRange(
        getHeaderCaseInsensitive(probe.headers, "content-range")
      );
      if (!totalSize && probe.status === 200) {
        totalSize = probe.bytes.length;
      }
      if (!totalSize || totalSize < 64) {
        throw new Error("远端 CDN 未返回 Content-Range 总长度，无法执行切片下载");
      }

      // 2. 拉取尾部 EOCD（先拉 4 KB，若有超长注释再回退 64 KB）
      let tailLen = Math.min(4096, totalSize);
      let tail = (await rangeWithRetry(totalSize - tailLen, totalSize - 1)).bytes;
      let eocdOff = findEocdOffset(tail);
      if (eocdOff < 0 && totalSize > tailLen) {
        tailLen = Math.min(65557, totalSize);
        tail = (await rangeWithRetry(totalSize - tailLen, totalSize - 1)).bytes;
        eocdOff = findEocdOffset(tail);
      }
      if (eocdOff < 0) {
        throw new Error("未在 APK 尾部定位到 ZIP EOCD 目录索引");
      }

      const cdSize = readU32LE(tail, eocdOff + 12);
      const cdOffset = readU32LE(tail, eocdOff + 16);
      if (cdSize === 0xffffffff || cdOffset === 0xffffffff || cdOffset + cdSize > totalSize) {
        throw new Error("APK 中央目录偏移异常或为不支持的 ZIP64 格式");
      }

      // 3. 分块扫描中央目录（首块 64 KB 即可在 0.5% 位置命中 lib/arm64-v8a/libkeyvault.so）
      const chunkPlan = [65536, 262144, 524288, 1048576];
      let scanned = 0;
      let chunkIdx = 0;
      let targetEntry = null;

      while (scanned < cdSize && !targetEntry) {
        const step = Math.min(chunkPlan[Math.min(chunkIdx, chunkPlan.length - 1)], cdSize - scanned);
        chunkIdx += 1;
        const chunk = (await rangeWithRetry(cdOffset + scanned, cdOffset + scanned + step - 1)).bytes;
        let pos = 0;
        while (pos + 46 <= chunk.length) {
          if (readU32LE(chunk, pos) !== 0x02014b50) {
            break;
          }
          const compressionMethod = readU16LE(chunk, pos + 10);
          const compressedSize = readU32LE(chunk, pos + 20);
          const uncompressedSize = readU32LE(chunk, pos + 24);
          const nameLen = readU16LE(chunk, pos + 28);
          const extraLen = readU16LE(chunk, pos + 30);
          const commentLen = readU16LE(chunk, pos + 32);
          const localHeaderOffset = readU32LE(chunk, pos + 42);
          const recLen = 46 + nameLen + extraLen + commentLen;
          if (pos + recLen > chunk.length) {
            break;
          }
          const name = bytesToAscii(chunk, pos + 46, nameLen);
          if (name === entryName) {
            targetEntry = {
              compressionMethod,
              compressedSize,
              uncompressedSize,
              localHeaderOffset,
            };
            break;
          }
          pos += recLen;
        }
        if (pos === 0) {
          if (step >= cdSize - scanned) {
            break;
          }
          // 单条记录超出当前块大小时自动放大下一块再读
          continue;
        }
        scanned += pos;
      }

      if (!targetEntry) {
        throw new Error(`APK 中未找到目标文件: ${entryName}`);
      }

      // 4. 拉取目标条目的本地文件头与压缩载荷
      const initialSlack = 30 + entryName.length + 512;
      const firstEnd = Math.min(
        totalSize - 1,
        targetEntry.localHeaderOffset + initialSlack + targetEntry.compressedSize - 1
      );
      let entryBuf = (await rangeWithRetry(targetEntry.localHeaderOffset, firstEnd)).bytes;
      if (entryBuf.length < 30 || readU32LE(entryBuf, 0) !== 0x04034b50) {
        throw new Error("目标条目的 ZIP 本地文件头校验失败");
      }
      const lfhNameLen = readU16LE(entryBuf, 26);
      const lfhExtraLen = readU16LE(entryBuf, 28);
      const payloadStart = 30 + lfhNameLen + lfhExtraLen;
      const payloadEnd = payloadStart + targetEntry.compressedSize;
      if (payloadEnd > entryBuf.length) {
        entryBuf = (
          await rangeWithRetry(
            targetEntry.localHeaderOffset,
            targetEntry.localHeaderOffset + payloadEnd - 1
          )
        ).bytes;
      }
      const rawPayload = entryBuf.subarray(payloadStart, payloadEnd);

      // 5. 解压并返回目标文件内容
      let fileBytes;
      if (targetEntry.compressionMethod === 0) {
        fileBytes = rawPayload;
      } else if (targetEntry.compressionMethod === 8) {
        fileBytes = inflateRaw(rawPayload, targetEntry.uncompressedSize);
      } else {
        throw new Error(`不支持的 ZIP 压缩方式: ${targetEntry.compressionMethod}`);
      }

      if (targetEntry.uncompressedSize > 0 && fileBytes.length !== targetEntry.uncompressedSize) {
        throw new Error(
          `解压长度不一致（期望 ${targetEntry.uncompressedSize}，实际 ${fileBytes.length}）`
        );
      }

      return {
        bytes: fileBytes,
        downloadedBytes,
        totalApkBytes: totalSize,
        compressedSize: targetEntry.compressedSize,
      };
    }

    // ------------------------- KeyVault 二进制槽位解析 -------------------------

    function tryParseKeyVaultAt(libBytes, tableOffset, expectedCount = 4) {
      const countOffset = tableOffset + expectedCount * KEYVAULT_ENTRY_SIZE;
      if (tableOffset < 0 || countOffset + 4 > libBytes.length) {
        return null;
      }
      const count = readU32LE(libBytes, countOffset);
      if (count !== expectedCount) {
        return null;
      }
      const records = [];
      for (let index = 0; index < count; index++) {
        const entry = tableOffset + index * KEYVAULT_ENTRY_SIZE;
        const slot = readU32LE(libBytes, entry);
        const codeLen = readU32LE(libBytes, entry + 0x1c);
        const keyLen = readU32LE(libBytes, entry + 0x34);
        const secLen = readU32LE(libBytes, entry + 0x78);
        if (
          slot !== index + 1 ||
          codeLen <= 0 ||
          codeLen > 11 ||
          keyLen <= 0 ||
          keyLen > 9 ||
          secLen !== 32
        ) {
          return null;
        }

        let code = "";
        for (let i = 0; i < codeLen; i++) {
          const ch = libBytes[entry + 4 + i] ^ libBytes[entry + 0x0f + i];
          if (ch < 0x20 || ch > 0x7e) return null;
          code += String.fromCharCode(ch);
        }
        let key = "";
        for (let i = 0; i < keyLen; i++) {
          const ch = libBytes[entry + 0x20 + i] ^ libBytes[entry + 0x29 + i];
          if (ch < 0x30 || ch > 0x39) return null;
          key += String.fromCharCode(ch);
        }
        if (!/^[0-9]{9}$/.test(key)) {
          return null;
        }
        let secret = "";
        for (let i = 0; i < secLen; i++) {
          const ch = libBytes[entry + 0x38 + i] ^ libBytes[entry + 0x58 + i];
          const ok =
            (ch >= 0x30 && ch <= 0x39) ||
            (ch >= 0x41 && ch <= 0x5a) ||
            (ch >= 0x61 && ch <= 0x7a);
          if (!ok) return null;
          secret += String.fromCharCode(ch);
        }
        records.push({ slot, appCode: code, nativeAppKey: key, nativeAppSecret: secret });
      }
      return { tableOffset, count, records };
    }

    /**
     * 从 `libkeyvault.so` 原始字节中解析生产槽位的 `nativeAppKey` 与 `nativeAppSecret`。
     * 优先校验已验证的 4.3.x 固定偏移 `0x1130`，若偏移变化则自动执行 4 字节对齐结构扫描。
     * @param {Uint8Array} libBytes
     * @param {{ appKey?: string, appCode?: string }} [options]
     */
    function extractKeyVaultFromSo(libBytes, options = {}) {
      const bytes = libBytes instanceof Uint8Array ? libBytes : Uint8Array.from(libBytes || []);
      let parsed = tryParseKeyVaultAt(bytes, KEYVAULT_TABLE_OFFSET, 4);

      if (!parsed) {
        const limit = bytes.length - (4 * KEYVAULT_ENTRY_SIZE + 4);
        for (let off = 0; off <= limit; off += 4) {
          if (readU32LE(bytes, off) !== 1) continue;
          if (readU32LE(bytes, off + 0x78) !== 32) continue;
          if (readU32LE(bytes, off + 4 * KEYVAULT_ENTRY_SIZE) !== 4) continue;
          const candidate = tryParseKeyVaultAt(bytes, off, 4);
          if (candidate) {
            parsed = candidate;
            break;
          }
        }
      }

      if (!parsed || parsed.records.length === 0) {
        throw new Error("未能从 libkeyvault.so 识别到受支持的 KeyVault 槽位结构");
      }

      const wantedKey = String(options.appKey || "").trim();
      const wantedCode = String(options.appCode || "").trim();
      let chosen = parsed.records[0];
      if (wantedKey || wantedCode) {
        const hits = parsed.records.filter(
          (r) =>
            (!wantedKey || r.nativeAppKey === wantedKey) &&
            (!wantedCode || r.appCode === wantedCode)
        );
        if (hits.length !== 1) {
          throw new Error("KeyVault 槽位未唯一匹配指定筛选条件");
        }
        chosen = hits[0];
      }

      return {
        nativeAppKey: chosen.nativeAppKey,
        nativeAppSecret: chosen.nativeAppSecret,
        slotCount: parsed.count,
        matchedOffset: parsed.tableOffset,
      };
    }

    // ------------------------- 官方 CDN 一键提取编排 -------------------------

    /**
     * 从领克官方公开 CDN 按需切片提取 `nativeAppKey` 与 `nativeAppSecret`：
     * 1. 先探测最新官方 Android 版本号（失败自动回退已验证版本列表）；
     * 2. 逐候选版本发起 HTTP Range 切片（约 130 KB），解压 `libkeyvault.so` 并解析槽位；
     * 3. 若配置了 `redactor`，立即注册 `nativeAppSecret` 防脱敏泄漏。
     */
    async function fetchAppSecretsFromOfficialApk({
      fetchJson = null,
      fetchRange,
      preferredVersions = DEFAULT_FALLBACK_APK_VERSIONS,
      redactor = null,
      sleep = async () => {},
      retries = 2,
    }) {
      const candidates = [];
      if (typeof fetchJson === "function") {
        try {
          const info = await fetchJson(LYNKCO_VERSION_INFO_URL);
          const latestRaw = info && info.data && info.data.androidNewestVersion;
          const latestVer = String(latestRaw || "").replace(/^v/i, "").trim();
          if (/^\d+\.\d+\.\d+$/.test(latestVer)) {
            candidates.push(latestVer);
          }
        } catch {
          // 版本探测失败时静默回退到已验证版本列表
        }
      }
      for (const v of preferredVersions || []) {
        const clean = String(v || "").replace(/^v/i, "").trim();
        if (clean && !candidates.includes(clean)) {
          candidates.push(clean);
        }
      }
      if (candidates.length === 0) {
        candidates.push("4.3.1");
      }

      const errors = [];
      for (const ver of candidates) {
        const apkUrl = `${LYNKCO_APK_CDN_PREFIX}${ver}.apk`;
        try {
          const slice = await fetchZipEntryByRange({
            url: apkUrl,
            entryName: KEYVAULT_ENTRY_PATH,
            fetchRange,
            retries,
            sleep,
          });
          const extracted = extractKeyVaultFromSo(slice.bytes);
          if (redactor) {
            redactor.register(extracted.nativeAppSecret);
          }
          return {
            nativeAppKey: extracted.nativeAppKey,
            nativeAppSecret: extracted.nativeAppSecret,
            apkVersion: ver,
            downloadedBytes: slice.downloadedBytes,
            totalApkBytes: slice.totalApkBytes,
            matchedOffset: extracted.matchedOffset,
          };
        } catch (err) {
          const msg = redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err);
          errors.push(`v${ver}: ${msg}`);
        }
      }

      throw new Error(
        `官方 APK 切片提取失败（${errors.join("；")}）。若开启了代理导致连接 app-cdn.lynkco.com 超时，请将其设为直连或临时关闭代理后重试，也可改用手动导入 JSON。`
      );
    }

    return { LYNKCO_VERSION_INFO_URL, LYNKCO_APK_CDN_PREFIX, KEYVAULT_ENTRY_PATH, KEYVAULT_TABLE_OFFSET, KEYVAULT_TABLE_COUNT_OFFSET, KEYVAULT_ENTRY_SIZE, DEFAULT_FALLBACK_APK_VERSIONS, inflateRaw, fetchZipEntryByRange, extractKeyVaultFromSo, fetchAppSecretsFromOfficialApk };
  })();

  __m["core/mirrors.js"] = (function () {
    /**
     * Scriptable 高冗余在线更新镜像源注册表（单一事实来源）：
     * - 严禁内置不受控的第三方公共代理站（如随机 ghproxy），防止供应链劫持；
     * - 优先使用作者本人可控的国内直连镜像（CNB / GitCode / EdgeOne Pages），随后自动回退官方多云 CDN 与 GitHub Raw；
     * - 开通任意国内镜像后，只需将对应项的 `enabled` 改为 `true` 并填入真实地址，重新运行 `node ios/scripts/build.mjs` 即可全网生效。
     */

    const UPDATE_SCRIPT_FILENAME = "lynkco-scriptable.js";
    const UPDATE_MANIFEST_FILENAME = "update-manifest.json";

    const UPDATE_MIRROR_REGISTRY = [
      // ---- 第一梯队：国内骨干网直连（作者自有公开镜像，永久免登录直连，由 GitHub Actions 自动同步） ----
      {
        id: "cnb-cn",
        name: "腾讯 CNB 镜像（国内骨干直连）",
        region: "cn",
        baseUrl: "https://cnb.cool/zimiaonei/lynkco-shizuku-auto/-/git/raw/master/ios/dist",
        enabled: true,
      },
      {
        id: "gitcode-cn",
        name: "GitCode 镜像（国内直连）",
        region: "cn",
        baseUrl: "https://api.gitcode.com/api/v5/repos/zzziao/lynkco-shizuku-auto/raw/ios/dist",
        query: "ref=master",
        enabled: true,
      },
      {
        id: "edgeone-cn",
        name: "腾讯云 EdgeOne 自定义备案域名（国内边缘）",
        region: "cn",
        baseUrl: "", // 若日后在 EdgeOne Makers 绑定已备案自定义域名，填入 https://你的域名/dist 并改 enabled: true
        enabled: false,
      },

      // ---- 第二梯队：全球多云独立 CDN 与源站自动回退 ----
      {
        id: "jsdelivr-cdn",
        name: "jsDelivr 默认智能节点",
        region: "global",
        baseUrl: "https://cdn.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
        enabled: true,
      },
      {
        id: "jsdelivr-fastly",
        name: "jsDelivr Fastly 节点",
        region: "global",
        baseUrl: "https://fastly.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
        enabled: true,
      },
      {
        id: "jsdelivr-testingcf",
        name: "jsDelivr Cloudflare 节点",
        region: "global",
        baseUrl: "https://testingcf.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
        enabled: true,
      },
      {
        id: "jsdelivr-gcore",
        name: "jsDelivr Gcore 节点",
        region: "global",
        baseUrl: "https://gcore.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
        enabled: true,
      },
      {
        id: "edgeone-global",
        name: "腾讯云 EdgeOne Makers（海外边缘）",
        region: "global",
        baseUrl: "https://lynkco-shizuku-auto-968pvuum.edgeone.run/dist",
        enabled: true,
      },
      {
        id: "github-raw",
        name: "GitHub Raw 官方源",
        region: "global",
        baseUrl: "https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/dist",
        enabled: true,
      },
    ];

    function buildMirrorEntry(item) {
      const cleanBase = String(item.baseUrl || "").trim().replace(/\/+$/, "");
      const suffix = item.query ? `?${String(item.query).replace(/^\?/, "")}` : "";
      const scriptUrl = item.scriptUrl
        ? String(item.scriptUrl).trim()
        : cleanBase
          ? `${cleanBase}/${UPDATE_SCRIPT_FILENAME}${suffix}`
          : "";
      const manifestUrl = item.manifestUrl
        ? String(item.manifestUrl).trim()
        : cleanBase
          ? `${cleanBase}/${UPDATE_MANIFEST_FILENAME}${suffix}`
          : "";
      if (!scriptUrl) return null;
      return {
        id: String(item.id || scriptUrl),
        name: String(item.name || item.id || scriptUrl),
        region: item.region === "cn" ? "cn" : "global",
        baseUrl: cleanBase,
        scriptUrl,
        manifestUrl,
      };
    }

    function getEnabledUpdateMirrors() {
      const out = [];
      for (const item of UPDATE_MIRROR_REGISTRY) {
        if (!item.enabled) continue;
        const built = buildMirrorEntry(item);
        if (built) out.push(built);
      }
      return out;
    }

    return { UPDATE_SCRIPT_FILENAME, UPDATE_MANIFEST_FILENAME, UPDATE_MIRROR_REGISTRY, buildMirrorEntry, getEnabledUpdateMirrors };
  })();

  __m["core/notify.js"] = (function () {
    /**
     * 多渠道通知与报告构建模块（对齐 `src/lynkco/notify.py`）：
     * - 支持 iOS 本地系统通知 + Bark（GET 默认 / 可选 POST）+ 飞书 + 钉钉 + 企业微信；
     * - 严格实现单渠道异常隔离，绝不因通知失败导致主任务失败或泄露敏感 Key/Webhook。
     */

    const { buildRequestUrl } = __m["core/signature.js"];

    const BARK_DEFAULT_BASE = "https://api.day.app";
    const BARK_DEFAULT_GROUP = "example";
    const BARK_DEFAULT_TTL = 600;
    const BARK_DEFAULT_METHOD = "get";

    function extractPoint(energyResp) {
      const point = energyResp && energyResp.data ? energyResp.data.point : undefined;
      return point !== undefined && point !== null ? String(point) : "?";
    }

    function extractGrowth(growthResp) {
      const data = (growthResp && growthResp.data) || {};
      const level = data.accountLevelVo || data;
      return [
        level.name !== undefined && level.name !== null ? String(level.name) : "?",
        level.growth !== undefined && level.growth !== null ? String(level.growth) : "?",
      ];
    }

    function extractTasks(tasksResp) {
      const rawTasks = (tasksResp && tasksResp.data) || [];
      if (!Array.isArray(rawTasks)) {
        return [];
      }
      const out = [];
      for (const task of rawTasks) {
        if (!task || typeof task !== "object") {
          continue;
        }
        const rewards = task.rewardContent;
        const reward = Array.isArray(rewards)
          ? rewards.map((x) => String(x)).join(", ")
          : rewards
          ? String(rewards)
          : "";
        out.push({
          name: String(task.taskName || "?"),
          process: String(task.taskProcess || "?"),
          reward: reward || "无奖励字段",
        });
      }
      return out;
    }

    /**
     * 组装完整 Markdown 推送正文（与 Python `build_markdown_report` 保持完全一致格式）。
     */
    function buildMarkdownReport(result) {
      const lines = [];

      if (result.alreadySigned) {
        lines.push("### 签到");
        lines.push("- 今日已签到，无需重复签到");
      } else {
        const signResult = result.signResult || {};
        const signOk = Boolean(signResult.success);
        const signData = signResult.data || {};
        if (signOk) {
          lines.push("### 签到成功");
          if (signData.rewardEnergyNumber !== undefined && signData.rewardEnergyNumber !== null && Number(signData.rewardEnergyNumber) !== 0) {
            lines.push(`- 本次奖励能量体：**+${signData.rewardEnergyNumber}**`);
          }
          if (signData.rewardPointNumber !== undefined && signData.rewardPointNumber !== null && Number(signData.rewardPointNumber) !== 0) {
            lines.push(`- 本次奖励 Co 积分：**+${signData.rewardPointNumber}**`);
          }
          if (signData.rewardSignCardNumber !== undefined && signData.rewardSignCardNumber !== null && Number(signData.rewardSignCardNumber) !== 0) {
            lines.push(`- 本次奖励补签卡：**+${signData.rewardSignCardNumber} 张**`);
          }
        } else {
          lines.push("### 签到失败");
          lines.push(`- ${signResult.message || "未知错误"}`);
        }
      }

      const continueData = (result.continueInfo && result.continueInfo.data) || {};
      if (continueData.continueDays !== undefined && continueData.continueDays !== null) {
        lines.push(`- 连续签到：**${continueData.continueDays} 天**`);
      }
      if (continueData.signCardNumber !== undefined && continueData.signCardNumber !== null) {
        lines.push(`- 签到卡剩余：**${continueData.signCardNumber} 张**`);
      }

      if (result.shareResult !== null && result.shareResult !== undefined) {
        lines.push("\n### 分享任务");
        if (result.shareResult.ok) {
          lines.push("- 状态：**上报成功**");
          if (result.shareResult.articleTitle) {
            lines.push(`- 分享文章：${result.shareResult.articleTitle}`);
          }
        } else {
          const detail = result.shareResult.detail || {};
          lines.push(`- 状态：**失败**（${detail.message || "详情见日志"}）`);
        }
      }

      const [lvlBefore, growthBefore] = extractGrowth(result.growthBefore || {});
      const [lvlAfter, growthAfter] = extractGrowth(result.growthAfter || {});
      lines.push("\n### 能量体（成长值）");
      let growthDeltaStr = "";
      const gBeforeNum = Number(growthBefore);
      const gAfterNum = Number(growthAfter);
      if (
        growthBefore !== "?" &&
        growthAfter !== "?" &&
        Number.isFinite(gBeforeNum) &&
        Number.isFinite(gAfterNum)
      ) {
        const gDelta = Math.trunc(gAfterNum) - Math.trunc(gBeforeNum);
        growthDeltaStr = gDelta > 0 ? `（+${gDelta}）` : gDelta < 0 ? `（${gDelta}）` : "（无变化）";
      }
      lines.push(`- ${lvlBefore} ${growthBefore} -> **${lvlAfter} ${growthAfter}** ${growthDeltaStr}`.trimEnd());

      const tasks = extractTasks(result.tasksAfter || result.tasksBefore || {});
      if (tasks.length > 0) {
        lines.push("\n### 任务进度");
        for (const task of tasks) {
          lines.push(`- ${task.name}：\`${task.process}\`（${task.reward}）`);
        }
      }

      const pointBefore = extractPoint(result.energyBefore || {});
      const pointAfter = extractPoint(result.energyAfter || {});
      lines.push("\n### Co 积分变化");
      let deltaStr = "";
      const beforeNum = Number(pointBefore);
      const afterNum = Number(pointAfter);
      if (
        pointBefore !== "?" &&
        pointAfter !== "?" &&
        Number.isFinite(beforeNum) &&
        Number.isFinite(afterNum)
      ) {
        const delta = Math.trunc(afterNum) - Math.trunc(beforeNum);
        deltaStr = delta > 0 ? `（+${delta}）` : delta < 0 ? `（${delta}）` : "（无变化）";
      }
      lines.push(`- ${pointBefore} -> **${pointAfter}** ${deltaStr}`.trimEnd());

      return lines.join("\n");
    }

    /**
     * 组装适合 iOS 弹窗/通知横幅展示的精简摘要。
     */
    function buildShortSummary(result) {
      const signPart = result.alreadySigned
        ? "签到: 今日已签"
        : result.signResult && result.signResult.success
        ? "签到: 成功"
        : "签到: 失败";
      const sharePart =
        result.shareResult === null || result.shareResult === undefined
          ? "分享: 已跳过"
          : result.shareResult.ok
          ? "分享: 成功"
          : "分享: 失败";
      const pBefore = extractPoint(result.energyBefore || {});
      const pAfter = extractPoint(result.energyAfter || {});
      const [, gBefore] = extractGrowth(result.growthBefore || {});
      const [, gAfter] = extractGrowth(result.growthAfter || {});
      const energyPart = gAfter !== "?" ? ` · 能量体 ${gBefore}→${gAfter}` : "";
      const continueDays =
        result.continueInfo && result.continueInfo.data && result.continueInfo.data.continueDays;
      const daysPart = continueDays !== undefined && continueDays !== null ? ` · 连签${continueDays}天` : "";
      return `${signPart} | ${sharePart} | Co积分 ${pBefore}→${pAfter}${energyPart}${daysPart}`;
    }

    function getConfiguredNotifyChannels(config = {}) {
      return {
        bark: Boolean(String(config.barkKey || "").trim()),
        feishu: Boolean(String(config.feishuWebhook || "").trim()),
        dingtalk: Boolean(String(config.dingtalkWebhook || "").trim()),
        wecom: Boolean(String(config.wecomWebhook || "").trim()),
      };
    }

    function resolveBarkTtl(rawTtl) {
      if (rawTtl === undefined || rawTtl === null || String(rawTtl).trim() === "") {
        return BARK_DEFAULT_TTL;
      }
      const lowered = String(rawTtl).trim().toLowerCase();
      if (lowered === "0" || lowered === "none" || lowered === "off" || lowered === "false") {
        return null;
      }
      const num = Number.parseInt(lowered, 10);
      return Number.isFinite(num) && num > 0 ? num : BARK_DEFAULT_TTL;
    }

    async function sendBarkNotification({
      title,
      markdownBody,
      config = {},
      httpRequest,
      redactor = null,
    }) {
      const barkKey = String(config.barkKey || "").trim();
      if (!barkKey) {
        return { skipped: true };
      }
      if (redactor) {
        redactor.register(barkKey);
      }
      const group = String(config.barkGroup || "").trim() || BARK_DEFAULT_GROUP;
      const ttl = resolveBarkTtl(config.barkTtl);
      const method = String(config.barkMethod || BARK_DEFAULT_METHOD).trim().toLowerCase() === "post"
        ? "post"
        : "get";
      const icon = String(config.barkIcon || "").trim();
      const baseUrl = String(config.barkBaseUrl || BARK_DEFAULT_BASE).trim().replace(/\/+$/, "");

      if (method === "get") {
        const path = `/${barkKey}/${encodeURIComponent(String(title))}/${encodeURIComponent(
          String(markdownBody)
        )}`;
        const params = { group };
        if (ttl !== null) {
          params.ttl = String(ttl);
        }
        if (icon) {
          params.icon = icon;
        }
        const url = buildRequestUrl(baseUrl, path, params);
        const resp = await httpRequest({ method: "GET", url, headers: {}, timeoutMs: 15000 });
        return resp.json || { statusCode: resp.status };
      }

      const payload = {
        title: String(title),
        markdown: String(markdownBody),
        group,
        level: "active",
      };
      if (ttl !== null) {
        payload.ttl = ttl;
      }
      if (icon) {
        payload.icon = icon;
      }
      const resp = await httpRequest({
        method: "POST",
        url: `${baseUrl}/${barkKey}`,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
        timeoutMs: 15000,
      });
      return resp.json || { statusCode: resp.status };
    }

    async function postWebhook({ url, payload, httpRequest, redactor }) {
      const cleaned = String(url || "").trim();
      if (!cleaned) {
        return { skipped: true };
      }
      if (redactor) {
        redactor.register(cleaned);
      }
      const resp = await httpRequest({
        method: "POST",
        url: cleaned,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
        timeoutMs: 15000,
      });
      return resp.json || { statusCode: resp.status };
    }

    async function sendAllNotifications({
      title,
      markdownBody,
      shortSummary,
      config = {},
      httpRequest,
      localNotify = null,
      redactor = null,
    }) {
      const results = {};

      if (typeof localNotify === "function" && config.enableLocalNotify !== false) {
        try {
          await localNotify(title, shortSummary || markdownBody);
          results.local = { ok: true };
        } catch (err) {
          results.local = {
            skipped: true,
            error: redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err),
          };
        }
      } else {
        results.local = { skipped: true };
      }

      const runChannel = async (name, fn) => {
        try {
          results[name] = await fn();
        } catch (err) {
          results[name] = {
            skipped: true,
            error: redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err),
          };
        }
      };

      await runChannel("bark", () =>
        sendBarkNotification({ title, markdownBody, config, httpRequest, redactor })
      );
      await runChannel("wecom", () =>
        postWebhook({
          url: config.wecomWebhook,
          payload: { msgtype: "markdown", markdown: { content: `# ${title}\n\n${markdownBody}` } },
          httpRequest,
          redactor,
        })
      );
      await runChannel("dingtalk", () =>
        postWebhook({
          url: config.dingtalkWebhook,
          payload: { msgtype: "markdown", markdown: { title, text: `## ${title}\n\n${markdownBody}` } },
          httpRequest,
          redactor,
        })
      );
      await runChannel("feishu", () =>
        postWebhook({
          url: config.feishuWebhook,
          payload: {
            msg_type: "interactive",
            card: {
              header: { title: { tag: "plain_text", content: title }, template: "blue" },
              elements: [{ tag: "markdown", content: markdownBody }],
            },
          },
          httpRequest,
          redactor,
        })
      );

      return results;
    }

    return { BARK_DEFAULT_BASE, BARK_DEFAULT_GROUP, BARK_DEFAULT_TTL, BARK_DEFAULT_METHOD, extractPoint, extractGrowth, extractTasks, buildMarkdownReport, buildShortSummary, getConfiguredNotifyChannels, sendBarkNotification, sendAllNotifications };
  })();

  __m["core/redact.js"] = (function () {
    /**
     * 全链路脱敏模块：对齐 `src/lynkco/common.py` 的脱敏策略，
     * 保障日志、运行历史、诊断导出与通知错误中绝不出现明文 Token、AppSecret、BarkKey 或 Webhook。
     */

    const NON_SENSITIVE_KEYS = new Set([
      "tokenexpireat",
      "token_expire_at",
      "refreshexpireat",
      "refresh_expire_at",
      "expireat",
      "expire_at",
      "lastenvrefreshtokenhash",
      "last_env_refresh_token_hash",
      "lastconfigrefreshtokenhash",
      "token_source",
      "source",
    ]);

    const SENSITIVE_EXACT_KEYS = new Set([
      "token",
      "accesstoken",
      "access_token",
      "refreshtoken",
      "refresh_token",
      "ceptoken",
      "cep_token",
      "svctoken",
      "svc_token",
      "svcsid",
      "userid",
      "user_id",
      "accountid",
      "account_id",
      "gl_user_id",
      "appsecret",
      "app_secret",
      "nativeappsecret",
      "native_app_secret",
      "nativeappcode",
      "native_app_code",
      "loginappcode",
      "login_app_code",
      "password",
      "authorization",
      "x_ca_signature",
      "barkkey",
      "bark_key",
      "feishuwebhook",
      "feishu_webhook",
      "dingtalkwebhook",
      "dingtalk_webhook",
      "wecomwebhook",
      "wecom_webhook",
      "passtoken",
      "pass_token",
      "captchaoutput",
      "captcha_output",
    ]);

    const BEARER_PATTERN = /\bbearer[0-9A-Za-z._-]{6,}/gi;
    const APPCODE_PATTERN = /\bAPPCODE\s+[0-9A-Za-z._-]{6,}/gi;
    const KV_SECRET_PATTERN =
      /((?:^|[^A-Za-z0-9_])["']?(?:token|accessToken|access_token|refreshToken|refresh_token|cepToken|svcToken|svcsid|userId|user_id|accountId|account_id|gl_user_id|appSecret|app_secret|nativeAppSecret|native_app_secret|password)["']?\s*[:=]\s*["']?)([^"',\s{}\[\]]+)/gi;

    const SAFE_KV_LITERALS = new Set([
      "***",
      "None",
      "null",
      "undefined",
      "True",
      "False",
      "true",
      "false",
    ]);

    /**
     * 手机号脱敏，仅保留前 3 位与后 4 位。
     * @param {string} mobile
     * @returns {string}
     */
    function maskMobile(mobile) {
      const cleaned = String(mobile ?? "").trim();
      if (cleaned.length >= 7) {
        return `${cleaned.slice(0, 3)}****${cleaned.slice(-4)}`;
      }
      return "***";
    }

    function isSensitiveKey(key) {
      const normalized = String(key).replace(/-/g, "_").toLowerCase();
      if (NON_SENSITIVE_KEYS.has(normalized)) {
        return false;
      }
      return SENSITIVE_EXACT_KEYS.has(normalized);
    }

    /**
     * 创建独立的脱敏上下文，避免并发或单测之间的全局状态串扰。
     */
    function createRedactor() {
      const registered = new Set();

      function register(value) {
        if (typeof value !== "string") {
          return;
        }
        const cleaned = value.trim();
        if (cleaned.length < 6) {
          return;
        }
        registered.add(cleaned);
        if (cleaned.toLowerCase().startsWith("bearer") && cleaned.length > 12) {
          registered.add(cleaned.slice(6));
        }
      }

      function registerMany(values) {
        if (!values) {
          return;
        }
        for (const val of values) {
          register(val);
        }
      }

      function clear() {
        registered.clear();
      }

      function collectSecrets(extraSecrets) {
        const all = new Set(registered);
        if (extraSecrets) {
          for (const item of extraSecrets) {
            if (typeof item === "string" && item.trim().length >= 6) {
              const cleaned = item.trim();
              all.add(cleaned);
              if (cleaned.toLowerCase().startsWith("bearer") && cleaned.length > 12) {
                all.add(cleaned.slice(6));
              }
            }
          }
        }
        return Array.from(all).sort((a, b) => b.length - a.length);
      }

      function redactText(text, extraSecrets) {
        if (typeof text !== "string" || !text) {
          return text;
        }
        let out = text;
        for (const secret of collectSecrets(extraSecrets)) {
          if (out.includes(secret)) {
            out = out.split(secret).join("***");
          }
        }
        out = out.replace(BEARER_PATTERN, "bearer***");
        out = out.replace(APPCODE_PATTERN, "APPCODE ***");
        out = out.replace(KV_SECRET_PATTERN, (full, prefix, val) => {
          if (SAFE_KV_LITERALS.has(val)) {
            return full;
          }
          return `${prefix}***`;
        });
        return out;
      }

      function maskSensitive(data, extraSecrets) {
        if (data === null || data === undefined) {
          return data;
        }
        if (typeof data === "string") {
          return redactText(data, extraSecrets);
        }
        if (Array.isArray(data)) {
          return data.map((item) => maskSensitive(item, extraSecrets));
        }
        if (typeof data === "object") {
          const out = {};
          for (const [k, v] of Object.entries(data)) {
            const isPrimitive =
              v === null ||
              v === undefined ||
              (typeof v !== "object" && !Array.isArray(v));
            if (isSensitiveKey(k) && v !== null && v !== undefined && v !== "" && isPrimitive) {
              out[k] = "***";
            } else {
              out[k] = maskSensitive(v, extraSecrets);
            }
          }
          return out;
        }
        return data;
      }

      return {
        register,
        registerMany,
        clear,
        redactText,
        maskSensitive,
        maskMobile,
      };
    }

    return { maskMobile, createRedactor };
  })();

  __m["core/runner.js"] = (function () {
    /**
     * 顶层任务编排模块：
     * - `runDryRun`：零网络请求配置自检与脱敏签名预览；
     * - `runStatusOnly`：仅只读查询当前签到、积分、成长值与任务列表；
     * - `runDailyWorkflow`：完整每日签到 + 分享 + 延迟复查 + 防重锁 + 历史归档 + 多渠道通知。
     */

    const { EP_GET_SHARE_CODE, EP_SIGN_DAY_INFO, EP_SIGN_UPGRADE, LynkCoClient, loadOrRefreshToken } = __m["core/client.js"];
    const { buildMarkdownReport, buildShortSummary, extractGrowth, extractPoint, getConfiguredNotifyChannels, sendAllNotifications } = __m["core/notify.js"];
    const { createRedactor } = __m["core/redact.js"];
    const { BASE_URL, buildIosSecurityInfo, buildIosSignature, buildNativeAppHeaders, normalizeBoolString } = __m["core/signature.js"];
    const { appendRunHistory, getChinaDateKey, isTodayDone, markTodayDone, normalizeState, resolveCredentials, resolveSecrets } = __m["core/state.js"];

    /**
     * 离线 Dry-run 自检：严禁发起任何网络请求，输出脱敏后的配置就绪度与签名请求预览。
     */
    function runDryRun({ config = {}, state = null } = {}) {
      const redactor = createRedactor();
      const creds = resolveCredentials(config, state);
      const secrets = resolveSecrets(config);
      const notifyChannels = getConfiguredNotifyChannels(config);

      redactor.registerMany([
        creds.refreshToken,
        creds.token,
        secrets.nativeAppSecret,
        secrets.nativeAppCode,
        secrets.loginAppCode,
        config.barkKey,
        config.feishuWebhook,
        config.dingtalkWebhook,
        config.wecomWebhook,
      ]);

      const hasRefreshPair = Boolean(creds.refreshToken && creds.deviceId);
      const hasStaticToken = Boolean(creds.token);
      const hasSignSecrets = Boolean(secrets.nativeAppKey && secrets.nativeAppSecret);

      const missingRequired = [];
      if (!hasRefreshPair && !hasStaticToken) {
        missingRequired.push("refreshToken + deviceId (或 token)");
      }
      if (!secrets.nativeAppKey) {
        missingRequired.push("nativeAppKey (或 appSecrets.nativeAppKey)");
      }
      if (!secrets.nativeAppSecret) {
        missingRequired.push("nativeAppSecret (或 appSecrets.nativeAppSecret)");
      }

      const previewMode = hasSignSecrets ? "configured_secrets" : "placeholder_secrets";
      const previewKey = hasSignSecrets ? secrets.nativeAppKey : "DRY_RUN_APP_KEY";
      const previewSecret = hasSignSecrets ? secrets.nativeAppSecret : "DRY_RUN_APP_SECRET";
      const previewToken = "bearerDRY_RUN_TOKEN_PLACEHOLDER";
      const previewDeviceId = creds.deviceId || "dry_run_device_id";

      const buildPreview = (method, path, body = null) => {
        const sigHeaders = buildIosSignature({
          method,
          path,
          token: previewToken,
          body,
          appKey: previewKey,
          appSecret: previewSecret,
        });
        const fullHeaders = {
          ...sigHeaders,
          ca_version: "1",
          "x-requiretoken": "false",
          ...buildNativeAppHeaders({ deviceId: previewDeviceId, token: previewToken }),
        };
        return {
          method,
          url: `${BASE_URL}${path}`,
          hasContentMd5: Object.prototype.hasOwnProperty.call(sigHeaders, "content-md5"),
          signatureGenerated: Boolean(sigHeaders["x-ca-signature"]),
          headers: redactor.maskSensitive(fullHeaders),
        };
      };

      const securityInfoPreview = JSON.parse(
        buildIosSecurityInfo({
          deviceId: previewDeviceId,
          isUsingVpn: config.isUsingVpn,
          isSetProxy: config.isSetProxy,
        })
      );

      return redactor.maskSensitive({
        mode: "dry_run",
        networkCalls: 0,
        readyForLiveRun: missingRequired.length === 0,
        missingRequired,
        credentials: {
          decision: creds.decision,
          configRefreshTokenUpdated: creds.configRefreshTokenUpdated,
          hasRefreshToken: Boolean(creds.refreshToken),
          hasDeviceId: Boolean(creds.deviceId),
          hasStaticOrCachedToken: Boolean(creds.token),
          tokenExpireAt: creds.tokenExpireAt,
          refreshExpireAt: creds.refreshExpireAt,
        },
        secrets: secrets.status,
        notifyChannels,
        runtime: {
          timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 30000,
          retries: Number(config.retries) >= 0 ? Number(config.retries) : 2,
          energyDelaySec: Number(config.energyDelaySec) >= 0 ? Number(config.energyDelaySec) : 5,
          isUsingVpn: normalizeBoolString(config.isUsingVpn, false),
          isSetProxy: normalizeBoolString(config.isSetProxy, false),
        },
        securityInfoPreview: {
          isUsingVpn: securityInfoPreview.isUsingVpn,
          isSetProxy: securityInfoPreview.isSetProxy,
          appVersion: securityInfoPreview.appVersion,
        },
        signaturePreviewMode: previewMode,
        requestPreviews: [
          buildPreview("GET", EP_SIGN_DAY_INFO),
          buildPreview("POST", EP_SIGN_UPGRADE, "{}"),
          buildPreview("GET", EP_GET_SHARE_CODE),
        ],
      });
    }

    /**
     * 只读状态查验：绝不执行签到、分享或写入当日完成锁。
     */
    async function runStatusOnly({
      config = {},
      state = null,
      saveState = null,
      httpRequest,
      sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now = new Date(),
      logger = null,
    }) {
      const redactor = createRedactor();
      const secrets = resolveSecrets(config);
      const auth = await loadOrRefreshToken({
        config,
        state,
        saveState,
        httpRequest,
        redactor,
        sleep,
        nowMs: now.getTime(),
        logger,
      });

      const client = new LynkCoClient({
        httpRequest,
        secrets,
        deviceId: auth.deviceId,
        token: auth.token,
        redactor,
        sleep,
        timeoutMs: config.timeoutMs,
        retries: config.retries,
        isUsingVpn: config.isUsingVpn,
        isSetProxy: config.isSetProxy,
        logger,
      });

      const energy = await client.getMyEnergy();
      const dayInfo = await client.getSignDayInfo();
      const continueInfo = await client.getContinueDays();
      const growth = await client.getGrowth();
      const tasks = await client.getTaskList();

      return {
        mode: "status_only",
        tokenSource: auth.source,
        alreadySigned: Boolean(dayInfo && dayInfo.data && dayInfo.data.signStatus === 1),
        energy,
        dayInfo,
        continueInfo,
        growth,
        tasks,
        state: auth.state,
      };
    }

    /**
     * 每日完整自动化编排：防重锁 -> 续期 -> 查积分 -> 签到 -> 分享 -> 延迟复查 -> 归档 -> 多渠道推送。
     */
    async function runDailyWorkflow({
      config = {},
      state = null,
      saveState = null,
      httpRequest,
      localNotify = null,
      sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now = new Date(),
      options = {},
      logger = null,
    }) {
      const redactor = createRedactor();
      const skipIfDone = options.skipIfDone !== undefined ? Boolean(options.skipIfDone) : config.skipIfDone !== false;
      const force = Boolean(options.force);
      const doShare = options.doShare !== undefined ? Boolean(options.doShare) : config.doShare !== false;
      const doNotify = options.doNotify !== undefined ? Boolean(options.doNotify) : config.doNotify !== false;
      const energyDelaySec =
        config.energyDelaySec !== undefined && Number(config.energyDelaySec) >= 0
          ? Number(config.energyDelaySec)
          : 5;

      let activeState = normalizeState(state);
      const todayKey = getChinaDateKey(now);

      // 1. 当日幂等防重快跳
      if (!force && skipIfDone && isTodayDone(activeState, now)) {
        const summary = `今日（${todayKey}）已完成签到任务，已自动跳过`;
        if (logger) {
          logger.info(summary);
        }
        if (doNotify && config.notifyOnSkip && typeof localNotify === "function") {
          try {
            await localNotify("领克自动签到 · 已跳过", summary);
          } catch {
            // 忽略本地通知异常
          }
        }
        return {
          ok: true,
          skipped: true,
          date: todayKey,
          summary,
          state: activeState,
        };
      }

      const secrets = resolveSecrets(config);
      let auth;
      try {
        auth = await loadOrRefreshToken({
          config,
          state: activeState,
          saveState,
          httpRequest,
          redactor,
          sleep,
          nowMs: now.getTime(),
          forceRefresh: Boolean(options.forceRefresh),
          logger,
        });
        activeState = auth.state;
      } catch (err) {
        const safeMsg = redactor.redactText(String(err.message || err));
        const failRecord = {
          time: now.toISOString(),
          date: todayKey,
          ok: false,
          stage: "auth",
          summary: `凭据加载/续期失败: ${safeMsg}`,
        };
        activeState = appendRunHistory(activeState, failRecord);
        if (typeof saveState === "function") {
          await saveState(activeState);
        }
        if (doNotify) {
          await sendAllNotifications({
            title: "领克App · 凭据告警",
            markdownBody: `### 任务中止\n- ${safeMsg}\n- 请打开 Scriptable 重新登录或通过代理工具重新捕获凭据。`,
            shortSummary: `凭据失效: ${safeMsg}`,
            config,
            httpRequest,
            localNotify,
            redactor,
          });
        }
        return { ok: false, skipped: false, date: todayKey, error: safeMsg, state: activeState };
      }

      const client = new LynkCoClient({
        httpRequest,
        secrets,
        deviceId: auth.deviceId,
        token: auth.token,
        redactor,
        sleep,
        timeoutMs: config.timeoutMs,
        retries: config.retries,
        retryDelayMs: config.retryDelayMs,
        isUsingVpn: config.isUsingVpn,
        isSetProxy: config.isSetProxy,
        logger,
      });

      const result = {
        tokenSource: auth.source,
        energyBefore: null,
        dayInfo: null,
        alreadySigned: false,
        signResult: null,
        continueInfo: null,
        growthBefore: null,
        tasksBefore: null,
        shareResult: null,
        energyAfter: null,
        growthAfter: null,
        tasksAfter: null,
      };

      try {
        result.energyBefore = await client.getMyEnergy();
        result.dayInfo = await client.getSignDayInfo();
        result.alreadySigned = Boolean(
          result.dayInfo && result.dayInfo.data && result.dayInfo.data.signStatus === 1
        );

        if (!result.alreadySigned) {
          result.signResult = await client.doSign();
        }

        result.continueInfo = await client.getContinueDays();
        result.growthBefore = await client.getGrowth();
        result.tasksBefore = await client.getTaskList();

        if (doShare) {
          try {
            result.shareResult = await client.doShare({
              articleId: config.shareArticleId || "",
              contentId: config.shareContentId || "",
            });
          } catch (shareErr) {
            result.shareResult = {
              ok: false,
              via: "simple",
              detail: { message: `分享任务异常: ${redactor.redactText(String(shareErr.message || shareErr))}` },
            };
          }
        }

        const shouldDelay =
          energyDelaySec > 0 &&
          (!result.alreadySigned || (doShare && result.shareResult && result.shareResult.ok));
        if (shouldDelay) {
          await sleep(energyDelaySec * 1000);
        }

        result.energyAfter = await client.getMyEnergy();
        result.growthAfter = await client.getGrowth();
        result.tasksAfter = await client.getTaskList();
      } catch (err) {
        const safeMsg = redactor.redactText(String(err.message || err));
        const failRecord = {
          time: now.toISOString(),
          date: todayKey,
          ok: false,
          stage: "execute",
          summary: `执行异常: ${safeMsg}`,
        };
        activeState = appendRunHistory(activeState, failRecord);
        if (typeof saveState === "function") {
          await saveState(activeState);
        }
        if (doNotify) {
          await sendAllNotifications({
            title: "领克App · 执行失败",
            markdownBody: `### 每日任务异常\n- ${safeMsg}`,
            shortSummary: `执行失败: ${safeMsg}`,
            config,
            httpRequest,
            localNotify,
            redactor,
          });
        }
        return { ok: false, skipped: false, date: todayKey, error: safeMsg, state: activeState };
      }

      const signOk = result.alreadySigned || Boolean(result.signResult && result.signResult.success);
      const shareOk = !doShare || Boolean(result.shareResult && result.shareResult.ok);
      const overallOk = signOk && shareOk;

      const pointBefore = extractPoint(result.energyBefore || {});
      const pointAfter = extractPoint(result.energyAfter || {});
      const [, growthBefore] = extractGrowth(result.growthBefore || {});
      const [growthLevel, growthAfter] = extractGrowth(result.growthAfter || {});
      const continueDays =
        result.continueInfo && result.continueInfo.data
          ? result.continueInfo.data.continueDays ?? null
          : null;

      const markdownBody = buildMarkdownReport(result);
      const shortSummary = buildShortSummary(result);

      if (overallOk) {
        activeState = markTodayDone(
          activeState,
          {
            alreadySigned: result.alreadySigned,
            signOk,
            shareOk,
            pointBefore,
            pointAfter,
            growthBefore: growthBefore !== "?" ? growthBefore : "",
            growthAfter: growthAfter !== "?" ? growthAfter : "",
            growthLevel: growthLevel !== "?" ? growthLevel : "",
            continueDays,
          },
          now
        );
      }

      activeState = appendRunHistory(activeState, {
        time: now.toISOString(),
        date: todayKey,
        ok: overallOk,
        alreadySigned: result.alreadySigned,
        signOk,
        shareOk,
        pointBefore,
        pointAfter,
        growthBefore: growthBefore !== "?" ? growthBefore : "",
        growthAfter: growthAfter !== "?" ? growthAfter : "",
        growthLevel: growthLevel !== "?" ? growthLevel : "",
        continueDays,
        summary: shortSummary,
      });

      if (typeof saveState === "function") {
        await saveState(activeState);
      }

      let notifyResult = { skipped: true };
      if (doNotify) {
        notifyResult = await sendAllNotifications({
          title: "领克App · 每日任务",
          markdownBody,
          shortSummary,
          config,
          httpRequest,
          localNotify,
          redactor,
        });
      }

      return {
        ok: overallOk,
        skipped: false,
        date: todayKey,
        result,
        markdownBody,
        shortSummary,
        notifyResult,
        state: activeState,
      };
    }

    return { runDryRun, runStatusOnly, runDailyWorkflow };
  })();

  __m["hosts/scriptable_app.js"] = (function () {
    /**
     * Scriptable（iOS App Store 免费正版宿主）全功能入口：
     * - 零付费、免 Mac、免开发者账号、永不掉签；
     * - 敏感凭据与密钥加密存储于 iOS 系统 Keychain，非敏感脱敏摘要缓存于本地/iCloud 文件供桌面小组件秒开；
     * - 4 种运行形态自动识别：
     *   1. 快捷指令 / Siri 自动化模式（静默定时签到 + 分享 + 系统/Bark/Webhook 推送 + 返回结构化结果）；
     *   2. iOS 桌面小组件模式（小号/中号暗色主题 Widget 展示今日签到、能量体与连签天数）；
     *   3. 交互式原生 iOS 图形界面（UITable 仪表盘 + 配置向导 + 一键粘贴 JSON + 内置 WebView 极验滑块短信登录 + 脱敏诊断导出）；
     *   4. Node 离线测试支持（通过注入 Scriptable API 替身验证全部逻辑）。
     */

    const { LynkCoClient, applyCapturedOrLoginCredentials, buildGeetestMobileHtml } = __m["core/client.js"];
    const { base64ToBytes, randomDeviceId16, sha256Hex } = __m["core/crypto.js"];
    const { fetchAppSecretsFromOfficialApk } = __m["core/keyvault.js"];
    const { UPDATE_MANIFEST_FILENAME, UPDATE_SCRIPT_FILENAME, getEnabledUpdateMirrors } = __m["core/mirrors.js"];
    const { extractGrowth, extractPoint } = __m["core/notify.js"];
    const { createRedactor } = __m["core/redact.js"];
    const { runDailyWorkflow, runDryRun, runStatusOnly } = __m["core/runner.js"];
    const { clearTodayDone, createEmptyState, getChinaDateKey, isTodayDone, normalizeState, resolveSecrets } = __m["core/state.js"];

    const KEYCHAIN_CONFIG_KEY = "lynkco_ios_scriptable_config_v1";
    const KEYCHAIN_STATE_KEY = "lynkco_ios_scriptable_state_v1";
    const SUMMARY_FILE_NAME = "lynkco_ios_widget_summary.json";
    const BACKUP_FILE_NAME = "lynkco_ios_scriptable_backup.bak";
    const DEFAULT_UPDATE_URLS = getEnabledUpdateMirrors().map((m) => m.scriptUrl);

    function defaultScriptableConfig() {
      return {
        refreshToken: "",
        deviceId: "",
        token: "",
        appSecrets: "",
        nativeAppKey: "",
        nativeAppSecret: "",
        nativeAppCode: "",
        loginAppCode: "",
        updateUrl: "",
        doShare: true,
        skipIfDone: true,
        notifyOnSkip: false,
        enableLocalNotify: true,
        energyDelaySec: 5,
        timeoutMs: 30000,
        retries: 2,
        isUsingVpn: false,
        isSetProxy: false,
        barkKey: "",
        barkGroup: "example",
        barkTtl: "600",
        barkMethod: "get",
        barkIcon: "",
        feishuWebhook: "",
        dingtalkWebhook: "",
        wecomWebhook: "",
      };
    }

    /**
     * 解析来自「快捷指令」的入参（支持纯字符串命令或 JSON 对象）。
     */
    function parseShortcutParam(raw) {
      if (raw === null || raw === undefined || raw === "") {
        return { mode: "auto", force: false };
      }
      if (typeof raw === "object") {
        return {
          mode: String(raw.mode || "auto").toLowerCase(),
          force: Boolean(raw.force),
          doShare: raw.doShare,
          doNotify: raw.doNotify,
        };
      }
      const text = String(raw).trim();
      if (text.startsWith("{")) {
        try {
          const parsed = JSON.parse(text);
          return parseShortcutParam(parsed);
        } catch {
          // 回退为字符串模式名
        }
      }
      const lower = text.toLowerCase();
      if (lower === "force") {
        return { mode: "auto", force: true };
      }
      return { mode: lower || "auto", force: false };
    }

    function createScriptableStorage(g = globalThis) {
      const kc = g.Keychain;
      const fm =
        typeof g.FileManager !== "undefined"
          ? (() => {
              try {
                return g.FileManager.iCloud();
              } catch {
                return g.FileManager.local();
              }
            })()
          : null;

      function kcRead(key) {
        if (!kc || typeof kc.contains !== "function") return "";
        if (!kc.contains(key)) return "";
        return String(kc.get(key) || "");
      }

      function kcWrite(key, value) {
        if (!kc || typeof kc.set !== "function") return;
        kc.set(key, String(value));
      }

      function kcRemove(key) {
        if (!kc) return;
        const exists = typeof kc.contains === "function" ? kc.contains(key) : true;
        if (!exists) return;
        if (typeof kc.remove === "function") {
          kc.remove(key);
        } else if (typeof kc.set === "function") {
          kc.set(key, "");
        }
      }

      function loadConfig() {
        const base = defaultScriptableConfig();
        const raw = kcRead(KEYCHAIN_CONFIG_KEY);
        if (!raw) return base;
        try {
          const parsed = JSON.parse(raw);
          return { ...base, ...(parsed && typeof parsed === "object" ? parsed : {}) };
        } catch {
          return base;
        }
      }

      function saveConfig(cfg) {
        kcWrite(KEYCHAIN_CONFIG_KEY, JSON.stringify({ ...defaultScriptableConfig(), ...cfg }));
      }

      function loadState() {
        const raw = kcRead(KEYCHAIN_STATE_KEY);
        if (!raw) return normalizeState(null);
        try {
          return normalizeState(JSON.parse(raw));
        } catch {
          return normalizeState(null);
        }
      }

      function saveWidgetSnapshot(state) {
        if (!fm) return;
        try {
          const dir = fm.documentsDirectory();
          const path = fm.joinPath(dir, SUMMARY_FILE_NAME);
          const safeSnapshot = {
            updatedAt: new Date().toISOString(),
            dailyDone: state.dailyDone,
            lastRun: state.lastRun,
            hasRefreshToken: Boolean(state.user && state.user.refreshToken),
            refreshExpireAt: state.user ? state.user.refreshExpireAt : null,
          };
          fm.writeString(path, JSON.stringify(safeSnapshot, null, 2));
        } catch {
          // 文件快照非关键路径，失败不影响 Keychain 主状态
        }
      }

      function saveState(state) {
        const normalized = normalizeState(state);
        kcWrite(KEYCHAIN_STATE_KEY, JSON.stringify(normalized));
        saveWidgetSnapshot(normalized);
      }

      function clearAllSecrets() {
        kcRemove(KEYCHAIN_CONFIG_KEY);
        kcRemove(KEYCHAIN_STATE_KEY);
        saveWidgetSnapshot(createEmptyState());
      }

      return { loadConfig, saveConfig, loadState, saveState, clearAllSecrets };
    }

    function createScriptableSleep(g = globalThis) {
      return (ms) => {
        const delay = Math.max(0, Number(ms) || 0);
        if (delay <= 0) {
          return Promise.resolve();
        }
        if (g.Timer && typeof g.Timer.schedule === "function") {
          return new Promise((resolve) => {
            g.Timer.schedule(delay, false, () => resolve());
          });
        }
        if (typeof g.setTimeout === "function") {
          return new Promise((resolve) => g.setTimeout(resolve, delay));
        }
        return Promise.resolve();
      };
    }

    /**
     * 合并来自剪贴板/迁移导出的 JSON 配置：
     * - 自动兼容 `appSecrets` 为对象或字符串；
     * - 忽略空字符串，防止覆盖 Keychain 中已有的有效密文；
     * - 返回合并后的新配置与已更新项的人类可读清单（绝不回显明文）。
     */
    function mergeImportedScriptableConfig(currentConfig, rawImported) {
      if (!rawImported || typeof rawImported !== "object" || Array.isArray(rawImported)) {
        throw new Error("导入内容必须是 JSON 对象");
      }
      const next = { ...defaultScriptableConfig(), ...currentConfig };
      const updatedLabels = [];
      const labelMap = {
        appSecrets: "签名密钥 JSON",
        nativeAppKey: "nativeAppKey",
        nativeAppSecret: "nativeAppSecret",
        nativeAppCode: "nativeAppCode",
        loginAppCode: "loginAppCode",
        refreshToken: "RefreshToken",
        deviceId: "DeviceId",
        token: "静态 Token",
        barkKey: "Bark Key",
        barkGroup: "Bark 分组",
        barkTtl: "Bark TTL",
        barkMethod: "Bark 方式",
        barkIcon: "Bark 图标",
        feishuWebhook: "飞书 Webhook",
        dingtalkWebhook: "钉钉 Webhook",
        wecomWebhook: "企微 Webhook",
        updateUrl: "自定义更新地址",
        doShare: "每日分享开关",
        skipIfDone: "当日防重锁",
        notifyOnSkip: "跳过通知开关",
        enableLocalNotify: "iOS 本地通知",
        energyDelaySec: "积分复查延迟",
        timeoutMs: "超时设置",
        retries: "重试次数",
        isUsingVpn: "VPN 标记",
        isSetProxy: "代理标记",
      };
      const allowedKeys = Object.keys(defaultScriptableConfig());
      const boolKeys = new Set([
        "doShare",
        "skipIfDone",
        "notifyOnSkip",
        "enableLocalNotify",
        "isUsingVpn",
        "isSetProxy",
      ]);
      const numKeys = new Set(["energyDelaySec", "timeoutMs", "retries"]);

      for (const key of allowedKeys) {
        if (!Object.prototype.hasOwnProperty.call(rawImported, key)) continue;
        let val = rawImported[key];
        if (val === undefined || val === null) continue;
        if (key === "appSecrets" && typeof val === "object" && !Array.isArray(val)) {
          val = JSON.stringify(val);
        }
        if (boolKeys.has(key)) {
          next[key] = Boolean(val);
          updatedLabels.push(labelMap[key] || key);
        } else if (numKeys.has(key)) {
          const n = Number(val);
          if (Number.isFinite(n) && n >= 0) {
            next[key] = n;
            updatedLabels.push(labelMap[key] || key);
          }
        } else {
          const str = String(val).trim();
          if (!str) continue;
          next[key] = str;
          updatedLabels.push(labelMap[key] || key);
        }
      }
      return { config: next, updatedLabels };
    }

    function createScriptableHttp(g = globalThis) {
      return async function httpRequest({ method = "GET", url, headers = {}, body = null, timeoutMs = 30000 }) {
        const req = new g.Request(url);
        req.method = String(method || "GET").toUpperCase();
        req.headers = headers || {};
        req.timeoutInterval = Math.max(5, Math.ceil(timeoutMs / 1000));
        if (body !== null && body !== undefined && req.method !== "GET" && req.method !== "HEAD") {
          req.body = body;
        }
        const text = await req.loadString();
        const status = Number((req.response && req.response.statusCode) || 200);
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        return {
          status,
          headers: (req.response && req.response.headers) || {},
          text,
          json,
        };
      };
    }

    /**
     * Scriptable 原生二进制 HTTP Range 切片传输器（优先使用 `Data.toBase64String()` 快速跨越 Swift/JSC 桥接）。
     */
    function createScriptableBinaryRangeFetcher(g = globalThis) {
      return async function fetchRange(url, start, end) {
        const req = new g.Request(url);
        req.method = "GET";
        req.headers = { Range: `bytes=${start}-${end}` };
        req.timeoutInterval = 25;
        const data = await req.load();
        const status = Number((req.response && req.response.statusCode) || 200);
        const headers = (req.response && req.response.headers) || {};
        let bytes;
        if (data && typeof data.toBase64String === "function") {
          bytes = base64ToBytes(data.toBase64String());
        } else if (data && typeof data.getBytes === "function") {
          bytes = Uint8Array.from(data.getBytes());
        } else if (data instanceof Uint8Array) {
          bytes = data;
        } else {
          throw new Error("Scriptable Request.load() 未返回可读的二进制 Data");
        }
        return { status, headers, bytes };
      };
    }

    /**
     * 校验远端拉取的 Scriptable 脚本内容是否合法且语法无误（防止 404/HTML/截断内容破坏本地脚本）。
     */
    function validateRemoteScriptableBundle(code) {
      const normalized = String(code ?? "").replace(/\r\n/g, "\n");
      if (normalized.length < 20000) {
        throw new Error(`远端内容过短（${normalized.length} 字节），疑似错误页或下载截断`);
      }
      if (!normalized.startsWith("// Variables used by Scriptable.")) {
        throw new Error("远端内容缺少 Scriptable 文件头标记，已拒绝覆写");
      }
      if (!normalized.includes("Lynk & Co iOS Auto") || !normalized.includes("runScriptableMain")) {
        throw new Error("远端内容不是领克自动签到 Scriptable 发行包，已拒绝覆写");
      }
      try {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        new AsyncFunction(normalized);
      } catch (err) {
        throw new Error(`远端脚本语法校验失败，已拒绝覆写: ${err && err.message ? err.message : err}`);
      }
      return normalized;
    }

    function resolveSelfScriptTarget(g = globalThis) {
      if (!g.FileManager || !g.Script || typeof g.Script.name !== "function") {
        throw new Error("当前环境缺少 Scriptable FileManager / Script.name 接口，无法定位本脚本文件");
      }
      const scriptName = String(g.Script.name() || "").trim();
      if (!scriptName) {
        throw new Error("无法获取当前脚本名称，请先保存脚本后再尝试在线更新");
      }
      const fileName = scriptName.endsWith(".js") ? scriptName : `${scriptName}.js`;
      const managers = [];
      if (typeof g.FileManager.iCloud === "function") {
        try {
          managers.push({ kind: "iCloud", fm: g.FileManager.iCloud() });
        } catch {
          // 未开启 iCloud Drive 时回退本地存储
        }
      }
      if (typeof g.FileManager.local === "function") {
        try {
          managers.push({ kind: "local", fm: g.FileManager.local() });
        } catch {
          // 忽略异常
        }
      }

      for (const item of managers) {
        const { fm, kind } = item;
        if (!fm || typeof fm.documentsDirectory !== "function" || typeof fm.joinPath !== "function") {
          continue;
        }
        const targetPath = fm.joinPath(fm.documentsDirectory(), fileName);
        if (typeof fm.fileExists === "function" && fm.fileExists(targetPath)) {
          return { fm, kind, targetPath, scriptName };
        }
      }

      if (managers.length > 0) {
        const first = managers[0];
        return {
          fm: first.fm,
          kind: first.kind,
          targetPath: first.fm.joinPath(first.fm.documentsDirectory(), fileName),
          scriptName,
        };
      }
      throw new Error("未找到可用的 Scriptable 存储目录");
    }

    function appendCacheBuster(url) {
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}_ts=${Date.now()}`;
    }

    function deriveManifestUrl(scriptUrl) {
      const [clean, query = ""] = String(scriptUrl || "").split("?");
      if (clean.endsWith(`/${UPDATE_SCRIPT_FILENAME}`)) {
        const base = `${clean.slice(0, -UPDATE_SCRIPT_FILENAME.length)}${UPDATE_MANIFEST_FILENAME}`;
        return query ? `${base}?${query}` : base;
      }
      return "";
    }

    function buildUpdateCandidates(config = {}, state = null) {
      const customUrl = String(config.updateUrl || "").trim();
      if (customUrl) {
        return [
          {
            id: "custom",
            name: "自定义更新源",
            region: "custom",
            scriptUrl: customUrl,
            manifestUrl: deriveManifestUrl(customUrl),
          },
        ];
      }
      const mirrors = getEnabledUpdateMirrors();
      const lastGood = String(state && state.meta && state.meta.lastGoodUpdateUrl ? state.meta.lastGoodUpdateUrl : "").trim();
      if (!lastGood) {
        return mirrors;
      }
      const idx = mirrors.findIndex((m) => m.scriptUrl === lastGood);
      if (idx <= 0) {
        return mirrors;
      }
      const reordered = [...mirrors];
      const [promoted] = reordered.splice(idx, 1);
      reordered.unshift(promoted);
      return reordered;
    }

    /**
     * 在线检查并覆写当前 Scriptable 脚本文件（高冗余多源故障切换 + Manifest SHA-256 校验 + 写前备份回滚 + 保留全部 Keychain 密钥）。
     */
    async function checkAndSelfUpdateScript(
      g = globalThis,
      { config = {}, state = null, saveState = null, httpRequest, redactor = null } = {}
    ) {
      const target = resolveSelfScriptTarget(g);
      let localCode = "";
      try {
        if (
          typeof target.fm.fileExists === "function" &&
          target.fm.fileExists(target.targetPath)
        ) {
          if (
            typeof target.fm.isFileStoredIniCloud === "function" &&
            target.fm.isFileStoredIniCloud(target.targetPath) &&
            typeof target.fm.downloadFileFromiCloud === "function"
          ) {
            await target.fm.downloadFileFromiCloud(target.targetPath);
          }
          if (typeof target.fm.readString === "function") {
            localCode = String(target.fm.readString(target.targetPath) || "").replace(/\r\n/g, "\n");
          }
        }
      } catch {
        localCode = "";
      }

      const localFullHash = localCode ? sha256Hex(localCode) : "";
      const localHash = localFullHash ? localFullHash.slice(0, 8) : "";

      const candidates = buildUpdateCandidates(config, state);
      const seenUrls = new Set(candidates.map((c) => c.scriptUrl));
      const errors = [];
      let remoteCode = "";
      let remoteFullHash = "";
      let matchedMirror = null;
      let fastChecked = false;
      let remoteBytes = 0;

      const persistLastGood = async (mirror) => {
        if (typeof saveState !== "function" || !mirror || !mirror.scriptUrl || mirror.id === "custom") {
          return;
        }
        try {
          const nextState = normalizeState(state);
          if (nextState.meta.lastGoodUpdateUrl !== mirror.scriptUrl) {
            nextState.meta.lastGoodUpdateUrl = mirror.scriptUrl;
            await saveState(nextState);
          }
        } catch {
          // 记忆最快源失败不影响更新主结果
        }
      };

      for (let i = 0; i < candidates.length; i++) {
        const mirror = candidates[i];
        try {
          let expectedSha256 = "";
          if (mirror.manifestUrl) {
            try {
              const mResp = await httpRequest({
                method: "GET",
                url: appendCacheBuster(mirror.manifestUrl),
                headers: { "Cache-Control": "no-cache" },
                timeoutMs: 10000,
              });
              if (mResp.status >= 200 && mResp.status < 300) {
                const manifest = mResp.json || (mResp.text ? JSON.parse(mResp.text) : null);
                if (
                  manifest &&
                  manifest.schemaVersion === 1 &&
                  typeof manifest.sha256 === "string" &&
                  /^[0-9a-f]{64}$/i.test(manifest.sha256)
                ) {
                  expectedSha256 = manifest.sha256.toLowerCase();
                  remoteBytes = Number(manifest.bytes) || 0;
                  // 动态吸收清单里新增的官方 HTTPS 镜像（仅在未指定自定义源时）
                  if (mirror.id !== "custom" && Array.isArray(manifest.mirrors)) {
                    for (const extra of manifest.mirrors) {
                      const u = String((extra && extra.scriptUrl) || "").trim();
                      if (!u || !/^https:\/\//i.test(u) || seenUrls.has(u)) continue;
                      seenUrls.add(u);
                      candidates.push({
                        id: String(extra.id || u),
                        name: String(extra.name || extra.id || u),
                        region: extra.region === "cn" ? "cn" : "global",
                        scriptUrl: u,
                        manifestUrl: String(extra.manifestUrl || deriveManifestUrl(u)),
                      });
                    }
                  }
                  if (localFullHash && localFullHash === expectedSha256) {
                    matchedMirror = mirror;
                    remoteFullHash = expectedSha256;
                    fastChecked = true;
                    break;
                  }
                }
              }
            } catch {
              // Manifest 不可用时降级为直接拉取脚本 + 5 层语法校验
            }
          }

          const resp = await httpRequest({
            method: "GET",
            url: appendCacheBuster(mirror.scriptUrl),
            headers: { "Cache-Control": "no-cache" },
            timeoutMs: 18000,
          });
          if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`HTTP ${resp.status}`);
          }
          const validated = validateRemoteScriptableBundle(resp.text);
          const actualSha256 = sha256Hex(validated);
          if (expectedSha256 && actualSha256 !== expectedSha256) {
            throw new Error(
              `SHA-256 校验不一致（清单 ${expectedSha256.slice(0, 8)} != 脚本 ${actualSha256.slice(0, 8)}，可能为 CDN 缓存同步中）`
            );
          }
          remoteCode = validated;
          remoteFullHash = actualSha256;
          remoteBytes = validated.length;
          matchedMirror = mirror;
          break;
        } catch (err) {
          const msg = redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err);
          errors.push(`[${mirror.name}] ${msg}`);
        }
      }

      if (!matchedMirror) {
        throw new Error(
          `全部 ${candidates.length} 个更新源均拉取失败：\n${errors.join("\n")}\n\n提示：若当前国内网络屏蔽全部 GitHub/jsDelivr 节点，请开启代理后重试，或在「2. 设置自定义更新地址」填入国内镜像或本机局域网地址（http://192.168.x.x:8765/dist/lynkco-scriptable.js）。`
        );
      }

      await persistLastGood(matchedMirror);

      const remoteHash = remoteFullHash.slice(0, 8);
      if (fastChecked || (localFullHash && localFullHash === remoteFullHash)) {
        return {
          ok: true,
          updated: false,
          fastCheck: fastChecked,
          sourceName: matchedMirror.name,
          sourceUrl: matchedMirror.scriptUrl,
          storageKind: target.kind,
          scriptName: target.scriptName,
          localHash,
          remoteHash,
          bytes: remoteBytes || localCode.length,
        };
      }

      // 写入前备份旧版脚本（非 .js 扩展名，避免在 Scriptable 列表中出现重复条目），写失败自动回滚
      const backupPath =
        typeof target.fm.documentsDirectory === "function" && typeof target.fm.joinPath === "function"
          ? target.fm.joinPath(target.fm.documentsDirectory(), BACKUP_FILE_NAME)
          : "";
      if (localCode && backupPath) {
        try {
          target.fm.writeString(backupPath, localCode);
        } catch {
          // 备份失败不阻断，但保留内存中的 localCode 供回滚
        }
      }
      try {
        target.fm.writeString(target.targetPath, remoteCode);
      } catch (writeErr) {
        if (localCode) {
          try {
            target.fm.writeString(target.targetPath, localCode);
          } catch {
            // 忽略回滚二次异常
          }
        }
        throw new Error(`写入新版脚本失败（已尝试保留旧版）: ${writeErr && writeErr.message ? writeErr.message : writeErr}`);
      }

      return {
        ok: true,
        updated: true,
        fastCheck: false,
        sourceName: matchedMirror.name,
        sourceUrl: matchedMirror.scriptUrl,
        storageKind: target.kind,
        scriptName: target.scriptName,
        localHash,
        remoteHash,
        bytes: remoteCode.length,
      };
    }

    async function sendScriptableLocalNotification(g, title, body) {
      if (typeof g.Notification === "undefined") {
        return;
      }
      const n = new g.Notification();
      n.title = String(title);
      n.body = String(body);
      n.sound = "default";
      await n.schedule();
    }

    /**
     * 构建 Scriptable 桌面小组件（支持小号 / 中号尺寸）。
     */
    function buildHomeWidget(g, { config, state, now = new Date() }) {
      const widget = new g.ListWidget();
      const grad = new g.LinearGradient();
      grad.colors = [new g.Color("#0f172a"), new g.Color("#1e293b")];
      grad.locations = [0, 1];
      widget.backgroundGradient = grad;
      widget.setPadding(14, 14, 14, 14);

      const doneToday = isTodayDone(state, now);
      const dryRun = runDryRun({ config, state });

      const header = widget.addText("领克自动签到");
      header.font = g.Font.boldSystemFont(14);
      header.textColor = new g.Color("#38bdf8");
      widget.addSpacer(6);

      let statusText = "⏳ 今日待执行";
      let statusColor = "#fbbf24";
      if (!dryRun.readyForLiveRun) {
        statusText = "⚠️ 待补配置";
        statusColor = "#f87171";
      } else if (doneToday) {
        statusText = "✅ 今日已完成";
        statusColor = "#4ade80";
      }
      const st = widget.addText(statusText);
      st.font = g.Font.semiboldSystemFont(16);
      st.textColor = new g.Color(statusColor);
      widget.addSpacer(6);

      const pt = (state.dailyDone && state.dailyDone.pointAfter) || "--";
      const energyVal = (state.dailyDone && state.dailyDone.growthAfter) || "";
      const days =
        state.dailyDone && state.dailyDone.continueDays !== null && state.dailyDone.continueDays !== undefined
          ? `${state.dailyDone.continueDays}天`
          : "--";
      const metricText = energyVal
        ? `Co积分 ${pt} · 能量体 ${energyVal}`
        : `Co积分 ${pt} · 连签 ${days}`;
      const metric = widget.addText(metricText);
      metric.font = g.Font.mediumSystemFont(12);
      metric.textColor = new g.Color("#e2e8f0");
      widget.addSpacer(4);

      const dateLabel =
        state.lastRun && state.lastRun.time
          ? String(state.lastRun.date || getChinaDateKey(now))
          : getChinaDateKey(now);
      const footerText = energyVal
        ? `连签 ${days} · ${dateLabel}`
        : state.lastRun && state.lastRun.time
        ? `最近运行: ${dateLabel}`
        : `业务日: ${dateLabel}`;
      const footer = widget.addText(footerText);
      footer.font = g.Font.systemFont(10);
      footer.textColor = new g.Color("#94a3b8");

      return widget;
    }

    async function showAlert(g, title, message, actions = ["好"], cancelAction = null) {
      const alert = new g.Alert();
      alert.title = String(title);
      alert.message = String(message);
      for (const act of actions) {
        alert.addAction(act);
      }
      if (cancelAction) {
        alert.addCancelAction(cancelAction);
      }
      return alert.presentAlert();
    }

    async function promptText(g, title, message, placeholder = "", current = "", secure = false) {
      const alert = new g.Alert();
      alert.title = title;
      alert.message = message;
      if (secure) {
        alert.addSecureTextField(placeholder, current);
      } else {
        alert.addTextField(placeholder, current);
      }
      alert.addAction("保存");
      alert.addCancelAction("取消");
      const idx = await alert.presentAlert();
      if (idx < 0) return null;
      return alert.textFieldValue(0).trim();
    }

    /**
     * 在 iPhone 本机 Scriptable 内置 WebView 中完成极验滑块 + 短信验证码登录（零抓包、零电脑）。
     */
    async function runInteractiveSmsLogin(g, { storage, httpRequest, sleep, redactor }) {
      const config = storage.loadConfig();
      const secrets = resolveSecrets(config);
      if (!secrets.nativeAppKey || !secrets.nativeAppSecret) {
        await showAlert(
          g,
          "缺少签名密钥",
          "短信+滑块登录仅需配置 nativeAppKey 与 nativeAppSecret（在「配置向导 → 1. 从剪贴板一键导入配置」或「2. 粘贴签名密钥 JSON」填入即可，无需抓包）。"
        );
        return;
      }

      const mobile = await promptText(g, "短信验证码登录", "请输入领克账号手机号（11位）", "138xxxxxxxx");
      if (!mobile) return;

      const deviceId = config.deviceId || randomDeviceId16();
      const client = new LynkCoClient({
        httpRequest,
        secrets,
        deviceId,
        redactor,
        sleep,
        timeoutMs: config.timeoutMs,
        retries: config.retries,
      });

      try {
        const secCfg = await client.getSecurityConfig(deviceId);
        const data = (secCfg && secCfg.data) || {};
        if (!data.captchaId) {
          throw new Error("未从服务端获取到极验 captchaId");
        }

        const html = buildGeetestMobileHtml({
          apiServer: data.apiServer || "https://captcha4.geely.com",
          captchaId: data.captchaId,
          scene: "mobileLoginSendsms",
        });

        const webView = new g.WebView();
        let geetestResult = null;
        webView.shouldAllowRequest = (request) => {
          const reqUrl = String((request && request.url) || "");
          if (reqUrl.startsWith("lynkco-geetest://done")) {
            const idx = reqUrl.indexOf("data=");
            if (idx >= 0) {
              try {
                geetestResult = JSON.parse(decodeURIComponent(reqUrl.slice(idx + 5)));
              } catch {
                geetestResult = null;
              }
            }
            return false;
          }
          return true;
        };
        await webView.loadHTML(html, data.apiServer || "https://captcha4.geely.com");
        await webView.present(false);

        if ((!geetestResult || !geetestResult.lotNumber) && typeof webView.evaluateJavaScript === "function") {
          try {
            const evalRes = await webView.evaluateJavaScript("window.__GEETEST_RESULT__");
            if (evalRes && evalRes.lotNumber) {
              geetestResult = evalRes;
            }
          } catch {
            // 忽略关闭后 WebView 上下文不可读的情况
          }
        }

        if (!geetestResult || !geetestResult.lotNumber) {
          await showAlert(g, "滑块未完成", "未检测到滑块通过结果，请在滑块页面提示「滑块验证已通过」后再关闭窗口。");
          return;
        }

        const validateRes = await client.validateGeetest(deviceId, geetestResult);
        const certifyId = validateRes && validateRes.data && validateRes.data.certifyId;
        if (!certifyId) {
          throw new Error("极验校验未返回 certifyId");
        }

        await client.sendLoginSms(deviceId, mobile, certifyId);
        const smsCode = await promptText(g, "输入短信验证码", "短信已发送，请输入收到的验证码", "6位验证码");
        if (!smsCode) return;

        const loginRes = await client.loginByMobileCode(deviceId, mobile, smsCode);
        const nextState = applyCapturedOrLoginCredentials(storage.loadState(), loginRes, {
          source: "scriptable_login",
          configRefreshToken: config.refreshToken,
        });
        storage.saveState(nextState);
        if (!config.deviceId) {
          storage.saveConfig({ ...config, deviceId });
        }

        await showAlert(
          g,
          "登录成功",
          "已获取最新 30 天 RefreshToken 与 DeviceId 并加密存入 iOS 系统钥匙串（Keychain），现在可以点击「立即执行每日任务」试跑！"
        );
      } catch (err) {
        await showAlert(g, "登录失败", redactor.redactText(String(err.message || err)));
      }
    }

    async function importConfigFromClipboard(g, storage) {
      const cfg = storage.loadConfig();
      const clip = g.Pasteboard ? String(g.Pasteboard.paste() || "").trim() : "";
      if (!clip) {
        await showAlert(g, "剪贴板为空", "请先复制小火箭导出的迁移 JSON，或复制签名密钥 JSON 后再点导入。");
        return false;
      }
      try {
        const parsed = JSON.parse(clip);
        const { config: nextConfig, updatedLabels } = mergeImportedScriptableConfig(cfg, parsed);
        if (updatedLabels.length === 0) {
          await showAlert(g, "未识别到可导入字段", "剪贴板 JSON 中没有可识别的配置字段，请确认复制完整。");
          return false;
        }
        storage.saveConfig(nextConfig);
        await showAlert(
          g,
          "导入成功（已加密存入钥匙串）",
          `已更新 ${updatedLabels.length} 项：${updatedLabels.join("、")}\n\n现在可以返回主页点击「只读查验线上状态」或「立即执行每日任务」验证！`
        );
        return true;
      } catch (err) {
        await showAlert(g, "导入失败", `剪贴板内容不是有效 JSON 对象: ${err.message}`);
        return false;
      }
    }

    async function confirmAndClearAllSecrets(g, storage) {
      const alert = new g.Alert();
      alert.title = "删除已保存的所有密钥";
      alert.message =
        "将从 iOS 系统钥匙串（Keychain）彻底删除所有已保存的签名密钥（LYNKCO_APP_SECRETS）、RefreshToken / Token、DeviceId、Bark Key 与 Webhook，并清空运行态缓存。此操作不可撤销，确定继续？";
      if (typeof alert.addDestructiveAction === "function") {
        alert.addDestructiveAction("确认删除全部密钥");
      } else {
        alert.addAction("确认删除全部密钥");
      }
      alert.addCancelAction("取消");
      const idx = await alert.presentAlert();
      if (idx !== 0) return false;
      storage.clearAllSecrets();
      await showAlert(g, "已删除全部密钥", "已从 iOS 系统钥匙串彻底清除所有密钥、凭据与推送配置。");
      return true;
    }

    async function runOneTapFetchAppSecrets(g, { storage, httpRequest, fetchRange, sleep, redactor }) {
      try {
        const res = await fetchAppSecretsFromOfficialApk({
          fetchJson: async (url) => {
            const resp = await httpRequest({ method: "GET", url, timeoutMs: 12000 });
            return resp.json;
          },
          fetchRange,
          redactor,
          sleep,
          retries: 2,
        });
        const cfg = storage.loadConfig();
        const secretsJson = JSON.stringify({
          nativeAppKey: res.nativeAppKey,
          nativeAppSecret: res.nativeAppSecret,
        });
        storage.saveConfig({
          ...cfg,
          appSecrets: secretsJson,
          nativeAppKey: res.nativeAppKey,
          nativeAppSecret: res.nativeAppSecret,
        });
        const dlKb = Math.max(1, Math.round((res.downloadedBytes || 0) / 1024));
        await showAlert(
          g,
          "签名密钥已自动获取",
          `已从领克官方 v${res.apkVersion} 安装包切片（仅拉取约 ${dlKb} KB）提取并加密存入 iOS 系统钥匙串。\n\n` +
            `• nativeAppKey: ${res.nativeAppKey}\n` +
            `• nativeAppSecret: 已加密隐藏保存\n\n` +
            `接下来点击「📱 短信 + 极验滑块登录（免抓包）」即可完成全部配置！`
        );
        return true;
      } catch (err) {
        await showAlert(g, "自动获取密钥失败", redactor.redactText(String(err.message || err)));
        return false;
      }
    }

    async function runInteractiveSelfUpdate(g, { storage, httpRequest, redactor }) {
      const cfg = storage.loadConfig();
      const currentSource = cfg.updateUrl ? `自定义源（${cfg.updateUrl}）` : "官方默认源（GitHub Raw / jsDelivr）";
      const choice = await showAlert(
        g,
        "在线更新脚本",
        `当前更新源：${currentSource}\n更新仅覆盖脚本代码，已保存的密钥、Token 与推送配置全部保留。`,
        [
          "1. 🔄 立即检查并更新脚本",
          "2. 🌐 设置自定义更新地址（留空恢复官方源）",
        ],
        "返回"
      );
      if (choice < 0) return false;

      if (choice === 1) {
        const nextUrl = await promptText(
          g,
          "自定义更新地址",
          "可填写局域网调试地址（如 http://192.168.x.x:8765/dist/lynkco-scriptable.js）或自有仓库 Raw 链接；留空并保存即恢复官方默认源。",
          "https://... 或 http://...",
          cfg.updateUrl || "",
          false
        );
        if (nextUrl === null) return false;
        if (nextUrl && !/^https?:\/\//i.test(nextUrl)) {
          await showAlert(g, "地址格式错误", "更新地址必须以 http:// 或 https:// 开头。");
          return false;
        }
        storage.saveConfig({ ...cfg, updateUrl: nextUrl });
        await showAlert(
          g,
          "已保存更新源",
          nextUrl ? `已切换为自定义更新源：\n${nextUrl}` : "已恢复官方默认更新源（GitHub Raw / jsDelivr）。"
        );
        return false;
      }

      try {
        const res = await checkAndSelfUpdateScript(g, {
          config: cfg,
          state: storage.loadState(),
          saveState: (s) => storage.saveState(s),
          httpRequest,
          redactor,
        });
        const kb = Math.max(1, Math.round(res.bytes / 1024));
        if (!res.updated) {
          await showAlert(
            g,
            "已是最新版本",
            `脚本「${res.scriptName}」已是最新（指纹 ${res.remoteHash}，约 ${kb} KB，位置 ${res.storageKind}）。\n更新源：${res.sourceName}${
              res.fastCheck ? "（清单秒验命中，零流量下载）" : ""
            }`
          );
          return false;
        }
        await showAlert(
          g,
          "脚本更新成功",
          `已更新「${res.scriptName}」（${res.localHash || "旧版"} → ${res.remoteHash}，约 ${kb} KB，存储于 ${res.storageKind}）。\n更新源：${res.sourceName}\n\n` +
            `旧版已自动备份且所有钥匙串密钥与凭据均已保留。点击「好」关闭当前窗口后，重新点击运行本脚本即生效！`
        );
        return true;
      } catch (err) {
        await showAlert(g, "在线更新失败", redactor.redactText(String(err.message || err)));
        return false;
      }
    }

    async function runSetupWizard(g, { storage, httpRequest, fetchRange, sleep, redactor }) {
      const cfg = storage.loadConfig();
      const choice = await showAlert(
        g,
        "配置向导（加密存 iOS 钥匙串）",
        "推荐先点第 1 项一键获取签名密钥，或粘贴小火箭导出的迁移 JSON。",
        [
          "1. ⚡ 一键获取签名密钥（官方包切片 · 免抓包）",
          "2. 📋 从剪贴板一键导入配置（小火箭迁移 / 密钥 JSON）",
          "3. 🔑 手动粘贴 LYNKCO_APP_SECRETS JSON",
          "4. 🎫 手动填入 RefreshToken + DeviceId",
          "5. 🔔 配置 Bark 通知推送",
          "6. 💬 配置飞书/钉钉/企微 Webhook",
          "7. 🎛️ 切换任务开关（分享 / 防重锁 / 本地通知）",
          "8. 🗑️ 删除已保存的所有密钥",
        ],
        "返回"
      );
      if (choice < 0) return;

      if (choice === 0) {
        await runOneTapFetchAppSecrets(g, { storage, httpRequest, fetchRange, sleep, redactor });
      } else if (choice === 1) {
        await importConfigFromClipboard(g, storage);
      } else if (choice === 2) {
        const val = await promptText(
          g,
          "签名密钥 JSON",
          '粘贴 {"nativeAppKey":"...","nativeAppSecret":"..."}（仅需这 2 个核心字段）',
          "{...}",
          "",
          false
        );
        if (val) {
          try {
            const parsed = JSON.parse(val);
            const { config: nextConfig } = mergeImportedScriptableConfig(cfg, { appSecrets: parsed });
            storage.saveConfig(nextConfig);
            await showAlert(g, "已保存", "签名密钥 JSON 已加密写入 Keychain。");
          } catch {
            await showAlert(g, "格式错误", "输入不是合法 JSON，请检查括号与引号。");
          }
        }
      } else if (choice === 3) {
        const rt = await promptText(g, "RefreshToken", "输入抓包得到的 refreshToken（格式 bearer...）", "bearer...", "", true);
        if (rt === null) return;
        const dev = await promptText(g, "DeviceId", "输入对应的 deviceId / gl_dev_id", "deviceId", cfg.deviceId || "");
        if (dev === null) return;
        storage.saveConfig({
          ...cfg,
          refreshToken: rt || cfg.refreshToken,
          deviceId: dev || cfg.deviceId,
        });
        await showAlert(g, "已保存", "账号凭据已更新。");
      } else if (choice === 4) {
        const key = await promptText(g, "Bark Key", "输入 Bark 推送 Key（留空保持不变）", "Bark Key", "", true);
        if (key === null) return;
        const grp = await promptText(g, "Bark 分组名", "默认 example", "example", cfg.barkGroup || "example");
        if (grp === null) return;
        const methodIdx = await showAlert(g, "Bark 请求方式", "推荐默认 GET", ["GET（默认）", "POST JSON"], "取消");
        if (methodIdx < 0) return;
        storage.saveConfig({
          ...cfg,
          barkKey: key || cfg.barkKey,
          barkGroup: grp || "example",
          barkMethod: methodIdx === 1 ? "post" : "get",
        });
        await showAlert(g, "已保存", "Bark 通知配置已更新。");
      } else if (choice === 5) {
        const ch = await showAlert(g, "选择 Webhook 渠道", "任选其一配置", ["飞书", "钉钉", "企业微信"], "取消");
        if (ch < 0) return;
        const fields = ["feishuWebhook", "dingtalkWebhook", "wecomWebhook"];
        const names = ["飞书 Webhook", "钉钉 Webhook", "企业微信 Webhook"];
        const url = await promptText(g, names[ch], "粘贴完整 https:// Webhook 地址", "https://...", "", true);
        if (url !== null) {
          storage.saveConfig({ ...cfg, [fields[ch]]: url });
          await showAlert(g, "已保存", `${names[ch]} 已更新。`);
        }
      } else if (choice === 6) {
        const t = await showAlert(
          g,
          "切换任务开关",
          `当前：分享=${cfg.doShare ? "开" : "关"} | 防重锁=${cfg.skipIfDone ? "开" : "关"} | 本地通知=${
            cfg.enableLocalNotify ? "开" : "关"
          }`,
          [
            `切换每日分享（当前${cfg.doShare ? "开" : "关"}）`,
            `切换当日防重锁（当前${cfg.skipIfDone ? "开" : "关"}）`,
            `切换 iOS 本地通知（当前${cfg.enableLocalNotify ? "开" : "关"}）`,
          ],
          "返回"
        );
        if (t === 0) storage.saveConfig({ ...cfg, doShare: !cfg.doShare });
        if (t === 1) storage.saveConfig({ ...cfg, skipIfDone: !cfg.skipIfDone });
        if (t === 2) storage.saveConfig({ ...cfg, enableLocalNotify: !cfg.enableLocalNotify });
      } else if (choice === 7) {
        await confirmAndClearAllSecrets(g, storage);
      }
    }

    async function presentDashboard(g, { storage, httpRequest, fetchRange, sleep, redactor }) {
      let keepOpen = true;
      while (keepOpen) {
        const config = storage.loadConfig();
        const state = storage.loadState();
        const dryRun = runDryRun({ config, state });
        const doneToday = isTodayDone(state);

        const table = new g.UITable();
        table.showSeparators = true;

        const addHeader = (title, subtitle) => {
          const row = new g.UITableRow();
          row.isHeader = true;
          row.height = 60;
          const cell = row.addText(title, subtitle);
          cell.titleFont = g.Font.boldSystemFont(17);
          cell.subtitleColor = new g.Color("#64748b");
          table.addRow(row);
        };

        const addItem = (title, subtitle, onSelect) => {
          const row = new g.UITableRow();
          row.height = 54;
          row.dismissOnSelect = Boolean(onSelect);
          const cell = row.addText(title, subtitle || "");
          cell.titleFont = g.Font.mediumSystemFont(15);
          cell.subtitleFont = g.Font.systemFont(12);
          cell.subtitleColor = new g.Color("#64748b");
          if (onSelect) {
            row.onSelect = onSelect;
          }
          table.addRow(row);
        };

        const pt = (state.dailyDone && state.dailyDone.pointAfter) || "--";
        const energyVal = (state.dailyDone && state.dailyDone.growthAfter) || "";
        const days =
          state.dailyDone && state.dailyDone.continueDays !== null && state.dailyDone.continueDays !== undefined
            ? `${state.dailyDone.continueDays}天`
            : "--";

        addHeader(
          "领克自动签到 · iOS",
          `${doneToday ? "✅ 今日已完成" : "⏳ 今日待签到"} ｜ Co积分 ${pt}${
            energyVal ? ` ｜ 能量体 ${energyVal}` : ""
          } ｜ 连签 ${days}`
        );

        addItem(
          `配置状态：${dryRun.readyForLiveRun ? "✅ 已就绪" : "⚠️ 尚缺必填项"}`,
          dryRun.readyForLiveRun
            ? `凭据=${dryRun.credentials.hasRefreshToken ? "RefreshToken" : "静态Token"} · 分享=${config.doShare ? "开" : "关"}`
            : dryRun.missingRequired.join("；"),
          null
        );

        let pendingAction = null;
        const secrets = resolveSecrets(config);
        if (!secrets.nativeAppKey || !secrets.nativeAppSecret) {
          addItem("⚡ 一键获取签名密钥（官方包切片 · 免抓包）", "仅拉取约 130 KB 切片，解析后直接加密存入钥匙串", () => {
            pendingAction = "fetch-secrets";
          });
        }
        if (!dryRun.readyForLiveRun) {
          addItem("📥 从剪贴板一键导入配置", "支持小火箭导出的迁移 JSON 或签名密钥 JSON", () => {
            pendingAction = "clipboard-import";
          });
        }
        addItem("▶️ 立即执行每日任务", "命中今日已完成锁时自动跳过", () => {
          pendingAction = "run";
        });
        addItem("🔁 强制立即重跑", "忽略今日完成锁，适合调试验证", () => {
          pendingAction = "force";
        });
        addItem("🔍 只读查验线上状态", "仅查 Co 积分、能量体与签到状态，绝不写操作", () => {
          pendingAction = "status";
        });
        addItem("🧪 离线 Dry-run 自检", "零网络校验密钥、状态机与签名头", () => {
          pendingAction = "dryrun";
        });
        addItem("📱 短信 + 极验滑块登录（免抓包）", "在手机内直接完成验证并写入钥匙串", () => {
          pendingAction = "login";
        });
        addItem("⚙️ 配置向导（密钥 / 凭据 / 推送）", "全部敏感项加密存 iOS 系统 Keychain", () => {
          pendingAction = "setup";
        });
        addItem("🔓 清除今日完成锁", "重置今日防重标记", () => {
          pendingAction = "clear-lock";
        });
        addItem("🗑️ 删除已保存的所有密钥", "彻底清空钥匙串中的签名密钥、Token 与推送密钥", () => {
          pendingAction = "clear-secrets";
        });
        addItem(
          "🔄 在线检查并更新脚本",
          config.updateUrl ? `自定义源: ${config.updateUrl}` : "官方 GitHub / jsDelivr 一键覆写更新，保留全部密钥",
          () => {
            pendingAction = "self-update";
          }
        );
        addItem("📋 复制脱敏诊断报告", "已自动剔除全部密钥/Token，可安全发 Issue 排错", () => {
          pendingAction = "diag";
        });
        addItem("📖 每日定时设置说明", "如何用 iPhone「快捷指令」每天自动运行", () => {
          pendingAction = "guide";
        });

        await table.present(false);
        if (!pendingAction) {
          keepOpen = false;
          break;
        }

        const localNotify = (t, b) => sendScriptableLocalNotification(g, t, b);
        if (pendingAction === "fetch-secrets") {
          await runOneTapFetchAppSecrets(g, { storage, httpRequest, fetchRange, sleep, redactor });
        } else if (pendingAction === "clipboard-import") {
          await importConfigFromClipboard(g, storage);
        } else if (pendingAction === "run" || pendingAction === "force") {
          const outcome = await runDailyWorkflow({
            config,
            state,
            saveState: (s) => storage.saveState(s),
            httpRequest,
            localNotify,
            sleep,
            options: { force: pendingAction === "force" },
          });
          await showAlert(
            g,
            outcome.ok ? "执行完成" : "执行异常",
            outcome.markdownBody || outcome.summary || outcome.error || "请查看日志"
          );
        } else if (pendingAction === "status") {
          try {
            const st = await runStatusOnly({
              config,
              state,
              saveState: (s) => storage.saveState(s),
              httpRequest,
              sleep,
            });
            const coPoints = extractPoint(st.energy || {});
            const [growthLevel, energyVal] = extractGrowth(st.growth || {});
            const cDays =
              (st.continueInfo && st.continueInfo.data && st.continueInfo.data.continueDays) ?? "?";
            await showAlert(
              g,
              "线上只读状态",
              `今日签到：${st.alreadySigned ? "已签到" : "未签到"}\nCo 积分：${coPoints}\n能量体：${energyVal}${
                growthLevel && growthLevel !== "?" ? `（${growthLevel}）` : ""
              }\n连续签到：${cDays} 天`
            );
          } catch (err) {
            await showAlert(g, "查验失败", redactor.redactText(String(err.message || err)));
          }
        } else if (pendingAction === "dryrun") {
          await showAlert(g, "离线 Dry-run（零网络）", JSON.stringify(dryRun, null, 2));
        } else if (pendingAction === "login") {
          await runInteractiveSmsLogin(g, { storage, httpRequest, sleep, redactor });
        } else if (pendingAction === "setup") {
          await runSetupWizard(g, { storage, httpRequest, fetchRange, sleep, redactor });
        } else if (pendingAction === "clear-lock") {
          storage.saveState(clearTodayDone(state));
          await showAlert(g, "已清除", "今日完成锁已重置。");
        } else if (pendingAction === "clear-secrets") {
          await confirmAndClearAllSecrets(g, storage);
        } else if (pendingAction === "self-update") {
          const updated = await runInteractiveSelfUpdate(g, { storage, httpRequest, redactor });
          if (updated) {
            keepOpen = false;
            break;
          }
        } else if (pendingAction === "diag") {
          const diag = redactor.maskSensitive({
            generatedAt: new Date().toISOString(),
            dryRun,
            dailyDone: state.dailyDone,
            history: (state.history || []).slice(0, 10),
          });
          const text = JSON.stringify(diag, null, 2);
          if (g.Pasteboard && typeof g.Pasteboard.copyString === "function") {
            g.Pasteboard.copyString(text);
          }
          await showAlert(g, "已复制脱敏诊断报告", "已安全剔除所有 Token、密钥与 Webhook，可直接粘贴排错。");
        } else if (pendingAction === "guide") {
          await showAlert(
            g,
            "快捷指令每日定时步骤",
            "1. 打开 iPhone 自带「快捷指令」App → 底部「自动化」→「+」→「特定时间」（如每天 07:30），勾选「立即运行」；\n" +
              "2. 添加操作：搜索「Scriptable」→ 选择「Run Script」；\n" +
              "3. 脚本选本脚本，点开箭头将「Parameter」填为 auto，并关闭「Run In App」；\n" +
              "4. 完成！每天锁屏状态下即可静默签到并推送通知。"
          );
        }
      }
    }

    /**
     * Scriptable 主入口。
     */
    async function runScriptableMain(g = globalThis) {
      const storage = createScriptableStorage(g);
      const httpRequest = createScriptableHttp(g);
      const fetchRange = createScriptableBinaryRangeFetcher(g);
      const sleep = createScriptableSleep(g);
      const redactor = createRedactor();
      const cfgObj = g.config || {};
      const argsObj = g.args || {};

      // 1. 桌面小组件模式
      if (cfgObj.runsInWidget) {
        const widget = buildHomeWidget(g, {
          config: storage.loadConfig(),
          state: storage.loadState(),
        });
        if (g.Script && typeof g.Script.setWidget === "function") {
          g.Script.setWidget(widget);
        }
        if (g.Script && typeof g.Script.complete === "function") {
          g.Script.complete();
        }
        return { mode: "widget", widget };
      }

      // 2. 快捷指令 / Siri 自动化无头模式
      const hasShortcutTrigger =
        Boolean(cfgObj.runsWithSiri) ||
        (cfgObj.runsInApp === false && !cfgObj.runsInWidget) ||
        (argsObj.shortcutParameter !== undefined && argsObj.shortcutParameter !== null && argsObj.shortcutParameter !== "");

      if (hasShortcutTrigger) {
        const param = parseShortcutParam(argsObj.shortcutParameter);
        const config = storage.loadConfig();
        const state = storage.loadState();
        const localNotify = (t, b) => sendScriptableLocalNotification(g, t, b);
        let output;

        if (param.mode === "dryrun") {
          output = runDryRun({ config, state });
        } else if (param.mode === "clear-lock") {
          storage.saveState(clearTodayDone(state));
          output = { ok: true, mode: "clear-lock", message: "今日完成锁已清除" };
        } else if (param.mode === "reset-state") {
          storage.saveState(createEmptyState());
          output = { ok: true, mode: "reset-state", message: "运行态已重置" };
        } else if (param.mode === "clear-secrets") {
          storage.clearAllSecrets();
          output = { ok: true, mode: "clear-secrets", message: "已删除钥匙串中保存的所有密钥与凭据" };
        } else if (param.mode === "update") {
          try {
            output = await checkAndSelfUpdateScript(g, {
              config,
              state,
              saveState: (s) => storage.saveState(s),
              httpRequest,
              redactor,
            });
          } catch (err) {
            output = { ok: false, mode: "update", error: redactor.redactText(String(err.message || err)) };
          }
        } else if (param.mode === "fetch-secrets") {
          try {
            const res = await fetchAppSecretsFromOfficialApk({
              fetchJson: async (url) => {
                const resp = await httpRequest({ method: "GET", url, timeoutMs: 12000 });
                return resp.json;
              },
              fetchRange,
              redactor,
              sleep,
              retries: 2,
            });
            const secretsJson = JSON.stringify({
              nativeAppKey: res.nativeAppKey,
              nativeAppSecret: res.nativeAppSecret,
            });
            storage.saveConfig({
              ...config,
              appSecrets: secretsJson,
              nativeAppKey: res.nativeAppKey,
              nativeAppSecret: res.nativeAppSecret,
            });
            output = {
              ok: true,
              mode: "fetch-secrets",
              apkVersion: res.apkVersion,
              nativeAppKey: res.nativeAppKey,
              downloadedBytes: res.downloadedBytes,
            };
          } catch (err) {
            output = { ok: false, mode: "fetch-secrets", error: redactor.redactText(String(err.message || err)) };
          }
        } else if (param.mode === "status") {
          try {
            const res = await runStatusOnly({
              config,
              state,
              saveState: (s) => storage.saveState(s),
              httpRequest,
              sleep,
            });
            const coPoints = (res.energy && res.energy.data && res.energy.data.point) ?? null;
            const [growthLevel, energyVal] = extractGrowth(res.growth || {});
            output = {
              ok: true,
              mode: "status",
              alreadySigned: res.alreadySigned,
              point: coPoints,
              coPoints,
              energy: energyVal !== "?" ? energyVal : null,
              level: growthLevel !== "?" ? growthLevel : null,
              continueDays:
                (res.continueInfo && res.continueInfo.data && res.continueInfo.data.continueDays) ?? null,
            };
          } catch (err) {
            output = { ok: false, mode: "status", error: redactor.redactText(String(err.message || err)) };
          }
        } else {
          const outcome = await runDailyWorkflow({
            config,
            state,
            saveState: (s) => storage.saveState(s),
            httpRequest,
            localNotify,
            sleep,
            options: {
              force: param.force,
              doShare: param.doShare,
              doNotify: param.doNotify,
            },
          });
          output = {
            ok: outcome.ok,
            skipped: outcome.skipped,
            date: outcome.date,
            summary: outcome.shortSummary || outcome.summary || outcome.error || "",
          };
        }

        const safeOutput = redactor.maskSensitive(output);
        if (g.Script && typeof g.Script.setShortcutOutput === "function") {
          g.Script.setShortcutOutput(safeOutput);
        }
        if (g.Script && typeof g.Script.complete === "function") {
          g.Script.complete();
        }
        return safeOutput;
      }

      // 3. 应用内交互图形界面模式
      await presentDashboard(g, { storage, httpRequest, fetchRange, sleep, redactor });
      if (g.Script && typeof g.Script.complete === "function") {
        g.Script.complete();
      }
      return { mode: "app" };
    }

    return { KEYCHAIN_CONFIG_KEY, KEYCHAIN_STATE_KEY, SUMMARY_FILE_NAME, BACKUP_FILE_NAME, DEFAULT_UPDATE_URLS, defaultScriptableConfig, parseShortcutParam, createScriptableStorage, createScriptableSleep, mergeImportedScriptableConfig, createScriptableHttp, createScriptableBinaryRangeFetcher, validateRemoteScriptableBundle, checkAndSelfUpdateScript, sendScriptableLocalNotification, buildHomeWidget, runScriptableMain };
  })();

  const __entry = __m["hosts/scriptable_app.js"];
  if (globalScope && globalScope.__LYNKCO_IOS_EXPORT_ONLY__) {
    globalScope.__LYNKCO_IOS_BUNDLE__ = __entry;
    return;
  }
  try {
    await __entry.runScriptableMain(globalScope);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (typeof console !== "undefined" && console.error) {
      console.error("[LynkCo-Scriptable] " + msg);
    }
    if (globalScope.Script && typeof globalScope.Script.complete === "function") {
      globalScope.Script.complete();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
