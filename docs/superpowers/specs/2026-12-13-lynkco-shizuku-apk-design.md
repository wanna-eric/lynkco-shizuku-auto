# 领克 App 每日签到与分享独立安卓 APK（Shizuku 版）设计文档

- **日期**：2026-12-13
- **状态**：已批准（2026-12-13）
- **目标模块**：`android/`（独立原生 Kotlin Android 工程；现有 `src/`、`scripts/`、`tests/` Python/Termux 链路保持原样不受影响）

---

## 1. 背景、目标与意图（Intent & Why）

现有项目通过 `src/ui_auto/`（Python + `adbutils` + `uiautomator2` + Termux `cron` + mDNS 回环 ADB）实现了领克 App 每日自动亮屏解锁、弹窗清障、签到、微信分享帖子、自动息屏与 Bark 推送，但存在明显使用门槛：
1. 依赖电脑端 `deploy_to_pixel.ps1` 部署或手机端 Termux 安装 Python、编译依赖与维护回环 ADB 端口；
2. 现有 `src/ui_auto/rules.json` 的微信分享步骤绑定了 Pixel 9 Pro XL 的固定比例坐标，且盲点微信最近聊天第 1 位，在多品牌/多分辨率/折叠屏设备上极易点偏或误发联系人。

**核心意图**：构建一款面向公开领克车主发布的**零 PC 部署、开箱引导式原生安卓 APK**，通过 **Shizuku** 获取 `shell`（UID 2000）权限，在各品牌、各分辨率及不同屏幕比例的安卓设备上稳定复刻并超越现有签到与微信分享闭环。

### 1.1 目标（Goals）
- **零 PC 独立运行**：车主只需下载安装 APK，跟随应用内 4 步开箱向导完成 Shizuku 授权、保活/闹钟权限与任务配置即可投入每日自动运行。
- **全机型/多比例可靠运行**：
  - 领克 App 内基于实时控件树匹配（复用现有 `rules.json` Schema，天然跨分辨率）。
  - 微信内（因微信 8.0.52+ 对第三方隐藏无障碍节点）提供 **离线中文 OCR 识字 + 4 点可视化标定** 双引擎互为兜底与可选模式，支持非 GMS 国产手机（华为/小米/OPPO/vivo/荣耀等）与 Pixel（含 Android 17）。
- **实体机安全零退化**：保留单次 PIN 解锁硬限护栏（失败立即中止并告警，绝不循环输密锁机）、弹窗免疫白名单、当日幂等防重锁、任务后仅对自动解锁设备执行 `KEYCODE_SLEEP` 息屏，以及**绝不盲点未标定坐标误发微信真人**的硬红线。
- **开箱即用的观测与维护能力**：App 内提供运行日志、失败现场（XML + 截屏）查看与导出、一键试跑，以及外部 `rules.json` 热导入覆盖（领克 App 改版无需重编 APK）。

### 1.2 非目标（Non-Goals）
- **不整合旧协议 API 链路（`src/lynkco/`）**：普通车主无需抓包/提取 `refreshToken`/过滑块，仅做稳定可靠的 UI 自动化链路。
- **不引入云端服务器、账号体系或数据上报**：全部配置、日志与运行态数据仅存本机。
- **不绕过非 Root 重启后的 Shizuku 激活限制**：非 Root 设备重启后仍需用户按引导重新激活一次 Shizuku（但 App 会在定时触发检测到 Shizuku 离线时主动推送告警，杜绝静默失效）。
- **首版不支持微信双开 / 应用分身选择器（已确认）**：首版聚焦单微信实例；若在点击「微信好友」后检测到系统/厂商分身选择器弹窗而非 `com.tencent.mm`，直接安全中止并提示「暂不支持微信双开选择器，建议关闭分身或切换仅签到模式」（双开适配留待 V2）。
- **不依赖 Root 权限或 Google Play 服务（GMS）**：所有核心能力在无 Root、无 GMS 的国内安卓机上完整可用。

### 1.3 反目标（Anti-Goals：出现即视为设计失败）
- 绝不在用户未明确配置或未标定时盲点微信屏幕坐标导致给随机联系人发消息。
- 绝不在启用/关闭本 App 临时无障碍服务时清空或破坏用户原本开启的其他无障碍服务（如 TalkBack、李跳跳等）。
- 绝不在 APK、内置规则或日志中残留任何开发者个人设备序列号、明文 PIN 或推送密钥。
- 绝不通过伪装系统无障碍服务类名（如 `SelectToSpeakService`）来对抗微信检测（脆弱且易引发 ROM 异常）。

