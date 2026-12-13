package io.github.lkyauto.lynkco.state

import java.util.concurrent.CopyOnWriteArraySet

object SecretMasker {
    private val secrets = CopyOnWriteArraySet<String>()
    private val BARK_URL_REGEX = Regex("""(https?://[^/\s]*day\.app/)([^/\s?]+)""")
    private val QUERY_SECRET_REGEX = Regex("""(?i)([?&](?:access_token|key|token|secret)=)([^&\s]+)""")
    private val HOOK_PATH_REGEX = Regex("""(/hook/)([^/\s?]+)""")

    fun register(secret: String?) {
        val trimmed = secret?.trim().orEmpty()
        if (trimmed.length >= 4) {
            secrets.add(trimmed)
        }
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
