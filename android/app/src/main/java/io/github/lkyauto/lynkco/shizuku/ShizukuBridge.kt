package io.github.lkyauto.lynkco.shizuku

import android.content.ComponentName
import android.content.Context
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import android.os.ParcelFileDescriptor
import io.github.lkyauto.lynkco.BuildConfig
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import rikka.shizuku.Shizuku
import java.io.ByteArrayOutputStream

class ShizukuBridge(
    private val context: Context
) : PrivilegedShell {

    private val bindMutex = Mutex()
    @Volatile
    private var remoteService: IShellUserService? = null
    private var activeConnection: ServiceConnection? = null

    private val userServiceArgs: Shizuku.UserServiceArgs by lazy {
        Shizuku.UserServiceArgs(ComponentName(context.packageName, ShellUserService::class.java.name))
            .daemon(false)
            .processNameSuffix("shell_service")
            .debuggable(BuildConfig.DEBUG)
            .version(BuildConfig.VERSION_CODE)
    }

    fun isShizukuInstalled(): Boolean {
        return runCatching {
            context.packageManager.getPackageInfo(SHIZUKU_PACKAGE, 0)
            true
        }.getOrDefault(false)
    }

    fun isBinderAlive(): Boolean = runCatching { Shizuku.pingBinder() }.getOrDefault(false)

    fun hasShizukuPermission(): Boolean {
        if (!isBinderAlive()) return false
        return runCatching {
            Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
        }.getOrDefault(false)
    }

    override fun isShizukuAliveAndAuthorized(): Boolean = isBinderAlive() && hasShizukuPermission()

    fun requestPermission(requestCode: Int = SHIZUKU_PERMISSION_REQUEST_CODE) {
        if (isBinderAlive() && !hasShizukuPermission()) {
            Shizuku.requestPermission(requestCode)
        }
    }

    suspend fun ensureConnected(timeoutMs: Long = 8_000L): IShellUserService {
        val current = remoteService
        if (current != null && current.asBinder().isBinderAlive) {
            return current
        }
        return bindMutex.withLock {
            val again = remoteService
            if (again != null && again.asBinder().isBinderAlive) {
                return@withLock again
            }
            check(isShizukuAliveAndAuthorized()) {
                "Shizuku 未运行或未授权，请打开 Shizuku 激活并授予权限"
            }
            val deferred = CompletableDeferred<IShellUserService>()
            val conn = object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                    val svc = IShellUserService.Stub.asInterface(binder)
                    remoteService = svc
                    if (svc != null && !deferred.isCompleted) {
                        deferred.complete(svc)
                    }
                }

                override fun onServiceDisconnected(name: ComponentName?) {
                    remoteService = null
                }
            }
            activeConnection = conn
            withContext(Dispatchers.Main) {
                Shizuku.bindUserService(userServiceArgs, conn)
            }
            withTimeout(timeoutMs) {
                deferred.await()
            }
        }
    }

    fun unbind() {
        val conn = activeConnection ?: return
        activeConnection = null
        remoteService = null
        runCatching {
            Shizuku.unbindUserService(userServiceArgs, conn, true)
        }
    }

    override suspend fun exec(cmd: String, timeoutMs: Long): ShellExecResult {
        return withContext(Dispatchers.IO) {
            val svc = ensureConnected()
            val raw = svc.exec(cmd, timeoutMs)
            val exitCode = raw.getOrNull(0)?.toIntOrNull() ?: 1
            val stdout = raw.getOrNull(1).orEmpty()
            val stderr = raw.getOrNull(2).orEmpty()
            ShellExecResult(exitCode = exitCode, stdout = stdout, stderr = stderr)
        }
    }

    override suspend fun captureScreenPng(): ByteArray? {
        return withContext(Dispatchers.IO) {
            val svc = ensureConnected()
            val pipe = ParcelFileDescriptor.createPipe()
            val readEnd = pipe[0]
            val writeEnd = pipe[1]
            val output = ByteArrayOutputStream(256 * 1024)
            val readerThread = Thread {
                ParcelFileDescriptor.AutoCloseInputStream(readEnd).use { input ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        output.write(buffer, 0, n)
                    }
                }
            }.apply { start() }

            val ok = try {
                svc.captureScreenToPipe(writeEnd)
            } finally {
                runCatching { writeEnd.close() }
            }
            readerThread.join(12_000L)
            val bytes = output.toByteArray()
            if (!ok || bytes.size < 8) return@withContext null
            // Validate PNG signature: 89 50 4E 47
            val isPng = bytes[0] == 0x89.toByte() &&
                bytes[1] == 0x50.toByte() &&
                bytes[2] == 0x4E.toByte() &&
                bytes[3] == 0x47.toByte()
            if (isPng) bytes else null
        }
    }

    override suspend fun getScreenSize(): Pair<Int, Int> {
        return withContext(Dispatchers.IO) {
            val svc = ensureConnected()
            val size = svc.getScreenSize()
            val w = size.getOrNull(0) ?: 0
            val h = size.getOrNull(1) ?: 0
            w to h
        }
    }

    suspend fun probeCapabilities(manualA11yConnected: Boolean): ShizukuCapabilityProbe {
        val running = isBinderAlive()
        if (!running) {
            return ShizukuCapabilityProbe(
                shizukuRunning = false,
                permissionGranted = false,
                canWriteSecureSettings = false,
                canInjectInput = false,
                manualA11yConnected = manualA11yConnected,
                detail = "Shizuku 服务未运行，请先在 Shizuku 中通过无线调试启动"
            )
        }
        val granted = hasShizukuPermission()
        if (!granted) {
            return ShizukuCapabilityProbe(
                shizukuRunning = true,
                permissionGranted = false,
                canWriteSecureSettings = false,
                canInjectInput = false,
                manualA11yConnected = manualA11yConnected,
                detail = "Shizuku 已运行，请点击授权按钮允许本应用使用 Shizuku"
            )
        }
        return try {
            val appopsRes = exec("cmd appops set ${context.packageName} ACCESS_RESTRICTED_SETTINGS allow", 5_000L)
            val readRes = exec("settings get secure enabled_accessibility_services", 5_000L)
            val canWriteSecure = readRes.isSuccess &&
                !appopsRes.combinedOutput.contains("SecurityException", ignoreCase = true)

            // KEYCODE_UNKNOWN (0) checks INJECT_EVENTS permission without affecting UI
            val inputProbe = exec("input keyevent 0", 5_000L)
            val canInjectInput = inputProbe.isSuccess &&
                !inputProbe.combinedOutput.contains("SecurityException", ignoreCase = true) &&
                !inputProbe.combinedOutput.contains("INJECT_EVENTS", ignoreCase = true)

            val modeDesc = when {
                canWriteSecure && canInjectInput -> "Shizuku 完整模式就绪（支持自动临时无障碍与锁屏/点击注入）"
                manualA11yConnected -> "Shizuku + 手动无障碍手势降级模式就绪（当前 ROM 限制 shell 注入，应用内将使用无障碍手势）"
                else -> "当前 ROM 限制了 Shizuku 写入安全设置或模拟点击：请开启品牌「USB 调试（安全设置）」，或在系统设置中手动开启本应用无障碍服务作为兜底"
            }
            ShizukuCapabilityProbe(
                shizukuRunning = true,
                permissionGranted = true,
                canWriteSecureSettings = canWriteSecure,
                canInjectInput = canInjectInput,
                manualA11yConnected = manualA11yConnected,
                detail = modeDesc
            )
        } catch (e: Exception) {
            ShizukuCapabilityProbe(
                shizukuRunning = true,
                permissionGranted = true,
                canWriteSecureSettings = false,
                canInjectInput = false,
                manualA11yConnected = manualA11yConnected,
                detail = "Shizuku 探测失败: ${e.message}"
            )
        }
    }

    companion object {
        const val SHIZUKU_PACKAGE = "moe.shizuku.privileged.api"
        const val SHIZUKU_PERMISSION_REQUEST_CODE = 10042
    }
}
