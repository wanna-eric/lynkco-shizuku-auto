package io.github.lkyauto.lynkco.ui

import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.github.lkyauto.lynkco.BuildConfig
import io.github.lkyauto.lynkco.state.BarkMethod
import io.github.lkyauto.lynkco.state.BouncerTrigger
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.ShareMode
import io.github.lkyauto.lynkco.state.UnlockMode

@Composable
fun SettingsScreen(
    uiState: UiState,
    viewModel: MainViewModel,
    onOpenRulesEditor: () -> Unit,
    onReadClipboard: () -> String
) {
    val context = LocalContext.current
    val cfg = uiState.config
    val isProtocol = cfg.executionMode == ExecutionMode.PROTOCOL_API
    val oemGuide = remember { OemGuideHelper.guideForManufacturer(Build.MANUFACTURER) }

    val syncedCfgRef = remember { object { var value = cfg } }
    var draft by remember { mutableStateOf(SettingsFormDraft.fromConfig(cfg)) }
    if (syncedCfgRef.value != cfg) {
        draft = draft.syncFrom(syncedCfgRef.value, cfg)
        syncedCfgRef.value = cfg
    }

    var pendingSwitchToProtocol by remember { mutableStateOf(false) }
    var showGeetestDialog by remember { mutableStateOf(false) }
    var showManualJsonBox by remember { mutableStateOf(false) }
    var manualJsonInput by remember { mutableStateOf("") }
    var showClearSecretsConfirm by remember { mutableStateOf(false) }

    if (showGeetestDialog) {
        GeetestLoginDialog(
            onDismiss = { showGeetestDialog = false },
            onRequestGeetestConfig = { mobile -> viewModel.prepareGeetestForLogin(mobile) },
            onGeetestPassedAndSendSms = { devId, mobile, payload ->
                viewModel.validateGeetestAndSendSms(devId, mobile, payload)
            },
            onSubmitSmsLogin = { devId, mobile, smsCode ->
                viewModel.completeSmsLogin(devId, mobile, smsCode)
            }
        )
    }

    if (pendingSwitchToProtocol) {
        AlertDialog(
            onDismissRequest = { pendingSwitchToProtocol = false },
            title = { Text("切换至直连协议模式？") },
            text = {
                Text(
                    "直连协议模式免 Shizuku、免微信、免亮屏解锁。\n\n" +
                        "单设备互斥提醒：在协议模式登录后会顶掉本机或其他设备上的领克官方 App 登录态；切换不会清空您原有的 Shizuku 与微信标定配置。"
                )
            },
            confirmButton = {
                Button(onClick = {
                    pendingSwitchToProtocol = false
                    viewModel.switchExecutionMode(ExecutionMode.PROTOCOL_API)
                }) {
                    Text("确认切换")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingSwitchToProtocol = false }) { Text("取消") }
            }
        )
    }

    if (showClearSecretsConfirm) {
        AlertDialog(
            onDismissRequest = { showClearSecretsConfirm = false },
            title = { Text("清除全部协议密钥与凭据？") },
            text = {
                Text("将从本机加密存储彻底删除协议签名密钥、RefreshToken、Token 与 DeviceId（不影响 Shizuku、解锁 PIN、微信标定和推送配置）。确定继续？")
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                    onClick = {
                        showClearSecretsConfirm = false
                        viewModel.clearProtocolSecrets()
                    }
                ) {
                    Text("确认清除")
                }
            },
            dismissButton = {
                TextButton(onClick = { showClearSecretsConfirm = false }) { Text("取消") }
            }
        )
    }

    fun saveTextInputs(showToast: Boolean = true) {
        val snapshot = draft
        viewModel.updateConfig { snapshot.applyTo(it) }
        if (showToast) {
            viewModel.setBanner("配置已保存并加密落盘")
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("配置与方案管理", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)

        // Mode switcher (always first)
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("运行方案切换（两套配置各自保留）", fontWeight = FontWeight.Bold)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(
                        selected = !isProtocol,
                        onClick = {
                            if (isProtocol) viewModel.switchExecutionMode(ExecutionMode.SHIZUKU_UI)
                        }
                    )
                    Column {
                        Text("Shizuku 控屏模式（主力控车机 · 不踢官方 App）", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        Text("需 Shizuku + 微信转发 / 仅签到", style = MaterialTheme.typography.bodySmall)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(
                        selected = isProtocol,
                        onClick = {
                            if (!isProtocol) pendingSwitchToProtocol = true
                        }
                    )
                    Column {
                        Text("直连协议模式（免 Shizuku / 免微信 / 免亮屏）", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        Text("后台直连 API 秒级完成，但会与官方 App 单设备互踢", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }

        // Schedule (shared)
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("定时调度", fontWeight = FontWeight.Bold)
                Text(
                    "当前已生效闹钟：${uiState.nextTriggerText}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.SemiBold
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("开启每日定时", modifier = Modifier.weight(1f))
                    Switch(
                        checked = cfg.scheduleEnabled,
                        onCheckedChange = { v -> viewModel.updateConfig { it.copy(scheduleEnabled = v) } }
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = draft.hourStr,
                        onValueChange = { s -> draft = draft.copy(hourStr = s.filter(Char::isDigit).take(2)) },
                        label = { Text("小时 (0-23)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                        singleLine = true
                    )
                    OutlinedTextField(
                        value = draft.minStr,
                        onValueChange = { s -> draft = draft.copy(minStr = s.filter(Char::isDigit).take(2)) },
                        label = { Text("分钟 (0-59)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f),
                        singleLine = true
                    )
                }
                val parsedH = draft.hourStr.toIntOrNull()
                val parsedM = draft.minStr.toIntOrNull()
                val scheduleDirty = (parsedH != null && parsedH != cfg.scheduleHour) ||
                    (parsedM != null && parsedM != cfg.scheduleMinute)
                if (scheduleDirty) {
                    Text(
                        "时间已修改，请点击下方「应用定时时间」立即写入系统闹钟",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        modifier = Modifier.weight(1f),
                        enabled = parsedH in 0..23 && parsedM in 0..59,
                        onClick = {
                            if (parsedH != null && parsedM != null) {
                                draft = draft.copy(
                                    hourStr = parsedH.toString().padStart(2, '0'),
                                    minStr = parsedM.toString().padStart(2, '0')
                                )
                                viewModel.applyScheduleTime(parsedH, parsedM)
                            }
                        }
                    ) {
                        Text("应用定时时间")
                    }
                    OutlinedButton(onClick = { viewModel.clearTodayDoneOnly() }) {
                        Text("清今日锁")
                    }
                }
                Text(
                    "提示：若今天已执行成功过，定时响铃会自动跳过；测试定时前可先点「清今日锁」。",
                    style = MaterialTheme.typography.bodySmall
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("常驻通知栏保活（国产 ROM 推荐）", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        Text(
                            "开启后挂一条静音低优先级通知让进程常驻，防止划掉任务卡后被国产系统清理；Pixel / 原生系统一般无需开启。",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    Switch(
                        checked = cfg.keepAliveEnabled,
                        onCheckedChange = { v -> viewModel.toggleKeepAlive(v) }
                    )
                }
                if (cfg.keepAliveEnabled) {
                    Text(
                        if (uiState.isKeepAliveRunning) {
                            "状态：常驻前台保活服务运行中"
                        } else {
                            "状态：已启用常驻保活（若通知栏未出现，请确认已授予「通知」与「忽略电池优化」权限）"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = if (uiState.isKeepAliveRunning) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.secondary
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = cfg.retryOnceOnTransientError,
                        onCheckedChange = { v -> viewModel.updateConfig { it.copy(retryOnceOnTransientError = v) } }
                    )
                    Text("网络/临时异常 30 分钟后自动重试 1 次（鉴权失效/锁屏不重试）", style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = cfg.notifyOnSkip,
                        onCheckedChange = { v -> viewModel.updateConfig { it.copy(notifyOnSkip = v) } }
                    )
                    Text("当日已完成跳过时也发送轻量提示", style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        // Mode-specific configuration cards
        if (isProtocol) {
            ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("协议签名密钥与账号凭据（Keystore 加密）", fontWeight = FontWeight.Bold)
                    val pState = uiState.protocolState
                    val maskedDev = pState.deviceId.ifBlank { cfg.protocolManualDeviceId }.let { id ->
                        if (id.length >= 8) "${id.take(4)}****${id.takeLast(4)}" else if (id.isNotBlank()) "****" else "未设置"
                    }
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                "签名密钥：${if (uiState.protocolHasSignSecrets) "已配置（Key ${cfg.protocolNativeAppKey}）" else "未配置"}",
                                style = MaterialTheme.typography.bodySmall
                            )
                            Text(
                                "账号凭据：${when {
                                    pState.authInvalid -> "已失效（需重新登录）"
                                    uiState.protocolHasCredentials -> "已就绪（来源 ${pState.source.ifBlank { "config" }}）"
                                    else -> "未登录"
                                }}",
                                style = MaterialTheme.typography.bodySmall
                            )
                            Text("设备标识：$maskedDev", style = MaterialTheme.typography.bodySmall)
                            if (pState.updatedAtIso.isNotBlank()) {
                                Text("凭据更新时间：${pState.updatedAtIso.take(19).replace('T', ' ')}", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }

                    if (uiState.protocolBusy) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            modifier = Modifier.weight(1f),
                            enabled = !uiState.protocolBusy,
                            onClick = { viewModel.fetchProtocolAppSecrets() }
                        ) {
                            Text("一键提密钥")
                        }
                        Button(
                            modifier = Modifier.weight(1f),
                            enabled = !uiState.protocolBusy,
                            onClick = { showGeetestDialog = true }
                        ) {
                            Text("滑块短信登录")
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            enabled = !uiState.protocolBusy,
                            onClick = {
                                val clip = onReadClipboard()
                                if (clip.isBlank()) {
                                    viewModel.setBanner("剪贴板为空，请先复制密钥或迁移 JSON")
                                } else {
                                    viewModel.importProtocolJson(clip)
                                }
                            }
                        ) {
                            Text("剪贴板导入")
                        }
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            onClick = { showManualJsonBox = !showManualJsonBox }
                        ) {
                            Text(if (showManualJsonBox) "收起粘贴框" else "手动粘贴 JSON")
                        }
                    }

                    if (showManualJsonBox) {
                        OutlinedTextField(
                            value = manualJsonInput,
                            onValueChange = { manualJsonInput = it },
                            label = { Text("粘贴 LYNKCO_APP_SECRETS 或 iOS/小火箭迁移 JSON") },
                            modifier = Modifier.fillMaxWidth(),
                            minLines = 3,
                            maxLines = 6
                        )
                        Button(
                            modifier = Modifier.fillMaxWidth(),
                            enabled = manualJsonInput.isNotBlank() && !uiState.protocolBusy,
                            onClick = {
                                viewModel.importProtocolJson(manualJsonInput)
                                manualJsonInput = ""
                                showManualJsonBox = false
                            }
                        ) {
                            Text("解析并加密保存")
                        }
                    }

                    OutlinedButton(
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { showClearSecretsConfirm = true }
                    ) {
                        Text("清除全部协议密钥与凭据", color = MaterialTheme.colorScheme.error)
                    }
                }
            }

            ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("协议任务参数", fontWeight = FontWeight.Bold)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("开启每日文章分享（免微信直接上报）", style = MaterialTheme.typography.bodyMedium)
                            Text("关闭后仅执行每日签到", style = MaterialTheme.typography.bodySmall)
                        }
                        Switch(
                            checked = cfg.protocolDoShare,
                            onCheckedChange = { v -> viewModel.updateConfig { it.copy(protocolDoShare = v) } }
                        )
                    }
                    OutlinedTextField(
                        value = draft.delaySecStr,
                        onValueChange = { s -> draft = draft.copy(delaySecStr = s.filter(Char::isDigit).take(2)) },
                        label = { Text("积分入账复查延迟秒数（0-30，默认 5）") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                }
            }
        } else {
            // Shizuku Unlock settings
            ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("解锁与自动息屏", fontWeight = FontWeight.Bold)
                    listOf(
                        UnlockMode.ABORT to "锁屏跳过（安全默认）",
                        UnlockMode.SWIPE to "无密码上滑解锁",
                        UnlockMode.PIN to "PIN 自动解锁（单次尝试 + 跨天熔断）"
                    ).forEach { (mode, label) ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(
                                selected = cfg.unlockMode == mode,
                                onClick = { viewModel.updateConfig { it.copy(unlockMode = mode) } }
                            )
                            Text(label, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    if (cfg.unlockMode == UnlockMode.PIN) {
                        OutlinedTextField(
                            value = draft.pinStr,
                            onValueChange = { s -> draft = draft.copy(pinStr = s.filter(Char::isDigit).take(12)) },
                            label = { Text("锁屏数字 PIN（Keystore 加密保存）") },
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(
                                checked = cfg.bouncerTrigger == BouncerTrigger.SWIPE_UP,
                                onCheckedChange = { swipe ->
                                    viewModel.updateConfig {
                                        it.copy(bouncerTrigger = if (swipe) BouncerTrigger.SWIPE_UP else BouncerTrigger.KEYCODE_ENTER)
                                    }
                                }
                            )
                            Text("上滑呼出密码框（取消则用确认键）", style = MaterialTheme.typography.bodySmall)
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(
                                checked = cfg.pressEnterAfterPin,
                                onCheckedChange = { v -> viewModel.updateConfig { it.copy(pressEnterAfterPin = v) } }
                            )
                            Text("输完 PIN 后按回车确认", style = MaterialTheme.typography.bodySmall)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = {
                                saveTextInputs(showToast = false)
                                viewModel.testUnlockIn5Seconds()
                            }) {
                                Text("保存并 5 秒实测解锁")
                            }
                            if (cfg.pinCircuitBreakerTripped) {
                                Button(onClick = { viewModel.resetPinCircuitBreaker() }) {
                                    Text("解除熔断")
                                }
                            }
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = cfg.lockAfterRun,
                            onCheckedChange = { v -> viewModel.updateConfig { it.copy(lockAfterRun = v) } }
                        )
                        Text("自动解锁的任务完成后自动息屏", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            // WeChat dual-engine share settings
            ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("微信双引擎分享策略", fontWeight = FontWeight.Bold)
                    listOf(
                        ShareMode.SMART_OCR_FIRST to "智能模式（离线 OCR 优先 + 标定兜底）",
                        ShareMode.OCR_ONLY to "纯离线 OCR 模式",
                        ShareMode.CALIBRATED_ONLY to "纯 4 点标定坐标模式",
                        ShareMode.SIGN_ONLY to "仅签到模式（不分享）"
                    ).forEach { (mode, label) ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(
                                selected = cfg.shareMode == mode,
                                onClick = { viewModel.updateConfig { it.copy(shareMode = mode) } }
                            )
                            Text(label, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    OutlinedTextField(
                        value = draft.chatStr,
                        onValueChange = { v -> draft = draft.copy(chatStr = v) },
                        label = { Text("目标聊天名称") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(
                            checked = cfg.allowStep1CalibratedFallback,
                            onCheckedChange = { v -> viewModel.updateConfig { it.copy(allowStep1CalibratedFallback = v) } }
                        )
                        Text("我已置顶目标聊天，允许步骤 1 在 OCR 漏字时回退标定点 1", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }

        // External push channels (shared)
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("多渠道推送通知（所有密钥本地加密）", fontWeight = FontWeight.Bold)
                OutlinedTextField(
                    value = draft.barkKey,
                    onValueChange = { v -> draft = draft.copy(barkKey = v) },
                    label = { Text("Bark Key") },
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = draft.barkGroup,
                        onValueChange = { v -> draft = draft.copy(barkGroup = v) },
                        label = { Text("Bark 分组") },
                        modifier = Modifier.weight(1f),
                        singleLine = true
                    )
                    OutlinedButton(onClick = {
                        val next = if (cfg.barkMethod == BarkMethod.GET) BarkMethod.POST else BarkMethod.GET
                        viewModel.updateConfig { it.copy(barkMethod = next) }
                    }) {
                        Text("方式: ${cfg.barkMethod.name}")
                    }
                    OutlinedButton(onClick = {
                        saveTextInputs(showToast = false)
                        viewModel.testNotificationChannel("bark")
                    }) {
                        Text("测试")
                    }
                }

                WebhookRow("飞书 Webhook", draft.feishuUrl, { draft = draft.copy(feishuUrl = it) }) {
                    saveTextInputs(showToast = false)
                    viewModel.testNotificationChannel("feishu")
                }

                WebhookRow("钉钉 Webhook", draft.dingUrl, { draft = draft.copy(dingUrl = it) }) {
                    saveTextInputs(showToast = false)
                    viewModel.testNotificationChannel("dingtalk")
                }

                WebhookRow("企业微信 Webhook", draft.wecomUrl, { draft = draft.copy(wecomUrl = it) }) {
                    saveTextInputs(showToast = false)
                    viewModel.testNotificationChannel("wecom")
                }

                Button(
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { saveTextInputs(showToast = true) }
                ) {
                    Text("保存全部输入配置")
                }
            }
        }

        // Maintenance, legal docs & help
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("维护、合规与帮助", fontWeight = FontWeight.Bold)
                Text(
                    "当前版本：v${BuildConfig.VERSION_NAME}（code ${BuildConfig.VERSION_CODE}）",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.SemiBold
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = !uiState.otaState.checking && !uiState.otaState.downloading,
                        onClick = { viewModel.checkForUpdate(manual = true) }
                    ) {
                        Text(if (uiState.otaState.checking) "检查更新中..." else "检查在线更新")
                    }
                    if (uiState.otaState.availableUpdate != null) {
                        OutlinedButton(onClick = { viewModel.openOtaDialog() }) {
                            Text("下载 v${uiState.otaState.availableUpdate.versionName}")
                        }
                    }
                }
                Text("机型保活指引：${oemGuide.brandTitle}", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                if (!isProtocol) {
                    Text(oemGuide.shizukuTips, style = MaterialTheme.typography.bodySmall)
                }
                OutlinedButton(
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { viewModel.openLegalViewer() }
                ) {
                    Text("查看风险提示、免责声明、用户协议与开源声明")
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!isProtocol) {
                        Button(onClick = onOpenRulesEditor) { Text("规则 JSON 热更新") }
                    }
                    OutlinedButton(onClick = { viewModel.openOnboarding() }) { Text("重新打开开箱向导") }
                }
                if (!isProtocol) {
                    OutlinedButton(onClick = {
                        context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    }) {
                        Text("系统无障碍设置（受限 ROM 手动兜底）")
                    }
                }
            }
        }
    }
}

@Composable
private fun WebhookRow(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    onTest: () -> Unit
) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            label = { Text(label) },
            visualTransformation = PasswordVisualTransformation(),
            modifier = Modifier.weight(1f),
            singleLine = true
        )
        OutlinedButton(onClick = onTest) { Text("测试") }
    }
}