---

## 2. 约束条件（Constraints）

- **系统版本范围**：`minSdk = 29`（Android 10，覆盖绝大多数在用设备及 Shizuku 无线调试机型），`targetSdk = 35` / `compileSdk = 35`（同时显式兼容 Android 16/17 行为差异，避免触碰隐藏 API 漂移）。
- **权限来源**：Shizuku API v13（`dev.rikka.shizuku:api:13.1.5` + `provider:13.1.5`），仅使用官方推荐的 **`UserService`（AIDL）** 模式，不使用已废弃的 `Shizuku.newProcess()`。
- **离线 OCR 约束**：使用静态打包版 `com.google.mlkit:text-recognition-chinese`（严禁使用依赖 Play Services 的 `com.google.android.gms:play-services-mlkit-*`），确保无 GMS 国产机全离线可用；主发布包针对 `arm64-v8a`（当前主流 64 位机型，总包体积约 15 MB 内），同时保留 Gradle 开关支持打全架构通用包。
- **仓库隔离约束**：新建独立 `android/` 子工程，不得破坏现有 Python 源码、脚本及 49 个离线单元测试。

---

## 3. 架构方案对比与最终选型（Approaches）

### 3.1 核心执行层对比（已确定由设计方选择最稳路线）
| 候选方案 | 核心机制 | 优缺点与取舍 | 结论 |
| --- | --- | --- | --- |
| **A. Python 打包进 APK（Chaquopy/Kivy）** | 封装现有 Python 脚本 | `adbutils`/`uiautomator2` 仍走 ADB TCP 端口，无法直连 Shizuku Binder；APK 膨胀 50MB+ 且后台保活差 | **淘汰** |
| **B. 原生 Kotlin + 纯 Shizuku（`UiAutomationConnection` 或 `uiautomator dump`）** | 不使用无障碍服务 | `UiAutomationConnection` 强依赖系统隐藏 API，Android 17 等大版本极易 `NoSuchMethodError`；`uiautomator dump` 慢（1~3s）且动画页频繁 `could not get idle state` | **淘汰** |
| **C. 原生 Kotlin + Shizuku `UserService` + 任务期按需启停本 App `AccessibilityService`（带受限国产 ROM 手动无障碍降级兜底）** | 默认由 Shizuku 管特权操作与临时开关无障碍；若国产 ROM 拦截 Shizuku 改系统设置或 `input` 注入，降级复用用户手动开启的无障碍与 `dispatchGesture` 点击 | 既保持默认零隐藏 API 漂移与平时零常驻无障碍，又避免未开启小米「安全调试」等开关的国产机直接不可用 | **采纳（已确认）** |

### 3.2 微信跨分辨率分享路线对比（用户明确要求：方案 1 与方案 2 全部实现，互为兜底与选项）
领克 `share_sheet` 虽然有「复制链接」，但经实测浏览器打开无法完成分享积分，**必须在微信内转发并点开卡片**；而微信 8.0.52+ 对第三方无障碍返回空节点（见 `workspace/ui_dumps/20261127_234509_wx_select/nodes_summary.json`）。因此同时实现两套跨分辨率引擎并相互辅助：

1. **引擎 1：离线中文 OCR 识字定位（默认优先）**
   - 通过 Shizuku `screencap` 截屏并由本地离线 ML Kit 中文 OCR 识别屏幕文本坐标，按文字精确匹配目标聊天（默认「文件传输助手」）、`发送`、`留在微信` 以及聊天页底部刚发送的文章卡片。
   - 优点：零标定、开箱即用、适配任意比例/折叠屏/字体缩放，且找不到目标聊天名称即安全中止，绝不误发联系人。
2. **引擎 2：可视化 4 点截屏标定（兜底 + 可选主模式）**
   - 用户在 App 内通过「通知栏快捷截屏引导会话（无需离开微信分享弹窗栈）」或「从相册导入截图」完成 4 个微信界面的可视化点选标定（记录归一化比例坐标 `(rx, ry)` 及标定时的分辨率/宽高比指纹），无需敏感悬浮窗权限（`SYSTEM_ALERT_WINDOW`）。
   - 优点：完全不依赖 OCR 识字结果，在极端深色主题、微信改文案或自定义生僻字聊天名时稳定兜底。

