package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.engine.WorkflowRunOptions
import io.github.lkyauto.lynkco.notify.NotificationDispatcher
import io.github.lkyauto.lynkco.notify.NotifyPriority
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.DailyDoneStore
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.LynkCoClock
import io.github.lkyauto.lynkco.state.RunArchiveStore
import io.github.lkyauto.lynkco.state.RunRecord
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import java.io.IOException
import java.time.LocalDate
import java.time.OffsetDateTime

class ProtocolWorkflowEngine(
    private val configStore: EncryptedConfigStore,
    private val protocolStateStore: ProtocolStateStore,
    private val dailyDoneStore: DailyDoneStore,
    private val runArchiveStore: RunArchiveStore,
    private val notificationDispatcher: NotificationDispatcher,
    private val apiClientFactory: (
        secrets: ResolvedProtocolSecrets,
        deviceId: String,
        token: String,
        retries: Int
    ) -> LynkCoApiClient,
    private val clockDate: () -> LocalDate = { LynkCoClock.today() },
    private val nowIso: () -> String = { OffsetDateTime.now().toString() },
    private val nowMillis: () -> Long = { System.currentTimeMillis() },
    private val delayFn: suspend (Long) -> Unit = { delay(it) },
    private val onStageProgress: (String) -> Unit = {},
    private val executionMutex: Mutex = Mutex()
) {
    private data class AuthSession(
        val token: String,
        val deviceId: String,
        val source: String,
        val hasRefreshToken: Boolean,
        val secrets: ResolvedProtocolSecrets
    )

    suspend fun run(options: WorkflowRunOptions = WorkflowRunOptions()): RunRecord {
        if (!executionMutex.tryLock()) {
            val today = clockDate()
            return RunRecord(
                runId = "busy_${today}_${nowMillis()}",
                startedAtIso = nowIso(),
                status = "busy",
                engineMode = ExecutionMode.PROTOCOL_API.name,
                error = "已有自动化任务正在执行，已跳过并发触发"
            )
        }
        try {
            return runLocked(options)
        } finally {
            executionMutex.unlock()
        }
    }

    suspend fun queryStatusOnly(): ProtocolStatusSnapshot {
        if (!executionMutex.tryLock()) {
            throw IllegalStateException("已有自动化任务正在执行，请稍后再试")
        }
        try {
            val config = configStore.load()
            val secrets = protocolStateStore.resolveSecrets(config)
            if (!secrets.hasRequiredSignSecrets()) {
                throw ProtocolConfigMissingException("未配置签名密钥，请先一键提取或手动粘贴 LYNKCO_APP_SECRETS")
            }
            var session = loadOrRefreshToken(config, secrets, forceRefresh = false) {}
            val client = apiClientFactory(secrets, session.deviceId, session.token, config.protocolRetries)

            val (energyResp, s1) = callReadBaselineWithKickoutProbe(config, session, client, "myEnergy") { it.getMyEnergy() }
            session = s1
            val (dayInfoResp, _) = callReadBaselineWithKickoutProbe(config, session, client, "signDayInfo") { it.getSignDayInfo() }

            if (protocolStateStore.load().authInvalid) {
                protocolStateStore.update { st ->
                    st.copy(authInvalid = false, authInvalidReason = "")
                }
            }

            val continueResp = runCatching { client.getContinueDays() }.getOrNull()
            val growthResp = runCatching { client.getGrowth() }.getOrNull()
            val tasksResp = runCatching { client.getTaskList() }.getOrNull()

            val alreadySigned = extractSignStatus(dayInfoResp) == 1
            val point = extractPoint(energyResp)
            val (level, growth) = extractGrowth(growthResp)
            val continueDays = extractContinueDays(continueResp)
            val tasks = extractTaskSummaries(tasksResp)

            return ProtocolStatusSnapshot(
                tokenSource = session.source,
                alreadySigned = alreadySigned,
                coPoints = point,
                growthLevel = level,
                growthValue = growth,
                continueDays = continueDays,
                tasksSummary = tasks
            )
        } catch (auth: ProtocolAuthExpiredException) {
            val detail = SecretMasker.redact(auth.message ?: "登录态已失效")
            val reason = if (detail.contains("登录态已失效") && detail.contains("顶下线")) {
                detail
            } else {
                "登录态已失效（可能在其他设备或本机领克官方 App 登录被顶下线，或 RefreshToken 已过期），请重新登录或切换为 Shizuku 控屏模式。详情：$detail"
            }
            protocolStateStore.markAuthInvalid(reason, nowIso = nowIso())
            throw auth
        } finally {
            executionMutex.unlock()
        }
    }

    private suspend fun runLocked(options: WorkflowRunOptions): RunRecord {
        val config = configStore.load()
        val effectiveDoShare = !options.signOnlyOverride && config.protocolDoShare
        val today = clockDate()
        val runId = "proto_${today}_${nowMillis()}"
        val startedAt = nowIso()

        val states = mutableListOf<String>()
        val logs = mutableListOf<String>()

        fun enterState(stage: String) {
            states += stage
            logs += "[$stage] 进入阶段"
            onStageProgress(stage)
        }

        fun log(msg: String) {
            logs += SecretMasker.redact(msg)
        }

        enterState("INIT")
        enterState("PRECHECK")

        if (!options.forceRun) {
            val doneCheck = dailyDoneStore.isDoneToday(today, requireShare = effectiveDoShare)
            if (doneCheck.done) {
                log("今日 ($today) 已完成签到任务（runId=${doneCheck.runId}），协议模式零网络跳过")
                val skipped = RunRecord(
                    runId = runId,
                    startedAtIso = startedAt,
                    status = "skipped",
                    engineMode = ExecutionMode.PROTOCOL_API.name,
                    stateHistory = states,
                    signStatus = doneCheck.signStatus,
                    signDetail = "当日防重锁生效，跳过重复执行",
                    shareStatus = doneCheck.shareStatus,
                    shareDetail = "当日防重锁生效，跳过重复执行",
                    logLines = logs
                )
                runArchiveStore.saveRecord(skipped)
                if (config.notifyOnSkip && options.sendNotifications) {
                    notificationDispatcher.dispatch(
                        config = config,
                        title = "领克每日任务已跳过（协议）",
                        body = "今日（$today）任务已完成，无需重复执行。",
                        priority = NotifyPriority.NORMAL
                    )
                }
                return skipped
            }
        }

        var status = "failed"
        var signStatus = ""
        var signDetail = ""
        var shareStatus = if (effectiveDoShare) "" else "skipped"
        var shareDetail = if (effectiveDoShare) "" else "已关闭每日分享或仅签到模式"
        var coPointsDisplay = ""
        var energyDisplay = ""
        var errorMsg = ""
        var isAuthExpired = false
        var notifyBody = ""

        try {
            val secrets = protocolStateStore.resolveSecrets(config)
            if (!secrets.hasRequiredSignSecrets()) {
                throw ProtocolConfigMissingException("未配置签名密钥（nativeAppKey / nativeAppSecret），请先一键获取或手动导入")
            }

            enterState("AUTH_REFRESH")
            var session = loadOrRefreshToken(config, secrets, forceRefresh = false, log = ::log)
            val client = apiClientFactory(secrets, session.deviceId, session.token, config.protocolRetries)

            enterState("FETCH_BASELINE")
            val (energyBeforeResp, s1) = callReadBaselineWithKickoutProbe(config, session, client, "myEnergy") {
                it.getMyEnergy()
            }
            session = s1
            val (dayInfoResp, _) = callReadBaselineWithKickoutProbe(config, session, client, "signDayInfo") {
                it.getSignDayInfo()
            }
            val pointBefore = extractPoint(energyBeforeResp)
            val alreadySigned = extractSignStatus(dayInfoResp) == 1
            log("基线读取完成：Co积分=$pointBefore, alreadySigned=$alreadySigned")

            enterState("DAILY_SIGN")
            var signOk = alreadySigned
            if (alreadySigned) {
                signStatus = "already_signed"
                signDetail = "今日已签到"
                log("今日已签到，跳过签到提交")
            } else {
                val signResp = client.doSign()
                signOk = signResp.successFlag || signResp.codeStr == "200" || signResp.codeStr.equals("success", ignoreCase = true)
                if (signOk) {
                    signStatus = "signed"
                    signDetail = "协议签到成功"
                    log("协议每日签到成功")
                } else {
                    signStatus = "failed"
                    signDetail = SecretMasker.redact(signResp.message.ifBlank { "code=${signResp.codeStr}" })
                    log("协议签到失败：$signDetail")
                }
            }

            val continueResp = runCatching { client.getContinueDays() }.getOrNull()
            val growthBeforeResp = runCatching { client.getGrowth() }.getOrNull()
            val (_, growthBefore) = extractGrowth(growthBeforeResp)
            val continueDays = extractContinueDays(continueResp)

            enterState("POST_SHARE")
            var shareOk = !effectiveDoShare
            if (effectiveDoShare) {
                val shareRes = runCatching { client.doShare() }.getOrElse { err ->
                    ShareTaskResult(
                        ok = false,
                        via = "simple",
                        articleId = "",
                        articleTitle = "",
                        detailMessage = SecretMasker.redact(err.message ?: err.toString())
                    )
                }
                shareOk = shareRes.ok
                shareStatus = if (shareRes.ok) "shared" else "failed"
                shareDetail = shareRes.detailMessage
                log("协议分享结果：ok=${shareRes.ok}, via=${shareRes.via}, detail=${shareRes.detailMessage}")
            }

            enterState("SETTLE_METRICS")
            val delaySec = config.protocolEnergyDelaySec.coerceIn(0, 30)
            if (delaySec > 0 && (!alreadySigned || (effectiveDoShare && shareOk))) {
                delayFn(delaySec * 1_000L)
            }
            val energyAfterResp = runCatching { client.getMyEnergy() }.getOrNull() ?: energyBeforeResp
            val growthAfterResp = runCatching { client.getGrowth() }.getOrNull() ?: growthBeforeResp
            val tasksAfterResp = runCatching { client.getTaskList() }.getOrNull()

            val pointAfter = extractPoint(energyAfterResp)
            val (levelAfter, growthAfter) = extractGrowth(growthAfterResp)

            coPointsDisplay = formatDelta(pointBefore, pointAfter)
            energyDisplay = formatDelta(growthBefore, growthAfter)
            log("结算读取：Co积分=$coPointsDisplay, 能量体=$energyDisplay, 连签=${continueDays ?: "-"}")

            protocolStateStore.update { st ->
                st.copy(
                    authInvalid = false,
                    authInvalidReason = "",
                    lastContinueDays = continueDays ?: st.lastContinueDays,
                    lastPointAfter = pointAfter.takeIf { it != "?" } ?: st.lastPointAfter,
                    lastGrowthAfter = growthAfter.takeIf { it != "?" } ?: st.lastGrowthAfter,
                    lastGrowthLevel = levelAfter.takeIf { it != "?" } ?: st.lastGrowthLevel
                )
            }

            val overallOk = signOk && shareOk
            status = if (overallOk) "success" else "failed"
            if (!overallOk) {
                errorMsg = buildList {
                    if (!signOk) add("签到失败：$signDetail")
                    if (!shareOk) add("分享失败：$shareDetail")
                }.joinToString("；")
            }

            notifyBody = buildNotificationBody(
                status = status,
                signStatus = signStatus,
                signDetail = signDetail,
                shareStatus = shareStatus,
                shareDetail = shareDetail,
                coPoints = coPointsDisplay,
                energy = energyDisplay,
                continueDays = continueDays,
                tasks = extractTaskSummaries(tasksAfterResp),
                error = errorMsg
            )
        } catch (auth: ProtocolAuthExpiredException) {
            isAuthExpired = true
            val detail = SecretMasker.redact(auth.message ?: "登录态已失效")
            errorMsg = if (detail.contains("登录态已失效") && detail.contains("顶下线")) {
                detail
            } else {
                "登录态已失效（可能在其他设备或本机领克官方 App 登录被顶下线，或 RefreshToken 已过期），请重新登录或切换为 Shizuku 控屏模式。详情：$detail"
            }
            protocolStateStore.markAuthInvalid(errorMsg, nowIso = nowIso())
            log("协议鉴权失效：$errorMsg")
        } catch (cfgErr: ProtocolConfigMissingException) {
            errorMsg = SecretMasker.redact(cfgErr.message ?: "未配置协议密钥或凭据")
            log("协议配置缺失：$errorMsg")
        } catch (e: Throwable) {
            errorMsg = SecretMasker.redact(e.message ?: e.toString())
            log("协议执行异常：$errorMsg")
        } finally {
            enterState("ARCHIVE_AND_NOTIFY")
            if (status == "success") {
                dailyDoneStore.recordSuccess(today, runId, signStatus, shareStatus)
            }
            val record = RunRecord(
                runId = runId,
                startedAtIso = startedAt,
                status = status,
                engineMode = ExecutionMode.PROTOCOL_API.name,
                stateHistory = states,
                signStatus = signStatus,
                signDetail = signDetail,
                shareStatus = shareStatus,
                shareDetail = shareDetail,
                popupsDismissed = 0,
                coPoints = coPointsDisplay,
                energy = energyDisplay,
                error = errorMsg,
                logLines = logs
            )
            runArchiveStore.saveRecord(record)
            runArchiveStore.pruneOldRuns()

            if (options.sendNotifications) {
                val priority = if (status == "success") NotifyPriority.NORMAL else NotifyPriority.HIGH_ALERT
                val title = when {
                    status == "success" -> "领克每日任务完成（协议 · $today）"
                    isAuthExpired -> "领克协议凭据已失效（可能被顶下线）"
                    else -> "领克每日任务失败（协议 · $today）"
                }
                val finalBody = notifyBody.ifBlank {
                    buildString {
                        appendLine("模式：直连协议")
                        appendLine("状态：$status")
                        if (errorMsg.isNotBlank()) appendLine("原因：$errorMsg")
                    }.trim()
                }
                runCatching { notificationDispatcher.dispatch(config, title, finalBody, priority) }
            }
        }

        return runArchiveStore.listRecent().firstOrNull { it.runId == runId } ?: RunRecord(
            runId = runId,
            startedAtIso = startedAt,
            status = status,
            engineMode = ExecutionMode.PROTOCOL_API.name,
            stateHistory = states,
            signStatus = signStatus,
            signDetail = signDetail,
            shareStatus = shareStatus,
            shareDetail = shareDetail,
            coPoints = coPointsDisplay,
            energy = energyDisplay,
            error = errorMsg,
            logLines = logs
        )
    }

    private suspend fun loadOrRefreshToken(
        config: AppConfig,
        secrets: ResolvedProtocolSecrets,
        forceRefresh: Boolean,
        log: (String) -> Unit
    ): AuthSession {
        val currentState = protocolStateStore.load()
        val resolved = protocolStateStore.resolveCredentials(config, currentState, nowIso = nowIso())
        var activeState = resolved.state
        if (resolved.mutated) {
            protocolStateStore.save(activeState)
        }

        val now = nowMillis()
        if (!forceRefresh && resolved.stateToken.isNotBlank() && resolved.tokenExpireAt != null) {
            val remainMs = resolved.tokenExpireAt - now
            if (remainMs > LynkCoApiClient.TOKEN_CACHE_SAFETY_MARGIN_MS) {
                log("命中缓存 token（剩余约 ${remainMs / 1000} 秒），跳过续期")
                return AuthSession(
                    token = GatewaySigner.normalizeBearerToken(resolved.stateToken),
                    deviceId = resolved.deviceId,
                    source = "cache",
                    hasRefreshToken = resolved.refreshToken.isNotBlank() && resolved.deviceId.isNotBlank(),
                    secrets = secrets
                )
            }
        }

        if (resolved.refreshToken.isNotBlank() && resolved.deviceId.isNotBlank()) {
            val refreshClient = apiClientFactory(secrets, resolved.deviceId, "", config.protocolRetries)
            try {
                val refreshed = refreshClient.refreshToken(resolved.refreshToken, resolved.deviceId)
                activeState = protocolStateStore.applyRefreshedCredentials(
                    rawState = activeState,
                    token = refreshed.token,
                    refreshToken = refreshed.refreshToken,
                    expireAt = refreshed.expireAt,
                    refreshExpireAt = refreshed.refreshExpireAt,
                    deviceId = resolved.deviceId,
                    nowIso = nowIso()
                )
                protocolStateStore.save(activeState)
                log("已通过 refreshToken 自动续期并持久化最新凭据")
                return AuthSession(
                    token = refreshed.token,
                    deviceId = resolved.deviceId,
                    source = "refresh",
                    hasRefreshToken = true,
                    secrets = secrets
                )
            } catch (io: IOException) {
                throw io
            } catch (auth: ProtocolAuthExpiredException) {
                if (forceRefresh || config.protocolManualToken.isBlank()) {
                    throw auth
                }
                log("refreshToken 续期失败，尝试回退静态 token")
            }
        }

        if (!forceRefresh && resolved.token.isNotBlank()) {
            return AuthSession(
                token = GatewaySigner.normalizeBearerToken(resolved.token),
                deviceId = resolved.deviceId,
                source = "static",
                hasRefreshToken = false,
                secrets = secrets
            )
        }

        throw ProtocolConfigMissingException("未找到有效领克账号凭据，请先在应用内完成「滑块 + 短信登录」或导入迁移 JSON")
    }

    private suspend fun callReadBaselineWithKickoutProbe(
        config: AppConfig,
        session: AuthSession,
        client: LynkCoApiClient,
        label: String,
        call: suspend (LynkCoApiClient) -> ApiJsonResponse
    ): Pair<ApiJsonResponse, AuthSession> {
        val resp = call(client)
        if (resp.isBaselineHealthy()) {
            return resp to session
        }

        // Authoritative kickout probe when using cached token with an available refreshToken
        if (session.source == "cache" && session.hasRefreshToken) {
            val refreshedSession = loadOrRefreshToken(
                config = config,
                secrets = session.secrets,
                forceRefresh = true,
                log = {}
            )
            client.setToken(refreshedSession.token)
            val retried = call(client)
            if (retried.isBaselineHealthy()) {
                return retried to refreshedSession
            }
            if (retried.looksLikeAuthFailure()) {
                throw ProtocolAuthExpiredException("[$label] 强制续期后仍返回鉴权失效（HTTP ${retried.httpStatus}）")
            }
            throw IllegalStateException("[$label] 接口返回业务异常（HTTP ${retried.httpStatus}）：${SecretMasker.redact(retried.message.ifBlank { retried.codeStr })}")
        }

        if (resp.looksLikeAuthFailure()) {
            throw ProtocolAuthExpiredException("[$label] 返回登录失效（HTTP ${resp.httpStatus}）：${SecretMasker.redact(resp.message)}")
        }
        throw IllegalStateException("[$label] 接口返回异常（HTTP ${resp.httpStatus}）：${SecretMasker.redact(resp.message.ifBlank { resp.codeStr })}")
    }

    private fun buildNotificationBody(
        status: String,
        signStatus: String,
        signDetail: String,
        shareStatus: String,
        shareDetail: String,
        coPoints: String,
        energy: String,
        continueDays: Int?,
        tasks: List<String>,
        error: String
    ): String {
        val lines = mutableListOf(
            "模式：直连协议（免 Shizuku / 免微信）",
            "状态：$status",
            "签到：$signStatus（$signDetail）",
            "分享：$shareStatus（$shareDetail）"
        )
        if (coPoints.isNotBlank()) lines += "Co 积分：$coPoints"
        if (energy.isNotBlank()) lines += "能量体：$energy"
        if (continueDays != null) lines += "连续签到：$continueDays 天"
        if (tasks.isNotEmpty()) {
            lines += "任务：${tasks.take(3).joinToString("；")}"
        }
        if (error.isNotBlank()) lines += "异常：$error"
        return lines.joinToString("\n")
    }

    companion object {
        fun extractPoint(resp: ApiJsonResponse?): String {
            val data = resp?.json?.get("data") as? JsonObject ?: return "?"
            return (data["point"] as? JsonPrimitive)?.contentOrNull?.trim().takeUnless { it.isNullOrEmpty() } ?: "?"
        }

        fun extractSignStatus(resp: ApiJsonResponse?): Int? {
            val data = resp?.json?.get("data") as? JsonObject ?: return null
            return (data["signStatus"] as? JsonPrimitive)?.intOrNull
        }

        fun extractContinueDays(resp: ApiJsonResponse?): Int? {
            val data = resp?.json?.get("data") as? JsonObject ?: return null
            return (data["continueDays"] as? JsonPrimitive)?.intOrNull
        }

        fun extractGrowth(resp: ApiJsonResponse?): Pair<String, String> {
            val data = resp?.json?.get("data") as? JsonObject ?: return "?" to "?"
            val levelVo = (data["accountLevelVo"] as? JsonObject) ?: data
            val name = (levelVo["name"] as? JsonPrimitive)?.contentOrNull?.trim().takeUnless { it.isNullOrEmpty() } ?: "?"
            val growth = (levelVo["growth"] as? JsonPrimitive)?.contentOrNull?.trim().takeUnless { it.isNullOrEmpty() } ?: "?"
            return name to growth
        }

        fun extractTaskSummaries(resp: ApiJsonResponse?): List<String> {
            val arr = resp?.json?.get("data") as? JsonArray ?: return emptyList()
            return arr.mapNotNull { elem ->
                val obj = elem as? JsonObject ?: return@mapNotNull null
                val name = (obj["taskName"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val proc = (obj["taskProcess"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                if (name.isEmpty()) null else "$name $proc".trim()
            }
        }

        fun formatDelta(before: String, after: String): String {
            if (after == "?") return if (before == "?") "" else before
            val b = before.toLongOrNull()
            val a = after.toLongOrNull()
            if (b != null && a != null) {
                val delta = a - b
                return when {
                    delta > 0L -> "$after (+$delta)"
                    delta < 0L -> "$after ($delta)"
                    else -> after
                }
            }
            return after
        }
    }
}
