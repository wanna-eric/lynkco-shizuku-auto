package io.github.lkyauto.lynkco.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.github.lkyauto.lynkco.BuildConfig
import io.github.lkyauto.lynkco.ota.OtaManifest
import java.io.File
import java.util.Locale

@Composable
fun OtaUpdateDialog(
    otaState: OtaUiState,
    manifest: OtaManifest,
    onDismiss: () -> Unit,
    onStartDownload: (OtaManifest) -> Unit,
    onCancelDownload: () -> Unit,
    onOpenUnknownSourcesSettings: () -> Unit,
    onInstallApk: (File) -> Unit,
    onOpenReleasesPage: () -> Unit
) {
    val sizeMb = if (manifest.bytes > 0L) {
        String.format(Locale.US, "%.1f MB", manifest.bytes / (1024.0 * 1024.0))
    } else {
        "未知大小"
    }

    Dialog(
        onDismissRequest = { if (!otaState.downloading) onDismiss() },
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
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "发现新版本 v${manifest.versionName}",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold
                        )
                        Text(
                            text = "当前 v${BuildConfig.VERSION_NAME} → 新版 v${manifest.versionName}（$sizeMb）",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    TextButton(enabled = !otaState.downloading, onClick = onDismiss) {
                        Text("关闭")
                    }
                }

                if (otaState.preDownloadSignatureHint || otaState.signatureMismatch) {
                    Card(
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer
                        ),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = "签名轨迁移提示：当前手机已装版本的签名证书与新版本 Release 签名不同（例如从旧版 Debug 切换至正式 Release 版）。系统不支持直接覆盖安装，请先备份设置后卸载旧版，再前往 Releases 页面下载安装新版；此后所有 Release 版本即可直接应用内无损 OTA 升级。",
                            modifier = Modifier.padding(10.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer
                        )
                    }
                }

                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
                    ),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text("更新内容", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                        Text(
                            text = manifest.releaseNotes.ifBlank { "包含功能增强与稳定性修复，建议更新。" },
                            style = MaterialTheme.typography.bodySmall
                        )
                        if (otaState.sourceMirrorName.isNotBlank()) {
                            Text(
                                text = "清单来源：${otaState.sourceMirrorName}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }

                if (otaState.downloading) {
                    val prog = otaState.progress
                    val fraction = prog?.fraction
                    if (fraction != null) {
                        LinearProgressIndicator(
                            progress = { fraction },
                            modifier = Modifier.fillMaxWidth()
                        )
                    } else {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    }
                    val detailText = if (prog != null && prog.totalBytes > 0L) {
                        val pct = ((prog.downloadedBytes * 100L) / prog.totalBytes).coerceIn(0L, 100L)
                        val dlMb = String.format(Locale.US, "%.1f", prog.downloadedBytes / (1024.0 * 1024.0))
                        val totMb = String.format(Locale.US, "%.1f", prog.totalBytes / (1024.0 * 1024.0))
                        "${prog.stage} $pct%（$dlMb / $totMb MB）"
                    } else {
                        prog?.stage ?: "正在准备下载..."
                    }
                    Text(detailText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }

                if (otaState.statusMessage.isNotBlank()) {
                    Text(
                        text = otaState.statusMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary
                    )
                }

                if (otaState.errorMessage.isNotBlank()) {
                    Text(
                        text = otaState.errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error
                    )
                }

                val readyFile = otaState.readyApkFile
                when {
                    otaState.downloading -> {
                        OutlinedButton(
                            modifier = Modifier.fillMaxWidth(),
                            onClick = onCancelDownload
                        ) {
                            Text("取消下载")
                        }
                    }

                    otaState.signatureMismatch -> {
                        Button(
                            modifier = Modifier.fillMaxWidth(),
                            onClick = onOpenReleasesPage
                        ) {
                            Text("打开 Releases 页面手动下载")
                        }
                    }

                    readyFile != null && readyFile.isFile -> {
                        if (!otaState.canInstallUnknownApps) {
                            Text(
                                text = "请先在系统设置中允许本应用「安装未知应用」，返回后点击下方安装即可无缝覆盖升级。",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error
                            )
                            Button(
                                modifier = Modifier.fillMaxWidth(),
                                onClick = onOpenUnknownSourcesSettings
                            ) {
                                Text("前往授权「安装未知应用」")
                            }
                        } else {
                            Button(
                                modifier = Modifier.fillMaxWidth(),
                                onClick = { onInstallApk(readyFile) }
                            ) {
                                Text("立即安装更新（已通过 SHA-256 与签名校验）")
                            }
                        }
                    }

                    else -> {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedButton(
                                modifier = Modifier.weight(1f),
                                onClick = onOpenReleasesPage
                            ) {
                                Text("前往发布页")
                            }
                            Button(
                                modifier = Modifier.weight(1f),
                                onClick = { onStartDownload(manifest) }
                            ) {
                                Text(if (otaState.errorMessage.isNotBlank()) "重试下载" else "下载全量更新包")
                            }
                        }
                    }
                }
            }
        }
    }
}
