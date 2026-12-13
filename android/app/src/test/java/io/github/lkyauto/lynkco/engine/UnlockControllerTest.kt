package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.rules.UiNode
import io.github.lkyauto.lynkco.shizuku.AccessibilityBackend
import io.github.lkyauto.lynkco.shizuku.PrivilegedShell
import io.github.lkyauto.lynkco.shizuku.ShellExecResult
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.BouncerTrigger
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.SecretCipher
import io.github.lkyauto.lynkco.state.UnlockMode
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class UnlockControllerTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private val passThroughCipher = object : SecretCipher {
        override fun encrypt(plain: String): String = plain
        override fun decrypt(cipherText: String): String = cipherText
    }

    private class RecordingDevice(
        private val lockSequence: ArrayDeque<LockStatus>
    ) : DeviceController(
        shell = object : PrivilegedShell {
            override suspend fun exec(cmd: String, timeoutMs: Long) = ShellExecResult(0, "", "")
            override suspend fun captureScreenPng(): ByteArray? = null
            override suspend fun getScreenSize(): Pair<Int, Int> = 1080 to 2400
            override fun isShizukuAliveAndAuthorized(): Boolean = true
        },
        a11y = object : AccessibilityBackend {
            override val isConnected: Boolean = false
            override fun dumpRoots(): List<UiNode> = emptyList()
            override suspend fun dispatchTap(x: Int, y: Int): Boolean = false
            override suspend fun dispatchSwipe(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long): Boolean = false
            override fun performBack(): Boolean = false
        }
    ) {
        val actions = mutableListOf<String>()
        var pinAttempts = 0
        var lastPressEnter: Boolean? = null

        override suspend fun checkLockStatus(): LockStatus {
            return if (lockSequence.size > 1) lockSequence.removeFirst() else lockSequence.first()
        }

        override suspend fun wakeScreen() {
            actions += "wake"
        }

        override suspend fun sleepScreen() {
            actions += "sleep"
        }

        override suspend fun openPinBouncerByEnter() {
            actions += "enter_bouncer"
        }

        override suspend fun swipeUpToUnlock() {
            actions += "swipe_up"
        }

        override suspend fun inputPinKeyevents(pin: String, pressEnter: Boolean) {
            pinAttempts++
            lastPressEnter = pressEnter
            actions += "pin:$pressEnter"
        }
    }

    @Test
    fun alreadyUnlockedSkipsUnlockAndDoesNotSleepAfterRun() = runTest {
        val device = RecordingDevice(ArrayDeque(listOf(LockStatus(true, false, "unlocked"))))
        val store = EncryptedConfigStore(File(tempFolder.root, "cfg.json"), passThroughCipher)
        val controller = UnlockController(device, store, delayFn = {})
        val cfg = AppConfig(unlockMode = UnlockMode.PIN, unlockPin = "123456", lockAfterRun = true)

        val outcome = controller.unlockIfNeeded(cfg)
        assertFalse(outcome.attempted)
        assertFalse(outcome.unlockedByScript)
        assertTrue(device.actions.isEmpty())

        val slept = controller.lockAfterRunIfNeeded(cfg, outcome)
        assertFalse(slept)
        assertFalse(device.actions.contains("sleep"))
    }

    @Test
    fun abortModeThrowsDeviceLockedWithoutTouchingScreen() = runTest {
        val device = RecordingDevice(ArrayDeque(listOf(LockStatus(false, true, "screen_off"))))
        val store = EncryptedConfigStore(File(tempFolder.root, "cfg.json"), passThroughCipher)
        val controller = UnlockController(device, store, delayFn = {})

        try {
            controller.unlockIfNeeded(AppConfig(unlockMode = UnlockMode.ABORT))
            fail("Expected DeviceLockedException")
        } catch (_: DeviceLockedException) {
            assertTrue(device.actions.isEmpty())
        }
    }

    @Test
    fun pinFailureTripsCrossDayCircuitBreakerAndNeverInjectsSecondAttempt() = runTest {
        val device = RecordingDevice(
            ArrayDeque(
                listOf(
                    LockStatus(false, true, "screen_off"),
                    LockStatus(true, true, "keyguard_showing"),
                    LockStatus(false, true, "screen_off")
                )
            )
        )
        val store = EncryptedConfigStore(File(tempFolder.root, "cfg.json"), passThroughCipher)
        val initialCfg = AppConfig(unlockMode = UnlockMode.PIN, unlockPin = "654321")
        store.save(initialCfg)
        val controller = UnlockController(device, store, delayFn = {})

        // Run 1: single PIN attempt fails and latches cross-day circuit breaker
        try {
            controller.unlockIfNeeded(store.load())
            fail("Expected UnlockFailedException")
        } catch (_: UnlockFailedException) {
            // expected
        }
        assertEquals(1, device.pinAttempts)
        assertTrue(store.load().pinCircuitBreakerTripped)

        // Run 2 (next day): circuit breaker prevents any second PIN injection
        try {
            controller.unlockIfNeeded(store.load())
            fail("Expected DeviceLockedException due to circuit breaker")
        } catch (e: DeviceLockedException) {
            assertFalse(e is UnlockFailedException)
            assertTrue(e.message.orEmpty().contains("熔断"))
        }
        assertEquals(1, device.pinAttempts)

        // User explicitly resets circuit breaker
        controller.resetPinCircuitBreaker()
        assertFalse(store.load().pinCircuitBreakerTripped)
    }

    @Test
    fun pinRespectsSwipeUpBouncerAndNoEnterOptionForChineseOems() = runTest {
        val device = RecordingDevice(
            ArrayDeque(
                listOf(
                    LockStatus(false, true, "screen_off"),
                    LockStatus(true, false, "unlocked")
                )
            )
        )
        val store = EncryptedConfigStore(File(tempFolder.root, "cfg.json"), passThroughCipher)
        val cfg = AppConfig(
            unlockMode = UnlockMode.PIN,
            unlockPin = "112233",
            bouncerTrigger = BouncerTrigger.SWIPE_UP,
            pressEnterAfterPin = false,
            lockAfterRun = true
        )
        val controller = UnlockController(device, store, delayFn = {})

        val outcome = controller.unlockIfNeeded(cfg)
        assertTrue(outcome.attempted)
        assertTrue(outcome.unlockedByScript)
        assertEquals(listOf("wake", "swipe_up", "pin:false"), device.actions)
        assertEquals(false, device.lastPressEnter)

        val slept = controller.lockAfterRunIfNeeded(cfg, outcome)
        assertTrue(slept)
        assertEquals("sleep", device.actions.last())
    }

    @Test
    fun sleepScreenRespectsLockAfterRunFalse() = runTest {
        val device = RecordingDevice(
            ArrayDeque(
                listOf(
                    LockStatus(false, true, "screen_off"),
                    LockStatus(true, false, "unlocked")
                )
            )
        )
        val store = EncryptedConfigStore(File(tempFolder.root, "cfg.json"), passThroughCipher)
        val cfg = AppConfig(unlockMode = UnlockMode.SWIPE, lockAfterRun = false)
        val controller = UnlockController(device, store, delayFn = {})

        val outcome = controller.unlockIfNeeded(cfg)
        assertTrue(outcome.unlockedByScript)
        assertFalse(controller.lockAfterRunIfNeeded(cfg, outcome))
        assertFalse(device.actions.contains("sleep"))
    }
}