**用户最终选型（双引擎协同模式）**：
- **智能模式（默认推荐）**：`OCR 优先 → 受控回退已标定坐标`：
  - 步骤 2~4（固定确认弹窗与已进入目标聊天的消息页）：OCR 失败时，若存在有效标定且屏幕宽高比偏差 ≤ 8%，自动回退已标定坐标。
  - 步骤 1（选择聊天，防误发优先）：OCR 未找到目标聊天名（默认 `文件传输助手`）时，先在最近聊天列表向下滚动并重扫 OCR（最多 2 次）；若仍未找到且 OCR 正常出字，**默认安全中止**，仅当 OCR 完全无法出字/异常，或用户显式勾选「我已置顶目标聊天，允许 Step 1 回退标定点 1」且存在有效标定时才允许回退。
- **纯 OCR 模式**：仅使用离线 OCR（含步骤 1 滚动重扫），不触碰任何标定坐标。
- **纯标定坐标模式**：直接使用用户标定的 4 个比例坐标（未完成标定时引导先标定，绝不提供硬编码默认坐标）。
- **仅签到模式**：跳过整个帖子分享步骤，只执行领克每日签到。

---

## 4. 系统架构与核心模块设计

### 4.1 目录与包结构（`android/`）
包名（设计方决策）：`io.github.lkyauto.lynkco`（或用户指定的 `applicationId`，构建前可一键修改）。

```text
android/
├── build.gradle.kts / settings.gradle.kts / gradle.properties
├── gradle/wrapper/
└── app/
    ├── build.gradle.kts
    └── src/
        ├── main/
        │   ├── AndroidManifest.xml
        │   ├── aidl/io/github/lkyauto/lynkco/shizuku/IShellUserService.aidl
        │   ├── assets/rules_default.json          # 脱敏版内置规则（schema_version=1）
        │   ├── res/xml/accessibility_service_config.xml
        │   └── java/io/github/lkyauto/lynkco/
        │       ├── shizuku/       # ShizukuBridge, ShellUserService, AccessibilityGuard
        │       ├── a11y/          # LynkCoAccessibilityService, NodeTreeSnapshotter
        │       ├── rules/         # RulesSchema, RulesRepository, SelectorEngine
        │       ├── ocr/           # OfflineOcrEngine, WeChatOcrLocator
        │       ├── calibration/   # CalibrationStore, WeChatCalibrator
        │       ├── engine/        # DeviceController, UnlockController, PopupInterceptor,
        │       │                  # WeChatShareExecutor, DailyWorkflowEngine
        │       ├── state/         # EncryptedConfigStore, DailyDoneStore, RunArchiveStore
        │       ├── scheduler/     # DailyAlarmScheduler, DailyAlarmReceiver,
        │       │                  # BootRescheduleReceiver, AutomationForegroundService
        │       ├── notify/        # NotificationDispatcher (Local/Bark/Feishu/DingTalk/WeCom)
        │       └── ui/            # OnboardingFlow, DashboardScreen, CalibrationScreen,
        │                          # RunHistoryScreen, SettingsScreen, RulesEditorScreen
        └── test/                  # JVM 离线单元测试（规则/状态机/解锁/OCR匹配/标定/通知/防重锁）
```

### 4.2 特权控制层（Shizuku `UserService`）
定义 `IShellUserService.aidl` 运行在 Shizuku 托管的 UID 2000 独立进程中，提供最小化原子能力：
- `exec(cmd: String, timeoutMs: Long): ShellExecResult`（执行 `dumpsys power/window policy/trust`、`input keyevent/tap/swipe`、`am start`、`wm size`、`cmd appops`、`settings get/put secure`）
- `captureScreen(outputPath: String): Boolean`（通过 `screencap -p` 写至 `/data/local/tmp/lky_cap.png` 或由 `UserService` 读取字节流通过共享临时文件/ParcelFileDescriptor 传回主进程，避免 `/sdcard` 权限和 SELinux 写入 App 私有目录限制！）
  - **关键实现细节（设计方决策）**：Android 11+ 上 UID 2000 `shell` 进程受 SELinux 约束，可能无法直接写入普通 App 的 `/data/data/<pkg>/files/`。因此 `IShellUserService` 提供 `captureScreenBytes(): ByteArray`（通过 `screencap -p` 管道直读 PNG 字节流返回，或在超过 Binder 1MB 限制时通过 `ParcelFileDescriptor` 管道流式传回主进程！）。**强烈选用 `ParcelFileDescriptor.createPipe()` 流式传输 PNG**，彻底杜绝大分辨率截图触发 `TransactionTooLargeException`（1MB Binder 限制）！
