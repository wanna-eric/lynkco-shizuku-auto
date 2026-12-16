package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.scheduler.ServiceLifecyclePolicy
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.CURRENT_LEGAL_CONSENT_VERSION
import io.github.lkyauto.lynkco.state.DailyDoneStore
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.LegalConsentCoordinator
import io.github.lkyauto.lynkco.state.RunRecord
import io.github.lkyauto.lynkco.state.SecretCipher
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.LocalDate
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

class DualModeAndUpgradeTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private val fakeCipher = object : SecretCipher {
        override fun encrypt(plain: String): String {
            val xored = plain.toByteArray(Charsets.UTF_8).map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
            return Base64.getEncoder().encodeToString(xored)
        }

        override fun decrypt(cipherText: String): String {
            val raw = Base64.getDecoder().decode(cipherText)
            val restored = raw.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
            return String(restored, Charsets.UTF_8)
        }
    }

    @Before
    fun setUp() {
        SecretMasker.clear()
    }

    @After
    fun tearDown() {
        SecretMasker.clear()
    }

    @Test
    fun dispatcherRoutesByExecutionModeWithoutTouchingOtherEngine() = runTest {
        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg_disp.json"), fakeCipher)
        val shizukuCalls = AtomicInteger(0)
        val protocolCalls = AtomicInteger(0)

        val dispatcher = ExecutionDispatcher(
            configStore = cfgStore,
            runShizuku = { _, _ ->
                shizukuCalls.incrementAndGet()
                RunRecord(runId = "shiz_1", startedAtIso = "2026-12-16T06:30:00+08:00", status = "success", engineMode = ExecutionMode.SHIZUKU_UI.name)
            },
            runProtocol = { _, _ ->
                protocolCalls.incrementAndGet()
                RunRecord(runId = "proto_1", startedAtIso = "2026-12-16T06:30:00+08:00", status = "success", engineMode = ExecutionMode.PROTOCOL_API.name)
            }
        )

        cfgStore.save(AppConfig(executionMode = ExecutionMode.PROTOCOL_API))
        val r1 = dispatcher.run()
        assertEquals("proto_1", r1.runId)
        assertEquals(1, protocolCalls.get())
        assertEquals(0, shizukuCalls.get())

        cfgStore.save(AppConfig(executionMode = ExecutionMode.SHIZUKU_UI))
        val r2 = dispatcher.run()
        assertEquals("shiz_1", r2.runId)
        assertEquals(1, protocolCalls.get())
        assertEquals(1, shizukuCalls.get())
    }

    @Test
    fun serviceLifecyclePolicyMarksProtocolAuthAndConfigErrorsNonRetryable() {
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("登录态已失效，请重新登录"))
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("可能被官方 App 顶下线"))
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("RefreshToken 已过期"))
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("未配置签名密钥"))
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("未找到有效领克账号凭据，请先在应用内完成「滑块 + 短信登录」或导入迁移 JSON"))
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("Shizuku 未运行或未授权"))
        assertTrue(ServiceLifecyclePolicy.isNonRetryableError("PIN 自动解锁熔断"))
        assertFalse(ServiceLifecyclePolicy.isNonRetryableError("SocketTimeoutException: connect timed out"))
        assertFalse(ServiceLifecyclePolicy.isNonRetryableError("HTTP 502 Bad Gateway"))
    }

    @Test
    fun sharedDailyDonePreventsDuplicateRunAfterSwitchingMode() {
        val doneStore = DailyDoneStore(File(tempFolder.root, "shared_done.json"))
        val today = LocalDate.of(2026, 12, 16)
        doneStore.recordSuccess(today, "proto_run_1", signStatus = "signed", shareStatus = "shared")
        assertTrue(doneStore.isDoneToday(today, requireShare = true).done)
        assertTrue(doneStore.isDoneToday(today, requireShare = false).done)
    }

    @Test
    fun upgradeDeclineCancelsAlarmsWithoutWipingConfigAndAcceptRestores() {
        val cfgFile = File(tempFolder.root, "upgrade_cfg.json")
        val cfgStore = EncryptedConfigStore(cfgFile, fakeCipher)
        cfgStore.save(
            AppConfig(
                onboardingCompleted = true,
                executionMode = ExecutionMode.SHIZUKU_UI,
                legalConsentVersion = 0,
                scheduleEnabled = true,
                scheduleHour = 6,
                scheduleMinute = 45,
                keepAliveEnabled = true,
                unlockPin = "123456"
            )
        )

        var alarmsCancelled = false
        var keepAliveStopped = false
        // Before user opens new UI, untouched v1.0.4 upgrade keeps pre-existing schedule across reboot/replace
        // but does NOT auto-arm on cold UI launch while upgrade gate is pending
        assertTrue(LegalConsentCoordinator.shouldArmBackgroundScheduling(cfgStore.load()))
        assertFalse(LegalConsentCoordinator.shouldAutoArmOnAppLaunch(cfgStore.load()))
        assertFalse(LegalConsentCoordinator.shouldArmBackgroundScheduling(AppConfig()))
        assertFalse(LegalConsentCoordinator.shouldAutoArmOnAppLaunch(AppConfig()))

        LegalConsentCoordinator.declineUpgrade(
            configStore = cfgStore,
            cancelAlarms = { alarmsCancelled = true },
            stopKeepAlive = { keepAliveStopped = true }
        )
        assertTrue(alarmsCancelled)
        assertTrue(keepAliveStopped)
        // Original user config MUST remain intact on decline, while background scheduling stays blocked
        val afterDecline = cfgStore.load()
        assertTrue(afterDecline.scheduleEnabled)
        assertTrue(afterDecline.keepAliveEnabled)
        assertEquals("123456", afterDecline.unlockPin)
        assertEquals(0, afterDecline.legalConsentVersion)
        assertTrue(afterDecline.upgradeConsentDeclined)
        assertFalse(LegalConsentCoordinator.shouldArmBackgroundScheduling(afterDecline))
        assertFalse(LegalConsentCoordinator.shouldAutoArmOnAppLaunch(afterDecline))

        // Later re-open and accept -> restores schedule & keep-alive cleanly
        var scheduledCfg: AppConfig? = null
        var syncedKeepAlive: Boolean? = null
        val accepted = LegalConsentCoordinator.acceptConsent(
            configStore = cfgStore,
            nowIso = "2026-12-16T21:30:00+08:00",
            scheduleAlarms = { scheduledCfg = it },
            syncKeepAlive = { syncedKeepAlive = it }
        )
        assertEquals(CURRENT_LEGAL_CONSENT_VERSION, accepted.legalConsentVersion)
        assertEquals("2026-12-16T21:30:00+08:00", accepted.legalConsentAcceptedAtIso)
        assertFalse(accepted.upgradeConsentDeclined)
        assertTrue(LegalConsentCoordinator.shouldArmBackgroundScheduling(accepted))
        assertTrue(LegalConsentCoordinator.shouldAutoArmOnAppLaunch(accepted))
        assertEquals(6, scheduledCfg?.scheduleHour)
        assertEquals(true, syncedKeepAlive)
    }
}
