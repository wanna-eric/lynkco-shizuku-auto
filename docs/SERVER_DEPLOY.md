# Lynk & Co Web 服务端 Docker 自部署指南

本文档面向希望在自有 VPS、云服务器或家庭 NAS 上通过 Docker 一键搭建 **Lynk & Co 自动签到 Web 服务端** 的用户，涵盖快速上线、HTTPS 反向代理、`public` 公网加固模式、数据备份与常见排错。

---

## 一、使用前必读：单设备互斥登录与隐私架构

> [!WARNING]
> **单设备互斥登录提醒**
> 领克官方同一手机号账号仅允许**单设备在线**。通过 Web 服务端完成滑块短信登录或导入迁移凭据后，手机端领克官方 App 可能会被顶下线（影响远程控车、蓝牙钥匙、数字钥匙）；反之在官方 App 重新登录也会使服务端托管态失效（状态变为 `auth_invalid` 并停止重试）。
> - **主力控车安卓机**：优先选择免互踢的 **Android Shizuku 控屏版**。
> - **备用号 / 无需常驻官方 App**：适合使用本 Docker Web 服务端或客户端直连协议方案。

**隐私与加密保护机制**：
- **不存储完整明文手机号**：SQLite 仅保存经 HKDF 派生密钥计算的不可逆 HMAC-SHA256 盲索引（用于登录检索）与脱敏标签（如 `138****5678`）。
- **字段级强加密**：`token`、`refreshToken`、`deviceId`、通知渠道密钥及应用签名密钥全部使用绑定 `table:record_id:column` AAD 的 **AES-256-GCM** 加密存库；站内管理密码采用 `scrypt` 加盐单向哈希。
- **物理彻底销毁**：用户随时可在个人面板二次验密后导出迁移 JSON 或一键物理销毁（先覆写清空密文，再删除记录与日志）。
- **容器运行时加固**：`docker-compose.yml` 默认启用 `read_only: true` 只读根文件系统、非 root 用户 `appuser`（UID `10001`）、`cap_drop: ALL`、`no-new-privileges:true`、内存/CPU/PID 配额限制，且仅监听宿主机 `127.0.0.1:8100`。

---

## 二、Docker 一键自部署（4 步上线）

### 前置条件
- 已安装 Docker Engine 与 Docker Compose v2（`docker compose version` 可正常输出）。
- 已安装 `openssl`（用于生成高熵随机密钥）。

### 第 1 步：获取代码
```bash
git clone https://github.com/zimiaonei/lynkco-shizuku-auto.git
cd lynkco-shizuku-auto
```

### 第 2 步：生成强随机密钥并配置 `.env.server`
```bash
cp .env.server.example .env.server
chmod 600 .env.server
```

生成两个必需的高熵密钥并填入 `.env.server`：
```bash
# 1. 生成 SERVER_MASTER_KEY（32 字节 Base64，绝对不可丢失）
openssl rand -base64 32

# 2. 生成 SERVER_ADMIN_TOKEN（管理员控制台 /admin 登录令牌）
openssl rand -hex 24
```

按实际场景调整 `.env.server`：
- **经 HTTPS 域名反代访问（推荐）**：保持 `PUBLIC_BASE_URL=https://lynkco.example.com`（替换为你的真实域名）且 `COOKIE_SECURE=true`。
- **仅在本机 `http://127.0.0.1:8100` 纯 HTTP 调试**：将 `RUN_MODE=self_hosted`、`COOKIE_SECURE=false`、`PUBLIC_BASE_URL=http://127.0.0.1:8100`（或留空）。

### 第 3 步：创建持久化数据目录并授予容器非 root 写权限
```bash
mkdir -p data
chmod 700 data
# 容器以非 root 用户 appuser（UID/GID 10001）运行且根文件系统只读，必须授予 data 目录写权限：
chown -R 10001:10001 data
```

### 第 4 步：构建并启动容器
```bash
docker compose up -d --build
# 国内云服务器如拉取 PyPI 较慢，可改用国内镜像源加速构建：
# PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/ docker compose up -d --build
```

验证容器与健康检查状态：
```bash
docker compose ps
curl -s http://127.0.0.1:8100/api/health
```
正常应返回包含 `"ok": true`、`"db_ok": true`、`"scheduler_running": true` 的 JSON（首次初始化前 `"secrets_ready"` 为 `false`，下一步在后台一键提取后变为 `true`）。

---

## 三、首次初始化：登录 `/admin` 提取应用签名密钥

服务端在执行短信滑块登录或每日任务前，需在加密库中保存一份领克应用级签名密钥：

