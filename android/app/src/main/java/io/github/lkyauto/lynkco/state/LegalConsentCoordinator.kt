package io.github.lkyauto.lynkco.state

import java.time.OffsetDateTime

object LegalConsentCoordinator {
    fun shouldArmBackgroundScheduling(config: AppConfig): Boolean =
        config.onboardingCompleted && !config.upgradeConsentDeclined

    fun shouldAutoArmOnAppLaunch(config: AppConfig): Boolean =
        shouldArmBackgroundScheduling(config) && config.legalConsentVersion >= CURRENT_LEGAL_CONSENT_VERSION

    fun acceptConsent(
        configStore: EncryptedConfigStore,
        nowIso: String = OffsetDateTime.now().toString(),
        scheduleAlarms: (AppConfig) -> Unit,
        syncKeepAlive: (Boolean) -> Unit
    ): AppConfig {
        val updated = configStore.update {
            it.copy(
                legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION,
                legalConsentAcceptedAtIso = nowIso,
                upgradeConsentDeclined = false
            )
        }
        if (shouldArmBackgroundScheduling(updated) && updated.scheduleEnabled) {
            scheduleAlarms(updated)
        }
        if (shouldArmBackgroundScheduling(updated) && updated.keepAliveEnabled) {
            syncKeepAlive(true)
        }
        return updated
    }

    fun declineUpgrade(
        configStore: EncryptedConfigStore,
        cancelAlarms: () -> Unit,
        stopKeepAlive: () -> Unit
    ) {
        runCatching {
            configStore.update { it.copy(upgradeConsentDeclined = true) }
        }
        runCatching { cancelAlarms() }
        runCatching { stopKeepAlive() }
    }
}
