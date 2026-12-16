package io.github.lkyauto.lynkco.protocol

import io.github.lkyauto.lynkco.engine.WorkflowRunOptions
import io.github.lkyauto.lynkco.notify.LocalNotificationSink
import io.github.lkyauto.lynkco.notify.NotificationDispatcher
import io.github.lkyauto.lynkco.notify.NotifyPriority
import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.DailyDoneStore
import io.github.lkyauto.lynkco.state.EncryptedConfigStore
import io.github.lkyauto.lynkco.state.ExecutionMode
import io.github.lkyauto.lynkco.state.RunArchiveStore
import io.github.lkyauto.lynkco.state.SecretCipher
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.LocalDate
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class LynkCoApiClientAndWorkflowTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var server: MockWebServer

    private val fakeCipher = object : SecretCipher {
        override fun encrypt(plain: String): String {
            val xored = plain.toByteArray(Charsets.UTF_8).map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
            return Base64.getEncoder().encodeToString(xored)
        }

        override fun decrypt(cipherText: String): String {
            val raw = Base64.getDecoder().decode(cipherText)
            val restored = raw.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
            return String(restored, Charsets.UTF_8)
        }
    }

    private class RecordingLocalSink : LocalNotificationSink {
        val events = mutableListOf<Triple<String, String, NotifyPriority>>()
        override fun post(title: String, body: String, priority: NotifyPriority) {
            events += Triple(title, body, priority)
        }
    }

    @Before
    fun setUp() {
        SecretMasker.clear()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
        SecretMasker.clear()
    }

    private fun testClient(): OkHttpClient = LynkCoApiClient.defaultHttpClient(timeoutSec = 5)

    private fun baseConfig(doShare: Boolean = true, appCode: String = ""): AppConfig = AppConfig(
        executionMode = ExecutionMode.PROTOCOL_API,
        protocolDoShare = doShare,
        protocolEnergyDelaySec = 1,
        protocolRetries = 2,
        protocolNativeAppKey = "203900001",
        protocolNativeAppSecret = "SyntheticTestSecretKey32Chars123",
        protocolNativeAppCode = appCode,
        protocolManualRefreshToken = "bearerRT_INIT_001",
        protocolManualDeviceId = "dev0011223344556"
    )

    @Test
    fun fullDailyWorkflowSignsSharesDelaysAndRecordsMetricsAndDailyLock() = runTest {
        val energyCalls = AtomicInteger(0)
        val growthCalls = AtomicInteger(0)
        val capturedShareHeaders = mutableListOf<Pair<String?, String?>>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                return when (path) {
                    LynkCoApiClient.EP_REFRESH -> MockResponse().setBody(
                        """{"code":"success","data":{"centerTokenDto":{"token":"bearerNEW_TOK_1","refreshToken":"bearerNEW_RT_2","expireAt":1999999999999,"refreshExpireAt":2000999999999}}}"""
                    )
                    LynkCoApiClient.EP_MY_ENERGY -> {
                        val pt = if (energyCalls.getAndIncrement() == 0) 1000 else 1025
                        MockResponse().setBody("""{"code":"success","data":{"point":$pt}}""")
                    }
                    LynkCoApiClient.EP_SIGN_DAY_INFO -> MockResponse().setBody(
                        """{"success":true,"data":{"signStatus":0}}"""
                    )
                    LynkCoApiClient.EP_SIGN_UPGRADE -> MockResponse().setBody(
                        """{"success":true,"data":{"rewardPointNumber":10,"rewardEnergyNumber":5}}"""
                    )
                    LynkCoApiClient.EP_CONTINUE_DAYS -> MockResponse().setBody(
                        """{"success":true,"data":{"continueDays":7,"signCardNumber":2}}"""
                    )
                    LynkCoApiClient.EP_MY_GROWTH -> {
                        val g = if (growthCalls.getAndIncrement() == 0) 500 else 515
                        MockResponse().setBody("""{"code":"success","data":{"accountLevelVo":{"name":"Lv3","growth":$g}}}""")
                    }
                    LynkCoApiClient.EP_TASK_LIST -> MockResponse().setBody(
                        """{"success":true,"data":[{"taskName":"每日分享","taskProcess":"1/1","rewardContent":["+15积分"]}]}"""
                    )
                    LynkCoApiClient.EP_EXPLORE_SQUARE_INDEX -> MockResponse().setBody(
                        """{"code":"success","data":{"list":[{"articleId":"998877","contentType":"文章","title":"测试领克新帖"}]}}"""
                    )
                    LynkCoApiClient.EP_GET_SHARE_CODE -> {
                        capturedShareHeaders += request.getHeader("risk_type") to request.getHeader("os")
                        MockResponse().setBody("""{"code":"success","data":"SC_TEST_123"}""")
                    }
                    LynkCoApiClient.EP_SHARE_REPORTING_SIMPLE -> {
                        assertEquals("SC_TEST_123", request.requestUrl?.queryParameter("shareCode"))
                        assertEquals("https://h5.lynkco.com", request.getHeader("Origin"))
                        MockResponse().setBody("""{"code":"200","message":"success"}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg.json"), fakeCipher)
        cfgStore.save(baseConfig())
        val stateStore = ProtocolStateStore(File(tempFolder.root, "pstate.json"), fakeCipher)
        val doneStore = DailyDoneStore(File(tempFolder.root, "done.json"))
        val archiveStore = RunArchiveStore(File(tempFolder.root, "runs"))
        val sink = RecordingLocalSink()
        val notifier = NotificationDispatcher(localSink = sink)
        val baseUrl = server.url("").toString().trimEnd('/')
        val today = LocalDate.of(2026, 12, 16)

        val engine = ProtocolWorkflowEngine(
            configStore = cfgStore,
            protocolStateStore = stateStore,
            dailyDoneStore = doneStore,
            runArchiveStore = archiveStore,
            notificationDispatcher = notifier,
            apiClientFactory = { secrets, deviceId, token, retries ->
                LynkCoApiClient(
                    httpClient = testClient(),
                    secrets = secrets,
                    deviceId = deviceId,
                    token = token,
                    baseUrl = baseUrl,
                    nativeBaseUrl = baseUrl,
                    retries = retries,
                    retryDelayMs = 0L,
                    sleepFn = {}
                )
            },
            clockDate = { today },
            nowMillis = { 1_797_400_000_000L },
            delayFn = {}
        )

        val record = engine.run(WorkflowRunOptions())
        assertEquals("success", record.status)
        assertEquals(ExecutionMode.PROTOCOL_API.name, record.engineMode)
        assertEquals("signed", record.signStatus)
        assertEquals("shared", record.shareStatus)
        assertTrue(record.coPoints.contains("1025"))
        assertTrue(record.energy.contains("515"))
        assertEquals(listOf("1" to "13"), capturedShareHeaders)
        assertTrue(doneStore.isDoneToday(today, requireShare = true).done)
        assertEquals("bearerNEW_RT_2", stateStore.load().refreshToken)
        assertEquals(1, sink.events.size)
        assertEquals(NotifyPriority.NORMAL, sink.events.first().third)
        assertFalse(sink.events.first().second.contains("NEW_TOK_1"))

        val reqCountAfterFirst = server.requestCount
        val second = engine.run(WorkflowRunOptions())
        assertEquals("skipped", second.status)
        assertEquals(reqCountAfterFirst, server.requestCount)
    }

    @Test
    fun appCodeRefreshFallsBackToHmacAndTransientIoRetriesWithFreshNonce() = runTest {
        val refreshAttempts = AtomicInteger(0)
        val energyNonces = mutableListOf<String>()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                return when (path) {
                    LynkCoApiClient.EP_REFRESH -> {
                        val n = refreshAttempts.getAndIncrement()
                        if (n == 0) {
                            assertTrue(request.getHeader("Authorization").orEmpty().startsWith("APPCODE "))
                            MockResponse().setResponseCode(500).setBody("server error")
                        } else {
                            assertTrue(request.getHeader("x-ca-signature").orEmpty().isNotBlank())
                            MockResponse().setBody(
                                """{"code":"success","data":{"centerTokenDto":{"token":"bearerHMAC_TOK","refreshToken":"bearerHMAC_RT","expireAt":1999999999999}}}"""
                            )
                        }
                    }
                    LynkCoApiClient.EP_MY_ENERGY -> {
                        energyNonces += request.getHeader("X-Ca-Nonce").orEmpty()
                        if (energyNonces.size == 1) {
                            MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                        } else {
                            MockResponse().setBody("""{"code":"success","data":{"point":888}}""")
                        }
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val baseUrl = server.url("").toString().trimEnd('/')
        val client = LynkCoApiClient(
            httpClient = testClient(),
            secrets = ResolvedProtocolSecrets(
                nativeAppKey = "203900001",
                nativeAppSecret = "SyntheticTestSecretKey32Chars123",
                nativeAppCode = "SYNTH_APPCODE_01",
                loginAppCode = ""
            ),
            deviceId = "dev0011223344556",
            baseUrl = baseUrl,
            nativeBaseUrl = baseUrl,
            retries = 2,
            retryDelayMs = 0L,
            sleepFn = {}
        )

        val refreshed = client.refreshToken("bearerRT_001")
        assertEquals("bearerHMAC_TOK", refreshed.token)
        assertEquals(2, refreshAttempts.get())

        client.setToken(refreshed.token)
        val energy = client.getMyEnergy()
        assertEquals("888", ProtocolWorkflowEngine.extractPoint(energy))
        assertEquals(2, energyNonces.size)
        assertNotEquals("Retry must regenerate X-Ca-Nonce", energyNonces[0], energyNonces[1])
    }

    @Test
    fun cachedTokenKickoutTriggersForcedRefreshAndMarksAuthInvalid() = runTest {
        val refreshCalls = AtomicInteger(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                return when (path) {
                    LynkCoApiClient.EP_MY_ENERGY -> MockResponse()
                        .setResponseCode(401)
                        .setBody("""{"code":"401","message":"登录已失效"}""")
                    LynkCoApiClient.EP_REFRESH -> {
                        refreshCalls.incrementAndGet()
                        MockResponse().setBody("""{"code":"fail","message":"refreshToken invalid"}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg_kick.json"), fakeCipher)
        cfgStore.save(baseConfig())
        val stateStore = ProtocolStateStore(File(tempFolder.root, "pstate_kick.json"), fakeCipher)
        val nowMs = 1_797_400_000_000L
        stateStore.save(
            ProtocolRuntimeState(
                token = "bearerCACHED_KICKED_TOK",
                refreshToken = "bearerRT_INIT_001",
                deviceId = "dev0011223344556",
                tokenExpireAt = nowMs + 3_600_000L,
                lastConfigRefreshTokenHash = ProtocolCrypto.sha256Hex("bearerRT_INIT_001"),
                source = "login"
            )
        )
        val doneStore = DailyDoneStore(File(tempFolder.root, "done_kick.json"))
        val archiveStore = RunArchiveStore(File(tempFolder.root, "runs_kick"))
        val sink = RecordingLocalSink()
        val baseUrl = server.url("").toString().trimEnd('/')

        val engine = ProtocolWorkflowEngine(
            configStore = cfgStore,
            protocolStateStore = stateStore,
            dailyDoneStore = doneStore,
            runArchiveStore = archiveStore,
            notificationDispatcher = NotificationDispatcher(localSink = sink),
            apiClientFactory = { secrets, deviceId, token, retries ->
                LynkCoApiClient(
                    httpClient = testClient(),
                    secrets = secrets,
                    deviceId = deviceId,
                    token = token,
                    baseUrl = baseUrl,
                    nativeBaseUrl = baseUrl,
                    retries = retries,
                    retryDelayMs = 0L,
                    sleepFn = {}
                )
            },
            clockDate = { LocalDate.of(2026, 12, 16) },
            nowMillis = { nowMs },
            delayFn = {}
        )

        val record = engine.run(WorkflowRunOptions())
        assertEquals("failed", record.status)
        assertEquals(1, refreshCalls.get())
        assertTrue(stateStore.load().authInvalid)
        assertTrue("Expected kickout hint: ${record.error}", record.error.contains("登录态已失效") && record.error.contains("顶下线"))
        assertFalse(doneStore.isDoneToday(LocalDate.of(2026, 12, 16), requireShare = false).done)
        assertEquals(NotifyPriority.HIGH_ALERT, sink.events.first().third)
    }

    @Test
    fun postRefreshBusinessErrorDoesNotFalseAlarmKickout() = runTest {
        val energyCalls = AtomicInteger(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                return when (path) {
                    LynkCoApiClient.EP_MY_ENERGY -> {
                        energyCalls.incrementAndGet()
                        MockResponse().setResponseCode(500).setBody("""{"code":"500","message":"上游服务繁忙"}""")
                    }
                    LynkCoApiClient.EP_REFRESH -> MockResponse().setBody(
                        """{"code":"success","data":{"centerTokenDto":{"token":"bearerFRESH_TOK","refreshToken":"bearerFRESH_RT","expireAt":1999999999999}}}"""
                    )
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg_biz.json"), fakeCipher)
        cfgStore.save(baseConfig())
        val stateStore = ProtocolStateStore(File(tempFolder.root, "pstate_biz.json"), fakeCipher)
        val nowMs = 1_797_400_000_000L
        stateStore.save(
            ProtocolRuntimeState(
                token = "bearerCACHED_VALID_TOK",
                refreshToken = "bearerRT_INIT_001",
                deviceId = "dev0011223344556",
                tokenExpireAt = nowMs + 3_600_000L,
                lastConfigRefreshTokenHash = ProtocolCrypto.sha256Hex("bearerRT_INIT_001"),
                source = "login"
            )
        )
        val baseUrl = server.url("").toString().trimEnd('/')
        val engine = ProtocolWorkflowEngine(
            configStore = cfgStore,
            protocolStateStore = stateStore,
            dailyDoneStore = DailyDoneStore(File(tempFolder.root, "done_biz.json")),
            runArchiveStore = RunArchiveStore(File(tempFolder.root, "runs_biz")),
            notificationDispatcher = NotificationDispatcher(localSink = RecordingLocalSink()),
            apiClientFactory = { secrets, deviceId, token, retries ->
                LynkCoApiClient(
                    httpClient = testClient(),
                    secrets = secrets,
                    deviceId = deviceId,
                    token = token,
                    baseUrl = baseUrl,
                    nativeBaseUrl = baseUrl,
                    retries = retries,
                    retryDelayMs = 0L,
                    sleepFn = {}
                )
            },
            clockDate = { LocalDate.of(2026, 12, 16) },
            nowMillis = { nowMs },
            delayFn = {}
        )

        val record = engine.run(WorkflowRunOptions())
        assertEquals("failed", record.status)
        assertEquals(2, energyCalls.get())
        assertFalse("Business error after valid refresh must NOT mark authInvalid", stateStore.load().authInvalid)
        assertFalse("Must not report kickout: ${record.error}", record.error.contains("顶下线"))
    }

    @Test
    fun queryStatusOnlyNeverCallsSignOrWritesDailyLockAndSignOnlySkipsShare() = runTest {
        val calledPaths = mutableListOf<String>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                calledPaths += path
                return when (path) {
                    LynkCoApiClient.EP_REFRESH -> MockResponse().setBody(
                        """{"code":"success","data":{"centerTokenDto":{"token":"bearerSTAT_TOK","refreshToken":"bearerSTAT_RT","expireAt":1999999999999}}}"""
                    )
                    LynkCoApiClient.EP_MY_ENERGY -> MockResponse().setBody("""{"code":"success","data":{"point":2048}}""")
                    LynkCoApiClient.EP_SIGN_DAY_INFO -> MockResponse().setBody("""{"success":true,"data":{"signStatus":1}}""")
                    LynkCoApiClient.EP_CONTINUE_DAYS -> MockResponse().setBody("""{"success":true,"data":{"continueDays":12}}""")
                    LynkCoApiClient.EP_MY_GROWTH -> MockResponse().setBody("""{"code":"success","data":{"accountLevelVo":{"name":"Lv4","growth":990}}}""")
                    LynkCoApiClient.EP_TASK_LIST -> MockResponse().setBody("""{"success":true,"data":[]}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg_ro.json"), fakeCipher)
        cfgStore.save(baseConfig(doShare = false))
        val stateStore = ProtocolStateStore(File(tempFolder.root, "pstate_ro.json"), fakeCipher)
        val doneStore = DailyDoneStore(File(tempFolder.root, "done_ro.json"))
        val baseUrl = server.url("").toString().trimEnd('/')
        val today = LocalDate.of(2026, 12, 16)

        val engine = ProtocolWorkflowEngine(
            configStore = cfgStore,
            protocolStateStore = stateStore,
            dailyDoneStore = doneStore,
            runArchiveStore = RunArchiveStore(File(tempFolder.root, "runs_ro")),
            notificationDispatcher = NotificationDispatcher(localSink = RecordingLocalSink()),
            apiClientFactory = { secrets, deviceId, token, retries ->
                LynkCoApiClient(
                    httpClient = testClient(),
                    secrets = secrets,
                    deviceId = deviceId,
                    token = token,
                    baseUrl = baseUrl,
                    nativeBaseUrl = baseUrl,
                    retries = retries,
                    retryDelayMs = 0L,
                    sleepFn = {}
                )
            },
            clockDate = { today },
            delayFn = {}
        )

        val snap = engine.queryStatusOnly()
        assertTrue(snap.alreadySigned)
        assertEquals("2048", snap.coPoints)
        assertEquals("Lv4", snap.growthLevel)
        assertEquals("990", snap.growthValue)
        assertEquals(12, snap.continueDays)
        assertFalse(calledPaths.contains(LynkCoApiClient.EP_SIGN_UPGRADE))
        assertFalse(doneStore.isDoneToday(today, requireShare = false).done)

        // Now run with doShare=false -> skips share endpoints
        val rec = engine.run(WorkflowRunOptions())
        assertEquals("success", rec.status)
        assertEquals("already_signed", rec.signStatus)
        assertEquals("skipped", rec.shareStatus)
        assertFalse(calledPaths.contains(LynkCoApiClient.EP_GET_SHARE_CODE))
        assertFalse(calledPaths.contains(LynkCoApiClient.EP_EXPLORE_SQUARE_INDEX))
    }

    @Test
    fun refreshHttp502GatewayErrorIsTransientAndDoesNotMarkAuthInvalid() = runTest {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                return when (path) {
                    LynkCoApiClient.EP_REFRESH -> MockResponse()
                        .setResponseCode(502)
                        .setBody("<html><body>502 Bad Gateway</body></html>")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg_502.json"), fakeCipher)
        cfgStore.save(baseConfig())
        val stateStore = ProtocolStateStore(File(tempFolder.root, "pstate_502.json"), fakeCipher)
        val doneStore = DailyDoneStore(File(tempFolder.root, "done_502.json"))
        val archiveStore = RunArchiveStore(File(tempFolder.root, "runs_502"))
        val baseUrl = server.url("").toString().trimEnd('/')

        val engine = ProtocolWorkflowEngine(
            configStore = cfgStore,
            protocolStateStore = stateStore,
            dailyDoneStore = doneStore,
            runArchiveStore = archiveStore,
            notificationDispatcher = NotificationDispatcher(localSink = RecordingLocalSink()),
            apiClientFactory = { secrets, deviceId, token, retries ->
                LynkCoApiClient(
                    httpClient = testClient(),
                    secrets = secrets,
                    deviceId = deviceId,
                    token = token,
                    baseUrl = baseUrl,
                    nativeBaseUrl = baseUrl,
                    retries = retries,
                    retryDelayMs = 0L,
                    sleepFn = {}
                )
            },
            clockDate = { LocalDate.of(2026, 12, 16) },
            delayFn = {}
        )

        val rec = engine.run(WorkflowRunOptions())
        assertEquals("failed", rec.status)
        assertFalse("HTTP 502 must NOT mark authInvalid", stateStore.load().authInvalid)
        assertFalse("HTTP 502 must NOT report kickout: ${rec.error}", rec.error.contains("顶下线"))
        assertFalse("HTTP 502 must NOT report auth expired: ${rec.error}", rec.error.contains("登录态已失效"))
        assertFalse(
            "HTTP 502 must stay retryable: ${rec.error}",
            io.github.lkyauto.lynkco.scheduler.ServiceLifecyclePolicy.isNonRetryableError(rec.error)
        )
    }

    @Test
    fun queryStatusOnlyAcquiresExecutionMutexAndMarksAuthInvalidOnKickout() = runTest {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl?.encodedPath.orEmpty()
                return when (path) {
                    LynkCoApiClient.EP_MY_ENERGY -> MockResponse()
                        .setResponseCode(401)
                        .setBody("""{"code":"401","message":"登录已失效"}""")
                    LynkCoApiClient.EP_REFRESH -> MockResponse()
                        .setBody("""{"code":"fail","message":"refreshToken invalid"}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val cfgStore = EncryptedConfigStore(File(tempFolder.root, "cfg_qs.json"), fakeCipher)
        cfgStore.save(baseConfig())
        val stateStore = ProtocolStateStore(File(tempFolder.root, "pstate_qs.json"), fakeCipher)
        val nowMs = 1_797_400_000_000L
        stateStore.save(
            ProtocolRuntimeState(
                token = "bearerCACHED_QS_TOK",
                refreshToken = "bearerRT_INIT_001",
                deviceId = "dev0011223344556",
                tokenExpireAt = nowMs + 3_600_000L,
                lastConfigRefreshTokenHash = ProtocolCrypto.sha256Hex("bearerRT_INIT_001"),
                source = "login"
            )
        )
        val sharedMutex = kotlinx.coroutines.sync.Mutex()
        val baseUrl = server.url("").toString().trimEnd('/')
        val engine = ProtocolWorkflowEngine(
            configStore = cfgStore,
            protocolStateStore = stateStore,
            dailyDoneStore = DailyDoneStore(File(tempFolder.root, "done_qs.json")),
            runArchiveStore = RunArchiveStore(File(tempFolder.root, "runs_qs")),
            notificationDispatcher = NotificationDispatcher(localSink = RecordingLocalSink()),
            executionMutex = sharedMutex,
            apiClientFactory = { secrets, deviceId, token, retries ->
                LynkCoApiClient(
                    httpClient = testClient(),
                    secrets = secrets,
                    deviceId = deviceId,
                    token = token,
                    baseUrl = baseUrl,
                    nativeBaseUrl = baseUrl,
                    retries = retries,
                    retryDelayMs = 0L,
                    sleepFn = {}
                )
            },
            clockDate = { LocalDate.of(2026, 12, 16) },
            nowMillis = { nowMs },
            delayFn = {}
        )

        // Part A: when executionMutex is held, queryStatusOnly must fail fast with 0 HTTP requests
        sharedMutex.lock()
        try {
            var busyError: Throwable? = null
            try {
                engine.queryStatusOnly()
            } catch (e: Throwable) {
                busyError = e
            }
            assertTrue("Expected busy IllegalStateException, got $busyError", busyError is IllegalStateException)
            assertEquals("Must not issue HTTP requests while mutex is locked", 0, server.requestCount)
        } finally {
            sharedMutex.unlock()
        }

        // Part B: when unlocked and kicked offline, queryStatusOnly must persist authInvalid = true
        var authError: Throwable? = null
        try {
            engine.queryStatusOnly()
        } catch (e: Throwable) {
            authError = e
        }
        assertTrue("Expected ProtocolAuthExpiredException, got $authError", authError is ProtocolAuthExpiredException)
        assertTrue("queryStatusOnly kickout must mark authInvalid=true", stateStore.load().authInvalid)
    }

    @Test
    fun loginByMobileCodeWrongOtpThrowsIllegalStateInsteadOfKickoutAuthExpired() = runTest {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return when (request.requestUrl?.encodedPath.orEmpty()) {
                    LynkCoApiClient.EP_MOBILE_CODE_LOGIN -> MockResponse()
                        .setBody("""{"code":"fail","message":"验证码错误"}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val baseUrl = server.url("").toString().trimEnd('/')
        val client = LynkCoApiClient(
            httpClient = testClient(),
            secrets = ResolvedProtocolSecrets(
                nativeAppKey = "203900001",
                nativeAppSecret = "SyntheticTestSecretKey32Chars123",
                nativeAppCode = "",
                loginAppCode = ""
            ),
            deviceId = "dev0011223344556",
            baseUrl = baseUrl,
            nativeBaseUrl = baseUrl,
            retries = 0,
            retryDelayMs = 0L,
            sleepFn = {}
        )

        var caught: Throwable? = null
        try {
            client.loginByMobileCode("dev0011223344556", "13800138000", "000000")
        } catch (e: Throwable) {
            caught = e
        }
        assertTrue("Expected IllegalStateException, got $caught", caught is IllegalStateException)
        assertFalse("Wrong SMS OTP must NOT be ProtocolAuthExpiredException", caught is ProtocolAuthExpiredException)
        val msg = caught?.message.orEmpty()
        assertTrue("Expected SMS login failure text: $msg", msg.contains("短信登录失败") && msg.contains("验证码错误"))
        assertFalse("Wrong SMS OTP must NOT mention kickout: $msg", msg.contains("顶下线") || msg.contains("refreshToken"))
    }
}
