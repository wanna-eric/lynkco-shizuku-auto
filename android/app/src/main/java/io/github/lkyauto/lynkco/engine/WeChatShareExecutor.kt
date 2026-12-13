package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.calibration.CalibrationProfile
import io.github.lkyauto.lynkco.calibration.CalibrationStore
import io.github.lkyauto.lynkco.calibration.WeChatStep
import io.github.lkyauto.lynkco.ocr.OcrEngine
import io.github.lkyauto.lynkco.ocr.OcrLine
import io.github.lkyauto.lynkco.ocr.WeChatOcrLocator
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.ShareMode

data class WeChatShareOutcome(
    val ok: Boolean,
    val detail: String,
    val engineTrace: List<String> = emptyList()
)

class WeChatShareExecutor(
    private val device: DeviceController,
    private val ocrEngine: OcrEngine,
    private val calibrationStore: CalibrationStore,
    private val delayFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) }
) {
    suspend fun execute(
        config: AppConfig,
        postTitle: String,
        onStepFailureDump: suspend (String) -> Unit
    ): WeChatShareOutcome {
        val trace = mutableListOf<String>()
        if (config.shareMode == ShareMode.SIGN_ONLY) {
            return WeChatShareOutcome(ok = true, detail = "当前为仅签到模式，已跳过微信分享", engineTrace = trace)
        }

        val (screenW, screenH) = device.windowSize()
        val calProfile = calibrationStore.load()

        // Fail fast in CALIBRATED_ONLY mode before touching WeChat
        if (config.shareMode == ShareMode.CALIBRATED_ONLY) {
            val calError = validateCalibrationReason(calProfile, screenW, screenH)
            if (calError != null) {
                return WeChatShareOutcome(ok = false, detail = calError, engineTrace = trace)
            }
        }

        val enterErr = waitForWeChatForeground(trace)
        if (enterErr != null) {
            onStepFailureDump("wx_wait_foreground_failed")
            return WeChatShareOutcome(ok = false, detail = enterErr, engineTrace = trace)
        }

        if (config.shareMode == ShareMode.CALIBRATED_ONLY) {
            return executeCalibratedOnly(calProfile!!, screenW, screenH, trace, onStepFailureDump)
        }

        val allowFallback = config.shareMode == ShareMode.SMART_OCR_FIRST

        // Step 1: Select target chat (default "文件传输助手") with up to 2 scroll rescans + strict anti-spam guard
        val step1Err = executeStep1SelectChat(
            config = config,
            allowFallback = allowFallback,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            trace = trace
        )
        if (step1Err != null) {
            onStepFailureDump("wx_step1_select_chat_failed")
            return WeChatShareOutcome(ok = false, detail = step1Err, engineTrace = trace)
        }
        delayFn(1_200L)

        // Step 2: Confirm "发送" button
        val step2Err = executeSimpleStep(
            step = WeChatStep.CONFIRM_SEND,
            allowFallback = allowFallback,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            trace = trace,
            locator = { lines -> WeChatOcrLocator.findConfirmSendButton(lines, screenW, screenH) }
        )
        if (step2Err != null) {
            onStepFailureDump("wx_step2_confirm_send_failed")
            return WeChatShareOutcome(ok = false, detail = step2Err, engineTrace = trace)
        }
        delayFn(1_600L)

        // Step 3: Click "留在微信" (or auto-advance if already inside target chat)
        val step3Err = executeStep3StayInWeChat(
            targetChat = config.wechatTargetChat,
            allowFallback = allowFallback,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            trace = trace
        )
        if (step3Err != null) {
            onStepFailureDump("wx_step3_stay_in_wechat_failed")
            return WeChatShareOutcome(ok = false, detail = step3Err, engineTrace = trace)
        }
        delayFn(1_600L)

        // Step 4: Tap newly shared Lynk & Co card (prefer matching extracted postTitle)
        val step4Err = executeSimpleStep(
            step = WeChatStep.OPEN_SHARED_CARD,
            allowFallback = allowFallback,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            trace = trace,
            locator = { lines -> WeChatOcrLocator.findSharedCard(lines, postTitle, screenH) }
        )
        if (step4Err != null) {
            onStepFailureDump("wx_step4_open_card_failed")
            return WeChatShareOutcome(ok = false, detail = step4Err, engineTrace = trace)
        }

        // Wait 4s on Step 6 (WeChat in-app article page app.lynkco.com) so Lynk & Co registers the share view, then return
        delayFn(4_000L)
        device.startApp(LYNKCO_PACKAGE)
        trace += "step6:article_loaded_and_returned"
        return WeChatShareOutcome(
            ok = true,
            detail = "微信 6 步分享闭环已完成（${trace.joinToString(" -> ")}）",
            engineTrace = trace
        )
    }

    private suspend fun executeStep1SelectChat(
        config: AppConfig,
        allowFallback: Boolean,
        calProfile: CalibrationProfile?,
        screenW: Int,
        screenH: Int,
        trace: MutableList<String>
    ): String? {
        if (!ensureStillInWeChat()) return "步骤 1 前台已离开微信"
        val targetChat = config.wechatTargetChat.trim().ifEmpty { "文件传输助手" }
        var anyReadableOcrLines = false
        var lastOcrLines: List<OcrLine> = emptyList()
        var lastOcrPreview = ""
        var scrolledDown = 0

        for (attempt in 0..2) {
            val lines = captureAndRecognize()
            if (lines.isNotEmpty()) {
                anyReadableOcrLines = true
                lastOcrLines = lines
                lastOcrPreview = lines.take(8).joinToString("|") { it.text }
            }
            val hit = WeChatOcrLocator.findTargetChat(lines, targetChat, screenH)
            if (hit != null) {
                device.tap(hit.bounds.centerX, hit.bounds.centerY)
                trace += "step1:ocr(attempt=${attempt + 1},text=${hit.text})"
                return null
            }
            if (attempt < 2) {
                device.swipe(
                    screenW / 2,
                    (screenH * 0.78).toInt(),
                    screenW / 2,
                    (screenH * 0.30).toInt(),
                    320
                )
                scrolledDown++
                delayFn(900L)
            }
        }
        if (lastOcrPreview.isNotBlank()) {
            trace += "step1:ocr_seen=[$lastOcrPreview]"
        }

        // Anti-spam guard: if OCR successfully read other screen text and user did NOT opt in, NEVER tap slot #1 blindly!
        if (!allowFallback) {
            return "步骤 1（纯 OCR 模式）：滚动重扫 2 次后仍未找到目标聊天「$targetChat」（OCR识别=$lastOcrPreview），已安全中止防止误发"
        }
        if (anyReadableOcrLines && !config.allowStep1CalibratedFallback) {
            val symbolHint = if (WeChatStep.isSymbolicOrShortChatName(targetChat)) {
                "；检测到「$targetChat」为短字符/符号昵称，中文 OCR 易漏识，建议在「标定」页打开「目标聊天已置顶/在第 1 位」开关"
            } else {
                "（建议在微信中置顶「$targetChat」，并在「标定」页打开回退开关）"
            }
            return "步骤 1（防误发保护）：OCR 正常识字但未找到目标聊天「$targetChat」，已禁止盲点第 1 位并安全中止$symbolHint"
        }

        // Scroll back to top if we scrolled down while searching, so pinned slot #1 / calibrated Point 1 aligns cleanly
        if (scrolledDown > 0 && config.allowStep1CalibratedFallback) {
            val topAnchorPresent = WeChatOcrLocator.findFirstRecentChatSlotAnchor(lastOcrLines, screenW, screenH) != null
            if (!topAnchorPresent) {
                repeat(scrolledDown) {
                    device.swipe(screenW / 2, (screenH * 0.30).toInt(), screenW / 2, (screenH * 0.82).toInt(), 300)
                    delayFn(500L)
                }
                lastOcrLines = captureAndRecognize()
            }
        }

        // Priority 1: saved 4-point calibration (if complete & aspect-ratio compatible)
        if (calProfile != null && calProfile.isComplete() && calProfile.isAspectRatioCompatible(screenW, screenH)) {
            val pt = calProfile.resolvePixel(WeChatStep.SELECT_CHAT, screenW, screenH)
            if (pt != null) {
                device.tap(pt.first, pt.second)
                trace += "step1:calibrated_fallback(${pt.first},${pt.second})"
                return null
            }
        }

        // Priority 2 (zero-calibration pinned fallback): when user explicitly opted in, anchor below "最近聊天" / "最近转发"
        if (config.allowStep1CalibratedFallback) {
            val anchor = WeChatOcrLocator.findFirstRecentChatSlotAnchor(lastOcrLines, screenW, screenH)
            if (anchor != null) {
                device.tap(anchor.first, anchor.second)
                trace += "step1:pinned_header_anchor(${anchor.first},${anchor.second})"
                return null
            }
        }

        return tapCalibratedFallback(
            step = WeChatStep.SELECT_CHAT,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            reasonPrefix = "步骤 1（选择目标聊天）OCR 未命中",
            trace = trace
        )
    }

    private suspend fun executeStep3StayInWeChat(
        targetChat: String,
        allowFallback: Boolean,
        calProfile: CalibrationProfile?,
        screenW: Int,
        screenH: Int,
        trace: MutableList<String>
    ): String? {
        if (!ensureStillInWeChat()) return "步骤 3 前台已离开微信"
        val lines = captureAndRecognize()
        val stayHit = WeChatOcrLocator.findStayInWeChatButton(lines, screenH)
        if (stayHit != null) {
            device.tap(stayHit.bounds.centerX, stayHit.bounds.centerY)
            trace += "step3:ocr(${stayHit.text})"
            return null
        }
        if (WeChatOcrLocator.isAlreadyInTargetChat(lines, targetChat, screenH)) {
            trace += "step3:already_in_chat"
            return null
        }
        if (!allowFallback) {
            return "步骤 3（纯 OCR 模式）：未识别到「留在微信」按钮且未进入目标聊天页"
        }
        return tapCalibratedFallback(
            step = WeChatStep.STAY_IN_WECHAT,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            reasonPrefix = "步骤 3（留在微信）OCR 未命中",
            trace = trace
        )
    }

    private suspend fun executeSimpleStep(
        step: WeChatStep,
        allowFallback: Boolean,
        calProfile: CalibrationProfile?,
        screenW: Int,
        screenH: Int,
        trace: MutableList<String>,
        locator: (List<OcrLine>) -> OcrLine?
    ): String? {
        if (!ensureStillInWeChat()) return "步骤 ${step.index} 前台已离开微信"
        val lines = captureAndRecognize()
        val hit = locator(lines)
        if (hit != null) {
            device.tap(hit.bounds.centerX, hit.bounds.centerY)
            trace += "step${step.index}:ocr(${hit.text})"
            return null
        }
        if (!allowFallback) {
            return "步骤 ${step.index}（纯 OCR 模式）：未识别到「${step.label}」"
        }
        return tapCalibratedFallback(
            step = step,
            calProfile = calProfile,
            screenW = screenW,
            screenH = screenH,
            reasonPrefix = "步骤 ${step.index}（${step.label}）OCR 未命中",
            trace = trace
        )
    }

    private suspend fun executeCalibratedOnly(
        calProfile: CalibrationProfile,
        screenW: Int,
        screenH: Int,
        trace: MutableList<String>,
        onStepFailureDump: suspend (String) -> Unit
    ): WeChatShareOutcome {
        val waits = mapOf(
            WeChatStep.SELECT_CHAT to 1_200L,
            WeChatStep.CONFIRM_SEND to 1_600L,
            WeChatStep.STAY_IN_WECHAT to 1_600L,
            WeChatStep.OPEN_SHARED_CARD to 4_000L
        )
        for (step in WeChatStep.entries) {
            if (!ensureStillInWeChat()) {
                onStepFailureDump("wx_cal_step${step.index}_left_wechat")
                return WeChatShareOutcome(ok = false, detail = "步骤 ${step.index} 前台已离开微信", engineTrace = trace)
            }
            val pt = calProfile.resolvePixel(step, screenW, screenH)
                ?: return WeChatShareOutcome(ok = false, detail = "标定点 ${step.index} 无效", engineTrace = trace)
            device.tap(pt.first, pt.second)
            trace += "step${step.index}:calibrated(${pt.first},${pt.second})"
            delayFn(waits[step] ?: 1_200L)
        }
        device.startApp(LYNKCO_PACKAGE)
        trace += "wechat:completed_and_returned"
        return WeChatShareOutcome(
            ok = true,
            detail = "微信纯标定坐标分享已完成（${trace.joinToString(" -> ")}）",
            engineTrace = trace
        )
    }

    private suspend fun tapCalibratedFallback(
        step: WeChatStep,
        calProfile: CalibrationProfile?,
        screenW: Int,
        screenH: Int,
        reasonPrefix: String,
        trace: MutableList<String>
    ): String? {
        val calError = validateCalibrationReason(calProfile, screenW, screenH)
        if (calError != null) {
            return "$reasonPrefix，且$calError"
        }
        val pt = calProfile!!.resolvePixel(step, screenW, screenH)
            ?: return "$reasonPrefix，且标定点 ${step.index} 无效"
        device.tap(pt.first, pt.second)
        trace += "step${step.index}:calibrated_fallback(${pt.first},${pt.second})"
        return null
    }

    private fun validateCalibrationReason(
        calProfile: CalibrationProfile?,
        curW: Int,
        curH: Int
    ): String? {
        if (calProfile == null || !calProfile.isComplete()) {
            return "尚未完成本机微信 4 点标定，已安全中止（可在「微信标定」页面完成标定）"
        }
        if (!calProfile.isAspectRatioCompatible(curW, curH)) {
            return "已保存标定（${calProfile.calibratedWidth}x${calProfile.calibratedHeight}）与当前屏幕（${curW}x${curH}）宽高比偏差超过 8%，已禁用过时标定，请重新标定"
        }
        return null
    }

    private suspend fun waitForWeChatForeground(trace: MutableList<String>): String? {
        var chooserPolls = 0
        for (i in 0 until 12) {
            val comp = device.getForegroundComponent()
            val pkg = comp.substringBefore('/').ifBlank { device.getForegroundPackage() }
            if (pkg == WECHAT_PACKAGE) {
                trace += "enter_wechat:ok"
                return null
            }
            if (isDualWeChatChooserComponent(comp)) {
                chooserPolls++
                if (chooserPolls >= 6) {
                    return "检测到微信双开/应用分身选择弹窗（$comp），首版暂不支持双开选择器；建议关闭微信分身或切换为「仅签到模式」"
                }
            }
            delayFn(500L)
        }
        if (chooserPolls > 0) {
            return "检测到微信双开/应用分身选择弹窗，首版暂不支持双开选择器"
        }
        return "点击「微信好友」后超时未进入微信（com.tencent.mm），请确认已安装并登录微信"
    }

    private suspend fun ensureStillInWeChat(): Boolean {
        val pkg = device.getForegroundPackage()
        return pkg == WECHAT_PACKAGE
    }

    private suspend fun captureAndRecognize(): List<OcrLine> {
        val png = device.captureScreenPng() ?: return emptyList()
        return runCatching { ocrEngine.recognizePng(png) }.getOrDefault(emptyList())
    }

    private fun isDualWeChatChooserComponent(component: String): Boolean {
        if (component.isBlank()) return false
        val lower = component.lowercase()
        return CHOOSER_KEYWORDS.any { lower.contains(it) }
    }

    companion object {
        const val WECHAT_PACKAGE = "com.tencent.mm"
        const val LYNKCO_PACKAGE = "com.lynkco.customer"

        private val CHOOSER_KEYWORDS = listOf(
            "chooseractivity",
            "resolveractivity",
            "dualapp",
            "cloneapp",
            "appclone",
            "miui.app.resolver",
            "oplus.multiapp",
            "vivo.doubleinstance",
            "huawei.android.twin"
        )
    }
}
