package io.github.lkyauto.lynkco.state

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@Serializable
data class RunRecord(
    val runId: String,
    val startedAtIso: String,
    val status: String,
    val engineMode: String = ExecutionMode.SHIZUKU_UI.name,
    val stateHistory: List<String> = emptyList(),
    val signStatus: String = "",
    val signDetail: String = "",
    val shareStatus: String = "",
    val shareDetail: String = "",
    val popupsDismissed: Int = 0,
    val coPoints: String = "",
    val energy: String = "",
    val error: String = "",
    val logLines: List<String> = emptyList(),
    val screenshotFiles: List<String> = emptyList(),
    val xmlFiles: List<String> = emptyList()
)

class RunArchiveStore(
    private val rootDir: File,
    private val maxRuns: Int = 20,
    private val maxDays: Int = 14
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        prettyPrint = true
    }

    fun createRunDir(runId: String): File {
        val dir = getRunDir(runId)
        dir.mkdirs()
        return dir
    }

    fun getRunDir(runId: String): File = File(rootDir, runId)

    @Synchronized
    fun saveRecord(record: RunRecord) {
        val dir = createRunDir(record.runId)
        val safeRecord = record.copy(
            signDetail = SecretMasker.redact(record.signDetail),
            shareDetail = SecretMasker.redact(record.shareDetail),
            error = SecretMasker.redact(record.error),
            logLines = record.logLines.map { SecretMasker.redact(it) }
        )
        EncryptedConfigStore.atomicWriteText(
            File(dir, RECORD_FILE),
            json.encodeToString(safeRecord)
        )
    }

    @Synchronized
    fun listRecent(): List<RunRecord> {
        if (!rootDir.exists()) return emptyList()
        val dirs = rootDir.listFiles { f -> f.isDirectory } ?: return emptyList()
        return dirs
            .mapNotNull { dir ->
                val recordFile = File(dir, RECORD_FILE)
                if (!recordFile.exists()) return@mapNotNull null
                val record = runCatching {
                    json.decodeFromString<RunRecord>(recordFile.readText(Charsets.UTF_8))
                }.getOrNull() ?: return@mapNotNull null
                dir to record
            }
            .sortedWith(
                compareByDescending<Pair<File, RunRecord>> { it.second.startedAtIso }
                    .thenByDescending { it.first.lastModified() }
                    .thenByDescending { it.second.runId }
            )
            .map { it.second }
    }

    @Synchronized
    fun pruneOldRuns(nowMillis: Long = System.currentTimeMillis()) {
        if (!rootDir.exists()) return
        val dirs = rootDir.listFiles { f -> f.isDirectory } ?: return
        val cutoffMillis = nowMillis - maxDays.toLong() * MILLIS_PER_DAY

        val sorted = dirs.sortedWith(
            compareByDescending<File> { it.lastModified() }
                .thenByDescending { it.name }
        )
        sorted.forEachIndexed { idx, dir ->
            val expired = maxDays > 0 && dir.lastModified() > 0L && dir.lastModified() < cutoffMillis
            val exceedsCount = idx >= maxRuns
            if (expired || exceedsCount) {
                dir.deleteRecursively()
            }
        }
    }

    @Synchronized
    fun clearAll() {
        if (rootDir.exists()) {
            rootDir.listFiles()?.forEach { it.deleteRecursively() }
        }
    }

    @Synchronized
    fun exportDiagnosticZip(runId: String, outZip: File): File {
        val dir = getRunDir(runId)
        require(dir.exists() && dir.isDirectory) { "未找到运行归档目录: $runId" }
        outZip.parentFile?.mkdirs()

        ZipOutputStream(FileOutputStream(outZip)).use { zos ->
            dir.walkTopDown()
                .filter { it.isFile }
                .forEach { file ->
                    val entryName = file.relativeTo(dir).path.replace('\\', '/')
                    zos.putNextEntry(ZipEntry(entryName))
                    if (isTextFile(file.name)) {
                        val redacted = SecretMasker.redact(file.readText(Charsets.UTF_8))
                        zos.write(redacted.toByteArray(Charsets.UTF_8))
                    } else {
                        zos.write(file.readBytes())
                    }
                    zos.closeEntry()
                }
        }
        return outZip
    }

    private fun isTextFile(name: String): Boolean {
        val lower = name.lowercase()
        return lower.endsWith(".json") ||
            lower.endsWith(".xml") ||
            lower.endsWith(".txt") ||
            lower.endsWith(".log")
    }

    companion object {
        private const val RECORD_FILE = "record.json"
        private const val MILLIS_PER_DAY = 24L * 60L * 60L * 1000L
    }
}
