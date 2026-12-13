package io.github.lkyauto.lynkco.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.github.lkyauto.lynkco.calibration.CalibrationPoint
import io.github.lkyauto.lynkco.calibration.WeChatStep
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun CalibrationScreen(
    uiState: UiState,
    viewModel: MainViewModel,
    onPickImageForStep: (WeChatStep) -> Unit
) {
    var selectedStepIndex by remember { mutableIntStateOf(1) }
    var showFlowGuide by remember { mutableStateOf(true) }
    val draftPoints = remember(uiState.calibrationProfile) {
        mutableStateMapOf<Int, CalibrationPoint>().apply {
            uiState.calibrationProfile?.points?.forEach { (k, v) -> put(k, v) }
        }
    }
    var targetChatDraft by remember { mutableStateOf(uiState.config.wechatTargetChat) }
    var lastImageW by remember { mutableIntStateOf(0) }
    var lastImageH by remember { mutableIntStateOf(0) }
    var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }

    val selectedStep = WeChatStep.fromIndex(selectedStepIndex) ?: WeChatStep.SELECT_CHAT
    val captureTs = uiState.calibrationCaptureFiles[selectedStep.index] ?: 0L
    val captureFile = remember(selectedStep.index, captureTs) {
        viewModel.getCalibrationCaptureFile(selectedStep)
    }

    LaunchedEffect(selectedStep.index, captureTs) {
        viewModel.clearCalibrationOcrPreview()
        val loaded = withContext(Dispatchers.IO) {
            if (!captureFile.exists() || captureFile.length() == 0L) return@withContext null
            val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(captureFile.absolutePath, boundsOpts)
            val origW = boundsOpts.outWidth
            val origH = boundsOpts.outHeight
            if (origW <= 0 || origH <= 0) return@withContext null
            val sample = if (origH > 1800) 2 else 1
            val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
            val bmp = runCatching { BitmapFactory.decodeFile(captureFile.absolutePath, decodeOpts) }.getOrNull()
            if (bmp != null) Triple(bmp, origW, origH) else null
        }
        if (loaded != null) {
            previewBitmap = loaded.first
            lastImageW = loaded.second
            lastImageH = loaded.third
        } else {
            previewBitmap = null
        }
    }

    val isSymbolicTarget = WeChatStep.isSymbolicOrShortChatName(uiState.config.wechatTargetChat)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("微信 6 步转发与 4 点标定", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)

        // Complete 6-step mapping overview so users never confuse Screen 1 / Screen 6 with the 4 calibrated WeChat steps
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("完整 6 步转发对照表（只需标定其中第 ②~⑤ 步）", fontWeight = FontWeight.Bold)
                    TextButton(onClick = { showFlowGuide = !showFlowGuide }) {
                        Text(if (showFlowGuide) "收起" else "展开")
                    }
                }
                if (showFlowGuide) {
                    FlowMappingRow("①", "领克「分享到」→ 点「微信好友」", "自动完成（领克控件树，无需标定）", isAuto = true)
                    FlowMappingRow("②", "微信「选择聊天」→ 点目标聊天", "标定点 1/4（需截图点选）", isAuto = false)
                    FlowMappingRow("③", "微信「发送给」确认弹窗 → 点绿色「发送」", "标定点 2/4（需截图点选）", isAuto = false)
                    FlowMappingRow("④", "微信「已发送」弹窗 → 点「留在微信」", "标定点 3/4（需截图点选）", isAuto = false)
                    FlowMappingRow("⑤", "微信聊天窗口 → 点最底部领克卡片", "标定点 4/4（需截图点选）", isAuto = false)
                    FlowMappingRow("⑥", "微信打开领克文章页 (app.lynkco.com)", "自动等待 4 秒后切回领克（无需标定）", isAuto = true)
                }
            }
        }

        // Target chat + Step 1 symbolic fallback toggle right inside CalibrationScreen
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("目标聊天与步骤 1 防误发策略", fontWeight = FontWeight.Bold)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = targetChatDraft,
                        onValueChange = { targetChatDraft = it },
                        label = { Text("微信目标聊天名（如 文件传输助手 或 :(）") },
                        modifier = Modifier.weight(1f),
                        singleLine = true
                    )
                    OutlinedButton(onClick = {
                        val cleaned = targetChatDraft.trim().ifEmpty { "文件传输助手" }
                        targetChatDraft = cleaned
                        viewModel.updateConfig { it.copy(wechatTargetChat = cleaned) }
                        viewModel.setBanner("已更新目标聊天为「$cleaned」")
                    }) {
                        Text("保存")
                    }
                }

                if (isSymbolicTarget && !uiState.config.allowStep1CalibratedFallback) {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            "检测到目标聊天「${uiState.config.wechatTargetChat}」为短字符或符号，离线中文 OCR 往往无法识出纯符号；若该聊天已固定在微信「最近转发/最近聊天」第 1 位，请打开下方开关，智能模式即可自动用标定点 1 兜底！",
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("目标聊天已置顶 / 在第 1 位（允许回退点击第 1 位）", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                        Text(
                            "开启后若 OCR 漏识符号/表情昵称（如 :(），优先走已保存标定点 1；未做 4 点标定时也会自动定位微信「最近聊天」第 1 行，免标定即可用",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                    Switch(
                        checked = uiState.config.allowStep1CalibratedFallback,
                        onCheckedChange = { enabled ->
                            viewModel.updateConfig { it.copy(allowStep1CalibratedFallback = enabled) }
                        }
                    )
                }
            }
        }

        // Saved profile compatibility badge
        uiState.calibrationProfile?.let { profile ->
            val (curW, curH) = uiState.currentScreenSize
            val compatible = profile.isAspectRatioCompatible(curW, curH)
            Card(
                colors = CardDefaults.cardColors(
                    containerColor = if (compatible) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.errorContainer
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        if (compatible) "已保存 4 点标定 · 与当前屏幕比例兼容（偏差 ≤ 8%）" else "已保存标定与当前屏幕比例偏差超过 8%，建议重新标定",
                        fontWeight = FontWeight.SemiBold,
                        style = MaterialTheme.typography.bodySmall
                    )
                    Text(
                        "标定基准：${profile.calibratedWidth}x${profile.calibratedHeight} · 当前物理屏：${curW}x${curH}",
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
        }

        // Capture mode A: Notification guide
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("快捷采图（方式 A：通知栏截屏，不打断微信分享栈）", fontWeight = FontWeight.SemiBold)
                Text(
                    "点击下方按钮进入领克 → 点一次「分享 → 微信好友」，之后在第 ②、③、④、⑤ 步页面依次下拉通知栏点「截取 X/4」，集齐后返回本页逐张点选坐标（也可点下方各步「从相册导入」）。",
                    style = MaterialTheme.typography.bodySmall
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { viewModel.startCalibrationNotificationGuide(openLynkCo = true) }) {
                        Text("启动通知栏引导并打开领克")
                    }
                    OutlinedButton(onClick = { viewModel.refreshAll() }) {
                        Text("刷新截图")
                    }
                }
                TextButton(onClick = { viewModel.cancelCalibrationNotificationGuide() }) {
                    Text("关闭通知栏引导")
                }
            }
        }

        // 2x2 descriptive step selector cards
        val stepRows = WeChatStep.entries.chunked(2)
        stepRows.forEach { rowSteps ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                rowSteps.forEach { step ->
                    val isSelected = selectedStepIndex == step.index
                    val hasPoint = draftPoints[step.index] != null
                    val hasShot = (uiState.calibrationCaptureFiles[step.index] ?: 0L) > 0L
                    val statusText = when {
                        hasPoint -> "已标定 ✓"
                        hasShot -> "已截图·待点选"
                        else -> "待截图"
                    }
                    OutlinedCard(
                        onClick = { selectedStepIndex = step.index },
                        modifier = Modifier.weight(1f),
                        border = BorderStroke(
                            width = if (isSelected) 2.dp else 1.dp,
                            color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
                        ),
                        colors = CardDefaults.outlinedCardColors(
                            containerColor = if (isSelected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface
                        )
                    ) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                "第 ${step.flowStepNumber}/6 步 · 标点 ${step.index}/4",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary
                            )
                            Text(step.label, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodyMedium)
                            Text(
                                statusText,
                                style = MaterialTheme.typography.labelSmall,
                                color = if (hasPoint) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
        }

        // Selected step workspace
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "标定点 ${selectedStep.index}/4（对应转发第 ${selectedStep.flowStepNumber}/6 步 · ${selectedStep.screenTitle}）",
                    fontWeight = FontWeight.Bold
                )
                Text("1. 截哪张图：${selectedStep.captureGuide}", style = MaterialTheme.typography.bodySmall)
                Text("2. 点图哪里：${selectedStep.tapGuide}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { onPickImageForStep(selectedStep) }) {
                        Text("从相册导入此步截图")
                    }
                    if (previewBitmap != null) {
                        OutlinedButton(onClick = { viewModel.testOcrOnCalibrationStep(selectedStep) }) {
                            Text("试测本图 OCR")
                        }
                    }
                }

                if (uiState.calibrationOcrPreview.isNotBlank()) {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            uiState.calibrationOcrPreview,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                }

                val currentPoint = draftPoints[selectedStep.index]
                if (currentPoint != null) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "已定位红十字：rx=%.3f, ry=%.3f".format(currentPoint.rx, currentPoint.ry),
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                            style = MaterialTheme.typography.bodySmall
                        )
                        if (selectedStep.index < 4) {
                            TextButton(onClick = { selectedStepIndex = selectedStep.index + 1 }) {
                                Text("下一步 (${selectedStep.index + 1}/4) →")
                            }
                        }
                    }
                }

                val bmp = previewBitmap
                if (bmp != null && bmp.width > 0 && bmp.height > 0) {
                    var boxSize by remember { mutableStateOf(IntSize.Zero) }
                    val ratio = bmp.width.toFloat() / bmp.height.toFloat()
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .aspectRatio(ratio)
                            .background(Color.Black)
                            .onSizeChanged { boxSize = it }
                            .pointerInput(selectedStep.index, boxSize) {
                                detectTapGestures { offset ->
                                    if (boxSize.width > 0 && boxSize.height > 0) {
                                        val rx = (offset.x / boxSize.width.toFloat()).toDouble().coerceIn(0.0, 1.0)
                                        val ry = (offset.y / boxSize.height.toFloat()).toDouble().coerceIn(0.0, 1.0)
                                        draftPoints[selectedStep.index] = CalibrationPoint(rx, ry)
                                    }
                                }
                            }
                    ) {
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = selectedStep.label,
                            contentScale = ContentScale.FillBounds,
                            modifier = Modifier.fillMaxSize()
                        )
                        Canvas(modifier = Modifier.fillMaxSize()) {
                            draftPoints[selectedStep.index]?.let { pt ->
                                val cx = (pt.rx * size.width).toFloat()
                                val cy = (pt.ry * size.height).toFloat()
                                drawCircle(color = Color.Red, radius = 28f, center = Offset(cx, cy), alpha = 0.35f)
                                drawLine(Color.Red, Offset(cx - 38f, cy), Offset(cx + 38f, cy), strokeWidth = 6f)
                                drawLine(Color.Red, Offset(cx, cy - 38f), Offset(cx, cy + 38f), strokeWidth = 6f)
                            }
                        }
                    }
                    Text("直接轻点上方截图里的目标按钮即可放置/微调红十字", style = MaterialTheme.typography.bodySmall)
                } else {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .padding(24.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            "尚未加载「${selectedStep.screenTitle}」截图\n请点上方「从相册导入此步截图」或使用通知栏快捷截屏",
                            style = MaterialTheme.typography.bodySmall
                        )
                    }
                }
            }
        }

        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                modifier = Modifier.weight(1f),
                enabled = WeChatStep.entries.all { draftPoints[it.index] != null },
                onClick = {
                    viewModel.saveCalibrationPoints(draftPoints.toMap(), lastImageW, lastImageH)
                }
            ) {
                Text("保存全部 4 点标定 (${draftPoints.size}/4)")
            }
            OutlinedButton(onClick = {
                draftPoints.clear()
                viewModel.clearCalibration()
            }) {
                Text("清空标定")
            }
        }
    }
}

@Composable
private fun FlowMappingRow(
    badge: String,
    action: String,
    role: String,
    isAuto: Boolean
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top
    ) {
        Text(
            badge,
            fontWeight = FontWeight.Bold,
            color = if (isAuto) MaterialTheme.colorScheme.secondary else MaterialTheme.colorScheme.primary
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(action, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
            Text(
                role,
                style = MaterialTheme.typography.labelSmall,
                color = if (isAuto) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary
            )
        }
    }
}
