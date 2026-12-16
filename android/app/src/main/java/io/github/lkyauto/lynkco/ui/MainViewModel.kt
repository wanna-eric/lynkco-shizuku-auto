package io.github.lkyauto.lynkco.ui

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import io.github.lkyauto.lynkco.AppContainer
import io.github.lkyauto.lynkco.BuildConfig
import io.github.lkyauto.lynkco.a11y.LynkCoAccessibilityService
import io.github.lkyauto.lynkco.calibration.CalibrationPoint
import io.github.lkyauto.lynkco.calibration.CalibrationProfile
import io.github.lkyauto.lynkco.calibration.WeChatStep
import io.github.lkyauto.lynkco.engine.WorkflowRunOptions
import io.github.lkyauto.lynkco.ota.ApkInstaller
import io.github.lkyauto.lynkco.ota.ApkVerifyStatus
import io.github.lkyauto.lynkco.ota.OtaDownloadProgress
import io.github.lkyauto.lynkco.ota.OtaManifest
import io.github.lkyauto.lynkco.ota.OtaUpdatePolicy
import io.github.lkyauto.lynkco.protocol.GeetestValidatePayload
import io.github.lkyauto.lynkco.protocol.ProtocolConfigImporter
import io.github.lkyauto.lynkco.protocol.ProtocolCrypto
import io.github.lkyauto.lynkco.protocol.ProtocolRuntimeState
import io.github.lkyauto.lynkco.protocol.ProtocolStatusSnapshot
import io.github.lkyauto.lynkco.scheduler.AutomationForegroundService
import io.github.lkyauto.lynkco.scheduler.DailyAlarmScheduler
import io.github.lkyauto.lynkco.shizuku.ShizukuCapabilityProbe
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.DailyDoneCheck
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.LegalConsentCoordinator
import io.github.lkyauto.lynkco.state.LynkCoClock
import io.github.lkyauto.lynkco.state.RunRecord
import io.github.lkyauto.lynkco.state.SecretMasker
import io.github.lkyauto.lynkco.state.ShareMode
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

data class OtaUiState(
    val checking: Boolean = false,
    val showDialog: Boolean = false,
    val availableUpdate: OtaManifest? = null,
    val sourceMirrorName: String = "",
    val downloading: Boolean = false,
    val progress: OtaDownloadProgress? = null,
    val readyApkFile: File? = null,
    val preDownloadSignatureHint: Boolean = false,
    val signatureMismatch: Boolean = false,
    val canInstallUnknownApps: Boolean = true,
    val statusMessage: String = "",
    val errorMessage: String = ""
)

data class UiState(
    val config: AppConfig = AppConfig(),
    val todayDone: DailyDoneCheck = DailyDoneCheck(false, LynkCoClock.today().toString()),
    val protocolState: ProtocolRuntimeState = ProtocolRuntimeState(),
    val protocolHasSignSecrets: Boolean = false,
    val protocolHasCredentials: Boolean = false,
    val protocolBusy: Boolean = false,
    val protocolStatusSnapshot: ProtocolStatusSnapshot? = null,
    val showLegalViewer: Boolean = false,
    val shizukuInstalled: Boolean = false,
    val shizukuRunning: Boolean = false,
    val shizukuGranted: Boolean = false,
    val manualA11yConnected: Boolean = false,
    val capabilityProbe: ShizukuCapabilityProbe? = null,
    val hasNotificationPermission: Boolean = true,
    val canScheduleExactAlarms: Boolean = true,
    val ignoringBatteryOptimizations: Boolean = false,
    val nextTriggerText: String = "未开启定时",
    val isKeepAliveRunning: Boolean = false,
    val isRunning: Boolean = false,
    val liveStage: String = "",
    val lastRunResult: RunRecord? = null,
    val recentRuns: List<RunRecord> = emptyList(),
    val calibrationProfile: CalibrationProfile? = null,
    val currentScreenSize: Pair<Int, Int> = 0 to 0,
    val calibrationCaptureFiles: Map<Int, Long> = emptyMap(),
    val calibrationOcrPreview: String = "",
    val activeRulesRaw: String = "",
    val hasRulesOverride: Boolean = false,
    val rulesWarnings: List<String> = emptyList(),
    val statusBanner: String = "",
    val showOnboardingOverride: Boolean = false,
    val otaState: OtaUiState = OtaUiState()
)

