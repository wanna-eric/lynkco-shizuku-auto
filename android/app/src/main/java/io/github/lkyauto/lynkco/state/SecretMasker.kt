package io.github.lkyauto.lynkco.state

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet

object SecretMasker {
    const val DEFAULT_SCOPE = "default"
    const val PROTOCOL_STATE_SCOPE = "protocol_state"

    private val scopedSecrets = ConcurrentHashMap<String, CopyOnWriteArraySet<String>>()
    private val BARK_URL_REGEX = Regex("""(https?://[^/\s]*day\.app/)([^/\s?]+)""")
    private val QUERY_SECRET_REGEX = Regex("""(?i)([?&](?:access_token|key|token|secret)=)([^&\s]+)""")
    private val HOOK_PATH_REGEX = Regex("""(/hook/)([^/\s?]+)""")
    private val BEARER_REGEX = Regex("""\bbearer[0-9A-Za-z._-]{6,}""", RegexOption.IGNORE_CASE)
    private val APPCODE_REGEX = Regex("""\bAPPCODE\s+[0-9A-Za-z._-]{6,}""", RegexOption.IGNORE_CASE)
    private val KV_SECRET_REGEX = Regex(
        """(?<![A-Za-z0-9_])(["']?(?:token|accessToken|access_token|refreshToken|refresh_token|cepToken|svcToken|svcsid|appSecret|app_secret|nativeAppSecret|native_app_secret|nativeAppCode|loginAppCode|passToken|pass_token|captchaOutput|captcha_output|x-ca-signature|password)["']?\s*[:=]\s*["']?)([^"',\s{}\[\]]+)""",
        RegexOption.IGNORE_CASE
    )
    private val SAFE_LITERAL_VALUES = setOf("***", "null", "true", "false", "None", "True", "False")

    private val SCHEME_ONLY_REGEX = Regex("""^https?:/{0,2}$""", RegexOption.IGNORE_CASE)

    private fun bucket(scope: String): CopyOnWriteArraySet<String> =
        scopedSecrets.computeIfAbsent(scope) { CopyOnWriteArraySet() }

    private fun expandAndAdd(target: MutableSet<String>, secret: String?) {
        val trimmed = secret?.trim().orEmpty()
        if (trimmed.length >= 4 && !SCHEME_ONLY_REGEX.matches(trimmed)) {
            target.add(trimmed)
            if (trimmed.lowercase().startsWith("bearer") && trimmed.length > 12) {
                target.add(trimmed.substring(6))
            }
        }
    }

    fun register(secret: String?, scope: String = DEFAULT_SCOPE) {
        expandAndAdd(bucket(scope), secret)
    }

    fun replaceScope(scope: String, newSecrets: Collection<String?>) {
        val set = CopyOnWriteArraySet<String>()
        newSecrets.forEach { expandAndAdd(set, it) }
        scopedSecrets[scope] = set
    }

    fun clearScope(scope: String) {
        scopedSecrets.remove(scope)
    }

    fun replaceAll(newSecrets: Collection<String?>) {
        replaceScope(DEFAULT_SCOPE, newSecrets)
    }

    fun clear() {
        scopedSecrets.clear()
    }

    fun maskMobile(mobile: String?): String {
        val cleaned = mobile?.trim().orEmpty()
        return if (cleaned.length >= 7) {
            "${cleaned.take(3)}****${cleaned.takeLast(4)}"
        } else {
            "***"
        }
    }

    fun redact(input: String): String {
        if (input.isEmpty()) return input
        var out = input
        val allSecrets = linkedSetOf<String>()
        scopedSecrets.values.forEach { allSecrets.addAll(it) }
        val ordered = allSecrets.sortedByDescending { it.length }
        for (secret in ordered) {
            if (secret.isNotEmpty() && out.contains(secret)) {
                out = out.replace(secret, "***")
            }
        }
        out = BARK_URL_REGEX.replace(out, "$1***")
        out = QUERY_SECRET_REGEX.replace(out, "$1***")
        out = HOOK_PATH_REGEX.replace(out, "$1***")
        out = BEARER_REGEX.replace(out, "bearer***")
        out = APPCODE_REGEX.replace(out, "APPCODE ***")
        out = KV_SECRET_REGEX.replace(out) { m ->
            val prefix = m.groupValues[1]
            val value = m.groupValues[2]
            if (value in SAFE_LITERAL_VALUES) m.value else "$prefix***"
        }
        return out
    }
}
