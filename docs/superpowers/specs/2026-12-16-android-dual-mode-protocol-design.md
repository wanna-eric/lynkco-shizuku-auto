# Android 独立 APK 双模式（Shizuku 控屏 + 直连协议）与合规开箱引导设计文档

- **日期**：2026-12-16
- **状态**：已批准（2026-12-16）
- **目标模块**：`android/`（现有 `io.github.lkyauto.lynkco` 原生 Kotlin Android 工程；不破坏既有 `src/`、`ios/`、`scripts/`、`tests/` 及 v1.0.4 Shizuku 能力）

---

## 1. 背景、意图与核心约束（Intent & Why）

### 1.1 背景与动因
1. **iOS 协议路线已实机证明「免微信转发也可入账分享积分」**：`ios/` 套件通过直连领克阿里云 API 网关（`getLatestArticle -> getShareCode -> shareReporting`）完成了每日签到与分享闭环，并通过官方 APK ~130 KB HTTP Range 切片提取 `libkeyvault.so` 签名密钥、内置 WebView 极验 v4 滑块 + 短信登录，实现零抓包、免微信、免亮屏、后台秒级静默运行。
2. **单账户单设备互斥登录的现实约束**：经实机确认，领克同一账号**只能同时在单个设备登录**——协议端独立 `deviceId` 短信登录会顶掉本机或其他设备上的领克官方 App（影响日常车控、蓝牙钥匙、数字钥匙），反之重新登录官方 App 也会使协议端 `refreshToken` 失效。
3. **双方案共存的产品定位**：因此 Android 版不能用纯协议替代现有 Shizuku 控屏路线，而应在同一个 APK 内**同时支持两套完整方案**，并提供**模式切换开关**与**模式自适应开箱引导**：
   - **Shizuku 控屏模式（主力控车机推荐）**：复用手机上已登录的领克官方 App，**绝不互踢**，保留完整的 Shizuku + 临时无障碍 + 离线 OCR / 4 点标定微信分享与安全锁屏解锁护栏。
   - **直连协议模式（备用机 / 单端用户推荐）**：免 Shizuku、免无障碍、免微信转发、免亮屏/锁屏 PIN，后台静默数秒完成签到、文章分享与真实积分/能量体查询，但明确告知单设备互踢限制。
4. **合规与透明化前置要求**：首次启动开机引导必须将**风险提示、免责声明、用户协议、开源声明**作为不可跳过的前置确认步骤，确保用户在充分知情后使用。

---

## 2. 目标、非目标与反目标

### 2.1 目标（Goals）
- **合规前置门禁**：开箱引导第 1 步展示结构化的「风险提示、免责声明、用户协议、开源声明」，必须勾选同意方可进入模式选择与后续流程；拒绝则退出应用；随时可在「设置 → 维护与帮助」中再次查阅。
- **双引擎无缝切换（方式 A：模式自适应精简界面）**：
  - 开箱引导第 2 步以双卡片清晰对比两种方案（醒目标红「单设备互踢」与「是否需要 Shizuku/微信」差异），选定后仅展示该方案对应的后续引导步骤；
  - 日常使用界面按当前所选模式自适应裁剪（协议模式精简为 3 个底部 Tab 并隐藏 Shizuku/PIN/微信标定/规则热更新；Shizuku 模式保留原 4 个底部 Tab）；
  - 主页顶部卡片与设置页首屏均可随时一键切换模式，切换时**两套模式的所有配置、加密凭据、4 点标定均完整保留、互不清空**；
  - 两种模式共用同一把执行互斥锁（`executionMutex`）、当日防重锁（`DailyDoneStore`）、运行历史归档（`RunArchiveStore`）、定时闹钟（`DailyAlarmScheduler`）与多渠道推送（`NotificationDispatcher`）。
- **协议模式零抓包全闭环（与 `ios/src/core/` 能力对齐）**：
  - 签名密钥提取：优先尝试零流量读取本机已安装领克 App（`com.lynkco.customer`）的 `libkeyvault.so`，读取受限或未安装时自动无缝回退至官方 CDN HTTP Range 切片（约 130 KB）提取；同时支持手动粘贴 `LYNKCO_APP_SECRETS` JSON；
  - 账号登录与续期：内置 `android.webkit.WebView` 渲染极验 v4 滑块 + 短信验证码登录；支持从剪贴板一键导入迁移 JSON（兼容 iOS / Shadowrocket / PC 导出的密钥与凭据）；严格实现 `refreshToken` 30 天滚动续期防回退状态机；
  - 任务执行与诊断：支持「签到 + 每日文章分享（可关闭为仅签到）」「只读查验线上状态（绝不签到或写防重锁）」「一键清除全部协议密钥与凭据」。
- **老版本无损升级兼容**：v1.0.4 升级至新版本时，旧 `config.json` 自动平滑落到 `executionMode = SHIZUKU_UI`，不重置 `onboardingCompleted`、不丢失原有标定/PIN/定时/推送配置；首次打开新版本 UI 时仅弹出一次合规声明确认门禁（确认后直接进主页，不打断已注册的后台定时闹钟）。

### 2.2 非目标（Non-Goals）
- **不做「UI 签到 + 协议分享」混合拆分模式**：走协议分享本就需要完成协议登录与密钥提取，完成后签到仅需多 1 个 HTTP 请求，拆分混合模式徒增维护复杂度。
- **不做协议失效自动回退 Shizuku**：协议模式若因官方 App 重登导致被顶下线，严禁后台擅自切去亮屏跑 Shizuku（避免未配置 Shizuku 或意外解锁惊扰），直接发送高优先级告警并安全中止。
- **本期不做多账号切换**：保持单账号单模式简洁模型。
- **不引入云端服务器或遥测上报**：全部密钥、Token、PIN 与运行记录严格留在用户本机私有目录。

