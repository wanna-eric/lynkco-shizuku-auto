package io.github.lkyauto.lynkco.ui

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import io.github.lkyauto.lynkco.shizuku.ShizukuBridge
import io.github.lkyauto.lynkco.state.BouncerTrigger
import io.github.lkyauto.lynkco.state.CURRENT_LEGAL_CONSENT_VERSION
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.ShareMode
import io.github.lkyauto.lynkco.state.UnlockMode

@Composable
fun OnboardingFlow(
    uiState: UiState,
    viewModel: MainViewModel,
    onRequestNotificationPermission: () -> Unit,
    onOpenCalibration: () -> Unit,
    onReadClipboard: () -> String,
    onExitApp: () -> Unit,
    onCompleted: () -> Unit
) {
    val context = LocalContext.current
    val initialStep = if (uiState.config.legalConsentVersion < CURRENT_LEGAL_CONSENT_VERSION) 1 else 2
    var step by remember { mutableIntStateOf(initialStep) }
    val oemGuide = remember { OemGuideHelper.guideForManufacturer(Build.MANUFACTURER) }
    var showRebootTips by remember { mutableStateOf(false) }
    var showGeetestDialog by remember { mutableStateOf(false) }
    var showManualJsonBox by remember { mutableStateOf(false) }
    var manualJsonInput by remember { mutableStateOf("") }

    val totalSteps = 6
    val mode = uiState.config.executionMode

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

    // Step 1: Mandatory full-screen legal consent gate (no skip button!)
    if (step == 1) {
        LegalConsentScreen(
            isUpgradeGate = false,
            readOnly = false,
            onAccept = {
                viewModel.acceptLegalConsent()
                step = 2
            },
            onDeclineExit = onExitApp
        )
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(
            text = "开箱引导（步骤 $step / $totalSteps）",
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold
        )
        LinearProgressIndicator(
            progress = { step.toFloat() / totalSteps.toFloat() },
            modifier = Modifier.fillMaxWidth()
        )

        when (step) {
            2 -> {
                ModeSelectionStep(
                    selectedMode = mode,
                    onSelectMode = { chosen ->
                        viewModel.switchExecutionMode(chosen, showToast = false)
                    }
                )
            }

            3 -> {
                if (mode == ExecutionMode.SHIZUKU_UI) {
                    ShizukuConnectStep(
                        uiState = uiState,
                        viewModel = viewModel,
                        showRebootTips = showRebootTips,
                        onToggleRebootTips = { showRebootTips = !showRebootTips }
                    )
                } else {
                    PermissionsKeepAliveStep(
                        stepNumber = 3,
                        uiState = uiState,
                        viewModel = viewModel,
                        oemGuide = oemGuide,
                        showShizukuTips = false,
                        onRequestNotificationPermission = onRequestNotificationPermission
                    )
                }
            }

            4 -> {
                if (mode == ExecutionMode.SHIZUKU_UI) {
                    PermissionsKeepAliveStep(
                        stepNumber = 4,
                        uiState = uiState,
                        viewModel = viewModel,
                        oemGuide = oemGuide,
                        showShizukuTips = true,
                        onRequestNotificationPermission = onRequestNotificationPermission
                    )
                } else {
                    ProtocolSecretsAndLoginStep(
                        uiState = uiState,
                        viewModel = viewModel,
                        showManualJsonBox = showManualJsonBox,
                        onToggleManualJsonBox = { showManualJsonBox = !showManualJsonBox },
                        manualJsonInput = manualJsonInput,
                        onManualJsonChange = { manualJsonInput = it },
                        onOpenGeetestLogin = { showGeetestDialog = true },
                        onImportClipboard = {
                            val clip = onReadClipboard()
                            if (clip.isBlank()) {
                                viewModel.setBanner("剪贴板为空，请先复制签名密钥或迁移 JSON")
                            } else {
                                viewModel.importProtocolJson(clip)
                            }
                        }
                    )
                }
            }

            5 -> {
                if (mode == ExecutionMode.SHIZUKU_UI) {
                    ShizukuScheduleUnlockShareStep(
                        uiState = uiState,
                        viewModel = viewModel,
                        onOpenCalibration = onOpenCalibration
                    )
                } else {
                    ProtocolScheduleShareStep(
                        uiState = uiState,
                        viewModel = viewModel
                    )
                }
            }

            6 -> {
                FinalTestRunStep(
                    mode = mode,
                    uiState = uiState,
                    viewModel = viewModel
                )
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                OutlinedButton(onClick = { step = (step - 1).coerceAtLeast(1) }) {
                    Text(if (step == 2) "查看声明" else "上一步")
                }
                if (LegalConsentContent.canSkipOnboardingAtStep(step)) {
                    TextButton(onClick = onCompleted) { Text("跳过向导") }
                }
            }

            if (step < totalSteps) {
                Button(onClick = { step++ }) { Text("下一步") }
            } else {
                Button(onClick = onCompleted) { Text("完成引导并进入主页") }
            }
        }
    }
}

