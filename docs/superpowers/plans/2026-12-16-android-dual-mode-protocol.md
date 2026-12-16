# Android Dual-Mode (Shizuku UI + Direct Protocol) & Compliance Onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the Android APK (`android/`, `io.github.lkyauto.lynkco`) into a dual-engine app supporting both **Shizuku UI automation** (zero official-app kickout) and **Direct Protocol API** (zero Shizuku / zero WeChat / zero screen wake), wrapped with a mandatory compliance onboarding gate (风险提示、免责声明、用户协议、开源声明) and a mode-adaptive UI (方式 A).

**Architecture:** Add a self-contained pure-Kotlin `io.github.lkyauto.lynkco.protocol/` package (crypto, Aliyun gateway signer, two-tier KeyVault extractor, encrypted anti-rollback runtime state store, clipboard JSON importer, OkHttp API client, protocol workflow engine) alongside existing `DailyWorkflowEngine`, dispatched via a thin `ExecutionDispatcher` sharing `executionMutex`, `DailyDoneStore`, `RunArchiveStore`, `DailyAlarmScheduler`, and `NotificationDispatcher`. Drive Onboarding, Bottom Navigation, Dashboard, and Settings adaptively from `AppConfig.executionMode` and `AppConfig.legalConsentVersion` while guaranteeing seamless v1.0.4 upgrades defaulting to `SHIZUKU_UI`.

**Tech Stack:** Kotlin (JVM 17), Android SDK 29–35, Jetpack Compose + Material 3, existing `okhttp:4.12.0`, `kotlinx-serialization-json:1.7.3`, `kotlinx-coroutines-android:1.9.0`, JDK `javax.crypto.Mac` / `MessageDigest` / `java.util.zip.Inflater` / `ZipFile`, Android `WebView`, JUnit 4 + `okhttp3:mockwebserver:4.12.0` + `kotlinx-coroutines-test`.

