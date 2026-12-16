package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.Deflater

class KeyVaultExtractorTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        SecretMasker.clear()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
        SecretMasker.clear()
    }

    private fun buildSyntheticKeyVaultSo(tableOffset: Int = KeyVaultExtractor.KEYVAULT_TABLE_OFFSET): ByteArray {
        val totalSize = maxOf(0x4000, tableOffset + 4 * KeyVaultExtractor.KEYVAULT_ENTRY_SIZE + 64)
        val buf = ByteArray(totalSize) { 0xAA.toByte() }
        val bb = ByteBuffer.wrap(buf).order(ByteOrder.LITTLE_ENDIAN)
        val records = listOf(
            Triple("LYNK_PROD", "203900001", "SyntheticProdSecretKey32Chars001"),
            Triple("LYNK_UAT", "203900002", "SyntheticUatSecretKey32Chars0002"),
            Triple("LYNK_DEV", "203900003", "SyntheticDevSecretKey32Chars0003"),
            Triple("LYNK_QA", "203900004", "SyntheticQaSecretKey32Chars00004")
        )
        for (i in 0 until 4) {
            val (code, key, secret) = records[i]
            val e = tableOffset + i * KeyVaultExtractor.KEYVAULT_ENTRY_SIZE
            bb.putInt(e, i + 1)
            bb.putInt(e + 0x1c, code.length)
            bb.putInt(e + 0x34, key.length)
            bb.putInt(e + 0x78, secret.length)

            for (j in code.indices) {
                val mask = (0x31 + i * 7 + j) and 0xff
                buf[e + 0x0f + j] = mask.toByte()
                buf[e + 0x04 + j] = (code[j].code xor mask).toByte()
            }
            for (j in key.indices) {
                val mask = (0x53 + i * 5 + j) and 0xff
                buf[e + 0x29 + j] = mask.toByte()
                buf[e + 0x20 + j] = (key[j].code xor mask).toByte()
            }
            for (j in secret.indices) {
                val mask = (0x71 + i * 11 + j) and 0xff
                buf[e + 0x58 + j] = mask.toByte()
                buf[e + 0x38 + j] = (secret[j].code xor mask).toByte()
            }
        }
        bb.putInt(tableOffset + 4 * KeyVaultExtractor.KEYVAULT_ENTRY_SIZE, 4)
        return buf
    }

    private fun deflateRaw(input: ByteArray): ByteArray {
        val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
        deflater.setInput(input)
        deflater.finish()
        val out = ByteArrayOutputStream()
        val tmp = ByteArray(4096)
        while (!deflater.finished()) {
            val n = deflater.deflate(tmp)
            if (n > 0) out.write(tmp, 0, n)
        }
        deflater.end()
        return out.toByteArray()
    }

    private fun buildSyntheticZip(entries: List<Triple<String, ByteArray, Boolean>>): ByteArray {
        val localOut = ByteArrayOutputStream()
        val cdOut = ByteArrayOutputStream()
        var offset = 0

        for ((name, rawData, compress) in entries) {
            val nameBytes = name.toByteArray(Charsets.UTF_8)
            val method = if (compress) 8 else 0
            val payload = if (compress) deflateRaw(rawData) else rawData

            val lfh = ByteBuffer.allocate(30 + nameBytes.size).order(ByteOrder.LITTLE_ENDIAN)
            lfh.putInt(0x04034b50)
            lfh.putShort(20)
            lfh.putShort(0)
            lfh.putShort(method.toShort())
            lfh.putShort(0)
            lfh.putShort(0)
            lfh.putInt(0)
            lfh.putInt(payload.size)
            lfh.putInt(rawData.size)
            lfh.putShort(nameBytes.size.toShort())
            lfh.putShort(0)
            lfh.put(nameBytes)
            val lfhBytes = lfh.array()
            localOut.write(lfhBytes)
            localOut.write(payload)

            val cd = ByteBuffer.allocate(46 + nameBytes.size).order(ByteOrder.LITTLE_ENDIAN)
            cd.putInt(0x02014b50)
            cd.putShort(20)
            cd.putShort(20)
            cd.putShort(0)
            cd.putShort(method.toShort())
            cd.putShort(0)
            cd.putShort(0)
            cd.putInt(0)
            cd.putInt(payload.size)
            cd.putInt(rawData.size)
            cd.putShort(nameBytes.size.toShort())
            cd.putShort(0)
            cd.putShort(0)
            cd.putShort(0)
            cd.putShort(0)
            cd.putInt(0)
            cd.putInt(offset)
            cd.put(nameBytes)
            cdOut.write(cd.array())

            offset += lfhBytes.size + payload.size
        }

        val cdBytes = cdOut.toByteArray()
        val eocd = ByteBuffer.allocate(22).order(ByteOrder.LITTLE_ENDIAN)
        eocd.putInt(0x06054b50)
        eocd.putShort(0)
        eocd.putShort(0)
        eocd.putShort(entries.size.toShort())
        eocd.putShort(entries.size.toShort())
        eocd.putInt(cdBytes.size)
        eocd.putInt(offset)
        eocd.putShort(0)

        val full = ByteArrayOutputStream()
        full.write(localOut.toByteArray())
        full.write(cdBytes)
        full.write(eocd.array())
        return full.toByteArray()
    }

    @Test
    fun extractKeyVaultFromSoSupportsFixedAndShiftedOffsets() {
        val extractor = KeyVaultExtractor(OkHttpClient())

        val fixed = buildSyntheticKeyVaultSo(KeyVaultExtractor.KEYVAULT_TABLE_OFFSET)
        val res1 = extractor.extractKeyVaultFromSo(fixed)
        assertEquals("203900001", res1.nativeAppKey)
        assertEquals("SyntheticProdSecretKey32Chars001", res1.nativeAppSecret)
        assertEquals(KeyVaultExtractor.KEYVAULT_TABLE_OFFSET, res1.matchedOffset)

        val shifted = buildSyntheticKeyVaultSo(0x2240)
        val res2 = extractor.extractKeyVaultFromSo(shifted)
        assertEquals("203900001", res2.nativeAppKey)
        assertEquals("SyntheticProdSecretKey32Chars001", res2.nativeAppSecret)
        assertEquals(0x2240, res2.matchedOffset)

        val filtered = extractor.extractKeyVaultFromSo(shifted, wantedCode = "LYNK_DEV")
        assertEquals("203900003", filtered.nativeAppKey)
        assertEquals("SyntheticDevSecretKey32Chars0003", filtered.nativeAppSecret)
    }

    @Test
    fun tier1LocalApkZipSucceedsWithZeroNetworkCalls() = runTest {
        val soBytes = buildSyntheticKeyVaultSo()
        val fakeApkBytes = buildSyntheticZip(
            listOf(
                Triple("AndroidManifest.xml", "manifest".toByteArray(), false),
                Triple(KeyVaultExtractor.KEYVAULT_ENTRY_PATH, soBytes, true)
            )
        )
        val apkFile = File(tempFolder.root, "base.apk").apply { writeBytes(fakeApkBytes) }

        val extractor = KeyVaultExtractor(
            client = OkHttpClient(),
            versionInfoUrl = server.url("/app/newest/info").toString(),
            apkCdnPrefix = server.url("/android/lynkco-64-v").toString(),
            localAppLocator = {
                LocalApkPaths(
                    nativeLibraryDir = File(tempFolder.root, "nonexistent_lib").absolutePath,
                    apkPaths = listOf(apkFile.absolutePath),
                    versionName = "4.3.5"
                )
            },
            sleepFn = {}
        )

        val result = extractor.fetchAppSecrets()
        assertEquals("local_apk", result.source)
        assertEquals("203900001", result.nativeAppKey)
        assertEquals("SyntheticProdSecretKey32Chars001", result.nativeAppSecret)
        assertEquals(0L, result.downloadedBytes)
        assertEquals("4.3.5", result.apkVersion)
        assertEquals(0, server.requestCount)
        assertEquals("***", SecretMasker.redact("SyntheticProdSecretKey32Chars001"))
    }

    @Test
    fun tier1FailureFallsBackToTier2CdnRangeSliceAndRegistersSecret() = runTest {
        val soBytes = buildSyntheticKeyVaultSo()
        val bigDummy = ByteArray(120_000) { (it and 0xff).toByte() }
        val apkBytes = buildSyntheticZip(
            listOf(
                Triple("assets/dummy_blob.bin", bigDummy, false),
                Triple(KeyVaultExtractor.KEYVAULT_ENTRY_PATH, soBytes, true),
                Triple("META-INF/MANIFEST.MF", "Manifest-Version: 1.0\n".toByteArray(), false)
            )
        )

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                if (path == "/app/newest/info") {
                    return MockResponse()
                        .setResponseCode(200)
                        .setBody("""{"code":"success","data":{"androidNewestVersion":"4.3.9"}}""")
                }
                if (path == "/android/lynkco-64-v4.3.9.apk") {
                    val range = request.getHeader("Range").orEmpty()
                    val m = Regex("""bytes=(\d+)-(\d+)""").find(range)
                        ?: return MockResponse().setResponseCode(400)
                    val start = m.groupValues[1].toInt()
                    val end = minOf(m.groupValues[2].toInt(), apkBytes.size - 1)
                    val slice = apkBytes.copyOfRange(start, end + 1)
                    return MockResponse()
                        .setResponseCode(206)
                        .addHeader("Content-Range", "bytes $start-$end/${apkBytes.size}")
                        .setBody(Buffer().write(slice))
                }
                return MockResponse().setResponseCode(404)
            }
        }

        val extractor = KeyVaultExtractor(
            client = OkHttpClient(),
            versionInfoUrl = server.url("/app/newest/info").toString(),
            apkCdnPrefix = server.url("/android/lynkco-64-v").toString(),
            localAppLocator = {
                LocalApkPaths(
                    nativeLibraryDir = File(tempFolder.root, "missing").absolutePath,
                    apkPaths = listOf(File(tempFolder.root, "missing.apk").absolutePath)
                )
            },
            sleepFn = {}
        )

        val result = extractor.fetchAppSecrets()
        assertEquals("cdn_range", result.source)
        assertEquals("4.3.9", result.apkVersion)
        assertEquals("203900001", result.nativeAppKey)
        assertEquals("SyntheticProdSecretKey32Chars001", result.nativeAppSecret)
        assertTrue("Expected Range slice smaller than full APK: ${result.downloadedBytes} vs ${apkBytes.size}", result.downloadedBytes < apkBytes.size)
        assertEquals("***", SecretMasker.redact("SyntheticProdSecretKey32Chars001"))
    }

    @Test
    fun rangeRequestRejectsNonZipPayloadCleanly() = runTest {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return MockResponse()
                    .setResponseCode(206)
                    .addHeader("Content-Range", "bytes 0-3/100")
                    .setBody("HTML")
            }
        }
        val extractor = KeyVaultExtractor(
            client = OkHttpClient(),
            versionInfoUrl = server.url("/app/newest/info").toString(),
            apkCdnPrefix = server.url("/android/lynkco-64-v").toString(),
            localAppLocator = null,
            sleepFn = {}
        )
        try {
            extractor.fetchZipEntryByRange(server.url("/fake.apk").toString(), retries = 0)
            fail("Expected invalid ZIP error")
        } catch (e: IllegalStateException) {
            assertTrue(e.message.orEmpty().contains("APK/ZIP"))
        }
    }
}