@Composable
private fun ModeSelectionStep(
    selectedMode: ExecutionMode,
    onSelectMode: (ExecutionMode) -> Unit
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("第 2 步 · 选择运行方案", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(
                "领克同账号仅允许单设备登录。请结合当前手机是否为日常主力控车机进行选择（进入主页后随时可一键切换，且两套配置互不清空）：",
                style = MaterialTheme.typography.bodySmall
            )

            // Option A: Shizuku UI
            val shizukuSelected = selectedMode == ExecutionMode.SHIZUKU_UI
            OutlinedCard(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onSelectMode(ExecutionMode.SHIZUKU_UI) },
                border = BorderStroke(
                    width = if (shizukuSelected) 2.dp else 1.dp,
                    color = if (shizukuSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                ),
                colors = CardDefaults.outlinedCardColors(
                    containerColor = if (shizukuSelected) {
                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.35f)
                    } else {
                        MaterialTheme.colorScheme.surface
                    }
                )
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(
                            selected = shizukuSelected,
                            onClick = { onSelectMode(ExecutionMode.SHIZUKU_UI) }
                        )
                        Column {
                            Text("方案一：Shizuku 控屏模式（主力控车机推荐）", fontWeight = FontWeight.Bold)
                            Text("复用本机官方领克 App，绝不顶掉控车/蓝牙钥匙登录态", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                    Text("• 优点：与官方领克 App 共存不互踢，抗接口风控能力强。", style = MaterialTheme.typography.bodySmall)
                    Text("• 前置：需要安装并激活 Shizuku，分享积分需经微信转发（内置离线 OCR + 标定兜底）。", style = MaterialTheme.typography.bodySmall)
                }
            }

            // Option B: Direct Protocol API
            val protoSelected = selectedMode == ExecutionMode.PROTOCOL_API
            OutlinedCard(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onSelectMode(ExecutionMode.PROTOCOL_API) },
                border = BorderStroke(
                    width = if (protoSelected) 2.dp else 1.dp,
                    color = if (protoSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                ),
                colors = CardDefaults.outlinedCardColors(
                    containerColor = if (protoSelected) {
                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.35f)
                    } else {
                        MaterialTheme.colorScheme.surface
                    }
                )
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(
                            selected = protoSelected,
                            onClick = { onSelectMode(ExecutionMode.PROTOCOL_API) }
                        )
                        Column {
                            Text("方案二：直连协议模式（免 Shizuku / 免微信）", fontWeight = FontWeight.Bold)
                            Text("后台数秒静默完成签到与分享，无需亮屏、无需存 PIN", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                    Text("• 优点：无需 Shizuku、无需无障碍、无需微信转发，不占屏幕，直接查真实入账积分。", style = MaterialTheme.typography.bodySmall)
                    Card(
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.6f)
                        ),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = "注意（单设备互踢）：在本应用登录协议账号会顶掉同账号在官方领克 App 的登录态；反之重登官方 App 也会使本模式失效。适合备用机、不常开官方 App 或接受单端登录的用户。",
                            modifier = Modifier.padding(8.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ShizukuConnectStep(
    uiState: UiState,
    viewModel: MainViewModel,
    showRebootTips: Boolean,
    onToggleRebootTips: () -> Unit
) {
    val context = LocalContext.current
    val statusLabel = when {
        !uiState.shizukuInstalled -> "未安装 Shizuku"
        !uiState.shizukuRunning -> "已安装，但 Shizuku 服务未启动"
        !uiState.shizukuGranted -> "Shizuku 已启动，等待授权"
        else -> "Shizuku 已就绪"
    }
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("第 3 步 · 连接 Shizuku", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text("当前状态：$statusLabel", color = MaterialTheme.colorScheme.primary)
            Text(
                "本模式通过 Shizuku 获取 shell（UID 2000）权限实现无线零 PC 控屏，复用本机官方领克 App 不互踢。",
                style = MaterialTheme.typography.bodySmall
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = {
                    val launch = context.packageManager.getLaunchIntentForPackage(ShizukuBridge.SHIZUKU_PACKAGE)
                    if (launch != null) {
                        context.startActivity(launch)
                    } else {
                        context.startActivity(
                            Intent(Intent.ACTION_VIEW, Uri.parse("https://shizuku.rikka.app/zh-hans/download/"))
                        )
                    }
                }) {
                    Text(if (uiState.shizukuInstalled) "打开 Shizuku" else "下载 Shizuku")
                }
                if (uiState.shizukuRunning && !uiState.shizukuGranted) {
                    Button(onClick = { viewModel.requestShizukuPermission() }) {
                        Text("一键授权")
                    }
                }
                OutlinedButton(onClick = { viewModel.refreshAll() }) {
                    Text("刷新状态")
                }
            }

            if (uiState.shizukuGranted) {
                OutlinedButton(onClick = { viewModel.probeShizukuCapabilities() }) {
                    Text("执行 ROM 能力实测探针")
                }
            }

            uiState.capabilityProbe?.let { probe ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("探针结果", fontWeight = FontWeight.SemiBold)
                        Text(probe.detail, style = MaterialTheme.typography.bodySmall)
                        if (!probe.canWriteSecureSettings || !probe.canInjectInput) {
                            TextButton(onClick = {
                                context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                            }) {
                                Text("前往系统无障碍设置开启兜底服务")
                            }
                        }
                    }
                }
            }

            TextButton(onClick = onToggleRebootTips) {
                Text(if (showRebootTips) "收起重启后无线调试激活说明" else "查看非 Root 重启后如何通过无线调试激活 Shizuku")
            }
            if (showRebootTips) {
                Text(
                    "1. 开启系统「开发者选项」→ 开启「无线调试」。\n" +
                        "2. 打开 Shizuku → 点击「通过无线调试启动」→ 首次需点「配对」输入通知栏 6 位配对码。\n" +
                        "3. 后续手机重启后，只需再次打开 Shizuku 点「启动」即可（若忘记激活，定时触发时本应用也会立刻发送通知提醒）。",
                    style = MaterialTheme.typography.bodySmall
                )
            }
        }
    }
}

