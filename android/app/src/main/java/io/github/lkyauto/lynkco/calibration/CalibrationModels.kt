package io.github.lkyauto.lynkco.calibration

import kotlinx.serialization.Serializable
import kotlin.math.abs

enum class WeChatStep(
    val index: Int,
    val flowStepNumber: Int,
    val label: String,
    val screenTitle: String,
    val captureGuide: String,
    val tapGuide: String
) {
    SELECT_CHAT(
        index = 1,
        flowStepNumber = 2,
        label = "选择目标聊天",
        screenTitle = "微信「选择聊天」页",
        captureGuide = "先在领克点「分享 → 微信好友」进入微信，看到顶部「选择聊天」页面时点截取（第 ① 步领克内自动完成，无需截图）",
        tapGuide = "在图上轻点你要转发的目标聊天头像或名字（如「文件传输助手」或固定置顶的小号/群）"
    ),
    CONFIRM_SEND(
        index = 2,
        flowStepNumber = 3,
        label = "点绿色「发送」",
        screenTitle = "微信「发送给」确认弹窗",
        captureGuide = "点选目标聊天后，底部弹出「发送给：…」白底确认弹窗时点截取",
        tapGuide = "在图上轻点弹窗右下角的绿色「发送」按钮"
    ),
    STAY_IN_WECHAT(
        index = 3,
        flowStepNumber = 4,
        label = "点「留在微信」",
        screenTitle = "微信「已发送」结果弹窗",
        captureGuide = "点完「发送」后，屏幕中间弹出「已发送 ✓（返回领克 / 留在微信）」弹窗时点截取",
        tapGuide = "在图上轻点弹窗右侧的「留在微信」按钮"
    ),
    OPEN_SHARED_CARD(
        index = 4,
        flowStepNumber = 5,
        label = "点底部领克卡片",
        screenTitle = "微信聊天窗口（含领克卡片）",
        captureGuide = "点「留在微信」进入聊天记录页、看到最底部刚发出的领克文章卡片时点截取（注意：不要提前点开进入文章页！第 ⑥ 步打开文章页会自动等待 4 秒返回领克，无需截图）",
        tapGuide = "在图上轻点聊天窗口最底部刚发出的「领克」文章卡片区域"
    );

    val hint: String get() = tapGuide

    companion object {
        fun fromIndex(index: Int): WeChatStep? = entries.firstOrNull { it.index == index }

        fun isSymbolicOrShortChatName(name: String): Boolean {
            val trimmed = name.trim()
            if (trimmed.isEmpty()) return true
            if (trimmed.length <= 2) return true
            val hasWordChar = trimmed.any { ch ->
                Character.isLetterOrDigit(ch) || Character.UnicodeScript.of(ch.code) == Character.UnicodeScript.HAN
            }
            return !hasWordChar
        }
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
