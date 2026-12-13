package io.github.lkyauto.lynkco.shizuku

import android.content.Context
import android.os.ParcelFileDescriptor
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

class ShellUserService() : IShellUserService.Stub() {

    @Suppress("unused")
    constructor(@Suppress("UNUSED_PARAMETER") context: Context) : this()

    override fun destroy() {
        exitProcess(0)
    }

    override fun exec(cmd: String?, timeoutMs: Long): Array<String> {
        val command = cmd?.trim().orEmpty()
        if (command.isEmpty()) {
            return arrayOf("1", "", "empty command")
        }
        val effectiveTimeout = timeoutMs.coerceIn(1_000L, 60_000L)
        return try {
            val process = ProcessBuilder("sh", "-c", command).start()
            val outBuf = ByteArrayOutputStream()
            val errBuf = ByteArrayOutputStream()

            val outThread = Thread {
                runCatching { process.inputStream.copyTo(outBuf) }
            }.apply { start() }
            val errThread = Thread {
                runCatching { process.errorStream.copyTo(errBuf) }
            }.apply { start() }

            val finished = process.waitFor(effectiveTimeout, TimeUnit.MILLISECONDS)
            if (!finished) {
                process.destroyForcibly()
                outThread.join(500)
                errThread.join(500)
                return arrayOf(
                    "124",
                    outBuf.toString(Charsets.UTF_8.name()),
                    "command timed out after ${effectiveTimeout}ms"
                )
            }
            outThread.join(1_000)
            errThread.join(1_000)
            arrayOf(
                process.exitValue().toString(),
                outBuf.toString(Charsets.UTF_8.name()),
                errBuf.toString(Charsets.UTF_8.name())
            )
        } catch (e: Throwable) {
            arrayOf("1", "", e.message ?: e.toString())
        }
    }

    override fun captureScreenToPipe(writeEnd: ParcelFileDescriptor?): Boolean {
        if (writeEnd == null) return false
        var process: Process? = null
        return try {
            ParcelFileDescriptor.AutoCloseOutputStream(writeEnd).use { output ->
                process = ProcessBuilder("screencap", "-p").start()
                val errThread = Thread {
                    runCatching { process?.errorStream?.readBytes() }
                }.apply { start() }

                val buffer = ByteArray(16 * 1024)
                val input = process!!.inputStream
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    output.write(buffer, 0, read)
                }
                output.flush()
                val ok = process!!.waitFor(12_000L, TimeUnit.MILLISECONDS)
                errThread.join(500)
                if (!ok) {
                    process?.destroyForcibly()
                    false
                } else {
                    process!!.exitValue() == 0
                }
            }
        } catch (_: Throwable) {
            process?.destroyForcibly()
            false
        }
    }

    override fun getScreenSize(): IntArray {
        val result = exec("wm size", 5_000L)
        val out = result.getOrNull(1).orEmpty()
        val overrideMatch = OVERRIDE_SIZE_REGEX.find(out)
        val physicalMatch = PHYSICAL_SIZE_REGEX.find(out)
        val match = overrideMatch ?: physicalMatch
        return if (match != null) {
            intArrayOf(match.groupValues[1].toInt(), match.groupValues[2].toInt())
        } else {
            intArrayOf(0, 0)
        }
    }

    companion object {
        private val OVERRIDE_SIZE_REGEX = Regex("""Override size:\s*(\d+)x(\d+)""")
        private val PHYSICAL_SIZE_REGEX = Regex("""Physical size:\s*(\d+)x(\d+)""")
    }
}