@Composable
private fun PermissionsKeepAliveStep(
    stepNumber: Int,
    uiState: UiState,
    viewModel: MainViewModel,
    oemGuide: OemGuide,
    showShizukuTips: Boolean,
    onRequestNotificationPermission: () -> Unit
) {
    val context = LocalContext.current
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("第 $stepNumber 步 · 定时与后台保活权限", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)

            PermissionRow(
                title = "通知权限（结果与失效告警）",
                granted = uiState.hasNotificationPermission,
                onAction = onRequestNotificationPermission
            )
            PermissionRow(
                title = "精确闹钟权限（每日准时唤醒）",
                granted = uiState.canScheduleExactAlarms,
                onAction = {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        context.startActivity(
                            Intent(
                                Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                Uri.parse("package:${context.packageName}")
                            )
                        )
                    }
                }
            )
            PermissionRow(
                title = "忽略电池优化（防止夜间被杀）",
                granted = uiState.ignoringBatteryOptimizations,
                onAction = {
                    runCatching {
                        context.startActivity(
                            Intent(
                                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                Uri.parse("package:${context.packageName}")
                            )
                        )
                    }.onFailure {
                        context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                    }
                }
            )

            Spacer(Modifier.height(4.dp))
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("已识别机型保活指引：${oemGuide.brandTitle}", fontWeight = FontWeight.SemiBold)
                    oemGuide.keepAliveSteps.forEach { line ->
                        Text("• $line", style = MaterialTheme.typography.bodySmall)
                    }
                    if (showShizukuTips) {
                        Text("Shizuku 提示：${oemGuide.shizukuTips}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            OutlinedButton(onClick = { viewModel.refreshAll() }) {
                Text("重新检测权限状态")
            }
        }
    }
}

