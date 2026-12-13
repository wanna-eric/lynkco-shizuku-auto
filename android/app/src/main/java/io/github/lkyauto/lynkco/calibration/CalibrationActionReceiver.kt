package io.github.lkyauto.lynkco.calibration

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class CalibrationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val session = WeChatCalibrationSession.activeSessionProvider?.invoke() ?: return
        when (intent.action) {
            WeChatCalibrationSession.ACTION_CAPTURE_STEP -> {
                val stepIndex = intent.getIntExtra(WeChatCalibrationSession.EXTRA_STEP_INDEX, 1)
                val pending = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        session.handleCaptureAction(stepIndex)
                    } finally {
                        pending.finish()
                    }
                }
            }
            WeChatCalibrationSession.ACTION_CANCEL_SESSION -> {
                session.cancelNotificationGuide()
            }
        }
    }
}
