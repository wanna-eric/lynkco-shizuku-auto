/**
 * 零外部依赖纯 JS 官方 APK 切片提取模块（免下载完整 400MB 安装包 · 免电脑 · 免抓包）：
 * 1. 纯 JS RFC 1951 Raw DEFLATE 解压（支持 Stored / Fixed Huffman / Dynamic Huffman）；
 * 2. 分块 HTTP Range 远端 ZIP 切片读取（仅拉取尾部 EOCD + 首段中央目录 + `lib/arm64-v8a/libkeyvault.so`，通常约 130 KB）；
 * 3. 解析领克 4.3.x `libkeyvault.so` 槽位（固定偏移优先 + 4 字节对齐动态结构扫描兜底）；
 * 4. 严禁内置或打印任何真实密钥，由用户设备按需从领克官方公开 CDN 拉取切片后直接写入本机安全存储。
 */

export const LYNKCO_VERSION_INFO_URL = "https://app-api-gw-toc.lynkco.com/app/newest/info";
export const LYNKCO_APK_CDN_PREFIX = "https://app-cdn.lynkco.com/android/lynkco-64-v";
export const KEYVAULT_ENTRY_PATH = "lib/arm64-v8a/libkeyvault.so";
export const KEYVAULT_TABLE_OFFSET = 0x1130;
export const KEYVAULT_TABLE_COUNT_OFFSET = 0x1320;
export const KEYVAULT_ENTRY_SIZE = 0x7c;
export const DEFAULT_FALLBACK_APK_VERSIONS = ["4.3.3", "4.3.1"];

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
export function inflateRaw(src, expectedSize = 0) {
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
export async function fetchZipEntryByRange({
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
export function extractKeyVaultFromSo(libBytes, options = {}) {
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
export async function fetchAppSecretsFromOfficialApk({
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
