package io.github.lkyauto.lynkco.shizuku

data class ShellExecResult(
    val exitCode: Int,
    val stdout: String,
    val stderr: String
) {
    val isSuccess: Boolean get() = exitCode == 0
    val combinedOutput: String get() = listOf(stdout, stderr).filter { it.isNotBlank() }.joinToString("\n")
}

data class ShizukuCapabilityProbe(
    val shizukuRunning: Boolean,
    val permissionGranted: Boolean,
    val canWriteSecureSettings: Boolean,
    val canInjectInput: Boolean,
    val manualA11yConnected: Boolean,
    val detail: String
)

interface PrivilegedShell {
    suspend fun exec(cmd: String, timeoutMs: Long = 10_000L): ShellExecResult
    suspend fun captureScreenPng(): ByteArray?
    suspend fun getScreenSize(): Pair<Int, Int>
    fun isShizukuAliveAndAuthorized(): Boolean
}
