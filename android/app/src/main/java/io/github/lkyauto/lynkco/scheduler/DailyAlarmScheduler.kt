package io.github.lkyauto.lynkco.scheduler

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import io.github.lkyauto.lynkco.state.AppConfig
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

class DailyAlarmScheduler(
    private val context: Context
) {
    private val alarmManager: AlarmManager?
        get() = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager

    fun canScheduleExactAlarms(): Boolean {
        val am = alarmManager ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.canScheduleExactAlarms()
        } else {
            true
        }
    }

    fun scheduleNextDaily(config: AppConfig, nowMillis: Long = System.currentTimeMillis()): Long? {
        if (!config.scheduleEnabled) {
            cancelAll()
            return null
        }
        val am = alarmManager ?: return null
        val nowZdt = ZonedDateTime.ofInstant(Instant.ofEpochMilli(nowMillis), ZoneId.systemDefault())
        val triggerAt = computeNextTriggerMillis(config.scheduleHour, config.scheduleMinute, nowZdt)
        val pi = createPendingIntent(REQ_DAILY, isRetry = false)
        setExactAlarmClock(am, triggerAt, pi)
        return triggerAt
    }

    fun scheduleTransientRetry(config: AppConfig, nowMillis: Long = System.currentTimeMillis()): Long {
        val am = alarmManager ?: return nowMillis
        val delayMs = config.retryDelayMinutes.coerceIn(5, 180) * 60_000L
        val triggerAt = nowMillis + delayMs
        val pi = createPendingIntent(REQ_RETRY, isRetry = true)
        setExactAlarmClock(am, triggerAt, pi)
        return triggerAt
    }

    fun cancelAll() {
        val am = alarmManager ?: return
        am.cancel(createPendingIntent(REQ_DAILY, isRetry = false))
        am.cancel(createPendingIntent(REQ_RETRY, isRetry = true))
    }

    private fun setExactAlarmClock(am: AlarmManager, triggerAtMillis: Long, operation: PendingIntent) {
        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val showIntent = launchIntent?.let {
            PendingIntent.getActivity(
                context,
                REQ_SHOW,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        runCatching {
            val info = AlarmManager.AlarmClockInfo(triggerAtMillis, showIntent)
            am.setAlarmClock(info, operation)
        }.onFailure {
            runCatching {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, operation)
            }
        }
    }

    private fun createPendingIntent(requestCode: Int, isRetry: Boolean): PendingIntent {
        val intent = Intent(context, DailyAlarmReceiver::class.java).apply {
            action = ACTION_DAILY_ALARM
            putExtra(EXTRA_IS_RETRY, isRetry)
        }
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    companion object {
        const val ACTION_DAILY_ALARM = "io.github.lkyauto.lynkco.action.DAILY_ALARM"
        const val EXTRA_IS_RETRY = "extra_is_retry"
        private const val REQ_DAILY = 7001
        private const val REQ_RETRY = 7002
        private const val REQ_SHOW = 7003

        fun computeNextTriggerMillis(hour: Int, minute: Int, now: ZonedDateTime): Long {
            val safeHour = hour.coerceIn(0, 23)
            val safeMinute = minute.coerceIn(0, 59)
            var candidate = now
                .withHour(safeHour)
                .withMinute(safeMinute)
                .withSecond(0)
                .withNano(0)
            if (!candidate.isAfter(now)) {
                candidate = candidate.plusDays(1)
            }
            return candidate.toInstant().toEpochMilli()
        }
    }
}