1. 用浏览器访问管理后台：`https://lynkco.example.com/admin`（本地调试为 `http://127.0.0.1:8100/admin`）。
2. 输入 `.env.server` 中配置的 `SERVER_ADMIN_TOKEN` 登录（**注意**：同一 IP 连续输错 5 次将被锁定 15 分钟）。
3. 在 **「领克应用级签名密钥管理」** 卡片中点击 **「一键从领克官方 CDN 切片提取」**：
   - 服务端仅从官方 CDN 按需拉取解析所需的少量切片，在内存中提取 `nativeAppKey` 与 `nativeAppSecret` 并通过 `AES-256-GCM` 加密写入 `data/lynkco_server.db`（这两项已足以完整运行极验短信登录、Token 续期、每日签到与帖子分享；可选的 `nativeAppCode` / `loginAppCode` 仅在需要手动提供时通过下方表单补充）。
   - 如因网络限制无法访问 CDN，也可展开下方的 **「手动导入 / 覆盖 LYNKCO_APP_SECRETS」** 粘贴 JSON 或逐项填入保存。
4. 确认顶部概览显示 **「应用签名密钥：已配置」** 后，即可返回首页 `/` 完成合规确认，使用「极验滑块 + 短信登录」或「导入迁移 JSON」接入托管账号。

---

## 四、Nginx + Certbot HTTPS 反向代理

本仓库已提供生产级通用模板 [`deploy/nginx/lynkco-web.conf.example`](../deploy/nginx/lynkco-web.conf.example)，包含：
- `/api/auth/` 独立 IP 限速（`15r/m`，`burst=10`）
- `server_tokens off` 与 `client_max_body_size 1m`
- HTTP 80 自动 301 跳转 HTTPS 443
- TLS 1.2 / 1.3 + HSTS
- `X-Real-IP` / `X-Forwarded-For` / `X-Forwarded-Proto` / `X-Forwarded-Host` 透传与 `proxy_read_timeout 60s`

部署示例（Ubuntu / Debian）：
```bash
# 1. 安装 Nginx 与 Certbot
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx

# 2. 准备证书（请将 lynkco.example.com 替换为已解析到本机的真实域名）
sudo mkdir -p /var/www/certbot
sudo certbot certonly --nginx -d lynkco.example.com

# 3. 拷贝并修改反代配置（替换所有 lynkco.example.com）
sudo cp deploy/nginx/lynkco-web.conf.example /etc/nginx/sites-available/lynkco-web.conf
sudo sed -i 's/lynkco\.example\.com/你的真实域名/g' /etc/nginx/sites-available/lynkco-web.conf
sudo ln -sf /etc/nginx/sites-available/lynkco-web.conf /etc/nginx/sites-enabled/lynkco-web.conf

# 4. 校验语法并重载
sudo nginx -t && sudo systemctl reload nginx
```
> 启用 HTTPS 后，请确认 `.env.server` 中 `PUBLIC_BASE_URL=https://你的真实域名` 且 `COOKIE_SECURE=true`，然后执行 `docker compose up -d` 使配置生效。

---

## 五、`public` 公网加固模式与运维治理

当服务器面向多位车友或公网开放时，强烈建议在 `.env.server` 中设置 `RUN_MODE=public`。服务端将自动启用以下硬性边界：

| 配置项 | `self_hosted`（私有自建默认） | `public`（公网多用户加固） |
| --- | --- | --- |
| `REQUIRE_INVITE_CODE` | 可选（默认 `false`） | **强制 `true`**（`/admin` API 亦禁止关闭） |
| `COOKIE_SECURE` | 可选（代码默认 `false`，推荐反代设 `true`） | **强制 `true`** |
| 密钥 / Token 强度 | 允许自测随机值 | **拒绝全零 `SERVER_MASTER_KEY` 与弱/短 `SERVER_ADMIN_TOKEN`** |
| `SELF_HOSTED_BARK_BASE_URL` | 支持自建/内网 Bark 地址 | **强制忽略**（仅走官方 Bark） |
| 账号执行时段 | 用户可自选 4 个错峰窗口 | 统一固定为早间自动错峰窗口 |
| 调度并发与抖动 | 直接串行调度 | 首次 0–30s 抖动 + 账号间 **8–15s** 错峰间隔 |
| `MANUAL_COOLDOWN_SEC` | 默认 `30` 秒（最小 `0`） | 默认 `180` 秒（**强制 ≥ 180 秒**） |
| `MANUAL_DAILY_LIMIT` | 默认 `50` 次（最小 `1`） | 默认 `5` 次（**强制 ≤ 5 次**） |