@Composable
private fun ProtocolSecretsAndLoginStep(
    uiState: UiState,
    viewModel: MainViewModel,
    showManualJsonBox: Boolean,
    onToggleManualJsonBox: () -> Unit,
    manualJsonInput: String,
    onManualJsonChange: (String) -> Unit,
    onOpenGeetestLogin: () -> Unit,
    onImportClipboard: () -> Unit
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("第 4 步 · 获取签名密钥与账号登录", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(
                "全程免抓包、免电脑，仅需 2 步完成初始化（密钥与 30 天 RefreshToken 全部通过 Android Keystore 加密存在本机）：",
                style = MaterialTheme.typography.bodySmall
            )

            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        "① 签名密钥：${if (uiState.protocolHasSignSecrets) "已就绪（Key ${uiState.config.protocolNativeAppKey}）" else "未配置"}",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold
                    )
                    Text(
                        "② 账号凭据：${if (uiState.protocolHasCredentials && !uiState.protocolState.authInvalid) "已登录（30 天自动续期）" else if (uiState.protocolState.authInvalid) "需重新登录" else "未登录"}",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.SemiBold
                    )
                }
            }

            if (uiState.protocolBusy) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            }

            Button(
                modifier = Modifier.fillMaxWidth(),
                enabled = !uiState.protocolBusy,
                onClick = { viewModel.fetchProtocolAppSecrets() }
            ) {
                Text("① 一键获取签名密钥（本机领克 APK / 官方切片）")
            }

            Button(
                modifier = Modifier.fillMaxWidth(),
                enabled = !uiState.protocolBusy,
                onClick = onOpenGeetestLogin
            ) {
                Text("② 极验滑块 + 短信验证码登录（免抓包）")
            }

            OutlinedButton(
                modifier = Modifier.fillMaxWidth(),
                enabled = !uiState.protocolBusy,
                onClick = onImportClipboard
            ) {
                Text("从剪贴板一键导入配置（兼容 iOS / PC 迁移 JSON）")
            }

            TextButton(onClick = onToggleManualJsonBox) {
                Text(if (showManualJsonBox) "收起手动粘贴 JSON" else "展开手动粘贴 LYNKCO_APP_SECRETS / 迁移 JSON")
            }

            if (showManualJsonBox) {
                OutlinedTextField(
                    value = manualJsonInput,
                    onValueChange = onManualJsonChange,
                    label = { Text("粘贴 JSON（如 {\"nativeAppKey\":\"...\",\"nativeAppSecret\":\"...\"}）") },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 3,
                    maxLines = 6
                )
                Button(
                    modifier = Modifier.fillMaxWidth(),
                    enabled = manualJsonInput.isNotBlank() && !uiState.protocolBusy,
                    onClick = {
                        viewModel.importProtocolJson(manualJsonInput)
                        onManualJsonChange("")
                    }
                ) {
                    Text("解析并加密保存")
                }
            }
        }
    }
}

@Composable
private fun ProtocolScheduleShareStep(
    uiState: UiState,
    viewModel: MainViewModel
) {
    val cfg = uiState.config
    var hourText by remember { mutableStateOf(cfg.scheduleHour.toString().padStart(2, '0')) }
    var minText by remember { mutableStateOf(cfg.scheduleMinute.toString().padStart(2, '0')) }
    var barkInput by remember { mutableStateOf(cfg.barkKey) }

    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("第 5 步 · 定时、分享开关与通知配置", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)

            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("每日定时自动执行", modifier = Modifier.weight(1f))
                Switch(
                    checked = cfg.scheduleEnabled,
                    onCheckedChange = { v -> viewModel.updateConfig { it.copy(scheduleEnabled = v) } }
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = hourText,
                    onValueChange = { s -> hourText = s.filter(Char::isDigit).take(2) },
                    label = { Text("时 (0-23)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                    singleLine = true
                )
                OutlinedTextField(
                    value = minText,
                    onValueChange = { s -> minText = s.filter(Char::isDigit).take(2) },
                    label = { Text("分 (0-59)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                    singleLine = true
                )
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("开启每日文章分享（免微信直接上报）", fontWeight = FontWeight.Medium)
                    Text("关闭后将只执行每日签到，不触发文章分享上报", style = MaterialTheme.typography.bodySmall)
                }
                Switch(
                    checked = cfg.protocolDoShare,
                    onCheckedChange = { v -> viewModel.updateConfig { it.copy(protocolDoShare = v) } }
                )
            }

            OutlinedTextField(
                value = barkInput,
                onValueChange = { barkInput = it },
                label = { Text("可选：Bark Key（默认已开启本地系统通知，可留空）") },
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )

            Button(
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    val h = hourText.toIntOrNull()?.coerceIn(0, 23) ?: cfg.scheduleHour
                    val m = minText.toIntOrNull()?.coerceIn(0, 59) ?: cfg.scheduleMinute
                    viewModel.updateConfig {
                        it.copy(
                            scheduleHour = h,
                            scheduleMinute = m,
                            barkKey = barkInput.trim()
                        )
                    }
                    viewModel.setBanner("第 5 步配置已加密保存")
                }
            ) {
                Text("保存本页输入配置")
            }
        }
    }
}

