package io.github.lkyauto.lynkco.ui

data class OemGuide(
    val brandTitle: String,
    val keepAliveSteps: List<String>,
    val shizukuTips: String
)

object OemGuideHelper {

    fun isMainProcess(packageName: String, processName: String?): Boolean {
        if (processName.isNullOrBlank()) return true
        return processName == packageName
    }

    fun guideForManufacturer(manufacturer: String): OemGuide {
        val m = manufacturer.trim().lowercase()
        return when {
            m.contains("xiaomi") || m.contains("redmi") || m.contains("poco") -> OemGuide(
                brandTitle = "小米 / Redmi / HyperOS / MIUI",
                keepAliveSteps = listOf(
                    "设置 → 应用设置 → 应用管理 → 本应用 → 开启「自启动」",
                    "省电策略设为「无限制」",
                    "在最近任务中下拉锁定本应用卡片，避免夜间清理"
                ),
                shizukuTips = "开发者选项中务必同时开启「USB 调试」与「USB 调试（安全设置）」，否则 Shizuku 无法模拟点击，将自动降级为手动无障碍手势模式。"
            )
            m.contains("oppo") || m.contains("oneplus") || m.contains("realme") || m.contains("oplus") -> OemGuide(
                brandTitle = "OPPO / 一加 / 真我（ColorOS）",
                keepAliveSteps = listOf(
                    "设置 → 应用 → 自启动管理 → 允许本应用自启动",
                    "电池 → 耗电管理 → 允许完全后台行为",
                    "多任务界面点右上角菜单将本应用「锁定」"
                ),
                shizukuTips = "开发者选项最底部请关闭「禁止权限监控」（或开启「停用权限监控」），以允许 Shizuku 正常注入点击和切换临时无障碍。"
            )
            m.contains("vivo") || m.contains("iqoo") -> OemGuide(
                brandTitle = "vivo / iQOO（OriginOS）",
                keepAliveSteps = listOf(
                    "i 管家 → 应用管理 → 权限管理 → 自启动 → 允许本应用",
                    "电池 → 后台耗电管理 → 设为「允许后台高耗电」"
                ),
                shizukuTips = "开发者选项中需开启「USB 调试」及安全输入选项；若系统拦截模拟点击，可在系统无障碍设置中手动开启本应用作为降级兜底。"
            )
            m.contains("huawei") || m.contains("honor") -> OemGuide(
                brandTitle = "华为 / 荣耀（HarmonyOS / MagicOS）",
                keepAliveSteps = listOf(
                    "设置 → 应用和服务 → 应用启动管理 → 本应用关闭「自动管理」，改为「手动管理」并勾选允许自启动、关联启动、后台活动",
                    "忽略电池优化设为「允许」"
                ),
                shizukuTips = "开发者选项请开启「仅充电模式下允许 ADB 调试」与无线调试；本应用内置离线中文 OCR，不依赖 Google 服务（GMS）。"
            )
            m.contains("samsung") -> OemGuide(
                brandTitle = "三星（One UI）",
                keepAliveSteps = listOf(
                    "设置 → 应用程序 → 本应用 → 电池 → 设为「不受限制」",
                    "设置 → 电池和设备维护 → 电池 → 后台使用限制 → 将本应用加入「永不休眠的应用程序」"
                ),
                shizukuTips = "若使用 6 位 PIN 输满自动解锁，请在「解锁设置」中关闭「输完 PIN 后按回车确认」。"
            )
            m.contains("google") -> OemGuide(
                brandTitle = "Google Pixel / 原生 Android",
                keepAliveSteps = listOf(
                    "应用信息 → 电池用量 → 设为「不受限制」",
                    "确保已授予「精确闹钟」与「通知」权限"
                ),
                shizukuTips = "Pixel（含 Android 16/17）建议在「解锁设置」中将呼出密码框方式选为「确认键（KEYCODE_ENTER）」或保持默认上滑，并通过 5 秒实测验证。"
            )
            else -> OemGuide(
                brandTitle = "通用 Android 设备（${manufacturer.ifBlank { "未知品牌" }}）",
                keepAliveSteps = listOf(
                    "在系统电池设置中将本应用设为「不受限制 / 忽略电池优化」",
                    "开启「自启动」并允许发送通知与精确闹钟"
                ),
                shizukuTips = "重启手机后非 Root 设备需重新打开 Shizuku 通过无线调试激活一次；若 Shizuku 模拟点击受限，可在系统无障碍中手动开启本应用兜底。"
            )
        }
    }
}
