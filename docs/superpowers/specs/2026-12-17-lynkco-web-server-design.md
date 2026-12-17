# Lynk & Co 在线服务器版（开源自部署 Docker + 公网加固托管站）设计文档

- **日期**：2026-12-17
- **状态**：已批准（2026-12-17）
- **目标模块**：新增 `server/` Web 服务与移动端前端、根目录 Docker 编排及通用部署模板/文档，向后兼容扩展 `src/lynkco/` 协议层（新增 `src/lynkco/keyvault.py`）；不破坏既有 `src/ui_auto/`、`android/`、`ios/`、`car-cockpit/` 与全部现有单测
- **仓库隐私红线**：公开仓库中所有文档、Nginx 模板（`deploy/nginx/lynkco-web.conf.example`）与环境变量样例均仅使用通用占位符（如 `lynkco.example.com`、`<SERVER_IP>`），**严禁写入任何个人真实服务器 IP、真实域名、宿主机已有业务路径或生产密钥**；个人线上配置仅直接落盘在目标服务器本地。

---

## 1. 背景、意图与双形态定位（Intent & Why）

### 1.1 背景与动因
1. **降低 iOS 用户上手门槛**：现有 iOS 套件（`ios-v1.0.0`）虽已做到零抓包、免费与永不掉签，但仍需车友安装 Scriptable、复制脚本并准确配置苹果「快捷指令」自动化（`Input Type=Text`、关闭「运行时显示」与「Run In App」），对非技术车友仍有一定配置门槛。
2. **同一套代码同时满足两种形态（B + C 合一）**：
   - **开源自部署版（B · 上传 GitHub）**：提供标准 `Dockerfile`、`docker-compose.yml`、通用 Nginx HTTPS 模板与中文部署手册，任何车友或开发者在自己的轻量服务器 / NAS 上执行 `docker compose up -d` 即可拥有带手机网页滑块登录与自动调度的私人签到站；仓库**绝不内置任何领克应用密钥或个人凭据**。
   - **公网加固托管站（C · 个人云服务器部署）**：使用同一套镜像开启 `RUN_MODE=public` 公网加固模式，通过独立子域名（独立 Nginx 站点与 HTTPS 证书）与独立 Docker 容器隔离部署在个人轻量云服务器（2 vCPU / 1.6 GiB RAM）上，强制启用**邀请码准入 + 名额上限 + 合规免责前置门禁 + 字段级强加密 + 错峰防风控 + 全局熔断 + 一键物理销毁**，面向拿到邀请码的车友提供「打开手机浏览器 → 同意声明 → 滑块短信登录 → 填推送」的零客户端体验。
3. **保护同机既有站点与宿主机稳定**：针对 2 vCPU / 1.6 GiB RAM 级轻量云主机且已承载个人独立 Web 服务的部署环境，新服务必须做到极致轻量（常驻 ~60–90 MB）、容器资源硬限制（`256 MB` 内存 / `0.5` CPU）、仅绑定 `127.0.0.1` 回环端口，确保与宿主机其他站点进程、域名、存储完全隔离。

---

## 2. 目标、非目标与反目标

### 2.1 目标（Goals）
- **零客户端极简托管流程**：iPhone / Android 车友在手机浏览器访问托管站：
  1. 强制阅读并勾选 4 项合规与风险声明（不可跳过）；
  2. 凭有效邀请码（`public` 模式强制，`self_hosted` 模式可选关闭）进入登录页；
  3. 任选两种接入方式：
     - **① 网页内置极验 v4 滑块 + 短信验证码登录**（无需懂签名密钥，手机浏览器内直出滑块）；
     - **② 粘贴 iOS/Android 迁移 JSON 导入**（复用已有 `deviceId + refreshToken`，避免再次短信顶号；由用户自定义站内用户名 + 管理密码，**无需填未验证手机号**）；
  4. 设置一个**本站独立管理密码**，并配置可选推送渠道（Bark / 飞书 / 钉钉 / 企业微信）与每日签到错峰窗口。
- **日常回访零惊扰**：车友后续用「手机号（或 JSON 导入用户名）+ 本站管理密码」登录个人仪表盘，查看今日签到状态、Co 积分/能量体/成长等级、近 30 次脱敏运行历史、修改推送配置、只读查线上状态、手动补签、导出迁移 JSON 或**一键物理销毁全部数据**——日常管理绝不触发领克短信重登。忘密码或被顶下线时，可重新走一次领克滑块短信验证恢复凭据并重设管理密码。
- **字段级强加密与零明文隐私**：
  - 服务端数据库不存完整明文手机号（仅存 HMAC-SHA256 盲索引用于登录查询 + `138****1234` 脱敏展示）；
  - 全部高敏字段（`token`、`refreshToken`、`deviceId`、推送密钥/Webhook、应用级签名密钥）均以独立随机 Nonce + AAD 绑定的 **AES-256-GCM** 加密存储；
  - 管理员后台 `/admin` 仅展示脱敏统计与运维操作入口，**绝不返回或展示任何用户的完整手机号、Token 或推送密钥明文**。
- **防风控、被顶下线与全局熔断护栏**：
  - `public` 模式强制在用户所选窗口内自动分配随机分钟偏移 + 执行前秒级抖动 + 全局串行间隔排队，避免单公网 IP 瞬时并发脉冲；
  - 严格区分**单用户被顶下线**（标为 `auth_invalid`、停跑并仅推送 1 次高优告警）与**上游网关 WAF/密钥失效异常**（连续异常立即触发**全局熔断**暂停全站调度并向站长告警，防止误杀全部用户）；
- **零侵入复用既有协议能力**：向后兼容扩展 `src/lynkco/`，保持原有 CLI 与全部现有 Python 离线单测 100% 通过。

