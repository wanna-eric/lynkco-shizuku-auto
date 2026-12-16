package io.github.lkyauto.lynkco.protocol

import android.content.Context
import android.content.pm.PackageManager
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.Inflater
import java.util.zip.ZipFile

data class LocalApkPaths(
    val nativeLibraryDir: String?,
    val apkPaths: List<String>,
    val versionName: String = ""
)

data class KeyVaultSecrets(
    val nativeAppKey: String,
    val nativeAppSecret: String,
    val source: String,
    val apkVersion: String = "",
    val downloadedBytes: Long = 0L,
    val matchedOffset: Int = 0
)

data class ZipSliceResult(
    val bytes: ByteArray,
    val downloadedBytes: Long,
    val totalApkBytes: Long,
    val compressedSize: Long
)

class KeyVaultExtractor(
    private val client: OkHttpClient,
    private val versionInfoUrl: String = LYNKCO_VERSION_INFO_URL,
    private val apkCdnPrefix: String = LYNKCO_APK_CDN_PREFIX,
    private val localAppLocator: (() -> LocalApkPaths?)? = null,
    private val sleepFn: suspend (Long) -> Unit = { delay(it) }
) {
    private val json = Json { ignoreUnknownKeys = true }

    private data class KeyVaultSlotRecord(
        val slot: Int,
        val appCode: String,
        val nativeAppKey: String,
        val nativeAppSecret: String
    )

    private data class ParsedTable(
        val tableOffset: Int,
        val count: Int,
        val records: List<KeyVaultSlotRecord>
    )

    private data class RangeChunk(
        val status: Int,
        val contentRange: String,
        val bytes: ByteArray
    )

    private data class ZipEntryMeta(
        val compressionMethod: Int,
        val compressedSize: Long,
        val uncompressedSize: Long,
        val localHeaderOffset: Long
    )

    fun extractKeyVaultFromSo(
        libBytes: ByteArray,
        wantedKey: String = "",
        wantedCode: String = "",
        source: String = "so_bytes",
        apkVersion: String = "",
        downloadedBytes: Long = 0L
    ): KeyVaultSecrets {
        var parsed = tryParseKeyVaultAt(libBytes, KEYVAULT_TABLE_OFFSET, 4)
        if (parsed == null) {
            val limit = libBytes.size - (4 * KEYVAULT_ENTRY_SIZE + 4)
            var off = 0
            while (off <= limit) {
                if (readU32LE(libBytes, off) == 1L &&
                    readU32LE(libBytes, off + 0x78) == 32L &&
                    readU32LE(libBytes, off + 4 * KEYVAULT_ENTRY_SIZE) == 4L
                ) {
                    val candidate = tryParseKeyVaultAt(libBytes, off, 4)
                    if (candidate != null) {
                        parsed = candidate
                        break
                    }
                }
                off += 4
            }
        }

        if (parsed == null || parsed.records.isEmpty()) {
            throw IllegalStateException("未能从 libkeyvault.so 识别到受支持的 KeyVault 槽位结构")
        }

        val cleanKey = wantedKey.trim()
        val cleanCode = wantedCode.trim()
        val chosen = if (cleanKey.isNotEmpty() || cleanCode.isNotEmpty()) {
            val hits = parsed.records.filter { rec ->
                (cleanKey.isEmpty() || rec.nativeAppKey == cleanKey) &&
                    (cleanCode.isEmpty() || rec.appCode == cleanCode)
            }
            if (hits.size != 1) {
                throw IllegalStateException("KeyVault 槽位未唯一匹配指定筛选条件")
            }
            hits.first()
        } else {
            parsed.records.first()
        }

        SecretMasker.register(chosen.nativeAppSecret)
        return KeyVaultSecrets(
            nativeAppKey = chosen.nativeAppKey,
            nativeAppSecret = chosen.nativeAppSecret,
            source = source,
            apkVersion = apkVersion,
            downloadedBytes = downloadedBytes,
            matchedOffset = parsed.tableOffset
        )
    }

    suspend fun fetchZipEntryByRange(
        url: String,
        entryName: String = KEYVAULT_ENTRY_PATH,
        retries: Int = 2
    ): ZipSliceResult = withContext(Dispatchers.IO) {
        var downloadedBytes = 0L

        suspend fun rangeWithRetry(start: Long, end: Long): RangeChunk {
            var lastErr: Throwable? = null
            for (attempt in 0..retries) {
                try {
                    val req = Request.Builder()
                        .url(url)
                        .header("Range", "bytes=$start-$end")
                        .get()
                        .build()
                    client.newCall(req).execute().use { resp ->
                        val code = resp.code
                        if (code != 206 && code != 200) {
                            throw IllegalStateException("远端切片请求失败（HTTP $code）")
                        }
                        val bytes = resp.body?.bytes() ?: ByteArray(0)
                        downloadedBytes += bytes.size
                        return RangeChunk(
                            status = code,
                            contentRange = resp.header("Content-Range").orEmpty(),
                            bytes = bytes
                        )
                    }
                } catch (e: Throwable) {
                    lastErr = e
                    if (attempt < retries) {
                        sleepFn(800L * (attempt + 1))
                        continue
                    }
                    throw e
                }
            }
            throw lastErr ?: IllegalStateException("远端切片请求失败")
        }

        // 1. Probe ZIP magic & total size
        val probe = rangeWithRetry(0L, 3L)
        if (probe.bytes.size < 4 ||
            probe.bytes[0] != 0x50.toByte() ||
            probe.bytes[1] != 0x4b.toByte() ||
            probe.bytes[2] != 0x03.toByte() ||
            probe.bytes[3] != 0x04.toByte()
        ) {
            throw IllegalStateException("远端文件不是有效的 APK/ZIP 安装包")
        }
        var totalSize = parseTotalSizeFromContentRange(probe.contentRange)
        if (totalSize <= 0L && probe.status == 200) {
            totalSize = probe.bytes.size.toLong()
        }
        if (totalSize < 64L) {
            throw IllegalStateException("远端 CDN 未返回 Content-Range 总长度，无法执行切片下载")
        }

        // 2. Fetch EOCD tail
        var tailLen = minOf(4096L, totalSize)
        var tail = rangeWithRetry(totalSize - tailLen, totalSize - 1L).bytes
        var eocdOff = findEocdOffset(tail)
        if (eocdOff < 0 && totalSize > tailLen) {
            tailLen = minOf(65557L, totalSize)
            tail = rangeWithRetry(totalSize - tailLen, totalSize - 1L).bytes
            eocdOff = findEocdOffset(tail)
        }
        if (eocdOff < 0) {
            throw IllegalStateException("未在 APK 尾部定位到 ZIP EOCD 目录索引")
        }

        val cdSize = readU32LE(tail, eocdOff + 12)
        val cdOffset = readU32LE(tail, eocdOff + 16)
        if (cdSize == 0xffffffffL || cdOffset == 0xffffffffL || cdOffset + cdSize > totalSize) {
            throw IllegalStateException("APK 中央目录偏移异常或为不支持的 ZIP64 格式")
        }

        // 3. Scan Central Directory in growing chunks
        val chunkPlan = longArrayOf(65536L, 262144L, 524288L, 1048576L)
        var scanned = 0L
        var chunkIdx = 0
        var targetEntry: ZipEntryMeta? = null

        while (scanned < cdSize && targetEntry == null) {
            val step = minOf(chunkPlan[minOf(chunkIdx, chunkPlan.lastIndex)], cdSize - scanned)
            chunkIdx += 1
            val chunk = rangeWithRetry(cdOffset + scanned, cdOffset + scanned + step - 1L).bytes
            var pos = 0
            while (pos + 46 <= chunk.size) {
                if (readU32LE(chunk, pos) != 0x02014b50L) break
                val method = readU16LE(chunk, pos + 10)
                val compSize = readU32LE(chunk, pos + 20)
                val uncompSize = readU32LE(chunk, pos + 24)
                val nameLen = readU16LE(chunk, pos + 28)
                val extraLen = readU16LE(chunk, pos + 30)
                val commentLen = readU16LE(chunk, pos + 32)
                val lfhOffset = readU32LE(chunk, pos + 42)
                val recLen = 46 + nameLen + extraLen + commentLen
                if (pos + recLen > chunk.size) break
                val name = String(chunk, pos + 46, nameLen, Charsets.UTF_8)
                if (name == entryName) {
                    targetEntry = ZipEntryMeta(method, compSize, uncompSize, lfhOffset)
                    break
                }
                pos += recLen
            }
            if (pos == 0) {
                if (step >= cdSize - scanned) break
                continue
            }
            scanned += pos
        }

        val entry = targetEntry ?: throw IllegalStateException("APK 中未找到目标文件: $entryName")

        // 4. Fetch Local File Header + compressed payload
        val initialSlack = 30L + entryName.length + 512L
        val firstEnd = minOf(totalSize - 1L, entry.localHeaderOffset + initialSlack + entry.compressedSize - 1L)
        var entryBuf = rangeWithRetry(entry.localHeaderOffset, firstEnd).bytes
        if (entryBuf.size < 30 || readU32LE(entryBuf, 0) != 0x04034b50L) {
            throw IllegalStateException("目标条目的 ZIP 本地文件头校验失败")
        }
        val lfhNameLen = readU16LE(entryBuf, 26)
        val lfhExtraLen = readU16LE(entryBuf, 28)
        val payloadStart = 30 + lfhNameLen + lfhExtraLen
        val payloadEnd = payloadStart + entry.compressedSize.toInt()
        if (payloadEnd > entryBuf.size) {
            entryBuf = rangeWithRetry(
                entry.localHeaderOffset,
                entry.localHeaderOffset + payloadEnd - 1L
            ).bytes
        }
        val rawPayload = entryBuf.copyOfRange(payloadStart, payloadEnd)

        // 5. Decompress
        val fileBytes = when (entry.compressionMethod) {
            0 -> rawPayload
            8 -> inflateRaw(rawPayload, entry.uncompressedSize.toInt())
            else -> throw IllegalStateException("不支持的 ZIP 压缩方式: ${entry.compressionMethod}")
        }
        if (entry.uncompressedSize > 0L && fileBytes.size.toLong() != entry.uncompressedSize) {
            throw IllegalStateException("解压长度不一致（期望 ${entry.uncompressedSize}，实际 ${fileBytes.size}）")
        }

        ZipSliceResult(
            bytes = fileBytes,
            downloadedBytes = downloadedBytes,
            totalApkBytes = totalSize,
            compressedSize = entry.compressedSize
        )
    }

    suspend fun fetchAppSecrets(
        preferredVersions: List<String> = DEFAULT_FALLBACK_APK_VERSIONS,
        retries: Int = 2
    ): KeyVaultSecrets = withContext(Dispatchers.IO) {
        // Tier 1: zero-network local extraction from installed com.lynkco.customer
        val localHit = runCatching { tryExtractFromLocalInstalledApp() }.getOrNull()
        if (localHit != null) {
            return@withContext localHit
        }

        // Tier 2: official CDN HTTP Range slice (~130 KB)
        val candidates = mutableListOf<String>()
        runCatching {
            val req = Request.Builder().url(versionInfoUrl).get().build()
            client.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) {
                    val bodyStr = resp.body?.string().orEmpty()
                    val root = json.parseToJsonElement(bodyStr).jsonObject
                    val data = root["data"] as? JsonObject
                    val latest = data?.get("androidNewestVersion")?.jsonPrimitive?.contentOrNull
                        ?.trim()
                        ?.removePrefix("v")
                        ?.removePrefix("V")
                        .orEmpty()
                    if (Regex("""^\d+\.\d+\.\d+$""").matches(latest)) {
                        candidates += latest
                    }
                }
            }
        }
        for (v in preferredVersions) {
            val clean = v.trim().removePrefix("v").removePrefix("V")
            if (clean.isNotEmpty() && clean !in candidates) {
                candidates += clean
            }
        }
        if (candidates.isEmpty()) {
            candidates += "4.3.1"
        }

        val errors = mutableListOf<String>()
        for (ver in candidates) {
            val apkUrl = "$apkCdnPrefix$ver.apk"
            try {
                val slice = fetchZipEntryByRange(
                    url = apkUrl,
                    entryName = KEYVAULT_ENTRY_PATH,
                    retries = retries
                )
                return@withContext extractKeyVaultFromSo(
                    libBytes = slice.bytes,
                    source = "cdn_range",
                    apkVersion = ver,
                    downloadedBytes = slice.downloadedBytes
                )
            } catch (e: Throwable) {
                val msg = SecretMasker.redact(e.message ?: e.toString())
                errors += "v$ver: $msg"
            }
        }

        throw IllegalStateException(
            "官方 APK 切片提取失败（${errors.joinToString("；")}）。若开启了代理导致连接 app-cdn.lynkco.com 超时，请将其设为直连或临时关闭代理后重试，也可改用手动粘贴 JSON。"
        )
    }

    private fun tryExtractFromLocalInstalledApp(): KeyVaultSecrets? {
        val paths = localAppLocator?.invoke() ?: return null
        val version = paths.versionName

        // 1a. Extracted native lib directory
        paths.nativeLibraryDir?.takeIf { it.isNotBlank() }?.let { libDir ->
            val soFile = File(libDir, "libkeyvault.so")
            if (soFile.isFile && soFile.canRead()) {
                val extracted = runCatching {
                    extractKeyVaultFromSo(
                        libBytes = soFile.readBytes(),
                        source = "local_apk",
                        apkVersion = version,
                        downloadedBytes = 0L
                    )
                }.getOrNull()
                if (extracted != null) return extracted
            }
        }

        // 1b. Read entry directly from installed base/split APK zip(s)
        for (apkPath in paths.apkPaths) {
            val apkFile = File(apkPath)
            if (!apkFile.isFile || !apkFile.canRead()) continue
            val extracted = runCatching {
                ZipFile(apkFile).use { zip ->
                    val entry = zip.getEntry(KEYVAULT_ENTRY_PATH) ?: return@use null
                    val soBytes = zip.getInputStream(entry).use { it.readBytes() }
                    extractKeyVaultFromSo(
                        libBytes = soBytes,
                        source = "local_apk",
                        apkVersion = version,
                        downloadedBytes = 0L
                    )
                }
            }.getOrNull()
            if (extracted != null) return extracted
        }
        return null
    }

    private fun tryParseKeyVaultAt(
        libBytes: ByteArray,
        tableOffset: Int,
        expectedCount: Int
    ): ParsedTable? {
        val countOffset = tableOffset + expectedCount * KEYVAULT_ENTRY_SIZE
        if (tableOffset < 0 || countOffset + 4 > libBytes.size) return null
        if (readU32LE(libBytes, countOffset) != expectedCount.toLong()) return null

        val records = mutableListOf<KeyVaultSlotRecord>()
        for (index in 0 until expectedCount) {
            val entry = tableOffset + index * KEYVAULT_ENTRY_SIZE
            val slot = readU32LE(libBytes, entry).toInt()
            val codeLen = readU32LE(libBytes, entry + 0x1c).toInt()
            val keyLen = readU32LE(libBytes, entry + 0x34).toInt()
            val secLen = readU32LE(libBytes, entry + 0x78).toInt()
            if (slot != index + 1 || codeLen !in 1..11 || keyLen !in 1..9 || secLen != 32) {
                return null
            }

            val codeSb = StringBuilder(codeLen)
            for (i in 0 until codeLen) {
                val ch = (libBytes[entry + 4 + i].toInt() xor libBytes[entry + 0x0f + i].toInt()) and 0xff
                if (ch !in 0x20..0x7e) return null
                codeSb.append(ch.toChar())
            }

            val keySb = StringBuilder(keyLen)
            for (i in 0 until keyLen) {
                val ch = (libBytes[entry + 0x20 + i].toInt() xor libBytes[entry + 0x29 + i].toInt()) and 0xff
                if (ch !in 0x30..0x39) return null
                keySb.append(ch.toChar())
            }
            val key = keySb.toString()
            if (!NINE_DIGITS_REGEX.matches(key)) return null

            val secSb = StringBuilder(secLen)
            for (i in 0 until secLen) {
                val ch = (libBytes[entry + 0x38 + i].toInt() xor libBytes[entry + 0x58 + i].toInt()) and 0xff
                val ok = ch in 0x30..0x39 || ch in 0x41..0x5a || ch in 0x61..0x7a
                if (!ok) return null
                secSb.append(ch.toChar())
            }

            records += KeyVaultSlotRecord(
                slot = slot,
                appCode = codeSb.toString(),
                nativeAppKey = key,
                nativeAppSecret = secSb.toString()
            )
        }
        return ParsedTable(tableOffset = tableOffset, count = expectedCount, records = records)
    }

    private fun inflateRaw(compressed: ByteArray, expectedSize: Int): ByteArray {
        val inflater = Inflater(true)
        try {
            inflater.setInput(compressed)
            val out = ByteArrayOutputStream(if (expectedSize > 0) expectedSize else compressed.size * 3)
            val buf = ByteArray(8192)
            while (!inflater.finished()) {
                val count = inflater.inflate(buf)
                if (count > 0) {
                    out.write(buf, 0, count)
                } else if (inflater.needsInput() || inflater.needsDictionary()) {
                    break
                }
            }
            return out.toByteArray()
        } finally {
            inflater.end()
        }
    }

    private fun parseTotalSizeFromContentRange(header: String): Long {
        val m = CONTENT_RANGE_REGEX.find(header) ?: return 0L
        return m.groupValues[1].toLongOrNull() ?: 0L
    }

    private fun findEocdOffset(tail: ByteArray): Int {
        val minPos = maxOf(0, tail.size - 65557)
        for (i in (tail.size - 22) downTo minPos) {
            if (tail[i] == 0x50.toByte() &&
                tail[i + 1] == 0x4b.toByte() &&
                tail[i + 2] == 0x05.toByte() &&
                tail[i + 3] == 0x06.toByte()
            ) {
                val commentLen = readU16LE(tail, i + 20)
                if (i + 22 + commentLen == tail.size) {
                    return i
                }
            }
        }
        return -1
    }

    private fun readU16LE(buf: ByteArray, off: Int): Int {
        return (buf[off].toInt() and 0xff) or ((buf[off + 1].toInt() and 0xff) shl 8)
    }

    private fun readU32LE(buf: ByteArray, off: Int): Long {
        return (buf[off].toLong() and 0xffL) or
            ((buf[off + 1].toLong() and 0xffL) shl 8) or
            ((buf[off + 2].toLong() and 0xffL) shl 16) or
            ((buf[off + 3].toLong() and 0xffL) shl 24)
    }

    companion object {
        const val LYNKCO_PACKAGE = "com.lynkco.customer"
        const val LYNKCO_VERSION_INFO_URL = "https://app-api-gw-toc.lynkco.com/app/newest/info"
        const val LYNKCO_APK_CDN_PREFIX = "https://app-cdn.lynkco.com/android/lynkco-64-v"
        const val KEYVAULT_ENTRY_PATH = "lib/arm64-v8a/libkeyvault.so"
        const val KEYVAULT_TABLE_OFFSET = 0x1130
        const val KEYVAULT_ENTRY_SIZE = 0x7c
        val DEFAULT_FALLBACK_APK_VERSIONS = listOf("4.3.3", "4.3.1")

        private val CONTENT_RANGE_REGEX = Regex("""bytes\s+\d+-\d+/(\d+)""", RegexOption.IGNORE_CASE)
        private val NINE_DIGITS_REGEX = Regex("""^[0-9]{9}$""")

        fun fromContext(context: Context, client: OkHttpClient): KeyVaultExtractor {
            val appCtx = context.applicationContext
            return KeyVaultExtractor(
                client = client,
                localAppLocator = {
                    runCatching {
                        val pm = appCtx.packageManager
                        val pkgInfo = pm.getPackageInfo(LYNKCO_PACKAGE, 0)
                        val appInfo = pkgInfo.applicationInfo ?: return@runCatching null
                        val paths = mutableListOf<String>()
                        appInfo.publicSourceDir?.takeIf { it.isNotBlank() }?.let { paths += it }
                        appInfo.splitPublicSourceDirs?.forEach { split ->
                            if (!split.isNullOrBlank()) paths += split
                        }
                        LocalApkPaths(
                            nativeLibraryDir = appInfo.nativeLibraryDir,
                            apkPaths = paths,
                            versionName = pkgInfo.versionName.orEmpty()
                        )
                    }.getOrNull()
                }
            )
        }
    }
}