### 2.3 反目标（Anti-Goals：出现即视为设计失败）
- 严禁允许用户通过「跳过向导」或返回键绕过开箱第 1 步的合规声明同意门禁。
- 严禁在源码、资源文件、测试或文档中硬编码任何真实 `nativeAppKey`、`nativeAppSecret`、`nativeAppCode`、`loginAppCode`、`refreshToken`、`token`、手机号或推送密钥。
- 严禁让协议 Token、`refreshToken`、`appSecret`、`passToken`、`captchaOutput`、`X-Ca-Signature` 以明文出现在任何日志、`RunRecord`、通知或导出的诊断 ZIP 包中。
- 严禁让旧手动配置覆盖自动续期轮换产生的最新 `refreshToken`。
- 严禁破坏现有 v1.0.4 Shizuku 控屏引擎及既有全部 JVM 单元测试。

---

## 3. 架构方案对比与最终选型（Approaches）

| 候选方案 | 核心机制 | 优点与权衡 | 结论 |
| :--- | :--- | :--- | :--- |
| **方案 1：独立 `protocol/` 纯 Kotlin 引擎包 + 薄调度层 `ExecutionDispatcher`（配合方式 A 自适应界面）** | 新建 `io.github.lkyauto.lynkco.protocol/` 封装加密、网关签名、KeyVault 提取、API 客户端、防回退状态机、工作流引擎与滑块登录弹窗；`ExecutionDispatcher` 按 `config.executionMode` 分发到 `DailyWorkflowEngine` 或 `ProtocolWorkflowEngine` | 新老引擎零耦合；现有 Shizuku 逻辑与单测零破坏；零新增第三方依赖（复用 `OkHttp`、`kotlinx-serialization-json`、`Coroutines` 与 JDK 标准库）；天然支持 `MockWebServer` JVM 离线单测及跨语言逐字节签名校验。需将 `ios/src/core/` 核心协议逻辑以 Kotlin 重写约 7 个精炼类 | **采纳（已确认）** |
| **方案 2：在 `DailyWorkflowEngine` 内按模式 `if/else` 合写** | 直接在现 987 行的 `DailyWorkflowEngine.kt` 内增加协议分支并把协议态并入 `AppConfig` | 少建 1~2 个类，但将 Shizuku/无障碍/OCR 与 HTTP/Token 状态机强耦合在 1500+ 行单类中，破坏测试隔离与演进清晰度 | **淘汰** |
| **方案 3：APK 内嵌 JS 引擎（QuickJS / 离屏 WebView）直接运行 `ios/dist/`** | 试图跨端复用 JS 产物 | 后台 `AutomationForegroundService` 跑离屏 `WebView` 极不稳定；引入 QuickJS 会增加原生 `.so` 体积与跨语言桥接复杂度，而用 Kotlin + JDK 写签名与解压反而更短更稳 | **淘汰** |

---

## 4. 工程与技术约束（Constraints）

- **Android 工具链与零新依赖**：保持 `minSdk = 29`、`targetSdk = 35`、`compileSdk = 35`、Kotlin + Jetpack Compose + Material 3；**不新增任何第三方 Gradle 依赖**，完全复用现有：
  - 网络与序列化：`okhttp:4.12.0`、`kotlinx-serialization-json:1.7.3`、`kotlinx-coroutines-android:1.9.0`；
  - 密码学与压缩：JDK 标准库 `javax.crypto.Mac`（`HmacSHA256`）、`java.security.MessageDigest`（`MD5`、`SHA-256`）、`java.util.zip.Inflater(true)`（RFC 1951 Raw DEFLATE）、`java.util.zip.ZipFile`；
  - 滑块验证：Android SDK 原生 `android.webkit.WebView`；
  - 加密存储：复用 `AndroidKeystoreCipher`（Android Keystore AES-256-GCM，`android:allowBackup="false"`）。
- **跨语言签名逐字节一致**：Kotlin 侧 `GatewaySigner` 生成的 `Content-MD5`、`StringToSign`、`X-Ca-Signature`、`sweet_security_info` 必须与 `src/lynkco/common.py` 和 `ios/src/core/signature.js` 逐字节一致，并在 JVM 单元测试中用固定黄金向量校验。
- **统一北京时间业务日**：领克签到与分享任务均按北京时间（`Asia/Shanghai`，UTC+8）自然日重置。新增统一时钟助手 `LynkCoClock.today()`（默认 `LocalDate.now(ZoneId.of("Asia/Shanghai"))`，支持测试注入），供 `MainViewModel`、`DailyWorkflowEngine`、`ProtocolWorkflowEngine` 与 `DailyDoneStore` 共享，杜绝切换模式时防重锁口径漂移（*设计方决策：统一使用东八区业务日，海外旅行时亦与领克服务端零点对齐*）。

---

## 5. 详细模块设计

### 5.1 包与目录增量规划

