package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

class ProtocolAuthExpiredException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

class ProtocolConfigMissingException(message: String) : RuntimeException(message)

internal class ProtocolHttpStatusException(
    val statusCode: Int,
    message: String
) : IllegalStateException(message)

data class ApiJsonResponse(
    val httpStatus: Int,
    val json: JsonObject,
    val rawText: String = ""
) {
    val codeStr: String
        get() = (json["code"] as? JsonPrimitive)?.contentOrNull.orEmpty()

    val successFlag: Boolean
        get() = (json["success"] as? JsonPrimitive)?.booleanOrNull == true

    val message: String
        get() = (json["message"] as? JsonPrimitive)?.contentOrNull
            ?: (json["msg"] as? JsonPrimitive)?.contentOrNull
            ?: ""

    val dataElement: JsonElement?
        get() = json["data"]?.takeUnless { it is JsonNull }

    fun isBaselineHealthy(): Boolean {
        if (httpStatus !in 200..299) return false
        if (looksLikeAuthFailure()) return false
        if (dataElement == null) return false
        if (codeStr.isNotEmpty() && codeStr != "200" && !codeStr.equals("success", ignoreCase = true)) {
            return false
        }
        if (json.containsKey("success") && !successFlag) {
            return false
        }
        return true
    }

    fun looksLikeAuthFailure(): Boolean {
        if (httpStatus == 401 || httpStatus == 403) return true
        val lowerCode = codeStr.lowercase()
        if (lowerCode == "401" || lowerCode == "403" || lowerCode.contains("unauth") || lowerCode.contains("token")) {
            return true
        }
        val msg = message.lowercase()
        return AUTH_KEYWORDS.any { msg.contains(it) }
    }

    companion object {
        private val AUTH_KEYWORDS = listOf(
            "未登录",
            "登录失效",
            "登录已过期",
            "重新登录",
            "token失效",
            "token过期",
            "invalid token",
            "unauthorized",
            "其他设备",
            "顶下线"
        )
    }
}

data class RefreshTokenResult(
    val token: String,
    val refreshToken: String,
    val expireAt: Long?,
    val refreshExpireAt: Long?,
    val deviceId: String = ""
)

data class GeetestConfigResult(
    val captchaId: String,
    val apiServer: String
)

data class GeetestValidatePayload(
    val lotNumber: String,
    val captchaOutput: String,
    val passToken: String,
    val genTime: String,
    val scene: String = "mobileLoginSendsms"
)

data class ArticleInfo(
    val articleId: String,
    val title: String
)

data class ShareTaskResult(
    val ok: Boolean,
    val via: String,
    val articleId: String,
    val articleTitle: String,
    val detailMessage: String
)

data class ProtocolStatusSnapshot(
    val tokenSource: String,
    val alreadySigned: Boolean,
    val coPoints: String,
    val growthLevel: String,
    val growthValue: String,
    val continueDays: Int?,
    val tasksSummary: List<String>
)

