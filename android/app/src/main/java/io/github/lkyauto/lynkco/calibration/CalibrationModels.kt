package io.github.lkyauto.lynkco.calibration

import kotlinx.serialization.Serializable
import kotlin.math.abs

enum class WeChatStep(val index: Int, val label: String, val hint: String) {
    SELECT_CHAT(1, "选择目标聊天", "点击「文件传输助手」或你要发送的目标聊天"),
    CONFIRM_SEND(2, "确认发送按钮", "点击转发确认弹窗右下角的「发送」按钮"),
    STAY_IN_WECHAT(3, "留在微信按钮", "点击发送成功弹窗中的「留在微信」按钮"),
    OPEN_SHARED_CARD(4, "打开分享卡片", "点击聊天窗口底部刚发出的领克文章卡片");

    companion object {
        fun fromIndex(index: Int): WeChatStep? = entries.firstOrNull { it.index == index }
    }
}

@Serializable
data class CalibrationPoint(
    val rx: Double,
    val ry: Double
) {
    fun isValid(): Boolean = rx in 0.0..1.0 && ry in 0.0..1.0
}

@Serializable
data class CalibrationProfile(
    val points: Map<Int, CalibrationPoint>,
    val calibratedWidth: Int,
    val calibratedHeight: Int,
    val updatedAtIso: String
) {
    val aspectRatio: Double
        get() = if (calibratedWidth > 0 && calibratedHeight > 0) {
            calibratedWidth.toDouble() / calibratedHeight.toDouble()
        } else {
            0.0
        }

    fun isComplete(): Boolean {
        if (calibratedWidth <= 0 || calibratedHeight <= 0) return false
        return WeChatStep.entries.all { step ->
            val pt = points[step.index]
            pt != null && pt.isValid()
        }
    }

    fun isAspectRatioCompatible(curWidth: Int, curHeight: Int, maxDrift: Double = 0.08): Boolean {
        if (curWidth <= 0 || curHeight <= 0 || calibratedWidth <= 0 || calibratedHeight <= 0) {
            return false
        }
        val calRatio = aspectRatio
        if (calRatio <= 0.0) return false
        val curRatio = curWidth.toDouble() / curHeight.toDouble()
        val drift = abs(curRatio - calRatio) / calRatio
        return drift <= maxDrift
    }

    fun resolvePixel(step: WeChatStep, curWidth: Int, curHeight: Int): Pair<Int, Int>? {
        if (curWidth <= 0 || curHeight <= 0) return null
        val pt = points[step.index] ?: return null
        if (!pt.isValid()) return null
        val x = (curWidth * pt.rx).toInt().coerceIn(1, curWidth - 1)
        val y = (curHeight * pt.ry).toInt().coerceIn(1, curHeight - 1)
        return x to y
    }
}