```text
android/app/src/main/java/io/github/lkyauto/lynkco/
├── engine/
│   ├── DailyWorkflowEngine.kt            # 既有 Shizuku 控屏引擎（保持核心逻辑不变，补充 engineMode 标记）
│   └── ExecutionDispatcher.kt            # 新增：统一模式调度器（共用 executionMutex，按 executionMode 分发）
├── protocol/                             # 新增：独立纯 Kotlin 协议引擎包
│   ├── ProtocolCrypto.kt                 # MD5 Base64 / SHA-256 hex / HMAC-SHA256 Base64 / UUIDv4 / 16位 deviceId
│   ├── GatewaySigner.kt                  # 阿里云网关签名、iOS 原生请求头、风控元数据 JSON、URL 构造
│   ├── KeyVaultExtractor.kt              # libkeyvault.so 解析 + Tier1 本机领克 APK 直读 + Tier2 官方 CDN 130KB Range 切片
│   ├── ProtocolStateStore.kt             # 独立加密运行态 protocol_state.json + 防回退凭据状态机 + 密钥解析优先级
│   ├── ProtocolConfigImporter.kt         # 剪贴板/文本 JSON 解析合并（兼容 LYNKCO_APP_SECRETS 与 iOS 迁移 JSON）
│   ├── LynkCoApiClient.kt                # OkHttp 带重试(重签)客户端：登录/续期/签到/能量/成长/任务/探索文章/两步&三步分享
│   └── ProtocolWorkflowEngine.kt         # 协议模式每日编排 + 只读状态查验 + 顶下线告警处理
├── state/
│   ├── AppConfig.kt                      # 增量新增 ExecutionMode、合规同意版本、协议配置字段（全带向后兼容默认值）
│   ├── EncryptedConfigStore.kt           # 扩展加密字段与脱敏登记（含协议密钥与手动凭据）
│   ├── RunArchiveStore.kt                # RunRecord 增量新增 engineMode 字段（默认 "SHIZUKU_UI"）
│   └── SecretMasker.kt                   # 增强正则清洗（bearer / APPCODE / 敏感 KV 字段 / 手机号脱敏）
└── ui/
    ├── LegalConsentContent.kt            # 新增：风险提示、免责声明、用户协议、开源声明结构化正文与常量版本号
    ├── LegalConsentScreen.kt             # 新增：开箱前置门禁 / 老用户一次性合规确认 / 设置只读弹窗
    ├── GeetestLoginDialog.kt             # 新增：内置 WebView 极验 v4 滑块 + 短信验证码登录流程弹窗
    ├── OnboardingFlow.kt                 # 改造：Step1 合规声明 → Step2 方案对比选择 → 双分支自适应步骤
    ├── MainActivity.kt                   # 改造：合规门禁拦截 + 模式自适应底部导航（4 Tab / 3 Tab）
    ├── DashboardScreen.kt                # 改造：顶部模式标识与一键切换 + 模式自适应状态卡与快捷操作
    ├── SettingsScreen.kt                 # 改造：首屏模式切换卡片 + 模式自适应配置项 + 协议凭据管理 + 查看合规声明
    ├── RunHistoryScreen.kt               # 微调：每条运行记录展示 [协议] / [Shizuku] 引擎徽章
    └── MainViewModel.kt                  # 扩展：合规确认、模式切换、一键提密钥、滑块短信登录、剪贴板导入、只读查状态、清密
```

---

### 5.2 合规声明、风险提示与开箱门禁（`LegalConsentContent` & `LegalConsentScreen`）

#### 5.2.1 必须包含的 4 大合规板块（`CURRENT_LEGAL_CONSENT_VERSION = 1`）
在独立可滚动页面中分为 4 个清晰分区（默认完整可读，带分节标题与高亮警示框）：
1. **风险提示**：
   - **单设备互斥登录风险（醒目警示）**：领克官方同一账号仅允许单设备在线。使用「直连协议模式」在本应用内登录后，会顶掉本机或其他设备上的领克官方 App 登录态（影响蓝牙钥匙/数字钥匙/远程控车）；反之在官方 App 重新登录也会导致本应用协议模式失效。日常需保持官方 App 在线的主力机请选择「Shizuku 控屏模式」。
   - **平台风控与接口风险**：自动化协议请求或 UI 模拟操作均可能因领克版本升级、风控策略调整导致接口失效、任务失败或账号活动资格受限。
   - **控屏与解锁风险**（Shizuku 模式）：涉及模拟点击与可选锁屏 PIN 解锁（内置单次尝试与跨日熔断保护），若误配置或界面改版可能触发误操作或锁屏冷却，请先完整试跑验收后再开启无人值守定时。
2. **免责声明**：
   - 本项目仅限个人学习、移动端自动化技术研究与自用设备日常效率测试使用；
   - 与领克（Lynk & Co）、吉利汽车、腾讯/微信、Shizuku 及任何相关方无从属、合作、授权或官方背书关系；
   - 本软件按“现状（AS IS）”提供，不作任何明示或暗示的稳定性、可用性或持续维护保证；因使用或无法使用本软件产生的任何账号异常、积分变动、锁屏、数据损失或法律纠纷，均由使用者自行承担，作者与贡献者不承担任何责任。
3. **用户协议**：
   - 严禁将本软件用于任何商业用途、收费代签牟利、批量控号、恶意高频请求或违反所在地法律法规与平台服务条款的行为；
   - **本地隐私承诺**：本软件不设任何云端服务器，不收集或上传账号、手机号、Token、签名密钥、锁屏 PIN 或推送密钥（用户主动配置的第三方通知渠道除外）；所有敏感信息使用 Android Keystore AES-256-GCM 加密保存在应用私有目录，用户随时可在设置中一键彻底清除；
   - 用户须自行妥善保管导出的配置/诊断信息，严禁将个人真实凭据提交至公开渠道。
4. **开源声明**：
   - 本项目为社区免费开源项目，源代码公开托管于 GitHub（`https://github.com/zimiaonei/lynkco-shizuku-auto`），欢迎社区审计，**严禁倒卖安装包或闭源收费分发**；
   - 若相关权利人认为本项目存在侵犯合法权益的情形，可通过项目 GitHub Issue 联系，维护者核实后将第一时间配合修改或下架；
   - 致谢与第三方开源组件声明：Kotlin / AndroidX / Jetpack Compose / OkHttp（Apache License 2.0）、Shizuku API（Apache License 2.0）、Google ML Kit Chinese Text Recognition（Google APIs Terms of Service）。

#### 5.2.2 门禁交互与升级行为
- **新安装首次启动**（`!onboardingCompleted`）：
  - 进入 `OnboardingFlow` 第 1 步即合规声明页；底部有明确勾选框「我已完整阅读并充分理解上述风险提示、免责声明、用户协议与开源声明，自愿承担使用风险」；
  - 未勾选时「同意并继续」按钮置灰不可点；**第 1 步不提供「跳过向导」按钮**；提供「不同意并退出」按钮（调用 `activity.finishAffinity()` 关闭应用）；
  - 勾选并点击「同意并继续」后，持久化 `legalConsentVersion = 1` 与 `legalConsentAcceptedAtIso`，进入第 2 步「选择运行方案」。
