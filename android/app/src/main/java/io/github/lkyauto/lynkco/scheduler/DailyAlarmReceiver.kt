package io.github.lkyauto.lynkco.scheduler

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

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
        ContextCompat.startForegroundService(context, svcIntent)
    }
}
