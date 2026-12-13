package io.github.lkyauto.lynkco.calibration

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import io.github.lkyauto.lynkco.R
import io.github.lkyauto.lynkco.shizuku.PrivilegedShell
import kotlinx.coroutines.delay
import java.io.File

class WeChatCalibrationSession(
    private val context: Context,
    private val shell: PrivilegedShell,
    private val capturesDir: File
) {
    fun getCaptureFile(step: WeChatStep): File {
        capturesDir.mkdirs()
        return File(capturesDir, "step_${step.index}.png")
    }

    fun clearCaptures() {
        capturesDir.listFiles()?.forEach { it.delete() }
    }

    fun startNotificationGuide(stepIndex: Int = 1) {
        ensureChannel()
        postStepNotification(stepIndex.coerceIn(1, 4))
    }

    fun cancelNotificationGuide() {
        runCatching {
            NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
        }
    }

    suspend fun handleCaptureAction(stepIndex: Int): Boolean {
        val step = WeChatStep.fromIndex(stepIndex) ?: return false
        // Explicitly collapse notification shade on Android 12-17 so screencap captures WeChat instead of the drawer
        runCatching { shell.exec("cmd statusbar collapse", 2_000L) }
        delay(550L)
        val png = runCatching { shell.captureScreenPng() }.getOrNull()
        if (png == null || png.isEmpty()) {
            postStepNotification(step.index, errorHint = "截屏失败（请确认 Shizuku 在线），点按钮重试")
            return false
        }
        val target = getCaptureFile(step)
        target.parentFile?.mkdirs()
        target.writeBytes(png)
        vibrateLight()

        if (step.index < 4) {
            postStepNotification(step.index + 1)
        } else {
            postDoneNotification()
        }
        return true
    }

    private fun postStepNotification(stepIndex: Int, errorHint: String? = null) {
        val step = WeChatStep.fromIndex(stepIndex) ?: return
        val captureIntent = Intent(context, CalibrationActionReceiver::class.java).apply {
            action = ACTION_CAPTURE_STEP
            putExtra(EXTRA_STEP_INDEX, step.index)
        }
        val capturePi = PendingIntent.getBroadcast(
            context,
            400 + step.index,
            captureIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val cancelIntent = Intent(context, CalibrationActionReceiver::class.java).apply {
            action = ACTION_CANCEL_SESSION
        }
        val cancelPi = PendingIntent.getBroadcast(
            context,
            499,
            cancelIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val contentText = errorHint ?: step.captureGuide
        val notif = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("微信标定（${step.index}/4 · 对应转发第 ${step.flowStepNumber}/6 步：${step.screenTitle}）")
            .setContentText(contentText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(contentText))
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .addAction(0, "截取 ${step.index}/4（${step.label}）", capturePi)
            .addAction(0, "结束引导", cancelPi)
            .build()

        runCatching { NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notif) }
    }

    private fun postDoneNotification() {
        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        val openPi = launchIntent?.let {
            PendingIntent.getActivity(
                context,
                450,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val notif = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("4 张微信标定截图已集齐")
            .setContentText("点击返回「领克自动签到」逐张点选坐标保存")
            .setAutoCancel(true)
            .setContentIntent(openPi)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .build()

        runCatching { NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notif) }
    }

    private fun vibrateLight() {
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator?.vibrate(VibrationEffect.createOneShot(60L, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                val v = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                v?.vibrate(VibrationEffect.createOneShot(60L, VibrationEffect.DEFAULT_AMPLITUDE))
            }
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "微信标定截屏引导",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "在不离开微信分享弹窗的前提下通过 Shizuku 截取 4 个步骤画面"
        }
        manager.createNotificationChannel(ch)
    }

    companion object {
        const val CHANNEL_ID = "lky_calibration_guide"
        const val NOTIFICATION_ID = 3001
        const val ACTION_CAPTURE_STEP = "io.github.lkyauto.lynkco.action.CAPTURE_CALIBRATION_STEP"
        const val ACTION_CANCEL_SESSION = "io.github.lkyauto.lynkco.action.CANCEL_CALIBRATION_SESSION"
        const val EXTRA_STEP_INDEX = "step_index"

        @Volatile
        var activeSessionProvider: (() -> WeChatCalibrationSession?)? = null
    }
}
