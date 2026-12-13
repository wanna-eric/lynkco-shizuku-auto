package io.github.lkyauto.lynkco.ui

import android.graphics.BitmapFactory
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
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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

@Composable
fun CalibrationScreen(
    uiState: UiState,
    viewModel: MainViewModel,
    onPickImageForStep: (WeChatStep) -> Unit
) {
    var selectedStepIndex by remember { mutableIntStateOf(1) }
    val draftPoints = remember(uiState.calibrationProfile) {
        mutableStateMapOf<Int, CalibrationPoint>().apply {
            uiState.calibrationProfile?.points?.forEach { (k, v) -> put(k, v) }
        }
    }
    var lastImageSize by remember { mutableIntStateOf(0) }
    var lastImageW by remember { mutableIntStateOf(0) }
    var lastImageH by remember { mutableIntStateOf(0) }

    val selectedStep = WeChatStep.fromIndex(selectedStepIndex) ?: WeChatStep.SELECT_CHAT
    val captureTs = uiState.calibrationCaptureFiles[selectedStep.index] ?: 0L
    val captureFile = remember(selectedStep.index, captureTs) {
        viewModel.getCalibrationCaptureFile(selectedStep)
    }
    val bitmap = remember(selectedStep.index, captureTs) {
        if (captureFile.exists() && captureFile.length() > 0L) {
            runCatching { BitmapFactory.decodeFile(captureFile.absolutePath) }.getOrNull()
        } else {
            null
        }
    }
    if (bitmap != null && bitmap.width > 0 && bitmap.height > 0) {
        lastImageW = bitmap.width
        lastImageH = bitmap.height
        lastImageSize = bitmap.width * bitmap.height
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp)
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text("微信 4 点可视化标定", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text(
            "默认「智能模式」下，离线中文 OCR 会自动识字定位微信按钮；完成 4 点标定后，可在极端主题/OCR 未命中时自动兜底，也可切为「纯标定模式」。",
            style = MaterialTheme.typography.bodySmall
        )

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
                        if (compatible) "已保存标定与当前屏幕比例兼容（偏差 ≤ 8%）" else "已保存标定与当前屏幕比例偏差超过 8%，建议重新标定",
                        fontWeight = FontWeight.SemiBold,
                        style = MaterialTheme.typography.bodySmall
                    )
                    Text(
                        "标定基准：${profile.calibratedWidth}x${profile.calibratedHeight} · 当前屏幕：${curW}x${curH}",
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
        }

        // Mode A: Notification-guided capture without leaving WeChat Share SDK stack
        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("方式 A（推荐）：通知栏快捷截屏（不打断微信分享栈）", fontWeight = FontWeight.SemiBold)
                Text(
                    "启动后在领克点一次「分享 → 微信好友」，依次在微信的 4 个界面下拉通知栏点「截取步骤 X/4」，集齐 4 张后返回此处点选坐标。",
                    style = MaterialTheme.typography.bodySmall
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { viewModel.startCalibrationNotificationGuide(openLynkCo = true) }) {
                        Text("启动引导并打开领克")
                    }
                    OutlinedButton(onClick = { viewModel.refreshAll() }) {
                        Text("刷新截图")
                    }
                }
                OutlinedButton(onClick = { viewModel.cancelCalibrationNotificationGuide() }) {
                    Text("结束通知栏引导")
                }
            }
        }

        // Step selector chips
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            WeChatStep.entries.forEach { step ->
                val done = draftPoints[step.index] != null
                FilterChip(
                    selected = selectedStepIndex == step.index,
                    onClick = { selectedStepIndex = step.index },
                    label = { Text("${step.index}${if (done) "✓" else ""}") }
                )
            }
        }

        ElevatedCard(modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("步骤 ${selectedStep.index}/4：${selectedStep.label}", fontWeight = FontWeight.Bold)
                Text(selectedStep.hint, style = MaterialTheme.typography.bodySmall)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { onPickImageForStep(selectedStep) }) {
                        Text("方式 B：从相册导入此步截图")
                    }
                }

                val currentPoint = draftPoints[selectedStep.index]
                if (currentPoint != null) {
                    Text(
                        "已选比例坐标：rx=%.3f, ry=%.3f".format(currentPoint.rx, currentPoint.ry),
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.bodySmall
                    )
                }

                if (bitmap != null && bitmap.width > 0 && bitmap.height > 0) {
                    var boxSize by remember { mutableStateOf(IntSize.Zero) }
                    val ratio = bitmap.width.toFloat() / bitmap.height.toFloat()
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
                            bitmap = bitmap.asImageBitmap(),
                            contentDescription = selectedStep.label,
                            contentScale = ContentScale.FillBounds,
                            modifier = Modifier.fillMaxSize()
                        )
                        Canvas(modifier = Modifier.fillMaxSize()) {
                            draftPoints[selectedStep.index]?.let { pt ->
                                val cx = (pt.rx * size.width).toFloat()
                                val cy = (pt.ry * size.height).toFloat()
                                drawCircle(color = Color.Red, radius = 24f, center = Offset(cx, cy), alpha = 0.35f)
                                drawLine(Color.Red, Offset(cx - 32f, cy), Offset(cx + 32f, cy), strokeWidth = 5f)
                                drawLine(Color.Red, Offset(cx, cy - 32f), Offset(cx, cy + 32f), strokeWidth = 5f)
                            }
                        }
                    }
                    Text("直接在上方截图上轻点目标按钮即可定位红十字", style = MaterialTheme.typography.bodySmall)
                } else {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .padding(24.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text("尚未加载步骤 ${selectedStep.index} 截图，请使用通知栏快捷截屏或从相册导入", style = MaterialTheme.typography.bodySmall)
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
                Text("保存 4 点标定 (${draftPoints.size}/4)")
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
