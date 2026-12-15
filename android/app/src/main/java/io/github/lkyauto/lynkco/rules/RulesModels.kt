package io.github.lkyauto.lynkco.rules

data class NodeBounds(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int
) {
    val width: Int get() = (right - left).coerceAtLeast(0)
    val height: Int get() = (bottom - top).coerceAtLeast(0)
    val centerX: Int get() = (left + right) / 2
    val centerY: Int get() = (top + bottom) / 2

    fun toBoundsString(): String = "[$left,$top][$right,$bottom]"

    companion object {
        private val BOUNDS_REGEX = Regex("""\[(-?\d+),(-?\d+)]\[(-?\d+),(-?\d+)]""")

        fun parse(raw: String): NodeBounds? {
            val match = BOUNDS_REGEX.find(raw.trim()) ?: return null
            return NodeBounds(
                left = match.groupValues[1].toInt(),
                top = match.groupValues[2].toInt(),
                right = match.groupValues[3].toInt(),
                bottom = match.groupValues[4].toInt()
            )
        }
    }
}

data class UiNode(
    val resourceId: String = "",
    val text: String = "",
    val contentDesc: String = "",
    val className: String = "",
    val packageName: String = "",
    val clickable: Boolean = false,
    val enabled: Boolean = true,
    val visibleToUser: Boolean = true,
    val bounds: NodeBounds = NodeBounds(0, 0, 0, 0),
    val children: List<UiNode> = emptyList()
)

data class SelectorRule(
    val name: String,
    val resourceId: String = "",
    val description: String = "",
    val text: String = "",
    val textRegex: String = "",
    val xpath: String = "",
    val clickableOnly: Boolean = false,
    val index: Int = 0,
    val requiredPackage: String = "",
    val waitBeforeSec: Double = 0.0,
    val waitAfterSec: Double = 0.0,
    val fallbackAction: String = ""
)

data class PopupRule(
    val selector: SelectorRule,
    val category: String = "generic",
    val enabled: Boolean = true,
    val allowedPackages: List<String> = emptyList(),
    val excludeIfPresent: List<SelectorRule> = emptyList()
)

data class RulesDocument(
    val schemaVersion: Int,
    val description: String,
    val appPackage: String,
    val popupExcludeMarkers: List<SelectorRule>,
    val popupDismissRules: List<PopupRule>,
    val pages: Map<String, List<SelectorRule>>,
    val steps: Map<String, List<SelectorRule>>
)

data class ParsedRulesResult(
    val document: RulesDocument,
    val warnings: List<String>
)

data class MatchedNode(
    val ruleName: String,
    val matchedBy: String,
    val node: UiNode
)