class LynkCoApiClient(
    private val httpClient: OkHttpClient,
    private val secrets: ResolvedProtocolSecrets,
    deviceId: String = "",
    token: String = "",
    private val baseUrl: String = GatewaySigner.BASE_URL,
    private val nativeBaseUrl: String = GatewaySigner.NATIVE_BASE_URL,
    private val retries: Int = 2,
    private val retryDelayMs: Long = 3_000L,
    private val isUsingVpn: Boolean = false,
    private val isSetProxy: Boolean = false,
    private val sleepFn: suspend (Long) -> Unit = { delay(it) },
    private val onWarn: (String) -> Unit = {}
) {
    private val json = Json { ignoreUnknownKeys = true }

    @Volatile
    var deviceId: String = deviceId.trim()
        private set

    @Volatile
    var token: String = GatewaySigner.normalizeBearerToken(token)
        private set

    init {
        SecretMasker.register(this.token, SecretMasker.PROTOCOL_STATE_SCOPE)
        SecretMasker.register(secrets.nativeAppSecret)
        SecretMasker.register(secrets.nativeAppCode)
        SecretMasker.register(secrets.loginAppCode)
    }

    fun setToken(newToken: String) {
        token = GatewaySigner.normalizeBearerToken(newToken)
        SecretMasker.register(token, SecretMasker.PROTOCOL_STATE_SCOPE)
    }

    fun setDeviceId(newDeviceId: String) {
        deviceId = newDeviceId.trim()
    }

    private fun requireAppKey(): String =
        secrets.nativeAppKey.takeIf { it.isNotBlank() }
            ?: throw ProtocolConfigMissingException("未配置签名密钥 nativeAppKey，请先一键提取或手动导入")

    private fun requireAppSecret(): String =
        secrets.nativeAppSecret.takeIf { it.isNotBlank() }
            ?: throw ProtocolConfigMissingException("未配置签名密钥 nativeAppSecret，请先一键提取或手动导入")

    private suspend fun sendJson(
        targetBaseUrl: String,
        method: String,
        path: String,
        query: Map<String, String?>? = null,
        bodyBytes: ByteArray? = null,
        buildHeaders: () -> Map<String, String>,
        expectStatus2xx: Boolean = false,
        label: String = "$method $path"
    ): ApiJsonResponse = withContext(Dispatchers.IO) {
        val url = GatewaySigner.buildRequestUrl(targetBaseUrl, path, query)
        var lastIo: IOException? = null
        val maxAttempts = retries.coerceAtLeast(0)

        for (attempt in 0..maxAttempts) {
            val headers = buildHeaders()
            val reqBuilder = Request.Builder().url(url)
            for ((k, v) in headers) {
                reqBuilder.header(k, v)
            }
            val upper = method.uppercase()
            if (upper == "GET" || upper == "HEAD") {
                reqBuilder.method(upper, null)
            } else {
                val contentType = headers.entries
                    .firstOrNull { it.key.equals("content-type", ignoreCase = true) }
                    ?.value
                    ?: "application/json; charset=UTF-8"
                val bytes = bodyBytes ?: ByteArray(0)
                reqBuilder.method(upper, bytes.toRequestBody(contentType.toMediaType()))
            }

            try {
                httpClient.newCall(reqBuilder.build()).execute().use { resp ->
                    val statusCode = resp.code
                    val text = resp.body?.string().orEmpty()
                    if (expectStatus2xx && statusCode !in 200..299) {
                        throw ProtocolHttpStatusException(statusCode, "[$label] HTTP 状态码异常: $statusCode")
                    }
                    val parsed = runCatching {
                        json.parseToJsonElement(text).jsonObject
                    }.getOrElse {
                        val snippet = SecretMasker.redact(text.take(200))
                        val msg = "[$label] 接口未返回有效 JSON（HTTP $statusCode），响应前200字符: $snippet"
                        if (statusCode !in 200..299) {
                            throw ProtocolHttpStatusException(statusCode, msg)
                        }
                        throw IllegalStateException(msg)
                    }
                    return@withContext ApiJsonResponse(statusCode, parsed, text)
                }
            } catch (io: IOException) {
                lastIo = io
                if (attempt < maxAttempts) {
                    onWarn("请求超时/断连，重试第 ${attempt + 1}/$maxAttempts 次: ${SecretMasker.redact(io.message ?: io.toString())}")
                    if (retryDelayMs > 0L) {
                        sleepFn(retryDelayMs)
                    }
                    continue
                }
                throw io
            }
        }
        throw lastIo ?: IOException("[$label] 网络请求失败")
    }

    private fun parseRefreshPayload(
        resp: ApiJsonResponse,
        fallbackRefreshToken: String,
        isLogin: Boolean = false
    ): RefreshTokenResult {
        val dataObj = resp.json["data"] as? JsonObject
        val code = resp.codeStr
        if (!code.equals("success", ignoreCase = true)) {
            val safeMsg = SecretMasker.redact(resp.message.ifBlank { "code=$code" })
            if (isLogin) {
                throw IllegalStateException("短信登录失败：$safeMsg")
            }
            throw ProtocolAuthExpiredException(
                "refreshToken 续期被拒绝（$safeMsg），可能在其他设备或本机领克官方 App 登录被顶下线，或 RefreshToken 已过期"
            )
        }
        val dto = dataObj?.get("centerTokenDto") as? JsonObject
            ?: if (isLogin) {
                throw IllegalStateException("短信登录响应异常，未找到 centerTokenDto")
            } else {
                throw ProtocolAuthExpiredException("refreshToken 续期响应异常，未找到 centerTokenDto")
            }
        val newToken = dto["token"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (newToken.isEmpty()) {
            if (isLogin) {
                throw IllegalStateException("短信登录响应异常，未找到 centerTokenDto.token")
            }
            throw ProtocolAuthExpiredException("refreshToken 续期响应异常，未找到 centerTokenDto.token")
        }
        val newRt = dto["refreshToken"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
            .ifEmpty { fallbackRefreshToken }
        SecretMasker.register(newToken, SecretMasker.PROTOCOL_STATE_SCOPE)
        SecretMasker.register(newRt, SecretMasker.PROTOCOL_STATE_SCOPE)
        return RefreshTokenResult(
            token = GatewaySigner.normalizeBearerToken(newToken),
            refreshToken = GatewaySigner.normalizeBearerToken(newRt),
            expireAt = dto["expireAt"]?.jsonPrimitive?.longOrNull,
            refreshExpireAt = dto["refreshExpireAt"]?.jsonPrimitive?.longOrNull
        )
    }

    // ------------------------- Auth & Refresh -------------------------

    private fun validateRefreshHttpStatus(label: String, resp: ApiJsonResponse) {
        if (resp.httpStatus >= 500) {
            throw ProtocolHttpStatusException(
                resp.httpStatus,
                "[$label] 网关服务暂时不可用（HTTP ${resp.httpStatus}）"
            )
        }
        if (resp.httpStatus == 401 || resp.httpStatus == 403) {
            val safeMsg = SecretMasker.redact(resp.message.ifBlank { "HTTP ${resp.httpStatus}" })
            throw ProtocolAuthExpiredException("[$label] 鉴权被拒绝（$safeMsg）")
        }
    }

    suspend fun refreshTokenByAppCode(refreshTokenValue: String, devId: String = deviceId): RefreshTokenResult {
        val appCode = secrets.nativeAppCode.takeIf { it.isNotBlank() }
            ?: throw ProtocolConfigMissingException("未配置 nativeAppCode")
        val query = linkedMapOf(
            "refreshToken" to refreshTokenValue,
            "deviceId" to devId,
            "deviceType" to "IOS",
            "appVersion" to GatewaySigner.APP_VERSION
        )
        val resp = try {
            sendJson(
                targetBaseUrl = nativeBaseUrl,
                method = "GET",
                path = EP_REFRESH,
                query = query,
                expectStatus2xx = false,
                label = "AppCode Refresh",
                buildHeaders = {
                    linkedMapOf(
                        "Authorization" to "APPCODE $appCode",
                        "accept" to "application/json",
                        "content-type" to "application/json; charset=UTF-8",
                        "token" to "",
                        "x-ca-version" to "1"
                    ) + GatewaySigner.buildNativeAppHeaders(deviceId = devId)
                }
            )
        } catch (http: ProtocolHttpStatusException) {
            if (http.statusCode == 401 || http.statusCode == 403) {
                throw ProtocolAuthExpiredException("[AppCode Refresh] 鉴权被拒绝（HTTP ${http.statusCode}）", http)
            }
            throw http
        }
        validateRefreshHttpStatus("AppCode Refresh", resp)
        return parseRefreshPayload(resp, refreshTokenValue, isLogin = false)
    }

    suspend fun refreshTokenBySignature(refreshTokenValue: String, devId: String = deviceId): RefreshTokenResult {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val query = linkedMapOf("deviceId" to devId, "refreshToken" to refreshTokenValue)
        val resp = try {
            sendJson(
                targetBaseUrl = nativeBaseUrl,
                method = "GET",
                path = EP_REFRESH,
                query = query,
                expectStatus2xx = false,
                label = "HMAC Refresh",
                buildHeaders = {
                    GatewaySigner.buildIosSignature(
                        method = "GET",
                        path = EP_REFRESH,
                        appKey = appKey,
                        appSecret = appSecret,
                        token = "",
                        query = query
                    ) + mapOf(
                        "ca_version" to "1",
                        "x-requiretoken" to "false",
                        "oauth" to "false"
                    ) + GatewaySigner.buildNativeAppHeaders(deviceId = devId)
                }
            )
        } catch (http: ProtocolHttpStatusException) {
            if (http.statusCode == 401 || http.statusCode == 403) {
                throw ProtocolAuthExpiredException("[HMAC Refresh] 鉴权被拒绝（HTTP ${http.statusCode}）", http)
            }
            throw http
        }
        validateRefreshHttpStatus("HMAC Refresh", resp)
        return parseRefreshPayload(resp, refreshTokenValue, isLogin = false)
    }

    suspend fun refreshToken(refreshTokenValue: String, devId: String = deviceId): RefreshTokenResult {
        var appCodeErr: Throwable? = null
        if (secrets.nativeAppCode.isNotBlank()) {
            try {
                return refreshTokenByAppCode(refreshTokenValue, devId)
            } catch (e: Throwable) {
                appCodeErr = e
                onWarn("AppCode 续期失败，自动回退 HMAC 签名方案: ${SecretMasker.redact(e.message ?: e.toString())}")
            }
        }
        try {
            return refreshTokenBySignature(refreshTokenValue, devId)
        } catch (io: IOException) {
            throw io
        } catch (auth: ProtocolAuthExpiredException) {
            throw auth
        } catch (cfg: ProtocolConfigMissingException) {
            throw cfg
        } catch (e: Throwable) {
            val m2 = SecretMasker.redact(e.message ?: e.toString())
            val detail = if (appCodeErr != null) {
                val m1 = SecretMasker.redact(appCodeErr.message ?: appCodeErr.toString())
                "AppCode: $m1 | HMAC: $m2"
            } else {
                "HMAC: $m2"
            }
            throw IllegalStateException("登录凭据续期遇到网关临时异常（$detail）", e)
        }
    }

    suspend fun getSecurityConfig(devId: String = deviceId.ifBlank { ProtocolCrypto.randomDeviceId16() }): GeetestConfigResult {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val loginAppCode = secrets.loginAppCode.trim()
        val query = mapOf("type" to "GEE_TEST_V4")
        val resp = sendJson(
            targetBaseUrl = nativeBaseUrl,
            method = "GET",
            path = EP_SECURITY_CONFIG,
            query = query,
            expectStatus2xx = true,
            label = "Geetest Config",
            buildHeaders = {
                val sig = if (loginAppCode.isNotEmpty()) {
                    GatewaySigner.buildNativeSignature(
                        method = "GET",
                        path = EP_SECURITY_CONFIG,
                        appKey = appKey,
                        appSecret = appSecret,
                        query = query,
                        accept = "application/json; charset=utf-8",
                        contentType = "application/x-www-form-urlencoded; charset=utf-8",
                        signatureHeadersOrder = "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
                        extraCaHeaders = mapOf("x-ca-appcode" to loginAppCode)
                    )
                } else {
                    GatewaySigner.buildIosSignature(
                        method = "GET",
                        path = EP_SECURITY_CONFIG,
                        appKey = appKey,
                        appSecret = appSecret,
                        token = "",
                        query = query
                    )
                }
                sig + mapOf(
                    "ca_version" to "1",
                    "tenantid" to "569001643002",
                    "x-refresh-token" to "true"
                ) + GatewaySigner.buildNativeAppHeaders(deviceId = devId)
            }
        )
        val data = resp.json["data"] as? JsonObject
        val captchaId = data?.get("captchaId")?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (captchaId.isEmpty()) {
            throw IllegalStateException("获取极验滑块配置失败：未返回 captchaId（${SecretMasker.redact(resp.message)}）")
        }
        val apiServer = data?.get("apiServer")?.jsonPrimitive?.contentOrNull?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "https://captcha4.geely.com"
        return GeetestConfigResult(captchaId = captchaId, apiServer = apiServer)
    }

    suspend fun validateGeetest(devId: String, payload: GeetestValidatePayload): String {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val loginAppCode = secrets.loginAppCode.trim()
        val bodyBytes = buildJsonObject {
            put("passToken", payload.passToken)
            put("lotNumber", payload.lotNumber)
            put("genTime", payload.genTime)
            put("captchaOutput", payload.captchaOutput)
            put("scene", payload.scene)
        }.toString().toByteArray(Charsets.UTF_8)

        val resp = sendJson(
            targetBaseUrl = nativeBaseUrl,
            method = "POST",
            path = EP_GEETEST_VALIDATE,
            bodyBytes = bodyBytes,
            expectStatus2xx = true,
            label = "Geetest Validate",
            buildHeaders = {
                val sig = if (loginAppCode.isNotEmpty()) {
                    GatewaySigner.buildNativeSignature(
                        method = "POST",
                        path = EP_GEETEST_VALIDATE,
                        appKey = appKey,
                        appSecret = appSecret,
                        accept = "application/json; charset=utf-8",
                        contentType = "application/json; charset=utf-8",
                        signatureHeadersOrder = "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
                        body = bodyBytes,
                        extraCaHeaders = mapOf("x-ca-appcode" to loginAppCode)
                    )
                } else {
                    GatewaySigner.buildIosSignature(
                        method = "POST",
                        path = EP_GEETEST_VALIDATE,
                        appKey = appKey,
                        appSecret = appSecret,
                        token = "",
                        body = bodyBytes
                    )
                }
                sig + mapOf(
                    "ca_version" to "1",
                    "tenantid" to "569001643002",
                    "x-refresh-token" to "true"
                ) + GatewaySigner.buildNativeAppHeaders(deviceId = devId)
            }
        )
        val data = resp.json["data"] as? JsonObject
        val certifyId = data?.get("certifyId")?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
        if (certifyId.isEmpty()) {
            throw IllegalStateException("极验滑块校验未通过：${SecretMasker.redact(resp.message.ifBlank { resp.codeStr })}")
        }
        return certifyId
    }

    suspend fun sendLoginSms(devId: String, mobile: String, certifyId: String) {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val bodyBytes = buildJsonObject {
            put("mobile", mobile)
            put("challenge", certifyId)
        }.toString().toByteArray(Charsets.UTF_8)

        val resp = sendJson(
            targetBaseUrl = nativeBaseUrl,
            method = "POST",
            path = EP_SEND_SMS,
            bodyBytes = bodyBytes,
            expectStatus2xx = true,
            label = "Send SMS",
            buildHeaders = {
                GatewaySigner.buildIosSignature(
                    method = "POST",
                    path = EP_SEND_SMS,
                    appKey = appKey,
                    appSecret = appSecret,
                    body = bodyBytes
                ) + mapOf("ca_version" to "1") + GatewaySigner.buildNativeAppHeaders(deviceId = devId)
            }
        )
        if (resp.codeStr.isNotEmpty() && !resp.codeStr.equals("success", ignoreCase = true) && resp.codeStr != "200") {
            throw IllegalStateException("发送登录短信失败：${SecretMasker.redact(resp.message.ifBlank { resp.codeStr })}")
        }
    }

    suspend fun loginByMobileCode(devId: String, mobile: String, verificationCode: String): RefreshTokenResult {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val query = linkedMapOf(
            "deviceType" to "IOS",
            "appVersion" to GatewaySigner.APP_VERSION,
            "hardwareDeviceId" to devId,
            "mobile" to mobile,
            "deviceModel" to GatewaySigner.IOS_DEVICE_MODEL,
            "verificationCode" to verificationCode
        )
        val bodyBytes = "{}".toByteArray(Charsets.UTF_8)
        val resp = sendJson(
            targetBaseUrl = nativeBaseUrl,
            method = "POST",
            path = EP_MOBILE_CODE_LOGIN,
            query = query,
            bodyBytes = bodyBytes,
            expectStatus2xx = true,
            label = "Mobile Login",
            buildHeaders = {
                GatewaySigner.buildIosSignature(
                    method = "POST",
                    path = EP_MOBILE_CODE_LOGIN,
                    appKey = appKey,
                    appSecret = appSecret,
                    query = query,
                    body = bodyBytes
                ) + mapOf(
                    "certifyid" to "",
                    "ca_version" to "1"
                ) + GatewaySigner.buildNativeAppHeaders(deviceId = devId)
            }
        )
        return parseRefreshPayload(resp, "", isLogin = true).copy(deviceId = devId)
    }

    // ------------------------- Sign & Status Endpoints -------------------------

    private suspend fun signedGatewayRequest(
        method: String,
        path: String,
        query: Map<String, String?>? = null,
        bodyBytes: ByteArray? = null,
        extraHeaders: Map<String, String> = emptyMap(),
        includeTokenInNativeHeaders: Boolean = false
    ): ApiJsonResponse {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val currentToken = token
        if (currentToken.isBlank()) {
            throw ProtocolAuthExpiredException("token 不能为空，请先登录")
        }
        return sendJson(
            targetBaseUrl = baseUrl,
            method = method,
            path = path,
            query = query,
            bodyBytes = bodyBytes,
            buildHeaders = {
                GatewaySigner.buildIosSignature(
                    method = method,
                    path = path,
                    appKey = appKey,
                    appSecret = appSecret,
                    token = currentToken,
                    query = query,
                    body = bodyBytes
                ) + mapOf(
                    "ca_version" to "1",
                    "x-requiretoken" to "false"
                ) + GatewaySigner.buildNativeAppHeaders(
                    deviceId = deviceId,
                    token = if (includeTokenInNativeHeaders) currentToken else ""
                ) + extraHeaders
            }
        )
    }

    suspend fun getMyEnergy(): ApiJsonResponse = signedGatewayRequest("GET", EP_MY_ENERGY)

    suspend fun getSignDayInfo(): ApiJsonResponse = signedGatewayRequest("GET", EP_SIGN_DAY_INFO)

    suspend fun doSign(): ApiJsonResponse = signedGatewayRequest(
        method = "POST",
        path = EP_SIGN_UPGRADE,
        bodyBytes = "{}".toByteArray(Charsets.UTF_8)
    )

    suspend fun getContinueDays(): ApiJsonResponse = signedGatewayRequest("GET", EP_CONTINUE_DAYS)

    suspend fun getGrowth(): ApiJsonResponse = signedGatewayRequest("GET", EP_MY_GROWTH)

    suspend fun getTaskList(): ApiJsonResponse = signedGatewayRequest("GET", EP_TASK_LIST)

    // ------------------------- Share Endpoints -------------------------

    private suspend fun h5Request(
        method: String,
        path: String,
        query: Map<String, String?>? = null,
        bodyBytes: ByteArray? = null,
        extraHeaders: Map<String, String> = emptyMap()
    ): ApiJsonResponse {
        return signedGatewayRequest(
            method = method,
            path = path,
            query = query,
            bodyBytes = bodyBytes,
            includeTokenInNativeHeaders = true,
            extraHeaders = mapOf(
                "Origin" to "https://h5.lynkco.cn",
                "Referer" to "https://h5.lynkco.cn/"
            ) + extraHeaders
        )
    }

    private suspend fun nativeShareRequest(
        method: String,
        path: String,
        extraHeaders: Map<String, String> = emptyMap()
    ): ApiJsonResponse {
        val appKey = requireAppKey()
        val appSecret = requireAppSecret()
        val currentToken = token
        return sendJson(
            targetBaseUrl = baseUrl,
            method = method,
            path = path,
            buildHeaders = {
                GatewaySigner.buildIosSignature(
                    method = method,
                    path = path,
                    appKey = appKey,
                    appSecret = appSecret,
                    token = currentToken
                ) + mapOf(
                    "ca_version" to "1",
                    "appversion" to GatewaySigner.APP_VERSION
                ) + GatewaySigner.buildNativeAppHeaders(deviceId = deviceId, token = currentToken) + extraHeaders
            }
        )
    }

    suspend fun getLatestArticle(): ArticleInfo? {
        for (pageNo in 1..EXPLORE_SQUARE_PAGE_COUNT) {
            try {
                val bodyBytes = buildJsonObject {
                    put("dynamicSort", "new")
                    put("uniqueId", "")
                    put("refreshType", "MORE")
                    put("pageNo", pageNo)
                }.toString().toByteArray(Charsets.UTF_8)
                val resp = h5Request("POST", EP_EXPLORE_SQUARE_INDEX, bodyBytes = bodyBytes)
                val found = findArticle(resp.json)
                if (found != null) return found
            } catch (e: Throwable) {
                onWarn("拉取第 $pageNo 页广场文章异常: ${SecretMasker.redact(e.message ?: e.toString())}")
            }
        }
        return null
    }

    suspend fun getShareCode(
        articleId: String = DEFAULT_SHARE_ARTICLE_ID,
        accountId: String = ""
    ): ApiJsonResponse {
        val targetArticle = articleId.ifBlank { DEFAULT_SHARE_ARTICLE_ID }
        val riskInfo = buildJsonObject {
            put("openTimeStamp", GatewaySigner.formatLocalDateTime())
            put("shareContentType", 1)
            put("shareContentURL", articleShareUrl(targetArticle))
        }.toString()

        val extra = linkedMapOf(
            "risk_type" to "1",
            "risk_request_info" to riskInfo,
            "sweet_security_info" to GatewaySigner.buildIosSecurityInfo(
                deviceId = deviceId,
                isUsingVpn = isUsingVpn,
                isSetProxy = isSetProxy
            ),
            "os" to "13"
        )
        if (accountId.isNotBlank()) {
            extra["gl_user_id"] = accountId
        }
        return nativeShareRequest("GET", EP_GET_SHARE_CODE, extraHeaders = extra)
    }

    suspend fun shareReporting(
        shareCode: String,
        businessNo: String = DEFAULT_SHARE_ARTICLE_ID,
        firstClassification: String = "文章",
        secondClassification: String = ""
    ): ApiJsonResponse {
        val bodyBytes = buildJsonObject {
            put("businessNo", businessNo.ifBlank { DEFAULT_SHARE_ARTICLE_ID })
            putJsonObject("eventData") {
                put("firstClassification", firstClassification)
                put("secondClassification", secondClassification)
            }
        }.toString().toByteArray(Charsets.UTF_8)
        return h5Request(
            method = "POST",
            path = EP_SHARE_REPORTING_SIMPLE,
            query = mapOf("shareCode" to shareCode),
            bodyBytes = bodyBytes,
            extraHeaders = mapOf(
                "Origin" to H5_SHARE_ORIGIN,
                "Referer" to "$H5_SHARE_ORIGIN/"
            )
        )
    }

    suspend fun shareLookup(shareCode: String): ApiJsonResponse =
        h5Request("POST", EP_SHARE_LOOKUP, bodyBytes = buildJsonObject { put("shareCode", shareCode) }.toString().toByteArray())

    suspend fun shareCheck(contentId: String, shareCode: String): ApiJsonResponse =
        h5Request("POST", EP_SHARE_CHECK, bodyBytes = buildJsonObject { put("contentId", contentId); put("shareCode", shareCode) }.toString().toByteArray())

    suspend fun shareReport(contentId: String, shareCode: String): ApiJsonResponse =
        h5Request("POST", EP_SHARE_REPORT, bodyBytes = buildJsonObject { put("contentId", contentId); put("shareCode", shareCode) }.toString().toByteArray())

    suspend fun doShare(
        articleId: String = "",
        accountId: String = "",
        contentId: String = ""
    ): ShareTaskResult {
        var targetId = articleId.trim()
        var title = ""
        if (targetId.isEmpty()) {
            val latest = getLatestArticle()
            targetId = latest?.articleId ?: DEFAULT_SHARE_ARTICLE_ID
            title = latest?.title.orEmpty()
        }

        try {
            val codeResp = getShareCode(targetId, accountId)
            val shareCode = (codeResp.json["data"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
            if (shareCode.isEmpty()) {
                throw IllegalStateException("getShareCode 未返回有效 shareCode（${SecretMasker.redact(codeResp.message.ifBlank { codeResp.codeStr })}）")
            }
            val reportResp = shareReporting(shareCode, targetId)
            val ok = reportResp.codeStr == "200" ||
                reportResp.codeStr.equals("success", ignoreCase = true) ||
                isAlreadySharedMessage(reportResp.message)
            if (ok) {
                return ShareTaskResult(
                    ok = true,
                    via = "simple",
                    articleId = targetId,
                    articleTitle = title,
                    detailMessage = if (title.isNotBlank()) "协议上报成功（《$title》）" else "协议上报成功"
                )
            }
            if (contentId.isBlank()) {
                return ShareTaskResult(
                    ok = false,
                    via = "simple",
                    articleId = targetId,
                    articleTitle = title,
                    detailMessage = SecretMasker.redact(reportResp.message.ifBlank { "分享上报返回 code=${reportResp.codeStr}" })
                )
            }
        } catch (e: Throwable) {
            if (contentId.isBlank()) {
                return ShareTaskResult(
                    ok = false,
                    via = "simple",
                    articleId = targetId,
                    articleTitle = title,
                    detailMessage = "简化两步法失败: ${SecretMasker.redact(e.message ?: e.toString())}"
                )
            }
        }

        // Optional 3-step fallback when contentId is provided
        val codeForFull = runCatching {
            (getShareCode(targetId, accountId).json["data"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
        }.getOrDefault("")
        shareLookup(codeForFull)
        shareCheck(contentId, codeForFull)
        val fullResp = shareReport(contentId, codeForFull)
        val ok = fullResp.codeStr == "200" ||
            fullResp.codeStr.equals("success", ignoreCase = true) ||
            isAlreadySharedMessage(fullResp.message)
        return ShareTaskResult(
            ok = ok,
            via = "full",
            articleId = targetId,
            articleTitle = title,
            detailMessage = if (ok) "协议三步上报成功" else SecretMasker.redact(fullResp.message.ifBlank { "code=${fullResp.codeStr}" })
        )
    }

    companion object {
        const val EP_REFRESH = "/auth/login/refresh"
        const val EP_SECURITY_CONFIG = "/auth/v1/security/config"
        const val EP_GEETEST_VALIDATE = "/auth/v1/security/geeTestV4/validate"
        const val EP_SEND_SMS = "/auth/login/sliding/sendSms"
        const val EP_MOBILE_CODE_LOGIN = "/auth/login/mobileCodeLogin"

        const val EP_SIGN_DAY_INFO = "/up/api/v1/user/sign/day/info"
        const val EP_SIGN_UPGRADE = "/up/api/v1/user/sign/upgrade"
        const val EP_CONTINUE_DAYS = "/up/api/v1/userReward/getContinueDaysAndSignCard"
        const val EP_MY_GROWTH = "/app/energy/my/growth"
        const val EP_TASK_LIST = "/up/api/v1/userReward/getTaskList"
        const val EP_MY_ENERGY = "/app/energy/myEnergy"

        const val EP_GET_SHARE_CODE = "/app/v1/task/getShareCode"
        const val EP_SHARE_LOOKUP = "/app/v1/task/shareCodeToUserId"
        const val EP_SHARE_CHECK = "/app/v1/task/shareContentContectCheck"
        const val EP_SHARE_REPORT = "/app/v1/task/shareContentContectReporting"
        const val EP_SHARE_REPORTING_SIMPLE = "/app/v1/task/shareReporting"
        const val EP_EXPLORE_SQUARE_INDEX = "/app/explore/home-page/square/index2"

        const val H5_SHARE_ORIGIN = "https://h5.lynkco.com"
        const val DEFAULT_SHARE_ARTICLE_ID = "2075054309774663680"
        const val EXPLORE_SQUARE_PAGE_COUNT = 5
        const val TOKEN_CACHE_SAFETY_MARGIN_MS = 60_000L

        fun defaultHttpClient(timeoutSec: Int = 30): OkHttpClient {
            val safeSec = timeoutSec.coerceIn(5, 120).toLong()
            return OkHttpClient.Builder()
                // Disable OkHttp internal replay so every retry regenerates fresh X-Ca-Nonce & signature
                .retryOnConnectionFailure(false)
                .connectTimeout(safeSec, java.util.concurrent.TimeUnit.SECONDS)
                .readTimeout(safeSec, java.util.concurrent.TimeUnit.SECONDS)
                .writeTimeout(safeSec, java.util.concurrent.TimeUnit.SECONDS)
                .build()
        }

        private val ALREADY_SHARED_KEYWORDS = listOf("已分享", "已领取", "今日已", "已结束")

        fun isAlreadySharedMessage(msg: String): Boolean =
            ALREADY_SHARED_KEYWORDS.any { msg.contains(it) }

        fun articleShareUrl(articleId: String): String =
            "https://h5.lynkco.com/app-h5/dist/web/pages/exploration/article/index.html" +
                "?id=$articleId&isShare=lynkco%3A%2F%2Fwx%2F%3FrouteUrl%3D%2Fpages%2Fexploration%2Farticle%2Findex.js%3Fid%3D$articleId"

        fun findArticle(element: JsonElement?): ArticleInfo? {
            if (element == null || element is JsonNull) return null
            if (element is JsonArray) {
                for (item in element) {
                    val found = findArticle(item)
                    if (found != null) return found
                }
                return null
            }
            if (element is JsonObject) {
                val articleId = (element["articleId"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val contentType = (element["contentType"] as? JsonPrimitive)?.contentOrNull?.trim()
                    ?: (element["contentTypeCode"] as? JsonPrimitive)?.contentOrNull?.trim()
                    ?: ""
                if (articleId.isNotEmpty() && (contentType.isEmpty() || contentType == "文章" || contentType.equals("article", ignoreCase = true))) {
                    val title = (element["title"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                    return ArticleInfo(articleId = articleId, title = title)
                }
                for (child in element.values) {
                    val found = findArticle(child)
                    if (found != null) return found
                }
            }
            return null
        }

        fun buildGeetestMobileHtml(
            apiServer: String = "https://captcha4.geely.com",
            captchaId: String,
            scene: String = "mobileLoginSendsms"
        ): String {
            val safeServer = apiServer.ifBlank { "https://captcha4.geely.com" }.trimEnd('/')
            val host = safeServer.replace(Regex("^https?://", RegexOption.IGNORE_CASE), "")
            fun escHtml(s: String): String = s
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
            fun jsonStr(s: String): String = JsonPrimitive(s).toString()

            return """
                <!DOCTYPE html>
                <html lang="zh-CN">
                <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
                <title>领克登录 · 滑块验证</title>
                <script src="${escHtml(safeServer)}/www/gt4.js"></script>
                <style>
                  body { margin: 0; font-family: sans-serif; background: #0f172a; color: #f8fafc;
                         display: flex; flex-direction: column; align-items: center; justify-content: center;
                         min-height: 100vh; padding: 20px; box-sizing: border-box; }
                  h2 { font-size: 18px; margin: 0 0 8px; }
                  p { font-size: 13px; color: #94a3b8; margin: 0 0 20px; text-align: center; }
                  #status { margin-top: 16px; font-size: 14px; color: #4ade80; text-align: center; }
                  #err { margin-top: 16px; font-size: 14px; color: #f87171; display: none; text-align: center; }
                  button { margin-top: 14px; padding: 10px 18px; border: 0; border-radius: 10px; background: #3b82f6; color: #fff; font-size: 15px; }
                </style>
                </head>
                <body>
                  <h2>领克 App 短信登录验证</h2>
                  <p>请完成下方极验滑块，验证通过后将自动发送短信验证码。</p>
                  <div id="captcha-box"></div>
                  <div id="status"></div>
                  <div id="err">加载极验组件失败，请检查网络后重试。</div>
                <script>
                  window.__GEETEST_RESULT__ = null;
                  var cfg = {
                    captchaId: ${jsonStr(captchaId)},
                    apiServers: [${jsonStr(host)}],
                    protocol: "https://"
                  };
                  if (typeof initGeetest === "function") {
                    initGeetest(cfg, function (captchaObj) {
                      captchaObj.onSuccess(function () {
                        var r = captchaObj.getValidate();
                        window.__GEETEST_RESULT__ = {
                          lotNumber: r.lot_number,
                          captchaOutput: r.captcha_output,
                          passToken: r.pass_token,
                          genTime: r.gen_time,
                          scene: ${jsonStr(scene)}
                        };
                        document.getElementById("status").textContent = "滑块验证已通过，正在发送短信...";
                        window.location.href = "lynkco-geetest://done?data=" + encodeURIComponent(JSON.stringify(window.__GEETEST_RESULT__));
                      });
                      captchaObj.onError(function () {
                        document.getElementById("err").style.display = "block";
                      });
                      captchaObj.onClose(function () {
                        document.getElementById("captcha-box").innerHTML = '<button onclick="window.__c.showBox()">重新打开滑块</button>';
                      });
                      window.__c = captchaObj;
                      captchaObj.appendTo("#captcha-box");
                      captchaObj.showBox();
                    });
                  } else {
                    document.getElementById("err").style.display = "block";
                  }
                </script>
                </body>
                </html>
            """.trimIndent()
        }
    }
}
