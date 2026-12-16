package io.github.lkyauto.lynkco.ota

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.CURRENT_LEGAL_CONSENT_VERSION
import kotlinx.serialization.Serializable
import java.io.File
import java.util.Locale

@Serializable
data class OtaMirrorEntry(
    val id: String,
    val name: String = "",
    val region: String = "global",
    val url: String
)

@Serializable
data class OtaManifest(
    val schemaVersion: Int = 1,
    val versionCode: Int,
    val versionName: String,
    val minSdk: Int = 29,
    val publishedAtIso: String = "",
    val releaseNotes: String = "",
    val apkFile: String,
    val sha256: String,
    val bytes: Long = 0L,
    val certSha256: String = "",
    val mirrors: List<OtaMirrorEntry> = emptyList()
)

data class OtaManifestFetchResult(
    val manifest: OtaManifest,
    val sourceMirror: OtaMirrorEntry
)

data class OtaDownloadProgress(
    val mirrorName: String,
    val downloadedBytes: Long,
    val totalBytes: Long,
    val stage: String
) {
    val fraction: Float?
        get() = if (totalBytes > 0L) {
            (downloadedBytes.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f)
        } else {
            null
        }
}

data class OtaDownloadResult(
    val apkFile: File,
    val sourceMirror: OtaMirrorEntry,
    val sha256: String,
    val bytes: Long,
    val reusedCache: Boolean
)

object OtaMirrorRegistry {
    const val REPO_SLUG = "zimiaonei/lynkco-shizuku-auto"
    const val MANIFEST_PATH = "android/update-manifest.json"
    const val RELEASES_PAGE_URL = "https://github.com/zimiaonei/lynkco-shizuku-auto/releases"

    /**
     * Author-controlled manifest mirrors (1-2 KB JSON).
     * Never include third-party untrusted ghproxy relays to prevent supply-chain hijacking.
     */
    val DEFAULT_MANIFEST_MIRRORS: List<OtaMirrorEntry> = listOf(
        OtaMirrorEntry(
            id = "cnb-cn",
            name = "腾讯 CNB 镜像（国内骨干直连）",
            region = "cn",
            url = "https://cnb.cool/$REPO_SLUG/-/git/raw/master/$MANIFEST_PATH"
        ),
        OtaMirrorEntry(
            id = "jsdelivr-cdn",
            name = "jsDelivr 默认节点",
            region = "global",
            url = "https://cdn.jsdelivr.net/gh/$REPO_SLUG@master/$MANIFEST_PATH"
        ),
        OtaMirrorEntry(
            id = "jsdelivr-fastly",
            name = "jsDelivr Fastly 节点",
            region = "global",
            url = "https://fastly.jsdelivr.net/gh/$REPO_SLUG@master/$MANIFEST_PATH"
        ),
        OtaMirrorEntry(
            id = "jsdelivr-testingcf",
            name = "jsDelivr Cloudflare 节点",
            region = "global",
            url = "https://testingcf.jsdelivr.net/gh/$REPO_SLUG@master/$MANIFEST_PATH"
        ),
        OtaMirrorEntry(
            id = "jsdelivr-gcore",
            name = "jsDelivr Gcore 节点",
            region = "global",
            url = "https://gcore.jsdelivr.net/gh/$REPO_SLUG@master/$MANIFEST_PATH"
        ),
        OtaMirrorEntry(
            id = "github-raw",
            name = "GitHub Raw 官方源",
            region = "global",
            url = "https://raw.githubusercontent.com/$REPO_SLUG/master/$MANIFEST_PATH"
        )
    )

    fun isAllowedUrl(url: String, allowInsecureForTest: Boolean = false): Boolean {
        val trimmed = url.trim()
        if (trimmed.isEmpty()) return false
        val lower = trimmed.lowercase(Locale.US)
        if (lower.startsWith("https://")) return true
        if (allowInsecureForTest && lower.startsWith("http://")) return true
        return false
    }
}

object OtaUpdatePolicy {
    const val AUTO_CHECK_INTERVAL_MS: Long = 24L * 60L * 60L * 1000L
    private val SHA256_REGEX = Regex("^[0-9a-fA-F]{64}$")
    private val SAFE_FILENAME_CHARS = Regex("[^A-Za-z0-9._-]")

    fun isValidSha256(hex: String): Boolean = SHA256_REGEX.matches(hex.trim())

    fun isUpdateAvailable(
        manifest: OtaManifest,
        currentVersionCode: Int,
        deviceSdkInt: Int
    ): Boolean {
        if (manifest.schemaVersion != 1) return false
        if (manifest.versionCode <= currentVersionCode) return false
        if (deviceSdkInt < manifest.minSdk) return false
        if (!isValidSha256(manifest.sha256)) return false
        if (manifest.mirrors.isEmpty()) return false
        return true
    }

    fun shouldAutoCheck(config: AppConfig, nowMillis: Long): Boolean {
        if (!config.onboardingCompleted) return false
        if (config.legalConsentVersion < CURRENT_LEGAL_CONSENT_VERSION) return false
        if (config.lastOtaCheckAtMillis <= 0L) return true
        return (nowMillis - config.lastOtaCheckAtMillis) >= AUTO_CHECK_INTERVAL_MS
    }

    fun shouldShowDashboardBanner(
        manifest: OtaManifest?,
        currentVersionCode: Int,
        deviceSdkInt: Int,
        dismissedVersionCode: Int
    ): Boolean {
        if (manifest == null) return false
        if (!isUpdateAvailable(manifest, currentVersionCode, deviceSdkInt)) return false
        return manifest.versionCode > dismissedVersionCode
    }

    fun sanitizeApkFileName(raw: String, fallbackVersionName: String): String {
        val baseName = raw.replace('\\', '/').substringAfterLast('/').trim()
        val cleaned = SAFE_FILENAME_CHARS.replace(baseName, "_").trimStart('.')
        val withExt = if (cleaned.lowercase(Locale.US).endsWith(".apk")) cleaned else ""
        if (withExt.length >= 5) return withExt
        val safeVer = SAFE_FILENAME_CHARS.replace(fallbackVersionName.trim(), "_").ifEmpty { "latest" }
        return "lynkco-shizuku-auto-v$safeVer.apk"
    }
}
