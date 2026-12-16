package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.BarkMethod
import io.github.lkyauto.lynkco.state.SecretCipher
import io.github.lkyauto.lynkco.state.SecretMasker
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.Base64

class ProtocolStateAndImporterTest {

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
    fun runtimeStateEncryptsTokensOnDiskAndRegistersScopedSecrets() {
        val file = File(tempFolder.root, "protocol_state.json")
        val store = ProtocolStateStore(file, fakeCipher)
        val initial = ProtocolRuntimeState(
            token = "bearerRuntimeAccessToken001",
            refreshToken = "bearerRuntimeRefreshToken001",
            deviceId = "dev0011223344556",
            tokenExpireAt = 1_900_000_000_000L,
            source = "login"
        )
        store.save(initial)

        val onDisk = file.readText(Charsets.UTF_8)
        assertFalse("token leaked on disk", onDisk.contains("RuntimeAccessToken001"))
        assertFalse("refreshToken leaked on disk", onDisk.contains("RuntimeRefreshToken001"))

        val reloaded = store.load()
        assertEquals(initial, reloaded)
        assertEquals("t=*** r=***", SecretMasker.redact("t=RuntimeAccessToken001 r=RuntimeRefreshToken001"))
    }

    @Test
    fun antiRollbackNeverOverwritesRotatedRefreshTokenUntilManualHashChanges() {
        val file = File(tempFolder.root, "state_ar.json")
        val store = ProtocolStateStore(file, fakeCipher)

        val cfgA = AppConfig(
            protocolManualRefreshToken = "bearerRT_MANUAL_A",
            protocolManualDeviceId = "devA000000000001"
        )
        val r1 = store.resolveCredentials(cfgA, store.load(), nowIso = "2026-12-16T06:30:00+08:00")
        assertTrue(r1.mutated)
        assertEquals("config_override", r1.decision)
        assertEquals("bearerRT_MANUAL_A", r1.refreshToken)
        assertEquals("devA000000000001", r1.deviceId)
        store.save(r1.state)

        // Simulate server rolling refreshToken to B while config still holds A
        val rotated = store.applyRefreshedCredentials(
            rawState = store.load(),
            token = "bearerTOK_B",
            refreshToken = "bearerRT_ROTATED_B",
            expireAt = 1_900_000_100_000L,
            refreshExpireAt = 1_902_000_000_000L,
            deviceId = "devA000000000001",
            nowIso = "2026-12-16T06:31:00+08:00"
        )
        store.save(rotated)

        // Next run with SAME manual config A must NOT roll back B -> A
        val r2 = store.resolveCredentials(cfgA, store.load(), nowIso = "2026-12-17T06:30:00+08:00")
        assertFalse(r2.mutated)
        assertEquals("state", r2.decision)
        assertEquals("bearerRT_ROTATED_B", r2.refreshToken)
        assertEquals("bearerTOK_B", r2.stateToken)

        // User explicitly updates manual config to C -> hash changes -> override & clear old access token
        val cfgC = cfgA.copy(protocolManualRefreshToken = "bearerRT_MANUAL_C")
        val r3 = store.resolveCredentials(cfgC, store.load(), nowIso = "2026-12-18T06:30:00+08:00")
        assertTrue(r3.mutated)
        assertEquals("config_override", r3.decision)
        assertEquals("bearerRT_MANUAL_C", r3.refreshToken)
        assertEquals("", r3.stateToken)
        assertFalse(r3.state.authInvalid)
    }

    @Test
    fun loginSnapshotsManualHashAndClearsAuthInvalid() {
        val file = File(tempFolder.root, "state_login.json")
        val store = ProtocolStateStore(file, fakeCipher)
        store.markAuthInvalid("可能在其他设备登录被顶下线", nowIso = "2026-12-16T06:30:00+08:00")
        assertTrue(store.load().authInvalid)

        val updated = store.applyLoginCredentials(
            rawState = store.load(),
            token = "bearerNEW_LOGIN_TOK",
            refreshToken = "bearerNEW_LOGIN_RT",
            expireAt = 1_900_000_500_000L,
            refreshExpireAt = 1_902_500_000_000L,
            deviceId = "devLogin00112233",
            configManualRefreshToken = "bearerOLD_MANUAL_RT",
            source = "android_login",
            nowIso = "2026-12-16T07:00:00+08:00"
        )
        store.save(updated)
        val loaded = store.load()
        assertFalse(loaded.authInvalid)
        assertEquals("", loaded.authInvalidReason)
        assertEquals("bearerNEW_LOGIN_RT", loaded.refreshToken)

        // Old manual RT in config must not roll back fresh login RT
        val resolved = store.resolveCredentials(
            AppConfig(protocolManualRefreshToken = "bearerOLD_MANUAL_RT"),
            loaded,
            nowIso = "2026-12-16T07:05:00+08:00"
        )
        assertEquals("bearerNEW_LOGIN_RT", resolved.refreshToken)
        assertFalse(resolved.mutated)
    }

