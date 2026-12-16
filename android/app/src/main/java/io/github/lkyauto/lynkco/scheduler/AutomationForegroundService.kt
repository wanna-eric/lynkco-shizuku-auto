package io.github.lkyauto.lynkco.scheduler

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import io.github.lkyauto.lynkco.R
import io.github.lkyauto.lynkco.engine.WorkflowRunOptions
import io.github.lkyauto.lynkco.state.RunRecord
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

data class KeepAliveStatus(
    val enabled: Boolean,
    val scheduleSummary: String
)

internal object ServiceLifecyclePolicy {
    enum class CommandMode {
        RUN_WORKFLOW,
        ENTER_KEEP_ALIVE,
        STOP_IMMEDIATELY
    }

    fun resolveCommandMode(
        action: String?,
        keepAliveEnabled: Boolean,
        activeJobCount: Int
    ): CommandMode {
        if (action == AutomationForegroundService.ACTION_RUN_DAILY) {
            return CommandMode.RUN_WORKFLOW
        }
        return if (keepAliveEnabled || activeJobCount > 0) {
            CommandMode.ENTER_KEEP_ALIVE
        } else {
            CommandMode.STOP_IMMEDIATELY
        }
    }

    fun shouldStopAfterWorkflowFinished(
        remainingActiveJobs: Int,
        keepAliveEnabled: Boolean
    ): Boolean = remainingActiveJobs <= 0 && !keepAliveEnabled

    fun startStickyMode(keepAliveEnabled: Boolean): Int =
        if (keepAliveEnabled) Service.START_STICKY else Service.START_NOT_STICKY

    fun isNonRetryableError(error: String): Boolean {
        if (error.isBlank()) return false
        return NON_RETRYABLE_KEYWORDS.any { error.contains(it, ignoreCase = true) }
    }

    private val NON_RETRYABLE_KEYWORDS = listOf(
        "Shizuku",
        "锁屏",
        "熔断",
        "PIN",
        "登录态已失效",
        "顶下线",
        "RefreshToken",
        "未配置",
        "签名密钥",
        "账号凭据",
        "未找到有效"
    )
}

object AutomationServiceHooks {
    @Volatile
    var runWorkflow: (suspend (Context, WorkflowRunOptions, (String) -> Unit) -> RunRecord?)? = null

    @Volatile
    var onAlarmStartedReschedule: ((Context) -> Unit)? = null

    @Volatile
    var onTransientFailureRetry: ((Context, WorkflowRunOptions, RunRecord) -> Unit)? = null

    @Volatile
    var onSystemReschedule: (suspend (Context) -> Unit)? = null

    @Volatile
    var getKeepAliveStatus: ((Context) -> KeepAliveStatus)? = null
}

class AutomationForegroundService : Service() {

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val activeJobs = java.util.concurrent.atomic.AtomicInteger(0)
    private val latestStartId = java.util.concurrent.atomic.AtomicInteger(0)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStartId.set(startId)
        ensureChannels()

        val keepAlive = queryKeepAliveStatus()
        val mode = ServiceLifecyclePolicy.resolveCommandMode(
            action = intent?.action,
            keepAliveEnabled = keepAlive.enabled,
            activeJobCount = activeJobs.get()
        )

        val initialNotification = if (mode == ServiceLifecyclePolicy.CommandMode.RUN_WORKFLOW || activeJobs.get() > 0) {
            buildForegroundNotification("准备执行领克每日任务...")
        } else {
            buildKeepAliveNotification(keepAlive.scheduleSummary)
        }
        startForegroundCompat(initialNotification)