- **v1.0.4 老用户覆盖升级**（`onboardingCompleted == true && legalConsentVersion < 1`）：
  - `MainActivity` 渲染一层独立 `LegalConsentScreen(isUpgradeGate = true)`：顶部说明「版本升级合规提示：您原有的 Shizuku 配置与标定已完整保留，同意后即可直接进入主页」；
  - 同意后持久化 `legalConsentVersion = 1`，立即调用 `alarmScheduler.scheduleNextDaily(config)` 与 `AutomationForegroundService.syncKeepAlive(ctx, config.keepAliveEnabled)` 恢复既有后台调度，直接进入主页（不重走开箱向导）；
  - 若用户显式点击「不同意并退出」（*设计方决策*）：立即调用 `DailyAlarmScheduler.cancelAll()` 与 `AutomationForegroundService.syncKeepAlive(ctx, false)` 停止当前已激活的定时闹钟与保活服务，但**不清空或改写 `config.json` 中原有配置**（再次打开并点击同意后自动恢复原定时与保活），随后 `activity.finishAffinity()` 退出应用；未打开新版本 UI 前不静默破坏升级前的既有闹钟。
- **随时查阅**：在「设置 → 维护与帮助」提供「查看风险提示、免责声明、用户协议与开源声明」入口，以只读页面展示上述完整内容及当前同意时间。

---

### 5.3 开箱引导与模式自适应 UI（方式 A）

#### 5.3.1 开箱引导双分支步骤（`OnboardingFlow.kt`）
进度条按当前分支总步数动态计算（从 Step 2 起顶部支持「上一步」与「跳过向导」）：

| 步骤 | 共同 / Shizuku 控屏模式（共 6 步） | 直连协议模式（共 6 步） |
| :--- | :--- | :--- |
| **Step 1** | **合规声明与使用须知**（风险提示 / 免责声明 / 用户协议 / 开源声明，必勾选同意，无跳过） | 同左 |
| **Step 2** | **选择运行方案**：双卡片对比（`Shizuku 控屏模式` — 主力控车机推荐、复用官方 App 不互踢、需 Shizuku 与微信；`直连协议模式` — 备用机/单端推荐、免 Shizuku/免微信/免亮屏、**红字醒目标注会顶掉同账号官方 App**） | 同左 |
| **Step 3** | **连接 Shizuku**（安装/启动/授权状态、ROM 能力探针、重启无线调试折叠说明） | **定时与后台保活权限**（通知权限、精确闹钟权限、忽略电池优化、对应厂商精简后台保活提示——隐藏 Shizuku 提示） |
| **Step 4** | **定时与后台保活权限**（含 OEM 厂商 Shizuku 提示） | **获取签名密钥与账号登录**：<br>①「⚡ 一键获取签名密钥（本机领克 App / 官方包 130KB 切片）」<br>②「📱 极验滑块 + 短信验证码登录」<br>③ 折叠区：「📋 从剪贴板导入配置（兼容 iOS/PC 迁移 JSON）」与「🔑 手动粘贴密钥 JSON」 |
| **Step 5** | **定时、解锁与微信分享配置**（时间、锁屏模式/PIN、微信双引擎模式、4 点标定入口、可选 Bark） | **定时、分享与通知配置**（定时时间、每日文章分享开关、可选 Bark Key） |
| **Step 6** | **一键试跑验收**（执行完整测试 / 仅测试签到，展示实时阶段与结果） | **一键试跑验收**（支持「🔍 只读查验线上状态」「▶️ 执行完整测试」「仅测试签到」，展示 Co 积分/能量体变动与连签天数） |

#### 5.3.2 底部导航栏与页面动态适配（`MainActivity` / `Dashboard` / `Settings`）
- **底部导航栏**：
  - `SHIZUKU_UI`：4 个 Tab — `主页 (0) | 记录 (1) | 标定 (2) | 设置 (3)`；
  - `PROTOCOL_API`：3 个 Tab — `主页 (0) | 记录 (1) | 设置 (3)`（自动隐藏「标定」Tab；若用户在切模式瞬间停留在 `标定` Tab，通过 `LaunchedEffect(executionMode)` 自动切回 `主页`）。
- **主页（`DashboardScreen`）**：
  - **顶部模式切换卡**：显示当前运行模式徽章（`当前模式：Shizuku 控屏（不踢官方 App）` 或 `当前模式：直连协议（免 Shizuku / 免微信）`），右侧提供「切换模式」快捷按钮（点击弹出确认对话框：切向协议模式时再次提醒单设备互踢且会保留原 Shizuku 配置；切向 Shizuku 模式时提醒需要 Shizuku 在线且会保留协议凭据）。
  - **状态概览卡**：
    - `SHIZUKU_UI`：保持现有展示（今日状态、Shizuku 状态、下次定时、后台保活、微信分享策略与标定徽章）及 PIN 熔断警告横幅；
    - `PROTOCOL_API`：隐藏 Shizuku 状态与 PIN 熔断横幅；展示今日状态、**协议就绪度**（签名密钥已就绪/缺失、账号凭据 `RefreshToken 有效` / `未登录` / `需重新登录`）、下次定时、后台保活、分享策略（`每日签到 + 文章分享` / `仅签到`）以及最近一次读取到的 Co 积分/能量体/连签天数。
  - **快捷操作卡**：
    - `SHIZUKU_UI`：`立即执行`、`强制重跑`、`仅签到执行`、`微信 4 点标定`；
    - `PROTOCOL_API`：`立即执行`、`强制重跑`、`只读查状态`、`账号与密钥配置`（跳转设置或直接拉起登录/提密钥弹窗）。
