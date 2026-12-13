package io.github.lkyauto.lynkco.scheduler

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import io.github.lkyauto.lynkco.notify.AndroidLocalNotifier
import io.github.lkyauto.lynkco.notify.NotifyPriority

class DailyAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val isRetry = intent.getBooleanExtra(DailyAlarmScheduler.EXTRA_IS_RETRY, false)
        val svcIntent = Intent(context, AutomationForegroundService::class.java).apply {
            action = AutomationForegroundService.ACTION_RUN_DAILY
            putExtra(AutomationForegroundService.EXTRA_TRIGGERED_BY_ALARM, true)
            putExtra(AutomationForegroundService.EXTRA_IS_RETRY, isRetry)
            putExtra(AutomationForegroundService.EXTRA_FORCE_RUN, false)
            putExtra(AutomationForegroundService.EXTRA_SIGN_ONLY, false)
        }
        runCatching {
            ContextCompat.startForegroundService(context, svcIntent)
        }.onFailure { err ->
            runCatching {
                AndroidLocalNotifier(context.applicationContext).post(
                    title = "领克定时任务未能后台启动",
                    body = "系统阻止了后台前台服务启动（${err.javaClass.simpleName}）。请进入 App 向导第 2 步授予「精确闹钟」与「忽略电池优化」权限。",
                    priority = NotifyPriority.HIGH_ALERT
                )
            }
        }
    }
}