### 2.2 非目标（Non-Goals）
- **不解决领克官方「单设备互斥登录」机制**：协议端登录仍会顶掉领克官方 App，反之亦然；首页与合规门禁必须醒目标红提示，主力控车安卓用户仍建议用 Android Shizuku 控屏版。
- **不做付费系统、计费、会员或开放社交功能**：项目保持免费、个人学习与开源属性。
- **不引入独立数据库服务器或消息队列**：不部署 PostgreSQL、MySQL、Redis 或 Celery，避免挤占小内存云主机并降低开源自部署门槛。
- **本期不做第三方邮件/SMS 通知或自定义多步脚本插件**：推送渠道复用项目成熟的 Bark / 飞书 / 钉钉 / 企业微信四渠道。

### 2.3 反目标（Anti-Goals：出现即视为设计失败）
- 严禁在公开仓库源码、Docker 镜像、设计文档、部署模板或测试中硬编码任何真实 `nativeAppKey`、`nativeAppSecret`、`nativeAppCode`、`loginAppCode`、`SERVER_MASTER_KEY`、`SERVER_ADMIN_TOKEN`、用户凭据、手机号或作者真实服务器 IP/私密域名。
- 严禁在 `RUN_MODE=public` 下以弱密钥、默认密钥或未配置 `SERVER_MASTER_KEY` / `SERVER_ADMIN_TOKEN` 启动服务（必须直接 fail-fast 拒绝启动）。
- 严禁允许绕过合规协议确认、绕过邀请码校验（`public` 模式）或突破 `MAX_ACCOUNTS` 硬上限写入账号。
- 严禁允许迁移 JSON 导入方抢占未验证手机号、重复托管同一领克账号，或通过接管流程继承他人的推送通知配置。
- 严禁将任何用户 Token、`refreshToken`、签名密钥、推送 Webhook 或完整手机号写入日志、错误响应、运行历史或 `/admin` 接口返回值。
- 严禁允许用户提交的 Webhook / 推送参数向内网、回环或云元数据地址（如 `127.0.0.1`、`169.254.169.254`）发起 SSRF 请求。
- 严禁在生产服务器部署过程中修改或中断宿主机上既有的其他业务站点与服务。

---

## 3. 架构方案对比与最终选型（Approaches）

| 候选方案 | 核心技术栈 | 优点与权衡 | 结论 |
| :--- | :--- | :--- | :--- |
| **方案 1：Python FastAPI 单体轻服务 + 复用 `src/lynkco/` + SQLite WAL + 单容器 Docker** | FastAPI + Uvicorn + Python `sqlite3` (WAL) + `cryptography` (HKDF + AES-256-GCM) + 内置 `asyncio` 错峰调度器 + 零构建原生前端 | 常驻内存仅约 **60–90 MB**（硬限 256 MB 绝不挤占同机站点）；直接复用并反哺 `src/lynkco/` 协议逻辑；单容器零外部依赖，GitHub 自部署最简；且目标服务器 Docker Engine 已常驻运行无需额外装守护进程。需将 `src/lynkco/` 扩展为显式传参多账号可重入，并补写纯 Python 版 `keyvault.py` 切片提取 | **采纳（已确认）** |
| **方案 2：Node.js (Fastify) + 复用 `ios/src/core/` + SQLite + 单容器 Docker** | Node 22 + Fastify + SQLite + 复用 `ios/src/core/` | 直接复用 `keyvault.js`，内存同样约 60–100 MB；但目标服务器宿主机无 Node 环境，与主项目 Python 栈割裂，后续领克接口变动需多端同步维护服务端适配器 | **淘汰** |
| **方案 3：前后端分离 + PostgreSQL + Redis + Celery 多容器栈** | Vue/React + FastAPI + Postgres + Redis + Celery | 在 1.6 GiB 机器上仅中间件即占 400–600 MB 易引发 OOM 拖垮同机服务，且开源自部署运维门槛过高 | **淘汰** |

---

## 4. 工程与运行约束（Constraints）

- **运行时与容器规范**：
  - 容器基础镜像：`python:3.12-slim`；
  - 独立依赖清单：`requirements-server.txt`（精简锁定：`fastapi`、`uvicorn[standard]`、`cryptography`、`pydantic`、`requests`、`loguru`、`python-dotenv`），**不修改** `requirements-termux.txt` 的无 PIL/轻量约束；
  - 容器内以非 root 用户（`uid 10001` `appuser`）运行，数据卷仅挂载 `/app/data`（宿主机目录权限 `0700`、SQLite 文件权限 `0600`）；
  - 容器资源硬限制：`mem_limit: 256m`、`cpus: "0.5"`、`pids_limit: 128`、`read_only: true`（配合 `/tmp` tmpfs 与 `/app/data` 持久卷）、`no-new-privileges: true`；
  - 容器端口仅绑定 `127.0.0.1:8100:8100`（不暴露 `0.0.0.0:8100`），由宿主机 Nginx 负责独立子域名的 TLS 1.2/1.3 与反向代理；
  - 生产部署交付（*设计方决策*）：目标服务器已常驻运行 Docker Engine，且镜像仅安装纯 Python 轻量包无需重型编译，生产机直接在独立部署目录 `/opt/lynkco-web/` 本地构建并启动容器，零私有镜像仓库依赖。
- **双模式行为差异（由 `RUN_MODE` 控制）**：

| 能力项 | `RUN_MODE=self_hosted`（开源自部署默认） | `RUN_MODE=public`（公网托管站强制） |
| :--- | :--- | :--- |
| 邀请码准入 | 默认关闭（可按需设 `REQUIRE_INVITE_CODE=true`） | **强制开启**（不可关闭） |
| 名额上限（`MAX_ACCOUNTS`） | 默认 `20`（管理员可调） | 默认 `50`（管理员可调，硬上限控制单 IP 风控） |
| 合规声明门禁与版本更新 | 注册/导入强制勾选；升级后网页端提示重签 | 注册/导入强制勾选；**版本升级后老用户后台定时照常执行不中断，仅在下次访问网页面板时强制弹窗重签解锁操作（已确认）** |
| 每日定时方式 | 允许选错峰窗口或指定具体 `HH:MM` | **仅允许选错峰窗口**，由服务端分配随机分钟 + 执行前抖动 |
| 推送 Webhook / Bark 域名 | 允许官方渠道；管理员可通过实例环境变量 `SELF_HOSTED_BARK_BASE_URL` 配置自建 Bark（*设计方决策*，前端仍只收 `barkKey`） | **严格官方域名白名单**（`api.day.app` / `open.feishu.cn` / `open.larksuite.com` / `oapi.dingtalk.com` / `qyapi.weixin.qq.com`）+ 禁重定向 + 禁私网 IP |
| 手动执行与查状态冷却 | 30 秒冷却 | 3 分钟冷却，单账号每日最多手动触发 5 次 |
| 主密钥与管理员口令校验 | 强制非空（启动缺省时给出生成命令提示） | **严格强校验**（`SERVER_MASTER_KEY` 必须解码为 32 字节，`SERVER_ADMIN_TOKEN` ≥ 24 字符高熵串，缺失直接拒绝启动） |