- **设置页（`SettingsScreen`）**：
  - **卡片 1（置顶）：运行方案切换** — 双单选卡片随时切换 `SHIZUKU_UI` / `PROTOCOL_API`，切到 `PROTOCOL_API` 时弹出单设备互踢确认弹窗；标注「切换模式不会清空另一套模式的凭据、PIN 或微信标定」。
  - **卡片 2（共用）：定时调度** — 与现版一致（时间、立即应用、清今日锁、常驻保活、非致命异常重试 1 次、跳过通知开关）。
  - **模式专属卡片**：
    - `SHIZUKU_UI` 展示：解锁与自动息屏、微信双引擎分享策略；
    - `PROTOCOL_API` 展示：
      - **协议密钥与账号凭据卡**：展示脱敏后的配置状态（`nativeAppKey` 已配置/未配置、`nativeAppSecret` 已加密保存、`refreshToken` 来源与最后更新时间、`deviceId` 前后脱敏预览）；提供按钮：
        - `⚡ 一键获取签名密钥`
        - `📱 滑块 + 短信登录`
        - `📋 从剪贴板导入配置`
        - `🔑 手动粘贴密钥 JSON`
        - `🗑️ 清除全部协议密钥与凭据`（带二次确认破坏性弹窗）
      - **协议任务参数卡**：`开启每日文章分享` 开关（关闭即仅签到）、`积分入账复查延迟秒数`（默认 5 秒，范围 0~30）。
  - **共用卡片**：多渠道推送通知（Bark / 飞书 / 钉钉 / 企业微信）、维护与帮助（`查看风险提示、免责声明与开源声明`、`重新打开开箱向导`；`SHIZUKU_UI` 下额外显示 `规则 JSON 热更新`、`系统无障碍设置` 与 OEM Shizuku 提示）。

---

### 5.4 协议引擎核心实现细节（`io.github.lkyauto.lynkco.protocol/`）

#### 5.4.1 `ProtocolCrypto.kt` 与 `GatewaySigner.kt`
严格逐字节对齐 `src/lynkco/common.py` 与 `ios/src/core/signature.js`：
- 固定常量：`BASE_URL = "https://app-api-gw-toc.lynkco.com"`、`NATIVE_BASE_URL = "https://app-services.lynkco.com.cn"`、`NATIVE_APP_UA = "CA_iOS_SDK_2.0"`、`APP_VERSION = "4.2.8"`、`APP_BUILD = "40208072"`、`IOS_DEVICE_MODEL = "iPhone 15 Pro"`、`IOS_OS_VERSION = "27.0.1"`、`IOS_SIGNATURE_HEADERS = "X-Ca-Key,X-Ca-Nonce,X-Ca-Signature-Method,X-Ca-Timestamp,X-Ca-Version,token"`。
- `StringToSign` 格式：
  `METHOD\nAccept\nContent-MD5\nContent-Type\nDate\n(Header:Value\n)*path(?sorted_raw_query)`
  - 注意：`sorted_raw_query` 按 key 字典序排列且忽略空值，**签名串使用原始未 URL 编码值**，实际发往 HTTP 的 URL 使用标准百分号编码（与 Python/iOS 完全一致）。
  - `Date` 头使用 `DateTimeFormatter.RFC_1123_DATE_TIME` 或固定英文格式 `EEE, dd MMM yyyy HH:mm:ss 'GMT'`（强制 `Locale.US` + `ZoneOffset.UTC`），避免中文系统 Locale 污染日期格式导致网关验签失败。
- `buildIosSecurityInfo(deviceId)`: 与 `ios/src/core/signature.js` 完全一致的 JSON 字段顺序与默认值（`isUsingVpn = "false"`、`isSetProxy = "false"`、`isJailbreak = "false"`）。

#### 5.4.2 `KeyVaultExtractor.kt`（两级零抓包提取）
1. **二进制槽位解析（`extractFromSoBytes(bytes: ByteArray)`）**：
   - 完全复刻 `ios/src/core/keyvault.js` 的 `tryParseKeyVaultAt`：先校验固定偏移 `0x1130`（`count == 4`、每条 `0x7c` 字节、`slot == index + 1`、`codeLen ∈ [1,11]`、`keyLen ∈ [1,9]` 且异或结果匹配 `^[0-9]{9}$`、`secLen == 32` 且异或结果为字母数字）；若偏移变化则 4 字节对齐全表动态扫描兜底；返回槽位 1 的 `nativeAppKey` 与 `nativeAppSecret`。
2. **Tier 1：本机已装领克 App 零流量直读（优先）**：
   - 借助 `AndroidManifest.xml` 已有的 `<queries><package android:name="com.lynkco.customer" /></queries>`，通过 `PackageManager.getApplicationInfo("com.lynkco.customer", 0)`：
     - 依次尝试读取 `File(appInfo.nativeLibraryDir, "libkeyvault.so")`；
     - 若不存在（Android 现代 APK 默认 `extractNativeLibs=false`），依次用 `ZipFile` 扫描 `appInfo.publicSourceDir` 与 `appInfo.splitPublicSourceDirs` 中的 `lib/arm64-v8a/libkeyvault.so`。
   - 任何异常（未安装、权限拒绝、Split 缺失、解析不匹配）一律静默回退 Tier 2，不报错中断。
3. **Tier 2：官方 CDN HTTP Range 切片（约 130 KB，100% 兜底）**：
   - 先请求 `GET https://app-api-gw-toc.lynkco.com/app/newest/info` 读取 `data.androidNewestVersion`（失败回退 `["4.3.3", "4.3.1"]`）；
   - 对 `https://app-cdn.lynkco.com/android/lynkco-64-v<ver>.apk` 发起 `Range: bytes=...` 请求：探测前 4 字节魔数 `PK\x03\x04` 及 `Content-Range` 总长度 → 拉取尾部 4 KB（超长注释回退 64 KB）定位 EOCD → 分块读取中央目录（`64KB -> 256KB -> 512KB -> 1MB`）找到 `lib/arm64-v8a/libkeyvault.so` → 拉取本地文件头与压缩载荷 → Stored 直接取字节 / Method 8 用 `Inflater(true)` 解压 → 送入 `extractFromSoBytes`。
   - 立即通过 `SecretMasker.register(nativeAppSecret)` 登记脱敏，返回来源标注（`source = "local_apk"` 或 `"cdn_range"` + `downloadedBytes` + `apkVersion`）。

