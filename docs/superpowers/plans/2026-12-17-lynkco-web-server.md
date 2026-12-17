# Lynk & Co 在线服务器版（开源自部署 Docker + 公网加固托管站）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在本仓库构建一套「B 开源 Docker 一键自部署 + C 公网强加密托管站」合一的轻量领克自动签到 Web 服务，包含纯 Python 切片密钥提取、多账号可重入协议扩展、AES-256-GCM 字段级强加密 SQLite 持久化、合规与邀请码门禁、东八区错峰全局熔断调度、零构建移动端前端及开源部署套件。

**Architecture:** 向后兼容扩展 `src/lynkco/` 使其支持无全局环境污染的显式 `secrets` 注入与每账号独立通知，并补写纯 Python 版 `src/lynkco/keyvault.py`。在此之上新建独立 `server/` FastAPI 单体轻服务（SQLite WAL + HKDF/AES-256-GCM AAD 加密 + `asyncio` 错峰全局熔断调度 + 零构建静态前端），打包为非 root 只读根文件系统单容器 Docker 镜像（`python:3.12-slim`），与既有客户端/测试零冲突。

**Tech Stack:** Python 3.12+、FastAPI、Uvicorn、Pydantic v2、`cryptography`（HKDF-SHA256 + AES-256-GCM）、标准库 `sqlite3` / `hashlib.scrypt` / `zlib` / `asyncio`、`requests`、`loguru`、原生 HTML5/CSS/JS（内嵌极验 v4）、Docker / Docker Compose、Nginx。

**Spec:** `docs/superpowers/specs/2026-12-17-lynkco-web-server-design.md`

---

## Global Constraints

- **公开仓库零个人隐私红线**：所有代码、文档、Nginx 模板（`deploy/nginx/lynkco-web.conf.example`）、测试与提交信息中，严禁出现作者真实服务器 IP、真实域名、宿主机已有博客内部路径、真实领克应用密钥、真实 Token 或真实手机号；一律使用 `lynkco.example.com`、`<SERVER_IP>` 等占位符。
- **既有代码与 Termux 零回归**：不得破坏原 `.venv` 下既有组合验收命令 `.\.venv\Scripts\python.exe -m compileall -q src tests` 与既有单元测试；`src/ui_auto/` 仍严禁顶层导入 `PIL`；`requirements-termux.txt` 不受服务端依赖影响。
- **服务端独立依赖与本地测试环境**：服务端依赖锁定在 `requirements-server.txt`（`fastapi`、`uvicorn[standard]`、`cryptography`、`pydantic`、`requests`、`loguru`、`python-dotenv`）；开发/离线测试使用 `uv` 创建的 Python 3.12 隔离虚拟环境 `.venv-server`（加装 `httpx` 供 FastAPI `TestClient` 使用），并确保 `.venv-server/`、`data/`、`.env.server` 加入 `.gitignore`。
- **全量离线测试隔离**：所有测试严禁发起真实领克网关/短信/推送/CDN HTTP 请求、严禁读写项目真实 `workspace/` 或 `.env`；一律使用 `tempfile.TemporaryDirectory()` + Mock Session + 注入东八区时钟，并在 `setUp`/`tearDown` 中调用 `common.clear_registered_secrets()`。
- **双模式硬边界**：`RUN_MODE=public` 强制要求 32 字节 `SERVER_MASTER_KEY`、≥24 字符高熵 `SERVER_ADMIN_TOKEN`、强制邀请码准入、仅允许错峰窗口、严格官方 Webhook 白名单（禁重定向与私网 IP）；`RUN_MODE=self_hosted` 允许关闭邀请码、自定义精确时间及实例级 `SELF_HOSTED_BARK_BASE_URL`（仍拦截 `169.254.169.254`）。
- **合规版本升级口径（2A）**：合规条款版本（`LEGAL_VERSION = "2026-12-17-v1"`）升级时，老用户后台定时签到照常运行不中断，仅网页仪表盘拦截除 `GET /api/account/me`、`POST /api/account/legal/accept`、`DELETE /api/account/me`、`POST /api/auth/logout` 以外的请求并返回 `403 {"code": "legal_reconsent_required"}`。
- **绝不未经指令执行 `git push` 或修改远端生产服务器**。

---

## Review Focus

1. **并发超发名额与单次邀请码竞争**：剩余 1 个名额或 1 次邀请码时，两个并发注册/导入请求同时提交，必须由 SQLite 原子事务保证仅 1 个成功、另 1 个收到 `409` 且不写脏数据或超额扣减（钉死在 Task 5 测试）。
2. **上游极验 `apiServer` 异常域名注入**：领克 `/auth/v1/security/config` 若返回非 HTTPS 或非极验/吉利域名，后端必须拒绝返回给前端，防止恶意脚本注入或触发 CSP 故障（钉死在 Task 5 测试）。
3. **东八区跨午夜重试边界（23:45 瞬断 → 00:15 补跑）**：跨自然日执行重试时，`biz_date`、`last_success_date`、`retry_date` 必须按实际执行时刻的东八区日期写入，避免误将次日标记为前日或导致次日漏签（钉死在 Task 6 测试）。
4. **个人设置增量更新与空字段误清空**：因面板不回传已加密推送密钥明文，用户修改分享开关/定时窗口时推送输入框留空必须保持原密文不变，仅在显式传 `clear_* = true` 时才擦除对应渠道（钉死在 Task 5 & Task 7 测试）。
5. **畸形 JSON / 篡改或失效 `token_version` Cookie**：粘贴截断/超长迁移 JSON 或重放改密前的旧会话 Cookie 时，必须返回干净 `400`/`401` JSON 且绝不将敏感粘贴文本写入日志或抛出 500 堆栈（钉死在 Task 3、Task 5 & Task 7 测试）。

---

### Task 1: 纯 Python 官方 APK 切片密钥提取模块（`src/lynkco/keyvault.py`）

**Files:**
- Create: `src/lynkco/keyvault.py`
- Test: `tests/test_keyvault.py`

