package io.github.lkyauto.lynkco.rules

import org.w3c.dom.Element
import org.w3c.dom.NodeList
import org.xml.sax.InputSource
import java.io.StringReader
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.xpath.XPathConstants
import javax.xml.xpath.XPathFactory

object SelectorEngine {
    private const val SYSTEM_UI_PACKAGE = "com.android.systemui"

    private val IGNORED_FINGERPRINT_TEXTS = setOf("关注", "已关注", "+关注", "+ 关注", "分享", "评论", "点赞")
    private val IGNORED_POST_TITLE_TEXTS = setOf(
        "分享", "收藏", "点赞", "评论", "关注", "已关注", "+关注", "+ 关注",
        "留下你的精彩回复", "返回", "发布", "更多", "举报", "回复", "全部评论", "热门评论"
    )
    private val PURE_TIME_OR_COUNT_REGEX = Regex("""^(\d+[万kKwW+]?|\d{1,2}[:/-]\d{1,2}|\d+分钟前|\d+小时前|\d+天前|刚刚|昨天.*)$""")

    fun findMatchingNodes(roots: List<UiNode>, rule: SelectorRule): List<MatchedNode> {
        val allNodes = flatten(roots)
        val candidates = if (rule.clickableOnly) allNodes.filter { it.clickable } else allNodes

        if (rule.resourceId.isNotBlank()) {
            val hits = candidates.filter { it.resourceId == rule.resourceId }
            if (hits.isNotEmpty()) {
                return hits.map { MatchedNode(rule.name, "resource_id", it) }
            }
        }

        if (rule.description.isNotBlank()) {
            val hits = candidates.filter { it.contentDesc == rule.description }
            if (hits.isNotEmpty()) {
                return hits.map { MatchedNode(rule.name, "description", it) }
            }
        }

        if (rule.text.isNotBlank()) {
            val hits = candidates.filter { it.text == rule.text }
            if (hits.isNotEmpty()) {
                return hits.map { MatchedNode(rule.name, "text", it) }
            }
        }

        if (rule.textRegex.isNotBlank()) {
            val regex = runCatching { Regex(rule.textRegex) }.getOrNull()
            if (regex != null) {
                val hits = candidates.filter { node ->
                    (node.text.isNotEmpty() && regex.containsMatchIn(node.text)) ||
                        (node.contentDesc.isNotEmpty() && regex.containsMatchIn(node.contentDesc))
                }
                if (hits.isNotEmpty()) {
                    return hits.map { MatchedNode(rule.name, "text_regex", it) }
                }
            }
        }

        if (rule.xpath.isNotBlank()) {
            val hits = matchByLazyXpath(roots, rule)
            if (hits.isNotEmpty()) {
                return hits.map { MatchedNode(rule.name, "xpath", it) }
            }
        }

        return emptyList()
    }

    fun matchRule(roots: List<UiNode>, rule: SelectorRule): MatchedNode? {
        val hits = findMatchingNodes(roots, rule)
        if (hits.isEmpty()) return null
        return hits.getOrNull(rule.index)
    }

    fun matchRules(roots: List<UiNode>, rules: List<SelectorRule>): List<MatchedNode> {
        return rules.mapNotNull { matchRule(roots, it) }
    }

    fun extractForegroundPackage(roots: List<UiNode>): String {
        val counts = linkedMapOf<String, Int>()
        for (node in flatten(roots)) {
            val pkg = node.packageName.trim()
            if (pkg.isEmpty() || pkg == SYSTEM_UI_PACKAGE) continue
            counts[pkg] = (counts[pkg] ?: 0) + 1
        }
        return counts.maxByOrNull { it.value }?.key ?: ""
    }

    fun extractCardFingerprint(roots: List<UiNode>, resourceId: String, bounds: NodeBounds): String {
        val cardNode = flatten(roots).firstOrNull { node ->
            (resourceId.isBlank() || node.resourceId == resourceId) && node.bounds == bounds
        } ?: return ""

        val snippets = linkedSetOf<String>()
        for (descendant in flatten(listOf(cardNode))) {
            listOf(descendant.text.trim(), descendant.contentDesc.trim()).forEach { piece ->
                if (piece.length >= 2 && piece !in IGNORED_FINGERPRINT_TEXTS) {
                    snippets += piece
                }
            }
        }
        return snippets.take(3).joinToString(" | ")
    }

