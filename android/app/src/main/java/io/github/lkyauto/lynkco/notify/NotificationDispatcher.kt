package io.github.lkyauto.lynkco.notify

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.BarkMethod
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.addJsonArray
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.Proxy
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class NotificationDispatcher(
    private val localSink: LocalNotificationSink,
    private val client: OkHttpClient = defaultDirectClient(),
    private val barkBaseUrl: String = DEFAULT_BARK_BASE
) {
    suspend fun dispatch(
        config: AppConfig,
        title: String,
        body: String,
        priority: NotifyPriority = NotifyPriority.NORMAL
    ): Map<String, ChannelDispatchResult> {
        registerConfigSecrets(config)
        val safeTitle = SecretMasker.redact(title)
        val safeBody = SecretMasker.redact(body)

        val results = linkedMapOf<String, ChannelDispatchResult>()
        results["local"] = runCatching {
            localSink.post(safeTitle, safeBody, priority)
            ChannelDispatchResult(channel = "local", sent = true, skipped = false)
        }.getOrElse { exc ->
            ChannelDispatchResult(
                channel = "local",
                sent = false,
                skipped = false,
                error = SecretMasker.redact(exc.message ?: exc.toString())
            )
        }

        results["bark"] = sendBark(config, safeTitle, safeBody, priority)
        results["feishu"] = sendFeishu(config, safeTitle, safeBody)
        results["dingtalk"] = sendDingTalk(config, safeTitle, safeBody)
        results["wecom"] = sendWeCom(config, safeTitle, safeBody)
        return results
    }

    suspend fun testChannel(config: AppConfig, channel: String): ChannelDispatchResult {
        registerConfigSecrets(config)
        val title = "领克自动签到推送测试"
        val body = "这是一条来自领克自动签到（Android 版）的渠道连通性测试消息。"
        return when (channel.lowercase()) {
            "local" -> runCatching {
                localSink.post(title, body, NotifyPriority.NORMAL)
                ChannelDispatchResult("local", sent = true, skipped = false)
            }.getOrElse {
                ChannelDispatchResult("local", sent = false, skipped = false, error = SecretMasker.redact(it.message ?: it.toString()))
            }
            "bark" -> sendBark(config, title, body, NotifyPriority.NORMAL)
            "feishu" -> sendFeishu(config, title, body)
            "dingtalk" -> sendDingTalk(config, title, body)
            "wecom" -> sendWeCom(config, title, body)
            else -> ChannelDispatchResult(channel, sent = false, skipped = true, error = "不支持的推送渠道: $channel")
        }
    }

    private suspend fun sendBark(
        config: AppConfig,
        title: String,
        body: String,
        priority: NotifyPriority
    ): ChannelDispatchResult {
        val key = config.barkKey.trim()
        if (key.isEmpty()) {
            return ChannelDispatchResult("bark", sent = false, skipped = true)
        }
        val group = config.barkGroup.trim().ifEmpty { "lynkco" }
        val level = if (priority == NotifyPriority.HIGH_ALERT) "timeSensitive" else "active"
        val base = barkBaseUrl.trimEnd('/')

        return executeSafe("bark") {
            if (config.barkMethod == BarkMethod.GET) {
                val encTitle = encodePathSegment(title)
                val encBody = encodePathSegment(body)
                val urlBuilder = "$base/$key/$encTitle/$encBody".toHttpUrl().newBuilder()
                    .addQueryParameter("group", group)
                if (config.barkTtl > 0) {
                    urlBuilder.addQueryParameter("ttl", config.barkTtl.toString())
                }
                if (config.barkIcon.isNotBlank()) {
                    urlBuilder.addQueryParameter("icon", config.barkIcon.trim())
                }
                if (level != "active") {
                    urlBuilder.addQueryParameter("level", level)
                }
                val request = Request.Builder().url(urlBuilder.build()).get().build()
                executeRequest(request)
            } else {
                val payload = buildJsonObject {
                    put("title", title)
                    put("markdown", body)
                    put("group", group)
                    put("level", level)
                    if (config.barkTtl > 0) {
                        put("ttl", config.barkTtl)
                    }
                    if (config.barkIcon.isNotBlank()) {
                        put("icon", config.barkIcon.trim())
                    }
                }.toString()
                val request = Request.Builder()
                    .url("$base/$key")
                    .post(payload.toRequestBody(JSON_MEDIA_TYPE))
                    .build()
                executeRequest(request)
            }
        }
    }

    private suspend fun sendFeishu(config: AppConfig, title: String, body: String): ChannelDispatchResult {
        val webhook = config.feishuWebhook.trim()
        if (webhook.isEmpty()) return ChannelDispatchResult("feishu", sent = false, skipped = true)
        val payload = buildJsonObject {
            put("msg_type", "post")
            putJsonObject("content") {
                putJsonObject("post") {
                    putJsonObject("zh_cn") {
                        put("title", title)
                        putJsonArray("content") {
                            addJsonArray {
                                addJsonObject {
                                    put("tag", "text")
                                    put("text", body)
                                }
                            }
                        }
                    }
                }
            }
        }.toString()
        return executeSafe("feishu") {
            executeRequest(
                Request.Builder().url(webhook).post(payload.toRequestBody(JSON_MEDIA_TYPE)).build()
            )
        }
    }

    private suspend fun sendDingTalk(config: AppConfig, title: String, body: String): ChannelDispatchResult {
        val webhook = config.dingtalkWebhook.trim()
        if (webhook.isEmpty()) return ChannelDispatchResult("dingtalk", sent = false, skipped = true)
        val payload = buildJsonObject {
            put("msgtype", "markdown")
            putJsonObject("markdown") {
                put("title", title)
                put("text", "# $title\n\n$body")
            }
        }.toString()
        return executeSafe("dingtalk") {
            executeRequest(
                Request.Builder().url(webhook).post(payload.toRequestBody(JSON_MEDIA_TYPE)).build()
            )
        }
    }

    private suspend fun sendWeCom(config: AppConfig, title: String, body: String): ChannelDispatchResult {
        val webhook = config.wecomWebhook.trim()
        if (webhook.isEmpty()) return ChannelDispatchResult("wecom", sent = false, skipped = true)
        val payload = buildJsonObject {
            put("msgtype", "markdown")
            putJsonObject("markdown") {
                put("content", "# $title\n\n$body")
            }
        }.toString()
        return executeSafe("wecom") {
            executeRequest(
                Request.Builder().url(webhook).post(payload.toRequestBody(JSON_MEDIA_TYPE)).build()
            )
        }
    }

    private suspend fun executeSafe(channel: String, block: () -> Unit): ChannelDispatchResult {
        return withContext(Dispatchers.IO) {
            try {
                block()
                ChannelDispatchResult(channel = channel, sent = true, skipped = false)
            } catch (e: Exception) {
                ChannelDispatchResult(
                    channel = channel,
                    sent = false,
                    skipped = false,
                    error = SecretMasker.redact(e.message ?: e.toString())
                )
            }
        }
    }

    private fun executeRequest(request: Request) {
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val errBody = runCatching { response.body?.string().orEmpty().take(200) }.getOrDefault("")
                throw IOException("HTTP ${response.code}: $errBody")
            }
        }
    }

    private fun encodePathSegment(raw: String): String {
        return URLEncoder.encode(raw, "UTF-8").replace("+", "%20")
    }

    private fun registerConfigSecrets(config: AppConfig) {
        SecretMasker.register(config.unlockPin)
        SecretMasker.register(config.barkKey)
        SecretMasker.register(config.feishuWebhook)
        SecretMasker.register(config.dingtalkWebhook)
        SecretMasker.register(config.wecomWebhook)
        SecretMasker.register(config.protocolNativeAppSecret)
        SecretMasker.register(config.protocolNativeAppCode)
        SecretMasker.register(config.protocolLoginAppCode)
        SecretMasker.register(config.protocolManualRefreshToken)
        SecretMasker.register(config.protocolManualToken)
    }

    companion object {
        const val DEFAULT_BARK_BASE = "https://api.day.app"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        fun defaultDirectClient(): OkHttpClient {
            return OkHttpClient.Builder()
                .proxy(Proxy.NO_PROXY)
                .connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .build()
        }
    }
}
