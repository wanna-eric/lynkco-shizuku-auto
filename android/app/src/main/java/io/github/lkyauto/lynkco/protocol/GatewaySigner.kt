package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.state.LynkCoClock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

object GatewaySigner {
    const val BASE_URL = "https://app-api-gw-toc.lynkco.com"
    const val NATIVE_BASE_URL = "https://app-services.lynkco.com.cn"
    const val NATIVE_APP_UA = "CA_iOS_SDK_2.0"

    const val APP_VERSION = "4.2.8"
    const val APP_BUILD = "40208072"
    const val IOS_DEVICE_NAME = "iPhone"
    const val IOS_DEVICE_MODEL = "iPhone 15 Pro"
    const val IOS_OS_VERSION = "27.0.1"
    const val IOS_SIGNATURE_HEADERS =
        "X-Ca-Key,X-Ca-Nonce,X-Ca-Signature-Method,X-Ca-Timestamp,X-Ca-Version,token"

    private val GMT_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US)
            .withZone(ZoneOffset.UTC)

    private val LOCAL_DATETIME_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss", Locale.US)
            .withZone(LynkCoClock.CHINA_ZONE)

    fun formatGmtDate(instant: Instant = Instant.now()): String = GMT_FORMATTER.format(instant)

    fun formatLocalDateTime(instant: Instant = Instant.now()): String =
        LOCAL_DATETIME_FORMATTER.format(instant)

    fun normalizeBearerToken(token: String?): String {
        val cleaned = token?.trim().orEmpty()
        if (cleaned.isEmpty()) return ""
        return if (cleaned.lowercase(Locale.US).startsWith("bearer")) cleaned else "bearer$cleaned"
    }

    fun buildSortedRawQuery(query: Map<String, String?>?): String {
        if (query.isNullOrEmpty()) return ""
        return query.keys
            .sorted()
            .mapNotNull { k ->
                val v = query[k]
                if (!v.isNullOrEmpty()) "$k=$v" else null
            }
            .joinToString("&")
    }

    fun buildRequestUrl(baseUrl: String, path: String, query: Map<String, String?>? = null): String {
        val url = "$baseUrl$path"
        if (query.isNullOrEmpty()) return url
        val parts = query.entries.mapNotNull { (k, v) ->
            if (v != null) "${encodeQueryPart(k)}=${encodeQueryPart(v)}" else null
        }
        if (parts.isEmpty()) return url
        return if (url.contains('?')) "$url&${parts.joinToString("&")}" else "$url?${parts.joinToString("&")}"
    }

    fun buildNativeAppHeaders(
        deviceId: String = "",
        token: String = "",
        accountId: String = "",
        extra: Map<String, String> = emptyMap()
    ): Map<String, String> {
        val headers = linkedMapOf(
            "User-Agent" to NATIVE_APP_UA,
            "appVersionCode" to APP_VERSION,
            "appVersionName" to APP_BUILD,
            "publicPlatform" to "iOS",
            "gl_dev_name" to IOS_DEVICE_NAME,
            "gl_dev_model" to IOS_DEVICE_MODEL,
            "gl_dev_brand" to "Apple",
            "gl_dev_platform" to "iOS",
            "gl_os_version" to IOS_OS_VERSION,
            "gl_app_version" to APP_VERSION,
            "gl_app_build" to APP_BUILD,
            "gl_dev_id" to deviceId.trim()
        )
        if (token.isNotEmpty()) {
            headers["svcsid"] = token
        }
        if (accountId.isNotEmpty()) {
            headers["gl_user_id"] = accountId
        }
        if (extra.isNotEmpty()) {
            headers.putAll(extra)
        }
        return headers
    }

    fun buildIosSecurityInfo(
        deviceId: String = "",
        isUsingVpn: Boolean = false,
        isSetProxy: Boolean = false
    ): String {
        val devId = deviceId.trim()
        return buildJsonObject {
            put("osVersion", IOS_OS_VERSION)
            put("platform", "ios")
            put("os", "iOS")
            put("brand", "Apple")
            put("model", IOS_DEVICE_MODEL)
            put("appVersion", APP_VERSION)
            put("isUsingVpn", if (isUsingVpn) "true" else "false")
            put("isSetProxy", if (isSetProxy) "true" else "false")
            put("isJailbreak", "false")
            put("isCharging", "4")
            put("battery", "95")
            put("networkType", "NETWORK_5G")
            put("screenResolution", "1179 * 2556")
            put("channel", "ios%E5%AE%98%E6%96%B9")
            put("geelyDeviceId", devId)
            put("deviceUUID", devId)
            put("deviceToken", "")
        }.toString()
    }

    fun buildNativeSignature(
        method: String,
        path: String,
        appKey: String,
        appSecret: String,
        query: Map<String, String?>? = null,
        accept: String = "application/json; charset=utf-8",
        contentType: String = "application/x-www-form-urlencoded; charset=utf-8",
        signatureHeadersOrder: String = "x-ca-nonce,x-ca-timestamp,x-ca-key",
        body: ByteArray? = null,
        extraCaHeaders: Map<String, String> = emptyMap(),
        signatureHeaderItems: List<Pair<String, String>>? = null,
        nonce: String = "",
        timestamp: String = "",
        dateStr: String = ""
    ): Map<String, String> {
        require(appSecret.isNotBlank()) { "缺少 NATIVE_APP_SECRET，无法生成阿里云 API 网关签名" }
        val resolvedNonce = nonce.ifBlank { ProtocolCrypto.randomUuidV4() }
        val resolvedTimestamp = timestamp.ifBlank { System.currentTimeMillis().toString() }
        val resolvedDate = dateStr.ifBlank { formatGmtDate() }

        val contentMd5 = if (body != null && body.isNotEmpty()) {
            ProtocolCrypto.md5Base64(body)
        } else {
            ""
        }

        val sb = StringBuilder()
        sb.append(method.uppercase(Locale.US)).append('\n')
        sb.append(accept).append('\n')
        sb.append(contentMd5).append('\n')
        sb.append(contentType).append('\n')
        sb.append(resolvedDate).append('\n')

        val resultHeaders = linkedMapOf<String, String>()
        if (signatureHeaderItems != null) {
            for ((headerName, headerVal) in signatureHeaderItems) {
                sb.append(headerName).append(':').append(headerVal).append('\n')
                resultHeaders[headerName] = headerVal
            }
        } else {
            require(appKey.isNotBlank()) { "缺少 NATIVE_APP_KEY，无法生成阿里云 API 网关签名" }
            val caHeaders = linkedMapOf(
                "x-ca-key" to appKey,
                "x-ca-nonce" to resolvedNonce,
                "x-ca-timestamp" to resolvedTimestamp
            )
            caHeaders.putAll(extraCaHeaders)
            for (k in caHeaders.keys.sorted()) {
                sb.append(k).append(':').append(caHeaders[k]).append('\n')
            }
            resultHeaders.putAll(caHeaders)
        }

        sb.append(path)
        val sortedQuery = buildSortedRawQuery(query)
        if (sortedQuery.isNotEmpty()) {
            sb.append('?').append(sortedQuery)
        }

        val signature = ProtocolCrypto.hmacSha256Base64(appSecret, sb.toString())
        resultHeaders["x-ca-signature-headers"] = signatureHeadersOrder
        resultHeaders["x-ca-signature"] = signature
        resultHeaders["date"] = resolvedDate
        resultHeaders["accept"] = accept
        resultHeaders["content-type"] = contentType
        if (contentMd5.isNotEmpty()) {
            resultHeaders["content-md5"] = contentMd5
        }
        return resultHeaders
    }

    fun buildIosSignature(
        method: String,
        path: String,
        appKey: String,
        appSecret: String,
        token: String = "",
        query: Map<String, String?>? = null,
        body: ByteArray? = null,
        accept: String = "application/json",
        contentType: String = "application/json; charset=UTF-8",
        nonce: String = "",
        timestamp: String = "",
        dateStr: String = ""
    ): Map<String, String> {
        require(appKey.isNotBlank()) { "缺少 NATIVE_APP_KEY，无法生成 iOS 网关签名" }
        val resolvedNonce = nonce.ifBlank { ProtocolCrypto.randomUuidV4() }
        val resolvedTimestamp = timestamp.ifBlank { System.currentTimeMillis().toString() }
        val resolvedDate = dateStr.ifBlank { formatGmtDate() }
        return buildNativeSignature(
            method = method,
            path = path,
            appKey = appKey,
            appSecret = appSecret,
            query = query,
            accept = accept,
            contentType = contentType,
            body = body,
            signatureHeadersOrder = IOS_SIGNATURE_HEADERS,
            signatureHeaderItems = listOf(
                "X-Ca-Key" to appKey,
                "X-Ca-Nonce" to resolvedNonce,
                "X-Ca-Signature-Method" to "HmacSHA256",
                "X-Ca-Timestamp" to resolvedTimestamp,
                "X-Ca-Version" to "1",
                "token" to token
            ),
            nonce = resolvedNonce,
            timestamp = resolvedTimestamp,
            dateStr = resolvedDate
        )
    }

    private fun encodeQueryPart(raw: String): String =
        URLEncoder.encode(raw, "UTF-8").replace("+", "%20")
}
