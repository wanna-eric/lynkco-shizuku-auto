package io.github.lkyauto.lynkco.ui

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CropFree
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.lkyauto.lynkco.LynkCoApp
import io.github.lkyauto.lynkco.calibration.WeChatStep
import io.github.lkyauto.lynkco.ota.ApkInstaller
import io.github.lkyauto.lynkco.ota.OtaMirrorRegistry
import io.github.lkyauto.lynkco.shizuku.ShizukuBridge
import io.github.lkyauto.lynkco.state.ExecutionMode
import kotlinx.coroutines.launch
import rikka.shizuku.Shizuku
import java.io.File

class MainActivity : ComponentActivity() {

    private val viewModel: MainViewModel by viewModels {
        MainViewModel.Factory((application as LynkCoApp).container)
    }

    private var pendingCalibrationStep: WeChatStep = WeChatStep.SELECT_CHAT

    private val notificationPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        viewModel.refreshAll()
    }

    private val pickImageLauncher = registerForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri ->
        if (uri != null) {
            viewModel.importCalibrationImage(pendingCalibrationStep, uri)
        }
    }

    private val shizukuPermListener = Shizuku.OnRequestPermissionResultListener { requestCode, grantResult ->
        if (requestCode == ShizukuBridge.SHIZUKU_PERMISSION_REQUEST_CODE) {
            if (grantResult == PackageManager.PERMISSION_GRANTED) {
                viewModel.setBanner("Shizuku 授权成功")
            } else {
                viewModel.setBanner("Shizuku 授权被拒绝，请重新授权")
            }
            viewModel.refreshAll()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        runCatching { Shizuku.addRequestPermissionResultListener(shizukuPermListener) }

        setContent {
            LynkCoTheme {
                MainRoot(
                    viewModel = viewModel,
                    onRequestNotificationPermission = {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            notificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        }
                    },
                    onPickImageForStep = { step ->
                        pendingCalibrationStep = step
                        pickImageLauncher.launch("image/*")
                    },
                    onShareZipFile = { runId ->
                        shareDiagnosticZip(runId)
                    },
                    onReadClipboard = { readClipboardText() },
                    onOpenUnknownSourcesSettings = {
                        runCatching {
                            startActivity(ApkInstaller.buildUnknownSourcesSettingsIntent(this@MainActivity))
                        }.onFailure { e ->
                            viewModel.setBanner("打开授权设置失败：${e.message}")
                        }
                    },
                    onInstallApk = { apkFile ->
                        runCatching {
                            startActivity(ApkInstaller.buildInstallApkIntent(this@MainActivity, apkFile))
                        }.onFailure { e ->
                            viewModel.setBanner("唤起系统安装器失败：${e.message}")
                        }
                    },
                    onOpenReleasesPage = {
                        runCatching {
                            startActivity(
                                Intent(Intent.ACTION_VIEW, Uri.parse(OtaMirrorRegistry.RELEASES_PAGE_URL))
                            )
                        }.onFailure { e ->
                            viewModel.setBanner("打开浏览器失败：${e.message}")
                        }
                    },
                    onExitApp = { finishAffinity() }
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        viewModel.refreshAll()
    }

    override fun onDestroy() {
        runCatching { Shizuku.removeRequestPermissionResultListener(shizukuPermListener) }
        super.onDestroy()
    }

    private fun readClipboardText(): String {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return ""
        val clip = cm.primaryClip ?: return ""
        if (clip.itemCount <= 0) return ""
        return clip.getItemAt(0).coerceToText(this)?.toString().orEmpty()
    }

    private fun shareDiagnosticZip(runId: String) {
        val scope = kotlinx.coroutines.MainScope()
        scope.launch {
            runCatching {
                val zipFile = viewModel.exportDiagnosticZip(runId)
                val uri = FileProvider.getUriForFile(
                    this@MainActivity,
                    "${packageName}.fileprovider",
                    zipFile
                )
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "application/zip"
                    putExtra(Intent.EXTRA_STREAM, uri)
                    putExtra(Intent.EXTRA_SUBJECT, "领克自动签到脱敏诊断包 ($runId)")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                startActivity(Intent.createChooser(intent, "导出脱敏诊断包"))
            }.onFailure { e ->
                viewModel.setBanner("导出诊断包失败：${e.message}")
            }
        }
    }
}

@Composable
private fun MainRoot(
    viewModel: MainViewModel,
    onRequestNotificationPermission: () -> Unit,
    onPickImageForStep: (WeChatStep) -> Unit,
    onShareZipFile: (String) -> Unit,
    onReadClipboard: () -> String,
    onOpenUnknownSourcesSettings: () -> Unit,
    onInstallApk: (File) -> Unit,
    onOpenReleasesPage: () -> Unit,
    onExitApp: () -> Unit
) {
    val uiState by viewModel.state.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    var currentTab by remember { mutableIntStateOf(0) }
    var showRulesEditor by remember { mutableStateOf(false) }

    LaunchedEffect(uiState.config.executionMode) {
        currentTab = LegalConsentContent.resolveVisibleTabOnModeSwitch(
            currentTab = currentTab,
            mode = uiState.config.executionMode
        )
    }

    LaunchedEffect(uiState.statusBanner) {
        if (uiState.statusBanner.isNotBlank()) {
            scope.launch {
                snackbarHostState.showSnackbar(uiState.statusBanner)
                viewModel.clearBanner()
            }
        }
    }

    val showUpgradeLegalGate = LegalConsentContent.needsUpgradeLegalGate(uiState.config)
    val showOnboarding = LegalConsentContent.needsOnboarding(uiState.config, uiState.showOnboardingOverride)
    val showFullScreenOverlay = uiState.showLegalViewer || showUpgradeLegalGate || showOnboarding || showRulesEditor
    val isShizukuMode = uiState.config.executionMode == ExecutionMode.SHIZUKU_UI

    val dialogManifest = uiState.otaState.availableUpdate
    if (uiState.otaState.showDialog && dialogManifest != null && !showUpgradeLegalGate && !showOnboarding) {
        OtaUpdateDialog(
            otaState = uiState.otaState,
            manifest = dialogManifest,
            onDismiss = { viewModel.closeOtaDialog() },
            onStartDownload = { viewModel.startOtaDownload(it) },
            onCancelDownload = { viewModel.cancelOtaDownload() },
            onOpenUnknownSourcesSettings = onOpenUnknownSourcesSettings,
            onInstallApk = onInstallApk,
            onOpenReleasesPage = onOpenReleasesPage
        )
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            if (!showFullScreenOverlay) {
                NavigationBar {
                    NavigationBarItem(
                        selected = currentTab == 0,
                        onClick = { currentTab = 0 },
                        icon = { Icon(Icons.Default.Home, contentDescription = "主页") },
                        label = { Text("主页") }
                    )
                    NavigationBarItem(
                        selected = currentTab == 1,
                        onClick = { currentTab = 1 },
                        icon = { Icon(Icons.Default.History, contentDescription = "记录") },
                        label = { Text("记录") }
                    )
                    if (isShizukuMode) {
                        NavigationBarItem(
                            selected = currentTab == 2,
                            onClick = { currentTab = 2 },
                            icon = { Icon(Icons.Default.CropFree, contentDescription = "标定") },
                            label = { Text("标定") }
                        )
                    }
                    NavigationBarItem(
                        selected = currentTab == 3,
                        onClick = { currentTab = 3 },
                        icon = { Icon(Icons.Default.Settings, contentDescription = "设置") },
                        label = { Text("设置") }
                    )
                }
            }
        }
    ) { padding ->
        Box(modifier = Modifier.padding(padding)) {
            when {
                uiState.showLegalViewer -> LegalConsentScreen(
                    isUpgradeGate = false,
                    readOnly = true,
                    acceptedAtIso = uiState.config.legalConsentAcceptedAtIso,
                    onCloseReadOnly = { viewModel.closeLegalViewer() }
                )
                showUpgradeLegalGate -> LegalConsentScreen(
                    isUpgradeGate = true,
                    readOnly = false,
                    onAccept = { viewModel.acceptLegalConsent() },
                    onDeclineExit = {
                        viewModel.declineUpgradeLegalConsent()
                        onExitApp()
                    }
                )
                showOnboarding -> OnboardingFlow(
                    uiState = uiState,
                    viewModel = viewModel,
                    onRequestNotificationPermission = onRequestNotificationPermission,
                    onOpenCalibration = {
                        viewModel.finishOnboarding()
                        currentTab = 2
                    },
                    onReadClipboard = onReadClipboard,
                    onExitApp = onExitApp,
                    onCompleted = { viewModel.finishOnboarding() }
                )
                showRulesEditor -> RulesEditorScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onBack = { showRulesEditor = false }
                )
                currentTab == 0 -> DashboardScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onNavigateCalibration = { currentTab = 2 },
                    onNavigateHistory = { currentTab = 1 },
                    onNavigateSettings = { currentTab = 3 }
                )
                currentTab == 1 -> RunHistoryScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onExportDiagnosticZip = onShareZipFile
                )
                currentTab == 2 && isShizukuMode -> CalibrationScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onPickImageForStep = onPickImageForStep
                )
                else -> SettingsScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onOpenRulesEditor = { showRulesEditor = true },
                    onReadClipboard = onReadClipboard
                )
            }
        }
    }
}