- `getScreenSize(): IntArray`（`wm size` 解析真实物理/Override 分辨率）
- `destroy(): Unit`（清理退出）

**Shizuku 状态监控与防静默失效**：
- 每次任务启动先执行 `Shizuku.pingBinder()` 与 `Shizuku.checkSelfPermission()`。
- 若 Shizuku 未启动或未授权：立即写入失败记录，并触发本地通知 + 已配置的 Bark/Webhook 推送告警（提示「Shizuku 未运行，若刚重启手机请打开 Shizuku 重新启动」），不尝试唤醒屏幕。

### 4.3 按需临时无障碍服务（`AccessibilityGuard`）与国产 ROM 降级兜底
**默认模式（Shizuku 临时启停）**：仅在需要读取领克 App 控件树的任务窗口期临时启用，平时保持关闭：
1. **启用前检测与准备（`enableTemporarily()`）**：
   - 先检测 `LynkCoAccessibilityService.isConnected`：若**任务启动前已处于连接态**（说明用户主动手动常驻开启，例如受限国产 ROM 降级场景），记录 `ownedByCurrentRun = false`，直接复用，**退出时绝不擅自关闭用户手动开启的无障碍服务**。
   - 若未连接，执行 `cmd appops set <pkg> ACCESS_RESTRICTED_SETTINGS allow`（兼容 Android 13–17 侧载受限设置），再读取当前 `settings get secure enabled_accessibility_services` 与 `accessibility_enabled`，按 `:` 拆分为有序去重列表，记录 `ownedByCurrentRun = true` 以及持久化 `pending_a11y_cleanup = true` 标记。
   - **仅追加** `<pkg>/<serviceClass>` 到列表末尾并写回，再将 `accessibility_enabled` 置 `1`。
   - 轮询等待 `LynkCoAccessibilityService.isConnected` 在 5 秒内变为 `true`；若 `settings put secure` 被国产 ROM 抛出 `SecurityException`/静默拒绝，抛出带明确引导的异常提示用户：开启对应品牌开发者安全开关，或改用「手动开启常驻无障碍」降级模式。
2. **退出清理（`disableAndRestore()`，必须在 `finally` 中执行）**：
   - 仅当 `ownedByCurrentRun == true` 时执行关闭：**重新读取**当前 `enabled_accessibility_services`（防止任务期间用户或其他工具改动列表），仅剔除本 App 的 `<pkg>/<serviceClass>` 后写回；仅当剩余列表为空且启用前原状态也为关闭时，才将 `accessibility_enabled` 恢复为 `0`（若用户原本有其他无障碍服务，绝对保持 `accessibility_enabled = 1`）。
   - 清除 `pending_a11y_cleanup` 标记。
3. **崩溃自愈**：若进程意外被杀导致 `finally` 未执行，下次打开 App 或 `BOOT_COMPLETED` 检测到 `pending_a11y_cleanup == true` 且 Shizuku 在线时，自动补做一次 `disableAndRestore()`。
4. **双后端输入注入降级（`DeviceController`，已确认）**：
   - 常规优先通过 Shizuku `UserService` 执行 `input tap / swipe / keyevent`。
   - 若在小米/OPPO/vivo/华为等国产 ROM 上 `input` 返回 `SecurityException` 或 `INJECT_EVENTS` 拒绝，且 `LynkCoAccessibilityService` 当前处于连接状态，**应用内操作自动降级**为 `AccessibilityService.dispatchGesture()`（点击/滑动）与 `performGlobalAction(GLOBAL_ACTION_BACK)`（返回），Shizuku 继续负责截屏、`dumpsys` 与 `am start`（并在向导第 1 步实测探针中明确告知当前处于「Shizuku 完整模式」还是「Shizuku + 无障碍手势降级模式」；注意锁屏 PIN 注入仍必须依赖 Shizuku `input keyevent`，降级模式下自动提示使用「锁屏跳过」或先开启厂商安全调试开关）。
