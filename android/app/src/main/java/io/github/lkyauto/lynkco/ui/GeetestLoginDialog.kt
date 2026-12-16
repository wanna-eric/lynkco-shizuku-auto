package io.github.lkyauto.lynkco.ui

import android.annotation.SuppressLint
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.github.lkyauto.lynkco.protocol.GeetestConfigResult
import io.github.lkyauto.lynkco.protocol.GeetestValidatePayload
import io.github.lkyauto.lynkco.protocol.LynkCoApiClient
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.io.ByteArrayOutputStream

data class GeetestLoginStepResult(
    val deviceId: String,
    val config: GeetestConfigResult
)

private enum class LoginDialogStep {
    PHONE_INPUT,
    GEETEST_SLIDER,
    SMS_INPUT
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun GeetestLoginDialog(
    onDismiss: () -> Unit,
    onRequestGeetestConfig: suspend (mobile: String) -> Result<GeetestLoginStepResult>,
    onGeetestPassedAndSendSms: suspend (
        deviceId: String,
        mobile: String,
        payload: GeetestValidatePayload
    ) -> Result<Unit>,
    onSubmitSmsLogin: suspend (
        deviceId: String,
        mobile: String,
        smsCode: String
    ) -> Result<String>
) {
    val scope = rememberCoroutineScope()
    val json = remember { Json { ignoreUnknownKeys = true } }

    var stepName by rememberSaveable { mutableStateOf(LoginDialogStep.PHONE_INPUT.name) }
    val step = runCatching { LoginDialogStep.valueOf(stepName) }.getOrDefault(LoginDialogStep.PHONE_INPUT)
    var mobile by rememberSaveable { mutableStateOf("") }
    var smsCode by rememberSaveable { mutableStateOf("") }
    var deviceId by rememberSaveable { mutableStateOf("") }
    var geetestHtml by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var statusText by rememberSaveable { mutableStateOf("") }
    var errorText by rememberSaveable { mutableStateOf("") }

    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            shape = MaterialTheme.shapes.large,
            tonalElevation = 6.dp
        ) {
            Column(
                modifier = Modifier
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = "领克协议登录（极验滑块 + 短信）",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold
                    )
                    TextButton(enabled = !busy, onClick = onDismiss) {
                        Text("关闭")
                    }
                }

                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.55f)
                    ),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "单设备登录提醒：短信登录成功后，同账号在本机或其他设备上的领克官方 App 将会被顶下线；获取的 30 天 RefreshToken 仅加密保存在本机 Keystore。",
                        modifier = Modifier.padding(10.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer
                    )
                }

                if (busy) {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                }
                if (statusText.isNotBlank()) {
                    Text(statusText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
                if (errorText.isNotBlank()) {
                    Text(errorText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }

                when (step) {
                    LoginDialogStep.PHONE_INPUT -> {
                        OutlinedTextField(
                            value = mobile,
                            onValueChange = { mobile = it.filter(Char::isDigit).take(11) },
                            label = { Text("领克账号手机号") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !busy
                        )
                        Button(
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !busy && mobile.length == 11,
                            onClick = {
                                errorText = ""
                                statusText = "正在准备签名密钥并获取极验滑块..."
                                busy = true
                                scope.launch {
                                    val res = onRequestGeetestConfig(mobile)
                                    busy = false
                                    res.onSuccess { stepRes ->
                                        deviceId = stepRes.deviceId
                                        geetestHtml = LynkCoApiClient.buildGeetestMobileHtml(
                                            apiServer = stepRes.config.apiServer,
                                            captchaId = stepRes.config.captchaId
                                        )
                                        statusText = "请拖动完成下方滑块验证，通过后将自动发短信"
                                        stepName = LoginDialogStep.GEETEST_SLIDER.name
                                    }.onFailure { err ->
                                        statusText = ""
                                        errorText = err.message ?: "获取极验配置失败"
                                    }
                                }
                            }
                        ) {
                            Text("下一步：滑块验证并发送短信")
                        }
                    }

                    LoginDialogStep.GEETEST_SLIDER -> {
                        var handledCallback by remember(geetestHtml) { mutableStateOf(false) }
                        AndroidView(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(360.dp),
                            factory = { ctx ->
                                WebView(ctx).apply {
                                    settings.javaScriptEnabled = true
                                    settings.domStorageEnabled = true
                                    webViewClient = object : WebViewClient() {
                                        override fun shouldOverrideUrlLoading(
                                            view: WebView?,
                                            request: WebResourceRequest?
                                        ): Boolean {
                                            val urlStr = request?.url?.toString().orEmpty()
                                            if (!urlStr.startsWith("lynkco-geetest://done")) {
                                                return false
                                            }
                                            if (handledCallback) return true
                                            handledCallback = true
                                            val payload = extractGeetestPayloadFromCallbackUrl(urlStr, json)
                                            if (payload == null) {
                                                errorText = "解析滑块验证结果失败，请重试"
                                                stepName = LoginDialogStep.PHONE_INPUT.name
                                                return true
                                            }
                                            busy = true
                                            errorText = ""
                                            statusText = "滑块已通过，正在校验并发送登录短信..."
                                            scope.launch {
                                                val sendRes = onGeetestPassedAndSendSms(deviceId, mobile, payload)
                                                busy = false
                                                sendRes.onSuccess {
                                                    statusText = "短信验证码已发送，请查收并输入"
                                                    stepName = LoginDialogStep.SMS_INPUT.name
                                                }.onFailure { err ->
                                                    statusText = ""
                                                    errorText = err.message ?: "发送短信失败"
                                                    stepName = LoginDialogStep.PHONE_INPUT.name
                                                }
                                            }
                                            return true
                                        }
                                    }
                                    clearCache(true)
                                    loadDataWithBaseURL(
                                        "https://captcha4.geely.com/",
                                        geetestHtml,
                                        "text/html",
                                        "UTF-8",
                                        null
                                    )
                                }
                            },
                            onRelease = { webView ->
                                webView.stopLoading()
                                webView.destroy()
                            }
                        )
                        OutlinedButton(
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !busy,
                            onClick = {
                                errorText = ""
                                statusText = ""
                                stepName = LoginDialogStep.PHONE_INPUT.name
                            }
                        ) {
                            Text("返回修改手机号")
                        }
                    }

                    LoginDialogStep.SMS_INPUT -> {
                        OutlinedTextField(
                            value = smsCode,
                            onValueChange = { smsCode = it.filter(Char::isDigit).take(8) },
                            label = { Text("短信验证码（6 位数字）") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !busy
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedButton(
                                modifier = Modifier.weight(1f),
                                enabled = !busy,
                                onClick = {
                                    smsCode = ""
                                    errorText = ""
                                    stepName = LoginDialogStep.PHONE_INPUT.name
                                }
                            ) {
                                Text("重新获取")
                            }
                            Button(
                                modifier = Modifier.weight(1f),
                                enabled = !busy && smsCode.length >= 4,
                                onClick = {
                                    busy = true
                                    errorText = ""
                                    statusText = "正在验证短信并加密保存凭据..."
                                    scope.launch {
                                        val loginRes = onSubmitSmsLogin(deviceId, mobile, smsCode)
                                        busy = false
                                        loginRes.onSuccess {
                                            onDismiss()
                                        }.onFailure { err ->
                                            statusText = ""
                                            errorText = err.message ?: "登录失败"
                                        }
                                    }
                                }
                            ) {
                                Text("确认登录")
                            }
                        }
                    }
                }
            }
        }
    }
}

internal fun extractGeetestPayloadFromCallbackUrl(
    urlStr: String,
    json: Json = Json { ignoreUnknownKeys = true }
): GeetestValidatePayload? {
    if (!urlStr.startsWith("lynkco-geetest://done")) return null
    val queryStart = urlStr.indexOf('?')
    if (queryStart < 0 || queryStart >= urlStr.lastIndex) return null
    val queryPart = urlStr.substring(queryStart + 1).substringBefore('#')
    val rawEncodedData = queryPart
        .split('&')
        .firstNotNullOfOrNull { pair ->
            val eqIdx = pair.indexOf('=')
            if (eqIdx > 0 && pair.substring(0, eqIdx) == "data") {
                pair.substring(eqIdx + 1)
            } else {
                null
            }
        }
        ?: return null
    val decoded = decodePercentEncodingUtf8(rawEncodedData) ?: return null
    return parseGeetestPayload(json, decoded)
}

private fun decodePercentEncodingUtf8(encoded: String): String? {
    val out = ByteArrayOutputStream(encoded.length)
    var i = 0
    while (i < encoded.length) {
        val ch = encoded[i]
        if (ch == '%') {
            if (i + 2 >= encoded.length) return null
            val hi = Character.digit(encoded[i + 1], 16)
            val lo = Character.digit(encoded[i + 2], 16)
            if (hi < 0 || lo < 0) return null
            out.write((hi shl 4) or lo)
            i += 3
        } else {
            val bytes = ch.toString().toByteArray(Charsets.UTF_8)
            out.write(bytes)
            i += 1
        }
    }
    return String(out.toByteArray(), Charsets.UTF_8)
}

private fun parseGeetestPayload(json: Json, raw: String): GeetestValidatePayload? {
    val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return null
    val lot = (obj["lotNumber"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
    val out = (obj["captchaOutput"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
    val pass = (obj["passToken"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
    val gen = (obj["genTime"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
    val scene = (obj["scene"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty().ifEmpty { "mobileLoginSendsms" }
    if (lot.isEmpty() || out.isEmpty() || pass.isEmpty() || gen.isEmpty()) return null
    return GeetestValidatePayload(
        lotNumber = lot,
        captchaOutput = out,
        passToken = pass,
        genTime = gen,
        scene = scene
    )
}
