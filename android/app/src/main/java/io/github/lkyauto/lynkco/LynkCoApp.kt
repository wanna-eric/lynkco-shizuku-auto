package io.github.lkyauto.lynkco

import android.app.Application
import io.github.lkyauto.lynkco.calibration.WeChatCalibrationSession
import io.github.lkyauto.lynkco.scheduler.AutomationServiceHooks
import io.github.lkyauto.lynkco.ui.OemGuideHelper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class LynkCoApp : Application() {

    private var _container: AppContainer? = null
    val container: AppContainer
        get() = checkNotNull(_container) { "AppContainer is only initialized in the main process" }

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate() {
        super.onCreate()
        val procName = runCatching { getProcessName() }.getOrNull()
        // CRITICAL: Never initialize UI/container/stores inside Shizuku's remote UserService process
        if (!OemGuideHelper.isMainProcess(packageName, procName)) {
            return
        }

        val c = AppContainer(this)
        _container = c

        WeChatCalibrationSession.activeSessionProvider = { c.calibrationSession }

        AutomationServiceHooks.runWorkflow = { _, options, onProgress ->
            c.createWorkflowEngine(onStageProgress = onProgress).run(options)
        }
        AutomationServiceHooks.onAlarmStartedReschedule = {
            c.alarmScheduler.scheduleNextDaily(c.configStore.load())
        }
        AutomationServiceHooks.onTransientFailureRetry = { _, _, _ ->
            val cfg = c.configStore.load()
            if (cfg.retryOnceOnTransientError) {
                c.alarmScheduler.scheduleTransientRetry(cfg)
            }
        }
        AutomationServiceHooks.onSystemReschedule = {
            val cfg = c.configStore.load()
            if (cfg.scheduleEnabled) {
                c.alarmScheduler.scheduleNextDaily(cfg)
            }
            runCatching { c.accessibilityGuard.recoverPendingCleanupIfNeeded() }
        }

        appScope.launch {
            val cfg = c.configStore.load()
            if (cfg.onboardingCompleted && cfg.scheduleEnabled) {
                c.alarmScheduler.scheduleNextDaily(cfg)
            }
            runCatching { c.accessibilityGuard.recoverPendingCleanupIfNeeded() }
        }
    }
}
