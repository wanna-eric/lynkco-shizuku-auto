# 领克 App iOS 零编译自动签到套件（`ios/`）设计文档

- **日期**：2026-12-15
- **状态**：已实现（`ios-v1.0.0-beta.1` Beta 发布）
- **目标模块**：`ios/`（独立零依赖 JavaScript 引擎与全宿主 iOS 分发套件；不破坏现有 `android/`、`src/`、`scripts/`、`tests/`）

---

## 1. 背景与方向选型结论

### 1.1 为什么不走「原生 SwiftUI IPA」或「Windows + WDA 控屏」路线？

1. **iOS 系统沙盒硬限制**：非越狱 iOS 不开放跨 App 控件树读取、后台截屏、模拟点击、自动亮屏解锁与精确后台强唤醒能力，因此 Android 端的 Shizuku + 无障碍 + OCR 路线无法等价移植为独立 iOS App。
2. **无 Mac / 无付费开发者账号的分发死穴**：即使借 GitHub Actions 云端编译出原生 `.ipa`（仍只能跑协议 API），免费 Apple ID 侧载存在 **每 7 天过期掉签** 与 **最多 3 个侧载 App** 的硬限制，完全不符合「开源分享、稳定可靠、易上手」的目标。

### 1.2 选定的最优开源方向：零编译纯 JS 核心 + 全宿主 iOS 套件

复用并升级仓库已有且本身即模拟 iOS 领克 App 请求的协议链路（`src/lynkco/`），构建一套 **零外部依赖、零 Mac 编译、永不掉签** 的纯 JS 核心引擎，并一次构建同时产出覆盖全部主流 iOS 宿主的开箱即用文件：

| 宿主形态 | 适用人群 | 定时方式 | 凭据获取方式 | 成本与掉签 |
| :--- | :--- | :--- | :--- | :--- |
| **Scriptable 独立图形界面 + 桌面小组件（主推）** | 所有 iPhone 车主（零代理软件依赖） | iOS 原生「快捷指令」每日个人自动化 | 内置 `WebView` 极验滑块 + 短信登录 / 剪贴板导入 / 手填（存系统 `Keychain`） | **完全免费、App Store 正版、永不掉签** |
| **Loon / Surge / Stash / Quantumult X 模块** | 已装代理工具的进阶 iOS 车主 | 客户端原生 `cron` 后台静默定时 | 开启一次 MITM 自动捕获 `refreshToken` + `deviceId`，或 BoxJS / 参数面板填写 | 永不掉签、打开领克 App 无感抓凭据 |
| **Shadowrocket（小火箭）专用模块** | 小火箭用户 | 虚拟触发 URL（`http://lynkco.auto/run`）+ 系统「快捷指令」定时触发 | 同上（MITM 自动捕获 / BoxJS） | 规避小火箭无原生 `cron` 的坑 |

---

## 2. 核心技术约束与安全红线

1. **零外部运行时依赖**：iOS `JavaScriptCore` / Scriptable / 代理脚本引擎均无 Node `crypto`，且严禁依赖外网 CDN（如 CryptoJS CDN）。所有密码学原语（UTF-8、MD5、SHA-256、HMAC-SHA256、Base64、UUIDv4）全部在 `ios/src/core/crypto.js` 内纯 JS 原生实现，并通过与 Python `src/lynkco/common.py` 的逐字节跨语言一致性测试验证。
2. **凭据防回退与零硬编码红线**：
   - 严禁在任何源码、模块、测试或文档中写入真实 `nativeAppKey` / `nativeAppSecret` / `nativeAppCode` / `loginAppCode` / `refreshToken` / `token` / `barkKey` / Webhook / 手机号 / 设备 UDID。
   - 严格实现与 Python `resolve_credentials` 等价的防回退状态机：自动续期轮换出新的 `refreshToken` 后，绝不被旧手动配置覆盖；仅当用户显式填入新的初始 `refreshToken`（SHA-256 指纹变化）时才重置覆盖状态。
   - Scriptable 端敏感凭据与密钥默认加密存入 iOS 系统 `Keychain`；运行摘要、日志与导出的诊断 JSON 经过全链路脱敏（`redactText` + `maskSensitive`）。
3. **稳定性保障**：
   - 瞬时网络异常自动重试，每次重试重新生成 `X-Ca-Nonce` / `X-Ca-Timestamp` / `X-Ca-Signature`；
   - `refreshToken` 续期双方案回退（AppCode 优先 → HMAC 签名兜底），并保留 60 秒过期安全余量缓存；
   - 每日分享优先自动翻页拉取探索广场最新「文章」并走简化两步法（`getShareCode -> shareReporting`），提供 `contentId` 时支持三步法回退；
   - 当日幂等防重锁（按东八区 `YYYY-MM-DD` 判定，自动定时命中已完成自动跳过，手动支持清除今日锁重跑）；
   - 多渠道通知隔离（iOS 系统通知 + Bark GET/POST + 飞书 + 钉钉 + 企业微信），单渠道失败不影响任务判定与其他渠道。

