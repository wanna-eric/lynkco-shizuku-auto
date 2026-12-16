package io.github.lkyauto.lynkco.engine

import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.RunRecord

class ExecutionDispatcher(
    private val configStore: EncryptedConfigStore,
    private val runShizuku: suspend (WorkflowRunOptions, (String) -> Unit) -> RunRecord,
    private val runProtocol: suspend (WorkflowRunOptions, (String) -> Unit) -> RunRecord
) {
    suspend fun run(
        options: WorkflowRunOptions = WorkflowRunOptions(),
        onStageProgress: (String) -> Unit = {}
    ): RunRecord {
        val mode = configStore.load().executionMode
        return when (mode) {
            ExecutionMode.SHIZUKU_UI -> runShizuku(options, onStageProgress)
            ExecutionMode.PROTOCOL_API -> runProtocol(options, onStageProgress)
        }
    }
}