**Interfaces:**
- Consumes: `src.lynkco.common.register_secret_value`, `src.lynkco.common.redact_text`
- Produces:
  - `KEYVAULT_ENTRY_PATH = "lib/arm64-v8a/libkeyvault.so"`
  - `LYNKCO_VERSION_INFO_URL = "https://app-api-gw-toc.lynkco.com/app/newest/info"`
  - `LYNKCO_APK_CDN_PREFIX = "https://app-cdn.lynkco.com/android/lynkco-64-v"`
  - `DEFAULT_FALLBACK_APK_VERSIONS = ("4.3.3", "4.3.1")`
  - `extract_keyvault_from_so(lib_bytes: bytes, *, app_key: str = "", app_code: str = "") -> dict[str, Any]`（返回 `nativeAppKey`, `nativeAppSecret`, `slotCount`, `matchedOffset`）
  - `fetch_zip_entry_by_range(url: str, entry_name: str = KEYVAULT_ENTRY_PATH, *, session: requests.Session | None = None, timeout: int = 30, retries: int = 2, retry_delay: float = 0.5) -> dict[str, Any]`（返回 `bytes`, `downloadedBytes`, `totalApkBytes`, `compressedSize`）
  - `fetch_app_secrets_from_official_apk(*, session: requests.Session | None = None, preferred_versions: tuple[str, ...] = DEFAULT_FALLBACK_APK_VERSIONS, timeout: int = 30, retries: int = 2, retry_delay: float = 0.5) -> dict[str, Any]`（返回 `nativeAppKey`, `nativeAppSecret`, `apkVersion`, `downloadedBytes`, `totalApkBytes`, `matchedOffset`）

- [ ] **Step 1: 编写失败测试 `tests/test_keyvault.py`**

覆盖 4 个核心用例：
1. `test_extract_keyvault_fixed_offset_and_fallback_scan`：构造合规 4 槽位 XOR 编码 `libkeyvault.so` 二进制（9 位数字 `nativeAppKey` + 32 位字母数字 `nativeAppSecret`），分别放置在固定偏移 `0x1130` 与漂移偏移 `0x1540`，验证均能精确解出槽位 1 并支持 `app_key`/`app_code` 筛选。
2. `test_fetch_zip_entry_by_range_stored_and_deflated`：用标准库 `zipfile` 在内存生成包含 `lib/arm64-v8a/libkeyvault.so` 的 `ZIP_STORED` 与 `ZIP_DEFLATED` 两种模拟 APK，构造支持 `Range: bytes=start-end` 与 `Content-Range` 的 Mock Session，验证 `fetch_zip_entry_by_range` 仅下载尾部+目录+目标切片并逐字节还原内容。
3. `test_fetch_app_secrets_version_probe_fallback_and_secret_registered`：Mock `/app/newest/info` 返回 `4.4.0`（CDN 404）后自动回退 `4.3.3` 成功提取，同时断言提取出的 `nativeAppSecret` 已被注册到 `common.redact_text` 脱敏表。
4. `test_extract_keyvault_invalid_so_raises_runtime_error`：全零或长度不足字节抛出清晰 `RuntimeError`。

- [ ] **Step 2: 运行测试确认失败**

Run: `.\.venv\Scripts\python.exe -m unittest tests.test_keyvault -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'src.lynkco.keyvault'`)

- [ ] **Step 3: 实现 `src/lynkco/keyvault.py`**

使用标准库 `struct`、`zlib.decompress(raw_payload, -15)` 与 `requests.Session`（强制 `trust_env = False`）完整复现 `ios/src/core/keyvault.js` 的 EOCD 查找（尾部 64KB 切片）、分块中央目录扫描（64KB→256KB→512KB→1MB）、本地文件头偏移解压与 4 槽位 XOR 结构解析（`KEYVAULT_TABLE_OFFSET = 0x1130`、`KEYVAULT_ENTRY_SIZE = 0x7C`，偏移不匹配时 4 字节对齐扫描）。提取成功后立即调用 `register_secret_value(native_app_secret)`，错误文案走 `redact_text`。

- [ ] **Step 4: 运行测试确认通过**

Run: `.\.venv\Scripts\python.exe -m unittest tests.test_keyvault -v`
Expected: PASS（4/4 OK）

- [ ] **Step 5: Commit**

```powershell
git add src/lynkco/keyvault.py tests/test_keyvault.py
git commit -m "feat(protocol): add pure Python official APK range keyvault extractor"
```

---

### Task 2: `src/lynkco/` 多账号可重入显式传参扩展（零破坏向后兼容）

**Files:**
- Modify: `src/lynkco/login.py`
- Modify: `src/lynkco/sign.py`
- Modify: `src/lynkco/share.py`
- Modify: `src/lynkco/daily_tasks.py`
- Modify: `src/lynkco/notify.py`
- Test: `tests/test_protocol_reentrant.py`

**Interfaces:**
- Consumes: `src.lynkco.common` 既有签名、脱敏、重试工具（冻结签名不破）
- Produces（全部通过可选关键字参数向后兼容扩展）:
  - `login.py`:
    - `get_user_info(token, device_id, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, str]`
    - `refresh_token_by_appcode(refresh_token_value, device_id, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`
    - `refresh_token_by_signature(refresh_token_value, device_id, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`
    - `refresh_token(refresh_token_value, device_id, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`（无 `nativeAppCode` 时直接走 HMAC 签名方案）
    - `get_security_config(device_id, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`（无 `loginAppCode` 时自动回退 `build_ios_signature`，对齐 `ios/src/core/client.js`）
    - `validate_geetest(device_id, lot_number, captcha_output, pass_token, gen_time, scene, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`（无 `loginAppCode` 回退 `build_ios_signature`）
    - `send_login_sms(device_id, mobile, certify_id, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`
    - `login_by_mobile_code(device_id, mobile, verification_code, session=None, *, secrets: Mapping[str, str] | None = None) -> dict[str, Any]`
  - `sign.py`: `LynkCoSignClient(token, *, session=None, device_id=None, secrets: Mapping[str, str] | None = None)`
  - `share.py`: `LynkCoShareClient(token, *, session=None, device_id=None, secrets: Mapping[str, str] | None = None)`
  - `daily_tasks.py`: `run_daily_tasks(token, *, do_share=True, session=None, device_id: str | None = None, secrets: Mapping[str, str] | None = None, energy_delay: float | None = None)`
  - `notify.py`:
    - `send_bark_notification(..., base_url: str | None = None)`
    - `send_notifications_for_account(title: str, markdown_body: str, notify_config: Mapping[str, Any], *, bark_base_url: str | None = None, level: str = "active", open_url: str | None = None, session: requests.Session | None = None) -> dict[str, dict[str, Any]]`（强制 `trust_env=False` 与 `allow_redirects=False`，绝不读取环境变量兜底）

- [ ] **Step 1: 编写失败测试 `tests/test_protocol_reentrant.py`**