@Composable
private fun ShizukuScheduleUnlockShareStep(
    uiState: UiState,
    viewModel: MainViewModel,
    onOpenCalibration: () -> Unit
) {
    val cfg = uiState.config
    var hourText by remember { mutableStateOf(cfg.scheduleHour.toString().padStart(2, '0')) }
    var minText by remember { mutableStateOf(cfg.scheduleMinute.toString().padStart(2, '0')) }
    var pinInput by remember { mutableStateOf(cfg.unlockPin) }
    var targetChat by remember { mutableStateOf(cfg.wechatTargetChat) }
    var barkInput by remember { mutableStateOf(cfg.barkKey) }

    fun persistStep5Inputs() {
        val h = hourText.toIntOrNull()?.coerceIn(0, 23) ?: cfg.scheduleHour
        val m = minText.toIntOrNull()?.coerceIn(0, 59) ?: cfg.scheduleMinute
        viewModel.updateConfig {
            it.copy(
                scheduleHour = h,
                scheduleMinute = m,
                unlockPin = pinInput.filter(Char::isDigit).take(12),
                pinCircuitBreakerTripped = false,
                wechatTargetChat = targetChat.trim().ifEmpty { "文件传输助手" },
                barkKey = barkInput.trim()
            )
        }
    }

    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("第 5 步 · 定时、解锁与微信分享配置", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)

            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("每日定时执行", modifier = Modifier.weight(1f))
                Switch(
                    checked = cfg.scheduleEnabled,
                    onCheckedChange = { v -> viewModel.updateConfig { it.copy(scheduleEnabled = v) } }
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = hourText,
                    onValueChange = { s -> hourText = s.filter(Char::isDigit).take(2) },
                    label = { Text("时 (0-23)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                    singleLine = true
                )
                OutlinedTextField(
                    value = minText,
                    onValueChange = { s -> minText = s.filter(Char::isDigit).take(2) },
                    label = { Text("分 (0-59)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.weight(1f),
                    singleLine = true
                )
            }

            Text("锁屏处理模式", fontWeight = FontWeight.SemiBold)
            listOf(
                UnlockMode.ABORT to "锁屏跳过（默认，最安全，不保存密码）",
                UnlockMode.SWIPE to "无密码上滑解锁",
                UnlockMode.PIN to "PIN 自动解锁（单次尝试 + 首次失败跨天熔断）"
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
                    value = pinInput,
                    onValueChange = { s -> pinInput = s.filter(Char::isDigit).take(12) },
                    label = { Text("数字锁屏 PIN（Keystore 本地加密保存）") },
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
                    Text("上滑呼出密码框（取消勾选则用确认键，适合 Pixel）", style = MaterialTheme.typography.bodySmall)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = cfg.pressEnterAfterPin,
                        onCheckedChange = { enter -> viewModel.updateConfig { it.copy(pressEnterAfterPin = enter) } }
                    )
                    Text("输完 PIN 后按回车确认（输满自动解锁的机型请关闭）", style = MaterialTheme.typography.bodySmall)
                }
                OutlinedButton(onClick = {
                    persistStep5Inputs()
                    viewModel.testUnlockIn5Seconds()
                }) {
                    Text("保存并 5 秒后息屏实测解锁")
                }
            }

            Spacer(Modifier.height(4.dp))
            Text("微信分享模式（双引擎互为兜底）", fontWeight = FontWeight.SemiBold)
            listOf(
                ShareMode.SMART_OCR_FIRST to "智能模式（推荐）：离线中文 OCR 优先 + 已标定坐标兜底",
                ShareMode.OCR_ONLY to "纯离线 OCR 模式（零标定，不触碰坐标）",
                ShareMode.CALIBRATED_ONLY to "纯 4 点标定坐标模式",
                ShareMode.SIGN_ONLY to "仅签到模式（跳过微信分享）"
            ).forEach { (mode, label) ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(
                        selected = cfg.shareMode == mode,
                        onClick = { viewModel.updateConfig { it.copy(shareMode = mode) } }
                    )
                    Text(label, style = MaterialTheme.typography.bodySmall)
                }
            }

            if (cfg.shareMode != ShareMode.SIGN_ONLY) {
                OutlinedTextField(
                    value = targetChat,
                    onValueChange = { v -> targetChat = v },
                    label = { Text("微信目标聊天名称（推荐置顶「文件传输助手」）") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                OutlinedButton(onClick = {
                    persistStep5Inputs()
                    onOpenCalibration()
                }) {
                    Text("保存并去完成微信 4 点标定（可选兜底）")
                }
            }

            OutlinedTextField(
                value = barkInput,
                onValueChange = { v -> barkInput = v },
                label = { Text("可选：Bark Key（默认已开启本地系统通知，可留空）") },
                visualTransformation = PasswordVisualTransformation(),
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )
            Button(
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    persistStep5Inputs()
                    viewModel.setBanner("第 5 步配置已加密保存")
                }
            ) {
                Text("保存本页输入配置")
            }
        }
    }
}