5. **控件树快照**：`NodeTreeSnapshotter` 遍历 `AccessibilityService.windows`（支持弹窗/Dialog 多窗口，不仅限于 `rootInActiveWindow`），按与 Android UIAutomator 一致的字段（`resource-id`、`text`、`content-desc`、`class`、`package`、`clickable`、`enabled`、`bounds`）构建内存树，同时可序列化为标准 XML 供失败归档与外部调试。

### 4.4 规则引擎与弹窗免疫拦截器（兼容现有 `rules.json`）
- 内置 `assets/rules_default.json`：完整继承 `src/ui_auto/rules.json` 中领克 App 的所有页面标记、步骤规则、弹窗免疫白名单（`popup_exclude_markers`）与清障规则（`popup_dismiss_rules`），**移除个人设备序列号与 Pixel 微信固定比例坐标**。
- **热导入兼容契约（设计方决策）**：
  - 用户可直接导入 Python 仓库或社区维护的 `rules.json`（含 `schema_version=1`）。
  - 导入与解析阶段，对于 `steps.complete_share` 中 `required_package == "com.tencent.mm"` 或纯 `ratio_tap` 的微信硬编码坐标条目，**一律自动忽略/剥离并给出非阻塞提示**，点击 `tap_share_wechat_friend` 后统一交由 `WeChatShareExecutor`（OCR / 本机标定）接管，既保持与 Python 规则库互通，又绝不触发盲点固定坐标。
  - 匹配优先级保持 `resource_id > description (content-desc) > text > text_regex > xpath`：前 4 项直接对 `NodeTreeSnapshotter` 内存树零开销匹配；仅当规则显式包含非空 `xpath` 时才惰性序列化 DOM 并通过标准库 `javax.xml.xpath` 求值，兼顾毫秒级性能与 100% Schema 兼容。
- 外部热覆盖：用户可在 App「规则管理」导入/粘贴新版 JSON（校验 Schema 后落盘覆盖生效，随时可一键「恢复内置默认规则」）。
- `PopupInterceptor`：步骤前预清理 + 查找超时先清障再重试 + 全局/单规则白名单防误关 + 未识别阻塞页自动归档 XML 与截屏。

### 4.5 微信分享双引擎（OCR + 4 点标定互为兜底）

进入 `POST_SHARE` 阶段后：
1. **领克内选贴（全控件树，与现有逻辑一致）**：
   - 离开签到页 → 点击探索 Tab → 点击帖子卡片（支持卡片文本指纹去重、遇到无分享图标的帖子自动返回并下滑切换下一张卡片，最多重试 `maxFallbackRetries + 1` 次）。
   - **进入帖子页后、点分享图标前**：从领克控件树提取当前帖子标题文本（前 6~15 字关键词，供后续微信聊天页精准识别刚发出的卡片）。
   - 点击分享图标 → 点击 `微信好友` → 等待前台包名变为 `com.tencent.mm`（优先通过 `dumpsys activity activities` / `dumpsys window displays` 的 `mCurrentFocus` / `topResumedActivity` 识别微信前台，不依赖微信无障碍节点；若检测到系统/厂商分身选择器弹窗且超时未进入 `com.tencent.mm`，明确报错提示首版暂不支持微信双开选择器）。
