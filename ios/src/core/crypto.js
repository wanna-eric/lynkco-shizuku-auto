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
export function utf8ToBytes(str) {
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
export function toBytes(input) {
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
export function bytesToBase64(bytes) {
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
export function base64ToBytes(b64) {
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
export function bytesToHex(bytes) {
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
export function md5Bytes(input) {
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
export function md5Base64(input) {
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
export function sha256Bytes(input) {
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
export function sha256Hex(value) {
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
export function hmacSha256Bytes(key, message) {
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
export function hmacSha256Base64(key, message) {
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
export function randomUuidV4() {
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
export function randomDeviceId16() {
  return bytesToHex(randomBytes(8));
}
