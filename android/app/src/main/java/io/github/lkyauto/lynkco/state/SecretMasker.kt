package io.github.lkyauto.lynkco.state

import java.util.concurrent.CopyOnWriteArraySet

object SecretMasker {
    private val secrets = CopyOnWriteArraySet<String>()
    private val BARK_URL_REGEX = Regex("""(https?://[^/\s]*day\.app/)([^/\s?]+)""")
    private val QUERY_SECRET_REGEX = Regex("""(?i)([?&](?:access_token|key|token|secret)=)([^&\s]+)""")
    private val HOOK_PATH_REGEX = Regex("""(/hook/)([^/\s?]+)""")

    private val SCHEME_ONLY_REGEX = Regex("""^https?:/{0,2}$""", RegexOption.IGNORE_CASE)

    fun register(secret: String?) {
        val trimmed = secret?.trim().orEmpty()
        if (trimmed.length >= 4 && !SCHEME_ONLY_REGEX.matches(trimmed)) {
            secrets.add(trimmed)
        }
    }

    fun replaceAll(newSecrets: Collection<String?>) {
        secrets.clear()
        newSecrets.forEach { register(it) }
    }

    fun clear() {
        secrets.clear()
    }

    fun redact(input: String): String {
        if (input.isEmpty()) return input
        var out = input
        val ordered = secrets.sortedByDescending { it.length }
        for (secret in ordered) {
            if (secret.isNotEmpty() && out.contains(secret)) {
                out = out.replace(secret, "***")
            }
        }
        out = BARK_URL_REGEX.replace(out, "$1***")
        out = QUERY_SECRET_REGEX.replace(out, "$1***")
        out = HOOK_PATH_REGEX.replace(out, "$1***")
        return out
    }
}
