package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.SecretCipher
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.time.OffsetDateTime

@Serializable
data class ProtocolRuntimeState(
    val schemaVersion: Int = 1,
    val token: String = "",
    val refreshToken: String = "",
    val deviceId: String = "",
    val tokenExpireAt: Long? = null,
    val refreshExpireAt: Long? = null,
    val lastConfigRefreshTokenHash: String = "",
    val source: String = "",
    val updatedAtIso: String = "",
    val authInvalid: Boolean = false,
    val authInvalidReason: String = "",
    val lastContinueDays: Int? = null,
    val lastPointAfter: String = "",
    val lastGrowthAfter: String = "",
    val lastGrowthLevel: String = ""
)

data class ResolvedProtocolSecrets(
    val nativeAppKey: String,
    val nativeAppSecret: String,
    val nativeAppCode: String,
    val loginAppCode: String
) {
    fun hasRequiredSignSecrets(): Boolean =
        nativeAppKey.isNotBlank() && nativeAppSecret.isNotBlank()
}

data class ResolvedProtocolCredentials(
    val state: ProtocolRuntimeState,
    val mutated: Boolean,
    val decision: String,
    val refreshToken: String,
    val deviceId: String,
    val stateToken: String,
    val token: String,
    val tokenExpireAt: Long?,
    val refreshExpireAt: Long?
)