    fun extractPostTitle(roots: List<UiNode>): String {
        val candidates = flatten(roots).mapNotNull { node ->
            if (node.packageName == SYSTEM_UI_PACKAGE) return@mapNotNull null
            val raw = node.text.trim().ifEmpty { node.contentDesc.trim() }
            if (raw.length !in 4..60) return@mapNotNull null
            if (raw in IGNORED_POST_TITLE_TEXTS) return@mapNotNull null
            if (PURE_TIME_OR_COUNT_REGEX.matches(raw)) return@mapNotNull null
            node to raw
        }
        if (candidates.isEmpty()) return ""
        val preferred = candidates.filter { (node, _) ->
            node.className.endsWith("TextView") || node.className.isBlank()
        }.ifEmpty { candidates }

        // Prefer the topmost substantial article title (above comments section) rather than long lower comments.
        val upperSubstantial = preferred.filter { (node, text) ->
            text.length >= 8 && node.bounds.top in 1..1450
        }
        if (upperSubstantial.isNotEmpty()) {
            return upperSubstantial.minWithOrNull(
                compareBy<Pair<UiNode, String>> { it.first.bounds.top }
                    .thenByDescending { it.second.length.coerceAtMost(40) }
            )?.second ?: ""
        }

        return preferred.maxByOrNull { (node, text) ->
            val upperBonus = if (node.bounds.top in 1..1450) 40 else 0
            text.length.coerceAtMost(40) + upperBonus
        }?.second ?: ""
    }

    fun extractFeedCardTitle(cardFingerprint: String): String {
        if (cardFingerprint.isBlank()) return ""
        return cardFingerprint.split('|')
            .map { it.trim() }
            .filter { it.length >= 6 && !it.endsWith("同学") && !it.endsWith("官方") }
            .maxByOrNull { it.length }
            .orEmpty()
    }

    /**
     * Lynk & Co v4.3.3+ white-UI post detail bottom bar replaced the iconfont "\ue61b" with a PNG Image
     * aligned on the same horizontal row as "留下你的精彩回复" ([收藏] [点赞] [分享]).
     * Locates the rightmost share icon on that row dynamically across any screen resolution.
     */
    fun findPostBottomShareButton(
        roots: List<UiNode>,
        screenW: Int,
        screenH: Int
    ): MatchedNode? {
        if (screenW <= 0 || screenH <= 0) return null
        val allNodes = flatten(roots).filter { it.packageName != SYSTEM_UI_PACKAGE }
        val minBarY = (screenH * 0.72).toInt()
        val replyAnchor = allNodes.firstOrNull { node ->
            val label = node.text.trim().ifEmpty { node.contentDesc.trim() }
            label.contains("留下你的精彩回复") && node.bounds.centerY >= minBarY
        } ?: return null

        val barY = replyAnchor.bounds.centerY
        val yTolerance = (screenH * 0.045).toInt().coerceAtLeast(80)
        val rowRightCandidates = allNodes.filter { node ->
            val b = node.bounds
            b.left > replyAnchor.bounds.right &&
                kotlin.math.abs(b.centerY - barY) <= yTolerance &&
                b.width in 20..(screenW / 3) &&
                b.height in 20..220
        }
        if (rowRightCandidates.isEmpty()) return null

        val imageIcons = rowRightCandidates.filter { node ->
            (node.className.endsWith("Image") || node.className.endsWith("ImageView")) &&
                node.bounds.centerX >= (screenW * 0.68).toInt()
        }
        val chosen = imageIcons.maxByOrNull { it.bounds.centerX }
            ?: rowRightCandidates
                .filter { it.bounds.centerX >= (screenW * 0.72).toInt() }
                .maxByOrNull { it.bounds.centerX }
            ?: return null

        return MatchedNode(
            ruleName = "post_bottom_bar_share_v433",
            matchedBy = "bottom_bar_relative",
            node = chosen
        )
    }