- **统一业务日时钟**：所有定时调度、当日幂等锁、日限频计数器与前端统计均严格采用北京时间 `Asia/Shanghai`（UTC+8）自然日，并支持注入测试时钟以便 100% 离线单测。

---

## 5. 详细模块设计

### 5.1 仓库增量目录结构

```text
.
├── Dockerfile                         # 新增：精简 Python 3.12-slim 镜像（非 root 运行）
├── .dockerignore                      # 新增：排除 android/、ios/、car-cockpit/、workspace/、*.apk、.env
├── docker-compose.yml                 # 新增：开源自部署一键编排（默认 self_hosted）
├── .env.server.example                # 新增：服务端环境变量模板（含可选管理员告警与密钥生成命令）
├── requirements-server.txt            # 新增：服务端独立锁定依赖
├── deploy/
│   └── nginx/
│       └── lynkco-web.conf.example    # 新增：通用占位符 Nginx HTTPS + 限速反代模板（绝不含个人真实域名/IP）
├── docs/
│   └── SERVER_DEPLOY.md               # 新增：Docker 一键自部署、HTTPS 反代、备份与排错中文指南
├── src/lynkco/
│   ├── keyvault.py                    # 新增：纯 Python 官方 APK 130KB Range 切片与 libkeyvault.so 解析
│   ├── common.py                      # 兼容扩展：允许透传 device_id 与可选签名密钥，不破原有契约
│   ├── login.py                       # 兼容扩展：支持显式传入 secrets；无 loginAppCode 自动回退 build_ios_signature
│   ├── sign.py                        # 兼容扩展：LynkCoSignClient 支持显式传入 secrets
│   ├── share.py                       # 兼容扩展：LynkCoShareClient 支持显式传入 secrets
│   ├── daily_tasks.py                 # 兼容扩展：run_daily_tasks 支持显式传入 secrets / device_id / energy_delay
│   └── notify.py                      # 兼容扩展：新增显式每账号配置发送入口（禁用全局 env 兜底，支持 bark_base_url）
├── server/                            # 新增：独立 FastAPI 服务端 + 移动端优先单页前端
│   ├── __init__.py
│   ├── config.py                      # 环境变量解析、模式强校验、管理员告警配置与安全阈值常量
│   ├── crypto.py                      # HKDF-SHA256、AES-256-GCM(AAD)、scrypt、HMAC 盲索引与会话 Cookie
│   ├── db.py                          # SQLite WAL 连接管理、Schema 建表与事务辅助、物理擦除
│   ├── legal.py                       # 合规声明版本与结构化四项条款文本
│   ├── models.py                      # Pydantic v2 请求/响应模型、URL 白名单/SSRF 校验与脱敏辅助
│   ├── rate_limit.py                  # 滑动窗口内存限流器（IP / 登录标识哈希 / 失败锁定）
│   ├── main.py                        # FastAPI 应用装配、安全头/CSRF 中间件、Lifespan 与静态托管
│   ├── services/
│   │   ├── app_secrets.py             # 应用级签名密钥加密持久化与官方 CDN 一键切片刷新
│   │   ├── admin_alert.py             # 可选管理员运维告警推送（全局熔断 / 密钥失效）
│   │   ├── auth_service.py            # 邀请码核验、极验会话、短信登录、迁移 JSON 导入、密码鉴权/安全接管
│   │   ├── account_service.py         # 账号仪表盘、配置更新、只读查验、手动运行、导出与一键物理销毁
│   │   ├── task_executor.py           # 单账号协议执行编排（每账号锁、错误分类、防回退续期、被顶下线告警）
│   │   └── scheduler.py               # 东八区错峰后台调度循环（随机分钟偏移、30m 单次重试、全局熔断）
│   ├── routers/
│   │   ├── public.py                  # /api/public/*
│   │   ├── auth.py                    # /api/auth/*
│   │   ├── account.py                 # /api/account/*
│   │   └── admin.py                   # /api/admin/*
│   ├── static/
│   │   ├── index.html                 # 车友端入口（/）
│   │   ├── admin.html                 # 管理员后台入口（/admin）
│   │   ├── styles.css                 # 移动端优先暗色/响应式样式
│   │   ├── app.js                     # 车友端交互（合规门禁 + 极验 v4 + 仪表盘 + 一键销毁）
│   │   └── admin.js                   # 管理后台交互（零明文总览 + 邀请码 + 密钥一键刷新 + 熔断恢复）
│   └── tests/                         # 新增：服务端全量离线单测（与根目录原 .venv 依赖隔离）
│       ├── test_server_core.py
│       ├── test_server_security_and_services.py
│       ├── test_server_auth_and_account.py
│       ├── test_server_scheduler.py
│       └── test_server_api.py
└── tests/
    ├── test_keyvault.py               # 新增：Python 切片提取、ZIP/DEFLATE 解压与 libkeyvault.so 解析单测
    └── test_protocol_reentrant.py     # 新增：多账号显式 secrets 注入与每账号通知隔离单测
```

