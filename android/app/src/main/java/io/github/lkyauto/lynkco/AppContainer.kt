package io.github.lkyauto.lynkco

import android.content.Context
import io.github.lkyauto.lynkco.a11y.LynkCoAccessibilityService
import io.github.lkyauto.lynkco.calibration.CalibrationStore
import io.github.lkyauto.lynkco.calibration.WeChatCalibrationSession
import io.github.lkyauto.lynkco.engine.DailyWorkflowEngine
import io.github.lkyauto.lynkco.engine.DeviceController
import io.github.lkyauto.lynkco.engine.ExecutionDispatcher
import io.github.lkyauto.lynkco.engine.UnlockController
import io.github.lkyauto.lynkco.engine.WeChatShareExecutor
import io.github.lkyauto.lynkco.notify.AndroidLocalNotifier
import io.github.lkyauto.lynkco.notify.NotificationDispatcher
import io.github.lkyauto.lynkco.ocr.MlKitChineseOcrEngine
import io.github.lkyauto.lynkco.ota.OtaUpdateClient
import io.github.lkyauto.lynkco.protocol.KeyVaultExtractor
import io.github.lkyauto.lynkco.protocol.LynkCoApiClient
import io.github.lkyauto.lynkco.protocol.ProtocolStateStore
import io.github.lkyauto.lynkco.protocol.ProtocolWorkflowEngine
import io.github.lkyauto.lynkco.protocol.ResolvedProtocolSecrets
import io.github.lkyauto.lynkco.rules.RulesRepository
import io.github.lkyauto.lynkco.scheduler.DailyAlarmScheduler
import io.github.lkyauto.lynkco.shizuku.AccessibilityGuard
import io.github.lkyauto.lynkco.shizuku.ShizukuBridge
import io.github.lkyauto.lynkco.state.AndroidKeystoreCipher
import io.github.lkyauto.lynkco.state.DailyDoneStore
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.RunArchiveStore
import java.io.File

class AppContainer(context: Context) {
    val appContext: Context = context.applicationContext

    val configStore = EncryptedConfigStore(
        file = File(appContext.filesDir, "config.json"),
        cipher = AndroidKeystoreCipher()
    )

    val protocolStateStore = ProtocolStateStore(
        file = File(appContext.filesDir, "protocol_state.json"),
        cipher = AndroidKeystoreCipher()
    )

    val protocolHttpClient = LynkCoApiClient.defaultHttpClient(timeoutSec = 30)

    val otaCacheDir: File = File(appContext.cacheDir, "ota")

    val otaUpdateClient = OtaUpdateClient(
        httpClient = OtaUpdateClient.defaultHttpClient()
    )

    val keyVaultExtractor = KeyVaultExtractor.fromContext(
        context = appContext,
        client = protocolHttpClient
    )

    val dailyDoneStore = DailyDoneStore(
        file = File(appContext.filesDir, "daily_done.json")
    )

    val runArchiveStore = RunArchiveStore(
        rootDir = File(appContext.filesDir, "runs"),
        maxRuns = 20,
        maxDays = 14
    )

    val calibrationStore = CalibrationStore(
        file = File(appContext.filesDir, "wechat_calibration.json")
    )

    val rulesRepository = RulesRepository(
        defaultLoader = {
            appContext.assets.open("rules_default.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        },
        overrideFile = File(appContext.filesDir, "rules_override.json")
    )

    val shizukuBridge = ShizukuBridge(appContext)

    val accessibilityComponentName: String =
        "${appContext.packageName}/${LynkCoAccessibilityService::class.java.name}"

    val accessibilityGuard = AccessibilityGuard(
        shell = shizukuBridge,
        a11y = LynkCoAccessibilityService.backend,
        configStore = configStore,
        componentName = accessibilityComponentName
    )

    val deviceController = DeviceController(
        shell = shizukuBridge,
        a11y = LynkCoAccessibilityService.backend,
        systemLockReader = DeviceController.createSystemLockReader(appContext)
    )

    val unlockController = UnlockController(
        device = deviceController,
        configStore = configStore
    )

    val ocrEngine = MlKitChineseOcrEngine()

    val weChatShareExecutor = WeChatShareExecutor(
        device = deviceController,
        ocrEngine = ocrEngine,
        calibrationStore = calibrationStore
    )

    val localNotifier = AndroidLocalNotifier(appContext)

    val notificationDispatcher = NotificationDispatcher(
        localSink = localNotifier
    )

    val alarmScheduler = DailyAlarmScheduler(appContext)

    val calibrationSession = WeChatCalibrationSession(
        context = appContext,
        shell = shizukuBridge,
        capturesDir = File(appContext.filesDir, "calibration")
    )

    val workflowMutex = kotlinx.coroutines.sync.Mutex()

    val executionDispatcher = ExecutionDispatcher(
        configStore = configStore,
        runShizuku = { options, onProgress ->
            createWorkflowEngine(onStageProgress = onProgress).run(options)
        },
        runProtocol = { options, onProgress ->
            createProtocolEngine(onStageProgress = onProgress).run(options)
        }
    )

    fun createProtocolApiClient(
        secrets: ResolvedProtocolSecrets,
        deviceId: String = "",
        token: String = "",
        retries: Int = 2
    ): LynkCoApiClient {
        return LynkCoApiClient(
            httpClient = protocolHttpClient,
            secrets = secrets,
            deviceId = deviceId,
            token = token,
            retries = retries
        )
    }

    fun createProtocolEngine(onStageProgress: (String) -> Unit = {}): ProtocolWorkflowEngine {
        return ProtocolWorkflowEngine(
            configStore = configStore,
            protocolStateStore = protocolStateStore,
            dailyDoneStore = dailyDoneStore,
            runArchiveStore = runArchiveStore,
            notificationDispatcher = notificationDispatcher,
            apiClientFactory = { secrets, deviceId, token, retries ->
                createProtocolApiClient(secrets, deviceId, token, retries)
            },
            onStageProgress = onStageProgress,
            executionMutex = workflowMutex
        )
    }

    fun createWorkflowEngine(onStageProgress: (String) -> Unit = {}): DailyWorkflowEngine {
        return DailyWorkflowEngine(
            device = deviceController,
            a11yGuard = accessibilityGuard,
            unlockController = unlockController,
            rulesRepository = rulesRepository,
            weChatShareExecutor = weChatShareExecutor,
            configStore = configStore,
            dailyDoneStore = dailyDoneStore,
            runArchiveStore = runArchiveStore,
            notificationDispatcher = notificationDispatcher,
            onStageProgress = onStageProgress,
            executionMutex = workflowMutex,
            ocrEngine = ocrEngine
        )
    }
}