    @Test
    fun importerPreservesExistingAndroidPushSettingsAndHandlesMalformedInput() {
        val existingConfig = AppConfig(
            barkKey = "ExistingAndroidBarkKey",
            barkGroup = "lynkco",
            barkMethod = BarkMethod.POST,
            feishuWebhook = "",
            protocolNativeAppKey = "203900001",
            protocolNativeAppSecret = "ExistingSecret32Chars12345678901"
        )
        val existingState = ProtocolRuntimeState()

        val migrationJson = """
        {
          "appSecrets": {"nativeAppKey": "203900009", "nativeAppSecret": "ImportedSecret32Chars12345678901"},
          "refreshToken": "RT_FROM_IOS_001",
          "deviceId": "devIos1234567890",
          "doShare": false,
          "energyDelaySec": 8,
          "barkKey": "IosBarkShouldNotOverwrite",
          "barkGroup": "example",
          "barkMethod": "get",
          "feishuWebhook": "https://open.feishu.cn/open-apis/bot/v2/hook/new-feishu-hook"
        }
        """.trimIndent()

        val outcome1 = ProtocolConfigImporter.importJson(
            rawJson = migrationJson,
            currentConfig = existingConfig,
            currentState = existingState,
            nowIso = "2026-12-16T21:00:00+08:00"
        )
        assertEquals("203900009", outcome1.updatedConfig.protocolNativeAppKey)
        assertEquals("ImportedSecret32Chars12345678901", outcome1.updatedConfig.protocolNativeAppSecret)
        assertEquals("bearerRT_FROM_IOS_001", outcome1.updatedConfig.protocolManualRefreshToken)
        assertEquals("bearerRT_FROM_IOS_001", outcome1.updatedState.refreshToken)
        assertEquals("devIos1234567890", outcome1.updatedState.deviceId)
        assertFalse(outcome1.updatedConfig.protocolDoShare)
        assertEquals(8, outcome1.updatedConfig.protocolEnergyDelaySec)
        // Existing Android Bark must NOT be overwritten by iOS migration JSON or barkGroup="example"
        assertEquals("ExistingAndroidBarkKey", outcome1.updatedConfig.barkKey)
        assertEquals("lynkco", outcome1.updatedConfig.barkGroup)
        assertEquals(BarkMethod.POST, outcome1.updatedConfig.barkMethod)
        // Blank Feishu webhook IS filled
        assertEquals(
            "https://open.feishu.cn/open-apis/bot/v2/hook/new-feishu-hook",
            outcome1.updatedConfig.feishuWebhook
        )

        // Blank Android Bark DOES accept migration Bark fields
        val outcome2 = ProtocolConfigImporter.importJson(
            rawJson = migrationJson,
            currentConfig = AppConfig(barkKey = "", barkGroup = "lynkco"),
            currentState = ProtocolRuntimeState(),
            nowIso = "2026-12-16T21:00:00+08:00"
        )
        assertEquals("IosBarkShouldNotOverwrite", outcome2.updatedConfig.barkKey)
        assertEquals("example", outcome2.updatedConfig.barkGroup)
        assertEquals(BarkMethod.GET, outcome2.updatedConfig.barkMethod)

        // Empty strings never wipe existing secrets
        val outcome3 = ProtocolConfigImporter.importJson(
            rawJson = """{"nativeAppKey":"203900099","nativeAppSecret":""}""",
            currentConfig = existingConfig,
            currentState = existingState,
            nowIso = "2026-12-16T21:00:00+08:00"
        )
        assertEquals("203900099", outcome3.updatedConfig.protocolNativeAppKey)
        assertEquals("ExistingSecret32Chars12345678901", outcome3.updatedConfig.protocolNativeAppSecret)

        // Malformed inputs reject cleanly
        for (bad in listOf("", "not json", "[1,2,3]", "{}")) {
            try {
                ProtocolConfigImporter.importJson(bad, existingConfig, existingState, "2026-12-16T21:00:00+08:00")
                fail("Expected IllegalArgumentException for input: $bad")
            } catch (_: IllegalArgumentException) {
                // expected
            }
        }
    }
}