**Spec:** [2026-12-16-android-dual-mode-protocol-design.md](file:///d:/Antigravity%20work/lky/docs/superpowers/specs/2026-12-16-android-dual-mode-protocol-design.md)

## Global Constraints

- `minSdk = 29`, `targetSdk = 35`, `compileSdk = 35`; **zero new third-party Gradle dependencies** in `android/app/build.gradle.kts`.
- **Zero hardcoded secrets**: never commit real `nativeAppKey`, `nativeAppSecret`, `nativeAppCode`, `loginAppCode`, `refreshToken`, `token`, phone numbers, PINs, or webhooks anywhere in code, assets, tests, or docs.
- **Byte-for-byte signature parity** with `src/lynkco/common.py` and `ios/src/core/signature.js` (fixed constants `BASE_URL`, `NATIVE_BASE_URL`, `NATIVE_APP_UA="CA_iOS_SDK_2.0"`, `APP_VERSION="4.2.8"`, `APP_BUILD="40208072"`, `IOS_DEVICE_MODEL="iPhone 15 Pro"`, `IOS_OS_VERSION="27.0.1"`).
- **Backward-compatible upgrade from v1.0.4**: legacy `config.json` must deserialize to `executionMode = ExecutionMode.SHIZUKU_UI`, `legalConsentVersion = 0`, preserving all existing PIN/WeChat/schedule/push settings; legacy `record.json` must deserialize to `engineMode = "SHIZUKU_UI"`.
- **Unified Beijing business day (`Asia/Shanghai`)** via `LynkCoClock.today()` across both engines, `DailyDoneStore`, and `MainViewModel`.
- **Strict redaction**: every sensitive secret, `bearer...` token, `APPCODE ...`, and sensitive JSON KV pair is redacted before writing logs, `RunRecord`, notifications, or diagnostic ZIPs.
- **No regressions** in existing Android JVM tests (`./gradlew testDebugUnitTest`), Python tests (`compileall` + 49 `unittest`), or iOS tests (`node ios/scripts/build.mjs --check` + `node --test ios/tests/*.test.mjs`).

## Review Focus

1. **Non-US Android system Locale corrupting RFC 1123 `Date` header**: `Locale.SIMPLIFIED_CHINESE` breaks Aliyun gateway signature verification unless `DateTimeFormatter` forces `Locale.US` + `ZoneOffset.UTC` → pinned by `rfc1123DateFormatterIgnoresChineseSystemLocale` in Task 2.
2. **Cross-store secret registration clobbering (`EncryptedConfigStore.save` wiping runtime protocol tokens)**: `SecretMasker.replaceAll()` in `EncryptedConfigStore` would erase runtime `token`/`refreshToken` registered by `ProtocolStateStore` unless `SecretMasker` tracks named scopes → pinned by `scopedSecretMaskerPreservesProtocolTokensAcrossConfigSaves` in Task 1.
3. **Malformed clipboard text or iOS default `barkGroup: "example"` clobbering existing Android push settings**: `ProtocolConfigImporter` must reject non-JSON/arrays cleanly, ignore empty strings, and fill shared push channels only when currently blank on Android → pinned by `importerPreservesExistingAndroidPushSettingsAndHandlesMalformedInput` in Task 4.
4. **Cached `token` kicked offline while unexpired vs transient network or business errors**: read-only baseline failure on a cached token must run a single forced `/auth/login/refresh` probe to authoritatively classify kickout (`ProtocolAuthExpiredException` + `authInvalid = true` + `nonRetryable`) without misclassifying `IOException` or post-refresh business failures → pinned by `cachedTokenKickoutTriggersForcedRefreshAndMarksAuthInvalid` and `postRefreshBusinessErrorDoesNotFalseAlarmKickout` in Task 5.
5. **Upgrade compliance decline leaving alarms/FGS running, and switching to `PROTOCOL_API` while on Tab 2 (`标定`)**: explicit refusal on upgrade consent gate must cancel active alarms & stop keep-alive without wiping saved config (re-acceptance restores them); switching mode must clamp tab selection away from hidden Calibration tab → pinned by `upgradeDeclineCancelsAlarmsWithoutWipingConfigAndAcceptRestores` in Task 6 and `resolveVisibleTabOnModeSwitchClampsCalibrationTab` in Task 7.

---

## File Structure Overview

- **State & Shared Clock**: `state/LynkCoClock.kt` (new), `state/AppConfig.kt`, `state/EncryptedConfigStore.kt`, `state/RunArchiveStore.kt`, `state/SecretMasker.kt`.
- **Protocol Engine (`protocol/`)**: `ProtocolCrypto.kt`, `GatewaySigner.kt`, `KeyVaultExtractor.kt`, `ProtocolStateStore.kt`, `ProtocolConfigImporter.kt`, `LynkCoApiClient.kt`, `ProtocolWorkflowEngine.kt` (all new).
- **Dispatch & Service**: `engine/ExecutionDispatcher.kt` (new), `engine/DailyWorkflowEngine.kt`, `scheduler/AutomationForegroundService.kt`, `notify/NotificationDispatcher.kt`, `AppContainer.kt`, `LynkCoApp.kt`.
- **Compliance & Adaptive UI**: `ui/LegalConsentContent.kt` (new), `ui/LegalConsentScreen.kt` (new), `ui/GeetestLoginDialog.kt` (new), `ui/MainViewModel.kt`, `ui/OnboardingFlow.kt`, `ui/MainActivity.kt`, `ui/DashboardScreen.kt`, `ui/SettingsScreen.kt`, `ui/RunHistoryScreen.kt`.
- **Tests**: `state/StateAndSecurityTest.kt`, `protocol/ProtocolCryptoAndSignerTest.kt`, `protocol/KeyVaultExtractorTest.kt`, `protocol/ProtocolStateAndImporterTest.kt`, `protocol/LynkCoApiClientAndWorkflowTest.kt`, `engine/DualModeAndUpgradeTest.kt`, `ui/LegalConsentPolicyTest.kt`.

---

### Task 1: Shared Models, Scoped `SecretMasker`, `LynkCoClock`, & Backward-Compatible `EncryptedConfigStore`

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/LynkCoClock.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/state/AppConfig.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/state/EncryptedConfigStore.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/state/RunArchiveStore.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/state/SecretMasker.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/state/StateAndSecurityTest.kt`

**Interfaces:**
- Consumes: existing `SecretCipher`, `EncryptedConfigStore.atomicWriteText`.
- Produces:
  - `object LynkCoClock { val CHINA_ZONE: ZoneId = ZoneId.of("Asia/Shanghai"); fun today(clock: Clock = Clock.system(CHINA_ZONE)): LocalDate }`
  - `const val CURRENT_LEGAL_CONSENT_VERSION = 1` (top-level in `AppConfig.kt`)
  - `enum class ExecutionMode { SHIZUKU_UI, PROTOCOL_API }`
  - `AppConfig` fields (all defaulted for v1.0.4 JSON compatibility): `executionMode: ExecutionMode = ExecutionMode.SHIZUKU_UI`, `legalConsentVersion: Int = 0`, `legalConsentAcceptedAtIso: String = ""`, `protocolDoShare: Boolean = true`, `protocolEnergyDelaySec: Int = 5`, `protocolTimeoutSec: Int = 30`, `protocolRetries: Int = 2`, `protocolNativeAppKey: String = ""`, `protocolNativeAppSecret: String = ""`, `protocolNativeAppCode: String = ""`, `protocolLoginAppCode: String = ""`, `protocolManualRefreshToken: String = ""`, `protocolManualDeviceId: String = ""`, `protocolManualToken: String = ""`
  - `RunRecord.engineMode: String = ExecutionMode.SHIZUKU_UI.name`
  - `SecretMasker.replaceScope(scope: String, newSecrets: Collection<String?>)`, `SecretMasker.clearScope(scope: String)`, `SecretMasker.maskMobile(mobile: String): String`, regex scrubbing for `bearer...`, `APPCODE ...`, and sensitive KV fields (`token|accessToken|refreshToken|svcsid|appSecret|nativeAppSecret|passToken|captchaOutput|x-ca-signature`).

- [ ] **Step 1: Add failing tests to `StateAndSecurityTest.kt`**

Add tests asserting:
1. `legacyV104ConfigAndRecordDeserializeWithBackwardCompatibleDefaults`: deserialize a v1.0.4 JSON lacking `executionMode`/`legalConsentVersion`/`protocol*` and verify `executionMode == ExecutionMode.SHIZUKU_UI`, `legalConsentVersion == 0`, `protocolDoShare == true`, `protocolEnergyDelaySec == 5`, `unlockMode == UnlockMode.PIN`; deserialize a legacy `RunRecord` JSON without `engineMode` and verify `engineMode == "SHIZUKU_UI"`.
2. `protocolSecretsEncryptedOnDiskAndRoundTripCleanly`: save `AppConfig` populated with `protocolNativeAppSecret`, `protocolNativeAppCode`, `protocolLoginAppCode`, `protocolManualRefreshToken`, `protocolManualToken`; assert none of those plaintexts appear in `config.json` on disk and `store.load()` restores exact values.
3. `scopedSecretMaskerPreservesProtocolTokensAcrossConfigSaves`: call `SecretMasker.replaceScope("protocol_state", listOf("bearerRuntimeTok998877"))`, then `store.save(AppConfig(unlockPin = "112233"))`; assert `SecretMasker.redact("tok=bearerRuntimeTok998877 raw=RuntimeTok998877 pin=112233")` masks all three, and regex scrubbing masks `APPCODE TestCode123456`, `"captchaOutput":"capVal999"`, and `SecretMasker.maskMobile("13800138000") == "138****8000"`.
4. `lynkCoClockUsesAsiaShanghaiBusinessDay`: verify `LynkCoClock.today(Clock.fixed(Instant.parse("2026-12-16T16:30:00Z"), ZoneOffset.UTC)) == LocalDate.of(2026, 12, 17)`.

- [ ] **Step 2: Run unit test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.state.StateAndSecurityTest"`
Expected: FAIL with unresolved references (`ExecutionMode`, `replaceScope`, `LynkCoClock`).

- [ ] **Step 3: Implement `LynkCoClock.kt`, extend `AppConfig.kt`, `RunArchiveStore.kt`, `SecretMasker.kt`, and `EncryptedConfigStore.kt`**

- Create `LynkCoClock.kt` with `CHINA_ZONE = ZoneId.of("Asia/Shanghai")` and `today(clock)`.
- Add `ExecutionMode` and defaulted protocol/consent fields to `AppConfig.kt`.
- Add `val engineMode: String = ExecutionMode.SHIZUKU_UI.name` to `RunRecord` in `RunArchiveStore.kt`.
- Upgrade `SecretMasker.kt`: keep a `ConcurrentHashMap<String, Set<String>>` of scopes (`"default"` for legacy `register`/`replaceAll`, `"config"` for `EncryptedConfigStore`, `"protocol_state"` for `ProtocolStateStore`); when registering a `bearer...` secret of length > 12 also register `trimmed.substring(6)`; add `BEARER_REGEX`, `APPCODE_REGEX`, `KV_SECRET_REGEX`, and `maskMobile(mobile: String): String`.
- Update `EncryptedConfigStore.kt`: encrypt/decrypt `protocolNativeAppSecret`, `protocolNativeAppCode`, `protocolLoginAppCode`, `protocolManualRefreshToken`, `protocolManualToken`, and register all config secrets under `SecretMasker.replaceScope("config", ...)` (preserving `"protocol_state"` scope).

- [ ] **Step 4: Run tests to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.state.StateAndSecurityTest"`
Expected: PASS (all existing + 4 new tests).

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/state/ android/app/src/test/java/io/github/lkyauto/lynkco/state/StateAndSecurityTest.kt
git commit -m "feat(android): add ExecutionMode, legal consent fields, LynkCoClock, and scoped SecretMasker"
```

---

### Task 2: Protocol Crypto Primitives & Aliyun Gateway Signer

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolCrypto.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/GatewaySigner.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/protocol/ProtocolCryptoAndSignerTest.kt`

**Interfaces:**
- Consumes: JDK `MessageDigest`, `Mac`, `Base64`, `UUID`, `SecureRandom`.
- Produces:
  - `object ProtocolCrypto`: `md5Base64(data: ByteArray): String`, `md5Base64(text: String): String`, `sha256Hex(text: String): String`, `hmacSha256Base64(secret: String, message: String): String`, `randomUuidV4(): String`, `randomDeviceId16(): String`.
  - `object GatewaySigner`: constants `BASE_URL`, `NATIVE_BASE_URL`, `NATIVE_APP_UA`, `APP_VERSION`, `APP_BUILD`, `IOS_DEVICE_NAME`, `IOS_DEVICE_MODEL`, `IOS_OS_VERSION`, `IOS_SIGNATURE_HEADERS`; functions:
    - `formatGmtDate(instant: Instant = Instant.now()): String`
    - `formatLocalDateTime(instant: Instant = Instant.now()): String` (Beijing `YYYY-MM-DD HH:mm:ss`)
    - `normalizeBearerToken(token: String?): String`
    - `buildSortedRawQuery(query: Map<String, String?>?): String`
    - `buildRequestUrl(baseUrl: String, path: String, query: Map<String, String?>? = null): String`
    - `buildNativeAppHeaders(deviceId: String = "", token: String = "", accountId: String = "", extra: Map<String, String> = emptyMap()): Map<String, String>`
    - `buildIosSecurityInfo(deviceId: String = "", isUsingVpn: Boolean = false, isSetProxy: Boolean = false): String`
    - `buildNativeSignature(method: String, path: String, appKey: String, appSecret: String, query: Map<String, String?>? = null, accept: String = "application/json; charset=utf-8", contentType: String = "application/x-www-form-urlencoded; charset=utf-8", signatureHeadersOrder: String = "x-ca-nonce,x-ca-timestamp,x-ca-key", body: ByteArray? = null, extraCaHeaders: Map<String, String> = emptyMap(), signatureHeaderItems: List<Pair<String, String>>? = null, nonce: String = "", timestamp: String = "", dateStr: String = ""): Map<String, String>`
    - `buildIosSignature(method: String, path: String, appKey: String, appSecret: String, token: String = "", query: Map<String, String?>? = null, body: ByteArray? = null, accept: String = "application/json", contentType: String = "application/json; charset=UTF-8", nonce: String = "", timestamp: String = "", dateStr: String = ""): Map<String, String>`

- [ ] **Step 1: Write failing golden-vector & locale tests in `ProtocolCryptoAndSignerTest.kt`**

Assert exact cross-language parity values generated from `src/lynkco/common.py`:
- `ProtocolCrypto.sha256Hex("bearerRT-PARITY-中文") == "36364ed71df21e32b9ee8499f66bcccd5945ee572d4c1757a9a1cc362632948b"` and `sha256Hex("") == ""`
- `ProtocolCrypto.md5Base64("{}") == "mZFLkyvTelC5g8XnyQrpOw=="`
- With `dateStr = "Tue, 15 Dec 2026 13:05:09 GMT"`, `nonce = "11111111-2222-4333-8444-555555555555"`, `timestamp = "1797339909000"`, `appKey = "203999999"`, `appSecret = "SyntheticTestSecretKey32Chars123"`, `token = "bearerTEST-PARITY-TOKEN-001"`:
  - `sig_get` (`GET /up/api/v1/user/sign/day/info`, query `z=1, a=hello, empty=""`) → `x-ca-signature == "vbhKFMI/v4tAe1O4ytWpUEKIR+u0tohm3IiKRZwtH7c="`, no `content-md5`
  - `sig_post_empty` (`POST /up/api/v1/user/sign/upgrade`, body `"{}"`) → `content-md5 == "mZFLkyvTelC5g8XnyQrpOw=="`, `x-ca-signature == "qJUgRODLnKMAGV4rIl2jbNBLPWIV2unMrMBPepczbOg="`
  - `sig_post_utf8` (`POST /app/v1/task/shareReporting`, query `shareCode=SC_9988`, body `{"businessNo":"123","eventData":{"firstClassification":"文章","secondClassification":""}}`) → `content-md5 == "7rSm4t1QQ4CmjzqS4dGaNA=="`, `x-ca-signature == "S2TmoXzuP+GKN9pB8p+//r6K/KUNWgdoE8aEnojykCo="`
  - `sig_native_geetest` (`GET /auth/v1/security/config`, query `type=GEE_TEST_V4`, `signatureHeadersOrder="x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp"`, `extraCaHeaders=mapOf("x-ca-appcode" to "SYNTHETIC_LOGIN_CODE")`) → `x-ca-signature == "ugxc3JeKetUCRBfjVGYBP0AOwrn3fYNvi4BOkX0VaWg="`
- `buildIosSecurityInfo(deviceId = "dev-parity-001")` equals exact JSON string:
  `{"osVersion":"27.0.1","platform":"ios","os":"iOS","brand":"Apple","model":"iPhone 15 Pro","appVersion":"4.2.8","isUsingVpn":"false","isSetProxy":"false","isJailbreak":"false","isCharging":"4","battery":"95","networkType":"NETWORK_5G","screenResolution":"1179 * 2556","channel":"ios%E5%AE%98%E6%96%B9","geelyDeviceId":"dev-parity-001","deviceUUID":"dev-parity-001","deviceToken":""}`
- `rfc1123DateFormatterIgnoresChineseSystemLocale`: temporarily set `Locale.setDefault(Locale.SIMPLIFIED_CHINESE)` in `try/finally` and assert `GatewaySigner.formatGmtDate(Instant.parse("2026-12-15T13:05:09Z")) == "Tue, 15 Dec 2026 13:05:09 GMT"`.

- [ ] **Step 2: Run test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.ProtocolCryptoAndSignerTest"`
Expected: FAIL with unresolved references.

- [ ] **Step 3: Implement `ProtocolCrypto.kt` and `GatewaySigner.kt`**

Follow `ios/src/core/signature.js` verbatim for `StringToSign`, sorted unencoded query for signing, percent-encoded query for `buildRequestUrl`, `DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US).withZone(ZoneOffset.UTC)`, and `buildIosSecurityInfo` JSON field order.

- [ ] **Step 4: Run test to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.ProtocolCryptoAndSignerTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolCrypto.kt android/app/src/main/java/io/github/lkyauto/lynkco/protocol/GatewaySigner.kt android/app/src/test/java/io/github/lkyauto/lynkco/protocol/ProtocolCryptoAndSignerTest.kt
git commit -m "feat(android): implement ProtocolCrypto and GatewaySigner with Python/iOS parity"
```

---

### Task 3: Zero-Sniffing KeyVault Extractor (Local APK Tier 1 + Official CDN HTTP Range Tier 2)

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/KeyVaultExtractor.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/protocol/KeyVaultExtractorTest.kt`

**Interfaces:**
- Consumes: `OkHttpClient`, `SecretMasker`, `java.util.zip.Inflater(true)`, `java.util.zip.ZipFile`.
- Produces:
  - `data class KeyVaultSecrets(val nativeAppKey: String, val nativeAppSecret: String, val source: String, val apkVersion: String = "", val downloadedBytes: Long = 0L, val matchedOffset: Int = 0)`
  - `class KeyVaultExtractor(private val client: OkHttpClient, private val versionInfoUrl: String = LYNKCO_VERSION_INFO_URL, private val apkCdnPrefix: String = LYNKCO_APK_CDN_PREFIX, private val localAppLocator: (() -> LocalApkPaths?)? = null, private val sleepFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) })`
  - `data class LocalApkPaths(val nativeLibraryDir: String?, val apkPaths: List<String>, val versionName: String = "")`
  - `fun extractKeyVaultFromSo(libBytes: ByteArray, wantedKey: String = "", wantedCode: String = ""): KeyVaultSecrets`
  - `suspend fun fetchZipEntryByRange(url: String, entryName: String = KEYVAULT_ENTRY_PATH, retries: Int = 2): ZipSliceResult`
  - `suspend fun fetchAppSecrets(preferredVersions: List<String> = DEFAULT_FALLBACK_APK_VERSIONS, retries: Int = 2): KeyVaultSecrets`
  - Companion factory `fromContext(context: Context, client: OkHttpClient)` that reads `PackageManager.getApplicationInfo("com.lynkco.customer", 0)` (`nativeLibraryDir`, `publicSourceDir`, `splitPublicSourceDirs`, `versionName`) wrapped in `runCatching`.

- [ ] **Step 1: Write failing tests in `KeyVaultExtractorTest.kt`**

Build synthetic `libkeyvault.so` (matching `ios/tests/keyvault.test.mjs` layout: 4 slots at `0x1130` or shifted `0x2240`, entry size `0x7c`, XOR masks at `0x0f`/`0x29`/`0x58`) and synthetic ZIP files (both Stored method=0 and Raw DEFLATE method=8):
1. `extractKeyVaultFromSoSupportsFixedAndShiftedOffsets`: assert slot 1 (`203900001` / `SyntheticProdSecretKey32Chars001`) at `0x1130` and `0x2240`, plus `wantedCode = "LYNK_DEV"` filter returns slot 3.
2. `tier1LocalNativeLibOrApkZipSucceedsWithZeroNetworkCalls`: pass `localAppLocator` pointing to a temp APK ZIP containing `lib/arm64-v8a/libkeyvault.so`; assert `source == "local_apk"`, `downloadedBytes == 0L`, and `MockWebServer.requestCount == 0`.
3. `tier1FailureFallsBackToTier2CdnRangeSliceAndRegistersSecret`: `localAppLocator` points to missing/unreadable path; `MockWebServer` serves `/app/newest/info` (`{"data":{"androidNewestVersion":"4.3.9"}}`) and Range-enabled `/android/lynkco-64-v4.3.9.apk` (with dummy filler entries + DEFLATE-compressed `libkeyvault.so`); assert `source == "cdn_range"`, `apkVersion == "4.3.9"`, `downloadedBytes < fullApkSize`, and `SecretMasker.redact(secret) == "***"`.
4. `rangeRequestRejectsNonZipAndMissingContentRangeWithHelpfulError`: verify clear error messages without leaking secrets.

- [ ] **Step 2: Run test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.KeyVaultExtractorTest"`
Expected: FAIL with unresolved references.

- [ ] **Step 3: Implement `KeyVaultExtractor.kt`**

Implement little-endian helpers, `tryParseKeyVaultAt` (exact slot checks from `ios/src/core/keyvault.js:482-537`), `inflateRaw(compressed, expectedSize)` via `java.util.zip.Inflater(true)`, Tier 1 local `nativeLibraryDir` + `ZipFile` scan, Tier 2 HTTP Range EOCD/CD/LFH slice download with retry, and immediate `SecretMasker.register(nativeAppSecret)` on extraction.

- [ ] **Step 4: Run test to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.KeyVaultExtractorTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/protocol/KeyVaultExtractor.kt android/app/src/test/java/io/github/lkyauto/lynkco/protocol/KeyVaultExtractorTest.kt
git commit -m "feat(android): implement two-tier KeyVaultExtractor (local APK + CDN Range slice)"
```

---

### Task 4: Protocol Encrypted State Store, Anti-Rollback Resolver & Clipboard Config Importer

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolStateStore.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolConfigImporter.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/protocol/ProtocolStateAndImporterTest.kt`

**Interfaces:**
- Consumes: `SecretCipher`, `EncryptedConfigStore.atomicWriteText`, `SecretMasker.replaceScope`, `ProtocolCrypto.sha256Hex`, `GatewaySigner.normalizeBearerToken`, `AppConfig`.
- Produces:
  - `@Serializable data class ProtocolRuntimeState(val schemaVersion: Int = 1, val token: String = "", val refreshToken: String = "", val deviceId: String = "", val tokenExpireAt: Long? = null, val refreshExpireAt: Long? = null, val lastConfigRefreshTokenHash: String = "", val source: String = "", val updatedAtIso: String = "", val authInvalid: Boolean = false, val authInvalidReason: String = "", val lastContinueDays: Int? = null, val lastPointAfter: String = "", val lastGrowthAfter: String = "", val lastGrowthLevel: String = "")`
  - `data class ResolvedProtocolSecrets(val nativeAppKey: String, val nativeAppSecret: String, val nativeAppCode: String, val loginAppCode: String)` (`fun hasRequiredSignSecrets(): Boolean`)
  - `data class ResolvedProtocolCredentials(val state: ProtocolRuntimeState, val mutated: Boolean, val decision: String, val refreshToken: String, val deviceId: String, val stateToken: String, val token: String, val tokenExpireAt: Long?, val refreshExpireAt: Long?)`
  - `class ProtocolStateStore(private val file: File, private val cipher: SecretCipher)`: `load()`, `save(state)`, `update(transform)`, `clearAll()`, `resolveSecrets(config)`, `resolveCredentials(config, state)`, `applyRefreshedCredentials(state, token, refreshToken, expireAt, refreshExpireAt, deviceId, nowIso)`, `applyLoginCredentials(state, token, refreshToken, expireAt, refreshExpireAt, deviceId, configManualRefreshToken, source, nowIso)`, `markAuthInvalid(reason, nowIso)`.
  - `object ProtocolConfigImporter`: `data class ImportOutcome(val updatedConfig: AppConfig, val updatedState: ProtocolRuntimeState, val updatedLabels: List<String>)`, `fun importJson(rawJson: String, currentConfig: AppConfig, currentState: ProtocolRuntimeState, nowIso: String): ImportOutcome`.

- [ ] **Step 1: Write failing tests in `ProtocolStateAndImporterTest.kt`**

Assert:
1. `runtimeStateEncryptsTokensOnDiskAndRegistersScopedSecrets`: saving `ProtocolRuntimeState` hides `token` & `refreshToken` on disk (`enc:v1:`), loads cleanly, and registers under `"protocol_state"` scope.
2. `antiRollbackNeverOverwritesRotatedRefreshTokenUntilManualHashChanges`: simulate manual `refreshToken_A` → override state & clear old token → auto-refresh rotates to `refreshToken_B` (keeping hash of `A`) → next `resolveCredentials` with unchanged config `A` MUST keep `refreshToken_B` (`decision == "state"`) → updating manual config to `refreshToken_C` changes SHA-256 hash and overrides state (`decision == "config_override"`, clears cached `token`, resets `authInvalid = false`).
3. `loginSnapshotsManualHashAndClearsAuthInvalid`: after `markAuthInvalid("被顶下线")`, calling `applyLoginCredentials` clears `authInvalid`, updates `token/refreshToken/deviceId`, and snapshots manual config hash.
4. `importerPreservesExistingAndroidPushSettingsAndHandlesMalformedInput`:
   - Importing `{"nativeAppKey":"203900001","nativeAppSecret":"Sec32Chars1234567890123456789012"}` updates only secrets;
   - Importing Shadowrocket/iOS migration JSON containing `appSecrets` (both object and string forms), `refreshToken`, `deviceId`, `doShare=false`, `barkKey="NewBark"`, `barkGroup="example"`, `feishuWebhook="https://..."`:
     - When Android `barkKey` is already `"AndroidBark"` and `barkGroup` is `"lynkco"`, BOTH Android `barkKey` and `barkGroup` remain untouched (not clobbered by `"example"`), while blank `feishuWebhook` IS filled;
     - When Android `barkKey` is blank, `barkKey` + `barkGroup` + `barkMethod` ARE imported;
   - Empty strings in JSON never wipe existing secrets; non-JSON / JSON array throws descriptive `IllegalArgumentException`.

- [ ] **Step 2: Run test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.ProtocolStateAndImporterTest"`
Expected: FAIL with unresolved references.

- [ ] **Step 3: Implement `ProtocolStateStore.kt` and `ProtocolConfigImporter.kt`**

Mirror `ios/src/core/state.js:150-264` for anti-rollback resolution and `ios/src/hosts/scriptable_app.js:213-290` for migration JSON field normalization (with blank-only shared push channel guard per spec §5.4.3).

- [ ] **Step 4: Run test to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.ProtocolStateAndImporterTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolStateStore.kt android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolConfigImporter.kt android/app/src/test/java/io/github/lkyauto/lynkco/protocol/ProtocolStateAndImporterTest.kt
git commit -m "feat(android): implement ProtocolStateStore anti-rollback state machine and ProtocolConfigImporter"
```

---

### Task 5: `LynkCoApiClient` & `ProtocolWorkflowEngine` (Auth, Kickout Probe, Sign, Share, Status-Only)

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/LynkCoApiClient.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolWorkflowEngine.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/protocol/LynkCoApiClientAndWorkflowTest.kt`

**Interfaces:**
- Consumes: `OkHttpClient`, `GatewaySigner`, `ProtocolCrypto`, `ProtocolStateStore`, `EncryptedConfigStore`, `DailyDoneStore`, `RunArchiveStore`, `NotificationDispatcher`, `LynkCoClock`, `WorkflowRunOptions`, `SecretMasker`.
- Produces:
  - `class ProtocolAuthExpiredException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)`
  - `class ProtocolConfigMissingException(message: String) : RuntimeException(message)`
  - `data class RefreshTokenResult(val token: String, val refreshToken: String, val expireAt: Long?, val refreshExpireAt: Long?)`
  - `data class GeetestConfigResult(val captchaId: String, val apiServer: String)`
  - `data class GeetestValidatePayload(val lotNumber: String, val captchaOutput: String, val passToken: String, val genTime: String, val scene: String = "mobileLoginSendsms")`
  - `data class ShareTaskResult(val ok: Boolean, val via: String, val articleId: String, val articleTitle: String, val detailMessage: String)`
  - `data class ProtocolStatusSnapshot(val tokenSource: String, val alreadySigned: Boolean, val coPoints: String, val growthLevel: String, val growthValue: String, val continueDays: Int?, val tasksSummary: List<String>)`
  - `class LynkCoApiClient(...)`: `refreshToken`, `getSecurityConfig`, `validateGeetest`, `sendLoginSms`, `loginByMobileCode`, `getMyEnergy`, `getSignDayInfo`, `doSign`, `getContinueDays`, `getGrowth`, `getTaskList`, `getLatestArticle`, `getShareCode`, `shareReporting`, `doShare`, plus `companion object { fun buildGeetestMobileHtml(apiServer: String, captchaId: String, scene: String = "mobileLoginSendsms"): String }`.
  - `class ProtocolWorkflowEngine(...)`: `suspend fun run(options: WorkflowRunOptions = WorkflowRunOptions()): RunRecord`, `suspend fun queryStatusOnly(): ProtocolStatusSnapshot`.

- [ ] **Step 1: Write failing `MockWebServer` tests in `LynkCoApiClientAndWorkflowTest.kt`**

Test every critical flow offline with `MockWebServer`:
1. `fullDailyWorkflowSignsSharesDelaysAndRecordsMetricsAndDailyLock`: refresh token (HMAC when no AppCode) → `myEnergy` (1000) → `sign/day/info` (`signStatus=0`) → `sign/upgrade` (`success=true`) → `continueDays` (7) → `growth` (Lv3 / 500) → `taskList` → `square/index2` (article `998877`) → `getShareCode` (`SC123`) → `shareReporting?shareCode=SC123` (`code="200"`) → delay → post `myEnergy` (1025) & `growth` (515); assert `record.status == "success"`, `record.engineMode == "PROTOCOL_API"`, `record.signStatus == "signed"`, `record.shareStatus == "shared"`, `dailyDoneStore.isDoneToday(...) == true`, notification dispatched with redacted body, and second non-forced run returns `status == "skipped"` with 0 extra HTTP calls.
2. `appCodeRefreshFallsBackToHmacAndTransientIoRetriesWithFreshNonce`: first refresh returns HTTP 500 on AppCode → falls back to HMAC and succeeds; a transient socket drop retries with a strictly different `X-Ca-Nonce`.
3. `cachedTokenKickoutTriggersForcedRefreshAndMarksAuthInvalid`: cached `token` has `tokenExpireAt` 1 hour in the future, `myEnergy` returns `{"code":"401","message":"未登录"}` (or missing `data`) → engine forces `/auth/login/refresh` → server returns `{"code":"fail","message":"token invalid"}` → `ProtocolStateStore.load().authInvalid == true`, `record.status == "failed"`, `record.error` contains `"登录态已失效"` / `"顶下线"`, high-alert notification sent, `dailyDoneStore` NOT marked done.
4. `postRefreshBusinessErrorDoesNotFalseAlarmKickout`: cached `token` sees non-data `myEnergy`, forced refresh **succeeds** returning fresh token, retried `myEnergy` still returns HTTP 500 server error → `authInvalid` remains `false` and error is NOT classified as kickout.
5. `queryStatusOnlyNeverCallsSignOrWritesDailyLock`: assert only read-only GET endpoints hit, `dailyDoneStore.isDoneToday` stays `false`, snapshot returns accurate `alreadySigned`, `coPoints`, `growthValue`, `continueDays`.
6. `signOnlyOverrideOrConfigFalseSkipsShareEndpoints`: verify `square/index2` and `getShareCode` are never requested and `shareStatus == "skipped"`.

- [ ] **Step 2: Run test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.LynkCoApiClientAndWorkflowTest"`
Expected: FAIL with unresolved references.

- [ ] **Step 3: Implement `LynkCoApiClient.kt` and `ProtocolWorkflowEngine.kt`**

- Match every endpoint path, header (`Origin`, `Referer`, `risk_type`, `risk_request_info`, `sweet_security_info`, `os="13"`, `ca_version`, `x-requiretoken`, `svcsid`), and response parsing from `ios/src/core/client.js` & `ios/src/core/runner.js`.
- Support injectable `baseUrl` and `nativeBaseUrl` in `LynkCoApiClient` for `MockWebServer` testing (defaulting to `GatewaySigner.BASE_URL` / `NATIVE_BASE_URL`).
- Implement authoritative kickout probe on read-only baseline (`getMyEnergy` / `getSignDayInfo`) per spec §5.4.4 step 2.
- Implement `buildGeetestMobileHtml` matching `ios/src/core/client.js:949-1022`.

- [ ] **Step 4: Run test to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.protocol.LynkCoApiClientAndWorkflowTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/protocol/LynkCoApiClient.kt android/app/src/main/java/io/github/lkyauto/lynkco/protocol/ProtocolWorkflowEngine.kt android/app/src/test/java/io/github/lkyauto/lynkco/protocol/LynkCoApiClientAndWorkflowTest.kt
git commit -m "feat(android): implement LynkCoApiClient and ProtocolWorkflowEngine with kickout detection"
```

---

### Task 6: Unified `ExecutionDispatcher`, Service Retry Policy, `AppContainer` & `LynkCoApp` Wiring

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/ExecutionDispatcher.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/LegalConsentCoordinator.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/DailyWorkflowEngine.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/AutomationForegroundService.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/notify/NotificationDispatcher.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/AppContainer.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/LynkCoApp.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/engine/DualModeAndUpgradeTest.kt`

**Interfaces:**
- Consumes: `EncryptedConfigStore`, `CURRENT_LEGAL_CONSENT_VERSION`, `DailyWorkflowEngine`, `ProtocolWorkflowEngine`, `LynkCoClock`, `ServiceLifecyclePolicy`.
- Produces:
  - `class ExecutionDispatcher(private val configStore: EncryptedConfigStore, private val runShizuku: suspend (WorkflowRunOptions, (String) -> Unit) -> RunRecord, private val runProtocol: suspend (WorkflowRunOptions, (String) -> Unit) -> RunRecord)` with `suspend fun run(options: WorkflowRunOptions = WorkflowRunOptions(), onStageProgress: (String) -> Unit = {}): RunRecord`
  - `object LegalConsentCoordinator`: `fun acceptConsent(configStore: EncryptedConfigStore, nowIso: String, scheduleAlarms: (AppConfig) -> Unit, syncKeepAlive: (Boolean) -> Unit): AppConfig` and `fun declineUpgrade(cancelAlarms: () -> Unit, stopKeepAlive: () -> Unit)`
  - `ServiceLifecyclePolicy.isNonRetryableError(error: String): Boolean`
  - `AppContainer`: `protocolHttpClient`, `keyVaultExtractor`, `protocolStateStore`, `executionDispatcher`, `createProtocolEngine(...)`, `createProtocolApiClient(...)`.

- [ ] **Step 1: Write failing tests in `DualModeAndUpgradeTest.kt`**

Assert:
1. `dispatcherRoutesByExecutionModeWithoutTouchingOtherEngine`: when `executionMode == PROTOCOL_API`, only `runProtocol` executes and `runShizuku` is never called; when `SHIZUKU_UI`, only `runShizuku` executes.
2. `serviceLifecyclePolicyMarksProtocolAuthAndConfigErrorsNonRetryable`: assert `ServiceLifecyclePolicy.isNonRetryableError(...)` returns `true` for `"登录态已失效"`, `"可能被官方 App 顶下线"`, `"RefreshToken 已过期"`, `"未配置签名密钥"`, `"Shizuku 离线"`, `"PIN 熔断"`, and returns `false` for `"SocketTimeoutException: timeout"`.
3. `sharedDailyDonePreventsDuplicateRunAfterSwitchingMode`: recording success under `PROTOCOL_API` causes `DailyDoneStore.isDoneToday(today, requireShare = true)` to return `done = true` after switching to `SHIZUKU_UI` (and vice versa).
4. `upgradeDeclineCancelsAlarmsWithoutWipingConfigAndAcceptRestores`: call `LegalConsentCoordinator.declineUpgrade(cancelAlarms, stopKeepAlive)` and assert both cancel/stop callbacks run while `configStore.load().scheduleEnabled == true` remains untouched; then call `LegalConsentCoordinator.acceptConsent(...)` and assert `legalConsentVersion == CURRENT_LEGAL_CONSENT_VERSION` is persisted and both `scheduleAlarms` & `syncKeepAlive(true)` run.

- [ ] **Step 2: Run test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.DualModeAndUpgradeTest"`
Expected: FAIL with unresolved references.

- [ ] **Step 3: Implement `ExecutionDispatcher.kt`, `LegalConsentCoordinator.kt`, and wire existing classes**

- Create `ExecutionDispatcher.kt` and `state/LegalConsentCoordinator.kt`.
- Update `DailyWorkflowEngine.kt`: default `clockDate` to `{ LynkCoClock.today() }` and set `engineMode = ExecutionMode.SHIZUKU_UI.name` on created `RunRecord`s.
- Update `AutomationForegroundService.kt`: extract `ServiceLifecyclePolicy.isNonRetryableError(error: String)` and call it instead of inline string checks.
- Update `NotificationDispatcher.kt`: register protocol secrets from `AppConfig` in `registerConfigSecrets`, and update test push body from `（Shizuku 版）` to `（Android 版）`.
- Update `AppContainer.kt` & `LynkCoApp.kt`: construct `protocolHttpClient`, `keyVaultExtractor`, `protocolStateStore`, `executionDispatcher`, and point `AutomationServiceHooks.runWorkflow` to `c.executionDispatcher.run(options, onProgress)`.

- [ ] **Step 4: Run tests to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.*" --tests "io.github.lkyauto.lynkco.scheduler.*" --tests "io.github.lkyauto.lynkco.notify.*"`
Expected: PASS (all existing + new tests).

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/engine/ android/app/src/main/java/io/github/lkyauto/lynkco/state/LegalConsentCoordinator.kt android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/AutomationForegroundService.kt android/app/src/main/java/io/github/lkyauto/lynkco/notify/NotificationDispatcher.kt android/app/src/main/java/io/github/lkyauto/lynkco/AppContainer.kt android/app/src/main/java/io/github/lkyauto/lynkco/LynkCoApp.kt android/app/src/test/java/io/github/lkyauto/lynkco/engine/DualModeAndUpgradeTest.kt
git commit -m "feat(android): wire ExecutionDispatcher, non-retryable protocol policy, and AppContainer"
```

---

### Task 7: Compliance Onboarding Module (`LegalConsentContent` + `LegalConsentScreen`) & In-App `GeetestLoginDialog`

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/LegalConsentContent.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/LegalConsentScreen.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/GeetestLoginDialog.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/ui/LegalConsentPolicyTest.kt`

**Interfaces:**
- Consumes: `AppConfig`, `CURRENT_LEGAL_CONSENT_VERSION`, `ExecutionMode`, `GeetestConfigResult`, `LynkCoApiClient.buildGeetestMobileHtml`, `GeetestValidatePayload`.
- Produces:
  - `object LegalConsentContent`: `const val REPO_URL = "https://github.com/zimiaonei/lynkco-shizuku-auto"`, `data class ConsentSection(val id: String, val title: String, val badge: String, val bullets: List<String>)`, `val sections: List<ConsentSection>` (4 mandatory sections: `风险提示`, `免责声明`, `用户协议`, `开源声明`), pure UI policy helpers `needsUpgradeLegalGate(config: AppConfig): Boolean`, `needsOnboarding(config: AppConfig, override: Boolean): Boolean`, `resolveVisibleTabOnModeSwitch(currentTab: Int, mode: ExecutionMode): Int`, `canProceedLegalConsent(checked: Boolean): Boolean`, `canSkipOnboardingAtStep(step: Int): Boolean`.
  - `@Composable fun LegalConsentScreen(isUpgradeGate: Boolean, readOnly: Boolean, acceptedAtIso: String = "", onAccept: () -> Unit = {}, onDeclineExit: () -> Unit = {}, onCloseReadOnly: () -> Unit = {})`
  - `data class GeetestLoginStepResult(val deviceId: String, val config: GeetestConfigResult)`
  - `@Composable fun GeetestLoginDialog(onDismiss: () -> Unit, onRequestGeetestConfig: suspend (mobile: String) -> Result<GeetestLoginStepResult>, onGeetestPassedAndSendSms: suspend (deviceId: String, mobile: String, payload: GeetestValidatePayload) -> Result<Unit>, onSubmitSmsLogin: suspend (deviceId: String, mobile: String, smsCode: String) -> Result<String>)`

- [ ] **Step 1: Write failing tests in `LegalConsentPolicyTest.kt`**

Assert:
1. `legalConsentContentContainsAllFourMandatoryComplianceSections`: verify `sections.size == 4`, titles cover `风险提示`, `免责声明`, `用户协议`, `开源声明`; verify risk section explicitly mentions single-device kickout (`单设备`/`顶掉`) and open-source section references `github.com/zimiaonei/lynkco-shizuku-auto` & Apache-2.0 components.
2. `onboardingGateCannotBeSkippedAtStep1AndBlocksUncheckedConsent`: `canSkipOnboardingAtStep(1) == false`, `canSkipOnboardingAtStep(2) == true`, `canProceedLegalConsent(false) == false`, `canProceedLegalConsent(true) == true`.
3. `upgradeGateFiresOnlyForUpgradedUsersWithoutConsent`: `needsUpgradeLegalGate(AppConfig(onboardingCompleted = true, legalConsentVersion = 0)) == true`, `needsUpgradeLegalGate(AppConfig(onboardingCompleted = true, legalConsentVersion = 1)) == false`, `needsUpgradeLegalGate(AppConfig(onboardingCompleted = false, legalConsentVersion = 0)) == false` (handled inside onboarding Step 1 instead).
4. `resolveVisibleTabOnModeSwitchClampsCalibrationTab`: `resolveVisibleTabOnModeSwitch(2, ExecutionMode.PROTOCOL_API) == 0`, `resolveVisibleTabOnModeSwitch(3, ExecutionMode.PROTOCOL_API) == 3`, `resolveVisibleTabOnModeSwitch(2, ExecutionMode.SHIZUKU_UI) == 2`.

- [ ] **Step 2: Run test to verify failure**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.ui.LegalConsentPolicyTest"`
Expected: FAIL with unresolved references.

- [ ] **Step 3: Implement `LegalConsentContent.kt`, `LegalConsentScreen.kt`, and `GeetestLoginDialog.kt`**

- Populate all 4 compliance sections per spec §5.2.1 (clear Chinese prose, highlighted warning card for single-device kickout, zero hardcoded secrets).
- `LegalConsentScreen`: scrollable cards for the 4 sections; when `!readOnly`, bottom fixed/pinned agreement checkbox + `不同意并退出` (`OutlinedButton`) + `同意并继续` (`Button(enabled = checked)`); when `readOnly`, show accepted timestamp + `关闭` button.
- `GeetestLoginDialog`: 3-step state machine inside a full-width Material 3 dialog (`PHONE_INPUT` → `WEBVIEW_SLIDER` using `AndroidView(WebView)` with `javaScriptEnabled = true`, `domStorageEnabled = true`, `shouldOverrideUrlLoading` intercepting `lynkco-geetest://done?data=...` → `SMS_INPUT`), displaying inline progress, sanitized errors, and a post-login reminder that official Lynk & Co App on other devices/this phone will be logged out.

- [ ] **Step 4: Run test to verify pass**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.ui.LegalConsentPolicyTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/ui/LegalConsentContent.kt android/app/src/main/java/io/github/lkyauto/lynkco/ui/LegalConsentScreen.kt android/app/src/main/java/io/github/lkyauto/lynkco/ui/GeetestLoginDialog.kt android/app/src/test/java/io/github/lkyauto/lynkco/ui/LegalConsentPolicyTest.kt
git commit -m "feat(android): add compliance LegalConsentScreen and in-app WebView GeetestLoginDialog"
```

---

### Task 8: Adaptive UI Integration (`MainViewModel`, `OnboardingFlow`, `MainActivity`, `Dashboard`, `Settings`, `RunHistory`) & Full Verification

**Files:**
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/MainViewModel.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/OnboardingFlow.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/MainActivity.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/DashboardScreen.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/SettingsScreen.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/RunHistoryScreen.kt`

**Interfaces:**
- Consumes: `ExecutionDispatcher`, `LegalConsentCoordinator`, `KeyVaultExtractor`, `ProtocolStateStore`, `ProtocolConfigImporter`, `LynkCoApiClient`, `ProtocolWorkflowEngine`, `LegalConsentContent`, `LegalConsentScreen`, `GeetestLoginDialog`, `GeetestLoginStepResult`, `LynkCoClock`.
- Produces: Complete end-to-end dual-mode & compliance Android UX compiled into debug APK.

- [ ] **Step 1: Extend `UiState` and `MainViewModel.kt`**

Add to `UiState`:
- `protocolState: ProtocolRuntimeState = ProtocolRuntimeState()`
- `protocolHasSignSecrets: Boolean = false`
- `protocolHasCredentials: Boolean = false`
- `protocolBusy: Boolean = false`
- `protocolStatusSnapshot: ProtocolStatusSnapshot? = null`
- `showLegalViewer: Boolean = false`

Add `MainViewModel` actions:
- `acceptLegalConsent()` (persists `legalConsentVersion = CURRENT_LEGAL_CONSENT_VERSION` + `legalConsentAcceptedAtIso`, re-arms schedule & keep-alive via `LegalConsentCoordinator`)
- `declineUpgradeLegalConsent()` (cancels active alarms & stops keep-alive without mutating `config.json`)
- `switchExecutionMode(mode: ExecutionMode)` (updates `config.executionMode`, preserves all settings on both sides, refreshes `todayDone` using `LynkCoClock.today()` and `requireShare` matching active mode)
- `fetchProtocolAppSecrets()` (runs `KeyVaultExtractor.fetchAppSecrets()`, saves `protocolNativeAppKey` & `protocolNativeAppSecret` encrypted, reports source `"本机领克 APK"` or `"官方 CDN 切片 ~XX KB"`)
- `prepareGeetestForLogin(mobile: String)` (auto-fetches KeyVault secrets if missing, generates/reuses 16-hex `deviceId`, calls `getSecurityConfig`)
- `validateGeetestAndSendSms(deviceId, mobile, payload)`
- `completeSmsLogin(deviceId, mobile, smsCode)` (saves via `ProtocolStateStore.applyLoginCredentials` and clears stale `protocolManualToken`)
- `importProtocolJson(rawJson: String)` (via `ProtocolConfigImporter.importJson`, persists both config & state, shows updated labels without echoing secrets)
- `clearProtocolSecrets()` (clears protocol fields in `EncryptedConfigStore` + `ProtocolStateStore.clearAll()`, leaves Shizuku/WeChat/Push intact)
- `queryProtocolStatusOnly()` (calls `ProtocolWorkflowEngine.queryStatusOnly()` and populates `protocolStatusSnapshot`)
- Route `runWorkflowNow(...)` through `container.executionDispatcher.run(...)`!

- [ ] **Step 2: Update `OnboardingFlow.kt` (6-step dual-branch adaptive flow)**

Implement spec §5.3.1:
- Step 1: `LegalConsentScreen` embedded (no skip button; `不同意并退出` invokes `onExitApp`, `同意并继续` calls `viewModel.acceptLegalConsent()` and advances to Step 2).
- Step 2: Dual comparison cards (`Shizuku 控屏模式` vs `直连协议模式` with red single-device kickout warning box); selecting either calls `viewModel.switchExecutionMode(mode)`.
- Branch `SHIZUKU_UI`: Step 3 Shizuku connection → Step 4 Permissions + OEM Shizuku tips → Step 5 Schedule/Unlock/WeChat → Step 6 Test Run.
- Branch `PROTOCOL_API`: Step 3 Permissions + OEM keep-alive tips (hides Shizuku tips) → Step 4 One-tap KeyVault extraction + `GeetestLoginDialog` trigger + collapsible clipboard/manual JSON import → Step 5 Schedule + `protocolDoShare` switch + optional Bark Key → Step 6 Read-only online status check + Full test / Sign-only test.
- Bottom bar shows `跳过向导` ONLY when `step >= 2`.

- [ ] **Step 3: Update `MainActivity.kt`, `DashboardScreen.kt`, `SettingsScreen.kt`, and `RunHistoryScreen.kt`**

- `MainActivity.kt`:
  - Check `LegalConsentContent.needsUpgradeLegalGate(uiState.config)` → render full-screen `LegalConsentScreen(isUpgradeGate = true, ...)` before Dashboard/BottomBar;
  - Render read-only `LegalConsentScreen(readOnly = true, ...)` when `showLegalViewer` is true;
  - Dynamic Bottom `NavigationBar`: hide `标定` tab when `executionMode == ExecutionMode.PROTOCOL_API`, and `LaunchedEffect(uiState.config.executionMode)` clamps `currentTab` via `LegalConsentContent.resolveVisibleTabOnModeSwitch`;
  - Pass clipboard helper (`ClipboardManager`) and `finishAffinity()` callback cleanly.
- `DashboardScreen.kt`:
  - Top mode card showing current engine (`Shizuku 控屏模式` vs `直连协议模式`) + `切换模式` button with confirmation dialog reminding about single-device kickout / Shizuku requirement;
  - Adaptive status card & quick actions per spec §5.3.2 (in `PROTOCOL_API`: show key/credential readiness, `authInvalid` alert card with quick `重新登录` & `切回 Shizuku 模式` buttons, `只读查状态` button + inline snapshot card, `账号与密钥配置` jump/dialog; hide Shizuku status & PIN circuit breaker).
- `SettingsScreen.kt`:
  - Top card: mode selector radio cards with kickout confirmation dialog;
  - Shared cards: Schedule, Notifications, Maintenance (`查看风险提示、免责声明与开源声明` + `重新打开开箱向导`);
  - Mode-specific cards: `SHIZUKU_UI` shows Unlock, WeChat share, Rules JSON editor, A11y settings; `PROTOCOL_API` shows Protocol secrets/credentials management card (one-tap KeyVault, WebView Geetest+SMS login, clipboard import, manual JSON paste, destructive clear-all protocol secrets with confirmation) + Protocol task switches (`protocolDoShare`, `protocolEnergyDelaySec`).
- `RunHistoryScreen.kt`:
  - Display `[协议]` or `[Shizuku]` badge on each `RunHistoryCard` header from `record.engineMode`.

- [ ] **Step 4: Run full Android JVM unit test suite and Debug APK build**

Run (from `android/`): `.\gradlew.bat testDebugUnitTest assembleDebug`
Expected: `BUILD SUCCESSFUL` with all existing + new JVM unit tests passing and `app-debug.apk` built cleanly.

- [ ] **Step 5: Run full repository regression checks (Python + iOS)**

Run (from repo root `d:\Antigravity work\lky`):
- Python: `.\.venv\Scripts\python.exe -m compileall -q src tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v`
- iOS: `node ios/scripts/build.mjs --check; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node --test ios/tests/crypto_and_signature.test.mjs ios/tests/state_and_redact.test.mjs ios/tests/client_and_runner.test.mjs ios/tests/hosts_and_capture.test.mjs ios/tests/keyvault.test.mjs ios/tests/dist_and_modules.test.mjs`
Expected: All suites 100% PASS, zero regressions.

- [ ] **Step 6: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/ui/
git commit -m "feat(android): implement adaptive dual-mode UI and compliance onboarding flow"
```
