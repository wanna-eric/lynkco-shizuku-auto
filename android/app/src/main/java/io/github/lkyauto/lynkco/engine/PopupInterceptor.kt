package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.rules.RulesDocument
import io.github.lkyauto.lynkco.rules.SelectorEngine
import io.github.lkyauto.lynkco.rules.UiNode
import io.github.lkyauto.lynkco.state.SecretMasker
import java.io.File

class PopupInterceptor(
    private val device: DeviceController,
    private val rulesDoc: RulesDocument,
    private val maxDismiss: Int = 5,
    private val delayFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) }
) {
    suspend fun intercept(
        runDir: File,
        stage: String,
        currentRoots: List<UiNode>? = null,
        log: (String) -> Unit = {}
    ): Int {
        var dismissed = 0
        var roots = currentRoots

        for (round in 0 until maxDismiss.coerceAtLeast(0)) {
            val activeRoots = roots ?: device.dumpRoots()
            roots = null
            if (activeRoots.isEmpty()) break

            // Global immunity whitelist: never dismiss anything on protected pages (share sheet, sign page, etc.)
            if (rulesDoc.popupExcludeMarkers.any { SelectorEngine.matchRule(activeRoots, it) != null }) {
                break
            }

            val fgPkg = SelectorEngine.extractForegroundPackage(activeRoots)
            var dismissedThisRound = false

            for (popup in rulesDoc.popupDismissRules) {
                if (!popup.enabled) continue
                if (popup.allowedPackages.isNotEmpty() && fgPkg.isNotEmpty() && fgPkg !in popup.allowedPackages) {
                    continue
                }
                if (popup.excludeIfPresent.any { SelectorEngine.matchRule(activeRoots, it) != null }) {
                    continue
                }
                val hit = SelectorEngine.matchRule(activeRoots, popup.selector) ?: continue
                log("[$stage] 清障弹窗命中 ${popup.selector.name} (${hit.matchedBy}) -> 点击 (${hit.node.bounds.centerX}, ${hit.node.bounds.centerY})")
                device.tap(hit.node.bounds.centerX, hit.node.bounds.centerY)
                dismissed++
                dismissedThisRound = true
                val waitMs = (popup.selector.waitAfterSec * 1000.0).toLong().coerceAtLeast(400L)
                delayFn(waitMs)
                break
            }

            if (!dismissedThisRound) break
        }
        return dismissed
    }

    suspend fun dumpUnknownBlocker(
        runDir: File,
        stage: String,
        stepName: String
    ): Pair<String?, String?> {
        runDir.mkdirs()
        val safeTag = "${stage}_${stepName}".replace(Regex("""[^a-zA-Z0-9_-]"""), "_").take(48)
        val ts = System.currentTimeMillis()
        var xmlName: String? = null
        var pngName: String? = null

        runCatching {
            val roots = device.dumpRoots()
            val xml = SecretMasker.redact(SelectorEngine.serializeToXml(roots))
            val name = "${safeTag}_${ts}.xml"
            File(runDir, name).writeText(xml, Charsets.UTF_8)
            xmlName = name
        }
        runCatching {
            val png = device.captureScreenPng()
            if (png != null && png.isNotEmpty()) {
                val name = "${safeTag}_${ts}.png"
                File(runDir, name).writeBytes(png)
                pngName = name
            }
        }
        return xmlName to pngName
    }
}