2. **微信内 4 步执行（`WeChatShareExecutor`）**：
   每一步均先验证前台包名确为 `com.tencent.mm`，再根据用户选择的模式（`SMART_OCR_FIRST` / `OCR_ONLY` / `CALIBRATED_ONLY`）解析点击坐标：

   | 步骤 | 目标语义 | OCR 定位策略（引擎 1） | 标定坐标策略（引擎 2） | 安全护栏 |
   | --- | --- | --- | --- | --- |
   | Step 1 | 选择目标聊天（默认 `文件传输助手`） | 全屏 OCR 匹配用户配置的聊天名（兼容「最近转发」横向截断如 `文件传输` 前缀匹配，忽略顶部状态栏 `y < 8%`）；首屏未命中时自动向下滚动「最近聊天」重扫最多 2 次 | 读取已标定点 1 `(rx1, ry1)` 映射当前屏幕宽高 | **防误发红线（已确认）**：滚动重扫后仍未找到且 OCR 正常识别到了其他文字时，**默认安全中止**；仅当 OCR 返回空/异常，或用户显式勾选「已置顶目标聊天，允许 Step 1 回退标定点 1」且有有效标定时，才允许在 `SMART` 模式下回退标定点 1 |
   | Step 2 | 转发确认弹窗点「发送」 | 在屏幕下半区或弹窗区域匹配精确文本 `发送`（排除 `发送给`、`已发送`） | 读取已标定点 2 `(rx2, ry2)` | 若 OCR 命中多处，优先取靠近弹窗右下角的按钮；`SMART` 下可安全回退有效标定点 2 |
   | Step 3 | 发送成功弹窗点「留在微信」 | 匹配文本 `留在微信` | 读取已标定点 3 `(rx3, ry3)` | 若等待超时前已自动进入聊天页（兼容微信弹窗样式变更），通过检测到目标聊天名标题直接放行进入 Step 4；`SMART` 下可安全回退有效标定点 3 |
   | Step 4 | 聊天页点开刚发出的分享卡片 | 优先在聊天消息区（`y ∈ [15%, 86%]`）匹配刚抓取的**领克帖子标题关键词**（取最靠近底部的一个命中块）；其次匹配含 `领克` 的最底部消息块 | 读取已标定点 4 `(rx4, ry4)` | 点击后等待 4.0 秒让微信内置页完成加载与分享上报，再切回 `com.lynkco.customer`；`SMART` 下可安全回退有效标定点 4 |

3. **微信 4 点可视化标定向导（零悬浮窗权限，设计方决策）**：
   因为微信步骤 1~3 属于由领克唤起的 **WeChat Share SDK 临时弹窗栈**（直接 `am start com.tencent.mm` 无法复现且切回本 App 会打断分享栈），标定采集采用以下两种不打断微信栈的方式：
   - **采集方式 A（推荐：通知栏快捷截屏引导会话）**：用户点击「开始引导截屏」后，App 启动常驻通知（带 **「截取步骤 1/4」→「2/4」→「3/4」→「4/4」** 通知按钮）并可选自动打开领克 App；用户在领克正常点一次「分享 → 微信好友」，在微信的 4 个对应画面上依次下拉通知栏点一下「截取步骤 X/4」，后台通过 Shizuku 立即 `screencap` 保存并震动提示（全程不切离微信、不打断分享弹窗栈）；4 张集齐后点击通知回到本 App 一次性点选标定。
   - **采集方式 B（相册导入截图）**：用户自己先在微信截好图，直接在 App 内逐张选图加载。
   - 用户在截图上用手指点击目标按钮（支持双指缩放微调，屏幕显示红十字与归一化比例），点「确认此点」保存。
   - 保存时同步记录 `calibratedWidth`、`calibratedHeight`、`aspectRatio`。运行时若检测到当前屏幕宽高比与标定时偏差超过 **8%**（例如折叠屏在展开态标定、却在折叠态运行），在 `SMART` 模式下禁用过时标定回退并在日志/通知提示重新标定，在 `CALIBRATED_ONLY` 模式下直接安全中止。

### 4.6 多品牌锁屏检测、解锁与息屏闭环
- **锁屏状态综合判断**：结合 `PowerManager.isInteractive` + `KeyguardManager.isKeyguardLocked` / `isDeviceLocked` + Shizuku `dumpsys power / window policy / trust` 交叉确认。
- **三种解锁模式**：
  1. **`ABORT`（默认，面向公开用户的最安全选项）**：锁屏/息屏时直接安全中止并发送轻量提示，不存任何密码。
  2. **`SWIPE`**：无锁屏密码设备，亮屏（`KEYCODE_WAKEUP 224`）→ 避开屏下指纹区上滑（`x=22%, y=82%->25%`）→ 复检解锁态。
  3. **`PIN`（严格单次尝试护栏）**：
     - 提供两项兼容多品牌 ROM 的可选项（附开箱一键实测按钮）：
       - **呼出密码界面方式**：`自动（先上滑，适合多数国产 ROM）` / `确认键（KEYCODE_ENTER，适合 Pixel/原生）`。
       - **输完 PIN 后按回车确认**：默认开启，可在「输满 6 位自动解锁」的机型（部分 MIUI/ColorOS/OneUI）中关闭，避免误触桌面图标。
     - **硬性单次尝试护栏 + 跨天熔断机制（已确认）**：
       - 单次任务只允许注入 1 次 PIN 按键序列（`KEYCODE_0..9`），1.5 秒后复检仍锁屏则立即抛出 `UnlockFailedException` 中止全部后续流程并发送高优先级告警，**绝不重试**。
       - **首次失败立即跨天熔断**：将加密配置中的 `pinCircuitBreakerTripped = true` 持久化，后续定时任务自动降级按「锁屏跳过（`ABORT`）」处理并在主页顶部显示醒目熔断横幅，**直到用户主动回到 App 重新确认/修改 PIN 或通过一键实测解锁后才解除熔断**，彻底杜绝手机改密码忘同步导致多天累计输错锁机。