class MainViewModel(
    private val container: AppContainer
) : ViewModel() {

    private val configMutex = Mutex()
    private val autoOtaCheckTriggered = AtomicBoolean(false)
    private val otaCheckInFlight = AtomicBoolean(false)
    private val otaDownloadToken = AtomicLong(0L)
    private var otaDownloadJob: Job? = null
    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    init {
        refreshAll()
    }

    fun refreshAll() {
        viewModelScope.launch(Dispatchers.IO) {
            val ctx = container.appContext
            val cfg = container.configStore.load()
            val protoState = container.protocolStateStore.load()
            val protoSecrets = container.protocolStateStore.resolveSecrets(cfg)
            val protoCreds = container.protocolStateStore.resolveCredentials(cfg, protoState)
            val requireShare = if (cfg.executionMode == ExecutionMode.PROTOCOL_API) {
                cfg.protocolDoShare
            } else {
                cfg.shareMode != ShareMode.SIGN_ONLY
            }
            val todayCheck = container.dailyDoneStore.isDoneToday(LynkCoClock.today(), requireShare)
            val recent = container.runArchiveStore.listRecent()
            val cal = container.calibrationStore.load()
            val rulesRaw = container.rulesRepository.readActiveRawJson()
            val rulesParsed = runCatching { container.rulesRepository.load() }.getOrNull()
            val shizukuInstalled = container.shizukuBridge.isShizukuInstalled()
            val shizukuRunning = container.shizukuBridge.isBinderAlive()
            val shizukuGranted = container.shizukuBridge.hasShizukuPermission()
            val a11yConnected = LynkCoAccessibilityService.backend.isConnected

            val notifGranted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
            } else {
                true
            }
            val exactAlarmOk = container.alarmScheduler.canScheduleExactAlarms()
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val batteryIgnored = pm?.isIgnoringBatteryOptimizations(ctx.packageName) ?: false

            val screenSize = readPhysicalDisplaySize(ctx)

            val nextText = if (cfg.scheduleEnabled) {
                val trigger = DailyAlarmScheduler.computeNextTriggerMillis(
                    cfg.scheduleHour,
                    cfg.scheduleMinute,
                    ZonedDateTime.now()
                )
                val dt = ZonedDateTime.ofInstant(Instant.ofEpochMilli(trigger), ZoneId.systemDefault())
                dt.format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
            } else {
                "未开启定时"
            }

            val captureMap = WeChatStep.entries.associate { step ->
                val f = container.calibrationSession.getCaptureFile(step)
                step.index to (if (f.exists()) f.lastModified() else 0L)
            }

            val hasProtoCreds = (protoCreds.refreshToken.isNotBlank() && protoCreds.deviceId.isNotBlank()) ||
                protoCreds.token.isNotBlank()
            val canInstallUnknownApps = ApkInstaller.canRequestPackageInstalls(ctx)

            _state.update {
                it.copy(
                    config = cfg,
                    todayDone = todayCheck,
                    protocolState = protoState,
                    protocolHasSignSecrets = protoSecrets.hasRequiredSignSecrets(),
                    protocolHasCredentials = hasProtoCreds,
                    shizukuInstalled = shizukuInstalled,
                    shizukuRunning = shizukuRunning,
                    shizukuGranted = shizukuGranted,
                    manualA11yConnected = a11yConnected,
                    hasNotificationPermission = notifGranted,
                    canScheduleExactAlarms = exactAlarmOk,
                    ignoringBatteryOptimizations = batteryIgnored,
                    nextTriggerText = nextText,
                    isKeepAliveRunning = AutomationForegroundService.isKeepAliveActive,
                    recentRuns = recent,
                    calibrationProfile = cal,
                    currentScreenSize = screenSize,
                    calibrationCaptureFiles = captureMap,
                    activeRulesRaw = rulesRaw,
                    hasRulesOverride = container.rulesRepository.hasOverride(),
                    rulesWarnings = rulesParsed?.warnings.orEmpty(),
                    otaState = it.otaState.copy(canInstallUnknownApps = canInstallUnknownApps)
                )
            }

            if (OtaUpdatePolicy.shouldAutoCheck(cfg, System.currentTimeMillis()) &&
                autoOtaCheckTriggered.compareAndSet(false, true)
            ) {
                checkForUpdate(manual = false)
            }
        }
    }

    fun checkForUpdate(manual: Boolean) {
        if (_state.value.otaState.downloading || !otaCheckInFlight.compareAndSet(false, true)) {
            if (manual) setBanner("正在检查或下载更新，请稍候")
            return
        }
        _state.update {
            it.copy(
                otaState = it.otaState.copy(
                    checking = true,
                    errorMessage = "",
                    statusMessage = if (manual) "正在从多镜像检查新版本..." else it.otaState.statusMessage
                )
            )
        }
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val nowMs = System.currentTimeMillis()
                val result = runCatching { container.otaUpdateClient.fetchManifest() }
                result.onSuccess { fetched ->
                    configMutex.withLock {
                        container.configStore.update { it.copy(lastOtaCheckAtMillis = nowMs) }
                    }
                    val manifest = fetched.manifest
                    val available = OtaUpdatePolicy.isUpdateAvailable(
                        manifest = manifest,
                        currentVersionCode = BuildConfig.VERSION_CODE,
                        deviceSdkInt = Build.VERSION.SDK_INT
                    )
                    val installedCerts = ApkInstaller.getInstalledSigningCerts(container.appContext)
                    val sigHint = ApkInstaller.isCertFingerprintMismatchHint(installedCerts, manifest.certSha256)
                    val canInstall = ApkInstaller.canRequestPackageInstalls(container.appContext)
                    if (available) {
                        _state.update { cur ->
                            val sameManifest = cur.otaState.availableUpdate?.versionCode == manifest.versionCode &&
                                cur.otaState.availableUpdate?.sha256 == manifest.sha256
                            cur.copy(
                                config = cur.config.copy(lastOtaCheckAtMillis = nowMs),
                                otaState = cur.otaState.copy(
                                    checking = false,
                                    availableUpdate = manifest,
                                    sourceMirrorName = fetched.sourceMirror.name.ifBlank { fetched.sourceMirror.id },
                                    preDownloadSignatureHint = sigHint,
                                    signatureMismatch = if (sameManifest) cur.otaState.signatureMismatch else false,
                                    readyApkFile = if (sameManifest) cur.otaState.readyApkFile else null,
                                    canInstallUnknownApps = canInstall,
                                    showDialog = if (manual) true else cur.otaState.showDialog,
                                    statusMessage = "",
                                    errorMessage = ""
                                )
                            )
                        }
                    } else {
                        _state.update { cur ->
                            cur.copy(
                                config = cur.config.copy(lastOtaCheckAtMillis = nowMs),
                                otaState = cur.otaState.copy(
                                    checking = false,
                                    availableUpdate = null,
                                    readyApkFile = null,
                                    showDialog = false,
                                    statusMessage = "",
                                    errorMessage = ""
                                )
                            )
                        }
                        if (manual) {
                            setBanner("当前已是最新版本（v${BuildConfig.VERSION_NAME}）")
                        }
                    }
                }.onFailure { err ->
                    _state.update { cur ->
                        cur.copy(
                            otaState = cur.otaState.copy(
                                checking = false,
                                statusMessage = ""
                            )
                        )
                    }
                    if (manual) {
                        setBanner("检查更新失败：${SecretMasker.redact(err.message ?: err.toString())}")
                    }
                }
            } finally {
                otaCheckInFlight.set(false)
            }
        }
    }

    fun openOtaDialog() {
        val canInstall = ApkInstaller.canRequestPackageInstalls(container.appContext)
        _state.update {
            it.copy(
                otaState = it.otaState.copy(
                    showDialog = true,
                    canInstallUnknownApps = canInstall,
                    errorMessage = ""
                )
            )
        }
    }

    fun closeOtaDialog() {
        _state.update {
            it.copy(otaState = it.otaState.copy(showDialog = false))
        }
    }

    fun dismissOtaBanner(versionCode: Int) {
        updateConfig { it.copy(dismissedOtaVersionCode = versionCode) }
    }

    fun startOtaDownload(manifest: OtaManifest) {
        if (_state.value.otaState.downloading) return
        val myToken = otaDownloadToken.incrementAndGet()
        val previousJob = otaDownloadJob
        _state.update {
            it.copy(
                otaState = it.otaState.copy(
                    showDialog = true,
                    downloading = true,
                    progress = null,
                    readyApkFile = null,
                    signatureMismatch = false,
                    statusMessage = "正在连接更新镜像...",
                    errorMessage = ""
                )
            )
        }
        otaDownloadJob = viewModelScope.launch(Dispatchers.IO) {
            // Wait for any previously cancelled download to release/clean .part before starting
            previousJob?.cancel()
            runCatching { previousJob?.join() }
            if (otaDownloadToken.get() != myToken) return@launch
            try {
                val dl = container.otaUpdateClient.downloadVerifiedApk(
                    manifest = manifest,
                    cacheDir = container.otaCacheDir,
                    onProgress = { prog ->
                        if (otaDownloadToken.get() == myToken) {
                            _state.update { cur ->
                                cur.copy(otaState = cur.otaState.copy(progress = prog))
                            }
                        }
                    }
                )
                if (otaDownloadToken.get() != myToken) return@launch
                ApkInstaller.cleanupStaleCache(container.otaCacheDir, keepFileName = dl.apkFile.name)
                val verify = ApkInstaller.verifyDownloadedApk(container.appContext, dl.apkFile)
                val canInstall = ApkInstaller.canRequestPackageInstalls(container.appContext)
                if (otaDownloadToken.get() != myToken) return@launch
                when (verify) {
                    is ApkVerifyStatus.Matched -> {
                        val sourceDesc = if (dl.reusedCache) "本地已校验缓存" else dl.sourceMirror.name.ifBlank { dl.sourceMirror.id }
                        _state.update { cur ->
                            cur.copy(
                                otaState = cur.otaState.copy(
                                    downloading = false,
                                    readyApkFile = dl.apkFile,
                                    signatureMismatch = false,
                                    canInstallUnknownApps = canInstall,
                                    statusMessage = "下载并校验完成（来源：$sourceDesc，SHA-256 与签名一致）",
                                    errorMessage = ""
                                )
                            )
                        }
                    }
                    is ApkVerifyStatus.SignatureMismatch -> {
                        runCatching { dl.apkFile.delete() }
                        _state.update { cur ->
                            cur.copy(
                                otaState = cur.otaState.copy(
                                    downloading = false,
                                    readyApkFile = null,
                                    signatureMismatch = true,
                                    statusMessage = "",
                                    errorMessage = "当前已装版本与新版 Release 签名证书不一致，Android 不允许直接覆盖安装。请先备份配置并卸载旧版，再前往 Releases 页面安装新版。"
                                )
                            )
                        }
                    }
                    is ApkVerifyStatus.InvalidApk -> {
                        runCatching { dl.apkFile.delete() }
                        _state.update { cur ->
                            cur.copy(
                                otaState = cur.otaState.copy(
                                    downloading = false,
                                    readyApkFile = null,
                                    statusMessage = "",
                                    errorMessage = "安装包安全校验未通过：${verify.reason}"
                                )
                            )
                        }
                    }
                }
            } catch (_: CancellationException) {
                if (otaDownloadToken.get() == myToken) {
                    _state.update { cur ->
                        cur.copy(
                            otaState = cur.otaState.copy(
                                downloading = false,
                                progress = null,
                                statusMessage = "已取消下载"
                            )
                        )
                    }
                }
            } catch (e: Throwable) {
                if (otaDownloadToken.get() == myToken) {
                    _state.update { cur ->
                        cur.copy(
                            otaState = cur.otaState.copy(
                                downloading = false,
                                progress = null,
                                statusMessage = "",
                                errorMessage = "下载更新失败：${SecretMasker.redact(e.message ?: e.toString())}"
                            )
                        )
                    }
                }
            }
        }
    }

    fun cancelOtaDownload() {
        otaDownloadToken.incrementAndGet()
        otaDownloadJob?.cancel()
        _state.update { cur ->
            cur.copy(
                otaState = cur.otaState.copy(
                    downloading = false,
                    progress = null,
                    statusMessage = "已取消下载"
                )
            )
        }
    }

    fun clearBanner() {
        _state.update { it.copy(statusBanner = "") }
    }

    fun setBanner(msg: String) {
        _state.update { it.copy(statusBanner = SecretMasker.redact(msg)) }
    }

    fun openOnboarding() {
        _state.update { it.copy(showOnboardingOverride = true) }
    }

    fun finishOnboarding() {
        updateConfig { it.copy(onboardingCompleted = true) }
        _state.update { it.copy(showOnboardingOverride = false) }
    }

    fun openLegalViewer() {
        _state.update { it.copy(showLegalViewer = true) }
    }

    fun closeLegalViewer() {
        _state.update { it.copy(showLegalViewer = false) }
    }

    fun acceptLegalConsent() {
        viewModelScope.launch(Dispatchers.IO) {
            configMutex.withLock {
                LegalConsentCoordinator.acceptConsent(
                    configStore = container.configStore,
                    nowIso = OffsetDateTime.now().toString(),
                    scheduleAlarms = { cfg -> container.alarmScheduler.scheduleNextDaily(cfg) },
                    syncKeepAlive = { enabled -> AutomationForegroundService.syncKeepAlive(container.appContext, enabled) }
                )
            }
            refreshAll()
        }
    }

    fun declineUpgradeLegalConsent() {
        LegalConsentCoordinator.declineUpgrade(
            configStore = container.configStore,
            cancelAlarms = { container.alarmScheduler.cancelAll() },
            stopKeepAlive = { AutomationForegroundService.syncKeepAlive(container.appContext, false) }
        )
    }

    fun switchExecutionMode(mode: ExecutionMode, showToast: Boolean = true) {
        viewModelScope.launch(Dispatchers.IO) {
            configMutex.withLock {
                container.configStore.update { it.copy(executionMode = mode) }
            }
            if (showToast) {
                val label = if (mode == ExecutionMode.PROTOCOL_API) {
                    "已切换至「直连协议模式」（免 Shizuku / 免微信；原 Shizuku 配置已保留）"
                } else {
                    "已切换至「Shizuku 控屏模式」（不踢官方 App；原协议凭据已保留）"
                }
                setBanner(label)
            }
            refreshAll()
        }
    }

    fun fetchProtocolAppSecrets() {
        if (_state.value.protocolBusy) return
        viewModelScope.launch(Dispatchers.IO) {
            _state.update { it.copy(protocolBusy = true, statusBanner = "正在提取领克签名密钥...") }
            try {
                val res = container.keyVaultExtractor.fetchAppSecrets()
                configMutex.withLock {
                    container.configStore.update {
                        it.copy(
                            protocolNativeAppKey = res.nativeAppKey,
                            protocolNativeAppSecret = res.nativeAppSecret
                        )
                    }
                }
                val srcLabel = if (res.source == "local_apk") {
                    "本机已装领克 APK（零流量）"
                } else {
                    val kb = maxOf(1L, (res.downloadedBytes + 512L) / 1024L)
                    "官方 CDN v${res.apkVersion} 切片（约 ${kb} KB）"
                }
                setBanner("签名密钥提取成功（来源：$srcLabel，已加密保存）")
            } catch (e: Throwable) {
                setBanner("提取签名密钥失败：${SecretMasker.redact(e.message ?: e.toString())}")
            } finally {
                _state.update { it.copy(protocolBusy = false) }
                refreshAll()
            }
        }
    }

    suspend fun prepareGeetestForLogin(mobile: String): Result<GeetestLoginStepResult> = withContext(Dispatchers.IO) {
        runCatching {
            var cfg = container.configStore.load()
            var secrets = container.protocolStateStore.resolveSecrets(cfg)
            if (!secrets.hasRequiredSignSecrets()) {
                val extracted = container.keyVaultExtractor.fetchAppSecrets()
                cfg = configMutex.withLock {
                    container.configStore.update {
                        it.copy(
                            protocolNativeAppKey = extracted.nativeAppKey,
                            protocolNativeAppSecret = extracted.nativeAppSecret
                        )
                    }
                }
                secrets = container.protocolStateStore.resolveSecrets(cfg)
            }
            val currentState = container.protocolStateStore.load()
            val devId = currentState.deviceId
                .ifBlank { cfg.protocolManualDeviceId }
                .ifBlank { ProtocolCrypto.randomDeviceId16() }
            val client = container.createProtocolApiClient(secrets, deviceId = devId)
            val geetestCfg = client.getSecurityConfig(devId)
            refreshAll()
            GeetestLoginStepResult(deviceId = devId, config = geetestCfg)
        }.onFailure { err ->
            setBanner("初始化滑块失败：${SecretMasker.redact(err.message ?: err.toString())}")
        }
    }

    suspend fun validateGeetestAndSendSms(
        deviceId: String,
        mobile: String,
        payload: GeetestValidatePayload
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val cfg = container.configStore.load()
            val secrets = container.protocolStateStore.resolveSecrets(cfg)
            val client = container.createProtocolApiClient(secrets, deviceId = deviceId)
            val certifyId = client.validateGeetest(deviceId, payload)
            client.sendLoginSms(deviceId, mobile, certifyId)
        }
    }

    suspend fun completeSmsLogin(
        deviceId: String,
        mobile: String,
        smsCode: String
    ): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val cfg = container.configStore.load()
            val secrets = container.protocolStateStore.resolveSecrets(cfg)
            val client = container.createProtocolApiClient(secrets, deviceId = deviceId)
            val res = client.loginByMobileCode(deviceId, mobile, smsCode)
            val nextState = container.protocolStateStore.applyLoginCredentials(
                rawState = container.protocolStateStore.load(),
                token = res.token,
                refreshToken = res.refreshToken,
                expireAt = res.expireAt,
                refreshExpireAt = res.refreshExpireAt,
                deviceId = deviceId,
                configManualRefreshToken = cfg.protocolManualRefreshToken,
                source = "android_login",
                nowIso = OffsetDateTime.now().toString()
            )
            container.protocolStateStore.save(nextState)
            configMutex.withLock {
                container.configStore.update {
                    it.copy(
                        protocolManualDeviceId = it.protocolManualDeviceId.ifBlank { deviceId },
                        protocolManualToken = ""
                    )
                }
            }
            val msg = "协议登录成功（${SecretMasker.maskMobile(mobile)}，30 天 RefreshToken 已加密保存；同账号官方 App 将退出登录）"
            setBanner(msg)
            refreshAll()
            msg
        }
    }

    fun importProtocolJson(rawJson: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                configMutex.withLock {
                    val curCfg = container.configStore.load()
                    val curState = container.protocolStateStore.load()
                    val outcome = ProtocolConfigImporter.importJson(
                        rawJson = rawJson,
                        currentConfig = curCfg,
                        currentState = curState,
                        nowIso = OffsetDateTime.now().toString()
                    )
                    container.configStore.save(outcome.updatedConfig)
                    container.protocolStateStore.save(outcome.updatedState)
                    setBanner("导入成功（已加密保存）：${outcome.updatedLabels.joinToString("、")}")
                }
            }.onFailure { err ->
                setBanner("导入失败：${SecretMasker.redact(err.message ?: err.toString())}")
            }
            refreshAll()
        }
    }

    fun clearProtocolSecrets() {
        viewModelScope.launch(Dispatchers.IO) {
            configMutex.withLock {
                container.configStore.update {
                    it.copy(
                        protocolNativeAppKey = "",
                        protocolNativeAppSecret = "",
                        protocolNativeAppCode = "",
                        protocolLoginAppCode = "",
                        protocolManualRefreshToken = "",
                        protocolManualDeviceId = "",
                        protocolManualToken = ""
                    )
                }
                container.protocolStateStore.clearAll()
            }
            _state.update { it.copy(protocolStatusSnapshot = null) }
            setBanner("已彻底清除全部协议签名密钥与账号凭据（Shizuku 配置与通知配置不受影响）")
            refreshAll()
        }
    }

    fun queryProtocolStatusOnly() {
        if (_state.value.protocolBusy || _state.value.isRunning) return
        viewModelScope.launch(Dispatchers.IO) {
            _state.update { it.copy(protocolBusy = true, statusBanner = "正在只读查验领克线上状态...") }
            try {
                val snap = container.createProtocolEngine().queryStatusOnly()
                _state.update {
                    it.copy(
                        protocolStatusSnapshot = snap,
                        statusBanner = "查验成功：${if (snap.alreadySigned) "今日已签到" else "今日待签到"} · Co积分 ${snap.coPoints} · 能量体 ${snap.growthValue}"
                    )
                }
            } catch (e: Throwable) {
                setBanner("查验失败：${SecretMasker.redact(e.message ?: e.toString())}")
            } finally {
                _state.update { it.copy(protocolBusy = false) }
                refreshAll()
            }
        }
    }

    fun requestShizukuPermission() {
        runCatching { container.shizukuBridge.requestPermission() }
            .onFailure { setBanner("请求 Shizuku 授权失败: ${it.message}") }
    }

    fun probeShizukuCapabilities() {
        viewModelScope.launch(Dispatchers.IO) {
            setBanner("正在通过 Shizuku 探测安全设置与模拟点击能力...")
            val probe = container.shizukuBridge.probeCapabilities(LynkCoAccessibilityService.backend.isConnected)
            _state.update {
                it.copy(
                    capabilityProbe = probe,
                    shizukuRunning = probe.shizukuRunning,
                    shizukuGranted = probe.permissionGranted,
                    statusBanner = probe.detail
                )
            }
        }
    }

    fun updateConfig(transform: (AppConfig) -> AppConfig) {
        viewModelScope.launch(Dispatchers.IO) {
            configMutex.withLock {
                val updated = container.configStore.update(transform)
                if (updated.scheduleEnabled) {
                    container.alarmScheduler.scheduleNextDaily(updated)
                } else {
                    container.alarmScheduler.cancelAll()
                }
                AutomationForegroundService.syncKeepAlive(container.appContext, updated.keepAliveEnabled)
            }
            refreshAll()
        }
    }

    fun toggleKeepAlive(enabled: Boolean) {
        viewModelScope.launch(Dispatchers.IO) {
            var startedOk = true
            configMutex.withLock {
                val updated = container.configStore.update { it.copy(keepAliveEnabled = enabled) }
                startedOk = AutomationForegroundService.syncKeepAlive(container.appContext, updated.keepAliveEnabled)
            }
            delay(250L)
            val msg = when {
                !enabled -> "已关闭常驻通知栏保活（恢复平时零驻留、闹钟冷启动模式）"
                startedOk -> "已开启常驻通知栏保活（静音低优先级通知，防止国产 ROM 清理后台）"
                else -> "配置已保存，但系统暂未允许启动常驻通知；请检查通知权限与忽略电池优化"
            }
            setBanner(msg)
            refreshAll()
        }
    }

    fun resetPinCircuitBreaker() {
        viewModelScope.launch(Dispatchers.IO) {
            container.unlockController.resetPinCircuitBreaker()
            setBanner("已解除 PIN 自动解锁熔断，下次锁屏时可正常单次尝试")
            refreshAll()
        }
    }

    fun testUnlockIn5Seconds() {
        viewModelScope.launch(Dispatchers.IO) {
            if (!container.shizukuBridge.isShizukuAliveAndAuthorized()) {
                setBanner("请先启动并授权 Shizuku 后再进行解锁实测")
                return@launch
            }
            setBanner("5 秒后将自动息屏并实测解锁，请勿触碰屏幕...")
            delay(5_000L)
            container.unlockController.resetPinCircuitBreaker()
            runCatching {
                container.deviceController.sleepScreen()
                delay(1_800L)
                val lockedState = container.deviceController.checkLockStatus()
                if (!lockedState.isLocked) {
                    error("设备息屏后未进入锁屏状态（可能锁屏延迟未生效或 ROM 限制按键），无法验证解锁")
                }
                val outcome = container.unlockController.unlockIfNeeded(container.configStore.load())
                if (!outcome.attempted) {
                    error("未触发实际解锁动作：${outcome.detail}")
                }
                setBanner("解锁实测成功：${outcome.detail}")
            }.onFailure { err ->
                setBanner("解锁实测未通过：${err.message}")
            }
            refreshAll()
        }
    }

    fun runWorkflowNow(forceRun: Boolean = false, signOnlyOverride: Boolean = false) {
        if (_state.value.isRunning || _state.value.protocolBusy) {
            setBanner("已有任务或协议操作正在运行，请等待完成")
            return
        }
        viewModelScope.launch(Dispatchers.IO) {
            _state.update { it.copy(isRunning = true, liveStage = "INIT", statusBanner = "任务已启动...") }
            try {
                val record = container.executionDispatcher.run(
                    options = WorkflowRunOptions(
                        forceRun = forceRun,
                        signOnlyOverride = signOnlyOverride,
                        sendNotifications = true,
                        triggeredByAlarm = false
                    ),
                    onStageProgress = { stage ->
                        _state.update { it.copy(liveStage = stage) }
                    }
                )
                val summary = when (record.status) {
                    "success" -> "执行成功：签到(${record.signStatus}) / 分享(${record.shareStatus})"
                    "skipped" -> "今日已完成，已按当日锁跳过"
                    else -> "执行失败：${record.error}"
                }
                _state.update { it.copy(lastRunResult = record, statusBanner = SecretMasker.redact(summary)) }
            } catch (e: Throwable) {
                _state.update { it.copy(statusBanner = "运行异常：${SecretMasker.redact(e.message ?: e.toString())}") }
            } finally {
                _state.update { it.copy(isRunning = false, liveStage = "") }
                refreshAll()
            }
        }
    }

    fun testNotificationChannel(channel: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val cfg = container.configStore.load()
            val res = container.notificationDispatcher.testChannel(cfg, channel)
            val msg = when {
                res.sent -> "[$channel] 测试推送发送成功"
                res.skipped -> "[$channel] 未填写 Key / Webhook，已跳过"
                else -> "[$channel] 测试推送失败：${res.error}"
            }
            setBanner(msg)
        }
    }

    fun startCalibrationNotificationGuide(openLynkCo: Boolean = true) {
        viewModelScope.launch(Dispatchers.IO) {
            container.calibrationSession.startNotificationGuide(1)
            if (openLynkCo && container.shizukuBridge.isShizukuAliveAndAuthorized()) {
                runCatching { container.deviceController.startApp("com.lynkco.customer") }
            }
            setBanner("已开启通知栏 4 步截屏引导：在微信对应界面下拉通知栏点击「截取步骤 X/4」即可")
            refreshAll()
        }
    }

    fun cancelCalibrationNotificationGuide() {
        container.calibrationSession.cancelNotificationGuide()
        setBanner("已结束微信标定截屏引导")
    }

    fun importCalibrationImage(step: WeChatStep, uri: Uri) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val target = container.calibrationSession.getCaptureFile(step)
                container.appContext.contentResolver.openInputStream(uri)?.use { input ->
                    target.outputStream().use { output -> input.copyTo(output) }
                } ?: error("无法读取所选图片")
                setBanner("已导入步骤 ${step.index} 截图")
            }.onFailure { e ->
                setBanner("导入截图失败: ${e.message}")
            }
            refreshAll()
        }
    }

    fun getCalibrationCaptureFile(step: WeChatStep): File =
        container.calibrationSession.getCaptureFile(step)

    fun testOcrOnCalibrationStep(step: WeChatStep) {
        viewModelScope.launch(Dispatchers.IO) {
            val file = container.calibrationSession.getCaptureFile(step)
            if (!file.exists() || file.length() == 0L) {
                _state.update { it.copy(calibrationOcrPreview = "请先截取或导入步骤 ${step.index}/4 截图后再试测 OCR") }
                return@launch
            }
            _state.update { it.copy(calibrationOcrPreview = "正在运行离线中文 OCR 识别...") }
            runCatching {
                val bytes = file.readBytes()
                val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
                android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                val w = opts.outWidth.coerceAtLeast(1080)
                val h = opts.outHeight.coerceAtLeast(2400)
                val lines = container.ocrEngine.recognizePng(bytes)
                val cfg = container.configStore.load()
                val targetChat = cfg.wechatTargetChat.trim().ifEmpty { "文件传输助手" }
                val hit = when (step) {
                    WeChatStep.SELECT_CHAT -> io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findTargetChat(lines, targetChat, h)
                    WeChatStep.CONFIRM_SEND -> io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findConfirmSendButton(lines, w, h)
                    WeChatStep.STAY_IN_WECHAT -> io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findStayInWeChatButton(lines, h)
                    WeChatStep.OPEN_SHARED_CARD -> io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findSharedCard(lines, "", h)
                }
                val sample = lines.take(10).joinToString(" | ") { it.text }.ifBlank { "(未识出任何文字)" }
                val verdict = if (hit != null) {
                    "✓ 离线 OCR 已精准命中：「${hit.text}」(${hit.bounds.centerX}, ${hit.bounds.centerY})"
                } else if (step == WeChatStep.SELECT_CHAT && WeChatStep.isSymbolicOrShortChatName(targetChat)) {
                    "✗ 离线 OCR 未命中「$targetChat」（符号/短昵称容易漏识）→ 请点选下方标定点并开启「允许步骤 1 回退标定点 1」"
                } else {
                    "✗ 离线 OCR 未命中本步目标，建议完成标定点兜底"
                }
                _state.update { it.copy(calibrationOcrPreview = "$verdict\n识别样例：$sample") }
            }.onFailure { e ->
                _state.update { it.copy(calibrationOcrPreview = "OCR 试测异常：${e.message}") }
            }
        }
    }

    fun clearCalibrationOcrPreview() {
        _state.update { it.copy(calibrationOcrPreview = "") }
    }

    fun saveCalibrationPoints(points: Map<Int, CalibrationPoint>, imageWidth: Int, imageHeight: Int) {
        viewModelScope.launch(Dispatchers.IO) {
            val screen = _state.value.currentScreenSize
            val calW = if (imageWidth > 0) imageWidth else screen.first.coerceAtLeast(1080)
            val calH = if (imageHeight > 0) imageHeight else screen.second.coerceAtLeast(2400)
            val profile = CalibrationProfile(
                points = points,
                calibratedWidth = calW,
                calibratedHeight = calH,
                updatedAtIso = OffsetDateTime.now().toString()
            )
            container.calibrationStore.save(profile)
            setBanner("已保存微信 4 点标定（基准分辨率 ${calW}x${calH}）")
            refreshAll()
        }
    }

    fun clearCalibration() {
        viewModelScope.launch(Dispatchers.IO) {
            container.calibrationStore.clear()
            container.calibrationSession.clearCaptures()
            setBanner("已清除本机微信标定数据")
            refreshAll()
        }
    }

    fun saveRulesOverride(rawJson: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val parsed = container.rulesRepository.saveOverride(rawJson)
                val warn = if (parsed.warnings.isNotEmpty()) {
                    "（注意：${parsed.warnings.size} 条微信硬编码坐标已自动剥离）"
                } else {
                    ""
                }
                setBanner("规则热更新保存成功$warn")
            }.onFailure { e ->
                setBanner("规则校验失败，未保存：${e.message}")
            }
            refreshAll()
        }
    }

    fun resetRulesToDefault() {
        viewModelScope.launch(Dispatchers.IO) {
            container.rulesRepository.resetToDefault()
            setBanner("已恢复内置默认规则")
            refreshAll()
        }
    }

    fun clearTodayDoneOnly() {
        viewModelScope.launch(Dispatchers.IO) {
            container.dailyDoneStore.clearToday()
            setBanner("已清除今日完成锁（历史记录已保留），下次定时闹钟将正常唤醒执行")
            refreshAll()
        }
    }

    fun applyScheduleTime(hour: Int, minute: Int) {
        viewModelScope.launch(Dispatchers.IO) {
            val safeH = hour.coerceIn(0, 23)
            val safeM = minute.coerceIn(0, 59)
            var nextDesc = "未开启定时"
            configMutex.withLock {
                val updated = container.configStore.update {
                    it.copy(scheduleEnabled = true, scheduleHour = safeH, scheduleMinute = safeM)
                }
                val triggerAt = container.alarmScheduler.scheduleNextDaily(updated)
                if (triggerAt != null) {
                    val dt = ZonedDateTime.ofInstant(Instant.ofEpochMilli(triggerAt), ZoneId.systemDefault())
                    nextDesc = dt.format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
                }
                if (updated.keepAliveEnabled) {
                    AutomationForegroundService.syncKeepAlive(container.appContext, true)
                }
            }
            setBanner("定时已生效！下次精准唤醒时间：$nextDesc")
            refreshAll()
        }
    }

    fun clearRunHistory() {
        viewModelScope.launch(Dispatchers.IO) {
            container.runArchiveStore.clearAll()
            container.dailyDoneStore.clearToday()
            setBanner("已清理全部历史运行归档与今日完成锁")
            refreshAll()
        }
    }

    suspend fun exportDiagnosticZip(runId: String): File = withContext(Dispatchers.IO) {
        val outDir = File(container.appContext.cacheDir, "exports").apply { mkdirs() }
        val outZip = File(outDir, "lynkco_diag_${runId}.zip")
        container.runArchiveStore.exportDiagnosticZip(runId, outZip)
    }

    fun getRunDir(runId: String): File = container.runArchiveStore.getRunDir(runId)

    private fun readPhysicalDisplaySize(ctx: Context): Pair<Int, Int> {
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
        if (wm != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bounds = wm.maximumWindowMetrics.bounds
                if (bounds.width() > 0 && bounds.height() > 0) {
                    return bounds.width() to bounds.height()
                }
            } else {
                val dm = DisplayMetrics()
                @Suppress("DEPRECATION")
                wm.defaultDisplay?.getRealMetrics(dm)
                if (dm.widthPixels > 0 && dm.heightPixels > 0) {
                    return dm.widthPixels to dm.heightPixels
                }
            }
        }
        val fallback = ctx.resources.displayMetrics
        return fallback.widthPixels to fallback.heightPixels
    }

    class Factory(private val container: AppContainer) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return MainViewModel(container) as T
        }
    }
}
