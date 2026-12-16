package io.github.lkyauto.lynkco.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.util.Locale

class ProtocolCryptoAndSignerTest {

    @Test
    fun cryptoPrimitivesMatchRfcAndPythonVectors() {
        assertEquals("mZFLkyvTelC5g8XnyQrpOw==", ProtocolCrypto.md5Base64("{}"))
        assertEquals(
            "36364ed71df21e32b9ee8499f66bcccd5945ee572d4c1757a9a1cc362632948b",
            ProtocolCrypto.sha256Hex("bearerRT-PARITY-中文")
        )
        assertEquals("", ProtocolCrypto.sha256Hex(""))
        val rfc4231Bytes = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
            .chunked(2)
            .map { it.toInt(16).toByte() }
            .toByteArray()
        assertEquals(
            java.util.Base64.getEncoder().encodeToString(rfc4231Bytes),
            ProtocolCrypto.hmacSha256Base64("Jefe", "what do ya want for nothing?")
        )
        assertTrue(
            Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
                .matches(ProtocolCrypto.randomUuidV4())
        )
        assertTrue(Regex("^[0-9a-f]{16}$").matches(ProtocolCrypto.randomDeviceId16()))
    }

    @Test
    fun gatewaySignerMatchesPythonAndIosGoldenVectorsByteForByte() {
        val dateStr = "Tue, 15 Dec 2026 13:05:09 GMT"
        val nonce = "11111111-2222-4333-8444-555555555555"
        val ts = "1797339909000"
        val appKey = "203999999"
        val appSecret = "SyntheticTestSecretKey32Chars123"
        val token = "bearerTEST-PARITY-TOKEN-001"
        val devId = "dev-parity-001"

        val sigGet = GatewaySigner.buildIosSignature(
            method = "GET",
            path = "/up/api/v1/user/sign/day/info",
            appKey = appKey,
            appSecret = appSecret,
            token = token,
            query = linkedMapOf("z" to "1", "a" to "hello", "empty" to ""),
            nonce = nonce,
            timestamp = ts,
            dateStr = dateStr
        )
        assertEquals("vbhKFMI/v4tAe1O4ytWpUEKIR+u0tohm3IiKRZwtH7c=", sigGet["x-ca-signature"])
        assertFalse(sigGet.containsKey("content-md5"))

        val sigPostEmpty = GatewaySigner.buildIosSignature(
            method = "POST",
            path = "/up/api/v1/user/sign/upgrade",
            appKey = appKey,
            appSecret = appSecret,
            token = token,
            body = "{}".toByteArray(Charsets.UTF_8),
            nonce = nonce,
            timestamp = ts,
            dateStr = dateStr
        )
        assertEquals("mZFLkyvTelC5g8XnyQrpOw==", sigPostEmpty["content-md5"])
        assertEquals("qJUgRODLnKMAGV4rIl2jbNBLPWIV2unMrMBPepczbOg=", sigPostEmpty["x-ca-signature"])

        val utf8Body = """{"businessNo":"123","eventData":{"firstClassification":"文章","secondClassification":""}}"""
            .toByteArray(Charsets.UTF_8)
        val sigPostUtf8 = GatewaySigner.buildIosSignature(
            method = "POST",
            path = "/app/v1/task/shareReporting",
            appKey = appKey,
            appSecret = appSecret,
            token = token,
            query = mapOf("shareCode" to "SC_9988"),
            body = utf8Body,
            nonce = nonce,
            timestamp = ts,
            dateStr = dateStr
        )
        assertEquals("7rSm4t1QQ4CmjzqS4dGaNA==", sigPostUtf8["content-md5"])
        assertEquals("S2TmoXzuP+GKN9pB8p+//r6K/KUNWgdoE8aEnojykCo=", sigPostUtf8["x-ca-signature"])

        val sigNativeGeetest = GatewaySigner.buildNativeSignature(
            method = "GET",
            path = "/auth/v1/security/config",
            appKey = appKey,
            appSecret = appSecret,
            query = mapOf("type" to "GEE_TEST_V4"),
            accept = "application/json; charset=utf-8",
            contentType = "application/x-www-form-urlencoded; charset=utf-8",
            signatureHeadersOrder = "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
            extraCaHeaders = mapOf("x-ca-appcode" to "SYNTHETIC_LOGIN_CODE"),
            nonce = nonce,
            timestamp = ts,
            dateStr = dateStr
        )
        assertEquals("ugxc3JeKetUCRBfjVGYBP0AOwrn3fYNvi4BOkX0VaWg=", sigNativeGeetest["x-ca-signature"])

        assertEquals(
            """{"osVersion":"27.0.1","platform":"ios","os":"iOS","brand":"Apple","model":"iPhone 15 Pro","appVersion":"4.2.8","isUsingVpn":"false","isSetProxy":"false","isJailbreak":"false","isCharging":"4","battery":"95","networkType":"NETWORK_5G","screenResolution":"1179 * 2556","channel":"ios%E5%AE%98%E6%96%B9","geelyDeviceId":"dev-parity-001","deviceUUID":"dev-parity-001","deviceToken":""}""",
            GatewaySigner.buildIosSecurityInfo(deviceId = devId)
        )
        assertEquals("bearerabc123", GatewaySigner.normalizeBearerToken("abc123"))
        assertEquals("bearerabc123", GatewaySigner.normalizeBearerToken("bearerabc123"))
    }

    @Test
    fun rfc1123DateFormatterIgnoresChineseSystemLocale() {
        val prev = Locale.getDefault()
        try {
            Locale.setDefault(Locale.SIMPLIFIED_CHINESE)
            val fixed = Instant.parse("2026-12-15T13:05:09Z")
            assertEquals("Tue, 15 Dec 2026 13:05:09 GMT", GatewaySigner.formatGmtDate(fixed))
        } finally {
            Locale.setDefault(prev)
        }
    }
}