### 5.2 `src/lynkco/` 零破坏多账号可重入改造要点
1. **显式 `secrets` 注入与向后兼容**：
   - 定义规范密钥字典键名：`nativeAppKey`、`nativeAppSecret`、`nativeAppCode`（可选）、`loginAppCode`（可选），与 `LYNKCO_APP_SECRETS` / `ios/src/core/` 完全一致。
   - `login.py`（`get_user_info`、`refresh_token_by_appcode`、`refresh_token_by_signature`、`refresh_token`、`get_security_config`、`validate_geetest`、`send_login_sms`、`login_by_mobile_code`）、`LynkCoSignClient`、`LynkCoShareClient`、`run_daily_tasks` 均新增**可选关键字参数** `secrets: Mapping[str, str] | None = None`。
   - 当 `secrets` 为 `None` 时行为 100% 沿用既有 `common.get_secret(...)`；当显式传入 `secrets` 时**完全不访问**进程 `os.environ` 或 `workspace/state.json`，确保多账号服务端线程安全、零串台。
   - **极验登录对齐 `ios/src/core/client.js`**：`get_security_config` 与 `validate_geetest` 在未提供 `loginAppCode` 时，自动改用 `build_ios_signature`（仅需 `nativeAppKey` + `nativeAppSecret`）。
   - **刷新令牌对齐**：`refresh_token` 在未提供 `nativeAppCode` 时直接走 `refresh_token_by_signature`，不报错空跑。
2. **纯 Python `src/lynkco/keyvault.py`**：
   - 复用标准库 `struct` + `zlib.decompress(payload, -15)`（RFC 1951 Raw DEFLATE）+ `requests` HTTP `Range` 请求；
   - 完整实现与 `ios/src/core/keyvault.js` 等价的流程：查询 `https://app-api-gw-toc.lynkco.com/app/newest/info` 获取最新 Android 版本号（失败回退 `("4.3.3", "4.3.1")`）→ 拉取 APK 尾部 EOCD → 分块扫描中央目录定位 `lib/arm64-v8a/libkeyvault.so` → 拉取本地文件头与压缩体解压（约 130 KB 流量）→ 校验固定偏移 `0x1130` 并在偏移变更时 4 字节对齐扫描 → 提取生产槽位 `nativeAppKey` 与 `nativeAppSecret`。
   - `requests.Session` 默认 `trust_env = False`，立即调用 `register_secret_value(nativeAppSecret)` 防止泄露到日志。
3. **每账号独立通知入口（`src/lynkco/notify.py`）**：
   - 新增 `send_notifications_for_account(title, markdown_body, notify_config, *, bark_base_url=None, level="active", open_url=None, session=None)`：严格只读取传入字典 `notify_config` 中用户自己启用的渠道，**绝不回退读取宿主机环境变量**；请求强制设置 `trust_env = False` 与 `allow_redirects = False`；任一渠道失败单渠道隔离并脱敏记录。
   - `send_bark_notification` 新增向后兼容可选参数 `base_url: str | None = None`（默认 `https://api.day.app`），供自部署模式的实例级 `SELF_HOSTED_BARK_BASE_URL` 使用。

### 5.3 强加密、身份防劫持与隐私存储设计（`server/crypto.py` & `server/db.py`）

#### 5.3.1 密钥派生与字段级加密
- 主密钥输入：`SERVER_MASTER_KEY` 支持 32 字节 raw Base64（标准或 URL-safe）或 64 位 Hex 字符串；启动时解码校验必须恰好 `32` 字节，否则拒绝启动。
- **HKDF-SHA256 域分离派生**（固定盐 `b"lynkco-server-hkdf-v1"`，不同 `info` 派生独立 32 字节密钥）：
  - `K_ENC`（`info=b"field-encryption-v1"`）：AES-256-GCM 字段加密；
  - `K_IDX`（`info=b"blind-index-v1"`）：登录标识与领克账号 ID 盲索引 `HMAC-SHA256(K_IDX, canonical_value).hexdigest()`；
  - `K_SESS`（`info=b"session-signing-v1"`）：会话 Cookie HMAC-SHA256 签名密钥；
  - `K_CSRF`（`info=b"csrf-token-v1"`）：CSRF Token 签名密钥。
- **AES-256-GCM 密文信封**：
  - 格式：`v1:<urlsafe_b64(12B nonce)>:<urlsafe_b64(ciphertext || 16B tag)>`；
  - `AAD = f"{table}:{record_id}:{column}".encode("utf-8")`——密文与表名、行 ID、列名强绑定，防库内跨行/跨列剪切篡改；
  - *设计方决策*：本期采用单主密钥 + `v1:` 版本头，预留未来平滑主密钥轮换扩展空间。
- **用户密码哈希**：`scrypt$n=16384$r=8$p=1$<b64_salt_16B>$<b64_dk_32B>`，恒定时间比对；强制管理密码长度 `8–64` 位。

#### 5.3.2 账号身份防占坑、防重复托管与防通知劫持模型（*设计方安全决策*）
针对迁移 JSON 不含已验证手机号的场景，彻底分离「登录标识」与「领克真实账号归属」：
1. **领克账号唯一指纹 `lynkco_user_id_hash`**：无论是短信登录还是迁移 JSON 导入，入库前必须使用拿到的有效 `token + device_id` 调用 `login.get_user_info` 获取领克官方唯一数字账号 ID，计算 `lynkco_user_id_hash = HMAC-SHA256(K_IDX, "uid:" + account_id)` 并设数据库 `UNIQUE` 约束。**杜绝同一领克账号被重复托管导致双刷 `refreshToken` 竞态**。
2. **区分已验证手机号登录与 JSON 用户名登录**：
   - **短信注册账号**：`login_type = "mobile"`，`login_id_hash = HMAC-SHA256(K_IDX, "mobile:" + mobile)`，`mobile_verified = 1`，`display_label = mask_mobile(mobile)`（如 `138****5678`）。
   - **迁移 JSON 注册账号**：**不接收也不占用任何手机号**，由用户自定义站内用户名 `username`（`4–32` 位 `[a-zA-Z0-9_-]`）+ 本站管理密码：`login_type = "username"`，`login_id_hash = HMAC-SHA256(K_IDX, "user:" + username.lower())`，`mobile_verified = 0`，`display_label = f"JSON:{username[:2]}***"`。**强校验 JSON 必须包含 `refreshToken + deviceId`**，拒绝短期静态 `token` 占位。