- **自动息屏**：仅当本次任务由 App 自动解锁成功且开启了「完成后自动息屏（默认开）」时，在 `finally` 中调用 `input keyevent 223`（`KEYCODE_SLEEP`）。

### 4.7 定时调度、防休眠与当日幂等锁
- **当日幂等锁（`daily_done.json`）**：与现有 `src/ui_auto/daily_state.py` 语义完全一致——开启分享时仅当「签到成功/已签到」且「分享成功」才写入当日完成锁；开启「仅签到模式」时仅当「签到成功/已签到」即写入。定时触发时**先查当日锁**，已完成则直接结束（零 Shizuku 调用、零亮屏），可选发送轻量跳过通知。
- **精确闹钟与前台服务**：
  - 使用 `AlarmManager.setAlarmClock()` 注册每日定时（例如默认 06:30，用户可自由修改时间，也可开启「失败后当日 1 次延迟重试」如 +30 分钟，仅对非解锁失败类瞬时异常生效！）。
  - 闹钟触发 `DailyAlarmReceiver` 后立即调用 `startForegroundService()` 启动 `AutomationForegroundService`（声明 `foregroundServiceType="specialUse"`），获取带超时保护的 `PARTIAL_WAKE_LOCK`（最长 5 分钟强制释放防漏电），并在任务开始前即安排好次日闹钟。
  - 注册 `BOOT_COMPLETED`、`TIME_SET`、`TIMEZONE_CHANGED`、`ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` 广播接收器，确保重启/改时区/补授权后自动重建每日闹钟。

### 4.8 通知与隐私安全
- **本地系统通知（零配置默认开启）**：高优先级告警通道（解锁失败 / Shizuku 离线 / 任务异常）+ 常规结果通道（每日签到与分享汇总，附 Co 积分与能量体读数）。
- **外部推送渠道（复用 `src/lynkco/notify.py` 语义）**：完整支持 **Bark（GET/POST + group/ttl/icon）**、**飞书**、**钉钉**、**企业微信**，所有渠道均提供「一键测试推送」按钮，单渠道失败不影响主流程与本地存档。
- **本地加密与脱敏**：
  - PIN、Bark Key、各 Webhook URL 通过 Android Keystore AES-256-GCM 加密后持久化在 App 私有目录（禁止系统备份 `android:allowBackup="false"`）。
  - 日志引擎全局注册敏感串自动打码（PIN、Key、Webhook 绝不出现在任何日志或导出的错误包中）。

### 4.9 零 PC 开箱引导与核心页面（Material 3 + Jetpack Compose）
1. **4 步开箱向导（首次启动进入，可随时从主页再次查看自检项）**：
   - **第 1 步 · Shizuku 连接**：实时显示「未安装 / 已安装未启动 / 未授权 / 已就绪」状态；提供「下载/打开 Shizuku」「一键请求授权」「测试连接」按钮，以及「重启后如何无线调试激活 Shizuku」图文折叠说明。
   - **第 2 步 · 定时与后台保活**：逐项检测并一键跳转系统设置——`通知权限`、`精确闹钟权限`、`忽略电池优化`；识别 `Build.MANUFACTURER` 自动展示对应品牌（小米/OPPO/vivo/华为/荣耀/三星/Pixel）的「自启动/后台锁定」快捷提示。
   - **第 3 步 · 签到、解锁与微信分享配置**：
     - 定时时间选择器（默认 06:30）。
     - 解锁模式（默认「锁屏跳过」；选 PIN 时弹出安全说明并支持「5 秒后息屏实测解锁」）。
     - 微信分享模式（默认「智能模式：OCR 优先 + 标定兜底」，默认目标聊天「文件传输助手」，提示用户可在微信置顶「文件传输助手」；可随时切换为「仅签到」或直接进入「4 点标定」）。
     - 可选配置 Bark / 飞书 / 钉钉 / 企微通知（默认已有本地通知，可跳过）。
   - **第 4 步 · 一键试跑验收**：点击「立即执行一次完整测试」，实时显示当前状态机阶段（启动领克 → 清障 → 签到 → 微信分享 → 汇总），成功后正式进入主页。