#### 5.4.3 `ProtocolStateStore.kt`（防回退状态机与加密持久化）
- 存储文件：`File(appContext.filesDir, "protocol_state.json")`，与 `EncryptedConfigStore` 共用 `AndroidKeystoreCipher` 与原子临时文件写入（`atomicWriteText`）。
- 加密字段：`token`、`refreshToken` 均带 `enc:v1:` 前缀加密存储；`deviceId`、过期时间戳、`lastConfigRefreshTokenHash`、`authInvalid: Boolean`、`authInvalidReason: String`、最近积分摘要明文存储。
  - 当 `ProtocolAuthExpiredException` 触发时，将 `authInvalid = true` 与脱敏原因落盘，供主页状态卡立即展示 `需重新登录（可能被官方 App 顶下线）`；一旦登录、导入新 `refreshToken` 或续期成功，立即清零 `authInvalid = false`。
- 密钥解析优先级（与 iOS/Python 对齐）：
  - `AppConfig` 独立字段（`protocolNativeAppKey` / `protocolNativeAppSecret` / `protocolNativeAppCode` / `protocolLoginAppCode`），确保一键提取或 JSON 导入均写入规范字段；
- `ProtocolConfigImporter` 合并边界（*设计方决策*）：
  - 兼容粘贴纯 `LYNKCO_APP_SECRETS` JSON 或 iOS / Shadowrocket 导出的完整迁移 JSON；
  - **协议字段**：所有非空协议字段（`nativeAppKey/Secret/Code`、`loginAppCode`、`refreshToken`、`deviceId`、`token`、`doShare`、`energyDelaySec`）直接合并更新（忽略空串，防止抹掉已有密文）；
  - **共享推送字段（仅空白补齐，绝不覆盖已有安卓配置）**：仅当安卓当前对应推送渠道为空时才从迁移 JSON 补齐（例如仅在 `config.barkKey` 为空且 JSON 提供非空 `barkKey` 时，才连带导入 `barkKey/barkGroup/barkTtl/barkMethod/barkIcon`；`feishuWebhook`/`dingtalkWebhook`/`wecomWebhook` 同理仅为空时补齐），避免 iOS 默认 `barkGroup = "example"` 误覆盖安卓已配置的 `"lynkco"` 或既有 Webhook。
- 凭据防回退规则（完全对齐 `ios/src/core/state.js` `resolveCredentials`）：
  1. 若 `config.protocolManualRefreshToken` 非空且其 `SHA-256` 指纹与 `state.lastConfigRefreshTokenHash` 不一致 → 认定用户显式导入/填写了新凭据，覆盖 `state.refreshToken`（及非空 `deviceId`）、清空旧 `state.token` 与过期时间、更新 `lastConfigRefreshTokenHash`；
  2. 若指纹一致 → 始终沿用 `state` 中经自动续期轮换产生的最新 `refreshToken` / `token` / `deviceId`，**绝不回退**；
  3. 仅当无 `refreshToken` 时，支持回退 `config.protocolManualToken` 静态 Token。
- `loadOrRefreshToken`：
  1. 命中未过期缓存 `token`（距 `tokenExpireAt` 剩余 > 60 秒且非强制刷新）直接复用；
  2. 用 `refreshToken + deviceId` 调 `/auth/login/refresh`（若配置了 `nativeAppCode` 先试 AppCode 再回退 HMAC，否则直接走 HMAC 签名方案），续期成功立即原子回写 `protocol_state.json`（保留原 `lastConfigRefreshTokenHash`）；
  3. 续期失败（后端返回非 `success` 或 HTTP 401/403）且无静态兜底 Token 时，抛出 `ProtocolAuthExpiredException`。

