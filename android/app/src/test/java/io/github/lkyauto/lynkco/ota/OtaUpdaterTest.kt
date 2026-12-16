package io.github.lkyauto.lynkco.ota

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.CURRENT_LEGAL_CONSENT_VERSION
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class OtaUpdaterTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
    }

    private fun testHttpClient(): OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .build()

    private fun sha256Bytes(data: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }

    @Test
    fun policyEvaluatesVersionMinSdkThrottleAndDismissal() {
        val validSha = "a".repeat(64)
        val manifest = OtaManifest(
            schemaVersion = 1,
            versionCode = 6,
            versionName = "1.1.0",
            minSdk = 29,
            apkFile = "lynkco-shizuku-auto-v1.1.0-arm64.apk",
            sha256 = validSha,
            bytes = 1024L,
            mirrors = listOf(OtaMirrorEntry("cnb", "CNB", "cn", "https://cnb.cool/example.apk"))
        )

        assertTrue(OtaUpdatePolicy.isUpdateAvailable(manifest, currentVersionCode = 5, deviceSdkInt = 35))
        assertFalse(OtaUpdatePolicy.isUpdateAvailable(manifest, currentVersionCode = 6, deviceSdkInt = 35))
        assertFalse(OtaUpdatePolicy.isUpdateAvailable(manifest, currentVersionCode = 5, deviceSdkInt = 28))
        assertFalse(
            OtaUpdatePolicy.isUpdateAvailable(
                manifest.copy(sha256 = "not-a-sha"),
                currentVersionCode = 5,
                deviceSdkInt = 35
            )
        )

        assertTrue(OtaUpdatePolicy.shouldShowDashboardBanner(manifest, 5, 35, dismissedVersionCode = 0))
        assertFalse(OtaUpdatePolicy.shouldShowDashboardBanner(manifest, 5, 35, dismissedVersionCode = 6))
        assertTrue(OtaUpdatePolicy.shouldShowDashboardBanner(manifest.copy(versionCode = 7), 5, 35, dismissedVersionCode = 6))

        val now = 1_800_000_000_000L
        assertFalse(OtaUpdatePolicy.shouldAutoCheck(AppConfig(onboardingCompleted = false), now))
        assertFalse(
            OtaUpdatePolicy.shouldAutoCheck(
                AppConfig(onboardingCompleted = true, legalConsentVersion = 0),
                now
            )
        )
        assertTrue(
            OtaUpdatePolicy.shouldAutoCheck(
                AppConfig(
                    onboardingCompleted = true,
                    legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION,
                    lastOtaCheckAtMillis = 0L
                ),
                now
            )
        )
        assertFalse(
            OtaUpdatePolicy.shouldAutoCheck(
                AppConfig(
                    onboardingCompleted = true,
                    legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION,
                    lastOtaCheckAtMillis = now - 60_000L
                ),
                now
            )
        )
        assertTrue(
            OtaUpdatePolicy.shouldAutoCheck(
                AppConfig(
                    onboardingCompleted = true,
                    legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION,
                    lastOtaCheckAtMillis = now - OtaUpdatePolicy.AUTO_CHECK_INTERVAL_MS - 1L
                ),
                now
            )
        )

        assertEquals(
            "lynkco-v1.1.0.apk",
            OtaUpdatePolicy.sanitizeApkFileName("../../evil/lynkco-v1.1.0.apk", "1.1.0")
        )
        assertFalse(OtaMirrorRegistry.isAllowedUrl("http://evil.example/a.apk", allowInsecureForTest = false))
        assertTrue(OtaMirrorRegistry.isAllowedUrl("https://cnb.cool/a.apk", allowInsecureForTest = false))
    }

    @Test
    fun fetchManifestFallsBackAcrossHtmlAndErrorMirrors() = runTest {
        val validSha = "0123456789abcdef".repeat(4)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when (request.path) {
                    "/m1/update-manifest.json" -> MockResponse()
                        .setResponseCode(200)
                        .addHeader("Content-Type", "text/html; charset=utf-8")
                        .setBody("<html><body>Login required</body></html>")
                    "/m2/update-manifest.json" -> MockResponse()
                        .setResponseCode(502)
                        .setBody("Bad Gateway")
                    "/m3/update-manifest.json" -> MockResponse()
                        .setResponseCode(200)
                        .addHeader("Content-Type", "application/json")
                        .setBody(
                            """
                            {
                              "schemaVersion": 1,
                              "versionCode": 6,
                              "versionName": "1.1.0",
                              "minSdk": 29,
                              "releaseNotes": "新增双模式与 OTA",
                              "apkFile": "lynkco-shizuku-auto-v1.1.0-arm64.apk",
                              "sha256": "$validSha",
                              "bytes": 17000000,
                              "mirrors": [
                                {"id": "cnb", "name": "CNB", "region": "cn", "url": "https://cnb.cool/demo.apk"}
                              ]
                            }
                            """.trimIndent()
                        )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val base = server.url("").toString().trimEnd('/')
        val client = OtaUpdateClient(
            httpClient = testHttpClient(),
            manifestMirrors = listOf(
                OtaMirrorEntry("m1", "HTML Mirror", "cn", "$base/m1/update-manifest.json"),
                OtaMirrorEntry("m2", "502 Mirror", "cn", "$base/m2/update-manifest.json"),
                OtaMirrorEntry("m3", "Good Mirror", "global", "$base/m3/update-manifest.json")
            ),
            allowInsecureForTest = true
        )

        val res = client.fetchManifest()
        assertEquals("m3", res.sourceMirror.id)
        assertEquals(6, res.manifest.versionCode)
        assertEquals("1.1.0", res.manifest.versionName)
        assertEquals(validSha, res.manifest.sha256)
    }

    @Test
    fun downloadVerifiedApkFallsBackOnTamperedHashAndHtmlThenReusesVerifiedCache() = runTest {
        val goodBytes = "PK\u0003\u0004synthetic-apk-payload-0123456789".repeat(64).toByteArray(Charsets.UTF_8)
        val badBytes = "PK\u0003\u0004corrupted-apk-payload-0000000000".repeat(64).toByteArray(Charsets.UTF_8)
        val expectedSha = sha256Bytes(goodBytes)
        val goodHits = AtomicInteger(0)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when (request.path) {
                    "/apk-html" -> MockResponse()
                        .setResponseCode(200)
                        .addHeader("Content-Type", "text/html")
                        .setBody("<html>login page</html>")
                    "/apk-tampered" -> MockResponse()
                        .setResponseCode(200)
                        .addHeader("Content-Type", "application/vnd.android.package-archive")
                        .setBody(Buffer().write(badBytes))
                    "/apk-good" -> {
                        goodHits.incrementAndGet()
                        MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "application/vnd.android.package-archive")
                            .setBody(Buffer().write(goodBytes))
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val base = server.url("").toString().trimEnd('/')
        val manifest = OtaManifest(
            schemaVersion = 1,
            versionCode = 6,
            versionName = "1.1.0",
            apkFile = "lynkco-shizuku-auto-v1.1.0-arm64.apk",
            sha256 = expectedSha,
            bytes = goodBytes.size.toLong(),
            mirrors = listOf(
                OtaMirrorEntry("html", "HTML Redirect", "cn", "$base/apk-html"),
                OtaMirrorEntry("bad", "Tampered Mirror", "cn", "$base/apk-tampered"),
                OtaMirrorEntry("good", "Verified Mirror", "global", "$base/apk-good")
            )
        )

        val otaDir = File(tempFolder.root, "ota")
        val progressStages = mutableListOf<String>()
        val client = OtaUpdateClient(
            httpClient = testHttpClient(),
            allowInsecureForTest = true
        )

        val first = client.downloadVerifiedApk(manifest, otaDir) { progressStages += it.stage }
        assertFalse(first.reusedCache)
        assertEquals("good", first.sourceMirror.id)
        assertEquals(expectedSha, first.sha256)
        assertEquals(goodBytes.size.toLong(), first.bytes)
        assertTrue(first.apkFile.exists())
        assertEquals(0, otaDir.listFiles()?.count { it.name.endsWith(".part") } ?: 0)
        assertTrue(progressStages.isNotEmpty())
        assertEquals(1, goodHits.get())

        // Second call with identical manifest reuses verified cached APK without hitting network
        val second = client.downloadVerifiedApk(manifest, otaDir)
        assertTrue(second.reusedCache)
        assertEquals(first.apkFile.absolutePath, second.apkFile.absolutePath)
        assertEquals(1, goodHits.get())
    }

    @Test
    fun apkInstallerComparesSigningCertificatesAndCleansStaleCache() {
        val certA = "9770133efb966225605ee1e4f6f17b8c6a1ca9cfac6b2a2f0bf444d71cc17da1"
        val certB = "1111111111111111111111111111111111111111111111111111111111111111"

        assertEquals(ApkVerifyStatus.Matched, ApkInstaller.compareSigningCertificates(setOf(certA), setOf(certA.uppercase())))
        val mismatch = ApkInstaller.compareSigningCertificates(setOf(certB), setOf(certA))
        assertTrue(mismatch is ApkVerifyStatus.SignatureMismatch)
        assertTrue(ApkInstaller.isCertFingerprintMismatchHint(setOf(certB), certA))
        assertFalse(ApkInstaller.isCertFingerprintMismatchHint(setOf(certA), certA))
        assertFalse(ApkInstaller.isCertFingerprintMismatchHint(setOf(certA), ""))

        val otaDir = File(tempFolder.root, "ota_clean").apply { mkdirs() }
        val staleApk = File(otaDir, "old.apk").apply { writeText("old") }
        val stalePart = File(otaDir, "new.apk.part").apply { writeText("part") }
        val keepApk = File(otaDir, "keep.apk").apply { writeText("keep") }

        ApkInstaller.cleanupStaleCache(otaDir, keepFileName = "keep.apk")
        assertFalse(staleApk.exists())
        assertFalse(stalePart.exists())
        assertTrue(keepApk.exists())
    }

    @Test
    fun legacySignatureFallbackAndAgeAwareCacheCleanupWorkCorrectly() {
        val rawCert = "synthetic-x509-cert-bytes".toByteArray(Charsets.UTF_8)
        val expected = sha256Bytes(rawCert)
        val fromFallback = ApkInstaller.hashRawSignatures(
            primary = emptyList(),
            legacyFallback = listOf(rawCert)
        )
        assertEquals(setOf(expected), fromFallback)

        // Default HTTP client must forbid HTTPS -> HTTP downgrade redirects
        assertFalse(OtaUpdateClient.defaultHttpClient().followSslRedirects)

        // Age-aware cleanup keeps fresh APK across Android 11+ unknown-sources process restart
        val otaDir = File(tempFolder.root, "ota_age").apply { mkdirs() }
        val freshApk = File(otaDir, "fresh.apk").apply { writeText("fresh") }
        val oldApk = File(otaDir, "old.apk").apply {
            writeText("old")
            setLastModified(System.currentTimeMillis() - 48L * 60L * 60L * 1000L)
        }
        val stalePart = File(otaDir, "broken.apk.part").apply { writeText("part") }

        ApkInstaller.cleanupStaleCache(otaDir, maxAgeMillis = 24L * 60L * 60L * 1000L)
        assertTrue("Fresh APK must survive process restart", freshApk.exists())
        assertFalse("Old APK must be pruned", oldApk.exists())
        assertFalse("Partial .part file must always be removed", stalePart.exists())
    }

    @Test
    fun downloadVerifiedApkCancelsBlockedOkHttpCallPromptlyAndDeletesPartFile() = runBlocking {
        val largeBody = ByteArray(512 * 1024) { 0x41 }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return MockResponse()
                    .setResponseCode(200)
                    .addHeader("Content-Type", "application/vnd.android.package-archive")
                    .setBody(Buffer().write(largeBody))
                    .throttleBody(1024, 5, TimeUnit.SECONDS)
            }
        }

        val base = server.url("").toString().trimEnd('/')
        val manifest = OtaManifest(
            schemaVersion = 1,
            versionCode = 6,
            versionName = "1.1.0",
            apkFile = "slow.apk",
            sha256 = sha256Bytes(largeBody),
            bytes = largeBody.size.toLong(),
            mirrors = listOf(OtaMirrorEntry("slow", "Slow Mirror", "cn", "$base/slow.apk"))
        )

        val otaDir = File(tempFolder.root, "ota_cancel")
        val client = OtaUpdateClient(
            httpClient = OkHttpClient.Builder()
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(30, TimeUnit.SECONDS)
                .build(),
            allowInsecureForTest = true
        )

        val startMs = System.currentTimeMillis()
        val job = launch {
            client.downloadVerifiedApk(manifest, otaDir)
        }
        delay(200)
        job.cancel()
        job.join()
        val elapsedMs = System.currentTimeMillis() - startMs

        assertTrue("Cancel must abort OkHttp call promptly, took ${elapsedMs}ms", elapsedMs < 3_000L)
        assertEquals(0, otaDir.listFiles()?.count { it.name.endsWith(".part") } ?: 0)
    }
}
