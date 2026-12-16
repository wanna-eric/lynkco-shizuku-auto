package io.github.lkyauto.lynkco

import android.app.Application
import io.github.lkyauto.lynkco.calibration.WeChatCalibrationSession
import io.github.lkyauto.lynkco.ota.ApkInstaller
import io.github.lkyauto.lynkco.scheduler.AutomationForegroundService
import io.github.lkyauto.lynkco.scheduler.AutomationServiceHooks
import io.github.lkyauto.lynkco.scheduler.DailyAlarmScheduler
import io.github.lkyauto.lynkco.scheduler.KeepAliveStatus
import io.github.lkyauto.lynkco.state.LegalConsentCoordinator
import io.github.lkyauto.lynkco.ui.OemGuideHelper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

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
            c.executionDispatcher.run(options = options, onStageProgress = onProgress)
        }
        AutomationServiceHooks.onAlarmStartedReschedule = {
            val cfg = c.configStore.load()
            if (LegalConsentCoordinator.shouldArmBackgroundScheduling(cfg) && cfg.scheduleEnabled) {
                c.alarmScheduler.scheduleNextDaily(cfg)
            }
        }
        AutomationServiceHooks.onTransientFailureRetry = { _, _, _ ->
            val cfg = c.configStore.load()
            if (LegalConsentCoordinator.shouldArmBackgroundScheduling(cfg) && cfg.retryOnceOnTransientError) {
                c.alarmScheduler.scheduleTransientRetry(cfg)
            }
        }
        AutomationServiceHooks.getKeepAliveStatus = {
            val cfg = c.configStore.load()
            val allowed = LegalConsentCoordinator.shouldArmBackgroundScheduling(cfg)
            val summary = if (allowed && cfg.scheduleEnabled) {
                val triggerAt = DailyAlarmScheduler.computeNextTriggerMillis(
                    cfg.scheduleHour,
                    cfg.scheduleMinute,
                    ZonedDateTime.now()
                )
                val dt = ZonedDateTime.ofInstant(Instant.ofEpochMilli(triggerAt), ZoneId.systemDefault())
                "下次定时：${dt.format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))}（防杀后台已开启）"
            } else {
                "每日定时未开启（仅保持后台常驻）"
            }
            KeepAliveStatus(enabled = allowed && cfg.keepAliveEnabled, scheduleSummary = summary)
        }
        AutomationServiceHooks.onSystemReschedule = {
            val cfg = c.configStore.load()
            if (LegalConsentCoordinator.shouldArmBackgroundScheduling(cfg)) {
                if (cfg.scheduleEnabled) {
                    c.alarmScheduler.scheduleNextDaily(cfg)
                }
                AutomationForegroundService.syncKeepAlive(this, cfg.keepAliveEnabled)
            } else {
                AutomationForegroundService.syncKeepAlive(this, false)
            }
            runCatching { c.accessibilityGuard.recoverPendingCleanupIfNeeded() }
            runCatching {
                ApkInstaller.cleanupStaleCache(
                    otaDir = c.otaCacheDir,
                    maxAgeMillis = 24L * 60L * 60L * 1000L
                )
            }
        }

        appScope.launch {
            val cfg = c.configStore.load()
            if (LegalConsentCoordinator.shouldAutoArmOnAppLaunch(cfg)) {
                if (cfg.scheduleEnabled) {
                    c.alarmScheduler.scheduleNextDaily(cfg)
                }
                if (cfg.keepAliveEnabled) {
                    AutomationForegroundService.syncKeepAlive(this@LynkCoApp, true)
                }
            }
            runCatching { c.accessibilityGuard.recoverPendingCleanupIfNeeded() }
            runCatching {
                ApkInstaller.cleanupStaleCache(
                    otaDir = c.otaCacheDir,
                    maxAgeMillis = 24L * 60L * 60L * 1000L
                )
            }
        }
    }
}