---

## 3. 目录与模块设计（`ios/`）

```text
ios/
├── README.md                              # iOS 零门槛图文上手指南（Scriptable / 代理工具 / 快捷指令 / 调试）
├── src/
│   ├── core/
│   │   ├── crypto.js                      # 纯 JS UTF-8 / MD5 / SHA-256 / HMAC-SHA256 / Base64 / UUIDv4
│   │   ├── redact.js                      # 全链路脱敏（动态密文表 + bearer/APPCODE/KV 正则 + 结构体递归脱敏）
│   │   ├── signature.js                   # 阿里云网关签名、iOS 原生请求头、风控元数据（与 Python 逐字节对齐）
│   │   ├── state.js                       # 凭据防回退状态机、密钥优先级解析、当日防重锁与运行历史环缓
│   │   ├── client.js                      # 领克 API 客户端（登录/续期/签到/成长/任务/探索文章/两步&三步分享）
│   │   ├── notify.js                      # Markdown 报告构建 + Bark(GET/POST)/飞书/钉钉/企微推送隔离
│   │   ├── runner.js                      # 顶层编排（dryRun / statusOnly / dailyRun / force / skipIfDone）
│   │   └── capture.js                     # MITM 请求/响应解析器（从 mobileCodeLogin / refresh / 业务头提取凭据）
│   ├── hosts/
│   │   ├── proxy_env.js                   # 统一代理宿主适配器（Loon / Surge / Stash / Quantumult X / Shadowrocket / Node）
│   │   ├── proxy_task.js                  # 代理定时/虚拟 URL 触发入口
│   │   ├── proxy_capture.js               # 代理 MITM 自动捕获入口
│   │   └── scriptable_app.js              # Scriptable 独立 App UI + 桌面小组件 + 内置极验滑块登录 + 快捷指令入口
├── scripts/
│   └── build.mjs                          # 零依赖 Node.js 单文件打包与模块生成脚本
├── dist/                                  # 零外部依赖、直接可导入手机的单文件分发产物
│   ├── lynkco-scriptable.js
│   ├── lynkco-proxy-task.js
│   └── lynkco-proxy-capture.js
├── modules/                               # 各 iOS 代理客户端一键订阅配置 & BoxJS 面板
│   ├── lynkco-auto.plugin                 # Loon 插件（含 [Argument] + cron + MITM）
│   ├── lynkco-auto.sgmodule               # Surge 模块
│   ├── lynkco-auto.stoverride             # Stash 覆写
│   ├── lynkco-auto.qx.conf                # Quantumult X 配置
│   ├── lynkco-auto-shadowrocket.sgmodule  # Shadowrocket 专用模块（含虚拟 URL 供快捷指令定时触发）
│   └── lynkco.boxjs.json                  # BoxJS 可视化配置订阅
├── tools/
│   ├── serve_local.mjs                    # Windows 局域网一键下发脚本与调试页面（无需 Mac）
│   └── iphone_debug.ps1                   # 基于 pymobiledevice3 的真机连接、日志、截屏调试助手
└── tests/
    ├── crypto_and_signature.test.mjs      # 加密原语 + 与 Python 逐字节跨语言一致性校验
    ├── state_and_redact.test.mjs          # 防回退状态机、密钥优先级、当日锁与脱敏测试
    ├── client_and_runner.test.mjs         # 登录、续期回退、签到、分享两步/三步、重试、通知隔离、dry-run 零网络测试
    ├── hosts_and_capture.test.mjs         # 5 大代理宿主适配、MITM 捕获、Scriptable 快捷指令/小组件/UI 状态测试
    └── dist_and_modules.test.mjs          # 构建产物语法/零外部依赖/零明文秘钥泄漏/模块格式校验
```

---

## 4. 验收标准

1. **零外部依赖构建通过**：`node ios/scripts/build.mjs --check` 校验产物与源码严格同步，且 `ios/dist/*.js` 均可通过语法检查与无 `require`/`import` 纯浏览器/JSC 执行校验。
2. **跨语言逐字节一致**：同一批测试用例输入同时经 Python `src/lynkco/common.py` 与 JS `ios/src/core/signature.js` 计算，签名、Content-MD5、风控 JSON 100% 相等。
3. **全套离线测试通过**：
   - iOS 测试：`node --test ios/tests/*.test.mjs` 全部通过；
   - 既有 Python 测试：`.\.venv\Scripts\python.exe -m compileall -q src tests` 与 `unittest discover -s tests -p "test_*.py" -v`（49+ 用例）全部通过，零回归。
4. **Windows 真机调试环境实测**：完成 Apple USB 驱动与 `pymobiledevice3` 部署，在已连接的实体 iPhone 上验证设备通信、应用清单与本地局域网下发服务可用。
