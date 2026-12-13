package io.github.lkyauto.lynkco.notify

import io.github.lkyauto.lynkco.state.AppConfig
import io.github.lkyauto.lynkco.state.BarkMethod
import io.github.lkyauto.lynkco.state.SecretMasker
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class NotificationDispatcherTest {

    private lateinit var server: MockWebServer
    private val localPosts = mutableListOf<Triple<String, String, NotifyPriority>>()
    private val fakeLocal = object : LocalNotificationSink {
        override fun post(title: String, body: String, priority: NotifyPriority) {
            localPosts += Triple(title, body, priority)
        }
    }

    @Before
    fun setUp() {
        SecretMasker.clear()
        localPosts.clear()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
        SecretMasker.clear()
    }

    @Test
    fun barkGetModeEncodesTitleBodyAndIncludesGroupAndTtl() = runTest {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"code":200}"""))
        val baseUrl = server.url("").toString().trimEnd('/')
        val dispatcher = NotificationDispatcher(fakeLocal, barkBaseUrl = baseUrl)
        val cfg = AppConfig(
            barkKey = "MyBarkKey1234",
            barkGroup = "lynkco",
            barkTtl = 600,
            barkMethod = BarkMethod.GET
        )

        val results = dispatcher.dispatch(cfg, "领克签到 成功", "积分 +10")
        assertTrue(results["bark"]?.sent == true)
        assertEquals(1, localPosts.size)

        val req = server.takeRequest()
        assertEquals("GET", req.method)
        val path = req.path.orEmpty()
        assertTrue(path.startsWith("/MyBarkKey1234/"))
        assertTrue(path.contains("group=lynkco"))
        assertTrue(path.contains("ttl=600"))
        assertFalse(path.contains("+"))
    }

    @Test
    fun barkPostModeSendsJsonPayload() = runTest {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"code":200}"""))
        val baseUrl = server.url("").toString().trimEnd('/')
        val dispatcher = NotificationDispatcher(fakeLocal, barkBaseUrl = baseUrl)
        val cfg = AppConfig(
            barkKey = "MyBarkKeyPost",
            barkGroup = "car",
            barkTtl = 300,
            barkMethod = BarkMethod.POST,
            barkIcon = "https://example.com/icon.png"
        )

        val result = dispatcher.testChannel(cfg, "bark")
        assertTrue(result.sent)

        val req = server.takeRequest()
        assertEquals("POST", req.method)
        assertEquals("/MyBarkKeyPost", req.path)
        val bodyJson = JSONObject(req.body.readUtf8())
        assertEquals("car", bodyJson.getString("group"))
        assertEquals(300, bodyJson.getInt("ttl"))
        assertEquals("https://example.com/icon.png", bodyJson.getString("icon"))
        assertTrue(bodyJson.has("markdown"))
    }

    @Test
    fun feishuDingtalkWecomSendExpectedJsonPayloads() = runTest {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        val dispatcher = NotificationDispatcher(fakeLocal)
        val cfg = AppConfig(
            feishuWebhook = server.url("/feishu").toString(),
            dingtalkWebhook = server.url("/dingtalk").toString(),
            wecomWebhook = server.url("/wecom").toString()
        )

        val results = dispatcher.dispatch(cfg, "每日汇总", "签到成功")
        assertTrue(results["feishu"]?.sent == true)
        assertTrue(results["dingtalk"]?.sent == true)
        assertTrue(results["wecom"]?.sent == true)

        val requests = listOf(server.takeRequest(), server.takeRequest(), server.takeRequest())
            .associateBy { it.path }

        val feishuJson = JSONObject(requests["/feishu"]!!.body.readUtf8())
        assertEquals("post", feishuJson.getString("msg_type"))
        assertEquals(
            "每日汇总",
            feishuJson.getJSONObject("content").getJSONObject("post").getJSONObject("zh_cn").getString("title")
        )

        val dingJson = JSONObject(requests["/dingtalk"]!!.body.readUtf8())
        assertEquals("markdown", dingJson.getString("msgtype"))
        assertEquals("每日汇总", dingJson.getJSONObject("markdown").getString("title"))

        val wecomJson = JSONObject(requests["/wecom"]!!.body.readUtf8())
        assertEquals("markdown", wecomJson.getString("msgtype"))
        assertTrue(wecomJson.getJSONObject("markdown").getString("content").contains("签到成功"))
    }

    @Test
    fun singleChannelFailureDoesNotBlockOtherChannelsAndMasksSecrets() = runTest {
        server.enqueue(MockResponse().setResponseCode(500).setBody("failed for SuperSecretBarkKey88"))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"ok":true}"""))
        val baseUrl = server.url("").toString().trimEnd('/')
        val dispatcher = NotificationDispatcher(fakeLocal, barkBaseUrl = baseUrl)
        val cfg = AppConfig(
            barkKey = "SuperSecretBarkKey88",
            feishuWebhook = server.url("/feishu").toString()
        )

        val results = dispatcher.dispatch(cfg, "告警", "测试异常", NotifyPriority.HIGH_ALERT)
        assertEquals(1, localPosts.size)
        assertEquals(NotifyPriority.HIGH_ALERT, localPosts.first().third)

        val barkRes = results["bark"]!!
        assertFalse(barkRes.sent)
        assertFalse("Secret leaked in error: ${barkRes.error}", barkRes.error.contains("SuperSecretBarkKey88"))
        assertTrue(results["feishu"]?.sent == true)
    }
}
