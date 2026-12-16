package io.github.lkyauto.lynkco.ota

import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.coroutines.coroutineContext

class OtaUpdateClient(
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val manifestMirrors: List<OtaMirrorEntry> = OtaMirrorRegistry.DEFAULT_MANIFEST_MIRRORS,
    private val allowInsecureForTest: Boolean = false
) {
    private val json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
    }

    private suspend fun <T> executeCancellable(call: Call, block: (Response) -> T): T = coroutineScope {
        val cancelWatcher = launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                call.cancel()
            }
        }
        try {
            call.execute().use(block)
        } finally {
            cancelWatcher.cancel()
        }
    }

    suspend fun fetchManifest(): OtaManifestFetchResult = withContext(Dispatchers.IO) {
        val errors = mutableListOf<String>()
        for (mirror in manifestMirrors) {
            coroutineContext.ensureActive()
            val label = mirror.name.ifBlank { mirror.id }
            if (!OtaMirrorRegistry.isAllowedUrl(mirror.url, allowInsecureForTest)) {
                errors += "$label: 仅允许 HTTPS 地址"
                continue
            }
            try {
                val request = Request.Builder()
                    .url(mirror.url)
                    .get()
                    .header("Accept", "application/json")
                    .header("Cache-Control", "no-cache")
                    .header("User-Agent", USER_AGENT)
                    .build()

                val call = httpClient.newCall(request)
                val fetched = executeCancellable(call) { resp ->
                    if (!allowInsecureForTest && !resp.request.url.isHttps) {
                        errors += "$label: 拒绝非 HTTPS 重定向降级"
                        return@executeCancellable null
                    }
                    if (!resp.isSuccessful) {
                        errors += "$label: HTTP ${resp.code}"
                        return@executeCancellable null
                    }
                    val contentType = resp.header("Content-Type").orEmpty().lowercase(Locale.US)
                    if (contentType.contains("text/html")) {
                        errors += "$label: 返回 HTML 页面（可能受限或需登录）"
                        return@executeCancellable null
                    }
                    val body = resp.body?.string().orEmpty()
                    if (body.isBlank() || body.trimStart().startsWith("<")) {
                        errors += "$label: 清单内容为空或非 JSON"
                        return@executeCancellable null
                    }
                    val parsed = json.decodeFromString<OtaManifest>(body)
                    validateManifestOrThrow(parsed)
                    OtaManifestFetchResult(
                        manifest = parsed.copy(
                            sha256 = parsed.sha256.trim().lowercase(Locale.US),
                            certSha256 = parsed.certSha256.trim().lowercase(Locale.US)
                        ),
                        sourceMirror = mirror
                    )
                }
                if (fetched != null) {
                    return@withContext fetched
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Throwable) {
                if (!coroutineContext.isActive) throw CancellationException("OTA manifest fetch cancelled", e)
                errors += "$label: ${SecretMasker.redact(e.message ?: e.javaClass.simpleName)}"
            }
        }
        throw IllegalStateException("所有更新镜像均拉取失败：${errors.joinToString("；")}")
    }

    suspend fun downloadVerifiedApk(
        manifest: OtaManifest,
        cacheDir: File,
        onProgress: (OtaDownloadProgress) -> Unit = {}
    ): OtaDownloadResult = withContext(Dispatchers.IO) {
        validateManifestOrThrow(manifest)
        val expectedSha = manifest.sha256.trim().lowercase(Locale.US)
        cacheDir.mkdirs()

        val safeName = OtaUpdatePolicy.sanitizeApkFileName(manifest.apkFile, manifest.versionName)
        val finalFile = File(cacheDir, safeName)

        // Reuse existing verified cached APK without hitting network
        if (finalFile.isFile && finalFile.length() > 0L) {
            val sizeOk = manifest.bytes <= 0L || finalFile.length() == manifest.bytes
            if (sizeOk) {
                val cachedSha = runCatching { sha256File(finalFile) }.getOrDefault("")
                if (cachedSha.equals(expectedSha, ignoreCase = true)) {
                    val reusedMirror = manifest.mirrors.firstOrNull()
                        ?: OtaMirrorEntry("cache", "本地已校验缓存", "local", "")
                    onProgress(
                        OtaDownloadProgress(
                            mirrorName = "本地已校验缓存",
                            downloadedBytes = finalFile.length(),
                            totalBytes = finalFile.length(),
                            stage = "复用已校验安装包"
                        )
                    )
                    return@withContext OtaDownloadResult(
                        apkFile = finalFile,
                        sourceMirror = reusedMirror,
                        sha256 = cachedSha,
                        bytes = finalFile.length(),
                        reusedCache = true
                    )
                }
            }
            runCatching { finalFile.delete() }
        }

        val allowedMirrors = manifest.mirrors.filter {
            OtaMirrorRegistry.isAllowedUrl(it.url, allowInsecureForTest)
        }
        if (allowedMirrors.isEmpty()) {
            throw IllegalStateException("更新清单未提供有效的 HTTPS 下载源")
        }

        val errors = mutableListOf<String>()
        for (mirror in allowedMirrors) {
            coroutineContext.ensureActive()
            val label = mirror.name.ifBlank { mirror.id }
            val partFile = File(cacheDir, "$safeName.part")
            if (partFile.exists()) runCatching { partFile.delete() }

            try {
                onProgress(
                    OtaDownloadProgress(
                        mirrorName = label,
                        downloadedBytes = 0L,
                        totalBytes = manifest.bytes,
                        stage = "正在连接 $label..."
                    )
                )

                val request = Request.Builder()
                    .url(mirror.url)
                    .get()
                    .header("User-Agent", USER_AGENT)
                    .build()

                val call = httpClient.newCall(request)
                val downloadedResult = executeCancellable(call) { resp ->
                    if (!allowInsecureForTest && !resp.request.url.isHttps) {
                        throw IllegalStateException("拒绝非 HTTPS 重定向降级")
                    }
                    if (!resp.isSuccessful) {
                        throw IllegalStateException("HTTP ${resp.code}")
                    }
                    val contentType = resp.header("Content-Type").orEmpty().lowercase(Locale.US)
                    if (contentType.contains("text/html")) {
                        throw IllegalStateException("返回了 HTML 页面而非 APK 二进制")
                    }
                    val body = resp.body ?: throw IllegalStateException("响应体为空")
                    val reportedLen = body.contentLength().takeIf { it > 0L } ?: manifest.bytes

                    val digest = MessageDigest.getInstance("SHA-256")
                    val buffer = ByteArray(32 * 1024)
                    var downloaded = 0L
                    var lastReportAt = 0L

                    body.byteStream().use { input ->
                        FileOutputStream(partFile).use { output ->
                            while (true) {
                                if (!coroutineContext.isActive) {
                                    throw CancellationException("OTA download cancelled")
                                }
                                val read = input.read(buffer)
                                if (read < 0) break
                                if (read == 0) continue
                                output.write(buffer, 0, read)
                                digest.update(buffer, 0, read)
                                downloaded += read
                                val now = System.currentTimeMillis()
                                if (now - lastReportAt >= 120L || (reportedLen > 0L && downloaded >= reportedLen)) {
                                    lastReportAt = now
                                    onProgress(
                                        OtaDownloadProgress(
                                            mirrorName = label,
                                            downloadedBytes = downloaded,
                                            totalBytes = reportedLen,
                                            stage = "正在下载（$label）..."
                                        )
                                    )
                                }
                            }
                            output.flush()
                        }
                    }

                    if (manifest.bytes > 0L && downloaded != manifest.bytes) {
                        throw IllegalStateException("文件大小不匹配（期望 ${manifest.bytes}，实际 $downloaded）")
                    }
                    val actualSha = digest.digest().joinToString("") { "%02x".format(Locale.US, it) }
                    if (!actualSha.equals(expectedSha, ignoreCase = true)) {
                        throw IllegalStateException("SHA-256 校验未通过")
                    }

                    onProgress(
                        OtaDownloadProgress(
                            mirrorName = label,
                            downloadedBytes = downloaded,
                            totalBytes = downloaded,
                            stage = "SHA-256 校验通过，正在准备安装..."
                        )
                    )

                    if (finalFile.exists()) {
                        finalFile.delete()
                    }
                    if (!partFile.renameTo(finalFile)) {
                        partFile.copyTo(finalFile, overwrite = true)
                        partFile.delete()
                    }

                    OtaDownloadResult(
                        apkFile = finalFile,
                        sourceMirror = mirror,
                        sha256 = actualSha,
                        bytes = downloaded,
                        reusedCache = false
                    )
                }
                return@withContext downloadedResult
            } catch (ce: CancellationException) {
                runCatching { partFile.delete() }
                throw ce
            } catch (e: Throwable) {
                runCatching { partFile.delete() }
                if (!coroutineContext.isActive) throw CancellationException("OTA download cancelled", e)
                errors += "$label: ${SecretMasker.redact(e.message ?: e.javaClass.simpleName)}"
            }
        }

        throw IllegalStateException("所有下载源均失败：${errors.joinToString("；")}")
    }

    private fun validateManifestOrThrow(manifest: OtaManifest) {
        if (manifest.schemaVersion != 1) {
            throw IllegalStateException("不支持的更新清单版本: ${manifest.schemaVersion}")
        }
        if (manifest.versionCode <= 0 || manifest.versionName.isBlank()) {
            throw IllegalStateException("更新清单缺少有效版本号")
        }
        if (manifest.apkFile.isBlank()) {
            throw IllegalStateException("更新清单缺少 APK 文件名")
        }
        if (!OtaUpdatePolicy.isValidSha256(manifest.sha256)) {
            throw IllegalStateException("更新清单 SHA-256 格式无效")
        }
        val validMirrors = manifest.mirrors.filter {
            OtaMirrorRegistry.isAllowedUrl(it.url, allowInsecureForTest)
        }
        if (validMirrors.isEmpty()) {
            throw IllegalStateException("更新清单缺少有效 HTTPS 下载地址")
        }
    }

    companion object {
        private const val USER_AGENT = "LynkCoAuto-Android-OTA/1.0"

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(false)
            .build()

        fun sha256File(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(32 * 1024)
            file.inputStream().use { input ->
                while (true) {
                    val read = input.read(buf)
                    if (read < 0) break
                    if (read > 0) digest.update(buf, 0, read)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(Locale.US, it) }
        }
    }
}
