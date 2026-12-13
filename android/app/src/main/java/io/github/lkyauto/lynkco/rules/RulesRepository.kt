package io.github.lkyauto.lynkco.rules

import java.io.File

class RulesRepository(
    private val defaultLoader: () -> String,
    private val overrideFile: File
) {
    fun hasOverride(): Boolean = overrideFile.exists() && overrideFile.length() > 0L

    fun readActiveRawJson(): String {
        if (hasOverride()) {
            runCatching { overrideFile.readText(Charsets.UTF_8) }
                .getOrNull()
                ?.takeIf { it.isNotBlank() }
                ?.let { return it }
        }
        return defaultLoader()
    }

    fun load(): ParsedRulesResult {
        if (hasOverride()) {
            val raw = runCatching { overrideFile.readText(Charsets.UTF_8) }.getOrNull()
            if (!raw.isNullOrBlank()) {
                val parsed = runCatching { RulesParser.parse(raw) }.getOrNull()
                if (parsed != null) return parsed
            }
        }
        return RulesParser.parse(defaultLoader())
    }

    fun saveOverride(jsonText: String): ParsedRulesResult {
        val parsed = RulesParser.parse(jsonText)
        overrideFile.parentFile?.mkdirs()
        val tmpFile = File(overrideFile.parentFile, "${overrideFile.name}.tmp")
        tmpFile.writeText(jsonText, Charsets.UTF_8)
        if (overrideFile.exists()) {
            overrideFile.delete()
        }
        if (!tmpFile.renameTo(overrideFile)) {
            overrideFile.writeText(jsonText, Charsets.UTF_8)
            tmpFile.delete()
        }
        return parsed
    }

    fun resetToDefault() {
        if (overrideFile.exists()) {
            overrideFile.delete()
        }
    }
}
