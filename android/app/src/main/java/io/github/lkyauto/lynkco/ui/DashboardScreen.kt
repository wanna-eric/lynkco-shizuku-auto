package io.github.lkyauto.lynkco.ui

import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.lkyauto.lynkco.BuildConfig
import io.github.lkyauto.lynkco.ota.OtaUpdatePolicy
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.ShareMode

@Composable
fun DashboardScreen(
    uiState: UiState,
    viewModel: MainViewModel,
    onNavigateCalibration: () -> Unit,
    onNavigateHistory: () -> Unit,
    onNavigateSettings: () -> Unit
) {
    val isProtocol = uiState.config.executionMode == ExecutionMode.PROTOCOL_API
    var showSwitchConfirm by remember { mutableStateOf(false) }
    var showGeetestDialog by remember { mutableStateOf(false) }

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

    if (showSwitchConfirm) {
        val targetMode = if (isProtocol) ExecutionMode.SHIZUKU_UI else ExecutionMode.PROTOCOL_API
        AlertDialog(
            onDismissRequest = { showSwitchConfirm = false },
            title = {
                Text(if (targetMode == ExecutionMode.PROTOCOL_API) "切换至直连协议模式？" else "切换至 Shizuku 控屏模式？")
            },
            text = {
                Text(
                    if (targetMode == ExecutionMode.PROTOCOL_API) {
                        "直连协议模式无需 Shizuku、无需微信、无需亮屏解锁。\n\n" +
                            "注意：领克同账号仅限单设备登录，在协议模式登录会顶掉官方领克 App 的登录态。您原有的 Shizuku 配置与微信 4 点标定将被完整保留。"
                    } else {
                        "Shizuku 控屏模式复用本机官方领克 App，不会互踢，但需要保持 Shizuku 在线。您原有的协议签名密钥与凭据将被完整保留。"
                    }
                )
            },
            confirmButton = {
                Button(onClick = {
                    showSwitchConfirm = false
                    viewModel.switchExecutionMode(targetMode)
                }) {
                    Text("确认切换")
                }
            },
            dismissButton = {
                TextButton(onClick = { showSwitchConfirm = false }) {
                    Text("取消")
                }
            }
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        // Active mode banner + one-tap switcher
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (isProtocol) "当前方案：直连协议模式" else "当前方案：Shizuku 控屏模式",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onPrimaryContainer
                    )
                    Text(
                        text = if (isProtocol) {
                            "免 Shizuku · 免微信 · 后台静默（单设备互斥登录）"
                        } else {
                            "复用官方 App · 不互踢 · 适合主力控车机"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onPrimaryContainer
                    )
                }
                OutlinedButton(onClick = { showSwitchConfirm = true }) {
                    Text("切换模式")
                }
            }
        }

        // Optional OTA update card
        val pendingUpdate = uiState.otaState.availableUpdate
        if (pendingUpdate != null && OtaUpdatePolicy.shouldShowDashboardBanner(
                manifest = pendingUpdate,
                currentVersionCode = BuildConfig.VERSION_CODE,
                deviceSdkInt = Build.VERSION.SDK_INT,
                dismissedVersionCode = uiState.config.dismissedOtaVersionCode
            )
        ) {
            ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = "发现新版本 v${pendingUpdate.versionName}（当前 v${BuildConfig.VERSION_NAME}）",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.primary
                    )
                    if (pendingUpdate.releaseNotes.isNotBlank()) {
                        Text(
                            text = pendingUpdate.releaseNotes,
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { viewModel.openOtaDialog() }) {
                            Text("立即更新")
                        }
                        TextButton(onClick = { viewModel.dismissOtaBanner(pendingUpdate.versionCode) }) {
                            Text("忽略此版")
                        }
                    }
                }
            }
        }

        // Mode-specific critical alert banner
        if (isProtocol && uiState.protocolState.authInvalid) {
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "协议登录态已失效（可能被官方 App 顶下线）",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.error
                    )
                    Text(
                        uiState.protocolState.authInvalidReason.ifBlank {
                            "请重新登录协议账号，或切换为 Shizuku 控屏模式以保持官方 App 在线。"
                        },
                        style = MaterialTheme.typography.bodySmall
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { showGeetestDialog = true }) {
                            Text("重新登录")
                        }
                        OutlinedButton(onClick = { viewModel.switchExecutionMode(ExecutionMode.SHIZUKU_UI) }) {
                            Text("切回 Shizuku")
                        }
                    }
                }
            }
        } else if (!isProtocol && uiState.config.pinCircuitBreakerTripped) {
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "PIN 自动解锁安全熔断已触发",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.error
                    )
                    Text(
                        "上次自动 PIN 解锁失败（${uiState.config.pinCircuitBreakerReason.ifBlank { "密码不匹配或锁屏异常" }}），已自动降级为锁屏跳过防止多天累计输错锁机。",
                        style = MaterialTheme.typography.bodySmall
                    )
                    Button(onClick = { viewModel.resetPinCircuitBreaker() }) {
                        Text("我已核对密码，解除熔断")
                    }
                }
            }
        }

        // Top status summary card
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("今日任务概览", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    TextButton(onClick = { viewModel.refreshAll() }) { Text("刷新") }
                }
                Text(
                    text = if (uiState.todayDone.done) {
                        "今日已完成（签到：${uiState.todayDone.signStatus} / 分享：${uiState.todayDone.shareStatus}）"
                    } else {
                        "今日待执行"
                    },
                    color = if (uiState.todayDone.done) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.secondary,
                    fontWeight = FontWeight.SemiBold
                )

                if (isProtocol) {
                    val keyBadge = if (uiState.protocolHasSignSecrets) "已就绪" else "未配置"
                    val credBadge = when {
                        uiState.protocolState.authInvalid -> "已失效（需重登）"
                        uiState.protocolHasCredentials -> "已就绪（30 天滚动续期）"
                        else -> "未登录"
                    }
                    Text("协议就绪度：签名密钥 $keyBadge · 账号凭据 $credBadge", style = MaterialTheme.typography.bodyMedium)
                    val pState = uiState.protocolState
                    if (pState.lastPointAfter.isNotBlank() || pState.lastContinueDays != null) {
                        Text(
                            "最近统计：Co 积分 ${pState.lastPointAfter.ifBlank { "-" }} · 能量体 ${pState.lastGrowthAfter.ifBlank { "-" }} · 连签 ${pState.lastContinueDays ?: "-"} 天",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                } else {
                    val shizukuText = when {
                        uiState.shizukuRunning && uiState.shizukuGranted -> "在线已授权"
                        uiState.shizukuRunning -> "在线未授权"
                        else -> "未运行（请启动 Shizuku）"
                    }
                    Text("Shizuku 状态：$shizukuText", style = MaterialTheme.typography.bodyMedium)
                }

                Text("下次定时唤醒：${uiState.nextTriggerText}", style = MaterialTheme.typography.bodyMedium)
                val keepAliveText = when {
                    !uiState.config.keepAliveEnabled -> "按需冷启动（未常驻）"
                    uiState.isKeepAliveRunning -> "常驻通知保活运行中"
                    else -> "已开启常驻保活（待启动）"
                }
                Text("后台保活：$keepAliveText", style = MaterialTheme.typography.bodySmall)

                if (isProtocol) {
                    Text(
                        "分享策略：${if (uiState.config.protocolDoShare) "每日签到 + 协议文章分享（免微信）" else "仅签到模式"}",
                        style = MaterialTheme.typography.bodySmall
                    )
                } else {
                    val shareLabel = when (uiState.config.shareMode) {
                        ShareMode.SMART_OCR_FIRST -> "智能模式（OCR 优先 + 标定兜底）"
                        ShareMode.OCR_ONLY -> "纯离线 OCR 模式"
                        ShareMode.CALIBRATED_ONLY -> "纯 4 点标定模式"
                        ShareMode.SIGN_ONLY -> "仅签到模式"
                    }
                    val calBadge = if (uiState.calibrationProfile?.isComplete() == true) "已标定 4/4" else "未标定"
                    Text("分享策略：$shareLabel · $calBadge", style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        // Live progress indicator
        if (uiState.isRunning || uiState.protocolBusy) {
            ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(if (uiState.isRunning) "自动化任务执行中..." else "正在请求领克接口...", fontWeight = FontWeight.SemiBold)
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    if (uiState.liveStage.isNotBlank()) {
                        Text("当前阶段：${uiState.liveStage}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }

        // Quick action buttons
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("快捷操作", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        modifier = Modifier.weight(1f),
                        enabled = !uiState.isRunning && !uiState.protocolBusy,
                        onClick = { viewModel.runWorkflowNow(forceRun = false, signOnlyOverride = false) }
                    ) {
                        Text("立即执行")
                    }
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        enabled = !uiState.isRunning && !uiState.protocolBusy,
                        onClick = { viewModel.runWorkflowNow(forceRun = true, signOnlyOverride = false) }
                    ) {
                        Text("强制重跑")
                    }
                }
                if (isProtocol) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            enabled = !uiState.isRunning && !uiState.protocolBusy,
                            onClick = { viewModel.queryProtocolStatusOnly() }
                        ) {
                            Text("只读查状态")
                        }
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            enabled = !uiState.protocolBusy,
                            onClick = {
                                if (!uiState.protocolHasSignSecrets) {
                                    onNavigateSettings()
                                } else {
                                    showGeetestDialog = true
                                }
                            }
                        ) {
                            Text(if (uiState.protocolHasCredentials) "重登/更新凭据" else "登录/配密钥")
                        }
                    }
                } else {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            enabled = !uiState.isRunning,
                            onClick = { viewModel.runWorkflowNow(forceRun = true, signOnlyOverride = true) }
                        ) {
                            Text("仅签到执行")
                        }
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            onClick = onNavigateCalibration
                        ) {
                            Text("微信 4 点标定")
                        }
                    }
                }
            }
        }

        // Inline read-only status snapshot (Protocol mode)
        if (isProtocol) {
            uiState.protocolStatusSnapshot?.let { snap ->
                ElevatedCard(modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("线上实时状态（只读）", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                        Text(
                            "签到：${if (snap.alreadySigned) "今日已签到" else "今日待签到"} · 连签：${snap.continueDays ?: "-"} 天",
                            style = MaterialTheme.typography.bodySmall
                        )
                        Text(
                            "Co 积分：${snap.coPoints} · 能量体：${snap.growthLevel} ${snap.growthValue}",
                            style = MaterialTheme.typography.bodySmall
                        )
                        if (snap.tasksSummary.isNotEmpty()) {
                            Text("任务：${snap.tasksSummary.take(4).joinToString("；")}", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }

        // Recent runs preview
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("最近执行记录", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    TextButton(onClick = onNavigateHistory) { Text("查看全部") }
                }
                if (uiState.recentRuns.isEmpty()) {
                    Text("暂无执行记录，点击上方「立即执行」进行首次运行。", style = MaterialTheme.typography.bodySmall)
                } else {
                    uiState.recentRuns.take(3).forEach { rec ->
                        val modeTag = if (rec.engineMode == ExecutionMode.PROTOCOL_API.name) "[协议]" else "[Shizuku]"
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    "$modeTag ${rec.startedAtIso.take(19).replace('T', ' ')}  [${rec.status}]",
                                    fontWeight = FontWeight.SemiBold,
                                    style = MaterialTheme.typography.bodyMedium
                                )
                                Text(
                                    "签到：${rec.signStatus.ifBlank { "-" }} · 分享：${rec.shareStatus.ifBlank { "-" }}",
                                    style = MaterialTheme.typography.bodySmall
                                )
                                if (rec.coPoints.isNotBlank() || rec.energy.isNotBlank()) {
                                    Text(
                                        "Co 积分：${rec.coPoints.ifBlank { "-" }} · 能量体：${rec.energy.ifBlank { "-" }}",
                                        style = MaterialTheme.typography.bodySmall
                                    )
                                }
                                if (rec.error.isNotBlank()) {
                                    Text(
                                        rec.error,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.error
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
