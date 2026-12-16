package io.github.lkyauto.lynkco.state

import java.time.OffsetDateTime

object LegalConsentCoordinator {
    fun acceptConsent(
        configStore: EncryptedConfigStore,
        nowIso: String = OffsetDateTime.now().toString(),
        scheduleAlarms: (AppConfig) -> Unit,
        syncKeepAlive: (Boolean) -> Unit
    ): AppConfig {
        val updated = configStore.update {
            it.copy(
                legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION,
                legalConsentAcceptedAtIso = nowIso
            )
        }
        if (updated.onboardingCompleted && updated.scheduleEnabled) {
            scheduleAlarms(updated)
        }
        if (updated.keepAliveEnabled) {
            syncKeepAlive(true)
        }
        return updated
    }

    fun declineUpgrade(
        cancelAlarms: () -> Unit,
        stopKeepAlive: () -> Unit
    ) {
        runCatching { cancelAlarms() }
        runCatching { stopKeepAlive() }
    }
}