#### 5.4.4 `LynkCoApiClient.kt` 与 `ProtocolWorkflowEngine.kt`
- **网络重试策略**：仅对 `IOException` / 超时 / 连接重置重试（默认最多 2 次，间隔 3 秒），**每次重试重新调用签名构造器生成全新 `X-Ca-Nonce` / `X-Ca-Timestamp` / `X-Ca-Signature`**；HTTP 4xx 认证错误或业务 JSON 返回登录失效不无意义重试。
- **核心业务流程（`ProtocolWorkflowEngine.run`）**：
  1. `INIT` → `PRECHECK`：先检查共享 `DailyDoneStore.isDoneToday(today, requireShare = effectiveDoShare)`（非 `forceRun` 且已完成则直接返回 `status = "skipped"`，零网络请求）；检查签名密钥与凭据是否就绪（未就绪立即失败告警，不进入网络请求）。
  2. `AUTH_REFRESH` 与缓存 Token 被顶下线的权威探测机制（*设计方决策*）：
     - 先执行 `loadOrRefreshToken`（返回 `source ∈ {"cache", "refresh", "static"}`）；
     - 由于领克不同业务接口存在两套响应信封（`/up/api/v1/user/sign/*` 使用 `success: true/false`，`/app/*` 使用 `code: "success"|"200"|...`），在只读基线阶段（`getMyEnergy`、`getSignDayInfo`）若出现 HTTP `401`/`403`、或响应未返回有效 `data`（含未登录/失效消息或任一非成功码）且**当前使用的是缓存 `token` 并持有 `refreshToken`**：立即触发**单次强制 `refreshToken` 探测**（`forceRefresh = true`）：
       - `/auth/login/refresh` 的响应契约是明确已验证的权威真值（`code == "success"` 且含 `centerTokenDto.token`）；
       - 若强制续期返回业务失败（非网络 `IOException`），即权威确认账号已被顶下线或 `refreshToken` 过期 → 标记 `protocol_state.authInvalid = true` 并抛出 `ProtocolAuthExpiredException`（高优告警 + `nonRetryable`）；
       - 若强制续期成功，使用全新 `token` 重试一次该只读基线调用；若仍失败则归类为普通接口异常（保留瞬时重试语义，不误报顶下线）；
       - 若强制续期遇到纯网络 `IOException`/超时，归类为可重试网络异常，不置 `authInvalid`。
     - 若使用静态 `token`（无 `refreshToken`）遇到 HTTP `401`/`403` 或鉴权失败文案（`未登录`/`登录失效`/`登录已过期`/`重新登录`/`unauthorized`/`token` 失效），直接标记 `authInvalid = true` 并抛出 `ProtocolAuthExpiredException`。
  3. `FETCH_BASELINE`：`GET /app/energy/myEnergy`（获取执行前 Co 积分）、`GET /up/api/v1/user/sign/day/info`（判断 `signStatus == 1`）。
  4. `DAILY_SIGN`：若未签到，调 `POST /up/api/v1/user/sign/upgrade`（Body `"{}"`）；随后调 `getContinueDays`、`getGrowth`、`getTaskList`。
  5. `POST_SHARE`（当 `!options.signOnlyOverride && config.protocolDoShare`）：
     - 调用 `doShare()`：翻页（最多 5 页）`POST /app/explore/home-page/square/index2` 查找最新 `"文章"` `articleId`（兜底 `"2075054309774663680"`）→ `GET /app/v1/task/getShareCode` → `POST /app/v1/task/shareReporting?shareCode=...`；
     - 响应 `code` 为 `"200"` / `"success"` 或消息包含 `已分享`/`已领取`/`今日已`/`已结束` 均视为成功。
  6. `SETTLE_METRICS`：若本次执行了新签到或分享成功，等待 `config.protocolEnergyDelaySec` 秒（默认 5 秒），再查 `getMyEnergy`、`getGrowth`、`getTaskList`，计算前后 Co 积分与能量体差值。
  7. `ARCHIVE_AND_NOTIFY`：
     - 仅当 `signOk && shareOk` 时写入共享 `DailyDoneStore.recordSuccess(today, runId, signStatus, shareStatus)`，并更新 `ProtocolStateStore` 中的最新积分/连签摘要；
     - 保存 `RunRecord(engineMode = "PROTOCOL_API", ...)` 到共享 `RunArchiveStore`（含脱敏日志与阶段轨迹）；
     - 复用共享 `NotificationDispatcher.dispatch(...)` 推送本地通知及 Bark / 飞书 / 钉钉 / 企业微信。
- **只读查验（`queryStatusOnly`）**：仅执行 `loadOrRefreshToken` + `getMyEnergy` + `getSignDayInfo` + `getContinueDays` + `getGrowth` + `getTaskList`，严禁执行签到、分享或写入当日防重锁。

#### 5.4.5 内置极验 v4 滑块 + 短信登录（`GeetestLoginDialog.kt`）
- 复用 `ios/src/core/client.js` 中已实机验证的 `buildGeetestMobileHtml` 模板（加载 `captcha4.geely.com/www/gt4.js`，通过后跳转 `lynkco-geetest://done?data=<urlEncodedJson>`）：
  1. 用户输入手机号，点「获取验证码」；若尚未提取签名密钥，自动先触发一次 `KeyVaultExtractor`；
  2. 生成随机 16 位 `deviceId`（或复用已保存的 `deviceId`），调 `getSecurityConfig(deviceId)` 获取 `captchaId` 与 `apiServer`；
  3. 弹出内置 `WebView`（`javaScriptEnabled = true`、`domStorageEnabled = true`、独立清缓存），通过 `WebViewClient.shouldOverrideUrlLoading` 拦截 `lynkco-geetest://done` 自动拿到 `{lotNumber, captchaOutput, passToken, genTime, scene}` 并自动关闭滑块页（比 iOS 手动点右上角完成更流畅）；
  4. 自动调 `validateGeetest` 换取 `certifyId` → 自动调 `sendLoginSms` 发送登录短信；
  5. 用户输入 6 位短信验证码 → 调 `loginByMobileCode` → 原子加密写入 `ProtocolStateStore`（快照 `lastConfigRefreshTokenHash`）并清除旧 `protocolManualToken` → 弹出成功提示并再次温馨提醒「同账号在领克官方 App 的登录态将会失效」。

---

### 5.5 统一调度器与后台定时协同（`ExecutionDispatcher` & `AutomationForegroundService`）

- `ExecutionDispatcher`（位于 `engine/ExecutionDispatcher.kt`）：
  - 统一入口 `suspend fun run(options: WorkflowRunOptions, onStageProgress: (String) -> Unit): RunRecord`；
  - 读取 `configStore.load().executionMode`：
    - `ExecutionMode.SHIZUKU_UI` → 交由 `DailyWorkflowEngine`；
    - `ExecutionMode.PROTOCOL_API` → 交由 `ProtocolWorkflowEngine`；
  - 两者共享同一把 `AppContainer.workflowMutex`，防止手动触发与定时闹钟并发重入。
- `LynkCoApp.kt`：
  - `AutomationServiceHooks.runWorkflow` 改为调用 `c.executionDispatcher.run(options, onProgress)`；
  - `onSystemReschedule` / `onCreate` 中 `accessibilityGuard.recoverPendingCleanupIfNeeded()` 仅在 `pendingA11yCleanup == true` 时触发，协议模式下绝不触碰 Shizuku 或无障碍。
- `AutomationForegroundService.kt`：
  - 扩充 `nonRetryable` 判定关键词：在原有 `Shizuku / 锁屏 / 熔断 / PIN` 基础上，增加 `登录态已失效 / 顶下线 / RefreshToken / 未配置 / 签名密钥`，确保协议凭据被顶下线或未配置时直接发高优先级告警，不做无意义的 30 分钟延时重试；而纯网络超时/断连依然自动享受 30 分钟后延时重试 1 次。

