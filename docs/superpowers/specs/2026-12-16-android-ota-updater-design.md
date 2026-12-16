# Android 独立 APK 在线 OTA 与多镜像 Release 分发设计文档

- **日期**：2026-12-16
- **状态**：已批准（2026-12-16）
- **目标模块**：`android/`（`io.github.lkyauto.lynkco`）、`scripts/android/`、`.github/workflows/release-android.yml`（不改动 `ios/` 与既有 `.github/workflows/sync-ios-mirrors.yml`）

---

## 1. 背景与目标

- **目标**：为 Android 独立 APK 增加应用内在线 OTA 检查、多镜像高速下载、强校验（字节数 + SHA-256 + 签名证书一致）及一键系统安装器升级能力，并配套自动化 Release 签名构建与多平台镜像发布流水线。
- **Non-Goals（明确不做）**：
  - 不做 APK 二进制差分补丁（`bsdiff`/`hdiff` 矩阵维护成本高，而 R8 Release APK 仅 ~16.4 MB）。
  - 不做 DEX / SO 代码热更新（Android 14+ DCL 限制与国产 ROM 误报毒风险，且与本应用高敏感凭据/开源可信边界冲突）。
  - 不把大体积 `.apk` 提交进 Git 仓库（避免仓库膨胀及 jsDelivr 限制）。
  - 不内置不受控第三方公开 GitHub 反代站（如随机 ghproxy），杜绝供应链劫持。

---

## 2. 方案选型（Approaches）

| 方案 | 权衡 | 结论 |
| --- | --- | --- |
| **方案 A（选定）：全量 Release APK + 清单/二进制分离 + 多镜像自动降级** | `android/update-manifest.json`（~1–2 KB）放 Git，复用 CNB Raw → jsDelivr 4 节点 → GitHub Raw；APK 二进制（~16.4 MB）随 Tag 发布至 CNB Release 附件 + GitHub Releases，CI 对镜像做匿名 HTTP 200 探活门禁后再写入清单。 | **采用** |
| 方案 B：全量包 + bsdiff 增量补丁 | 需维护多版本补丁矩阵与端上 native 合成库，省几 MB 但失败率与维护成本高。 | 放弃 |
| 方案 C：APK 直接 commit 进 Git 走 Raw/jsDelivr | 撑爆 Git 历史且违反 jsDelivr 单文件与分发政策。 | 放弃 |

---

## 3. 核心设计

### 3.1 固定 Release 签名基线
- 本机使用 JDK `keytool` 在仓库外生成永久 Release Keystore（`C:\Users\21517\.android\lynkco-release.jks`，绝不入库）。
- 写入本地 Git 忽略的 `android/local.properties`（`RELEASE_STORE_FILE` / `RELEASE_STORE_PASSWORD` / `RELEASE_KEY_ALIAS` / `RELEASE_KEY_PASSWORD`），并通过 `gh secret set` 同步 4 个 GitHub Actions Secrets（`RELEASE_KEYSTORE_BASE64` 等）。
- **迁移说明**：`v1.0.0–v1.0.4` 为本机 Debug 签名（~77 MB）；首次切至 Release 签名（~16.4 MB）需卸载重装 1 次，此后所有版本均可无损覆盖 OTA。

### 3.2 版本清单契约（`android/update-manifest.json`）
- 字段：`schemaVersion`（1）、`versionCode`（Int，单调递增判新权威依据）、`versionName`、`minSdk`、`publishedAtIso`、`releaseNotes`、`apkFile`、`sha256`（64 位小写十六进制）、`bytes`、`certSha256`（可选，Release 签名证书 SHA-256 指纹）、`mirrors[]`（`id` / `name` / `region` / `url`）。
- 强制安全规则：生产环境仅接受 `https://` 链接；下载流拒绝 `text/html` 登录/错误页；先写 `.part` 临时文件并边下载边计算 SHA-256，严格校验 `bytes` 与 `sha256` 一致后才原子重命名为 `.apk`。

### 3.3 客户端 OTA 模块（`io.github.lkyauto.lynkco.ota/`）
- `OtaManifest.kt`：清单数据类、`OtaMirrorRegistry`（CNB Raw → jsDelivr 4 节点 → GitHub Raw）、`OtaUpdatePolicy`（版本比较、`minSdk` 检查、24 小时静默检查节流、单版本忽略逻辑）。
- `OtaUpdateClient.kt`：多镜像清单拉取（逐源降级）与 APK 多镜像流式下载器（进度回调、取消支持、HTML 拦截、字节数 + SHA-256 强校验、`.part` 原子落盘）。
- `ApkInstaller.kt`：检查 `canRequestPackageInstalls`、跳转 `ACTION_MANAGE_UNKNOWN_APP_SOURCES`、`PackageManager.getPackageArchiveInfo` 校验包名与签名证书 SHA-256 一致性（不匹配时给出清晰中文指引，如 Debug→Release 需卸载重装一次）、`FileProvider` 唤起系统安装器、启动自动清理 `cacheDir/ota/` 过期缓存。
- 权限与配置：`AndroidManifest.xml` 增加 `REQUEST_INSTALL_PACKAGES`；`file_paths.xml` 增加 `<cache-path name="ota_apks" path="ota/" />`；`AppConfig` 增加 `lastOtaCheckAtMillis` 与 `dismissedOtaVersionCode`（默认值向后兼容）。

### 3.4 UI 与交互
- **冷启动静默检查**：完成引导且已同意合规后，每 24 小时最多后台查 1 次（失败静默）。
- **主页提示条（`DashboardScreen`）**：发现未忽略的新版本时，在顶部方案栏下方展示轻量更新卡片（版本号、更新摘要、「立即更新」、「忽略」）。
- **设置页入口（`SettingsScreen`）**：在「维护、合规与帮助」展示当前版本号（`vX.Y.Z`）与「检查更新」按钮。
- **更新弹窗（`OtaUpdateDialog`）**：展示版本信息、更新日志、当前下载镜像、百分比进度条、下载字节数、SHA-256/签名校验状态、「取消」/「重试」/「允许安装未知应用」/「立即安装」。

### 3.5 CI 自动构建与多镜像发布
- 新增脚本：`scripts/android/generate_ota_manifest.py`（清单生成、URL/SHA 校验与匿名探活逻辑，含离线单测）、`scripts/android/publish_cnb_release.py`（按官方 `api.cnb.cool` Swagger 3 步上传 CNB Release 附件并探测匿名 HTTP 200）。
- 新增工作流：`.github/workflows/release-android.yml`（监听 `v*` 非 `ios-*` 标签及手动触发）：跑 Android 单测 → Release Keystore 签名打包 → 发布 GitHub Release → 尝试发布 CNB Release 附件并做匿名探活 → 生成并提交 `android/update-manifest.json` → 同步 CNB 仓库镜像并刷新 jsDelivr 缓存。

---

## 4. 留给实施阶段的工程决策
- `OtaUpdateDialog` 内具体的进度文案与按钮排布；
- OkHttp 下载客户端的读写超时参数（清单检查短超时 10s，APK 下载长读超时 60s）；
- `publish_cnb_release.py` 在 CNB 返回 401/403（Token 缺 `repo-release:rw`）时的友好告警日志格式。