覆盖 5 个用例：
1. `test_geetest_and_refresh_work_with_only_app_key_and_secret_no_env`：清空进程环境变量与 state，仅显式传 `secrets={"nativeAppKey": "123456789", "nativeAppSecret": "A"*32}`（无 `loginAppCode`、`nativeAppCode`），验证 `get_security_config`、`validate_geetest`、`send_login_sms`、`login_by_mobile_code`、`get_user_info`、`refresh_token` 均不访问 `os.environ` 且正确产出 `X-Ca-Key == "123456789"` 与 HMAC 签名头。
2. `test_sign_share_and_daily_tasks_use_explicit_secrets_and_device_id`：同一进程内连续用两组不同 `secrets` + `device_id` 调用 `run_daily_tasks(..., energy_delay=0)`，断言各自请求头中的 `X-Ca-Key` 与 `gl_dev_id` 严格隔离不串台。
3. `test_send_notifications_for_account_never_reads_env_and_disables_redirects`：环境变量里预先塞满 `LYNKCO_BARK_KEY`、`LYNKCO_FEISHU_WEBHOOK`，向 `send_notifications_for_account` 传入空 `notify_config={}`，断言全部渠道返回 `{"skipped": True}` 且零网络调用；再传入单用户 Bark（自定义 `bark_base_url` + `level="timeSensitive"`）与飞书配置，断言 `session.get`/`post` 携带 `allow_redirects=False`、`trust_env is False` 且仅推送给传入的目标。
4. `test_send_notifications_for_account_isolates_single_channel_error`：Bark 抛异常不影响同用户的飞书推送成功，且错误文案脱敏。

- [ ] **Step 2: 运行测试确认失败**

Run: `.\.venv\Scripts\python.exe -m unittest tests.test_protocol_reentrant -v`
Expected: FAIL (`TypeError: unexpected keyword argument 'secrets'` / `ImportError`)

- [ ] **Step 3: 向后兼容修改 `src/lynkco/{login,sign,share,daily_tasks,notify}.py`**

在 `login.py` 内增加轻量辅助 `_resolve_secret_pair(secrets)` 与 `_optional_secret(secrets, key_name)`：当 `secrets is not None` 时只查 `secrets` 字典（支持 `nativeAppKey`/`NATIVE_APP_KEY` 大小写规格兼容）并调用 `register_secret_value`，严禁读取全局 env 或 `state.json`；当 `secrets is None` 时沿用既有 `common.get_secret(...)`。在 `notify.py` 的 `_get_json` 与 `_post_json` 中显式传 `allow_redirects=False`，实现 `send_notifications_for_account`（读取 `barkKey`/`barkGroup`/`barkMethod`/`barkTtl`/`barkIcon`/`feishuWebhook`/`dingtalkWebhook`/`wecomWebhook`）与 `base_url` 参数。

- [ ] **Step 4: 运行新增测试与既有全部回归测试**

Run: `.\.venv\Scripts\python.exe -m compileall -q src tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v`
Expected: PASS（既有全部测试 + `test_keyvault` + `test_protocol_reentrant` 全部 OK）

- [ ] **Step 5: Commit**

```powershell
git add src/lynkco/login.py src/lynkco/sign.py src/lynkco/share.py src/lynkco/daily_tasks.py src/lynkco/notify.py tests/test_protocol_reentrant.py
git commit -m "feat(protocol): support reentrant explicit secrets and per-account notifications"
```

---

### Task 3: 服务端依赖与核心基础设施（配置、强加密、合规条款、SQLite WAL、限流）

**Files:**
- Create: `requirements-server.txt`
- Modify: `.gitignore`（追加 `.venv-server/`、`data/`、`.env.server`）
- Create: `server/__init__.py`
- Create: `server/config.py`
- Create: `server/crypto.py`
- Create: `server/legal.py`
- Create: `server/db.py`
- Create: `server/rate_limit.py`
- Test: `server/tests/test_server_core.py`

**Interfaces:**
- Consumes: 标准库 `sqlite3`, `hashlib`, `hmac`, `secrets`, `zoneinfo`, `cryptography.hazmat.primitives.ciphers.aead.AESGCM`, `cryptography.hazmat.primitives.kdf.hkdf.HKDF`
- Produces:
  - `server/config.py`: `ServerConfig` dataclass + `load_server_config(env: Mapping[str, str] | None = None) -> ServerConfig` + `validate_self_hosted_bark_url(url: str) -> str`（始终阻断 `169.254.169.254` 云元数据）
  - `server/crypto.py`: `CryptoBox(master_key_bytes: bytes)`
    - `encrypt_field(plaintext: str, *, table: str, record_id: str, column: str) -> str`（格式 `v1:<b64_nonce>:<b64_ct_tag>`）
    - `decrypt_field(ciphertext: str, *, table: str, record_id: str, column: str) -> str`
    - `blind_index(namespace: str, value: str) -> str`
    - `hash_password(password: str) -> str` / `verify_password(password: str, stored: str) -> bool`（`scrypt` 恒定时间比对）
    - `sign_session(payload: dict[str, Any]) -> str` / `verify_session(token: str, *, now_ts: int | None = None) -> dict[str, Any] | None`
    - `issue_csrf_token() -> str` / `verify_csrf_token(cookie_val: str, header_val: str) -> bool`
  - `server/legal.py`: `LEGAL_VERSION = "2026-12-17-v1"`, `LEGAL_SECTIONS: list[dict[str, Any]]`, `get_legal_document() -> dict[str, Any]`
  - `server/db.py`: `Database(db_path: Path)`
    - `init_schema(default_settings: Mapping[str, str]) -> None`（建 5 张表：`system_settings`, `system_secrets`, `invite_codes`, `accounts`, `run_logs`；开启 `WAL`、`foreign_keys=ON`、`busy_timeout=5000`）
    - `transaction()`（SQLite `BEGIN IMMEDIATE` 独占写事务上下文管理器）
    - `connect()`（只读/普通连接上下文管理器）
    - `hard_delete_account(account_id: str) -> bool`（先覆写密文/密码哈希为空串再删除 `run_logs` 与 `accounts`）
  - `server/rate_limit.py`: `SlidingWindowLimiter`（`check_and_hit(bucket, limit, window_sec, now_ts=None) -> tuple[bool, int]`, `record_failure` / `is_locked` / `clear_failures`）

- [ ] **Step 1: 准备 `requirements-server.txt`、更新 `.gitignore` 并用 `uv` 初始化 `.venv-server`（Python 3.12）**