3. **真机主短信找回/接管与防通知劫持**：
   - 当用户通过 `reset_password`（或新短信登录撞到已存在的 `lynkco_user_id_hash`）完成**领克官方滑块 + 短信验证码登录**后，证明操作者拥有该领克账号真实控制权：
     - 更新其 `token_enc`、`refresh_token_enc`、`device_id_enc`、`password_hash`，递增 `token_version` 使全部旧会话失效；
     - 若原记录是 JSON 导入账号或登录标识发生切换，则自动切换为已验证手机号并**强制清空原有 `notify_config_enc`**（防止原持有人或攻击者在接管后继续接收该账号推送告警！），在界面明确提示用户重新配置推送渠道。

#### 5.3.3 SQLite Schema（WAL 模式 + 单文件 `data/lynkco_server.db`）
初始化开启 `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;`：

1. **`system_settings`**：键值对运行配置（`max_accounts`、`scheduler_paused`、`scheduler_pause_reason`、`announcement`、`require_invite_code`、`updated_at`）。
2. **`system_secrets`**：单行记录（`id=1`），`secrets_enc`（AES-256-GCM 加密的 `{nativeAppKey, nativeAppSecret, nativeAppCode, loginAppCode}` JSON）、`apk_version`、`source`（`cdn_slice` / `manual`）、`updated_at`。
3. **`invite_codes`**：
   - `id`、`code`（`UNIQUE NOT NULL`，管理员分发准入码，支持后台一键复制）、`note`（备注）、`max_uses`、`used_count`、`expires_at`（可选）、`enabled`（0/1）、`created_at`。
4. **`accounts`**：
   - `id`（UUIDv4 主键，用作 AES-GCM AAD 锚点，绝不使用自增 ID 暴露规模）；
   - `login_type`（`mobile` | `username`）、`login_id_hash`（`UNIQUE NOT NULL`，盲索引）；
   - `lynkco_user_id_hash`（`UNIQUE NOT NULL`，领克官方账号唯一盲索引）；
   - `mobile_verified`（0/1）、`display_label`（脱敏展示名，如 `138****5678` 或 `JSON:ab***`）；
   - `password_hash`（scrypt 哈希）；
   - `token_version`（整数，默认 `1`；改密、重置、接管或销毁时递增）；
   - `token_enc`、`refresh_token_enc`、`device_id_enc`（全部 AES-256-GCM + AAD）；
   - `token_expire_at`、`refresh_expire_at`（整数毫秒时间戳）；
   - `notify_config_enc`（AES-256-GCM + AAD 加密 JSON，含 Bark/飞书/钉钉/企业微信配置）；
   - `do_share`（0/1，默认 1）、`energy_delay_sec`（0–15，默认 5）；
   - `schedule_window`（`early_morning`: 06:30–08:30 / `morning`: 08:30–10:30 / `noon`: 11:30–13:30 / `custom`[仅 `self_hosted`]）；
   - `assigned_minute_of_day`（整数，北京时间 0–1439）；
   - `status`（`active` / `paused_by_user` / `auth_invalid` / `disabled_by_admin`）；
   - `auth_invalid_reason`（脱敏短文本）、`auth_invalid_notified`（0/1，防重复告警）；
   - `last_success_date`（`YYYY-MM-DD`，北京时间当日完整完成幂等锁）；
   - `retry_after_ts`（30 分钟单次自动重试时间戳）、`retry_date`（当日自动重试额度记录，每日最多 1 次）；
   - `last_point`、`last_growth_level`、`last_growth_value`、`last_continue_days`、`last_run_at`、`last_run_status`；
   - `invite_code_id`（外键可空，`ON DELETE SET NULL`）；
   - `legal_accepted_version`、`legal_accepted_at`；
   - `created_at`、`updated_at`。
5. **`run_logs`**：
   - `id`、`account_id`（外键 `ON DELETE CASCADE`）、`biz_date`、`trigger_source`（`scheduled` / `manual` / `retry`）、`status`（`success` / `partial_failed` / `already_done` / `auth_invalid` / `failed`）、`sign_ok`、`share_ok`、`point_before`、`point_after`、`continue_days`、`summary`（严格脱敏短摘要）、`created_at`；
   - 每个账号滚动保留最近 30 条。
6. **一键物理彻底删除流程**：
   - 单一 SQLite 事务内先覆写：`UPDATE accounts SET token_enc='', refresh_token_enc='', device_id_enc='', notify_config_enc='', password_hash='' WHERE id=?`，随后 `DELETE FROM run_logs WHERE account_id=?` 与 `DELETE FROM accounts WHERE id=?`；
   - 同步清除响应中的会话 Cookie，立即释放 1 个名额。

#### 5.3.4 会话、CSRF、安全头与合规版本升级门禁
- **会话 Cookie**：
  - 用户端 `lky_user_session`（7 天）与管理员端 `lky_admin_session`（12 小时）严格分离；
  - 载荷 `base64url(json({role, sub, tv, exp})) + "." + base64url(HMAC-SHA256(K_SESS, payload))`，校验 `tv == accounts.token_version`；
  - `HttpOnly=True`、`SameSite="lax"`、`Secure=True`（`COOKIE_SECURE=true`，生产公网强制启用）。
- **CSRF 防护**：所有 `POST/PUT/PATCH/DELETE` 接口同时校验 `Origin`/`Referer` 同源与 `X-CSRF-Token` Double-Submit Cookie。
- **合规版本升级策略（已确认 2A）**：
  - 当 `account.legal_accepted_version != LEGAL_VERSION` 时：**后台 `scheduler.py` 照常为该账号执行每日定时签到，不打扰老用户**；
  - 仅在用户下次访问网页仪表盘时，`GET /api/account/me` 返回 `legal_reconsent_required: true`，其余 `/api/account/*` 操作端点（除 `GET /api/account/me`、`POST /api/account/legal/accept`、`DELETE /api/account/me`、`POST /api/auth/logout` 外）返回 `403 {"code": "legal_reconsent_required"}`，前端强制弹出新版声明勾选确认后立即恢复面板全部操作。
