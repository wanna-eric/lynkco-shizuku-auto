package io.github.lkyauto.lynkco.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import io.github.lkyauto.lynkco.R
import java.util.concurrent.atomic.AtomicInteger

class AndroidLocalNotifier(
    private val context: Context
) : LocalNotificationSink {

    private val idGen = AtomicInteger(2000)

    init {
        ensureChannels()
    }

    override fun post(title: String, body: String, priority: NotifyPriority) {
        ensureChannels()
        val channelId = if (priority == NotifyPriority.HIGH_ALERT) {
            CHANNEL_CRITICAL
        } else {
            CHANNEL_DAILY
        }
        val notifPriority = if (priority == NotifyPriority.HIGH_ALERT) {
            NotificationCompat.PRIORITY_HIGH
        } else {
            NotificationCompat.PRIORITY_DEFAULT
        }
        val notification = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(body.lines().firstOrNull().orEmpty())
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(notifPriority)
            .setAutoCancel(true)
            .build()

        runCatching {
            NotificationManagerCompat.from(context).notify(idGen.incrementAndGet(), notification)
        }
    }

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val dailyChannel = NotificationChannel(
            CHANNEL_DAILY,
            "每日签到结果",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "领克每日签到与微信分享执行汇总"
        }
        val alertChannel = NotificationChannel(
            CHANNEL_CRITICAL,
            "关键异常告警",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Shizuku 离线、PIN 解锁熔断或任务失败高优先级告警"
        }
        manager.createNotificationChannel(dailyChannel)
        manager.createNotificationChannel(alertChannel)
    }

    companion object {
        const val CHANNEL_DAILY = "lky_daily_result"
        const val CHANNEL_CRITICAL = "lky_critical_alert"
    }
}
