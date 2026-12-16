package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.BarkMethod
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import java.time.OffsetDateTime

data class ProtocolImportOutcome(
    val updatedConfig: AppConfig,
    val updatedState: ProtocolRuntimeState,
    val updatedLabels: List<String>
)

object ProtocolConfigImporter {
    private val json = Json { ignoreUnknownKeys = true }

    fun importJson(
        rawJson: String,
        currentConfig: AppConfig,
        currentState: ProtocolRuntimeState,
        nowIso: String = OffsetDateTime.now().toString()
    ): ProtocolImportOutcome {
        val trimmed = rawJson.trim()
        if (trimmed.isEmpty()) {
            throw IllegalArgumentException("导入内容为空，请先复制签名密钥或迁移 JSON")
        }
        val rootElement: JsonElement = runCatching { json.parseToJsonElement(trimmed) }
            .getOrElse { throw IllegalArgumentException("导入内容不是合法 JSON：${it.message}") }
        val root = rootElement as? JsonObject
            ?: throw IllegalArgumentException("导入内容必须是 JSON 对象（形如 {...}）")

        val bundledSecrets = parseBundledSecrets(root["appSecrets"] ?: root["LYNKCO_APP_SECRETS"])

        var nextCfg = currentConfig
        var nextState = currentState
        val labels = mutableListOf<String>()

        fun pickString(vararg keys: String, bundledKey: String? = null): String {
            for (k in keys) {
                val prim = root[k] as? JsonPrimitive
                val v = prim?.contentOrNull?.trim().orEmpty()
                if (v.isNotEmpty()) return v
            }
            if (bundledKey != null) {
                val prim = bundledSecrets?.get(bundledKey) as? JsonPrimitive
                val v = prim?.contentOrNull?.trim().orEmpty()
                if (v.isNotEmpty()) return v
            }
            return ""
        }

        val appKey = pickString("nativeAppKey", "LYNKCO_NATIVE_APP_KEY", bundledKey = "nativeAppKey")
        if (appKey.isNotEmpty()) {
            nextCfg = nextCfg.copy(protocolNativeAppKey = appKey)
            labels += "nativeAppKey"
        }

        val appSecret = pickString("nativeAppSecret", "LYNKCO_NATIVE_APP_SECRET", bundledKey = "nativeAppSecret")
        if (appSecret.isNotEmpty()) {
            nextCfg = nextCfg.copy(protocolNativeAppSecret = appSecret)
            labels += "nativeAppSecret"
        }

        val nativeAppCode = pickString("nativeAppCode", "LYNKCO_NATIVE_APP_CODE", bundledKey = "nativeAppCode")
        if (nativeAppCode.isNotEmpty()) {
            nextCfg = nextCfg.copy(protocolNativeAppCode = nativeAppCode)
            labels += "nativeAppCode"
        }

        val loginAppCode = pickString("loginAppCode", "LYNKCO_LOGIN_APP_CODE", bundledKey = "loginAppCode")
        if (loginAppCode.isNotEmpty()) {
            nextCfg = nextCfg.copy(protocolLoginAppCode = loginAppCode)
            labels += "loginAppCode"
        }

        val deviceId = pickString("deviceId", "LYNKCO_DEVICE_ID")
        if (deviceId.isNotEmpty()) {
            nextCfg = nextCfg.copy(protocolManualDeviceId = deviceId)
            nextState = nextState.copy(deviceId = deviceId)
            labels += "DeviceId"
        }

        val rawRefreshToken = pickString("refreshToken", "LYNKCO_REFRESH_TOKEN")
        if (rawRefreshToken.isNotEmpty()) {
            val normalizedRt = GatewaySigner.normalizeBearerToken(rawRefreshToken)
            val hash = ProtocolCrypto.sha256Hex(normalizedRt)
            nextCfg = nextCfg.copy(protocolManualRefreshToken = normalizedRt)
            nextState = nextState.copy(
                refreshToken = normalizedRt,
                token = "",
                tokenExpireAt = null,
                refreshExpireAt = null,
                lastConfigRefreshTokenHash = hash,
                source = "import",
                updatedAtIso = nowIso,
                authInvalid = false,
                authInvalidReason = ""
            )
            labels += "RefreshToken"
        }

        val rawStaticToken = pickString("token", "LYNKCO_TOKEN")
        if (rawStaticToken.isNotEmpty()) {
            val normalizedTok = GatewaySigner.normalizeBearerToken(rawStaticToken)
            nextCfg = nextCfg.copy(protocolManualToken = normalizedTok)
            if (rawRefreshToken.isEmpty()) {
                nextState = nextState.copy(
                    token = normalizedTok,
                    source = "import",
                    updatedAtIso = nowIso,
                    authInvalid = false,
                    authInvalidReason = ""
                )
            }
            labels += "静态 Token"
        }

        parseBoolean(root["doShare"])?.let { doShare ->
            nextCfg = nextCfg.copy(protocolDoShare = doShare)
            labels += "每日分享开关"
        }

        parseInt(root["energyDelaySec"])?.let { sec ->
            nextCfg = nextCfg.copy(protocolEnergyDelaySec = sec.coerceIn(0, 30))
            labels += "积分复查延迟"
        }

        // Shared push channels: fill ONLY when currently blank on Android so existing Android settings are never clobbered
        val importedBarkKey = pickString("barkKey", "LYNKCO_BARK_KEY")
        if (currentConfig.barkKey.isBlank() && importedBarkKey.isNotEmpty()) {
            val importedBarkGroup = pickString("barkGroup", "LYNKCO_BARK_GROUP")
            val importedBarkMethod = pickString("barkMethod", "LYNKCO_BARK_METHOD")
            val importedBarkIcon = pickString("barkIcon", "LYNKCO_BARK_ICON")
            val importedBarkTtl = parseInt(root["barkTtl"] ?: root["LYNKCO_BARK_TTL"])
            nextCfg = nextCfg.copy(
                barkKey = importedBarkKey,
                barkGroup = importedBarkGroup.ifEmpty { nextCfg.barkGroup },
                barkMethod = if (importedBarkMethod.equals("post", ignoreCase = true)) {
                    BarkMethod.POST
                } else if (importedBarkMethod.equals("get", ignoreCase = true)) {
                    BarkMethod.GET
                } else {
                    nextCfg.barkMethod
                },
                barkTtl = importedBarkTtl?.takeIf { it > 0 } ?: nextCfg.barkTtl,
                barkIcon = importedBarkIcon.ifEmpty { nextCfg.barkIcon }
            )
            labels += "Bark 推送"
        }

        val importedFeishu = pickString("feishuWebhook", "LYNKCO_FEISHU_WEBHOOK")
        if (currentConfig.feishuWebhook.isBlank() && importedFeishu.isNotEmpty()) {
            nextCfg = nextCfg.copy(feishuWebhook = importedFeishu)
            labels += "飞书 Webhook"
        }

        val importedDingtalk = pickString("dingtalkWebhook", "LYNKCO_DINGTALK_WEBHOOK")
        if (currentConfig.dingtalkWebhook.isBlank() && importedDingtalk.isNotEmpty()) {
            nextCfg = nextCfg.copy(dingtalkWebhook = importedDingtalk)
            labels += "钉钉 Webhook"
        }

        val importedWecom = pickString("wecomWebhook", "LYNKCO_WECOM_WEBHOOK")
        if (currentConfig.wecomWebhook.isBlank() && importedWecom.isNotEmpty()) {
            nextCfg = nextCfg.copy(wecomWebhook = importedWecom)
            labels += "企业微信 Webhook"
        }

        if (labels.isEmpty()) {
            throw IllegalArgumentException("JSON 中未识别到任何可导入的非空字段")
        }

        return ProtocolImportOutcome(
            updatedConfig = nextCfg,
            updatedState = nextState,
            updatedLabels = labels
        )
    }

    private fun parseBundledSecrets(element: JsonElement?): JsonObject? {
        if (element == null) return null
        if (element is JsonObject) return element
        if (element is JsonPrimitive && element.isString) {
            val raw = element.content.trim()
            if (raw.startsWith("{")) {
                return runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull()
            }
        }
        return null
    }

    private fun parseBoolean(element: JsonElement?): Boolean? {
        val prim = element as? JsonPrimitive ?: return null
        prim.booleanOrNull?.let { return it }
        return when (prim.contentOrNull?.trim()?.lowercase()) {
            "true", "1", "yes", "on" -> true
            "false", "0", "no", "off" -> false
            else -> null
        }
    }

    private fun parseInt(element: JsonElement?): Int? {
        val prim = element as? JsonPrimitive ?: return null
        return prim.intOrNull ?: prim.contentOrNull?.trim()?.toIntOrNull()
    }
}