创建 `requirements-server.txt`（锁定兼容 Python 3.12 的 `fastapi`、`uvicorn[standard]`、`cryptography`、`pydantic`、`requests`、`loguru`、`python-dotenv`），向 `.gitignore` 追加 `.venv-server/`、`data/`、`.env.server`。使用 `uv venv --python 3.12 .venv-server` 与 `uv pip install --python .venv-server\Scripts\python.exe -r requirements-server.txt httpx` 安装隔离测试环境。

- [ ] **Step 2: 编写失败测试 `server/tests/test_server_core.py`**

覆盖 6 个用例：
1. `test_config_fail_fast_in_public_mode_and_metadata_ssrf_blocked`：`public` 模式下缺失/短于 32 字节 `SERVER_MASTER_KEY` 或短于 24 字符 `SERVER_ADMIN_TOKEN` 必抛 `ValueError`；`public` 模式强制 `require_invite_code=True`、`cookie_secure=True`；`SELF_HOSTED_BARK_BASE_URL=http://169.254.169.254/latest` 必抛 `ValueError`，而 `http://bark:8080` 在 `self_hosted` 下允许。
2. `test_crypto_hkdf_aes_gcm_aad_tamper_fails`：加密后密文以 `v1:` 开头，正常解密还原；跨 `record_id` 或跨 `column` 解密必抛异常（AAD 绑定防跨行剪切）；修改单比特密文必抛异常；盲索引按 namespace 域隔离（`"mobile:138..." != "user:138..."`）。
3. `test_crypto_scrypt_and_session_cookie_tamper_or_expiry`：密码正确通过、错误拒绝；签名 Cookie 篡改任意字节或超过 `exp` 均返回 `None`（钉死 Review Focus #5）。
4. `test_db_schema_zero_plaintext_and_hard_delete`：写入包含真实样式 `token`/`refreshToken`/`barkKey` 的加密记录后，直接读取 SQLite 二进制文件原文搜索，断言**不包含任何明文手机号、token、refreshToken 或 barkKey**；调用 `hard_delete_account` 后 `accounts` 与 `run_logs` 均归零。
5. `test_rate_limiter_sliding_window_and_lockout`：超出窗口次数返回 `(False, retry_after)`，时间推进后恢复；连续失败 5 次触发 15 分钟锁定。
6. `test_legal_document_contains_four_required_sections`：校验 `LEGAL_VERSION` 与 4 个结构化条款存在且包含单设备互斥登录与一键销毁说明。

- [ ] **Step 3: 运行测试确认失败**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_core.py" -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'server'`)

- [ ] **Step 4: 实现 `server/{__init__,config,crypto,legal,db,rate_limit}.py`**

按 Spec 第 4 节与第 5.3 节精确实现全部字段与 Schema 约束（包含 `accounts.login_type`, `login_id_hash UNIQUE`, `lynkco_user_id_hash UNIQUE`, `mobile_verified`, `display_label`, `token_version`, `legal_accepted_version`, `retry_after_ts`, `retry_date` 等）；`db.py` 初始化时将新建 SQLite 文件权限尽量收紧（POSIX `chmod 0o600`）。

- [ ] **Step 5: 运行测试确认通过**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_core.py" -v`
Expected: PASS（6/6 OK）

- [ ] **Step 6: Commit**

```powershell
git add .gitignore requirements-server.txt server/__init__.py server/config.py server/crypto.py server/legal.py server/db.py server/rate_limit.py server/tests/__init__.py server/tests/test_server_core.py
git commit -m "feat(server): add config, AES-256-GCM crypto, legal terms, SQLite WAL db, and rate limiter"
```

---

### Task 4: Pydantic 模型 + SSRF 白名单校验 + 应用密钥服务 + 站长运维告警

**Files:**
- Create: `server/models.py`
- Create: `server/services/__init__.py`
- Create: `server/services/app_secrets.py`
- Create: `server/services/admin_alert.py`
- Test: `server/tests/test_server_security_and_services.py`

**Interfaces:**
- Consumes: `server.config.ServerConfig`, `server.crypto.CryptoBox`, `server.db.Database`, `src.lynkco.keyvault`, `src.lynkco.notify`
- Produces:
  - `server/models.py`:
    - 校验函数：`validate_mobile(v) -> str`、`validate_username(v) -> str`、`validate_password(v) -> str`、`validate_bark_key(v) -> str`、`validate_bark_icon(v) -> str`、`validate_webhook_url(channel: str, url: str) -> str`、`validate_geetest_api_server(url: str) -> str`（仅允许 `https://` 且主机属于 `geely.com` / `geetest.com` / `lynkco.com` 及其子域名，钉死 Review Focus #2）
    - Pydantic v2 模型：`InviteCheckRequest`, `GeetestInitRequest`, `SmsSendRequest`, `SmsCompleteRequest`, `ImportJsonRequest`, `LoginRequest`, `AccountSettingsUpdateRequest`（支持每个渠道独立 `clear_bark` / `clear_feishu` / `clear_dingtalk` / `clear_wecom` 布尔位，钉死 Review Focus #4）, `ChangePasswordRequest`, `RebindJsonRequest`, `PasswordConfirmRequest`, `AdminLoginRequest`, `AdminInviteCreateRequest`, `AdminInvitePatchRequest`, `AdminSettingsUpdateRequest`, `AdminSecretsManualRequest`
  - `server/services/app_secrets.py`: `AppSecretsService(db, crypto)`
    - `get_secrets() -> dict[str, str] | None`
    - `get_status() -> dict[str, Any]`（只返回就绪布尔态、来源、apk_version、updated_at，零明文）
    - `save_manual(secrets_payload: Mapping[str, Any]) -> dict[str, Any]`
    - `refresh_from_cdn(*, session=None) -> dict[str, Any]`
  - `server/services/admin_alert.py`: `AdminAlertService(config)`
    - `send_alert(title: str, body: str, *, session=None) -> dict[str, Any]`（仅在配置了 `ADMIN_BARK_KEY` 或 `ADMIN_WEBHOOK_URL` 时推送脱敏运维告警，异常吞并记日志）

- [ ] **Step 1: 编写失败测试 `server/tests/test_server_security_and_services.py`**

