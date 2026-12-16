/**
 * Lynk & Co iOS Auto (代理客户端 MITM 凭据捕获脚本 v1.0.0-beta.1)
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

  __m["core/capture.js"] = (function () {
    /**
     * 代理工具 MITM 凭据自动捕获解析模块（纯函数，无宿主耦合）：
     * - 从领克 App 发起的登录（mobileCodeLogin）、续期（/auth/login/refresh）响应与业务请求头中，
     *   无感提取 refreshToken、token、deviceId、expireAt 与可选应用头（X-Ca-Key / APPCODE）；
     * - 全部对外提示摘要强制脱敏，绝不在通知中展示任何明文 Token 或密钥。
     */

    const { normalizeBearerToken } = __m["core/signature.js"];

    function parseQueryParams(url) {
      const out = {};
      const qIndex = String(url || "").indexOf("?");
      if (qIndex < 0) {
        return out;
      }
      const queryStr = String(url).slice(qIndex + 1).split("#")[0];
      for (const pair of queryStr.split("&")) {
        if (!pair) {
          continue;
        }
        const eq = pair.indexOf("=");
        const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
        const rawVal = eq >= 0 ? pair.slice(eq + 1) : "";
        try {
          const k = decodeURIComponent(rawKey).trim();
          const v = decodeURIComponent(rawVal).trim();
          if (k && v) {
            out[k] = v;
          }
        } catch {
          if (rawKey && rawVal) {
            out[rawKey] = rawVal;
          }
        }
      }
      return out;
    }

    function getHeaderCaseInsensitive(headers, name) {
      if (!headers || typeof headers !== "object") {
        return "";
      }
      const target = String(name).toLowerCase();
      for (const [k, v] of Object.entries(headers)) {
        if (String(k).toLowerCase() === target && v !== undefined && v !== null) {
          return String(v).trim();
        }
      }
      return "";
    }

    /**
     * 解析一条被 MITM 拦截的领克请求/响应，提取可用凭据字段。
     * @param {{ url?: string, requestHeaders?: Record<string, string>, responseBody?: string | object }} input
     */
    function extractCapturedCredentials({
      url = "",
      requestHeaders = {},
      responseBody = "",
    } = {}) {
      const fields = {};
      const updatedKeys = [];
      const urlStr = String(url || "");
      const query = parseQueryParams(urlStr);

      // 1. 提取 deviceId（优先 URL query 的 deviceId / hardwareDeviceId，其次请求头 gl_dev_id）
      const deviceId =
        query.deviceId ||
        query.hardwareDeviceId ||
        getHeaderCaseInsensitive(requestHeaders, "gl_dev_id");
      if (deviceId) {
        fields.deviceId = deviceId;
        updatedKeys.push("deviceId");
      }

      // 2. 从请求查询参数捕获 refreshToken（如触发 /auth/login/refresh 时）
      if (query.refreshToken) {
        fields.refreshToken = normalizeBearerToken(query.refreshToken);
        updatedKeys.push("refreshToken");
      }

      // 3. 从响应体提取 centerTokenDto（mobileCodeLogin 或 refresh 响应）
      if (responseBody) {
        let parsed = null;
        if (typeof responseBody === "string") {
          try {
            parsed = JSON.parse(responseBody);
          } catch {
            parsed = null;
          }
        } else if (typeof responseBody === "object") {
          parsed = responseBody;
        }
        const dto =
          (parsed && parsed.data && parsed.data.centerTokenDto) ||
          (parsed && parsed.centerTokenDto) ||
          (parsed && parsed.data && (parsed.data.refreshToken || parsed.data.token)
            ? parsed.data
            : null);
        if (dto && typeof dto === "object") {
          if (dto.refreshToken) {
            fields.refreshToken = normalizeBearerToken(dto.refreshToken);
            if (!updatedKeys.includes("refreshToken")) {
              updatedKeys.push("refreshToken");
            }
          }
          if (dto.token) {
            fields.token = normalizeBearerToken(dto.token);
            updatedKeys.push("token");
          }
          if (dto.expireAt !== undefined && dto.expireAt !== null) {
            fields.expireAt = dto.expireAt;
          }
          if (dto.refreshExpireAt !== undefined && dto.refreshExpireAt !== null) {
            fields.refreshExpireAt = dto.refreshExpireAt;
          }
        }
      }

      // 4. 若响应体没有 token，尝试从业务请求头抓取兜底 token
      if (!fields.token) {
        const reqToken =
          getHeaderCaseInsensitive(requestHeaders, "token") ||
          getHeaderCaseInsensitive(requestHeaders, "svcsid");
        if (reqToken && reqToken.length >= 12) {
          fields.token = normalizeBearerToken(reqToken);
          updatedKeys.push("token");
        }
      }

      // 5. 顺带提取非个人应用级公开标识（X-Ca-Key 与 APPCODE），辅助用户减少手填项
      const caKey = getHeaderCaseInsensitive(requestHeaders, "x-ca-key");
      if (caKey && /^\d{6,12}$/.test(caKey)) {
        fields.nativeAppKey = caKey;
        updatedKeys.push("nativeAppKey");
      }
      const authHeader = getHeaderCaseInsensitive(requestHeaders, "authorization");
      const appCodeMatch = /^APPCODE\s+([0-9A-Za-z._-]{8,})$/i.exec(authHeader);
      if (appCodeMatch && urlStr.includes("/auth/login/refresh")) {
        fields.nativeAppCode = appCodeMatch[1];
        updatedKeys.push("nativeAppCode");
      }

      const hasCredential = Boolean(fields.refreshToken || fields.token);
      const summaryParts = [];
      if (fields.refreshToken) summaryParts.push("refreshToken(30天自动续期)");
      if (fields.deviceId) summaryParts.push("deviceId");
      if (fields.token) summaryParts.push("token");
      if (fields.nativeAppKey) summaryParts.push("nativeAppKey");
      if (fields.nativeAppCode) summaryParts.push("nativeAppCode");

      return {
        matched: hasCredential || Boolean(fields.deviceId),
        hasRefreshToken: Boolean(fields.refreshToken),
        hasCredential,
        fields,
        updatedKeys,
        summary: summaryParts.length > 0 ? `已捕获: ${summaryParts.join("、")}` : "未命中领克凭据字段",
      };
    }

    return { extractCapturedCredentials };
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

  __m["hosts/proxy_capture.js"] = (function () {
    /**
     * iOS 代理客户端 MITM 自动凭据捕获脚本（兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket）：
     * - 拦截领克 App 发出的登录/续期响应与业务请求头，无感提取 refreshToken、token、deviceId 及应用公开头；
     * - 使用 SHA-256 指纹去重通知，避免刷屏，且绝不阻断领克 App 正常流量。
     */

    const { extractCapturedCredentials } = __m["core/capture.js"];
    const { sha256Hex } = __m["core/crypto.js"];
    const { applyCapturedOrLoginCredentials } = __m["core/state.js"];
    const { STORE_KEYS, createProxyEnv } = __m["hosts/proxy_env.js"];

    function runProxyCaptureMain(g = globalThis) {
      const env = createProxyEnv(g);
      try {
        const req = typeof g.$request !== "undefined" && g.$request ? g.$request : {};
        const resp = typeof g.$response !== "undefined" && g.$response ? g.$response : {};

        const extracted = extractCapturedCredentials({
          url: req.url || "",
          requestHeaders: req.headers || {},
          responseBody: resp.body || "",
        });

        if (!extracted.matched) {
          return env.done({});
        }

        const currentConfig = env.loadConfig();
        const currentState = env.loadState();

        // 同步保存捕获到的非敏感应用公开标识（若尚未手动配置）
        const configPatch = {};
        if (extracted.fields.nativeAppKey && !currentConfig.nativeAppKey) {
          configPatch.nativeAppKey = extracted.fields.nativeAppKey;
        }
        if (extracted.fields.nativeAppCode && !currentConfig.nativeAppCode) {
          configPatch.nativeAppCode = extracted.fields.nativeAppCode;
        }
        if (extracted.fields.deviceId) {
          configPatch.deviceId = extracted.fields.deviceId;
        }
        if (extracted.fields.refreshToken) {
          configPatch.refreshToken = extracted.fields.refreshToken;
        }
        if (Object.keys(configPatch).length > 0) {
          env.saveConfigPatch(configPatch);
        }

        // 原子更新运行态状态（防旧配置回退）
        if (extracted.hasCredential || extracted.fields.deviceId) {
          const nextState = applyCapturedOrLoginCredentials(currentState, extracted.fields, {
            source: "mitm_capture",
            configRefreshToken: extracted.fields.refreshToken || currentConfig.refreshToken,
          });
          env.saveState(nextState);
        }

        // 基于脱敏指纹去重提示：仅在捕获到新 refreshToken 或首次捕获到关键字段时通知用户
        const fpMaterial = `${extracted.fields.refreshToken || ""}|${extracted.fields.deviceId || ""}|${
          extracted.fields.nativeAppKey || ""
        }`;
        const nextFp = sha256Hex(fpMaterial);
        const prevFp = env.readStore(STORE_KEYS.CAPTURE_FP);
        if (nextFp && nextFp !== prevFp && (extracted.hasRefreshToken || extracted.fields.deviceId)) {
          env.writeStore(STORE_KEYS.CAPTURE_FP, nextFp);
          env.notify(
            "领克自动签到 · 凭据捕获成功",
            extracted.summary,
            extracted.hasRefreshToken
              ? "已自动保存 30 天 RefreshToken，现在可以关闭 HTTPS 解密(MITM)了！"
              : "已捕获设备标识；如需自动续期，请在开启 MITM 时退出并重新登录一次领克 App。"
          );
          env.log(`MITM 捕获更新: ${extracted.summary}`);
        }
      } catch (err) {
        env.log(`[CAPTURE-WARN] ${err && err.message ? err.message : err}`);
      }
      return env.done({});
    }

    return { runProxyCaptureMain };
  })();

  const __entry = __m["hosts/proxy_capture.js"];
  if (globalScope && globalScope.__LYNKCO_IOS_EXPORT_ONLY__) {
    globalScope.__LYNKCO_IOS_BUNDLE__ = __entry;
    return;
  }
  __entry.runProxyCaptureMain(globalScope);
})(typeof globalThis !== "undefined" ? globalThis : this);
