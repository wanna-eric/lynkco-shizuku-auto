package io.github.lkyauto.lynkco.rules

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class RulesAndSelectorTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun parseStripsPythonWeChatRatioTapAndEmitsWarning() {
        val pythonRulesFile = File("../src/ui_auto/rules.json")
        val raw = if (pythonRulesFile.exists()) {
            pythonRulesFile.readText(Charsets.UTF_8)
        } else {
            """
            {
              "schema_version": 1,
              "app_package": "com.lynkco.customer",
              "steps": {
                "complete_share": [
                  {"name": "tap_share_wechat_friend", "description": "微信好友"},
                  {"name": "wx_select", "required_package": "com.tencent.mm", "fallback_action": "ratio_tap"}
                ]
              }
            }
            """.trimIndent()
        }

        val parsed = RulesParser.parse(raw)
        val completeShare = parsed.document.steps["complete_share"].orEmpty()
        assertEquals(listOf("tap_share_wechat_friend"), completeShare.map { it.name })
        assertTrue("Expected warning for stripped WeChat ratio_tap steps", parsed.warnings.isNotEmpty())
        assertTrue(parsed.warnings.any { it.contains("ratio_tap") || it.contains("com.tencent.mm") })
        assertEquals("com.lynkco.customer", parsed.document.appPackage)
    }

    @Test(expected = IllegalArgumentException::class)
    fun parseRejectsInvalidJson() {
        RulesParser.parse("{ not valid json")
    }

    @Test
    fun selectorPriorityOrderAndClickableOnlyAndIndex() {
        val root = UiNode(
            className = "android.widget.FrameLayout",
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1080, 2400),
            children = listOf(
                UiNode(
                    resourceId = "com.lynkco.customer:id/card",
                    text = "卡片A",
                    contentDesc = "卡片描述A",
                    clickable = false,
                    packageName = "com.lynkco.customer",
                    bounds = NodeBounds(0, 100, 1080, 300)
                ),
                UiNode(
                    resourceId = "com.lynkco.customer:id/card",
                    text = "卡片B",
                    contentDesc = "卡片描述B",
                    clickable = true,
                    packageName = "com.lynkco.customer",
                    bounds = NodeBounds(0, 320, 1080, 520)
                ),
                UiNode(
                    resourceId = "com.lynkco.customer:id/card",
                    text = "跳过 3s",
                    contentDesc = "关闭弹窗",
                    clickable = true,
                    packageName = "com.lynkco.customer",
                    bounds = NodeBounds(0, 540, 1080, 740)
                )
            )
        )

        // Priority: resource_id wins over description/text
        val byId = SelectorEngine.matchRule(
            listOf(root),
            SelectorRule(
                name = "pick_second_clickable",
                resourceId = "com.lynkco.customer:id/card",
                text = "不存在的文本",
                clickableOnly = true,
                index = 1
            )
        )
        assertNotNull(byId)
        assertEquals("resource_id", byId!!.matchedBy)
        assertEquals("跳过 3s", byId.node.text)

        // Description match
        val byDesc = SelectorEngine.matchRule(
            listOf(root),
            SelectorRule(name = "desc_rule", description = "关闭弹窗")
        )
        assertEquals("description", byDesc?.matchedBy)

        // Text match
        val byText = SelectorEngine.matchRule(
            listOf(root),
            SelectorRule(name = "text_rule", text = "卡片B")
        )
        assertEquals("text", byText?.matchedBy)

        // Text regex match
        val byRegex = SelectorEngine.matchRule(
            listOf(root),
            SelectorRule(name = "regex_rule", textRegex = "^跳过(\\s*\\d+[sS秒]?)?$")
        )
        assertEquals("text_regex", byRegex?.matchedBy)
        assertEquals("跳过 3s", byRegex?.node?.text)
    }

    @Test
    fun lazyXpathEvaluationMatchesWhenSpecifiedAndSurvivesInvalidXpath() {
        val root = UiNode(
            className = "android.widget.LinearLayout",
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1080, 2400),
            children = listOf(
                UiNode(
                    resourceId = "com.lynkco.customer:id/btn_sign",
                    text = "立即签到",
                    className = "android.widget.TextView",
                    packageName = "com.lynkco.customer",
                    clickable = true,
                    bounds = NodeBounds(200, 800, 880, 920)
                )
            )
        )

        val matched = SelectorEngine.matchRule(
            listOf(root),
            SelectorRule(name = "xpath_sign", xpath = "//node[@text='立即签到']")
        )
        assertNotNull(matched)
        assertEquals("xpath", matched!!.matchedBy)
        assertEquals(540, matched.node.bounds.centerX)
        assertEquals(860, matched.node.bounds.centerY)

        val invalid = SelectorEngine.matchRule(
            listOf(root),
            SelectorRule(name = "bad_xpath", xpath = "///[[[broken")
        )
        assertNull(invalid)
    }

    @Test
    fun extractForegroundPackageIgnoresSystemUi() {
        val statusBar = UiNode(
            packageName = "com.android.systemui",
            bounds = NodeBounds(0, 0, 1080, 80)
        )
        val appWin = UiNode(
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 80, 1080, 2400),
            children = listOf(
                UiNode(packageName = "com.lynkco.customer", text = "首页"),
                UiNode(packageName = "com.lynkco.customer", text = "我的")
            )
        )
        assertEquals("com.lynkco.customer", SelectorEngine.extractForegroundPackage(listOf(statusBar, appWin)))
        assertEquals("", SelectorEngine.extractForegroundPackage(listOf(statusBar)))
    }

    @Test
    fun extractCardFingerprintAndPostTitle() {
        val cardBounds = NodeBounds(40, 400, 1040, 1200)
        val feedRoot = UiNode(
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1080, 2400),
            children = listOf(
                UiNode(
                    resourceId = "com.lynkco.customer:id/ll_parent",
                    packageName = "com.lynkco.customer",
                    bounds = cardBounds,
                    clickable = true,
                    children = listOf(
                        UiNode(text = "关注", className = "android.widget.TextView", bounds = NodeBounds(900, 420, 1000, 460)),
                        UiNode(text = "领克08春季自驾游攻略分享", className = "android.widget.TextView", bounds = NodeBounds(60, 500, 960, 580)),
                        UiNode(text = "2小时前", className = "android.widget.TextView", bounds = NodeBounds(60, 600, 240, 640))
                    )
                )
            )
        )

        val fp = SelectorEngine.extractCardFingerprint(listOf(feedRoot), "com.lynkco.customer:id/ll_parent", cardBounds)
        assertTrue(fp.contains("领克08春季自驾游攻略分享"))
        assertFalse(fp.contains("关注"))

        val postRoot = UiNode(
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1080, 2400),
            children = listOf(
                UiNode(text = "分享", className = "android.widget.TextView", bounds = NodeBounds(900, 100, 1000, 150)),
                UiNode(text = "留下你的精彩回复", className = "android.widget.TextView", bounds = NodeBounds(100, 2200, 600, 2280)),
                UiNode(text = "提车半年真实用车体验与油耗汇报", className = "android.widget.TextView", bounds = NodeBounds(60, 260, 1020, 360))
            )
        )
        assertEquals("提车半年真实用车体验与油耗汇报", SelectorEngine.extractPostTitle(listOf(postRoot)))

        // Real-device regression: upper article title MUST beat a longer comment further down the page
        // AND must ignore com.android.systemui status-bar notification nodes
        val realPostRoot = UiNode(
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1080, 2400),
            children = listOf(
                UiNode(contentDesc = "领克自动签到通知：", packageName = "com.android.systemui", bounds = NodeBounds(171, 3, 237, 199)),
                UiNode(text = "Co客大会福利专区上线：十周年先把福利给到Co客！", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(60, 1140, 1020, 1280)),
                UiNode(text = "Co:club同学", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(200, 1340, 500, 1390)),
                UiNode(text = "倒计时ing！一边蹲十周年福利，一边期待900L发布会，希望能看到更多重磅消息！", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(140, 1850, 1000, 2020))
            )
        )
        assertEquals(
            "Co客大会福利专区上线：十周年先把福利给到Co客！",
            SelectorEngine.extractPostTitle(listOf(realPostRoot))
        )
    }

    @Test
    fun rulesRepositoryHotOverrideAndReset() {
        val defaultJson = File("src/main/assets/rules_default.json").readText(Charsets.UTF_8)
        val overrideFile = File(tempFolder.root, "rules_override.json")
        val repo = RulesRepository({ defaultJson }, overrideFile)

        assertFalse(repo.hasOverride())
        assertEquals("com.lynkco.customer", repo.load().document.appPackage)

        val customJson = """
            {
              "schema_version": 1,
              "description": "custom rules",
              "app_package": "com.lynkco.customer",
              "steps": {
                "do_sign": [{"name": "custom_sign", "text": "一键签到"}],
                "complete_share": [
                  {"name": "tap_share_wechat_friend", "description": "微信好友"},
                  {"name": "legacy_wx", "required_package": "com.tencent.mm", "fallback_action": "ratio_tap"}
                ]
              }
            }
        """.trimIndent()

        val saved = repo.saveOverride(customJson)
        assertTrue(repo.hasOverride())
        assertTrue(saved.warnings.isNotEmpty())
        assertEquals("一键签到", repo.load().document.steps["do_sign"]?.firstOrNull()?.text)

        repo.resetToDefault()
        assertFalse(repo.hasOverride())
        assertEquals("立即签到", repo.load().document.steps["do_sign"]?.firstOrNull()?.text)
    }

    @Test
    fun v433WhiteUiPostBottomShareButtonAndTextBasedShareSheetMatch() {
        // Exact v4.3.3 white-UI post detail bottom bar captured from Pixel 9 Pro XL (1344x2992)
        val postV433 = UiNode(
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1344, 2920),
            children = listOf(
                UiNode(text = "\ue61a", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(1146, 171, 1278, 303)),
                UiNode(text = "留下你的精彩回复", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(132, 2709, 477, 2793)),
                UiNode(text = "base64star", className = "android.widget.Image", packageName = "com.lynkco.customer", bounds = NodeBounds(627, 2715, 702, 2790)),
                UiNode(text = "99", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(714, 2724, 765, 2778)),
                UiNode(text = "resize,w_750", className = "android.widget.Image", packageName = "com.lynkco.customer", bounds = NodeBounds(849, 2715, 924, 2790)),
                UiNode(text = "2311", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(933, 2724, 1035, 2778)),
                UiNode(text = "resize,w_750", className = "android.widget.Image", packageName = "com.lynkco.customer", bounds = NodeBounds(1089, 2715, 1164, 2790)),
                UiNode(text = "9431", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(1173, 2724, 1275, 2778))
            )
        )
        val shareBtn = SelectorEngine.findPostBottomShareButton(listOf(postV433), 1344, 2992)
        assertNotNull("Must locate v4.3.3 rightmost bottom-bar share image icon", shareBtn)
        assertEquals(1126, shareBtn!!.node.bounds.centerX)
        assertEquals(2752, shareBtn.node.bounds.centerY)

        // Verify bundled rules_default.json matches v4.3.3 text-based "微信好友" & "分享到"
        val defaultJson = File("src/main/assets/rules_default.json").readText(Charsets.UTF_8)
        val doc = RulesParser.parse(defaultJson).document
        val shareSheetV433 = UiNode(
            packageName = "com.lynkco.customer",
            bounds = NodeBounds(0, 0, 1344, 2920),
            children = listOf(
                UiNode(text = "分享到", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(585, 2073, 759, 2145)),
                UiNode(text = "微信好友", className = "android.widget.TextView", packageName = "com.lynkco.customer", bounds = NodeBounds(435, 2442, 609, 2493))
            )
        )
        val wxRule = doc.steps["complete_share"]!!.first()
        val wxHit = SelectorEngine.matchRule(listOf(shareSheetV433), wxRule)
        assertNotNull("Bundled tap_share_wechat_friend must match v4.3.3 text='微信好友'", wxHit)
        assertTrue(doc.popupExcludeMarkers.any { SelectorEngine.matchRule(listOf(shareSheetV433), it) != null })
    }
}
