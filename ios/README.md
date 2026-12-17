# Lynk & Co iOS Auto（领克 iOS 零编译自动签到套件 · v1.0.0）

> [!CAUTION]
> **仅限个人学习、技术研究与自用设备自动化测试使用**，与领克（Lynk & Co）及吉利汽车官方无任何关联。严禁商用、代签牟利或提交个人真实凭据至公开仓库，使用风险自担。

> [!NOTE]
> 当前正式版本：[**`ios-v1.0.0`（正式版）**](https://github.com/zimiaonei/lynkco-shizuku-auto/releases/tag/ios-v1.0.0)。遇到任何问题或机型/客户端兼容差异，欢迎在 GitHub Issue 中反馈。

无需 **Mac**、无需 **苹果开发者账号（99 美元/年）**、无需 **7 天掉签重装侧载 IPA**，也无需越狱或挂电脑——一套**零外部依赖的纯 JavaScript 协议引擎**，完整覆盖全部主流 iOS 运行宿主，锁屏后台即可每天静默完成 **领克每日签到、帖子分享上报、Co 积分与能量体变动统计及多渠道通知推送**。

### 快速获取与远程订阅直链（`ios-v1.0.0`）

| 客户端 / 宿主 | 远程直链 / 下载地址 | 说明 |
| :--- | :--- | :--- |
| **Scriptable（免费主推）** | [`lynkco-scriptable.js`（Release 下载）](https://github.com/zimiaonei/lynkco-shizuku-auto/releases/download/ios-v1.0.0/lynkco-scriptable.js) · [`CNB 国内直连`](https://cnb.cool/zimiaonei/lynkco-shizuku-auto/-/git/raw/master/ios/dist/lynkco-scriptable.js) · [`Raw 直链`](https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/dist/lynkco-scriptable.js) | 不占 VPN、内置 Keychain 加密、桌面小组件与 8 路国内自更 |
| **Shadowrocket（小火箭）** | `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto-shadowrocket.sgmodule` | 内置 `http://lynkco.auto/` 面板 + 快捷指令定时 |
| **Loon** | `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.plugin` | 原生 `cron` + `[Argument]` 可视化参数 |
| **Surge** | `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.sgmodule` | 原生 `cron` + 内置 `http://lynkco.auto/` 面板 |
| **Stash** | `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.stoverride` | 原生 `cron` + 覆写脚本提供者 |
| **Quantumult X** | `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.qx.conf` | `[task_local]` + `[rewrite_local]` 配置片段 |
| **BoxJS 订阅** | `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco.boxjs.json` | 可选（不装 BoxJS 也可直接用 `http://lynkco.auto/`） |
| **完整离线打包** | [`lynkco-ios-v1.0.0.zip`](https://github.com/zimiaonei/lynkco-shizuku-auto/releases/download/ios-v1.0.0/lynkco-ios-v1.0.0.zip) | 包含全量 `dist/`、`modules/` 与使用文档 |

---

## 一、怎么选最适合你的 iOS 方案？

| 方案 | 所需 App | 费用与掉签 | 定时方式 | 凭据获取方式 | 推荐人群 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **方案 A（免费主推）**：Scriptable 图形界面 + 桌面小组件 | **Scriptable**（App Store 免费）+ 系统自带「快捷指令」 | **完全免费 · 永不掉签** | 快捷指令每日个人自动化 | 手机内**内置极验滑块 + 短信登录**（免抓包）或粘贴凭据，存入系统 `Keychain` | **所有 iPhone 车主**（无代理软件也能用） |
| **方案 B（小火箭专用）**：Shadowrocket 模块 + 内置 Web 控制台 | **Shadowrocket** + 系统自带「快捷指令」 | 永不掉签 | 快捷指令每日访问 `http://lynkco.auto/run` | 开启一次 HTTPS 解密（MITM）自动捕获，或访问 `http://lynkco.auto/` 手填 | **已装小火箭的车主** |
| **方案 C（全自动极客）**：Loon / Surge / Stash / Quantumult X | 任一支持 Cron 的代理客户端 | 永不掉签 | 客户端原生 `cron` 每日后台自动触发 | 开启一次 MITM 自动捕获，或在 `http://lynkco.auto/` / BoxJS 面板填写 | **已装 Loon / Surge / Stash / 圈X 的车主** |

### 核心特性
- **严格零外部依赖**：纯 JS 原生实现 MD5、SHA-256、HMAC-SHA256、Base64 与 UUIDv4，不依赖外网 CryptoJS CDN；经跨语言测试与 `src/lynkco/common.py` 逐字节一致。
- **内置零依赖本地 Web 控制台（`http://lynkco.auto/`）**：代理客户端用户**无需额外安装 BoxJS**，在 Safari 打开 `http://lynkco.auto/` 即可图形化填密钥、查看状态、一键试跑与清除今日完成锁（同时也提供完整 `lynkco.boxjs.json`）。
- **Token 滚动续期防回退 + 当日幂等锁**：`refreshToken`（约 30 天有效）自动续期轮换并持久化，绝不被旧手填配置覆盖；按北京时间自然日幂等防重。
- **全链路脱敏**：日志、运行历史、通知报错与导出的诊断 JSON 均自动清洗 `token`、`refreshToken`、`appSecret`、`barkKey` 与 Webhook。
- **多渠道推送**：支持 iOS 系统本地通知、**Bark（GET 默认 / POST 可选）**、飞书、钉钉、企业微信，单渠道故障隔离。

---

## 二、准备条件（所有方案通用）

为了遵守开源合规红线，本仓库**绝不内置任何官方密钥或个人凭据**，首次配置需要准备两项信息（与本项目桌面/Python 版 [.env.example](../.env.example) 格式完全互通）：

1. **领克应用级签名密钥（`LYNKCO_APP_SECRETS` JSON，仅需 2 个核心字段即可全功能跑通）**：
   ```json
   {"nativeAppKey":"...","nativeAppSecret":"..."}
   ```
   - **免抓包一键获取（推荐）**：使用 Scriptable 时，直接在图形主页点击 **「⚡ 一键获取签名密钥（官方包切片 · 免抓包）」**，脚本会仅拉取约 130 KB 官方安装包切片并在本地提取写入 iOS 系统 `Keychain`，无需手动抓包或下载完整安装包；
   - 经实测，仅凭 `nativeAppKey` + `nativeAppSecret` 即可完整跑通 **短信+极验滑块登录、30 天 `refreshToken` 自动续期、每日签到与帖子分享**（`nativeAppCode` / `loginAppCode` 均为可选加速字段）；
   - 如你之前已在电脑/Python 版或 GitHub Actions 中配置过 `LYNKCO_APP_SECRETS`，直接整段复制粘贴即可复用。
2. **账号凭据（二选一，推荐方式 ①）**：
   - **方式 ①（免抓包）**：在 Scriptable 内直接点击「📱 短信 + 极验滑块登录」，完成一次滑块并输入短信验证码即可自动获得 30 天 `refreshToken` 与 `deviceId`；
   - **方式 ②（代理 MITM 自动捕获）**：在小火箭 / Loon / Surge / Stash / 圈X 中开启一次 HTTPS 解密并启用本模块的捕获规则，退出并重新登录一次领克 App，脚本会自动捕获并弹窗提示，捕完即可关闭 HTTPS 解密。

---

## 三、方案 A：Scriptable + 桌面小组件 + 快捷指令（免费主推）

### 1. 导入脚本
1. 在 iPhone App Store 免费安装 **Scriptable**。
2. 打开单文件零依赖脚本地址并全选复制内容（或直接从 Release 下载 `.js` 用 Scriptable 打开）：
   - Release 下载：[`lynkco-scriptable.js`](https://github.com/zimiaonei/lynkco-shizuku-auto/releases/download/ios-v1.0.0/lynkco-scriptable.js)
   - Raw 直链：`https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/dist/lynkco-scriptable.js`（仓库文件：[`ios/dist/lynkco-scriptable.js`](dist/lynkco-scriptable.js)）
3. 打开 **Scriptable** → 点击右上角 `+` → 粘贴代码 → 点击顶部标题改名为 **`领克自动签到`** → 点击「完成」。

### 2. 图形化配置与首次试跑（纯 iPhone 零电脑零抓包）
1. 在 Scriptable 中点击运行 **`领克自动签到`**，进入原生图形仪表盘：
2. **方式 ①（新用户零抓包一键初始化，主推）**：
   - 点主页 **`⚡ 一键获取签名密钥（官方包切片 · 免抓包）`**（仅从领克官方 CDN 拉取约 130 KB 切片并解析 `libkeyvault.so`，自动加密写入 iOS 系统 `Keychain`，无需下载完整 400 MB 安装包）；
   - 再点 **`📱 短信 + 极验滑块登录（免抓包）`** 完成滑块与短信验证码登录。
3. **方式 ②（从小火箭/代理端一键无损迁移，免重登）**：先在原代理控制台 `http://lynkco.auto/` 点 **「生成迁移 JSON → 一键复制迁移 JSON」**，关掉小火箭切回日常 VPN，再在 Scriptable 主页点 **「📥 从剪贴板一键导入配置」**。
4. 先点击 **「🔍 只读查验线上状态」** 或 **「🧪 离线 Dry-run 自检」** 确认就绪，再点击 **「▶️ 立即执行每日任务」** 验证签到、分享与积分更新（如需清理敏感项，点 **`🗑️ 删除已保存的所有密钥`** 即可彻底移除钥匙串记录）。
5. **后续在线一键更新（8 路跨 6 云高冗余 + SHA-256 校验，国内免代理秒更）**：
   - 在 Scriptable 仪表盘点 **`🔄 在线检查并更新脚本`**，自动按「上次最快可用源 → **腾讯 CNB 国内直连** → **GitCode 国内直连** → jsDelivr（默认智能 / Fastly / Cloudflare / Gcore）→ 腾讯云 EdgeOne 海外边缘 → GitHub Raw」快速故障切换；
   - 国内直接下载脚本链接（免代理）：
     - 腾讯 CNB：`https://cnb.cool/zimiaonei/lynkco-shizuku-auto/-/git/raw/master/ios/dist/lynkco-scriptable.js`
     - GitCode：`https://api.gitcode.com/api/v5/repos/zzziao/lynkco-shizuku-auto/raw/ios/dist/lynkco-scriptable.js?ref=master`
   - 更新前先拉取轻量 `ios/dist/update-manifest.json` 校验 SHA-256（已是最新零流量跳过；下载后核对 SHA-256 + 语法编译 + 写前 `.bak` 自动备份才覆写，完全保留钥匙串密钥与凭据）。
   - 每次推送 GitHub `master` 后，工作流 [`.github/workflows/sync-ios-mirrors.yml`](../.github/workflows/sync-ios-mirrors.yml) 会先执行单测门禁，再自动同步 CNB / GitCode 镜像并刷新 jsDelivr 缓存；EdgeOne Makers 自动部署海外边缘节点（`https://lynkco-shizuku-auto-968pvuum.edgeone.run/dist/`；如需大陆直连可在 EdgeOne 绑定已备案自定义域名并填回 [`ios/src/core/mirrors.js`](src/core/mirrors.js)）。

### 3. 设置 iOS 桌面小组件（可选）
1. 在 iPhone 桌面长按空白处 → 左上角 `+` → 搜索 **Scriptable** → 选择小号或中号小组件添加到桌面。
2. 长按小组件 →「编辑小组件」→ Script 选择 **`领克自动签到`**，即可在桌面直接查看今日签到状态、Co 积分、能量体与连续签到天数。

### 4. 设置每天自动定时执行（苹果自带「快捷指令」）
1. 打开 iPhone 自带 **「快捷指令」** App → 底部 **「自动化」** → 右上角 `+` → 选择 **「特定时间」**。
2. 设定时间（例如每天 `07:30`）、重复选「每天」、选择 **「立即运行」**（关闭运行前询问）→ 点击「下一步」。
3. 选择「新建空白自动化」→ 搜索并添加 **Scriptable → Run Script**：
   - **Script** 选择 **`领克自动签到`**；
   - 点开右侧小箭头，**Parameter** 填写 `auto`（如需强制重跑填 `force`，仅只读查状态填 `status`）；
   - 关闭 **Run In App**（在后台静默运行，不跳出界面）。
4. 完成！每天锁屏状态下即会自动执行并推送系统通知 / Bark。

---

## 四、方案 B：Shadowrocket（小火箭）+ 快捷指令定时

> **为什么小火箭要配快捷指令？** Shadowrocket 本身不提供稳定的原生 `cron` 后台定时，但原生支持 `http-request` 拦截与本地响应。本模块专门为小火箭内置了 **`http://lynkco.auto/` 控制台** 与 **`http://lynkco.auto/run` 定时触发地址**。

1. **导入小火箭模块**：
   - 打开 Shadowrocket → 底部 **「配置」** → **「模块」** → 右上角 `+` → 粘贴模块远程链接：
     - `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto-shadowrocket.sgmodule`（仓库文件：[`ios/modules/lynkco-auto-shadowrocket.sgmodule`](modules/lynkco-auto-shadowrocket.sgmodule)）
   - 若正在本机 Windows 调试，可使用第六节的局域网分发地址一键导入。
2. **可选：开启一次 HTTPS 解密捕获 Token**：
   - 在小火箭「配置」→「HTTPS 解密」中开启解密并按提示安装信任 CA 证书；
   - 保持小火箭开关开启，打开领克 App（退出后重新登录一次），收到 **「领克自动签到 · 凭据捕获成功」** 通知后即可关闭 HTTPS 解密。
3. **打开内置 Web 控制台填密钥并试跑**：
   - 保持小火箭开启，用 iPhone **Safari** 打开 **`http://lynkco.auto/`**；
   - 粘贴 `LYNKCO_APP_SECRETS` JSON（及可选 Bark Key）→ 点「保存配置」→ 点「离线 Dry-run」与「立即签到并分享」验证。
4. **配置每天自动触发**：
   - 打开 iPhone **「快捷指令」→「自动化」→「特定时间」**（勾选「立即运行」）；
   - 添加 **「获取 URL 内容」** 操作，URL 填写 **`http://lynkco.auto/run`**（确保小火箭处于连接状态即可每天静默完成）。

---

## 五、方案 C：Loon / Surge / Stash / Quantumult X（原生 Cron）

全部内置 `http://lynkco.auto/` 可视化控制台与可选 MITM 捕获，同时也支持 BoxJS 订阅 [`ios/modules/lynkco.boxjs.json`](modules/lynkco.boxjs.json)：

- **Loon**：配置 → 插件 → 添加远程插件 `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.plugin`（[`ios/modules/lynkco-auto.plugin`](modules/lynkco-auto.plugin)，支持 `[Argument]` 直接在插件页修改 Cron 时间与功能开关）。
- **Surge**：模块 → 安装新模块 `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.sgmodule`（[`ios/modules/lynkco-auto.sgmodule`](modules/lynkco-auto.sgmodule)）。
- **Stash**：覆写 → 安装覆写 `https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.stoverride`（[`ios/modules/lynkco-auto.stoverride`](modules/lynkco-auto.stoverride)）。
- **Quantumult X**：参考 [`ios/modules/lynkco-auto.qx.conf`](modules/lynkco-auto.qx.conf)（Raw：`https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/modules/lynkco-auto.qx.conf`）将 `[task_local]`、`[rewrite_local]`、`[mitm]` 写入配置。

导入后在 Safari 打开 **`http://lynkco.auto/`**（或 BoxJS 面板）填入签名密钥与凭据即可生效。

---

## 六、Windows 零 Mac 源码构建、离线测试与真机调试

本项目无需 Mac 即可在 Windows / Linux 上完成全部开发、单测与 iPhone 联调：

### 1. 构建产物与全量离线测试（含 Python-JS 签名逐字节一致性校验）
```powershell
# 构建全部 3 个零依赖单文件产物与 6 个客户端模块
node ios/scripts/build.mjs

# 校验产物与源码同步
node ios/scripts/build.mjs --check

# 运行全量离线单元测试（含跨语言 Python 一致性、纯 JS 解压/切片提取与隔离 VM 执行校验）
node --test ios/tests/crypto_and_signature.test.mjs ios/tests/state_and_redact.test.mjs ios/tests/client_and_runner.test.mjs ios/tests/hosts_and_capture.test.mjs ios/tests/keyvault.test.mjs ios/tests/dist_and_modules.test.mjs
```

### 2. 局域网一键下发脚本到 iPhone（免推 GitHub 即改即测）
```powershell
node ios/tools/serve_local.mjs --port 8765
```
启动后，用与电脑在同一 Wi-Fi 的 iPhone Safari 打开终端打印的 `http://<本机局域网IP>:8765/`，即可一键复制动态指向本机的模块与脚本链接，随时修改随时刷新。

### 3. Windows USB 连接 iPhone 真机调试（基于 `pymobiledevice3`）
前置条件：安装 Windows 经典版 Apple USB 驱动（`Apple Mobile Device Service` 运行中）及 `uv tool install pymobiledevice3`，插上 iPhone 并点击「信任此电脑」。

```powershell
# 检查设备连接与 iOS 版本
powershell -ExecutionPolicy Bypass -File .\ios\tools\iphone_debug.ps1 -Action check

# 查看 iPhone 已装的领克 / 代理 / 脚本宿主 / Bark 版本
powershell -ExecutionPolicy Bypass -File .\ios\tools\iphone_debug.ps1 -Action apps

# 截取 iPhone 实时屏幕（需在手机开启「开发者模式」，图片保存到被 Git 忽略的 workspace/ios_debug/）
powershell -ExecutionPolicy Bypass -File .\ios\tools\iphone_debug.ps1 -Action screenshot
```

---

## 七、常见问题

1. **为什么 Safari 打不开 `http://lynkco.auto/`？**
   - 确认代理客户端（小火箭/Loon/Surge/Stash/圈X）已开启连接，且本模块已启用；不要使用 `https://`，本地控制台固定使用纯 `http://lynkco.auto/`（无需任何 MITM 证书）。
2. **开启 MITM 后领克 App 提示网络异常怎么办？**
   - 请先确认已在 iOS「设置 → 通用 → 关于本机 → 证书信任设置」中完全信任代理 CA 证书；若未来新版领克 App 启用了证书绑定（SSL Pinning）导致无法 MITM，请直接改用 **Scriptable 内置短信+滑块登录** 或电脑运行 `python -m src.lynkco.login <手机号>` 获取 `refreshToken` 后手填即可，完全不依赖抓包。
3. **RefreshToken 多久过期？**
   - 领克 `refreshToken` 约 30 天有效，每次自动续期时服务端通常会滚动下发新的 `refreshToken` 并被脚本自动持久化；只要持续运行，通常可长期免登录。如因长时间停跑过期，收到「凭据告警」推送后重新登录/捕获一次即可。