@Composable
private fun FinalTestRunStep(
    mode: ExecutionMode,
    uiState: UiState,
    viewModel: MainViewModel
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("第 6 步 · 一键试跑验收", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(
                if (mode == ExecutionMode.PROTOCOL_API) {
                    "当前为「直连协议模式」：点击下方按钮可在后台静默查验线上状态或试跑签到与免微信文章分享。"
                } else {
                    "当前为「Shizuku 控屏模式」：点击下方按钮立即试跑一次，实时观察领克签到与微信分享闭环。"
                },
                style = MaterialTheme.typography.bodySmall
            )
            if (uiState.isRunning || uiState.protocolBusy) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                if (uiState.liveStage.isNotBlank()) {
                    Text("正在执行阶段：${uiState.liveStage}", color = MaterialTheme.colorScheme.primary)
                }
            }
            if (mode == ExecutionMode.PROTOCOL_API) {
                OutlinedButton(
                    modifier = Modifier.fillMaxWidth(),
                    enabled = !uiState.isRunning && !uiState.protocolBusy,
                    onClick = { viewModel.queryProtocolStatusOnly() }
                ) {
                    Text("只读查验线上状态（不签到、不写今日锁）")
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    modifier = Modifier.weight(1f),
                    enabled = !uiState.isRunning && !uiState.protocolBusy,
                    onClick = { viewModel.runWorkflowNow(forceRun = true, signOnlyOverride = false) }
                ) {
                    Text("执行完整测试")
                }
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    enabled = !uiState.isRunning && !uiState.protocolBusy,
                    onClick = { viewModel.runWorkflowNow(forceRun = true, signOnlyOverride = true) }
                ) {
                    Text("仅测试签到")
                }
            }

            uiState.protocolStatusSnapshot?.takeIf { mode == ExecutionMode.PROTOCOL_API }?.let { snap ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("只读线上查验结果", fontWeight = FontWeight.SemiBold)
                        Text("签到状态：${if (snap.alreadySigned) "今日已签到" else "今日待签到"} · 连签 ${snap.continueDays ?: "-"} 天", style = MaterialTheme.typography.bodySmall)
                        Text("Co 积分：${snap.coPoints} · 能量体：${snap.growthLevel} ${snap.growthValue}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            uiState.lastRunResult?.let { rec ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("最近试跑结果：${rec.status}", fontWeight = FontWeight.SemiBold)
                        Text("签到：${rec.signStatus} ${rec.signDetail}", style = MaterialTheme.typography.bodySmall)
                        Text("分享：${rec.shareStatus} ${rec.shareDetail}", style = MaterialTheme.typography.bodySmall)
                        if (rec.coPoints.isNotBlank() || rec.energy.isNotBlank()) {
                            Text("Co 积分：${rec.coPoints.ifBlank { "-" }} · 能量体：${rec.energy.ifBlank { "-" }}", style = MaterialTheme.typography.bodySmall)
                        }
                        if (rec.error.isNotBlank()) {
                            Text("错误：${rec.error}", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PermissionRow(
    title: String,
    granted: Boolean,
    onAction: () -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyMedium)
            Text(
                if (granted) "已就绪" else "未开启",
                style = MaterialTheme.typography.bodySmall,
                color = if (granted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error
            )
        }
        if (!granted) {
            OutlinedButton(onClick = onAction) {
                Text("去开启")
            }
        }
    }
}