覆盖 5 个用例：
1. `test_ssrf_webhook_and_bark_validators_block_internal_urls`：测试矩阵拦截 `http://127.0.0.1:9999/api`、`http://169.254.169.254/latest/meta-data`、`https://evil.com/open-apis/bot/v2/hook/abc`、`https://10.0.0.1/icon.png`、带换行/非法字符 `barkKey`；放行合法官方飞书/钉钉/企微 Webhook 与合法 `barkKey`/`https://example.com/icon.png`。
2. `test_geetest_api_server_validator_rejects_untrusted_hosts`：拦截 `http://captcha4.geely.com`、`https://evil.attacker.tld`、`javascript:alert(1)`；放行 `https://captcha4.geely.com` 与 `https://gcaptcha4.geetest.com`（钉死 Review Focus #2）。
3. `test_app_secrets_service_encrypts_and_refreshes_from_cdn`：Mock `fetch_app_secrets_from_official_apk`，验证入库加密（SQLite 二进制文件不含明文 `nativeAppSecret`）、`get_status()` 零明文、`get_secrets()` 解密还原；测试手动 JSON 缺必填字段报 `ValueError`。
4. `test_admin_alert_service_redacts_and_skips_when_unconfigured`：未配置时返回 `{"skipped": True}`；配置 `ADMIN_BARK_KEY` 后发送告警且正文自动经 `redact_text` 脱敏。

- [ ] **Step 2: 运行测试确认失败**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_security_and_services.py" -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: 实现 `server/models.py`、`server/services/app_secrets.py`、`server/services/admin_alert.py`**

Webhook 白名单采用严格 `urllib.parse.urlparse` 校验（scheme 必须 `https`、精确 host 匹配、path 前缀匹配、禁userinfo `@`、禁非标准端口）；`validate_bark_icon` 额外用 `ipaddress.ip_address` 拒绝所有 IP 字面量与 `.local`/`.internal`/`localhost`。

- [ ] **Step 4: 运行测试确认通过**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_security_and_services.py" -v`
Expected: PASS（4/4 OK）

- [ ] **Step 5: Commit**

```powershell
git add server/models.py server/services/__init__.py server/services/app_secrets.py server/services/admin_alert.py server/tests/test_server_security_and_services.py
git commit -m "feat(server): add Pydantic models, SSRF guards, encrypted app secrets, and admin alerts"
```

---

### Task 5: 认证与账号核心服务（`auth_service.py` & `account_service.py`）

**Files:**
- Create: `server/services/auth_service.py`
- Create: `server/services/account_service.py`
- Test: `server/tests/test_server_auth_and_account.py`

**Interfaces:**
- Consumes: `server.config`, `server.crypto`, `server.db`, `server.legal`, `server.models`, `server.rate_limit`, `server.services.app_secrets`, `src.lynkco.login`, `src.lynkco.notify`
- Produces:
  - `server/services/auth_service.py`: `AuthService(config, db, crypto, secrets_svc, limiter, *, clock=...)`
    - `check_invite(code: str, client_ip: str) -> dict[str, Any]`
    - `init_geetest(req: GeetestInitRequest, client_ip: str, *, session=None) -> dict[str, Any]`
    - `send_sms(req: SmsSendRequest, client_ip: str, *, session=None) -> dict[str, Any]`
    - `complete_sms_login(req: SmsCompleteRequest, client_ip: str, *, session=None) -> dict[str, Any]`（返回 `account_id`, `token_version`, `is_takeover`, `notify_cleared`, `display_label`）
    - `import_migration_json(req: ImportJsonRequest, client_ip: str, *, session=None) -> dict[str, Any]`
    - `login_with_password(req: LoginRequest, client_ip: str) -> dict[str, Any]`
    - `assign_window_minute(window: str, custom_hhmm: str | None = None) -> int`
  - `server/services/account_service.py`: `AccountService(config, db, crypto, secrets_svc, *, clock=...)`
    - `get_account_summary(account_id: str) -> dict[str, Any]`（含 `legal_reconsent_required`, 推送渠道布尔态，绝无密钥明文）
    - `accept_legal(account_id: str, legal_version: str) -> dict[str, Any]`
    - `update_settings(account_id: str, req: AccountSettingsUpdateRequest) -> dict[str, Any]`（空串保留原加密值，显式 `clear_*` 才清空）
    - `change_password(account_id: str, old_password: str, new_password: str) -> int`（返回新 `token_version`）
    - `rebind_migration_json(account_id: str, raw_json: str, *, session=None) -> dict[str, Any]`（强制校验 `lynkco_user_id_hash` 与当前账号一致）
    - `export_migration_json(account_id: str, password: str) -> dict[str, Any]`（二次验密，仅导用户自有凭据与推送，绝不含 `system_secrets`）
    - `destroy_account(account_id: str, password: str) -> None`（二次验密 + `db.hard_delete_account`）
    - `list_logs(account_id: str, limit: int = 30) -> list[dict[str, Any]]`
    - `test_notify(account_id: str, *, session=None) -> dict[str, Any]`
    - `clear_today_lock(account_id: str) -> None`

- [ ] **Step 1: 编写失败测试 `server/tests/test_server_auth_and_account.py`**

覆盖 8 个关键场景（包含 Review Focus #1、#2、#4、#5）：
1. `test_sms_register_flow_and_concurrency_cap_with_single_slot`：设置 `max_accounts=1` 与 `max_uses=1` 的邀请码，使用多线程并发提交两个不同的 `complete_sms_login`，断言严格仅 1 个成功、另 1 个报容量/邀请码冲突且 `used_count == 1`、`COUNT(accounts) == 1`（Review Focus #1）。
2. `test_geetest_init_rejects_untrusted_api_server`：Mock 领克返回 `apiServer="https://evil.example"`，断言 `init_geetest` 拒绝并抛异常（Review Focus #2）。
3. `test_import_json_requires_refresh_token_and_prevents_duplicate_lynkco_uid`：纯静态 `token` JSON 被拒；截断畸形 JSON 被拒且日志零泄露（Review Focus #5）；合法 `refreshToken + deviceId` + 自定义 `username` 成功入库（`login_type="username"`, `mobile_verified=0`）；同一 `lynkco_user_id` 再次用另一个 `username` 导入被拒绝。
4. `test_sms_takeover_of_json_account_clears_notify_and_rotates_token_version`：JSON 账号先配置了攻击者的 Bark Key；随后领克真机主走短信登录/找回匹配到同一 `lynkco_user_id_hash`，断言账号升级为 `login_type="mobile"`、`mobile_verified=1`、`token_version` 递增且 `notify_config_enc` 被**强制清空**，`notify_cleared=True`。
5. `test_update_settings_preserves_existing_secrets_when_blank_and_clears_on_flag`：先保存 Bark Key 与飞书 Webhook，再仅更新 `do_share=False`（推送字段留空），断言解密后原 Bark Key 与飞书 Webhook 均完整保留；再传 `clear_bark=True`，断言仅 Bark 被清除、飞书仍保留（Review Focus #4）。
6. `test_export_migration_requires_password_and_excludes_system_secrets`：错密码拒绝；正确密码返回包含 `refreshToken`/`deviceId`/个人推送的 JSON，且断言返回字典中绝不含 `nativeAppKey`/`nativeAppSecret`/`nativeAppCode`/`loginAppCode`。
7. `test_destroy_account_wipes_all_data_and_frees_quota`：销毁后 `accounts`、`run_logs` 归零，原有邀请码名额槽位重新允许新用户注册。
8. `test_password_login_lockout_after_five_failures`：连续输错 5 次管理密码触发 15 分钟锁定。

