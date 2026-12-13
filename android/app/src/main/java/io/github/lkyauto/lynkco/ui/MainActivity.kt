package io.github.lkyauto.lynkco.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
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
import io.github.lkyauto.lynkco.shizuku.ShizukuBridge
import kotlinx.coroutines.launch
import rikka.shizuku.Shizuku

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
                    }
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
    onShareZipFile: (String) -> Unit
) {
    val uiState by viewModel.state.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    var currentTab by remember { mutableIntStateOf(0) }
    var showRulesEditor by remember { mutableStateOf(false) }

    LaunchedEffect(uiState.statusBanner) {
        if (uiState.statusBanner.isNotBlank()) {
            scope.launch {
                snackbarHostState.showSnackbar(uiState.statusBanner)
                viewModel.clearBanner()
            }
        }
    }

    val showOnboarding = !uiState.config.onboardingCompleted || uiState.showOnboardingOverride

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            if (!showOnboarding && !showRulesEditor) {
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
                    NavigationBarItem(
                        selected = currentTab == 2,
                        onClick = { currentTab = 2 },
                        icon = { Icon(Icons.Default.CropFree, contentDescription = "标定") },
                        label = { Text("标定") }
                    )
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
                showOnboarding -> OnboardingFlow(
                    uiState = uiState,
                    viewModel = viewModel,
                    onRequestNotificationPermission = onRequestNotificationPermission,
                    onOpenCalibration = {
                        viewModel.finishOnboarding()
                        currentTab = 2
                    },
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
                    onNavigateHistory = { currentTab = 1 }
                )
                currentTab == 1 -> RunHistoryScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onExportDiagnosticZip = onShareZipFile
                )
                currentTab == 2 -> CalibrationScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onPickImageForStep = onPickImageForStep
                )
                else -> SettingsScreen(
                    uiState = uiState,
                    viewModel = viewModel,
                    onOpenRulesEditor = { showRulesEditor = true }
                )
            }
        }
    }
}
