package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.calibration.CalibrationPoint
import io.github.lkyauto.lynkco.calibration.CalibrationProfile
import io.github.lkyauto.lynkco.calibration.CalibrationStore
import io.github.lkyauto.lynkco.ocr.OcrEngine
import io.github.lkyauto.lynkco.ocr.OcrLine
import io.github.lkyauto.lynkco.rules.NodeBounds
import io.github.lkyauto.lynkco.rules.UiNode
import io.github.lkyauto.lynkco.shizuku.AccessibilityBackend
import io.github.lkyauto.lynkco.shizuku.PrivilegedShell
import io.github.lkyauto.lynkco.shizuku.ShellExecResult
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.ShareMode
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class WeChatDualEngineTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private class FakeWeChatDevice(
        var foregroundComp: String = "com.tencent.mm/com.tencent.mm.ui.transmit.SelectConversationUI",
        var screenW: Int = 1080,
        var screenH: Int = 2400
    ) : DeviceController(
        shell = object : PrivilegedShell {
            override suspend fun exec(cmd: String, timeoutMs: Long) = ShellExecResult(0, "", "")
            override suspend fun captureScreenPng(): ByteArray? = byteArrayOf(1, 2, 3)
            override suspend fun getScreenSize(): Pair<Int, Int> = screenW to screenH
            override fun isShizukuAliveAndAuthorized(): Boolean = true
        },
        a11y = object : AccessibilityBackend {
            override val isConnected: Boolean = true
            override fun dumpRoots(): List<UiNode> = emptyList()
            override suspend fun dispatchTap(x: Int, y: Int): Boolean = true
            override suspend fun dispatchSwipe(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long): Boolean = true
            override fun performBack(): Boolean = true
        }
    ) {
        val taps = mutableListOf<Pair<Int, Int>>()
        var swipeCount = 0
        val startedApps = mutableListOf<String>()

        override suspend fun getForegroundComponent(): String = foregroundComp
        override suspend fun getForegroundPackage(roots: List<UiNode>?): String = foregroundComp.substringBefore('/')
        override suspend fun windowSize(): Pair<Int, Int> = screenW to screenH
        override suspend fun captureScreenPng(): ByteArray? = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47)
        override suspend fun tap(x: Int, y: Int) {
            taps += x to y
        }

        override suspend fun swipe(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Int) {
            swipeCount++
        }

        override suspend fun startApp(packageName: String) {
            startedApps += packageName
        }
    }

    private class ScriptedOcrEngine(
        private val frames: ArrayDeque<List<OcrLine>>
    ) : OcrEngine {
        override suspend fun recognizePng(pngBytes: ByteArray): List<OcrLine> {
            return if (frames.size > 1) frames.removeFirst() else frames.firstOrNull().orEmpty()
        }
    }

    private fun fullCalibration(w: Int = 1080, h: Int = 2400): CalibrationProfile {
        return CalibrationProfile(
            points = mapOf(
                1 to CalibrationPoint(0.20, 0.30),
                2 to CalibrationPoint(0.70, 0.85),
                3 to CalibrationPoint(0.68, 0.62),
                4 to CalibrationPoint(0.50, 0.78)
            ),
            calibratedWidth = w,
            calibratedHeight = h,
            updatedAtIso = "2026-12-13T06:00:00+08:00"
        )
    }

    @Test
    fun smartModeCompletesAllFourStepsViaOcrIncludingTitleMatchedCard() = runTest {
        val device = FakeWeChatDevice()
        val ocr = ScriptedOcrEngine(
            ArrayDeque(
                listOf(
                    // Step 1: truncated recent forward label "文件传输"
                    listOf(OcrLine("文件传输", NodeBounds(80, 620, 260, 680))),
                    // Step 2: confirm dialog has both "发送给" and "发送"
                    listOf(
                        OcrLine("发送给：", NodeBounds(100, 1200, 300, 1260)),
                        OcrLine("发送", NodeBounds(720, 1800, 920, 1880))
                    ),
                    // Step 3: stay in WeChat dialog
                    listOf(OcrLine("留在微信", NodeBounds(600, 1450, 840, 1520))),
                    // Step 4: chat room with an old LynkCo card and a new title-matched card
                    listOf(
                        OcrLine("领克旧动态", NodeBounds(200, 600, 800, 700)),
                        OcrLine("春季自驾游体验报告", NodeBounds(200, 1500, 880, 1620))
                    )
                )
            )
        )
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json"))
        val executor = WeChatShareExecutor(device, ocr, calStore, delayFn = {})

        val outcome = executor.execute(
            config = AppConfig(shareMode = ShareMode.SMART_OCR_FIRST, wechatTargetChat = "文件传输助手"),
            postTitle = "领克08春季自驾游体验报告与续航总结",
            onStepFailureDump = {}
        )

        assertTrue("Expected success, got ${outcome.detail}", outcome.ok)
        assertEquals(4, device.taps.size)
        // Step 2 must tap "发送" center (820, 1840), not "发送给："
        assertEquals(820 to 1840, device.taps[1])
        // Step 4 must tap title-matched card center (540, 1560)
        assertEquals(540 to 1560, device.taps[3])
        assertEquals(listOf("com.lynkco.customer"), device.startedApps)
    }

    @Test
    fun smartModeStep1ScrollsAndAbortsSafelyWhenTargetNotFoundAndOcrReadable() = runTest {
        val device = FakeWeChatDevice()
        // OCR clearly reads OTHER chats on initial view + 2 scroll rescans; never sees "文件传输助手"
        val otherChats = listOf(
            OcrLine("最近聊天", NodeBounds(40, 260, 240, 320)),
            OcrLine("部门群聊", NodeBounds(180, 500, 420, 560)),
            OcrLine("老板", NodeBounds(180, 720, 300, 780))
        )
        val ocr = ScriptedOcrEngine(ArrayDeque(listOf(otherChats, otherChats, otherChats)))
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json")).apply {
            save(fullCalibration())
        }
        val dumps = mutableListOf<String>()
        val executor = WeChatShareExecutor(device, ocr, calStore, delayFn = {})

        val outcome = executor.execute(
            config = AppConfig(
                shareMode = ShareMode.SMART_OCR_FIRST,
                wechatTargetChat = "文件传输助手",
                allowStep1CalibratedFallback = false
            ),
            postTitle = "测试帖子",
            onStepFailureDump = { dumps += it }
        )

        assertFalse(outcome.ok)
        assertEquals(2, device.swipeCount)
        assertTrue("Must NEVER blindly tap Point 1 when OCR sees other chats!", device.taps.isEmpty())
        assertTrue(dumps.isNotEmpty())
    }

    @Test
    fun smartModeStep1FallsBackOnlyWhenOcrEmptyOrUserExplicitlyOptedIn() = runTest {
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json")).apply {
            save(fullCalibration(1080, 2400))
        }

        // Case A: OCR returns empty on Step 1 -> allowed to fall back to calibrated Point 1
        val deviceA = FakeWeChatDevice()
        val ocrA = ScriptedOcrEngine(
            ArrayDeque(
                listOf(
                    emptyList(), emptyList(), emptyList(),
                    listOf(OcrLine("发送", NodeBounds(720, 1800, 920, 1880))),
                    listOf(OcrLine("留在微信", NodeBounds(600, 1450, 840, 1520))),
                    listOf(OcrLine("领克分享卡片", NodeBounds(200, 1500, 880, 1620)))
                )
            )
        )
        val outcomeA = WeChatShareExecutor(deviceA, ocrA, calStore, delayFn = {}).execute(
            config = AppConfig(shareMode = ShareMode.SMART_OCR_FIRST, allowStep1CalibratedFallback = false),
            postTitle = "领克分享卡片",
            onStepFailureDump = {}
        )
        assertTrue("OCR-empty fallback should succeed: ${outcomeA.detail}", outcomeA.ok)
        assertEquals((1080 * 0.20).toInt() to (2400 * 0.30).toInt(), deviceA.taps.first())

        // Case B: OCR sees other chats, but user explicitly enabled allowStep1CalibratedFallback
        val deviceB = FakeWeChatDevice()
        val otherChats = listOf(OcrLine("联系人甲", NodeBounds(180, 500, 420, 560)))
        val ocrB = ScriptedOcrEngine(
            ArrayDeque(
                listOf(
                    otherChats, otherChats, otherChats,
                    listOf(OcrLine("发送", NodeBounds(720, 1800, 920, 1880))),
                    listOf(OcrLine("留在微信", NodeBounds(600, 1450, 840, 1520))),
                    listOf(OcrLine("领克分享卡片", NodeBounds(200, 1500, 880, 1620)))
                )
            )
        )
        val outcomeB = WeChatShareExecutor(deviceB, ocrB, calStore, delayFn = {}).execute(
            config = AppConfig(shareMode = ShareMode.SMART_OCR_FIRST, allowStep1CalibratedFallback = true),
            postTitle = "领克分享卡片",
            onStepFailureDump = {}
        )
        assertTrue("Opted-in fallback should succeed: ${outcomeB.detail}", outcomeB.ok)
        assertEquals((1080 * 0.20).toInt() to (2400 * 0.30).toInt(), deviceB.taps.first())
    }

    @Test
    fun smartModeSteps2To4FallbackToValidCalibrationWhenOcrMisses() = runTest {
        val device = FakeWeChatDevice()
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json")).apply {
            save(fullCalibration(1080, 2400))
        }
        val ocr = ScriptedOcrEngine(
            ArrayDeque(
                listOf(
                    listOf(OcrLine("文件传输助手", NodeBounds(120, 500, 420, 560))),
                    emptyList(), // Step 2 OCR miss -> calibrated Point 2
                    emptyList(), // Step 3 OCR miss -> calibrated Point 3
                    emptyList()  // Step 4 OCR miss -> calibrated Point 4
                )
            )
        )
        val outcome = WeChatShareExecutor(device, ocr, calStore, delayFn = {}).execute(
            config = AppConfig(shareMode = ShareMode.SMART_OCR_FIRST),
            postTitle = "领克文章",
            onStepFailureDump = {}
        )
        assertTrue(outcome.ok)
        assertEquals(4, device.taps.size)
        assertEquals((1080 * 0.70).toInt() to (2400 * 0.85).toInt(), device.taps[1])
        assertEquals((1080 * 0.68).toInt() to (2400 * 0.62).toInt(), device.taps[2])
        assertEquals((1080 * 0.50).toInt() to (2400 * 0.78).toInt(), device.taps[3])
    }

    @Test
    fun aspectRatioDriftOver8PercentDisablesCalibrationFallback() = runTest {
        // Calibrated on standard bar phone 1080x2400 (ratio 0.45), now running unfolded foldable 1800x2200 (ratio 0.818)
        val device = FakeWeChatDevice(screenW = 1800, screenH = 2200)
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json")).apply {
            save(fullCalibration(1080, 2400))
        }
        val ocr = ScriptedOcrEngine(
            ArrayDeque(
                listOf(
                    listOf(OcrLine("文件传输助手", NodeBounds(120, 500, 420, 560))),
                    emptyList() // Step 2 misses OCR, calibration is incompatible due to >8% aspect drift
                )
            )
        )
        val outcome = WeChatShareExecutor(device, ocr, calStore, delayFn = {}).execute(
            config = AppConfig(shareMode = ShareMode.SMART_OCR_FIRST),
            postTitle = "测试",
            onStepFailureDump = {}
        )
        assertFalse(outcome.ok)
        assertTrue(outcome.detail.contains("宽高比") || outcome.detail.contains("标定"))
        assertEquals(1, device.taps.size) // Only Step 1 OCR tapped; Step 2 safely aborted
    }

    @Test
    fun dualWeChatChooserDialogTriggersClearSingleWeChatError() = runTest {
        val device = FakeWeChatDevice(
            foregroundComp = "android/com.android.internal.app.ResolverActivity"
        )
        val ocr = ScriptedOcrEngine(ArrayDeque(listOf(emptyList())))
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json"))
        val outcome = WeChatShareExecutor(device, ocr, calStore, delayFn = {}).execute(
            config = AppConfig(shareMode = ShareMode.SMART_OCR_FIRST),
            postTitle = "测试",
            onStepFailureDump = {}
        )
        assertFalse(outcome.ok)
        assertTrue("Expected dual-WeChat hint, got: ${outcome.detail}", outcome.detail.contains("双开"))
        assertTrue(device.taps.isEmpty())
    }

    @Test
    fun calibratedOnlyModeFailsFastWhenUncalibrated() = runTest {
        val device = FakeWeChatDevice()
        val ocr = ScriptedOcrEngine(ArrayDeque(listOf(emptyList())))
        val calStore = CalibrationStore(File(tempFolder.root, "cal.json"))
        val outcome = WeChatShareExecutor(device, ocr, calStore, delayFn = {}).execute(
            config = AppConfig(shareMode = ShareMode.CALIBRATED_ONLY),
            postTitle = "测试",
            onStepFailureDump = {}
        )
        assertFalse(outcome.ok)
        assertTrue(outcome.detail.contains("标定"))
        assertTrue(device.taps.isEmpty())
    }

    @Test
    fun step1DoesNotMatchDifferentContactSharingFourCharPrefix() {
        val lines = listOf(
            OcrLine("领克车主大群", NodeBounds(120, 520, 480, 580)),
            OcrLine("领克车主交流2群", NodeBounds(120, 720, 520, 780))
        )
        val hit = io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findTargetChat(lines, "领克车主测试群", 2400)
        assertTrue("Must NOT match a different group sharing 4-char prefix", hit == null)

        // Truncated horizontal chip ("文件传输..." or "文件传输") MUST still match "文件传输助手"
        val truncatedHit = io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findTargetChat(
            listOf(OcrLine("文件传输...", NodeBounds(80, 620, 260, 680))),
            "文件传输助手",
            2400
        )
        assertTrue("Truncated prefix of target must still match", truncatedHit != null)
    }

    @Test
    fun step4MatchesLynkCoCardFooterAt88PercentHeight() {
        // Real WeChat screenshot has "领克" card footer at ~88% of 2400px height (y=2112)
        val lines = listOf(
            OcrLine("领克", NodeBounds(240, 2090, 360, 2135))
        )
        val hit = io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findSharedCard(lines, "", 2400)
        assertTrue("Card footer at 88% height must be matched", hit != null)
    }

    @Test
    fun calibrationStepsMapToSixStepFlowAndDetectSymbolicChatNames() {
        val steps = io.github.lkyauto.lynkco.calibration.WeChatStep.entries
        assertEquals(listOf(2, 3, 4, 5), steps.map { it.flowStepNumber })
        assertTrue(steps[0].screenTitle.contains("选择聊天"))
        assertTrue(steps[1].screenTitle.contains("发送"))
        assertTrue(steps[2].screenTitle.contains("已发送"))
        assertTrue(steps[3].screenTitle.contains("聊天"))
        assertTrue(steps.all { it.captureGuide.isNotBlank() && it.tapGuide.isNotBlank() })

        assertTrue(io.github.lkyauto.lynkco.calibration.WeChatStep.isSymbolicOrShortChatName(":("))
        assertTrue(io.github.lkyauto.lynkco.calibration.WeChatStep.isSymbolicOrShortChatName("😀"))
        assertFalse(io.github.lkyauto.lynkco.calibration.WeChatStep.isSymbolicOrShortChatName("文件传输助手"))
    }

    @Test
    fun fullWidthTargetChatMatchesHalfWidthOcrViaNfkc() {
        val lines = listOf(
            OcrLine("选择聊天", NodeBounds(450, 220, 880, 290)),
            OcrLine(":(", NodeBounds(240, 1280, 320, 1360))
        )
        val hit = io.github.lkyauto.lynkco.ocr.WeChatOcrLocator.findTargetChat(lines, "：（", 2992)
        assertTrue("Full-width ：（ must match half-width :( via NFKC", hit != null)
    }

    @Test
    fun pinnedOptInFallsBackToRecentChatHeaderAnchorWithoutFourPointCalibration() = runTest {
        val device = FakeWeChatDevice(screenW = 1344, screenH = 2992)
        val calStore = CalibrationStore(File(tempFolder.root, "empty_cal.json")) // NO 4-point calibration saved!
        // Real Pixel 9 Pro XL WeChat screen where OCR reads headers ("选择聊天", "最近转发", "最近聊天") but misses symbol ":("
        val step1Lines = listOf(
            OcrLine("选择聊天", NodeBounds(520, 220, 820, 290)),
            OcrLine("最近转发", NodeBounds(54, 620, 260, 680)),
            OcrLine("最近聊天", NodeBounds(54, 1130, 260, 1190))
        )
        val ocr = ScriptedOcrEngine(
            ArrayDeque(
                listOf(
                    step1Lines, step1Lines, step1Lines,
                    listOf(OcrLine("发送", NodeBounds(760, 2560, 1080, 2680))),
                    listOf(OcrLine("留在微信", NodeBounds(740, 1840, 1060, 1940))),
                    listOf(OcrLine("Co客大会福利专区上线", NodeBounds(320, 2180, 1060, 2320)))
                )
            )
        )
        val executor = WeChatShareExecutor(device, ocr, calStore, delayFn = {})
        val outcome = executor.execute(
            config = AppConfig(
                shareMode = ShareMode.SMART_OCR_FIRST,
                wechatTargetChat = "：（",
                allowStep1CalibratedFallback = true
            ),
            postTitle = "Co客大会福利专区上线：十周年先把福利给到Co客！",
            onStepFailureDump = {}
        )
        assertTrue("Expected zero-calibration pinned anchor fallback to succeed, got: ${outcome.detail}", outcome.ok)
        assertEquals(4, device.taps.size)
        // Step 1 tap should land right below "最近聊天" header (y ~ 1320..1360)
        val step1Y = device.taps.first().second
        assertTrue("Expected Step 1 tap right below 最近聊天 header, got y=$step1Y", step1Y in 1260..1420)
    }
}
