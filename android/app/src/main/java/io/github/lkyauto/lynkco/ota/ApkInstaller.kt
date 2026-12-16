package io.github.lkyauto.lynkco.ota

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.security.MessageDigest
import java.util.Locale

sealed class ApkVerifyStatus {
    data object Matched : ApkVerifyStatus()
    data class SignatureMismatch(
        val installedCertSha256: String,
        val downloadedCertSha256: String
    ) : ApkVerifyStatus()
    data class InvalidApk(val reason: String) : ApkVerifyStatus()
}

object ApkInstaller {

    fun canRequestPackageInstalls(context: Context): Boolean {
        return runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(true)
    }

    fun buildUnknownSourcesSettingsIntent(context: Context): Intent {
        return Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}")
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    fun buildInstallApkIntent(context: Context, apkFile: File): Intent {
        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile
        )
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    fun getInstalledSigningCerts(context: Context): Set<String> {
        val pm = context.packageManager
        val flags = PackageManager.GET_SIGNING_CERTIFICATES or @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        val pkgInfo = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(flags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, flags)
            }
        }.getOrNull()
        return extractSigningCertSha256(pkgInfo)
    }

    fun verifyDownloadedApk(context: Context, apkFile: File): ApkVerifyStatus {
        if (!apkFile.isFile || apkFile.length() <= 0L) {
            return ApkVerifyStatus.InvalidApk("安装包文件不存在或为空")
        }
        val pm = context.packageManager
        val flags = PackageManager.GET_SIGNING_CERTIFICATES or @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        val archiveInfo = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    PackageManager.PackageInfoFlags.of(flags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageArchiveInfo(apkFile.absolutePath, flags)
            }
        }.getOrNull() ?: return ApkVerifyStatus.InvalidApk("系统无法解析该 APK 安装包")

        if (archiveInfo.packageName != context.packageName) {
            return ApkVerifyStatus.InvalidApk("安装包包名不匹配（${archiveInfo.packageName}）")
        }

        val installedCerts = getInstalledSigningCerts(context)
        val archiveCerts = extractSigningCertSha256(archiveInfo)
        return compareSigningCertificates(installedCerts, archiveCerts)
    }

    fun compareSigningCertificates(
        installedCerts: Set<String>,
        archiveCerts: Set<String>
    ): ApkVerifyStatus {
        val normInstalled = installedCerts.map { it.trim().lowercase(Locale.US) }.filter { it.isNotEmpty() }.toSet()
        val normArchive = archiveCerts.map { it.trim().lowercase(Locale.US) }.filter { it.isNotEmpty() }.toSet()
        if (normInstalled.isEmpty() || normArchive.isEmpty()) {
            return ApkVerifyStatus.InvalidApk("无法读取 APK 签名证书指纹")
        }
        if (normInstalled.intersect(normArchive).isNotEmpty()) {
            return ApkVerifyStatus.Matched
        }
        return ApkVerifyStatus.SignatureMismatch(
            installedCertSha256 = normInstalled.first(),
            downloadedCertSha256 = normArchive.first()
        )
    }

    fun isCertFingerprintMismatchHint(
        installedCerts: Set<String>,
        manifestCertSha256: String
    ): Boolean {
        val target = manifestCertSha256.trim().lowercase(Locale.US)
        if (!OtaUpdatePolicy.isValidSha256(target)) return false
        val normInstalled = installedCerts.map { it.trim().lowercase(Locale.US) }.filter { it.isNotEmpty() }.toSet()
        if (normInstalled.isEmpty()) return false
        return target !in normInstalled
    }

    fun cleanupStaleCache(
        otaDir: File,
        keepFileName: String? = null,
        maxAgeMillis: Long = 0L,
        nowMillis: Long = System.currentTimeMillis()
    ) {
        if (!otaDir.isDirectory) return
        otaDir.listFiles()?.forEach { child ->
            if (keepFileName != null && child.name == keepFileName) return@forEach
            val isPart = child.name.endsWith(".part")
            if (!isPart && maxAgeMillis > 0L && (nowMillis - child.lastModified()) < maxAgeMillis) {
                return@forEach
            }
            runCatching { child.delete() }
        }
    }

    internal fun hashRawSignatures(
        primary: List<ByteArray>,
        legacyFallback: List<ByteArray>
    ): Set<String> {
        val chosen = if (primary.isNotEmpty()) primary else legacyFallback
        if (chosen.isEmpty()) return emptySet()
        val digest = MessageDigest.getInstance("SHA-256")
        return chosen.mapNotNull { bytes ->
            runCatching {
                digest.reset()
                digest.digest(bytes).joinToString("") { "%02x".format(Locale.US, it) }
            }.getOrNull()
        }.toSet()
    }

    private fun extractSigningCertSha256(pkgInfo: PackageInfo?): Set<String> {
        if (pkgInfo == null) return emptySet()
        val signingInfo = pkgInfo.signingInfo
        val primarySigs = if (signingInfo != null) {
            val chosen = if (signingInfo.hasMultipleSigners()) {
                signingInfo.apkContentsSigners
            } else {
                signingInfo.signingCertificateHistory ?: signingInfo.apkContentsSigners
            }
            chosen?.map { it.toByteArray() }.orEmpty()
        } else {
            emptyList()
        }
        @Suppress("DEPRECATION")
        val legacySigs = pkgInfo.signatures?.map { it.toByteArray() }.orEmpty()
        return hashRawSignatures(primary = primarySigs, legacyFallback = legacySigs)
    }
}
