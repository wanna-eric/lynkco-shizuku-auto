package io.github.lkyauto.lynkco.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.lkyauto.lynkco.state.RunRecord
import java.io.File

@Composable
fun RunHistoryScreen(
    uiState: UiState,
    viewModel: MainViewModel,
    onExportDiagnosticZip: (String) -> Unit
) {
    var expandedRunId by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text("执行记录与失败现场", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            if (uiState.recentRuns.isNotEmpty()) {
                TextButton(onClick = { viewModel.clearRunHistory() }) {
                    Text("清空记录")
                }
            }
        }

        if (uiState.recentRuns.isEmpty()) {
            Text("暂无执行记录（最多自动保留最近 14 天 / 20 次运行）。", style = MaterialTheme.typography.bodyMedium)
        } else {
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxSize()
            ) {
                items(uiState.recentRuns, key = { it.runId }) { rec ->
                    val expanded = expandedRunId == rec.runId
                    RunHistoryCard(
                        record = rec,
                        runDir = viewModel.getRunDir(rec.runId),
                        expanded = expanded,
                        onToggleExpand = {
                            expandedRunId = if (expanded) null else rec.runId
                        },
                        onExportZip = { onExportDiagnosticZip(rec.runId) }
                    )
                }
            }
        }
    }
}

@Composable
private fun RunHistoryCard(
    record: RunRecord,
    runDir: File,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
    onExportZip: () -> Unit
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                val modeTag = if (record.engineMode == io.github.lkyauto.lynkco.state.ExecutionMode.PROTOCOL_API.name) {
                    "[协议]"
                } else {
                    "[Shizuku]"
                }
                Text(
                    "$modeTag ${record.startedAtIso.take(19).replace('T', ' ')}",
                    fontWeight = FontWeight.Bold
                )
                Text(
                    record.status.uppercase(),
                    color = when (record.status) {
                        "success" -> MaterialTheme.colorScheme.primary
                        "skipped" -> MaterialTheme.colorScheme.secondary
                        else -> MaterialTheme.colorScheme.error
                    },
                    fontWeight = FontWeight.SemiBold
                )
            }
            Text(
                "签到：${record.signStatus.ifBlank { "-" }}  |  分享：${record.shareStatus.ifBlank { "-" }}  |  清障：${record.popupsDismissed}",
                style = MaterialTheme.typography.bodySmall
            )
            if (record.coPoints.isNotBlank() || record.energy.isNotBlank()) {
                Text(
                    "Co 积分：${record.coPoints.ifBlank { "-" }}  |  能量体：${record.energy.ifBlank { "-" }}",
                    style = MaterialTheme.typography.bodySmall
                )
            }
            if (record.error.isNotBlank()) {
                Text("错误：${record.error}", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onToggleExpand) {
                    Text(if (expanded) "收起详情" else "查看轨迹与日志")
                }
                Button(onClick = onExportZip) {
                    Text("导出脱敏诊断包 (ZIP)")
                }
            }

            if (expanded) {
                Text(
                    "状态轨迹：${record.stateHistory.joinToString(" → ")}",
                    style = MaterialTheme.typography.bodySmall
                )
                if (record.logLines.isNotEmpty()) {
                    Text(
                        record.logLines.takeLast(12).joinToString("\n"),
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                record.screenshotFiles.take(2).forEach { fileName ->
                    val imgFile = File(runDir, fileName)
                    val thumb = remember(imgFile.absolutePath) {
                        if (imgFile.exists()) {
                            val opts = BitmapFactory.Options().apply { inSampleSize = 4 }
                            runCatching { BitmapFactory.decodeFile(imgFile.absolutePath, opts) }.getOrNull()
                        } else {
                            null
                        }
                    }
                    if (thumb != null) {
                        Text("失败截屏：$fileName", style = MaterialTheme.typography.bodySmall)
                        Image(
                            bitmap = thumb.asImageBitmap(),
                            contentDescription = fileName,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(220.dp)
                        )
                    }
                }
            }
        }
    }
}
