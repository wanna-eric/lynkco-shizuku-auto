package io.github.lkyauto.lynkco.shizuku

import io.github.lkyauto.lynkco.rules.UiNode
import io.github.lkyauto.lynkco.state.EncryptedConfigStore

interface AccessibilityBackend {
    val isConnected: Boolean
    fun dumpRoots(): List<UiNode>
    suspend fun dispatchTap(x: Int, y: Int): Boolean
    suspend fun dispatchSwipe(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long): Boolean
    fun performBack(): Boolean
}

data class AccessibilitySession(
    val ownedByRun: Boolean,
    val a11yWasEnabledBeforeRun: Boolean
)

class AccessibilityGuard(
    private val shell: PrivilegedShell,
    private val a11y: AccessibilityBackend,
    private val configStore: EncryptedConfigStore,
    private val componentName: String,
    private val delayFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) }
) {
    private val appPackage: String = componentName.substringBefore('/')

    suspend fun acquire(waitTimeoutMs: Long = 5_000L): AccessibilitySession {
        if (a11y.isConnected) {
            return AccessibilitySession(ownedByRun = false, a11yWasEnabledBeforeRun = true)
        }

        // Lift Android 13-17 sideloaded restricted settings lock before toggling accessibility
        shell.exec("cmd appops set $appPackage ACCESS_RESTRICTED_SETTINGS allow", 5_000L)

        val currentServices = readEnabledServices()
        val wasEnabled = readAccessibilityEnabledFlag()
        val updatedList = currentServices.toMutableList()
        if (componentName !in updatedList) {
            updatedList += componentName
        }

        configStore.update {
            it.copy(
                pendingA11yCleanup = true,
                a11yWasEnabledBeforeRun = wasEnabled
            )
        }

        val joined = updatedList.joinToString(":")
        val putServicesRes = shell.exec("settings put secure enabled_accessibility_services '$joined'", 5_000L)
        if (!putServicesRes.isSuccess || putServicesRes.combinedOutput.contains("SecurityException", ignoreCase = true)) {
            configStore.update { it.copy(pendingA11yCleanup = false) }
            throw IllegalStateException(
                "当前 ROM 拦截了 Shizuku 自动开启无障碍服务（${putServicesRes.combinedOutput.ifBlank { "exit=${putServicesRes.exitCode}" }}）。" +
                    "请开启开发者选项中的安全调试开关，或在系统无障碍设置中手动开启本应用服务作为常驻降级兜底。"
            )
        }
        shell.exec("settings put secure accessibility_enabled 1", 5_000L)

        val stepMs = 200L
        var waited = 0L
        while (!a11y.isConnected && waited < waitTimeoutMs) {
            delayFn(stepMs)
            waited += stepMs
        }
        if (!a11y.isConnected) {
            release(AccessibilitySession(ownedByRun = true, a11yWasEnabledBeforeRun = wasEnabled))
            throw IllegalStateException(
                "已通过 Shizuku 写入无障碍配置，但 5 秒内未检测到服务连接。请检查系统受限设置或在系统设置中手动开启本应用无障碍服务。"
            )
        }

        return AccessibilitySession(ownedByRun = true, a11yWasEnabledBeforeRun = wasEnabled)
    }

    suspend fun release(session: AccessibilitySession) {
        if (!session.ownedByRun) {
            return
        }
        restoreWithoutOurComponent(session.a11yWasEnabledBeforeRun)
    }

    suspend fun recoverPendingCleanupIfNeeded() {
        val cfg = configStore.load()
        if (!cfg.pendingA11yCleanup) return
        if (!shell.isShizukuAliveAndAuthorized()) return
        restoreWithoutOurComponent(cfg.a11yWasEnabledBeforeRun)
    }

    private suspend fun restoreWithoutOurComponent(wasEnabledBeforeRun: Boolean) {
        val currentServices = readEnabledServices()
        val remaining = currentServices.filterNot { it == componentName }
        if (remaining.isEmpty()) {
            shell.exec("settings delete secure enabled_accessibility_services", 5_000L)
            if (!wasEnabledBeforeRun) {
                shell.exec("settings put secure accessibility_enabled 0", 5_000L)
            }
        } else {
            val joined = remaining.joinToString(":")
            shell.exec("settings put secure enabled_accessibility_services '$joined'", 5_000L)
            shell.exec("settings put secure accessibility_enabled 1", 5_000L)
        }
        configStore.update {
            it.copy(
                pendingA11yCleanup = false,
                a11yWasEnabledBeforeRun = false
            )
        }
    }

    private suspend fun readEnabledServices(): List<String> {
        val res = shell.exec("settings get secure enabled_accessibility_services", 5_000L)
        val raw = res.stdout.trim()
        if (raw.isEmpty() || raw.equals("null", ignoreCase = true)) {
            return emptyList()
        }
        return raw.split(':')
            .map { it.trim() }
            .filter { it.isNotEmpty() && !it.equals("null", ignoreCase = true) }
            .distinct()
    }

    private suspend fun readAccessibilityEnabledFlag(): Boolean {
        val res = shell.exec("settings get secure accessibility_enabled", 5_000L)
        return res.stdout.trim() == "1"
    }
}
