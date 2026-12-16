/**
 * Lynk & Co iOS Auto (代理客户端通用任务 & 内置 Web 控制台 v1.0.0-beta.1)
 * 兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket · 零外部依赖
 * Source: https://github.com/zimiaonei/lynkco-shizuku-auto
 */
(function (globalScope) {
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

  __m["hosts/proxy_env.js"] = (function () {
    /**
     * 统一 iOS 代理客户端运行时适配器：
     * 自动识别 Quantumult X / Loon / Surge / Stash / Shadowrocket（及 Node 测试替身），
     * 屏蔽各宿主在存储、HTTP 请求、通知与本地 Mock 响应之间的接口差异。
     */

    const { createEmptyState, normalizeState } = __m["core/state.js"];

    const STORE_KEYS = {
      STATE: "lynkco_auto_state_v1",
      CAPTURE_FP: "lynkco_auto_capture_fp_v1",
      REFRESH_TOKEN: "lynkco_refresh_token",
      DEVICE_ID: "lynkco_device_id",
      TOKEN: "lynkco_token",
      APP_SECRETS: "lynkco_app_secrets",
      NATIVE_APP_KEY: "lynkco_native_app_key",
      NATIVE_APP_SECRET: "lynkco_native_app_secret",
      NATIVE_APP_CODE: "lynkco_native_app_code",
      LOGIN_APP_CODE: "lynkco_login_app_code",
      DO_SHARE: "lynkco_do_share",
      SKIP_IF_DONE: "lynkco_skip_if_done",
      NOTIFY_ON_SKIP: "lynkco_notify_on_skip",
      ENABLE_LOCAL_NOTIFY: "lynkco_enable_local_notify",
      ENERGY_DELAY: "lynkco_energy_delay",
      TIMEOUT_SEC: "lynkco_timeout_sec",
      RETRIES: "lynkco_retries",
      IS_USING_VPN: "lynkco_is_using_vpn",
      IS_SET_PROXY: "lynkco_is_set_proxy",
      BARK_KEY: "lynkco_bark_key",
      BARK_GROUP: "lynkco_bark_group",
      BARK_TTL: "lynkco_bark_ttl",
      BARK_METHOD: "lynkco_bark_method",
      BARK_ICON: "lynkco_bark_icon",
      FEISHU_WEBHOOK: "lynkco_feishu_webhook",
      DINGTALK_WEBHOOK: "lynkco_dingtalk_webhook",
      WECOM_WEBHOOK: "lynkco_wecom_webhook",
    };

    function parseBool(val, defaultVal) {
      if (val === undefined || val === null || val === "") {
        return defaultVal;
      }
      if (typeof val === "boolean") {
        return val;
      }
      const s = String(val).trim().toLowerCase();
      if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
      if (s === "false" || s === "0" || s === "no" || s === "off") return false;
      return defaultVal;
    }

    function parseNum(val, defaultVal) {
      if (val === undefined || val === null || String(val).trim() === "") {
        return defaultVal;
      }
      const n = Number(val);
      return Number.isFinite(n) ? n : defaultVal;
    }

    /**
     * 解析 Loon / Surge / Stash 传入的 `$argument`（支持对象或 `k1=v1&k2=v2` 字符串）。
     */
    function parseHostArgument(rawArg) {
      if (!rawArg) {
        return {};
      }
      if (typeof rawArg === "object" && !Array.isArray(rawArg)) {
        return rawArg;
      }
      const str = String(rawArg).trim();
      if (!str) {
        return {};
      }
      if (str.startsWith("{")) {
        try {
          const parsed = JSON.parse(str);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed;
          }
        } catch {
          // 回退为 querystring 解析
        }
      }
      const out = {};
      for (const part of str.split("&")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        if (eq < 0) continue;
        const k = part.slice(0, eq).trim();
        const v = part.slice(eq + 1).trim();
        if (k) {
          try {
            out[decodeURIComponent(k)] = decodeURIComponent(v);
          } catch {
            out[k] = v;
          }
        }
      }
      return out;
    }

    function createProxyEnv(g = globalThis) {
      const isQX = typeof g.$task !== "undefined" && typeof g.$prefs !== "undefined";
      const isLoon = typeof g.$loon !== "undefined";
      const isSurgeFamily = typeof g.$httpClient !== "undefined" && typeof g.$persistentStore !== "undefined";
      const runtimeName = isQX
        ? "quantumultx"
        : isLoon
        ? "loon"
        : isSurgeFamily
        ? "surge_family"
        : "generic";

      const memStore = new Map();

      function readStore(key) {
        if (isQX) {
          const val = g.$prefs.valueForKey(key);
          return val === undefined || val === null ? "" : String(val);
        }
        if (isSurgeFamily) {
          const val = g.$persistentStore.read(key);
          return val === undefined || val === null ? "" : String(val);
        }
        return memStore.has(key) ? memStore.get(key) : "";
      }

      function writeStore(key, value) {
        const strVal = value === undefined || value === null ? "" : String(value);
        if (isQX) {
          return Boolean(g.$prefs.setValueForKey(strVal, key));
        }
        if (isSurgeFamily) {
          return Boolean(g.$persistentStore.write(strVal, key));
        }
        memStore.set(key, strVal);
        return true;
      }

      function loadState() {
        const raw = readStore(STORE_KEYS.STATE);
        if (!raw) {
          return normalizeState(null);
        }
        try {
          return normalizeState(JSON.parse(raw));
        } catch {
          return normalizeState(null);
        }
      }

      function saveState(state) {
        return writeStore(STORE_KEYS.STATE, JSON.stringify(state));
      }

      function loadConfig() {
        const arg = parseHostArgument(typeof g.$argument !== "undefined" ? g.$argument : null);
        const pickStr = (storeKey, argKey = "") => {
          const stored = readStore(storeKey).trim();
          if (stored) return stored;
          if (argKey && arg[argKey] !== undefined && arg[argKey] !== null) {
            return String(arg[argKey]).trim();
          }
          return "";
        };
        const pickVal = (storeKey, argKey = "") => {
          const stored = readStore(storeKey);
          if (stored !== "") return stored;
          if (argKey && arg[argKey] !== undefined) return arg[argKey];
          return "";
        };

        const timeoutSec = parseNum(pickVal(STORE_KEYS.TIMEOUT_SEC, "timeoutSec"), 30);
        return {
          refreshToken: pickStr(STORE_KEYS.REFRESH_TOKEN, "refreshToken"),
          deviceId: pickStr(STORE_KEYS.DEVICE_ID, "deviceId"),
          token: pickStr(STORE_KEYS.TOKEN, "token"),
          appSecrets: pickStr(STORE_KEYS.APP_SECRETS, "appSecrets"),
          nativeAppKey: pickStr(STORE_KEYS.NATIVE_APP_KEY, "nativeAppKey"),
          nativeAppSecret: pickStr(STORE_KEYS.NATIVE_APP_SECRET, "nativeAppSecret"),
          nativeAppCode: pickStr(STORE_KEYS.NATIVE_APP_CODE, "nativeAppCode"),
          loginAppCode: pickStr(STORE_KEYS.LOGIN_APP_CODE, "loginAppCode"),
          doShare: parseBool(pickVal(STORE_KEYS.DO_SHARE, "doShare"), true),
          skipIfDone: parseBool(pickVal(STORE_KEYS.SKIP_IF_DONE, "skipIfDone"), true),
          notifyOnSkip: parseBool(pickVal(STORE_KEYS.NOTIFY_ON_SKIP, "notifyOnSkip"), false),
          enableLocalNotify: parseBool(pickVal(STORE_KEYS.ENABLE_LOCAL_NOTIFY, "enableLocalNotify"), true),
          energyDelaySec: parseNum(pickVal(STORE_KEYS.ENERGY_DELAY, "energyDelaySec"), 5),
          timeoutMs: timeoutSec > 0 ? timeoutSec * 1000 : 30000,
          retries: parseNum(pickVal(STORE_KEYS.RETRIES, "retries"), 2),
          isUsingVpn: parseBool(pickVal(STORE_KEYS.IS_USING_VPN, "isUsingVpn"), false),
          isSetProxy: parseBool(pickVal(STORE_KEYS.IS_SET_PROXY, "isSetProxy"), false),
          barkKey: pickStr(STORE_KEYS.BARK_KEY, "barkKey"),
          barkGroup: pickStr(STORE_KEYS.BARK_GROUP, "barkGroup") || "example",
          barkTtl: pickStr(STORE_KEYS.BARK_TTL, "barkTtl") || "600",
          barkMethod: pickStr(STORE_KEYS.BARK_METHOD, "barkMethod") || "get",
          barkIcon: pickStr(STORE_KEYS.BARK_ICON, "barkIcon"),
          feishuWebhook: pickStr(STORE_KEYS.FEISHU_WEBHOOK, "feishuWebhook"),
          dingtalkWebhook: pickStr(STORE_KEYS.DINGTALK_WEBHOOK, "dingtalkWebhook"),
          wecomWebhook: pickStr(STORE_KEYS.WECOM_WEBHOOK, "wecomWebhook"),
        };
      }

      /**
       * 增量保存配置：敏感文本框留空时不覆盖已有密文，显式传 `"__CLEAR__"` 才清空。
       */
      function saveConfigPatch(patch = {}) {
        const secretFieldMap = {
          refreshToken: STORE_KEYS.REFRESH_TOKEN,
          token: STORE_KEYS.TOKEN,
          appSecrets: STORE_KEYS.APP_SECRETS,
          nativeAppSecret: STORE_KEYS.NATIVE_APP_SECRET,
          nativeAppCode: STORE_KEYS.NATIVE_APP_CODE,
          loginAppCode: STORE_KEYS.LOGIN_APP_CODE,
          barkKey: STORE_KEYS.BARK_KEY,
          feishuWebhook: STORE_KEYS.FEISHU_WEBHOOK,
          dingtalkWebhook: STORE_KEYS.DINGTALK_WEBHOOK,
          wecomWebhook: STORE_KEYS.WECOM_WEBHOOK,
        };
        const plainFieldMap = {
          deviceId: STORE_KEYS.DEVICE_ID,
          nativeAppKey: STORE_KEYS.NATIVE_APP_KEY,
          doShare: STORE_KEYS.DO_SHARE,
          skipIfDone: STORE_KEYS.SKIP_IF_DONE,
          notifyOnSkip: STORE_KEYS.NOTIFY_ON_SKIP,
          enableLocalNotify: STORE_KEYS.ENABLE_LOCAL_NOTIFY,
          energyDelaySec: STORE_KEYS.ENERGY_DELAY,
          timeoutSec: STORE_KEYS.TIMEOUT_SEC,
          retries: STORE_KEYS.RETRIES,
          isUsingVpn: STORE_KEYS.IS_USING_VPN,
          isSetProxy: STORE_KEYS.IS_SET_PROXY,
          barkGroup: STORE_KEYS.BARK_GROUP,
          barkTtl: STORE_KEYS.BARK_TTL,
          barkMethod: STORE_KEYS.BARK_METHOD,
          barkIcon: STORE_KEYS.BARK_ICON,
        };

        const updated = [];
        for (const [field, storeKey] of Object.entries(secretFieldMap)) {
          if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
          const val = String(patch[field] ?? "").trim();
          if (val === "__CLEAR__") {
            writeStore(storeKey, "");
            updated.push(field);
          } else if (val) {
            writeStore(storeKey, val);
            updated.push(field);
          }
        }
        for (const [field, storeKey] of Object.entries(plainFieldMap)) {
          if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
          const raw = patch[field];
          if (raw === undefined || raw === null) continue;
          writeStore(storeKey, String(raw).trim());
          updated.push(field);
        }
        return updated;
      }

      /**
       * 彻底清空已保存的全部签名密钥、账号凭据、推送密钥与运行态缓存。
       */
      function clearAllSecrets() {
        const keysToClear = [
          STORE_KEYS.APP_SECRETS,
          STORE_KEYS.NATIVE_APP_KEY,
          STORE_KEYS.NATIVE_APP_SECRET,
          STORE_KEYS.NATIVE_APP_CODE,
          STORE_KEYS.LOGIN_APP_CODE,
          STORE_KEYS.REFRESH_TOKEN,
          STORE_KEYS.DEVICE_ID,
          STORE_KEYS.TOKEN,
          STORE_KEYS.BARK_KEY,
          STORE_KEYS.FEISHU_WEBHOOK,
          STORE_KEYS.DINGTALK_WEBHOOK,
          STORE_KEYS.WECOM_WEBHOOK,
          STORE_KEYS.CAPTURE_FP,
        ];
        for (const key of keysToClear) {
          writeStore(key, "");
        }
        saveState(createEmptyState());
        return keysToClear;
      }

      function httpRequest({ method = "GET", url, headers = {}, body = null, timeoutMs = 30000 }) {
        const upper = String(method || "GET").toUpperCase();
        if (isQX) {
          return g.$task
            .fetch({
              url,
              method: upper,
              headers,
              body: body !== null && body !== undefined ? body : undefined,
              timeout: Math.ceil(timeoutMs / 1000),
            })
            .then((resp) => {
              const text = String(resp.body ?? "");
              let json = null;
              try {
                json = JSON.parse(text);
              } catch {
                json = null;
              }
              return {
                status: Number(resp.statusCode ?? resp.status ?? 200),
                headers: resp.headers || {},
                text,
                json,
              };
            });
        }

        if (isSurgeFamily) {
          return new Promise((resolve, reject) => {
            const fnName = upper.toLowerCase();
            const clientFn =
              typeof g.$httpClient[fnName] === "function"
                ? g.$httpClient[fnName].bind(g.$httpClient)
                : g.$httpClient.post.bind(g.$httpClient);
            const opts = {
              url,
              headers,
              timeout: Math.ceil(timeoutMs / 1000),
            };
            if (body !== null && body !== undefined && upper !== "GET" && upper !== "HEAD") {
              opts.body = body;
            }
            clientFn(opts, (err, resp, data) => {
              if (err) {
                const e = new Error(typeof err === "string" ? err : err.message || String(err));
                e.retryable = true;
                reject(e);
                return;
              }
              const text = typeof data === "string" ? data : String(data ?? "");
              let json = null;
              try {
                json = JSON.parse(text);
              } catch {
                json = null;
              }
              resolve({
                status: Number((resp && (resp.status || resp.statusCode)) || 200),
                headers: (resp && resp.headers) || {},
                text,
                json,
              });
            });
          });
        }

        throw new Error("当前运行环境未提供 $httpClient 或 $task.fetch");
      }

      function notify(title, subtitle = "", body = "") {
        if (isQX && typeof g.$notify === "function") {
          g.$notify(String(title), String(subtitle), String(body));
          return;
        }
        if (typeof g.$notification !== "undefined" && typeof g.$notification.post === "function") {
          g.$notification.post(String(title), String(subtitle), String(body));
          return;
        }
        if (typeof console !== "undefined" && typeof console.log === "function") {
          console.log(`[NOTIFY] ${title} | ${subtitle} | ${body}`);
        }
      }

      function log(msg) {
        if (typeof console !== "undefined" && typeof console.log === "function") {
          console.log(`[LynkCo-iOS] ${msg}`);
        }
      }

      function done(value) {
        if (typeof g.$done === "function") {
          g.$done(value);
        }
        return value;
      }

      function finishHttpMock({ status = 200, headers = {}, body = "" }) {
        const safeHeaders = {
          "Cache-Control": "no-store",
          ...headers,
        };
        if (isQX) {
          const reason = status === 200 ? "OK" : status === 400 ? "Bad Request" : "Error";
          return done({
            status: `HTTP/1.1 ${status} ${reason}`,
            headers: safeHeaders,
            body: String(body),
          });
        }
        return done({
          response: {
            status,
            headers: safeHeaders,
            body: String(body),
          },
        });
      }

      return {
        runtimeName,
        isQX,
        isLoon,
        isSurgeFamily,
        readStore,
        writeStore,
        loadState,
        saveState,
        loadConfig,
        saveConfigPatch,
        clearAllSecrets,
        httpRequest,
        notify,
        log,
        done,
        finishHttpMock,
      };
    }

    return { STORE_KEYS, parseHostArgument, createProxyEnv };
  })();

  __m["hosts/proxy_task.js"] = (function () {
    /**
     * iOS 代理客户端统一任务与内置本地控制台入口（兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket）：
     * 1. Cron 模式（无 $request）：每天后台定时静默执行每日签到 + 分享 + 通知；
     * 2. 本地控制与快捷指令触发模式（拦截 `http://lynkco.auto/*`）：
     *    - `GET /` 或 `/setup`：零外部依赖内置 Web 可视化配置与状态面板（无需安装 BoxJS 也能用）；
     *    - `GET /run`（支持 `?force=1&noshare=1&nonotify=1`）：供 Shadowrocket + 快捷指令每日定时触发，返回 JSON；
     *    - `GET /status`：只读查询线上状态；
     *    - `GET /dryrun`：零网络配置与签名自检；
     *    - `GET /api/state` / `POST /api/config` / `POST /api/clear-lock` / `POST /api/clear-state`：内置控制台 API。
     */

    const { runDailyWorkflow, runDryRun, runStatusOnly } = __m["core/runner.js"];
    const { createRedactor } = __m["core/redact.js"];
    const { clearTodayDone, createEmptyState, resolveCredentials } = __m["core/state.js"];
    const { createProxyEnv } = __m["hosts/proxy_env.js"];

    /**
     * 组装供 Scriptable 剪贴板一键导入的迁移配置 JSON（仅限本机虚拟控制台 `POST /api/export-migration` 按需触发）：
     * 优先取运行态最新续期轮换出的 refreshToken 与 deviceId，避免迁过去的是旧凭据。
     */
    function buildMigrationExportPayload(config = {}, state = null) {
      const creds = resolveCredentials(config, state);
      const out = {};
      const setNonEmpty = (key, value) => {
        const str = String(value ?? "").trim();
        if (str) out[key] = str;
      };
      setNonEmpty("appSecrets", config.appSecrets);
      setNonEmpty("nativeAppKey", config.nativeAppKey);
      setNonEmpty("nativeAppSecret", config.nativeAppSecret);
      setNonEmpty("nativeAppCode", config.nativeAppCode);
      setNonEmpty("loginAppCode", config.loginAppCode);
      setNonEmpty("refreshToken", creds.refreshToken || config.refreshToken);
      setNonEmpty("deviceId", creds.deviceId || config.deviceId);
      if (!out.refreshToken) {
        setNonEmpty("token", creds.token || config.token);
      }
      setNonEmpty("barkKey", config.barkKey);
      setNonEmpty("barkGroup", config.barkGroup);
      setNonEmpty("barkTtl", config.barkTtl);
      setNonEmpty("barkMethod", config.barkMethod);
      setNonEmpty("barkIcon", config.barkIcon);
      setNonEmpty("feishuWebhook", config.feishuWebhook);
      setNonEmpty("dingtalkWebhook", config.dingtalkWebhook);
      setNonEmpty("wecomWebhook", config.wecomWebhook);
      out.doShare = Boolean(config.doShare);
      out.skipIfDone = Boolean(config.skipIfDone);
      out.enableLocalNotify = Boolean(config.enableLocalNotify);
      return out;
    }

    function parseUrlParts(rawUrl) {
      const str = String(rawUrl || "");
      const withoutProto = str.replace(/^https?:\/\/[^/]+/i, "");
      const [pathnamePart, queryPart = ""] = withoutProto.split("?");
      const pathname = (pathnamePart || "/").replace(/\/+$/, "") || "/";
      const query = {};
      for (const pair of queryPart.split("&")) {
        if (!pair) continue;
        const eq = pair.indexOf("=");
        const k = eq >= 0 ? pair.slice(0, eq) : pair;
        const v = eq >= 0 ? pair.slice(eq + 1) : "1";
        try {
          query[decodeURIComponent(k)] = decodeURIComponent(v);
        } catch {
          query[k] = v;
        }
      }
      return { pathname, query };
    }

    function buildConsoleHtml() {
      return `<!DOCTYPE html>
    <html lang="zh-CN">
    <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
    <title>领克自动签到 · iOS 控制台</title>
    <style>
      :root { --bg:#0b1120; --card:#111827; --border:#1f2937; --text:#f8fafc; --muted:#94a3b8; --accent:#38bdf8; --ok:#22c55e; --warn:#f59e0b; --err:#ef4444; }
      * { box-sizing:border-box; }
      body { margin:0; padding:16px 14px 48px; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; background:var(--bg); color:var(--text); }
      h1 { font-size:20px; margin:0 0 4px; }
      .sub { font-size:12px; color:var(--muted); margin:0 0 14px; }
      .card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px; margin-bottom:12px; }
      .card h2 { font-size:15px; margin:0 0 10px; color:var(--accent); }
      .grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
      .stat { background:#0f172a; border:1px solid var(--border); border-radius:10px; padding:10px; }
      .stat .k { font-size:11px; color:var(--muted); }
      .stat .v { font-size:16px; font-weight:600; margin-top:4px; }
      .btn-row { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
      button { flex:1 1 46%; padding:10px 12px; border:0; border-radius:10px; font-size:13px; font-weight:600; color:#fff; background:#2563eb; cursor:pointer; }
      button.sec { background:#334155; }
      button.warn { background:#b45309; }
      button.danger { background:#991b1b; }
      label { display:block; font-size:12px; color:var(--muted); margin:10px 0 4px; }
      input[type=text], input[type=password], textarea, select { width:100%; padding:9px 10px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:var(--text); font-size:13px; }
      textarea { min-height:66px; font-family:ui-monospace,Menlo,monospace; font-size:12px; }
      .chk { display:flex; align-items:center; gap:8px; margin:8px 0; font-size:13px; }
      pre { background:#020617; border:1px solid var(--border); border-radius:10px; padding:10px; font-size:11px; color:#cbd5e1; overflow:auto; max-height:260px; white-space:pre-wrap; word-break:break-all; }
      .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; }
      .b-ok { background:rgba(34,197,94,.2); color:#4ade80; }
      .b-warn { background:rgba(245,158,11,.2); color:#fbbf24; }
      .tip { font-size:12px; color:var(--muted); line-height:1.5; }
    </style>
    </head>
    <body>
      <h1>领克自动签到 · iOS 控制台</h1>
      <p class="sub">零外部服务器 · 本地加密运行态 · 兼容小火箭 / Loon / Surge / Stash / 圈X</p>

      <div class="card">
        <h2>运行状态</h2>
        <div class="grid" id="stats">
          <div class="stat"><div class="k">今日状态</div><div class="v" id="st-today">加载中...</div></div>
          <div class="stat"><div class="k">Co 积分 / 能量体 / 连签</div><div class="v" id="st-point">--</div></div>
          <div class="stat"><div class="k">账号凭据</div><div class="v" id="st-cred">--</div></div>
          <div class="stat"><div class="k">签名密钥</div><div class="v" id="st-sec">--</div></div>
        </div>
        <div class="btn-row">
          <button onclick="callApi('/run')">立即签到并分享</button>
          <button class="warn" onclick="callApi('/run?force=1')">强制重跑</button>
          <button class="sec" onclick="callApi('/status')">只读查状态</button>
          <button class="sec" onclick="callApi('/dryrun')">离线 Dry-run</button>
          <button class="sec" onclick="callApi('/api/clear-lock','POST')">清除今日完成锁</button>
          <button class="danger" onclick="if(confirm('仅清空缓存 Token 与历史，不删配置？')) callApi('/api/clear-state','POST')">重置运行态</button>
          <button class="danger" onclick="clearAllSecrets()">删除所有已保存密钥</button>
        </div>
      </div>

      <div class="card">
        <h2>📤 一键迁移到 Scriptable（不占 VPN）</h2>
        <p class="tip">若日常需要使用其他 VPN，可将当前已就绪的 RefreshToken、DeviceId、签名密钥与推送配置导出为一段 JSON，直接去 <b>Scriptable → 领克自动签到 →「从剪贴板一键导入配置」</b>（仅在手机本地传输，不经过任何外部服务器）：</p>
        <div class="btn-row">
          <button class="sec" onclick="prepareMigration(this)">1. 生成迁移 JSON</button>
          <button id="copy-mig-btn" onclick="copyMigration(this)" disabled>2. 一键复制迁移 JSON</button>
        </div>
        <textarea id="migration-box" readonly style="display:none;margin-top:8px" placeholder="点击「生成迁移 JSON」后显示，也可长按全选复制"></textarea>
      </div>

      <div class="card">
        <h2>快捷指令每日定时地址（小火箭推荐）</h2>
        <p class="tip">在 iPhone「快捷指令」→「自动化」→「特定时间」添加 <b>获取 URL 内容</b>，填入下方地址并关闭「运行前询问」即可每天自动静默签到：</p>
        <pre>http://lynkco.auto/run</pre>
      </div>

      <div class="card">
        <h2>配置管理（敏感框留空保持原值不变）</h2>
        <label>整合签名密钥 LYNKCO_APP_SECRETS（推荐，JSON 字符串）</label>
        <textarea id="appSecrets" placeholder='{"nativeAppKey":"","nativeAppSecret":"","nativeAppCode":"","loginAppCode":""}'></textarea>
        <label>RefreshToken（可留空，开启一次 MITM 打开领克 App 自动捕获）</label>
        <input type="password" id="refreshToken" placeholder="bearer..." />
        <label>DeviceId（与 RefreshToken 配套）</label>
        <input type="text" id="deviceId" placeholder="自动捕获或手动填写" />
        <label>Bark Key（可选）</label>
        <input type="password" id="barkKey" placeholder="Bark 推送 Key" />
        <label>Bark 分组 / 方式</label>
        <div class="grid">
          <input type="text" id="barkGroup" placeholder="example" />
          <select id="barkMethod"><option value="get">GET（默认）</option><option value="post">POST</option></select>
        </div>
        <label>飞书 / 钉钉 / 企业微信 Webhook（可选）</label>
        <input type="password" id="feishuWebhook" placeholder="飞书 Webhook" style="margin-bottom:6px" />
        <input type="password" id="dingtalkWebhook" placeholder="钉钉 Webhook" style="margin-bottom:6px" />
        <input type="password" id="wecomWebhook" placeholder="企业微信 Webhook" />
        <label class="chk"><input type="checkbox" id="doShare" checked /> 启用每日帖子分享</label>
        <label class="chk"><input type="checkbox" id="skipIfDone" checked /> 命中今日完成锁自动跳过</label>
        <label class="chk"><input type="checkbox" id="enableLocalNotify" checked /> 推送 iOS 本地系统通知</label>
        <div class="btn-row"><button onclick="saveConfig()">保存配置</button></div>
      </div>

      <div class="card">
        <h2>执行输出与脱敏日志</h2>
        <pre id="out">点击上方按钮开始测试...</pre>
      </div>

    <script>
    async function refreshState() {
      try {
        const r = await fetch('/api/state');
        const d = await r.json();
        document.getElementById('st-today').innerHTML = d.dailyDone && d.dailyDone.date
          ? '<span class="badge b-ok">' + d.dailyDone.date + ' 已完成</span>'
          : '<span class="badge b-warn">未完成</span>';
        const pt = d.dailyDone && d.dailyDone.pointAfter ? d.dailyDone.pointAfter : '--';
        const en = d.dailyDone && d.dailyDone.growthAfter ? d.dailyDone.growthAfter : '--';
        const days = d.dailyDone && d.dailyDone.continueDays != null ? d.dailyDone.continueDays + '天' : '--';
        document.getElementById('st-point').textContent = pt + ' / ' + en + ' / ' + days;
        document.getElementById('st-cred').innerHTML = d.dryRun.credentials.hasRefreshToken
          ? '<span class="badge b-ok">RefreshToken 就绪</span>'
          : (d.dryRun.credentials.hasStaticOrCachedToken
            ? '<span class="badge b-warn">仅静态 Token</span>'
            : '<span class="badge b-warn">待配置/捕获</span>');
        document.getElementById('st-sec').innerHTML =
          d.dryRun.secrets.NATIVE_APP_KEY.configured && d.dryRun.secrets.NATIVE_APP_SECRET.configured
          ? '<span class="badge b-ok">密钥就绪</span>'
          : '<span class="badge b-warn">待补密钥</span>';
        document.getElementById('deviceId').value = d.publicConfig.deviceId || '';
        document.getElementById('barkGroup').value = d.publicConfig.barkGroup || 'example';
        document.getElementById('barkMethod').value = d.publicConfig.barkMethod || 'get';
        document.getElementById('doShare').checked = !!d.publicConfig.doShare;
        document.getElementById('skipIfDone').checked = !!d.publicConfig.skipIfDone;
        document.getElementById('enableLocalNotify').checked = !!d.publicConfig.enableLocalNotify;
        document.getElementById('out').textContent = JSON.stringify(d, null, 2);
      } catch (e) {
        document.getElementById('out').textContent = '加载失败: ' + e;
      }
    }
    async function callApi(path, method = 'GET') {
      document.getElementById('out').textContent = '正在执行 ' + path + ' ...';
      try {
        const r = await fetch(path, { method });
        const text = await r.text();
        document.getElementById('out').textContent = text;
        if (path !== '/dryrun') setTimeout(refreshState, 300);
      } catch (e) {
        document.getElementById('out').textContent = '请求异常: ' + e;
      }
    }
    async function saveConfig() {
      const payload = {
        appSecrets: document.getElementById('appSecrets').value,
        refreshToken: document.getElementById('refreshToken').value,
        deviceId: document.getElementById('deviceId').value,
        barkKey: document.getElementById('barkKey').value,
        barkGroup: document.getElementById('barkGroup').value,
        barkMethod: document.getElementById('barkMethod').value,
        feishuWebhook: document.getElementById('feishuWebhook').value,
        dingtalkWebhook: document.getElementById('dingtalkWebhook').value,
        wecomWebhook: document.getElementById('wecomWebhook').value,
        doShare: document.getElementById('doShare').checked,
        skipIfDone: document.getElementById('skipIfDone').checked,
        enableLocalNotify: document.getElementById('enableLocalNotify').checked
      };
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      document.getElementById('out').textContent = await r.text();
      ['appSecrets','refreshToken','barkKey','feishuWebhook','dingtalkWebhook','wecomWebhook']
        .forEach(id => { document.getElementById(id).value = ''; });
      refreshState();
    }
    async function clearAllSecrets() {
      if (!confirm('确认彻底删除所有已保存的签名密钥、RefreshToken、DeviceId、Bark Key 与 Webhook，并重置运行态？此操作不可撤销。')) {
        return;
      }
      __migrationJson = '';
      const box = document.getElementById('migration-box');
      if (box) { box.value = ''; box.style.display = 'none'; }
      const copyBtn = document.getElementById('copy-mig-btn');
      if (copyBtn) copyBtn.disabled = true;
      await callApi('/api/clear-secrets', 'POST');
    }
    let __migrationJson = '';
    async function prepareMigration(btn) {
      if (!confirm('将从本机小火箭存储中生成包含明文 RefreshToken 与密钥的迁移 JSON，仅用于粘贴到本机 Scriptable 钥匙串，请勿泄露给他人。继续？')) {
        return;
      }
      btn.textContent = '生成中...';
      try {
        const r = await fetch('/api/export-migration', { method: 'POST' });
        const text = await r.text();
        if (!r.ok) {
          document.getElementById('out').textContent = '导出失败: ' + text;
          btn.textContent = '1. 生成迁移 JSON';
          return;
        }
        __migrationJson = text.trim();
        const box = document.getElementById('migration-box');
        box.value = __migrationJson;
        box.style.display = 'block';
        const copyBtn = document.getElementById('copy-mig-btn');
        copyBtn.disabled = false;
        btn.textContent = '1. 已生成 ✓';
      } catch (e) {
        document.getElementById('out').textContent = '导出异常: ' + e;
        btn.textContent = '1. 生成迁移 JSON';
      }
    }
    function copyMigration(btn) {
      if (!__migrationJson) return;
      const box = document.getElementById('migration-box');
      let ok = false;
      try {
        box.focus();
        box.select();
        box.setSelectionRange(0, box.value.length);
        ok = document.execCommand('copy');
      } catch {}
      if (ok) {
        btn.textContent = '已复制 ✓ 去 Scriptable 导入';
        setTimeout(() => { btn.textContent = '2. 一键复制迁移 JSON'; }, 2500);
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(__migrationJson).then(
          () => {
            btn.textContent = '已复制 ✓ 去 Scriptable 导入';
            setTimeout(() => { btn.textContent = '2. 一键复制迁移 JSON'; }, 2500);
          },
          () => { alert('自动复制受限，请直接长按下方文本框全选复制。'); }
        );
      } else {
        alert('自动复制受限，请直接长按下方文本框全选复制。');
      }
    }
    refreshState();
    </script>
    </body>
    </html>`;
    }

    /**
     * 代理任务脚本主入口（支持传入全局对象以便单测隔离运行）。
     */
    async function runProxyTaskMain(g = globalThis) {
      const env = createProxyEnv(g);
      const redactor = createRedactor();
      const logger = {
        info: (m) => env.log(redactor.redactText(m)),
        warn: (m) => env.log(`[WARN] ${redactor.redactText(m)}`),
      };
      const localNotify = (title, body) => env.notify(title, "", body);

      const hasRequest = typeof g.$request !== "undefined" && g.$request && g.$request.url;

      if (!hasRequest) {
        // 原生 Cron 模式（Loon / Surge / Stash / Quantumult X）
        const config = env.loadConfig();
        const state = env.loadState();
        const outcome = await runDailyWorkflow({
          config,
          state,
          saveState: (nextState) => env.saveState(nextState),
          httpRequest: env.httpRequest,
          localNotify,
          logger,
        });
        env.log(outcome.shortSummary || outcome.summary || outcome.error || "执行完成");
        return env.done({});
      }

      // 本地控制台与快捷指令 HTTP 触发模式（http://lynkco.auto/*）
      const reqMethod = String(g.$request.method || "GET").toUpperCase();
      const { pathname, query } = parseUrlParts(g.$request.url);
      const jsonReply = (status, obj) =>
        env.finishHttpMock({
          status,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify(redactor.maskSensitive(obj), null, 2),
        });

      if (reqMethod === "GET" && (pathname === "/" || pathname === "/setup" || pathname === "/index.html")) {
        return env.finishHttpMock({
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
          body: buildConsoleHtml(),
        });
      }

      if (pathname === "/api/state") {
        const config = env.loadConfig();
        const state = env.loadState();
        const dryRun = runDryRun({ config, state });
        return jsonReply(200, {
          runtime: env.runtimeName,
          dailyDone: state.dailyDone,
          lastRun: state.lastRun,
          history: (state.history || []).slice(0, 10),
          dryRun,
          publicConfig: {
            deviceId: config.deviceId,
            doShare: config.doShare,
            skipIfDone: config.skipIfDone,
            enableLocalNotify: config.enableLocalNotify,
            barkGroup: config.barkGroup,
            barkMethod: config.barkMethod,
          },
        });
      }

      if (pathname === "/dryrun") {
        const config = env.loadConfig();
        const state = env.loadState();
        return jsonReply(200, runDryRun({ config, state }));
      }

      if (pathname === "/api/config" && reqMethod === "POST") {
        let payload = {};
        try {
          payload = JSON.parse(String(g.$request.body || "{}"));
        } catch {
          return jsonReply(400, { ok: false, error: "请求体不是有效 JSON" });
        }
        const updated = env.saveConfigPatch(payload);
        return jsonReply(200, { ok: true, updated });
      }

      if (pathname === "/api/clear-lock") {
        const nextState = clearTodayDone(env.loadState());
        env.saveState(nextState);
        return jsonReply(200, { ok: true, message: "今日完成锁已清除" });
      }

      if (pathname === "/api/clear-state") {
        env.saveState(createEmptyState());
        return jsonReply(200, { ok: true, message: "运行态缓存与历史已重置" });
      }

      if (pathname === "/api/clear-secrets" && reqMethod === "POST") {
        const clearedKeys = env.clearAllSecrets();
        return jsonReply(200, {
          ok: true,
          message: "已删除所有已保存的密钥、凭据与推送配置",
          clearedCount: clearedKeys.length,
        });
      }

      if (pathname === "/api/export-migration" && reqMethod === "POST") {
        const config = env.loadConfig();
        const state = env.loadState();
        const exported = buildMigrationExportPayload(config, state);
        return env.finishHttpMock({
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
          body: JSON.stringify(exported),
        });
      }

      if (pathname === "/status") {
        try {
          const config = env.loadConfig();
          const state = env.loadState();
          const res = await runStatusOnly({
            config,
            state,
            saveState: (nextState) => env.saveState(nextState),
            httpRequest: env.httpRequest,
            logger,
          });
          return jsonReply(200, { ok: true, ...res, state: undefined });
        } catch (err) {
          return jsonReply(500, { ok: false, error: redactor.redactText(String(err.message || err)) });
        }
      }

      if (pathname === "/run") {
        const config = env.loadConfig();
        const state = env.loadState();
        const force = query.force === "1" || query.force === "true";
        const doShare = query.noshare === "1" ? false : config.doShare;
        const doNotify = query.nonotify === "1" ? false : true;
        const outcome = await runDailyWorkflow({
          config,
          state,
          saveState: (nextState) => env.saveState(nextState),
          httpRequest: env.httpRequest,
          localNotify,
          options: { force, doShare, doNotify },
          logger,
        });
        return jsonReply(outcome.ok ? 200 : 500, {
          ok: outcome.ok,
          skipped: outcome.skipped,
          date: outcome.date,
          summary: outcome.shortSummary || outcome.summary || outcome.error || "",
          notifyResult: outcome.notifyResult || null,
        });
      }

      return jsonReply(404, {
        ok: false,
        error: `未知路径: ${pathname}`,
        endpoints: ["/", "/run", "/status", "/dryrun", "/api/state", "/api/config", "/api/clear-lock", "/api/clear-secrets"],
      });
    }

    return { buildMigrationExportPayload, runProxyTaskMain };
  })();

  const __entry = __m["hosts/proxy_task.js"];
  if (globalScope && globalScope.__LYNKCO_IOS_EXPORT_ONLY__) {
    globalScope.__LYNKCO_IOS_BUNDLE__ = __entry;
    return;
  }
  Promise.resolve()
    .then(() => __entry.runProxyTaskMain(globalScope))
    .catch((err) => {
      const msg = err && err.message ? err.message : String(err);
      if (typeof console !== "undefined" && console.log) {
        console.log("[LynkCo-ProxyTask] FATAL: " + msg);
      }
      if (typeof globalScope.$done === "function") {
        globalScope.$done({});
      }
    });
})(typeof globalThis !== "undefined" ? globalThis : this);