- [ ] **Step 2: 运行测试确认失败**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_auth_and_account.py" -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: 实现 `server/services/auth_service.py` 与 `server/services/account_service.py`**

遵循 Spec 5.3.2 & 5.5：
- 内存极验会话表强制 TTL 5 分钟 + 上限 500 条（超限先清理过期条目，仍满则拒绝）；`send_sms` 成功后内存中只留 `mobile_hash` 立刻丢弃明文手机号；
- 所有名额与邀请码扣减必须在 `db.transaction()`（`BEGIN IMMEDIATE`）内原子复核并执行 `UPDATE invite_codes SET used_count = used_count + 1 WHERE id = ? AND enabled = 1 AND used_count < max_uses` 核查 `rowcount == 1`；
- 迁移 JSON 解析严格复用与 `ProtocolConfigImporter.kt` 对齐的字段兼容表，长度上限 `16 KB`，解析失败错误消息严禁回显原始内容。

- [ ] **Step 4: 运行测试确认通过**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_auth_and_account.py" -v`
Expected: PASS（8/8 OK）

- [ ] **Step 5: Commit**

```powershell
git add server/services/auth_service.py server/services/account_service.py server/tests/test_server_auth_and_account.py
git commit -m "feat(server): implement auth, migration JSON import/export, anti-hijack takeover, and account service"
```

---

### Task 6: 单账号任务执行器、错误分类与东八区错峰全局熔断调度器

**Files:**
- Create: `server/services/task_executor.py`
- Create: `server/services/scheduler.py`
- Test: `server/tests/test_server_scheduler.py`

**Interfaces:**
- Consumes: `server.config`, `server.crypto`, `server.db`, `server.services.app_secrets`, `server.services.admin_alert`, `src.lynkco.{login,sign,share,daily_tasks,notify}`
- Produces:
  - `server/services/task_executor.py`: `TaskExecutor(config, db, crypto, secrets_svc, *, clock=..., session_factory=...)`
    - `async def status_check(account_id: str) -> dict[str, Any]`（只读查状态，刷新 token 若过期会原子回写，不写 `last_success_date`，不发推送）
    - `async def execute_account(account_id: str, *, trigger_source: str = "scheduled", force: bool = False) -> ExecutionOutcome`
      - `ExecutionOutcome` dataclass：`outcome_kind`（`"success"` | `"already_done"` | `"partial_failed"` | `"auth_invalid"` | `"gateway_error"` | `"skipped"`）、`sign_ok`, `share_ok`, `point_before`, `point_after`, `continue_days`, `summary`, `biz_date`
  - `server/services/scheduler.py`: `StaggeredScheduler(config, db, executor, admin_alert, *, clock=..., sleep_fn=...)`
    - `async def run_tick() -> dict[str, Any]`（单次扫描与分发，便于离线确定性单测）
    - `start()` / `stop()` / `is_running() -> bool`
    - `reset_circuit_breaker() -> None`（供管理员后台恢复调度时重置连续异常计数）

- [ ] **Step 1: 编写失败测试 `server/tests/test_server_scheduler.py`**

覆盖 7 个场景（含 Review Focus #3 与 Spec 2A 确认项）：
1. `test_execute_account_refreshes_token_atomically_and_records_success`：过期缓存 token 自动调 `refresh_token` 换新并立即加密落库，完成签到+分享后写 `last_success_date == today_cst`、`run_logs` 写入 1 条脱敏记录，且单账号保留上限 30 条。
2. `test_partial_failure_schedules_one_retry_and_cross_midnight_uses_actual_cst_date`：设定东八区时间 `2026-12-17 23:45` 执行，签到成功但分享失败 → 断言未写 `last_success_date`，写入 `retry_after_ts = now + 1800`、`retry_date = "2026-12-17"`；拨动时钟至 `2026-12-18 00:16` 执行 `run_tick()`，断言重试执行按实际东八区日期 `"2026-12-18"` 记账与落锁，不误锁旧日也不死循环（Review Focus #3）。
3. `test_single_account_auth_invalid_marks_account_and_notifies_once_only`：领克返回 HTTP 200 且业务码提示 token/refreshToken 失效 → 账号置 `status="auth_invalid"`、`auth_invalid_notified=1`，推送 1 次 `level="timeSensitive"` 告警；再次调用不再重复推送，且 `scheduler.run_tick()` 跳过该账号。
4. `test_global_circuit_breaker_on_3_consecutive_gateway_errors`：3 个不同账号连续遇 HTTP 403/WAF 或超时 → 3 个账号均保持 `status="active"`（不被误判 `auth_invalid`），触发全局熔断置 `system_settings.scheduler_paused="1"` 与原因，并触发 1 次 `admin_alert.send_alert`。
5. `test_global_circuit_breaker_on_5_mass_auth_invalid_rolls_back_and_alerts`：10 分钟内 5 个不同账号连续返回 `auth_invalid` → 触发全局熔断自动暂停调度、将这批 10 分钟内刚被标 `auth_invalid` 的账号安全回滚为 `active`（防 50 人误杀）并告警站长。
6. `test_legacy_legal_version_account_still_runs_scheduled_checkin`：账号 `legal_accepted_version="2025-01-01-old"`（早于当前 `LEGAL_VERSION`），断言 `scheduler.run_tick()` 仍照常为其完成每日签到（验证 2A 决策）。
7. `test_per_account_lock_prevents_concurrent_double_refresh`：同一账号并发触发 2 次 `execute_account`，由单账号 `asyncio.Lock` 串行化，仅刷 1 次 `refresh_token`。

- [ ] **Step 2: 运行测试确认失败**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_scheduler.py" -v`
Expected: FAIL (`ModuleNotFoundError`)

- [ ] **Step 3: 实现 `server/services/task_executor.py` 与 `server/services/scheduler.py`**

