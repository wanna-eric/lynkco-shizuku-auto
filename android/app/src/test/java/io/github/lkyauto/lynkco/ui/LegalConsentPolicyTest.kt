package io.github.lkyauto.lynkco.ui

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.CURRENT_LEGAL_CONSENT_VERSION
import io.github.lkyauto.lynkco.state.ExecutionMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder

class LegalConsentPolicyTest {

    @Test
    fun legalConsentContentContainsAllFourMandatoryComplianceSections() {
        val sections = LegalConsentContent.sections
        assertEquals(4, sections.size)

        val titles = sections.map { it.title }
        assertTrue(titles.any { it.contains("风险提示") })
        assertTrue(titles.any { it.contains("免责声明") })
        assertTrue(titles.any { it.contains("用户协议") })
        assertTrue(titles.any { it.contains("开源声明") })

        val riskBody = sections.first { it.title.contains("风险提示") }.bullets.joinToString("\n")
        assertTrue("Risk section must warn about single-device kickout", riskBody.contains("单设备") && riskBody.contains("顶掉"))

        val ossBody = sections.first { it.title.contains("开源声明") }.bullets.joinToString("\n")
        assertTrue("Open-source section must cite GitHub repo", ossBody.contains("github.com/zimiaonei/lynkco-shizuku-auto"))
        assertTrue("Open-source section must list Apache-2.0 components", ossBody.contains("Apache"))
    }

    @Test
    fun onboardingGateCannotBeSkippedAtStep1AndBlocksUncheckedConsent() {
        assertFalse(LegalConsentContent.canSkipOnboardingAtStep(1))
        assertTrue(LegalConsentContent.canSkipOnboardingAtStep(2))
        assertTrue(LegalConsentContent.canSkipOnboardingAtStep(3))
        assertFalse(LegalConsentContent.canProceedLegalConsent(checked = false))
        assertTrue(LegalConsentContent.canProceedLegalConsent(checked = true))
    }

    @Test
    fun upgradeGateFiresOnlyForUpgradedUsersWithoutConsent() {
        assertTrue(
            LegalConsentContent.needsUpgradeLegalGate(
                AppConfig(onboardingCompleted = true, legalConsentVersion = 0)
            )
        )
        assertFalse(
            LegalConsentContent.needsUpgradeLegalGate(
                AppConfig(onboardingCompleted = true, legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION)
            )
        )
        // Fresh users handle consent inside Onboarding Step 1
        assertFalse(
            LegalConsentContent.needsUpgradeLegalGate(
                AppConfig(onboardingCompleted = false, legalConsentVersion = 0)
            )
        )
    }

    @Test
    fun resolveVisibleTabOnModeSwitchClampsCalibrationTab() {
        assertEquals(0, LegalConsentContent.resolveVisibleTabOnModeSwitch(2, ExecutionMode.PROTOCOL_API))
        assertEquals(0, LegalConsentContent.resolveVisibleTabOnModeSwitch(0, ExecutionMode.PROTOCOL_API))
        assertEquals(1, LegalConsentContent.resolveVisibleTabOnModeSwitch(1, ExecutionMode.PROTOCOL_API))
        assertEquals(3, LegalConsentContent.resolveVisibleTabOnModeSwitch(3, ExecutionMode.PROTOCOL_API))
        assertEquals(2, LegalConsentContent.resolveVisibleTabOnModeSwitch(2, ExecutionMode.SHIZUKU_UI))
    }

    @Test
    fun geetestCallbackUrlDecodesBase64PlusSlashEqualsAndPercentExactlyOnce() {
        val rawJson = """{"lotNumber":"lot123","captchaOutput":"ab+cd/ef==100%","passToken":"tok+1/2=3%4","genTime":"1797400000","scene":"mobileLoginSendsms"}"""
        val encoded = URLEncoder.encode(rawJson, "UTF-8").replace("+", "%20")
        val callbackUrl = "lynkco-geetest://done?data=$encoded"

        val parsed = extractGeetestPayloadFromCallbackUrl(callbackUrl)
        assertNotNull("Expected parsed Geetest payload", parsed)
        assertEquals("lot123", parsed!!.lotNumber)
        assertEquals("ab+cd/ef==100%", parsed.captchaOutput)
        assertEquals("tok+1/2=3%4", parsed.passToken)
        assertEquals("1797400000", parsed.genTime)
        assertEquals("mobileLoginSendsms", parsed.scene)

        assertNull(extractGeetestPayloadFromCallbackUrl("https://captcha4.geely.com/?data=$encoded"))
    }

    @Test
    fun settingsFormDraftSyncsAsyncImportedFieldsWithoutClobberingUnrelatedEdits() {
        val initial = AppConfig()
        val editedDraft = SettingsFormDraft.fromConfig(initial).copy(hourStr = "07")

        val afterAsyncImport = initial.copy(
            barkKey = "IMPORTED_BARK_KEY_99",
            barkGroup = "imported_group",
            feishuWebhook = "https://open.feishu.cn/open-apis/bot/v2/hook/imported123",
            protocolEnergyDelaySec = 9,
            protocolDoShare = false
        )

        val synced = editedDraft.syncFrom(initial, afterAsyncImport)
        assertEquals("Unrelated user typing must be preserved", "07", synced.hourStr)
        assertEquals("IMPORTED_BARK_KEY_99", synced.barkKey)
        assertEquals("imported_group", synced.barkGroup)
        assertEquals("https://open.feishu.cn/open-apis/bot/v2/hook/imported123", synced.feishuUrl)
        assertEquals("9", synced.delaySecStr)

        val persisted = synced.applyTo(afterAsyncImport)
        assertEquals(7, persisted.scheduleHour)
        assertEquals("IMPORTED_BARK_KEY_99", persisted.barkKey)
        assertEquals("imported_group", persisted.barkGroup)
        assertEquals("https://open.feishu.cn/open-apis/bot/v2/hook/imported123", persisted.feishuWebhook)
        assertEquals(9, persisted.protocolEnergyDelaySec)
    }
}