- **安全响应头**：统一注入 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 与严格 `Content-Security-Policy`（仅允许 `'self'` 与极验官方域名）。

### 5.4 SSRF 防护与推送 URL 校验（`server/models.py`）
- 任何用户提交的推送配置在落库前与发送前均执行严格校验：
  - **Bark**：`barkKey` 仅允许 `[A-Za-z0-9_-]{8,128}`；`public` 模式强制使用官方固定 `https://api.day.app`；`self_hosted` 模式仅允许管理员通过实例级环境变量 `SELF_HOSTED_BARK_BASE_URL` 配置自建 Bark（允许局域网/Docker 内部地址以方便 NAS 自部署，但始终拒绝 `169.254.169.254` 云元数据地址），前端界面不接收自定义 Bark 域名；`barkIcon` 仅允许空或 `https://` 公开域名 URL（禁 IP 字面量与内网域名）。
  - **飞书 Webhook**：必须匹配 `https://open.feishu.cn/open-apis/bot/v2/hook/...` 或 `https://open.larksuite.com/open-apis/bot/v2/hook/...`。
  - **钉钉 Webhook**：必须匹配 `https://oapi.dingtalk.com/robot/send?access_token=...`。
  - **企业微信 Webhook**：必须匹配 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`。
  - 发送端 `requests.Session` 强制设置 `trust_env = False` 且 `allow_redirects = False`，杜绝 302 重定向绕过白名单。

### 5.5 认证登录与公网防刷流程（`server/services/auth_service.py`）

#### 流程 A：新用户滑块 + 短信托管（或老用户忘密码 / 被顶下线恢复）
1. **极验初始化 `POST /api/auth/geetest/init`**：
   - 校验限流器（单 IP ≤ 15 次/时；单手机号哈希冷却）、合规同意版本号；
   - `mode="register"`：校验邀请码有效且未耗尽未过期 + `COUNT(accounts) < max_accounts` + 该 `mobile_hash` 未注册；
   - `mode="reset_password"`：校验该 `mobile_hash` 已存在（**或** 允许用户通过此入口用真实手机号认领其原 JSON 导入的领克账号，无需新邀请码，但在极验初始化时不泄露手机号是否存在的枚举细节给未授权扫描器——若 `public` 模式则用严格 IP 限流兜底）；
   - 校验全局 `system_secrets` 已就绪；生成 16 位随机 `device_id`，调 `login.get_security_config(device_id, secrets=...)`，在内存缓存 5 分钟 TTL 的 `geetest_session`（上限 500 条），返回 `{geetest_session_id, captchaId, apiServer, scene: "mobileLoginSendsms"}`。
2. **发短信 `POST /api/auth/sms/send`**：
   - 核对 `geetest_session_id` 与 `mobile_hash` 匹配 + 单手机号 60 秒冷却 & 24 小时 ≤ 5 次限流；
   - 调 `login.validate_geetest` 换 `certifyId` → 调 `login.send_login_sms`；内存仅留 `mobile_hash` 不留明文手机号。
3. **完成托管 `POST /api/auth/sms/complete`**：
   - 调 `login.login_by_mobile_code` 获取 `token/refreshToken`，随即调用 `login.get_user_info` 获取 `lynkco_user_id` 并计算 `lynkco_user_id_hash`；
   - 在 SQLite 独占事务中：
     - 若命中已有 `lynkco_user_id_hash`（老账号重登或从 JSON 升级认领）：执行第 5.3.2 节安全更新/接管（身份切换时强制清空 `notify_config_enc`），不重复扣减名额；
     - 否则为新托管：复核 `COUNT(accounts) < max_accounts` 并原子扣减邀请码 `used_count`，加密写入凭据与 `assigned_minute_of_day`；
   - 签发 `HttpOnly` 用户 Cookie 并立即销毁 `geetest_session_id`。

#### 流程 B：迁移 JSON 无缝导入（免短信顶号）
- `POST /api/auth/import-json`：校验合规版本、邀请码与名额，校验用户自定义的站内 `username`（唯一）与管理密码，强校验 JSON 含 `refreshToken + deviceId`；
- 在线静默校验凭据有效（必要时续期）并调用 `get_user_info` 获取 `lynkco_user_id_hash`（若该领克账号已在库中则拒绝重复托管，引导去密码登录或短信恢复），校验通过后在独占事务内扣邀请码并加密入库。

#### 流程 C：日常回访密码登录
- `POST /api/auth/login`：接受 `identifier`（11 位手机号或 JSON 用户名）+ 本站管理密码 → 按格式分别计算 `"mobile:"` 或 `"user:"` 盲索引查库 + `scrypt` 恒定时间比对；连续输错 5 次锁定 15 分钟。

### 5.6 错峰调度器、错误分类、全局熔断与单账号执行器（`task_executor.py` & `scheduler.py`）
1. **单账号互斥锁**：内存维护 `dict[account_id, asyncio.Lock]`，避免同一账号并发执行与双刷 `refreshToken` 竞态。
2. **凭据续期防回退**：
   - 优先复用剩余有效期 `> 60` 秒的缓存 `token`，否则调 `login.refresh_token(..., secrets=...)`；
   - 续期成功后**立即**原子回写新的 `token_enc`、`refresh_token_enc`、`token_expire_at`、`refresh_expire_at`，即使后续接口超时也不丢新 `refreshToken`。
3. **严格错误分类（区分上游网关故障 vs 单用户被顶下线）**（*设计方决策*）：
   - **`gateway_error`（系统/网络/网关级异常）**：超时、断连、HTTP `403`/`429`/`5xx`、响应非 JSON、网关签名错误（`InvalidSignature` / `InvalidAppKey` 等）。**绝不将账号误判为 `auth_invalid`**。
   - **`per_user_auth_invalid`（单用户登录态失效）**：HTTP 200 且领克业务响应明确指示 token/refreshToken 过期或被顶下线（且当先用缓存 token 失败时，已补试过一次 `refresh_token` 仍返回业务鉴权失败）。
     - 确认后更新 `status = "auth_invalid"`、`auth_invalid_reason`（脱敏），若 `auth_invalid_notified == 0` 则发 1 次高优告警（Bark `level="timeSensitive"`）并置 `1` 防重复骚扰。
4. **部分失败与自动重试策略**（*设计方决策*）：
   - **完整成功判定**：仅当「签到成功（或今日已签）且（未启用分享 或 分享成功）」时，写入 `last_success_date = today_cst` 并推送完整日报；
   - **部分失败（如签到成功但分享失败）或 `gateway_error`**：若今日尚未用过自动重试（`retry_date != today_cst`），写入 `retry_after_ts = now + 1800`、`retry_date = today_cst`，30 分钟后自动重试 1 次（届时签到已 `already_signed`，仅补跑分享）；
   - **当日重试耗尽仍失败/部分失败**：停止当日重试，向用户推送 1 条明确标注成败明细的报告（不设 `auth_invalid`），次日继续正常调度。
5. **后台调度循环与全局熔断机制（`scheduler.py`）**（*设计方决策*）：
   - 单一 `asyncio.Task` 每 `30` 秒扫描待执行账号，公网模式串行执行（每账号间隔随机 `8–15` 秒 + 首次触发前 `0–30` 秒抖动），同步 HTTP 经 `asyncio.to_thread` 执行不阻塞事件循环；
   - **全局熔断触发条件**：
     1. 连续 `3` 个不同账号触发 `gateway_error`；**或**
     2. 滑动 `10` 分钟窗口内累计 `≥ 5` 个不同账号触发 `per_user_auth_invalid`（高度疑似领克应用级签名密钥更新或出口 IP 遭 WAF 拦截）；
   - **熔断动作**：
     - 立即写库 `system_settings.scheduler_paused = "1"` 及 `scheduler_pause_reason`；
     - 若由「10 分钟内群体 `auth_invalid`」触发，将该批 10 分钟内刚被标记的账号安全回滚为 `active`（避免误杀 50 人）；
     - 若配置了管理员告警环境变量（`ADMIN_BARK_KEY` / `ADMIN_WEBHOOK_URL`），通过 `admin_alert.py` 立即发送 1 条脱敏运维告警，直到管理员在 `/admin` 排查（如刷新应用密钥）后手动恢复调度。

### 5.7 核心 API 路由契约

| 路由分组 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **公开元信息** | `GET /api/public/info` | 返回模式、是否需邀请码、已用/最大名额、合规条款全文与版本、应用密钥是否就绪、公告 |
| | `GET /api/health` | 健康检查（校验 SQLite 与调度器存活，供 Docker `HEALTHCHECK`） |
| **认证与接入** | `POST /api/auth/invite/check` | 预检邀请码有效性与余量（带 IP 限流） |
| | `POST /api/auth/geetest/init` | 校验合规+准入+名额，返回极验 v4 参数与短时 `geetest_session_id` |
| | `POST /api/auth/sms/send` | 提交极验结果换 `certifyId` 并触发领克短信验证码 |
| | `POST /api/auth/sms/complete` | 短信登录领克、查 `get_user_info` 去重、设站内密码、加密入库并写会话 Cookie |
| | `POST /api/auth/import-json` | 通过迁移 JSON + 自定义站内用户名/密码注册托管（免短信顶号） |
| | `POST /api/auth/login` | 手机号或用户名 + 本站管理密码登录 |
| | `POST /api/auth/logout` | 注销当前会话 Cookie |
| **车友个人面板** | `GET /api/account/me` | 返回脱敏展示名、状态、分配时段、最近积分/成长/连签、推送渠道已配布尔态（**不回传密钥明文**）、`legal_reconsent_required` |
| | `POST /api/account/legal/accept` | 老用户补签最新合规声明版本 |
| | `PUT /api/account/settings` | 更新分享开关、积分延迟、执行窗口、推送配置（留空保留原密钥，支持单渠道清空） |
| | `PUT /api/account/password` | 修改本站管理密码（递增 `token_version` 换发新 Cookie） |
| | `POST /api/account/rebind-json` | 已登录用户粘贴新迁移 JSON 覆盖自身凭据（校验同 `lynkco_user_id_hash`）并恢复 `active` |
| | `POST /api/account/test-notify` | 向当前已配置渠道发送脱敏测试推送（受冷却限流） |
| | `POST /api/account/status-check` | 只读查验领克线上积分与今日签到状态（不写防重锁、不发推送） |
| | `POST /api/account/run-now` | 手动立即执行一次每日签到与分享（受冷却与日次数限流） |
| | `POST /api/account/clear-today-lock` | 清除今日完成锁以便手动重跑 |
| | `GET /api/account/logs` | 返回最近 30 条脱敏运行历史 |
| | `POST /api/account/export-migration` | 二次核验本站密码后，**仅导出用户自有凭据与推送配置**（兼容 iOS/Android 迁移 JSON，**绝不含服务端 `system_secrets`**，*设计方决策*） |
| | `DELETE /api/account/me` | 二次核验本站密码后，**物理彻底销毁**该用户全部凭据、配置与运行日志并释放名额 |
| **管理员后台** | `POST /api/admin/login` / `logout` | `SERVER_ADMIN_TOKEN` 鉴权登录与登出 |
| | `GET /api/admin/overview` | 名额统计、今日成功/部分失败/失败/被顶下线统计、调度器与全局熔断原因、应用密钥状态与来源 |
| | `POST /api/admin/secrets/refresh-cdn` | 一键从领克官方 CDN 拉取 130 KB 切片提取 `nativeAppKey/Secret` 并加密存库 |
| | `PUT /api/admin/secrets/manual` | 手动导入/覆盖 `LYNKCO_APP_SECRETS` JSON |
| | `GET/POST/PATCH/DELETE /api/admin/invites` | 邀请码列表、生成、启停与删除 |
| | `GET /api/admin/accounts` | 脱敏账号列表（仅显示 `display_label`、状态、分配时段、最近结果，**零明文凭据**） |
| | `PATCH /api/admin/accounts/{id}` / `DELETE` | 紧急禁用/恢复或物理删除异常账号 |
| | `PUT /api/admin/settings` | 修改 `max_accounts`、手动暂停/恢复调度器（清除熔断原因）、更新首页公告 |

### 5.8 前端界面设计要点（`server/static/`）
- **零构建依赖原生前端**：原生 HTML5 + 现代 CSS + 模块化原生 JS（移动端优先、iOS Safari 流畅兼容，无需 Node/Vite 构建）。
- **车友端（`/`）**：合规门禁（4 项声明 + 标红单设备互踢警告）→ 接入/登录双 Tab（显示剩余名额、滑块短信登录与迁移 JSON 用户名导入自由切换）→ 个人仪表盘（状态卡 + 预计错峰时间 + 快捷按钮 + 推送折叠卡 + 近 30 次记录 + 底部危险区「导出迁移 JSON」与红框「一键彻底销毁」）。
- **管理员后台（`/admin`）**：独立页面，展示全局熔断状态横幅（支持一键解除）、应用密钥一键 CDN 切片提取、邀请码生成与复制、脱敏账号健康度列表。

---

## 6. 开源发布与生产服务器隔离部署方案（B + C）

### 6.1 GitHub 开源自部署（B）
- 仓库提供 `Dockerfile`、`docker-compose.yml`、`.env.server.example`、`deploy/nginx/lynkco-web.conf.example`（占位域名 `lynkco.example.com`）与 `docs/SERVER_DEPLOY.md`。
- 同步更新仓库 [README.md](file:///d:/Antigravity%20work/lky/README.md)：保留「本地零服务器客户端（Android / iOS / Python / Termux）」的原有隐私承诺，单列「开源自部署 Web 服务端（Docker 一键部署）」入口与安全提示，**不泄露任何作者个人服务器 IP、域名或内部站点信息**。

### 6.2 个人云服务器公网加固部署（C · 仅落盘远端，不入 Git）
- 在个人目标云服务器独立目录 `/opt/lynkco-web/` 部署：
  - 本地生成独立 `.env`（权限 `0600`，`RUN_MODE=public`、`MAX_ACCOUNTS=50`、强随机 `SERVER_MASTER_KEY` / `SERVER_ADMIN_TOKEN`、可选站长告警渠道）；
  - 数据卷 `/opt/lynkco-web/data/`（权限 `0700`），容器硬限 `256m` 内存、`0.5` CPU、只读根文件系统，仅监听 `127.0.0.1:8100`；
  - 独立子域名新增 DNS `A` 记录后，在宿主机 Nginx 新建独立站点配置并通过 `certbot --nginx` 签发独立 Let's Encrypt HTTPS 证书，附加 `/api/auth/` 速率限制与安全响应头，完全不动宿主机既有个人博客站点；
  - 上线验收：校验既有博客零回归 → `/api/health` 绿灯 → `/admin` 一键 CDN 提取应用密钥并建首个邀请码 → 手机 Safari 全链路闭环测试与一键销毁测试。
- 严格遵循安全红线：所有代码先在本地通过全量离线测试，**仅在用户明确指示后执行 `git push` 与远端部署**。

---

## 7. 测试与验收标准

- **全量离线自动化测试**（零真实领克网关请求、零真实短信/推送、零真实 `workspace/` 读写）：
  1. 既有组合验收全部保持绿灯：`compileall -q src tests` + 原有测试文件零回归；
  2. `tests/test_keyvault.py`：构造模拟 ZIP（Stored + Raw DEFLATE 压缩）+ 模拟 `libkeyvault.so`（固定偏移 `0x1130` 与漂移偏移扫描），Mock HTTP Range 验证切片提取与脱敏登记；
  3. `server/tests/test_server_*.py`（FastAPI `TestClient` + 独立临时 SQLite + Mock 领克网关/推送 + 注入北京时间时钟，在 Python 3.12 服务端虚拟环境中运行，不污染根目录原 `.venv`）：
     - **密码学与零明文**：HKDF 域分离、AES-256-GCM 加解密、AAD 跨行/跨列篡改必败、scrypt 验证、对 SQLite 二进制文件全文扫描确认**不含明文手机号/Token/RefreshToken/密钥/Webhook**；
     - **安全与身份门禁**：`public` 弱主密钥拒启动、未勾选合规拒注册、老用户声明升级后定时照常跑但面板操作被 `403` 拦截直至重签、无效/耗尽/过期邀请码拒注册、并发超 `MAX_ACCOUNTS` 拦截、JSON 导入拒绝纯静态 token、同一领克账号 `lynkco_user_id_hash` 防重复托管、短信接管重置密码时强制清空原 `notify_config_enc` 防通知劫持、CSRF 拦截、SSRF 私网/重定向/非官方 Webhook 拦截（含 `self_hosted` `SELF_HOSTED_BARK_BASE_URL` 拦截云元数据）；
     - **业务、熔断与销毁**：极验→短信→登录闭环、Token 续期防回退、部分失败（签成功享失败）30 分钟单次重试、单账号被顶下线置 `auth_invalid` 且告警不重复、连续 `3` 次 `gateway_error` 或 10 分钟内 `≥ 5` 个 `auth_invalid` 触发全局熔断（自动暂停调度 + 回滚误杀 + 触发管理员告警）、`export-migration` 仅导用户数据不含 `system_secrets`、一键物理彻底销毁后数据与日志清零且名额立即释放、`/admin` 全部接口响应零用户明文。

---

## 8. 明确留给实现阶段决定的细节（Left to Builder）

- 前端 CSS 具体色板、微动效、Toast 样式与极验加载兜底文案；
- SQLite 内部索引命名与 `run_logs` 滚动清理查询的具体 SQL 写法；
- `Dockerfile` 分层缓存优化细节；
- `rate_limit.py` 内部过期桶惰性回收周期。