核心实现要点：
- 严格区分异常：`requests.RequestException`、HTTP 403/429/5xx、非 JSON、`InvalidSignature`/`InvalidAppKey` 归入 `gateway_error`；仅 HTTP 200 下的领克业务鉴权失败码/文案（且对缓存 token 补试一次强制续期后仍失败）才归入 `per_user_auth_invalid`。
- 所有同步 `requests` 调用均经 `asyncio.to_thread(...)` 执行；`run_logs` 每次插入后按 `id NOT IN (SELECT id FROM run_logs WHERE account_id=? ORDER BY id DESC LIMIT 30)` 滚动修剪。
- `scheduler.py` 维护内存连续 `gateway_error` 账号集合与 10 分钟窗口 `auth_invalid` 账号列表 `(ts, account_id)`，满足任一阈值即写库熔断并按需回滚该批账号。

- [ ] **Step 4: 运行测试确认通过**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_scheduler.py" -v`
Expected: PASS（7/7 OK）

- [ ] **Step 5: Commit**

```powershell
git add server/services/task_executor.py server/services/scheduler.py server/tests/test_server_scheduler.py
git commit -m "feat(server): add task executor, error taxonomy, and staggered scheduler with global circuit breaker"
```

---

### Task 7: FastAPI 路由装配、安全/CSRF/合规守卫中间件与零构建移动端前端

**Files:**
- Create: `server/routers/__init__.py`
- Create: `server/routers/public.py`
- Create: `server/routers/auth.py`
- Create: `server/routers/account.py`
- Create: `server/routers/admin.py`
- Create: `server/main.py`
- Create: `server/static/index.html`
- Create: `server/static/admin.html`
- Create: `server/static/styles.css`
- Create: `server/static/app.js`
- Create: `server/static/admin.js`
- Test: `server/tests/test_server_api.py`

**Interfaces:**
- Consumes: `server.config`, `server.crypto`, `server.db`, `server.legal`, `server.models`, `server.rate_limit`, `server.services.*`
- Produces:
  - `server/main.py`: `create_app(config: ServerConfig | None = None, *, session_factory=None, clock=None, start_scheduler: bool = True) -> FastAPI` 及默认 ASGI 入口 `app`（通过工厂模式让离线单测零副作用启动）
  - 全部 Spec 5.7 路由契约（`/api/public/*`, `/api/health`, `/api/auth/*`, `/api/account/*`, `/api/admin/*`）以及 `/`（`index.html`）与 `/admin`（`admin.html`）

- [ ] **Step 1: 查阅 `modern-web-guidance` 技能（遵循前端编写前置规范）**

读取 `C:\Users\21517\.gemini\config\plugins\modern-web-guidance-plugin\skills\modern-web-guidance\SKILL.md`，确保静态 HTML/CSS/JS 使用现代语义化元素（`<dialog>`、表单校验、移动端安全视口、高对比暗色主题、无障碍标签）。

- [ ] **Step 2: 编写端到端失败测试 `server/tests/test_server_api.py`**

使用 `fastapi.testclient.TestClient` + 临时 SQLite + Mock 领克网关/推送，覆盖 8 个端到端场景：
1. `test_public_info_health_and_security_headers`：`GET /`、`GET /admin`、`GET /api/public/info`、`GET /api/health` 均返回 `200`，响应头包含 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 与含 `geely.com`/`geetest.com` 的 `Content-Security-Policy`。
2. `test_csrf_enforced_on_mutating_endpoints`：无 `X-CSRF-Token` 或与 `lky_csrf` Cookie 不匹配时，`POST /api/account/run-now` 与 `PUT /api/admin/settings` 返回 `403`。
3. `test_admin_bootstrap_secrets_invites_and_zero_plaintext_guarantee`：管理员登录 `/api/admin/login` → 调用 `POST /api/admin/secrets/refresh-cdn` → 创建邀请码 → 车友注册并配置 Bark Key 后，遍历调用 `/api/admin/overview` 与 `/api/admin/accounts`，断言响应文本中**绝不出现完整手机号、token、refreshToken、barkKey 或 nativeAppSecret**。
4. `test_public_mode_full_user_lifecycle_and_hard_destroy`：未勾选合规拒注册 → 无效邀请码拒注册 → 合规 + 邀请码 + 滑块初始化 + 发短信 + 完成注册 → 访问 `/api/account/me` → 更新设置（留空保留密文）→ 测试推送 → 只读查状态 → 手动执行（含冷却限流拦截）→ 二次验密导出迁移 JSON（不含 `system_secrets`）→ 二次验密 `DELETE /api/account/me` 销毁后 Cookie 失效且名额恢复。
5. `test_legal_version_upgrade_blocks_dashboard_actions_until_reaccepted`：将数据库中账号的 `legal_accepted_version` 改为旧版本，断言 `GET /api/account/me` 返回 `legal_reconsent_required: true`，`POST /api/account/run-now` 返回 `403 {"code": "legal_reconsent_required"}`，但 `DELETE /api/account/me` 与 `POST /api/account/legal/accept` 放行；调用 `legal/accept` 后面板操作立刻恢复 `200`（验证 2A 决策）。
6. `test_stale_token_version_cookie_rejected_after_password_change`：修改管理密码后，使用改密前的旧 `lky_user_session` Cookie 请求 `/api/account/me` 返回 `401`（Review Focus #5）。
7. `test_admin_circuit_breaker_resume_and_account_disable`：模拟熔断状态后管理员调用 `PUT /api/admin/settings` 解除暂停，并测试禁用/删除异常账号。
8. `test_malformed_json_and_ssrf_webhook_return_clean_4xx`：向 `/api/auth/import-json` 传截断 JSON、向 `/api/account/settings` 传 `http://127.0.0.1:9999` 均返回干净 `400`/`422`（非 `500`）（Review Focus #5）。

- [ ] **Step 3: 运行测试确认失败**

Run: `.\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_server_api.py" -v`
Expected: FAIL (`ModuleNotFoundError: No module named 'server.main'`)

- [ ] **Step 4: 实现 `server/routers/{public,auth,account,admin}.py`、`server/main.py` 与 `server/static/*`**

