package io.github.lkyauto.lynkco.a11y

import android.accessibilityservice.AccessibilityService
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo
import io.github.lkyauto.lynkco.rules.NodeBounds
import io.github.lkyauto.lynkco.rules.UiNode

object NodeTreeSnapshotter {
    private const val MAX_DEPTH = 40

    fun snapshot(service: AccessibilityService): List<UiNode> {
        val roots = mutableListOf<UiNode>()
        val windows = runCatching { service.windows }.getOrNull().orEmpty()
        if (windows.isNotEmpty()) {
            for (win in windows) {
                val rootInfo = runCatching { win.root }.getOrNull() ?: continue
                roots += convertNode(rootInfo, 0)
            }
        }
        if (roots.isEmpty()) {
            val activeRoot = runCatching { service.rootInActiveWindow }.getOrNull()
            if (activeRoot != null) {
                roots += convertNode(activeRoot, 0)
            }
        }
        return roots
    }

    private fun convertNode(info: AccessibilityNodeInfo, depth: Int): UiNode {
        val rect = Rect()
        runCatching { info.getBoundsInScreen(rect) }
        val children = if (depth < MAX_DEPTH) {
            val count = runCatching { info.childCount }.getOrDefault(0)
            val list = ArrayList<UiNode>(count)
            for (i in 0 until count) {
                val child = runCatching { info.getChild(i) }.getOrNull() ?: continue
                list += convertNode(child, depth + 1)
            }
            list
        } else {
            emptyList()
        }

        return UiNode(
            resourceId = info.viewIdResourceName?.toString().orEmpty(),
            text = info.text?.toString().orEmpty(),
            contentDesc = info.contentDescription?.toString().orEmpty(),
            className = info.className?.toString().orEmpty(),
            packageName = info.packageName?.toString().orEmpty(),
            clickable = info.isClickable,
            enabled = info.isEnabled,
            visibleToUser = runCatching { info.isVisibleToUser }.getOrDefault(true),
            bounds = NodeBounds(rect.left, rect.top, rect.right, rect.bottom),
            children = children
        )
    }
}