        when (mode) {
            ServiceLifecyclePolicy.CommandMode.STOP_IMMEDIATELY -> {
                isKeepAliveActive = false
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf(startId)
                return START_NOT_STICKY
            }
            ServiceLifecyclePolicy.CommandMode.ENTER_KEEP_ALIVE -> {
                isKeepAliveActive = keepAlive.enabled
                return ServiceLifecyclePolicy.startStickyMode(keepAlive.enabled)
            }
            ServiceLifecyclePolicy.CommandMode.RUN_WORKFLOW -> {
                isKeepAliveActive = keepAlive.enabled
            }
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
        isWorkflowActive = true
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
                    val nonRetryable = ServiceLifecyclePolicy.isNonRetryableError(record.error)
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
                val remaining = activeJobs.decrementAndGet()
                if (remaining <= 0) {
                    isWorkflowActive = false
                    val freshKeepAlive = queryKeepAliveStatus()
                    if (ServiceLifecyclePolicy.shouldStopAfterWorkflowFinished(remaining, freshKeepAlive.enabled)) {
                        isKeepAliveActive = false
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf(latestStartId.get())
                    } else {
                        isKeepAliveActive = true
                        startForegroundCompat(buildKeepAliveNotification(freshKeepAlive.scheduleSummary))
                    }
                }
            }
        }
        return ServiceLifecyclePolicy.startStickyMode(keepAlive.enabled)
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val keepAlive = queryKeepAliveStatus()
        if (keepAlive.enabled) {
            runCatching { AutomationServiceHooks.onAlarmStartedReschedule?.invoke(applicationContext) }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isKeepAliveActive = false
        isWorkflowActive = false
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun queryKeepAliveStatus(): KeepAliveStatus {
        return runCatching {
            AutomationServiceHooks.getKeepAliveStatus?.invoke(applicationContext)
        }.getOrNull() ?: KeepAliveStatus(enabled = false, scheduleSummary = "按需冷启动")
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun acquireGuardedWakeLock(): PowerManager.WakeLock? {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return null
        return pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lkyauto:DailyWorkflowWakeLock").apply {
            setReferenceCounted(false)
            acquire(MAX_WAKELOCK_MS)
        }
    }

    private fun launchMainPendingIntent(): PendingIntent? {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        return PendingIntent.getActivity(
            this,
            REQ_OPEN_APP,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    private fun buildForegroundNotification(text: String): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("领克自动签到运行中")
            .setContentText(text)
            .setContentIntent(launchMainPendingIntent())
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()

    private fun buildKeepAliveNotification(scheduleSummary: String): Notification =
        NotificationCompat.Builder(this, KEEP_ALIVE_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("领克自动签到后台保活中")
            .setContentText(scheduleSummary)
            .setContentIntent(launchMainPendingIntent())
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .build()

    private fun updateNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(NOTIFICATION_ID, buildForegroundNotification(text))
    }

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val runnerChannel = NotificationChannel(
            CHANNEL_ID,
            "自动化任务前台服务",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "每日定时执行领克签到与分享时保活显示"
            setShowBadge(false)
        }
        val keepAliveChannel = NotificationChannel(
            KEEP_ALIVE_CHANNEL_ID,
            "后台常驻保活通知",
            NotificationManager.IMPORTANCE_MIN
        ).apply {
            description = "国产 ROM 可选常驻静音通知，防止划掉任务卡后被系统清理"
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        nm.createNotificationChannel(runnerChannel)
        nm.createNotificationChannel(keepAliveChannel)
    }

    companion object {
        const val ACTION_RUN_DAILY = "io.github.lkyauto.lynkco.action.RUN_DAILY"
        const val ACTION_SYNC_KEEP_ALIVE = "io.github.lkyauto.lynkco.action.SYNC_KEEP_ALIVE"
        const val EXTRA_TRIGGERED_BY_ALARM = "extra_triggered_by_alarm"
        const val EXTRA_IS_RETRY = "extra_is_retry"
        const val EXTRA_FORCE_RUN = "extra_force_run"
        const val EXTRA_SIGN_ONLY = "extra_sign_only"
        private const val CHANNEL_ID = "lky_fgs_runner"
        private const val KEEP_ALIVE_CHANNEL_ID = "lky_fgs_keepalive"
        private const val NOTIFICATION_ID = 3101
        private const val REQ_OPEN_APP = 3102
        private const val MAX_WAKELOCK_MS = 5L * 60L * 1000L

        @Volatile
        var isKeepAliveActive: Boolean = false
            private set

        @Volatile
        var isWorkflowActive: Boolean = false
            private set

        fun syncKeepAlive(context: Context, enabled: Boolean): Boolean {
            val appCtx = context.applicationContext
            val svcIntent = Intent(appCtx, AutomationForegroundService::class.java).apply {
                action = ACTION_SYNC_KEEP_ALIVE
            }
            return if (enabled) {
                runCatching {
                    ContextCompat.startForegroundService(appCtx, svcIntent)
                    true
                }.getOrDefault(false)
            } else {
                isKeepAliveActive = false
                if (!isWorkflowActive) {
                    runCatching { appCtx.stopService(svcIntent) }
                }
                true
            }
        }
    }
}
