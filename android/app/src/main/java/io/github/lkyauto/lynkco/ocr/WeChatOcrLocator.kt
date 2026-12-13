package io.github.lkyauto.lynkco.ocr

object WeChatOcrLocator {

    fun findTargetChat(lines: List<OcrLine>, targetName: String, screenH: Int): OcrLine? {
        val target = targetName.trim()
        if (target.isEmpty()) return null
        val minY = (screenH * 0.08).toInt()
        val eligible = lines.filter { it.bounds.centerY >= minY }

        // 1. Exact or full contains match
        eligible.firstOrNull { line ->
            val t = normalize(line.text)
            t == normalize(target) || t.contains(normalize(target))
        }?.let { return it }

        // 2. Truncated prefix match for horizontal "最近转发" chips (e.g. "文件传输..." / "文件传输" for "文件传输助手").
        // Strict anti-spam: ONLY match when OCR text itself is a true prefix of targetName (never another chat sharing 4 chars).
        val normTarget = normalize(target)
        if (normTarget.length >= 4) {
            eligible.firstOrNull { line ->
                val t = normalize(line.text).trimEnd('.', '…')
                t.length >= 4 && t.length < normTarget.length && normTarget.startsWith(t)
            }?.let { return it }
        }
        return null
    }

    fun findConfirmSendButton(lines: List<OcrLine>, screenW: Int, screenH: Int): OcrLine? {
        val candidates = lines.filter { line ->
            val t = normalize(line.text)
            t == "发送" && !t.contains("发送给") && !t.contains("已发送")
        }
        if (candidates.isEmpty()) return null
        val lowerHalf = candidates.filter { it.bounds.centerY >= (screenH * 0.45).toInt() }
        val pool = lowerHalf.ifEmpty { candidates }
        return pool.maxWithOrNull(
            compareBy<OcrLine> { it.bounds.centerX }.thenBy { it.bounds.centerY }
        )
    }

    fun findStayInWeChatButton(lines: List<OcrLine>, screenH: Int): OcrLine? {
        val minY = (screenH * 0.20).toInt()
        return lines
            .filter { it.bounds.centerY >= minY }
            .firstOrNull { line ->
                val t = normalize(line.text)
                t == "留在微信" || t.contains("留在微信")
            }
    }

    fun isAlreadyInTargetChat(lines: List<OcrLine>, targetName: String, screenH: Int): Boolean {
        val target = normalize(targetName)
        if (target.isEmpty()) return false
        val topMin = (screenH * 0.04).toInt()
        val topMax = (screenH * 0.16).toInt()
        return lines.any { line ->
            line.bounds.centerY in topMin..topMax && normalize(line.text).contains(target)
        }
    }

    fun findSharedCard(lines: List<OcrLine>, postTitle: String, screenH: Int): OcrLine? {
        val msgMinY = (screenH * 0.15).toInt()
        val msgMaxY = (screenH * 0.90).toInt()
        val inMessageArea = lines.filter { it.bounds.centerY in msgMinY..msgMaxY }
        if (inMessageArea.isEmpty()) return null

        val normTitle = normalize(postTitle)
        if (normTitle.length >= 4) {
            val titleMatches = inMessageArea.filter { line ->
                hasCommonSubstring(normalize(line.text), normTitle, minLen = 4)
            }
            if (titleMatches.isNotEmpty()) {
                return titleMatches.maxByOrNull { it.bounds.centerY }
            }
        }

        val brandMatches = inMessageArea.filter { line ->
            val t = normalize(line.text)
            t.contains("领克") || t.contains("lynk", ignoreCase = true)
        }
        return brandMatches.maxByOrNull { it.bounds.centerY }
    }

    private fun hasCommonSubstring(a: String, b: String, minLen: Int): Boolean {
        if (a.length < minLen || b.length < minLen) return false
        for (i in 0..(a.length - minLen)) {
            val sub = a.substring(i, i + minLen)
            if (b.contains(sub)) return true
        }
        return false
    }

    private fun normalize(raw: String): String =
        raw.replace(Regex("""[\s\u200B\u00A0]+"""), "").trim()
}