class ProtocolStateStore(
    private val file: File,
    private val cipher: SecretCipher
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = true
    }

    @Synchronized
    fun load(): ProtocolRuntimeState {
        if (!file.exists() || file.length() == 0L) {
            return ProtocolRuntimeState()
        }
        val stored = runCatching {
            json.decodeFromString<ProtocolRuntimeState>(file.readText(Charsets.UTF_8))
        }.getOrElse {
            return ProtocolRuntimeState()
        }
        val decrypted = stored.copy(
            token = decryptField(stored.token),
            refreshToken = decryptField(stored.refreshToken)
        )
        registerRuntimeSecrets(decrypted)
        return decrypted
    }

    @Synchronized
    fun save(state: ProtocolRuntimeState) {
        registerRuntimeSecrets(state)
        val encrypted = state.copy(
            token = encryptField(state.token),
            refreshToken = encryptField(state.refreshToken)
        )
        EncryptedConfigStore.atomicWriteText(file, json.encodeToString(encrypted))
    }

    @Synchronized
    fun update(transform: (ProtocolRuntimeState) -> ProtocolRuntimeState): ProtocolRuntimeState {
        val next = transform(load())
        save(next)
        return next
    }

    @Synchronized
    fun clearAll() {
        SecretMasker.clearScope(SecretMasker.PROTOCOL_STATE_SCOPE)
        if (file.exists()) {
            file.delete()
        }
    }

    fun resolveSecrets(config: AppConfig): ResolvedProtocolSecrets {
        return ResolvedProtocolSecrets(
            nativeAppKey = config.protocolNativeAppKey.trim(),
            nativeAppSecret = config.protocolNativeAppSecret.trim(),
            nativeAppCode = config.protocolNativeAppCode.trim(),
            loginAppCode = config.protocolLoginAppCode.trim()
        )
    }

    fun resolveCredentials(
        config: AppConfig,
        rawState: ProtocolRuntimeState,
        nowIso: String = OffsetDateTime.now().toString()
    ): ResolvedProtocolCredentials {
        val cfgRt = GatewaySigner.normalizeBearerToken(config.protocolManualRefreshToken)
        val cfgDev = config.protocolManualDeviceId.trim()
        val cfgTok = GatewaySigner.normalizeBearerToken(config.protocolManualToken)

        val cfgRtHash = ProtocolCrypto.sha256Hex(cfgRt)
        val configUpdated = cfgRt.isNotEmpty() && cfgRtHash != rawState.lastConfigRefreshTokenHash

        var state = rawState
        var mutated = false
        val decision: String

        if (configUpdated) {
            state = state.copy(
                refreshToken = cfgRt,
                deviceId = cfgDev.ifEmpty { state.deviceId },
                token = "",
                tokenExpireAt = null,
                refreshExpireAt = null,
                lastConfigRefreshTokenHash = cfgRtHash,
                source = "config",
                updatedAtIso = nowIso,
                authInvalid = false,
                authInvalidReason = ""
            )
            mutated = true
            decision = "config_override"
        } else {
            var nextDecision = "state"
            if (state.refreshToken.isBlank() && cfgRt.isNotEmpty()) {
                state = state.copy(
                    refreshToken = cfgRt,
                    authInvalid = false,
                    authInvalidReason = ""
                )
                mutated = true
                nextDecision = "config_recover"
            }
            if (state.deviceId.isBlank() && cfgDev.isNotEmpty()) {
                state = state.copy(deviceId = cfgDev)
                mutated = true
            }
            decision = when {
                state.refreshToken.isBlank() && state.token.isBlank() && cfgTok.isNotEmpty() -> "config_static_token"
                state.refreshToken.isBlank() && state.token.isBlank() && cfgTok.isEmpty() -> "missing"
                else -> nextDecision
            }
        }

        val resolvedToken = state.token.ifBlank { cfgTok }
        return ResolvedProtocolCredentials(
            state = state,
            mutated = mutated,
            decision = decision,
            refreshToken = state.refreshToken,
            deviceId = state.deviceId,
            stateToken = state.token,
            token = resolvedToken,
            tokenExpireAt = state.tokenExpireAt,
            refreshExpireAt = state.refreshExpireAt
        )
    }

    fun applyRefreshedCredentials(
        rawState: ProtocolRuntimeState,
        token: String,
        refreshToken: String,
        expireAt: Long?,
        refreshExpireAt: Long?,
        deviceId: String,
        nowIso: String = OffsetDateTime.now().toString()
    ): ProtocolRuntimeState {
        return rawState.copy(
            token = GatewaySigner.normalizeBearerToken(token),
            refreshToken = refreshToken.trim().takeIf { it.isNotEmpty() }
                ?.let { GatewaySigner.normalizeBearerToken(it) }
                ?: rawState.refreshToken,
            deviceId = deviceId.trim().ifEmpty { rawState.deviceId },
            tokenExpireAt = expireAt ?: rawState.tokenExpireAt,
            refreshExpireAt = refreshExpireAt ?: rawState.refreshExpireAt,
            source = "refresh",
            updatedAtIso = nowIso,
            authInvalid = false,
            authInvalidReason = ""
        )
    }

    fun applyLoginCredentials(
        rawState: ProtocolRuntimeState,
        token: String,
        refreshToken: String,
        expireAt: Long?,
        refreshExpireAt: Long?,
        deviceId: String,
        configManualRefreshToken: String = "",
        source: String = "android_login",
        nowIso: String = OffsetDateTime.now().toString()
    ): ProtocolRuntimeState {
        val manualNormalized = GatewaySigner.normalizeBearerToken(configManualRefreshToken)
        val snapshotHash = if (manualNormalized.isNotEmpty()) {
            ProtocolCrypto.sha256Hex(manualNormalized)
        } else {
            rawState.lastConfigRefreshTokenHash
        }
        return rawState.copy(
            token = GatewaySigner.normalizeBearerToken(token),
            refreshToken = refreshToken.trim().takeIf { it.isNotEmpty() }
                ?.let { GatewaySigner.normalizeBearerToken(it) }
                ?: rawState.refreshToken,
            deviceId = deviceId.trim().ifEmpty { rawState.deviceId },
            tokenExpireAt = expireAt,
            refreshExpireAt = refreshExpireAt,
            lastConfigRefreshTokenHash = snapshotHash,
            source = source,
            updatedAtIso = nowIso,
            authInvalid = false,
            authInvalidReason = ""
        )
    }

    @Synchronized
    fun markAuthInvalid(reason: String, nowIso: String = OffsetDateTime.now().toString()): ProtocolRuntimeState {
        return update {
            it.copy(
                authInvalid = true,
                authInvalidReason = SecretMasker.redact(reason),
                updatedAtIso = nowIso
            )
        }
    }

    private fun registerRuntimeSecrets(state: ProtocolRuntimeState) {
        SecretMasker.replaceScope(
            SecretMasker.PROTOCOL_STATE_SCOPE,
            listOf(state.token, state.refreshToken)
        )
    }

    private fun encryptField(plain: String): String {
        if (plain.isEmpty()) return ""
        return ENC_PREFIX + cipher.encrypt(plain)
    }

    private fun decryptField(stored: String): String {
        if (stored.isEmpty()) return ""
        if (!stored.startsWith(ENC_PREFIX)) return stored
        return runCatching {
            cipher.decrypt(stored.removePrefix(ENC_PREFIX))
        }.getOrDefault("")
    }

    companion object {
        private const val ENC_PREFIX = "enc:v1:"
    }
}