---

### 5.6 安全与全链路脱敏加固（`SecretMasker` & `EncryptedConfigStore`）

- `EncryptedConfigStore` 加密字段清单：
  - 既有：`unlockPin`、`barkKey`、`feishuWebhook`、`dingtalkWebhook`、`wecomWebhook`；
  - 新增：`protocolNativeAppSecret`、`protocolNativeAppCode`、`protocolLoginAppCode`、`protocolManualRefreshToken`、`protocolManualToken`。
- `SecretMasker` 增强规则：
  - 动态密文表登记所有上述加密字段 + 运行期 `token` / `refreshToken`（若带 `bearer` 前缀，同时登记去掉 `bearer` 后的子串）；
  - 正则兜底清洗：
    - `\bbearer[0-9A-Za-z._-]{6,}` → `bearer***`；
    - `\bAPPCODE\s+[0-9A-Za-z._-]{6,}` → `APPCODE ***`；
    - 敏感键值对（`token|accessToken|refreshToken|svcsid|appSecret|nativeAppSecret|passToken|captchaOutput|x-ca-signature`）值统一替换为 `***`；
  - 手机号打印日志统一走 `maskMobile()`（保留前 3 后 4，如 `138****1234`）。
- 诊断 ZIP 导出（`RunArchiveStore.exportDiagnosticZip`）继续对全部 `.json/.xml/.txt/.log` 文件走 `SecretMasker.redact`，且严禁将 `config.json` 或 `protocol_state.json` 打包进诊断 ZIP。

---

## 6. 测试与验收策略

1. **Android 离线 JVM 单元测试（`./gradlew testDebugUnitTest`，零真机/零外网依赖）**：
   - **既有全部测试零回归**：`DefaultRulesAssetTest`、`DailyWorkflowEngineTest`、`UnlockControllerTest`、`WeChatDualEngineTest`、`NotificationDispatcherTest`、`RulesAndSelectorTest`、`ServiceLifecyclePolicyTest`、`AccessibilityGuardAndDeviceTest`、`StateAndSecurityTest`、`OemGuideHelperTest` 全部通过。
   - **新增协议与双模式单测**：
     - `ProtocolCryptoAndSignerTest`：使用与 `src/lynkco/common.py`、`ios/src/core/signature.js` 相同的固定输入（method/path/query/body/nonce/timestamp/date/token/appKey/appSecret），验证 `Content-MD5`、`X-Ca-Signature`、`sweet_security_info` 100% 逐字节一致；校验中文系统默认 Locale 下 RFC 1123 Date 仍为标准英文。
     - `KeyVaultExtractorTest`：构造内存合成 ELF 字节验证固定偏移 `0x1130` 与偏移挪动动态扫描；构造合成 ZIP/APK（含 Stored 与 Raw DEFLATE 两种压缩方式）通过 `MockWebServer` 验证 HTTP Range 切片解压与提取；验证 Tier 1 本机失败自动回退 Tier 2 CDN。
     - `ProtocolStateAndImporterTest`：验证防回退状态机（指纹变化覆盖、指纹不变绝不回退轮换 `refreshToken`、登录快照指纹、`authInvalid` 置位与恢复）、加密存储读写、一键清密不误伤 Shizuku 配置、`ProtocolConfigImporter` 兼容 `LYNKCO_APP_SECRETS` 与 iOS 迁移 JSON（含「已有安卓推送配置不被覆盖、空白时补齐」保护）、以及 `SecretMasker` 全链路脱敏。
     - `LynkCoApiClientAndWorkflowTest`：基于 `MockWebServer` 验证 AppCode → HMAC 续期回退、缓存 Token 60 秒余量命中、缓存 Token 被顶下线触发单次强制续期探测并由 `/auth/login/refresh` 权威判定 `ProtocolAuthExpiredException`（同时验证普通业务异常不误判顶下线）、瞬时网络错误重试并重新生成 Nonce/签名、每日签到（新签 & 已签到）、动态翻页拉文章 + 两步分享 + 已有分享文案识别 + 三步回退、延迟复查积分差值、只读 `queryStatusOnly` 绝不触发签到或写锁。
     - `DualModeAndUpgradeTest`：验证 `ExecutionDispatcher` 按 `executionMode` 精准分发并共用 `executionMutex` 与 `DailyDoneStore`；验证 v1.0.4 旧版 `config.json` 反序列化默认进入 `SHIZUKU_UI` 且 `legalConsentVersion == 0`、老用户显式拒绝升级合规门禁时取消既有闹钟与保活且保留配置、同意后恢复调度；验证 `AutomationForegroundService` 对协议鉴权失效错误判定为 `nonRetryable`。
2. **构建与仓库全量回归**：
   - Android：`./gradlew testDebugUnitTest assembleDebug` 编译与全量单测通过；
   - Python：`.\.venv\Scripts\python.exe -m compileall -q src tests` + 49 个 `unittest` 通过；
   - iOS：`node ios/scripts/build.mjs --check` + `node --test ios/tests/*.test.mjs` 通过。

---

## 7. 留给实施阶段的工程决策（What's Left to the Builder）

以下实现细节不影响产品行为与上述契约，由实施阶段按 Kotlin / Android 最佳实践自行落地：
- Compose 页面中合规声明 4 板块采用折叠手风琴还是分段卡片排版（保证完整可读、底部勾选框清晰醒目即可）；
- `GeetestLoginDialog` 使用全屏 Dialog 还是内嵌独立路由页承载 `WebView`（保证横竖屏切换或软键盘弹出时不丢失滑块状态即可）；
- OkHttp 协议客户端的连接池与超时细粒度参数（按 `AppConfig.protocolTimeoutSec` 配置 read/connect/write timeout）；
- 协议模式下的 `ProtocolWorkflowEngine` 日志文案细节与阶段名称展示文案。