### 邀请码、全局熔断与站长告警
- **邀请码管理**：登录 `/admin` 可创建自定义/随机邀请码，按需限制最大使用次数与有效期天数，并可随时停用或删除。
- **全局熔断保护**：
  1. 调度器连续遇到 **3 个不同账号**返回上游网关异常（`gateway_error`）时，自动暂停全站调度并发出告警，避免雪崩或误标账号；
  2. 滑动 **10 分钟**窗口内累计 **≥ 5 个不同账号**触发 `auth_invalid` 时，自动暂停调度并将窗口内刚被标记的账号安全回滚为 `active`，防止上游临时抖动造成批量误判。
  - 排查上游恢复后，登录 `/admin` 点击顶部红色横幅中的 **「清空熔断原因并立即恢复调度」** 即可恢复。
- **站长运维告警**：在 `.env.server` 配置 `ADMIN_BARK_KEY` 或 `ADMIN_WEBHOOK_URL`（自动识别飞书 `open.feishu.cn` / `open.larksuite.com`、钉钉 `oapi.dingtalk.com`、企业微信 `qyapi.weixin.qq.com`），触发熔断或调度异常时实时推送脱敏告警。

---

## 六、数据备份、恢复与版本升级

> [!CAUTION]
> **必须同时备份 `.env.server`（含 `SERVER_MASTER_KEY`）与 `data/lynkco_server.db`！**
> 数据库内所有凭据密文均绑定 `SERVER_MASTER_KEY` 进行 AES-256-GCM 加密。若只备份了 `.db` 文件而丢失或更换了 `SERVER_MASTER_KEY`，已保存的所有账号凭据与系统密钥将**永久无法解密**。

### 推荐热备份方式
```bash
# 1. 使用 SQLite 在线热备份生成一致快照（不阻塞服务）
mkdir -p backups
sqlite3 data/lynkco_server.db ".backup 'backups/lynkco_server_$(date +%F).db'"

# 2. 同时妥善保管 .env.server（请存放在加密存储或离线密码库中，切勿上传公开仓库）
cp .env.server "backups/env.server.$(date +%F).bak"
chmod 600 backups/*
```

### 恢复步骤
```bash
docker compose down
cp backups/env.server.YYYY-MM-DD.bak .env.server
cp backups/lynkco_server_YYYY-MM-DD.db data/lynkco_server.db
rm -f data/lynkco_server.db-wal data/lynkco_server.db-shm
chown -R 10001:10001 data
docker compose up -d
```

### 平滑升级版本
```bash
git pull --ff-only
docker compose up -d --build
# 国内云服务器如拉取 PyPI 较慢，可改用国内镜像源加速构建：
# PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/ docker compose up -d --build
```

---

## 七、常见排错 FAQ

- **Q1：本机 `http://127.0.0.1:8100` 测试时登录成功却立即提示未登录 / CSRF 校验失败？**
  - 检查 `.env.server`：本地明文 HTTP 调试必须将 `RUN_MODE=self_hosted` 且 `COOKIE_SECURE=false`；若 `COOKIE_SECURE=true`，浏览器在非 HTTPS 下会拒收会话与 CSRF Cookie。
- **Q2：提交表单报 `csrf_origin_mismatch`（403）？**
  - 核对 `.env.server` 中的 `PUBLIC_BASE_URL` 是否与浏览器地址栏协议+域名完全一致（例如 `https://lynkco.example.com`，勿多写尾部斜杠或漏写 `https://`），并确认 Nginx 正确透传了 `Host`、`X-Forwarded-Host` 与 `X-Forwarded-Proto`。
- **Q3：容器反复重启，日志提示 `PermissionError` 或 SQLite `attempt to write a readonly database`？**
  - 容器以非 root `appuser`（UID `10001`）运行且根文件系统只读，所有持久化写入均落盘至 `./data:/app/data`。请在宿主机执行 `chown -R 10001:10001 data` 后重启容器（`docker compose restart`）。
- **Q4：打开首页提示「应用签名密钥未配置」，无法发送登录短信？**
  - 请先访问 `/admin` 使用 `SERVER_ADMIN_TOKEN` 登录，点击 **「一键从领克官方 CDN 切片提取」** 完成初始化。
- **Q5：管理员登录 `/admin` 提示被锁定 15 分钟？**
  - 这是防暴力破解保护（单 IP 连续输错 5 次触发 15 分钟锁定）。确认 `.env.server` 中 `SERVER_ADMIN_TOKEN` 无前后空格后等待冷却结束即可，或在确认安全的情况下重启容器重置内存限流器。
- **Q6：账号状态变成 `auth_invalid` 并收到失效告警？**
  - 领克官方单账号单设备互斥：如果在手机官方 App 重新登录，会顶掉服务端已保存的 `RefreshToken`。请登录个人面板点击「重新短信登录」或「更新迁移 JSON」恢复，或改用免互踢的 Android Shizuku 控屏版。