- `main.py` 装配中间件：安全响应头、全局脱敏异常处理器、CSRF Double-Submit 校验（首次 `GET` 自动种非 HttpOnly `lky_csrf` Cookie 供同源 JS 读入请求头；登录接口本身可依赖同源 Origin + CSRF 令牌）与 `lifespan`（初始化 SQLite、校验主密钥、按 `start_scheduler` 启停 `StaggeredScheduler`）。
- 依赖守卫 `get_current_account(require_latest_legal: bool = True)` 校验 Cookie 签名、过期时间与 `token_version`，在 `require_latest_legal=True` 时拦截未重签老用户返回 `403 {"code": "legal_reconsent_required"}`。
- 前端 `server/static/`：移动端优先响应式暗色 UI，内嵌极验 v4 动态脚本（只接受后端返回且白名单放行的 `apiServer`），醒目标红「单设备互斥登录风险」，提供「滑块短信登录 / 粘贴迁移 JSON」双接入页签、「已有账号登录 / 短信重置恢复」、个人仪表盘与底部二次验密「导出迁移 JSON / 一键物理销毁」，以及 `/admin` 独立零明文管理台。

- [ ] **Step 5: 运行全部服务端与协议测试确认通过**

Run: `.\.venv-server\Scripts\python.exe -m compileall -q src server tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_*.py" -v`
Expected: PASS（全部用例 OK）

- [ ] **Step 6: Commit**

```powershell
git add server/main.py server/routers server/static server/tests/test_server_api.py
git commit -m "feat(server): add FastAPI routers, security middleware, and mobile-first web UI"
```

---

### Task 8: Docker 开源发布套件、通用 Nginx 模板、文档同步与全量终验

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`
- Create: `docker-compose.yml`
- Create: `.env.server.example`
- Create: `deploy/nginx/lynkco-web.conf.example`
- Create: `docs/SERVER_DEPLOY.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `server.main:app`, `requirements-server.txt`, `GET /api/health`
- Produces: 开源自部署（B）全套生产级容器与中文文档，彻底不含作者个人隐私信息

- [ ] **Step 1: 编写容器编排与部署模板**

1. `Dockerfile`：基于 `python:3.12-slim`，创建非 root `appuser`（uid `10001`），仅拷贝 `requirements-server.txt`、`src/__init__.py`、`src/lynkco/`、`server/`；设置 `PYTHONDONTWRITEBYTECODE=1`、`PYTHONUNBUFFERED=1`、`SERVER_DATA_DIR=/app/data`；内置 `HEALTHCHECK` 调用 Python 标准库 `urllib.request.urlopen("http://127.0.0.1:8100/api/health")`（无需在镜像里额外装 `curl`）；启动命令 `uvicorn server.main:app --host 0.0.0.0 --port 8100 --workers 1 --proxy-headers --no-server-header`。
2. `.dockerignore`：排除 `android/`、`ios/`、`car-cockpit/`、`workspace/`、`tests/`、`server/tests/`、`docs/`、`*.apk`、`.git/`、`.venv/`、`.venv-server/`、`data/`、`.env*`。
3. `docker-compose.yml`：默认 `RUN_MODE=self_hosted`、`127.0.0.1:8100:8100`、`mem_limit: 256m`、`cpus: "0.5"`、`pids_limit: 128`、`read_only: true`、`tmpfs: ["/tmp"]`、`security_opt: ["no-new-privileges:true"]`、挂载 `./data:/app/data`、日志轮转 `max-size: 10m` / `max-file: 3`。
4. `.env.server.example`：完整注释全部环境变量（含 `openssl rand -base64 32` 生成示例与可选站长告警配置）。
5. `deploy/nginx/lynkco-web.conf.example`：仅使用占位符 `lynkco.example.com`，包含 TLS 1.2/1.3、HSTS、`limit_req_zone` 对 `/api/auth/` 速率兜底、`client_max_body_size 1m`、`proxy_pass http://127.0.0.1:8100`。

- [ ] **Step 2: 编写 `docs/SERVER_DEPLOY.md` 并同步更新 `README.md`**

- `docs/SERVER_DEPLOY.md`：覆盖环境要求、克隆与密钥生成、`docker compose up -d` 启动、首次登录 `/admin` 一键从官方 CDN 提取应用密钥、Nginx + Certbot HTTPS 反代、`public` 模式加固说明、数据备份与迁移、常见问题排错。
- `README.md`：在平台对比表、导航、目录结构与底部声明中增量补充「开源自部署 Web 服务端（Docker 一键部署）」，明确区隔「本地零服务器客户端（Android/iOS/Python）」与「自建服务器 Web 端」，严格遵守仓库隐私红线（绝不写个人真实 IP/域名）。

- [ ] **Step 3: 跑通隐私脱敏审计 + 双虚拟环境全量组合验收**

1. 隐私红线扫描（确认零个人真实 IP、域名或硬编码密钥残留）：
   `git status --short` + 对全部新增/修改文件搜索敏感模式，必须零命中。
2. 既有桌面/Android/Termux 原 `.venv` 全量组合验收（与 `GEMINI.md` 标准验收命令完全一致，零回归）：
   `.\.venv\Scripts\python.exe -m compileall -q src tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v`
3. 服务端 Python 3.12 `.venv-server` 全量组合验收：
   `.\.venv-server\Scripts\python.exe -m compileall -q src server tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv-server\Scripts\python.exe -m unittest discover -s server/tests -p "test_*.py" -v; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv-server\Scripts\python.exe -m unittest tests.test_keyvault tests.test_protocol_reentrant -v`

- [ ] **Step 4: Commit**

```powershell
git add Dockerfile .dockerignore docker-compose.yml .env.server.example deploy/nginx/lynkco-web.conf.example docs/SERVER_DEPLOY.md README.md
git commit -m "feat(server): add Docker self-host bundle, Nginx template, and deployment docs"
```

---

## Self-Review Check Summary

- **Spec coverage**：Spec 全部 8 个章节（`keyvault.py`、`src/lynkco/` 多账号扩展、HKDF+AES-256-GCM+AAD+盲索引、防占坑/防重复托管/防通知劫持、SSRF 防护、2A 合规升级门禁、错误分类与全局熔断、站长告警、`/admin` 零明文、移动端前端、Docker 自部署与公开仓库零个人隐私红线）均完整落到 Task 1–8。
- **Interface consistency**：跨任务函数名与签名（`extract_keyvault_from_so`、`fetch_app_secrets_from_official_apk`、`send_notifications_for_account`、`CryptoBox`、`Database.hard_delete_account`、`TaskExecutor.execute_account`、`StaggeredScheduler.run_tick`、`create_app`）在 Consumes/Produces 中逐一对齐。
- **Review Focus**：5 条高危真实故障模式均已钉死在对应 Task 的单元测试里。
- **Deployment boundary**：远端云服务器独立子域名上线与 `git push` 明确不自动偷跑，等待全部本地测试绿灯后按用户指示执行。
