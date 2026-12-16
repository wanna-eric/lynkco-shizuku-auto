package io.github.lkyauto.lynkco.protocol

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.UUID
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object ProtocolCrypto {
    private val secureRandom = SecureRandom()

    fun md5Base64(data: ByteArray): String {
        val digest = MessageDigest.getInstance("MD5").digest(data)
        return Base64.getEncoder().encodeToString(digest)
    }

    fun md5Base64(text: String): String = md5Base64(text.toByteArray(Charsets.UTF_8))

    fun sha256Hex(text: String): String {
        if (text.isEmpty()) return ""
        val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            sb.append(HEX_CHARS[(b.toInt() ushr 4) and 0x0f])
            sb.append(HEX_CHARS[b.toInt() and 0x0f])
        }
        return sb.toString()
    }

    fun hmacSha256Base64(secret: String, message: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secret.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val raw = mac.doFinal(message.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(raw)
    }

    fun randomUuidV4(): String = UUID.randomUUID().toString().lowercase()

    fun randomDeviceId16(): String {
        val bytes = ByteArray(8)
        secureRandom.nextBytes(bytes)
        val sb = StringBuilder(16)
        for (b in bytes) {
            sb.append(HEX_CHARS[(b.toInt() ushr 4) and 0x0f])
            sb.append(HEX_CHARS[b.toInt() and 0x0f])
        }
        return sb.toString()
    }

    private val HEX_CHARS = "0123456789abcdef".toCharArray()
}
