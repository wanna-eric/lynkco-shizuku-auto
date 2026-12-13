package io.github.lkyauto.lynkco.calibration

import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File

class CalibrationStore(
    private val file: File
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = true
    }

    @Synchronized
    fun load(): CalibrationProfile? {
        if (!file.exists() || file.length() == 0L) return null
        return runCatching {
            json.decodeFromString<CalibrationProfile>(file.readText(Charsets.UTF_8))
        }.getOrNull()
    }

    @Synchronized
    fun save(profile: CalibrationProfile) {
        EncryptedConfigStore.atomicWriteText(file, json.encodeToString(profile))
    }

    @Synchronized
    fun clear() {
        if (file.exists()) {
            file.delete()
        }
    }
}
