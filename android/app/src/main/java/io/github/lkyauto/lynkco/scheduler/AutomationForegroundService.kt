package io.github.lkyauto.lynkco.scheduler

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import io.github.lkyauto.lynkco.R
import io.github.lkyauto.lynkco.engine.WorkflowRunOptions
import io.github.lkyauto.lynkco.state.RunRecord
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

object AutomationServiceHooks {
    @Volatile
    var runWorkflow: (suspend (Context, WorkflowRunOptions, (String) -> Unit) -> RunRecord?)? = null

    @Volatile
    var onAlarmStartedReschedule: ((Context) -> Unit)? = null

    @Volatile
    var onTransientFailureRetry: ((Context, WorkflowRunOptions, RunRecord) -> Unit)? = null

    @Volatile
    var onSystemReschedule: (suspend (Context) -> Unit)? = null
}

class AutomationForegroundService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val activeJobs = java.util.concurrent.atomic.AtomicInteger(0)
    private val latestStartId = java.util.concurrent.atomic.AtomicInteger(0)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStartId.set(startId)
        ensureChannel()
        val notification = buildForegroundNotification("准备执行领克每日任务...")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val triggeredByAlarm = intent?.getBooleanExtra(EXTRA_TRIGGERED_BY_ALARM, false) ?: false
        val isRetry = intent?.getBooleanExtra(EXTRA_IS_RETRY, false) ?: false
        val forceRun = intent?.getBooleanExtra(EXTRA_FORCE_RUN, false) ?: false
        val signOnly = intent?.getBooleanExtra(EXTRA_SIGN_ONLY, false) ?: false

        val options = WorkflowRunOptions(
            forceRun = forceRun,
            signOnlyOverride = signOnly,
            sendNotifications = true,
            triggeredByAlarm = triggeredByAlarm,
            isRetryRun = isRetry
        )

        activeJobs.incrementAndGet()
        serviceScope.launch {
            val wakeLock = acquireGuardedWakeLock()
            try {
                if (triggeredByAlarm && !isRetry) {
                    runCatching { AutomationServiceHooks.onAlarmStartedReschedule?.invoke(applicationContext) }
                }
                val runner = AutomationServiceHooks.runWorkflow
                val record = runner?.invoke(applicationContext, options) { stage ->
                    updateNotification("当前阶段：$stage")
                }
                if (record != null && record.status == "failed" && triggeredByAlarm && !isRetry) {
                    val nonRetryable = record.error.contains("Shizuku") ||
                        record.error.contains("锁屏") ||
                        record.error.contains("熔断") ||
                        record.error.contains("PIN")
                    if (!nonRetryable) {
                        runCatching {
                            AutomationServiceHooks.onTransientFailureRetry?.invoke(applicationContext, options, record)
                        }
                    }
                }
            } finally {
                runCatching {
                    if (wakeLock?.isHeld == true) wakeLock.release()
                }
                if (activeJobs.decrementAndGet() <= 0) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf(latestStartId.get())
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun acquireGuardedWakeLock(): PowerManager.WakeLock? {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return null
        return pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lkyauto:DailyWorkflowWakeLock").apply {
            setReferenceCounted(false)
            acquire(MAX_WAKELOCK_MS)
        }
    }

    private fun buildForegroundNotification(text: String) =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("领克自动签到运行中")
            .setContentText(text)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun updateNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(NOTIFICATION_ID, buildForegroundNotification(text))
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "自动化任务前台服务",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "每日定时执行领克签到与分享时保活显示"
        }
        nm.createNotificationChannel(channel)
    }

    companion object {
        const val ACTION_RUN_DAILY = "io.github.lkyauto.lynkco.action.RUN_DAILY"
        const val EXTRA_TRIGGERED_BY_ALARM = "extra_triggered_by_alarm"
        const val EXTRA_IS_RETRY = "extra_is_retry"
        const val EXTRA_FORCE_RUN = "extra_force_run"
        const val EXTRA_SIGN_ONLY = "extra_sign_only"
        private const val CHANNEL_ID = "lky_fgs_runner"
        private const val NOTIFICATION_ID = 3101
        private const val MAX_WAKELOCK_MS = 5L * 60L * 1000L
    }
}