2. **主页（Dashboard）**：
   - 顶部状态卡：今日签到/分享完成徽章、下次定时时间、Shizuku 在线灯。
   - 快捷操作：立即执行（自动遵守当日锁）、强制重跑、仅签到执行、微信 4 点标定入口。
   - 最近执行记录：展示每次执行的阶段轨迹、清障次数、Co 积分/能量体、失败原因、失败 XML 与截屏预览及「一键导出诊断包（脱敏 ZIP）」方便反馈适配。
3. **设置与规则管理**：
   - 修改全部配置项、测试推送、导入/编辑/重置 `rules.json`、一键查看或清除历史运行归档（默认自动保留最近 14 天/20 次运行记录，防止占用存储）。

---

## 5. 测试与验收策略

1. **JVM 离线单元测试（无真机依赖，Gradle `./gradlew testDebugUnitTest` 必过）**：
   - `SelectorEngineTest`：优先级匹配、regex、`clickable_only`、多节点 `index`、白名单保护与 `PopupInterceptor` 拦截逻辑。
   - `UnlockControllerTest`：三档解锁模式、PIN 单次尝试硬限（失败绝不二次注入）、首次失败立即触发跨天熔断且解除前自动降级为 `ABORT`、仅脚本解锁才触发 `KEYCODE_SLEEP`。
   - `WeChatShareExecutorTest`：4 种模式流转、Step 1 滚动重扫 OCR 与默认防误发中止（仅 OCR 空/异常或用户显式勾选已置顶才允许回退点 1）、Steps 2–4 OCR 失败自动回退已标定坐标、无标定或宽高比漂移 > 8% 时严格安全中止、双开选择器拦截明确提示、文章标题关键词优先匹配最新卡片。
   - `DailyWorkflowEngineTest`：完整状态机流转、签到新手引导关闭、不可分享帖子卡片去重与自动下滑换帖、异常归档、`finally` 必恢复无障碍服务（且不破坏其他已有无障碍服务、用户手动常驻开启时不误关）、受限 ROM 自动降级无障碍手势注入。
   - `DailyDoneStoreTest` & `NotificationDispatcherTest`：当日锁原子读写与模式判定、4 渠道请求格式与脱敏校验。
2. **构建与产物验证**：
   - 本地安装 Android SDK Command-line Tools（平台 API 35 + Build-Tools）后，完整跑通 `./gradlew testDebugUnitTest assembleDebug` 与 `./gradlew assembleRelease`（本地签名配置分离，不提交私钥）。
   - 若真机（Pixel 9 Pro XL）通过 ADB 连接且用户授权，可选执行真机安装与只读自检/试跑验证。
3. **既有仓库回归验证**：
   - 保持既有 Python 组合验收命令（`compileall` + 49 个 `unittest`）100% 通过。

---

## 6. 留给实施阶段的工程决策（What's Left to the Builder）

以下实现细节不影响产品行为与契约，由开发阶段按 Android 最佳实践自行确定：
- 依赖注入方式（轻量手动 ServiceLocator/AppContainer 优先，避免引入过重 kapt/ksp 编译开销）。
- Gradle 版本目录（`libs.versions.toml`）中 AGP、Kotlin、Compose BOM、OkHttp、Coroutines、Tink/Crypto 的具体小版本号（兼容本地 JDK 21）。
- Compose 页面具体配色与组件排布细节（遵循 Material 3 动态取色与深浅色自适应）。
- Release 签名脚本配置方式（通过被 `.gitignore` 忽略的 `local.properties` / 环境变量读取 keystore，CI/本地默认可先产出 debug 与未签名/测试签名包）。