    fun serializeToXml(roots: List<UiNode>): String {
        val sb = StringBuilder(2048)
        sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
        sb.append("<hierarchy rotation=\"0\">\n")
        val counter = intArrayOf(0)
        roots.forEachIndexed { idx, root ->
            appendXmlNode(sb, root, idx, 1, counter, includeInternalId = false)
        }
        sb.append("</hierarchy>\n")
        return sb.toString()
    }

    private fun matchByLazyXpath(roots: List<UiNode>, rule: SelectorRule): List<UiNode> {
        val indexedNodes = mutableListOf<UiNode>()
        val sb = StringBuilder(2048)
        sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<hierarchy rotation=\"0\">\n")
        val counter = intArrayOf(0)
        roots.forEachIndexed { idx, root ->
            appendXmlNode(sb, root, idx, 1, counter, includeInternalId = true, collectInto = indexedNodes)
        }
        sb.append("</hierarchy>\n")

        return runCatching {
            val dbf = DocumentBuilderFactory.newInstance().apply {
                runCatching { setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
                runCatching { setFeature("http://xml.org/sax/features/external-general-entities", false) }
                runCatching { setFeature("http://xml.org/sax/features/external-parameter-entities", false) }
                isExpandEntityReferences = false
            }
            val doc = dbf.newDocumentBuilder().parse(InputSource(StringReader(sb.toString())))
            val xpath = XPathFactory.newInstance().newXPath()
            val nodeList = xpath.evaluate(rule.xpath, doc, XPathConstants.NODESET) as? NodeList
                ?: return@runCatching emptyList()
            val matched = mutableListOf<UiNode>()
            for (i in 0 until nodeList.length) {
                val elem = nodeList.item(i) as? Element ?: continue
                val idAttr = elem.getAttribute("lky-idx").toIntOrNull() ?: continue
                val uiNode = indexedNodes.getOrNull(idAttr) ?: continue
                if (!rule.clickableOnly || uiNode.clickable) {
                    matched += uiNode
                }
            }
            matched
        }.getOrElse { emptyList() }
    }

    private fun appendXmlNode(
        sb: StringBuilder,
        node: UiNode,
        siblingIndex: Int,
        depth: Int,
        counter: IntArray,
        includeInternalId: Boolean,
        collectInto: MutableList<UiNode>? = null
    ) {
        val indent = "  ".repeat(depth)
        val internalIdx = counter[0]++
        collectInto?.add(node)
        sb.append(indent).append("<node index=\"").append(siblingIndex).append('"')
        if (includeInternalId) {
            sb.append(" lky-idx=\"").append(internalIdx).append('"')
        }
        sb.append(" text=\"").append(escapeXml(node.text)).append('"')
        sb.append(" resource-id=\"").append(escapeXml(node.resourceId)).append('"')
        sb.append(" class=\"").append(escapeXml(node.className)).append('"')
        sb.append(" package=\"").append(escapeXml(node.packageName)).append('"')
        sb.append(" content-desc=\"").append(escapeXml(node.contentDesc)).append('"')
        sb.append(" clickable=\"").append(node.clickable).append('"')
        sb.append(" enabled=\"").append(node.enabled).append('"')
        sb.append(" bounds=\"").append(node.bounds.toBoundsString()).append('"')
        if (node.children.isEmpty()) {
            sb.append(" />\n")
        } else {
            sb.append(">\n")
            node.children.forEachIndexed { childIdx, child ->
                appendXmlNode(sb, child, childIdx, depth + 1, counter, includeInternalId, collectInto)
            }
            sb.append(indent).append("</node>\n")
        }
    }

    private fun escapeXml(input: String): String {
        if (input.isEmpty()) return ""
        val out = StringBuilder(input.length + 8)
        for (ch in input) {
            when (ch) {
                '&' -> out.append("&amp;")
                '<' -> out.append("&lt;")
                '>' -> out.append("&gt;")
                '"' -> out.append("&quot;")
                '\'' -> out.append("&apos;")
                else -> if (ch.code >= 0x20 || ch == '\t' || ch == '\n' || ch == '\r') out.append(ch)
            }
        }
        return out.toString()
    }

    private fun flatten(roots: List<UiNode>): List<UiNode> {
        val out = mutableListOf<UiNode>()
        fun visit(node: UiNode) {
            out += node
            node.children.forEach(::visit)
        }
        roots.forEach(::visit)
        return out
    }
}
