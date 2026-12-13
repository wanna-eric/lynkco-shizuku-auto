package io.github.lkyauto.lynkco.rules

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull

object RulesParser {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = false
    }

    private const val WECHAT_PACKAGE = "com.tencent.mm"

    fun parse(jsonText: String): ParsedRulesResult {
        val rootElement = try {
            json.parseToJsonElement(jsonText)
        } catch (e: Exception) {
            throw IllegalArgumentException("规则 JSON 解析失败: ${e.message}", e)
        }
        val root = rootElement as? JsonObject
            ?: throw IllegalArgumentException("规则文件根节点必须是 JSON 对象")

        val warnings = mutableListOf<String>()
        val schemaVersion = root.intValue("schema_version") ?: 1
        val description = root.stringValue("description")
        val appPackage = root.stringValue("app_package").ifBlank { "com.lynkco.customer" }

        val popupExcludeMarkers = root.arrayValue("popup_exclude_markers")
            .mapIndexedNotNull { idx, elem ->
                (elem as? JsonObject)?.let { parseSelectorRule(it, "popup_exclude_$idx") }
            }

        val popupDismissRules = mutableListOf<PopupRule>()
        val modernPopups = root.arrayValue("popup_dismiss_rules")
        val legacyPopups = root.arrayValue("popups")
        val rawPopups = if (modernPopups.isNotEmpty()) modernPopups else legacyPopups
        rawPopups.forEachIndexed { idx, elem ->
            val obj = elem as? JsonObject ?: return@forEachIndexed
            val selector = parseSelectorRule(obj, "popup_$idx")
            if (isDisallowedWeChatRatioRule(selector)) {
                warnings += "已忽略弹窗规则 '${selector.name}'（禁止微信/ratio_tap 硬编码坐标）"
                return@forEachIndexed
            }
            val category = obj.stringValue("category").ifBlank { "generic" }
            val enabled = obj.boolValue("enabled") ?: true
            val allowedPackages = obj.arrayValue("allowed_packages")
                .mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim() }
                .filter { it.isNotEmpty() }
            val excludeIfPresent = obj.arrayValue("exclude_if_present")
                .mapIndexedNotNull { subIdx, subElem ->
                    (subElem as? JsonObject)?.let { parseSelectorRule(it, "${selector.name}_excl_$subIdx") }
                }
            popupDismissRules += PopupRule(
                selector = selector,
                category = category,
                enabled = enabled,
                allowedPackages = allowedPackages,
                excludeIfPresent = excludeIfPresent
            )
        }

        val pages = mutableMapOf<String, List<SelectorRule>>()
        val pagesObj = root["pages"] as? JsonObject
        pagesObj?.forEach { (pageName, pageVal) ->
            val markersArr = when (pageVal) {
                is JsonObject -> pageVal.arrayValue("markers")
                is JsonArray -> pageVal
                else -> JsonArray(emptyList())
            }
            pages[pageName] = markersArr.mapIndexedNotNull { idx, elem ->
                (elem as? JsonObject)?.let { parseSelectorRule(it, "${pageName}_marker_$idx") }
            }
        }

        val steps = mutableMapOf<String, List<SelectorRule>>()
        val stepsObj = root["steps"] as? JsonObject
        stepsObj?.forEach { (stepGroup, groupVal) ->
            val arr = groupVal as? JsonArray ?: return@forEach
            val parsedList = mutableListOf<SelectorRule>()
            arr.forEachIndexed { idx, elem ->
                val obj = elem as? JsonObject ?: return@forEachIndexed
                val rule = parseSelectorRule(obj, "${stepGroup}_$idx")
                if (isDisallowedWeChatRatioRule(rule)) {
                    warnings += "已自动剥离步骤 '$stepGroup.${rule.name}'（com.tencent.mm / ratio_tap 硬编码坐标，改由微信 OCR + 本机标定引擎接管）"
                } else {
                    parsedList += rule
                }
            }
            steps[stepGroup] = parsedList
        }

        return ParsedRulesResult(
            document = RulesDocument(
                schemaVersion = schemaVersion,
                description = description,
                appPackage = appPackage,
                popupExcludeMarkers = popupExcludeMarkers,
                popupDismissRules = popupDismissRules,
                pages = pages,
                steps = steps
            ),
            warnings = warnings
        )
    }

    private fun isDisallowedWeChatRatioRule(rule: SelectorRule): Boolean {
        return rule.requiredPackage.equals(WECHAT_PACKAGE, ignoreCase = true) ||
            rule.fallbackAction.equals("ratio_tap", ignoreCase = true)
    }

    private fun parseSelectorRule(obj: JsonObject, fallbackName: String): SelectorRule {
        val name = obj.stringValue("name").ifBlank { fallbackName }
        return SelectorRule(
            name = name,
            resourceId = obj.stringValue("resource_id"),
            description = obj.stringValue("description"),
            text = obj.stringValue("text"),
            textRegex = obj.stringValue("text_regex"),
            xpath = obj.stringValue("xpath"),
            clickableOnly = obj.boolValue("clickable_only") ?: false,
            index = (obj.intValue("index") ?: 0).coerceAtLeast(0),
            requiredPackage = obj.stringValue("required_package"),
            waitBeforeSec = (obj.doubleValue("wait_before_sec") ?: 0.0).coerceAtLeast(0.0),
            waitAfterSec = (obj.doubleValue("wait_after_sec") ?: 0.0).coerceAtLeast(0.0),
            fallbackAction = obj.stringValue("fallback_action")
        )
    }

    private fun JsonObject.stringValue(key: String): String =
        (this[key] as? JsonPrimitive)?.contentOrNull?.trim() ?: ""

    private fun JsonObject.boolValue(key: String): Boolean? =
        (this[key] as? JsonPrimitive)?.booleanOrNull

    private fun JsonObject.intValue(key: String): Int? =
        (this[key] as? JsonPrimitive)?.intOrNull

    private fun JsonObject.doubleValue(key: String): Double? =
        (this[key] as? JsonPrimitive)?.doubleOrNull

    private fun JsonObject.arrayValue(key: String): List<JsonElement> =
        (this[key] as? JsonArray)?.toList() ?: emptyList()
}
