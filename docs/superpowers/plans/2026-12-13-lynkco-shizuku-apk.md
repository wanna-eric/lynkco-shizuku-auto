# Lynk & Co Shizuku Standalone APK Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a zero-PC-deployment, publicly shareable native Kotlin Android APK in `android/` that uses Shizuku v13 `UserService` + temporary on-demand AccessibilityService + dual-engine WeChat sharing (offline Chinese OCR + 4-point screenshot calibration) to reliably automate Lynk & Co daily check-in and post sharing across Android brands and screen aspect ratios.

**Architecture:** Standalone Gradle Kotlin project under `android/` (leaving existing Python `src/`, `scripts/`, and `tests/` untouched). Shizuku `UserService` (UID 2000) executes privileged shell commands, streams `screencap -p` over `ParcelFileDescriptor` pipes, and temporarily toggles our `AccessibilityService` while preserving any pre-existing user accessibility services (with automatic `dispatchGesture` fallback when Chinese OEMs block shell `input`). Lynk & Co navigation matches in-memory `AccessibilityNodeInfo` trees against a sanitized `rules.json` v1 schema; WeChat sharing runs a 4-mode dual engine (`SMART_OCR_FIRST`, `OCR_ONLY`, `CALIBRATED_ONLY`, `SIGN_ONLY`) backed by bundled offline ML Kit Chinese OCR and notification-captured 4-point calibration.

**Tech Stack:** Kotlin 2.0.21, Gradle 8.11.1, AGP 8.7.3, Jetpack Compose Material 3 (BOM 2024.12.01), Shizuku API `13.1.5` (`dev.rikka.shizuku:api` & `provider`), Bundled Offline ML Kit Chinese OCR (`com.google.mlkit:text-recognition-chinese:16.0.1`), OkHttp `4.12.0`, Kotlinx Serialization JSON `1.7.3`, Kotlinx Coroutines `1.9.0`, Android Keystore AES-256-GCM, JUnit4 + OkHttp MockWebServer.

**Spec:** `docs/superpowers/specs/2026-12-13-lynkco-shizuku-apk-design.md`

## Global Constraints

- `minSdk = 29`, `targetSdk = 35`, `compileSdk = 35`; compatible with Android 10–17 without relying on brittle hidden `UiAutomation` APIs.
- Application ID: `io.github.lkyauto.lynkco`; `android:allowBackup="false"`.
- Shizuku API v13 (`dev.rikka.shizuku:api:13.1.5`, `dev.rikka.shizuku:provider:13.1.5`): MUST use AIDL `UserService`, NEVER deprecated `Shizuku.newProcess()`.
- Guard `Application.onCreate()` so Shizuku's remote `UserService` process never initializes UI/Compose singletons.
- Offline OCR MUST use bundled `com.google.mlkit:text-recognition-chinese:16.0.1` (NEVER `com.google.android.gms:play-services-*`, zero GMS dependency); default release ABI filter `arm64-v8a` with optional Gradle property `-PuniversalApk=true`.
- NEVER spoof system accessibility service names (e.g., `SelectToSpeakService`).
- NEVER embed personal device serials, PINs, Bark keys, or webhooks in APK assets, source code, or logs; redact secrets globally.
- NEVER wipe existing `enabled_accessibility_services`; NEVER disable an accessibility service the user manually enabled before the run.
- NEVER blindly tap uncalibrated WeChat coordinates; NEVER allow a 2nd PIN attempt on failure, and latch persistent cross-day circuit breaker on first PIN failure.
- Existing Python test suite (`compileall` + 49 `unittest` cases) MUST remain 100% green.

## Review Focus

1. **Hot-imported Python `rules.json` with hardcoded WeChat `ratio_tap` entries & `xpath` rules**: Importing `src/ui_auto/rules.json` directly must succeed, strip `com.tencent.mm`/`ratio_tap` steps with a user-visible warning (never blindly tapping them), and lazily evaluate `xpath` only when present — pinned in Task 2 tests.
2. **Corrupted/truncated local state files & secret leakage in diagnostic ZIP exports**: Truncated `daily_done.json` or config JSON must recover cleanly without crashing, and exported logs/ZIP bundles must redact PIN, Bark key, and webhooks — pinned in Task 3 tests.
3. **Accessibility service preservation & crash recovery + OEM `SecurityException` gesture fallback**: `AccessibilityGuard` must keep pre-existing services intact, leave manually pre-enabled service enabled, recover after an unclean crash (`pendingA11yCleanup`), and `DeviceController` must fall back to `dispatchGesture`/`GLOBAL_ACTION_BACK` when shell `input` fails with `SecurityException` — pinned in Task 5 tests.
4. **Cross-day PIN unlock circuit breaker**: A single PIN unlock failure must persist `pinCircuitBreakerTripped = true`, abort immediately with zero retry, and force subsequent runs to downgrade to `ABORT` until explicit user reset — pinned in Task 6 tests.
5. **WeChat Step 1 off-screen target chat, foldable aspect-ratio drift (> 8%), and Dual-WeChat OEM chooser interception**: Step 1 must scroll-rescan OCR and refuse blind Point 1 fallback when OCR reads other chat names (unless explicitly opted in), reject calibrated coordinates when screen aspect ratio drifts > 8%, and fail with a clear single-WeChat hint if a Dual-WeChat chooser intercepts `com.tencent.mm` — pinned in Task 7 tests.

---

## File Structure Map

- `.gitignore` (modify: add Android Gradle/build/keystore/local.properties exclusions)
- `android/` (new independent Gradle project)
  - `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `gradle/wrapper/*`
  - `app/build.gradle.kts`, `app/proguard-rules.pro`
  - `app/src/main/AndroidManifest.xml`, `app/src/main/res/xml/accessibility_service_config.xml`, `app/src/main/res/xml/file_paths.xml`
  - `app/src/main/aidl/io/github/lkyauto/lynkco/shizuku/IShellUserService.aidl`
  - `app/src/main/assets/rules_default.json`
  - `app/src/main/java/io/github/lkyauto/lynkco/`
    - `LynkCoApp.kt`, `AppContainer.kt`
    - `rules/`: `RulesModels.kt`, `RulesParser.kt`, `SelectorEngine.kt`, `RulesRepository.kt`
    - `state/`: `SecretMasker.kt`, `SecretCipher.kt`, `AppConfig.kt`, `EncryptedConfigStore.kt`, `DailyDoneStore.kt`, `RunArchiveStore.kt`
    - `notify/`: `NotificationModels.kt`, `LocalNotifier.kt`, `NotificationDispatcher.kt`
    - `shizuku/`: `ShellExecResult.kt`, `ShellUserService.kt`, `ShizukuBridge.kt`, `AccessibilityGuard.kt`
    - `a11y/`: `LynkCoAccessibilityService.kt`, `NodeTreeSnapshotter.kt`
    - `ocr/`: `OcrModels.kt`, `OcrEngine.kt`, `MlKitChineseOcrEngine.kt`, `WeChatOcrLocator.kt`
    - `calibration/`: `CalibrationModels.kt`, `CalibrationStore.kt`, `WeChatCalibrationSession.kt`, `CalibrationActionReceiver.kt`
    - `engine/`: `DeviceController.kt`, `UnlockController.kt`, `PopupInterceptor.kt`, `WeChatShareExecutor.kt`, `DailyWorkflowEngine.kt`
    - `scheduler/`: `DailyAlarmScheduler.kt`, `DailyAlarmReceiver.kt`, `BootRescheduleReceiver.kt`, `AutomationForegroundService.kt`
    - `ui/`: `MainActivity.kt`, `AppTheme.kt`, `MainViewModel.kt`, `OnboardingFlow.kt`, `DashboardScreen.kt`, `CalibrationScreen.kt`, `RunHistoryScreen.kt`, `SettingsScreen.kt`, `RulesEditorScreen.kt`
  - `app/src/test/java/io/github/lkyauto/lynkco/`: Mirroring JVM unit tests for every core module.

---

### Task 1: Android SDK Toolchain Setup, Gradle Scaffold & Sanitized Default Rules

**Files:**
- Modify: `.gitignore`
- Create: `android/settings.gradle.kts`
- Create: `android/build.gradle.kts`
- Create: `android/gradle.properties`
- Create: `android/gradle/wrapper/gradle-wrapper.properties` (+ wrapper jar/scripts)
- Create: `android/app/build.gradle.kts`
- Create: `android/app/proguard-rules.pro`
- Create: `android/app/src/main/AndroidManifest.xml`
- Create: `android/app/src/main/aidl/io/github/lkyauto/lynkco/shizuku/IShellUserService.aidl`
- Create: `android/app/src/main/res/xml/accessibility_service_config.xml`
- Create: `android/app/src/main/res/xml/file_paths.xml`
- Create: `android/app/src/main/res/values/strings.xml`
- Create: `android/app/src/main/assets/rules_default.json`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/DefaultRulesAssetTest.kt`

**Interfaces:**
- Consumes: `src/ui_auto/rules.json` (source of truth for Lynk & Co selectors, sanitized of personal device serial and WeChat `ratio_tap` entries).
- Produces:
  - Working Gradle build (`.\gradlew.bat testDebugUnitTest assembleDebug` in `android/`).
  - `IShellUserService.aidl` with methods: `void destroy()`, `String[] exec(String cmd, long timeoutMs)` (returns `[exitCode, stdout, stderr]`), `boolean captureScreenToPipe(in ParcelFileDescriptor writeEnd)`, `int[] getScreenSize()`.
  - `assets/rules_default.json` (`schema_version: 1`, `app_package: "com.lynkco.customer"`, zero personal serial, `steps.complete_share` contains only `tap_share_wechat_friend`).

- [ ] **Step 1: Provision local Android SDK (`platforms;android-35`, `build-tools;35.0.0`, `platform-tools`) and Gradle 8.11.1 wrapper**

Install Android Command-line Tools into `%LOCALAPPDATA%\Android\Sdk` using official Google repository download, accept SDK licenses non-interactively, install `platforms;android-35` and `build-tools;35.0.0`, and generate `android/local.properties` pointing `sdk.dir` to it. Add Android ignore rules (`android/.gradle/`, `android/**/build/`, `android/local.properties`, `*.jks`, `*.keystore`, `*.aab`) to root `.gitignore`.

- [ ] **Step 2: Create Gradle project config, Manifest, AIDL, XML resources, and sanitized `rules_default.json`**

Configure `android/app/build.gradle.kts` with:
- `namespace = "io.github.lkyauto.lynkco"`, `applicationId = "io.github.lkyauto.lynkco"`, `compileSdk = 35`, `minSdk = 29`, `targetSdk = 35`, `buildFeatures { compose = true; aidl = true; buildConfig = true }`.
- Default ABI filter `arm64-v8a` unless `-PuniversalApk=true`.
- Dependencies: Compose BOM `2024.12.01`, `material3`, `material-icons-extended`, `activity-compose`, `navigation-compose`, `lifecycle-runtime-compose`, `dev.rikka.shizuku:api:13.1.5`, `dev.rikka.shizuku:provider:13.1.5`, `com.google.mlkit:text-recognition-chinese:16.0.1`, `com.squareup.okhttp3:okhttp:4.12.0`, `org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3`, `org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0`; test dependencies: `junit:junit:4.13.2`, `com.squareup.okhttp3:mockwebserver:4.12.0`, `org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0`, `org.json:json:20240303`.
- Declare permissions in `AndroidManifest.xml`: `INTERNET`, `WAKE_LOCK`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `SCHEDULE_EXACT_ALARM`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`, and `<queries><package android:name="com.lynkco.customer"/><package android:name="com.tencent.mm"/><package android:name="moe.shizuku.privileged.api"/></queries>`, plus Shizuku `ShizukuProvider` and `FileProvider`.
- Create `assets/rules_default.json` by copying Lynk & Co `popup_exclude_markers`, `popup_dismiss_rules`, `pages`, and `steps` from `src/ui_auto/rules.json`, stripping personal device serial / `Pixel 9 Pro XL` from `description`, and removing all `com.tencent.mm` `ratio_tap` items from `steps.complete_share` (leaving only `tap_share_wechat_friend`).

- [ ] **Step 3: Write `DefaultRulesAssetTest.kt` verifying bundled asset sanitization and Gradle test runner**

```kotlin
class DefaultRulesAssetTest {
    @Test fun bundledDefaultRulesContainNoPersonalSerialOrWeChatRatios() {
        val text = File("src/main/assets/rules_default.json").readText(Charsets.UTF_8)
        assertFalse(Regex("\\b(?=[A-Z0-9]*\\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{14}\\b").containsMatchIn(text))
        assertFalse(text.contains("com.tencent.mm"))
        assertFalse(text.contains("ratio_tap"))
        assertTrue(text.contains("\"app_package\": \"com.lynkco.customer\""))
        assertTrue(text.contains("\"tap_share_wechat_friend\""))
    }
}
```

- [ ] **Step 4: Run Gradle unit test and verify AIDL + Kotlin compile cleanly**

Run (in `android/`): `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.DefaultRulesAssetTest"`
Expected: `BUILD SUCCESSFUL` with 1 passing test.

- [ ] **Step 5: Commit**

```powershell
git add .gitignore android/
git commit -m "chore(android): scaffold Gradle Kotlin Shizuku project and sanitized rules asset"
```

---

### Task 2: Rules Schema, Hot-Import Sanitizer & Selector Engine

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/rules/RulesModels.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/rules/RulesParser.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/rules/SelectorEngine.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/rules/RulesRepository.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/rules/RulesAndSelectorTest.kt`

**Interfaces:**
- Consumes: `assets/rules_default.json` format (compatible with `src/ui_auto/rules.json`).
- Produces:
  - `data class NodeBounds(val left: Int, val top: Int, val right: Int, val bottom: Int)` with `centerX`, `centerY`, `width`, `height`.
  - `data class UiNode(val resourceId: String, val text: String, val contentDesc: String, val className: String, val packageName: String, val clickable: Boolean, val enabled: Boolean, val bounds: NodeBounds, val children: List<UiNode> = emptyList())`
  - `data class SelectorRule(val name: String, val resourceId: String = "", val description: String = "", val text: String = "", val textRegex: String = "", val xpath: String = "", val clickableOnly: Boolean = false, val index: Int = 0, val requiredPackage: String = "", val waitBeforeSec: Double = 0.0, val waitAfterSec: Double = 0.0, val fallbackAction: String = "")`
  - `data class PopupRule(val selector: SelectorRule, val category: String, val enabled: Boolean, val allowedPackages: List<String>, val excludeIfPresent: List<SelectorRule>)`
  - `data class RulesDocument(val schemaVersion: Int, val description: String, val appPackage: String, val popupExcludeMarkers: List<SelectorRule>, val popupDismissRules: List<PopupRule>, val pages: Map<String, List<SelectorRule>>, val steps: Map<String, List<SelectorRule>>)`
  - `data class ParsedRulesResult(val document: RulesDocument, val warnings: List<String>)`
  - `object RulesParser { fun parse(jsonText: String): ParsedRulesResult }` — parses both `popup_dismiss_rules` and legacy `popups`; strips any rule where `requiredPackage == "com.tencent.mm"` or `fallbackAction == "ratio_tap"` and records a warning string; throws `IllegalArgumentException` on invalid JSON or missing root object.
  - `data class MatchedNode(val ruleName: String, val matchedBy: String, val node: UiNode)`
  - `object SelectorEngine`:
    - `fun findMatchingNodes(roots: List<UiNode>, rule: SelectorRule): List<MatchedNode>` (strict priority: `resource_id > description > text > text_regex > xpath` with lazy DOM + `javax.xml.xpath` only when `rule.xpath.isNotBlank()`)
    - `fun matchRule(roots: List<UiNode>, rule: SelectorRule): MatchedNode?`
    - `fun matchRules(roots: List<UiNode>, rules: List<SelectorRule>): List<MatchedNode>`
    - `fun extractForegroundPackage(roots: List<UiNode>): String` (ignores `com.android.systemui`, returns dominant package)
    - `fun extractCardFingerprint(roots: List<UiNode>, resourceId: String, bounds: NodeBounds): String` (mirrors Python `_extract_card_fingerprint`, skipping `"关注"` / `"已关注"`)
    - `fun extractPostTitle(roots: List<UiNode>): String` (picks the longest meaningful non-button `TextView` title on post page, 4–40 chars, ignoring UI chrome)
    - `fun serializeToXml(roots: List<UiNode>): String` (valid UIAutomator-compatible XML for failure dumps and lazy XPath)
  - `class RulesRepository(private val defaultLoader: () -> String, private val overrideFile: File)`: `load(): ParsedRulesResult`, `saveOverride(jsonText: String): ParsedRulesResult`, `resetToDefault()`, `hasOverride(): Boolean`.

- [ ] **Step 1: Write failing tests in `RulesAndSelectorTest.kt`**

Cover:
- `parseStripsPythonWeChatRatioTapAndEmitsWarning` (loads actual `src/ui_auto/rules.json` or equivalent fixture containing `com.tencent.mm` + `ratio_tap`, asserts parse succeeds, `steps["complete_share"]` retains `tap_share_wechat_friend` and drops all `wx_*` entries, `warnings.isNotEmpty()`).
- `selectorPriorityOrderAndClickableOnlyAndIndex` (`resource_id > description > text > text_regex`).
- `lazyXpathEvaluationMatchesWhenSpecified` (verifies `xpath = "//node[@text='立即签到']"` works via `javax.xml.xpath` without crashing on invalid XPath).
- `extractForegroundPackageIgnoresSystemUi`.
- `extractCardFingerprintAndPostTitle`.
- `rulesRepositoryHotOverrideAndReset`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.rules.RulesAndSelectorTest"`
Expected: FAIL (unresolved references).

- [ ] **Step 3: Implement `RulesModels.kt`, `RulesParser.kt`, `SelectorEngine.kt`, `RulesRepository.kt`**

Implement clean data models, JSON parser using `kotlinx.serialization.json.JsonObject` (for schema flexibility matching Python `load_rules()`), in-memory tree matching + lazy XML/XPath, and atomic file write for `RulesRepository`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.rules.RulesAndSelectorTest"`
Expected: PASS (all 6+ tests green).

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/rules/ android/app/src/test/java/io/github/lkyauto/lynkco/rules/
git commit -m "feat(android): implement rules schema sanitizer, hot-override repository, and selector engine"
```

---

### Task 3: Encrypted Config, Secret Redactor, Daily Idempotency Lock & Run Archiver

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/SecretMasker.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/SecretCipher.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/AppConfig.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/EncryptedConfigStore.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/DailyDoneStore.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/state/RunArchiveStore.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/state/StateAndSecurityTest.kt`

**Interfaces:**
- Consumes: none.
- Produces:
  - `object SecretMasker { fun register(secret: String?); fun clear(); fun redact(input: String): String }` (also redacts URLs with `api.day.app/<key>/` and `access_token=` / `key=` tokens).
  - `interface SecretCipher { fun encrypt(plain: String): String; fun decrypt(cipherText: String): String }` + `AndroidKeystoreCipher(alias: String = "lky_config_aes_gcm")` (AES/GCM/NoPadding with 12-byte IV prepended, Base64 encoded).
  - `enum class UnlockMode { ABORT, SWIPE, PIN }`, `enum class BouncerTrigger { SWIPE_UP, KEYCODE_ENTER }`, `enum class ShareMode { SMART_OCR_FIRST, OCR_ONLY, CALIBRATED_ONLY, SIGN_ONLY }`, `enum class BarkMethod { GET, POST }`.
  - `data class AppConfig(...)` with spec defaults:
    - `onboardingCompleted: Boolean = false`
    - `scheduleEnabled: Boolean = true`, `scheduleHour: Int = 6`, `scheduleMinute: Int = 30`, `retryOnceOnTransientError: Boolean = true`, `retryDelayMinutes: Int = 30`
    - `unlockMode: UnlockMode = UnlockMode.ABORT`, `unlockPin: String = ""`, `bouncerTrigger: BouncerTrigger = BouncerTrigger.SWIPE_UP`, `pressEnterAfterPin: Boolean = true`, `lockAfterRun: Boolean = true`, `pinCircuitBreakerTripped: Boolean = false`, `pinCircuitBreakerReason: String = ""`
    - `shareMode: ShareMode = ShareMode.SMART_OCR_FIRST`, `wechatTargetChat: String = "文件传输助手"`, `allowStep1CalibratedFallback: Boolean = false`
    - `stepTimeoutSec: Int = 15`, `maxPopupDismiss: Int = 5`, `maxFallbackRetries: Int = 2`, `notifyOnSkip: Boolean = false`
    - `barkKey: String = ""`, `barkGroup: String = "lynkco"`, `barkTtl: Int = 600`, `barkMethod: BarkMethod = BarkMethod.GET`, `barkIcon: String = ""`
    - `feishuWebhook: String = ""`, `dingtalkWebhook: String = ""`, `wecomWebhook: String = ""`
    - `pendingA11yCleanup: Boolean = false`, `a11yWasEnabledBeforeRun: Boolean = false`
  - `class EncryptedConfigStore(private val file: File, private val cipher: SecretCipher)`: `load(): AppConfig`, `save(config: AppConfig)`, `update(transform: (AppConfig) -> AppConfig): AppConfig` (encrypts `unlockPin`, `barkKey`, `feishuWebhook`, `dingtalkWebhook`, `wecomWebhook` on disk; registers loaded secrets into `SecretMasker`; recovers cleanly to defaults if JSON corrupted/truncated; atomic temp-file replace).
  - `class DailyDoneStore(private val file: File)`: `isDoneToday(today: LocalDate, requireShare: Boolean): DailyDoneCheck`, `recordSuccess(today: LocalDate, runId: String, signStatus: String, shareStatus: String)`, `clearToday()`.
  - `data class RunRecord(val runId: String, val startedAtIso: String, val status: String, val stateHistory: List<String>, val signStatus: String, val signDetail: String, val shareStatus: String, val shareDetail: String, val popupsDismissed: Int, val coPoints: String, val energy: String, val error: String, val logLines: List<String>, val screenshotFiles: List<String>, val xmlFiles: List<String>)`
  - `class RunArchiveStore(private val rootDir: File, private val maxRuns: Int = 20, private val maxDays: Int = 14)`: `createRunDir(runId: String): File`, `saveRecord(record: RunRecord)`, `listRecent(): List<RunRecord>`, `pruneOldRuns(nowMillis: Long)`, `exportDiagnosticZip(runId: String, outZip: File): File` (runs `SecretMasker.redact` over all text/JSON/XML entries before zipping).

- [ ] **Step 1: Write failing tests in `StateAndSecurityTest.kt`**

Cover:
- `encryptedConfigRoundTripHidesPlaintextSecretsOnDisk` (asserts raw file does not contain plaintext PIN/Bark key/webhooks, and reload restores exact values).
- `corruptedConfigAndDailyDoneFilesRecoverSafely` (writes truncated JSON `{ "date": "2026-`, verifies `load()` returns defaults and `isDoneToday()` returns `false` without throwing).
- `dailyDoneRespectsSignOnlyVsFullShareMode` (`SIGN_ONLY` accepts `signed`/`already_signed` with `shareStatus="skipped"`; full mode requires `shareStatus="shared"`).
- `diagnosticZipRedactsAllRegisteredSecretsAndPrunesOldRuns` (verifies exported ZIP text contains `***`, never raw PIN/Bark key/webhook, and retention prunes beyond 20 runs).

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.state.StateAndSecurityTest"`
Expected: FAIL.

- [ ] **Step 3: Implement `SecretMasker.kt`, `SecretCipher.kt`, `AppConfig.kt`, `EncryptedConfigStore.kt`, `DailyDoneStore.kt`, `RunArchiveStore.kt`**

Use atomic write (`write tmp -> rename/replace`) for config and daily state files; `AndroidKeystoreCipher` wraps `KeyStore.getInstance("AndroidKeyStore")` with `KeyGenParameterSpec` (`PURPOSE_ENCRYPT or PURPOSE_DECRYPT`, `BLOCK_MODE_GCM`, `ENCRYPTION_PADDING_NONE`, 256-bit key).

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.state.StateAndSecurityTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/state/ android/app/src/test/java/io/github/lkyauto/lynkco/state/
git commit -m "feat(android): add Keystore encrypted config, secret redactor, daily lock, and run archive"
```

---

### Task 4: Multi-Channel Notification Dispatcher

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/notify/NotificationModels.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/notify/LocalNotifier.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/notify/NotificationDispatcher.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/notify/NotificationDispatcherTest.kt`

**Interfaces:**
- Consumes: `AppConfig`, `BarkMethod`, `SecretMasker`.
- Produces:
  - `enum class NotifyPriority { NORMAL, HIGH_ALERT }`
  - `interface LocalNotificationSink { fun post(title: String, body: String, priority: NotifyPriority) }` + `AndroidLocalNotifier(context: Context)` (creates two channels: `lky_daily_result` default importance, `lky_critical_alert` high importance).
  - `data class ChannelDispatchResult(val channel: String, val sent: Boolean, val skipped: Boolean, val error: String = "")`
  - `class NotificationDispatcher(private val localSink: LocalNotificationSink, private val client: OkHttpClient = defaultDirectClient(), private val barkBaseUrl: String = "https://api.day.app")`:
    - `defaultDirectClient()` sets `proxy(Proxy.NO_PROXY)`, `connectTimeout(5s)`, `readTimeout(15s)` (parity with `src/lynkco/notify.py` `trust_env = False`).
    - `suspend fun dispatch(config: AppConfig, title: String, body: String, priority: NotifyPriority = NotifyPriority.NORMAL): Map<String, ChannelDispatchResult>`
    - `suspend fun testChannel(config: AppConfig, channel: String): ChannelDispatchResult`
    - Exact wire formats matching `src/lynkco/notify.py`: Bark GET `/<key>/<urlEncodedTitle>/<urlEncodedBody>?group=...&ttl=...` & POST JSON, Feishu `msg_type="post"`, DingTalk `msgtype="markdown"`, WeCom `msgtype="markdown"`.

- [ ] **Step 1: Write failing tests in `NotificationDispatcherTest.kt`**

Using OkHttp `MockWebServer`, verify:
- `barkGetModeEncodesTitleBodyAndIncludesGroupAndTtl`
- `barkPostModeSendsJsonPayload`
- `feishuDingtalkWecomSendExpectedJsonPayloads`
- `singleChannelFailureDoesNotBlockOtherChannelsAndMasksSecrets` (returns HTTP 500 on Bark while Feishu succeeds; error string never leaks raw Bark key; local notification still fires).

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.notify.NotificationDispatcherTest"`
Expected: FAIL.

- [ ] **Step 3: Implement `NotificationModels.kt`, `LocalNotifier.kt`, `NotificationDispatcher.kt`**

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.notify.NotificationDispatcherTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/notify/ android/app/src/test/java/io/github/lkyauto/lynkco/notify/
git commit -m "feat(android): implement local and multi-channel Bark/Feishu/DingTalk/WeCom notifier"
```

---

### Task 5: Shizuku `UserService`, `AccessibilityGuard`, `NodeTreeSnapshotter` & Dual-Backend `DeviceController`

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/shizuku/ShellExecResult.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/shizuku/ShellUserService.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/shizuku/ShizukuBridge.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/shizuku/AccessibilityGuard.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/a11y/LynkCoAccessibilityService.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/a11y/NodeTreeSnapshotter.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/DeviceController.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/shizuku/AccessibilityGuardAndDeviceTest.kt`

**Interfaces:**
- Consumes: `IShellUserService.aidl`, `UiNode`, `NodeBounds`, `SelectorEngine`, `EncryptedConfigStore`.
- Produces:
  - `interface PrivilegedShell { suspend fun exec(cmd: String, timeoutMs: Long = 10_000): ShellExecResult; suspend fun captureScreenPng(): ByteArray?; suspend fun getScreenSize(): Pair<Int, Int>; fun isShizukuAliveAndAuthorized(): Boolean }`
  - `data class ShizukuCapabilityProbe(val shizukuRunning: Boolean, val permissionGranted: Boolean, val canWriteSecureSettings: Boolean, val canInjectInput: Boolean, val manualA11yConnected: Boolean, val detail: String)`
  - `class ShellUserService : IShellUserService.Stub()` (runs in Shizuku UID 2000 process; `captureScreenToPipe` runs `screencap -p` and copies stdout directly into `ParcelFileDescriptor.AutoCloseOutputStream(writeEnd)` so PNG bytes stream cleanly without hitting the 1 MB Binder cap).
  - `class ShizukuBridge(private val context: Context) : PrivilegedShell` (`bindUserService`, `unbind`, `probeCapabilities()`).
  - `interface AccessibilityBackend { val isConnected: Boolean; fun dumpRoots(): List<UiNode>; suspend fun dispatchTap(x: Int, y: Int): Boolean; suspend fun dispatchSwipe(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Long): Boolean; fun performBack(): Boolean }`
  - `class AccessibilityGuard(private val shell: PrivilegedShell, private val a11y: AccessibilityBackend, private val configStore: EncryptedConfigStore, private val componentName: String)`:
    - `suspend fun acquire(): AccessibilitySession` (if `a11y.isConnected` already true -> `ownedByRun = false`; else runs `cmd appops set <pkg> ACCESS_RESTRICTED_SETTINGS allow`, appends `componentName` preserving existing services, sets `accessibility_enabled 1`, sets `pendingA11yCleanup = true`, polls up to 5s for connection).
    - `suspend fun release(session: AccessibilitySession)` (no-op if `!session.ownedByRun`; re-reads current `enabled_accessibility_services`, removes ONLY `componentName`, restores `accessibility_enabled 0` ONLY if remaining list is empty and `!a11yWasEnabledBeforeRun`; clears `pendingA11yCleanup`).
    - `suspend fun recoverPendingCleanupIfNeeded()` (called on app startup & boot if `pendingA11yCleanup == true`).
  - `data class LockStatus(val screenOn: Boolean?, val isLocked: Boolean, val reason: String)`
  - `class DeviceController(private val shell: PrivilegedShell, private val a11y: AccessibilityBackend, private val systemLockReader: () -> LockStatus? = { null })`:
    - `suspend fun checkLockStatus(): LockStatus` (parses `dumpsys power` `mWakefulness`, `dumpsys window policy` keyguard flags, `dumpsys trust` `deviceLocked=1`, plus Android `PowerManager`/`KeyguardManager` reader).
    - `suspend fun getForegroundPackage(roots: List<UiNode>? = null): String` (prefers XML roots when non-empty, falls back to `dumpsys activity activities` / `dumpsys window displays` `mCurrentFocus` / `topResumedActivity` — critical for WeChat where accessibility nodes are empty!).
    - `suspend fun getForegroundComponent(): String` (parses `pkg/activity` from `dumpsys window`/`activity` to detect Dual-WeChat OEM choosers).
    - `suspend fun dumpRoots(): List<UiNode>`, `suspend fun captureScreenPng(): ByteArray?`, `suspend fun windowSize(): Pair<Int, Int>`.
    - `suspend fun startApp(packageName: String)`, `suspend fun tap(x: Int, y: Int)`, `suspend fun swipe(x1: Int, y1: Int, x2: Int, y2: Int, durationMs: Int = 350)`, `suspend fun pressBack()` — if shell `input` fails with `SecurityException`/`INJECT_EVENTS` and `a11y.isConnected`, transparently falls back to `a11y.dispatchTap`/`dispatchSwipe`/`performBack` and records `usedGestureFallback = true`.
    - `suspend fun wakeScreen()`, `suspend fun sleepScreen()`, `suspend fun openPinBouncerByEnter()`, `suspend fun swipeUpToUnlock()`, `suspend fun inputPinKeyevents(pin: String, pressEnter: Boolean)`.

- [ ] **Step 1: Write failing tests in `AccessibilityGuardAndDeviceTest.kt`**

Cover:
- `acquirePreservesExistingServicesAndReleaseRemovesOnlyOurs` (existing `com.talkback/.Svc` stays intact before and after; `accessibility_enabled` stays `1`).
- `acquireDoesNotDisableUserManuallyEnabledServiceOnRelease` (`a11y.isConnected == true` initially -> zero `settings put` calls on acquire or release).
- `recoverPendingCleanupRestoresAfterSimulatedCrash` (`pendingA11yCleanup=true` on cold start strips only our component and clears flag).
- `deviceControllerFallsBackToAccessibilityGestureOnOemSecurityException` (shell `input tap` returns exitCode 1 with `SecurityException: Injecting input events requires INJECT_EVENTS` -> calls `a11y.dispatchTap(x, y)` and succeeds).
- `parseLockStatusAndForegroundPackageFromDumpsys` (parses `mWakefulness=Asleep`, `mShowingLockscreen=true`, `mCurrentFocus=Window{... u0 com.tencent.mm/...}`).

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.shizuku.AccessibilityGuardAndDeviceTest"`
Expected: FAIL.

- [ ] **Step 3: Implement `ShellExecResult.kt`, `ShellUserService.kt`, `ShizukuBridge.kt`, `AccessibilityGuard.kt`, `LynkCoAccessibilityService.kt`, `NodeTreeSnapshotter.kt`, `DeviceController.kt`**

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.shizuku.AccessibilityGuardAndDeviceTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/shizuku/ android/app/src/main/java/io/github/lkyauto/lynkco/a11y/ android/app/src/main/java/io/github/lkyauto/lynkco/engine/DeviceController.kt android/app/src/test/java/io/github/lkyauto/lynkco/shizuku/
git commit -m "feat(android): implement Shizuku UserService, AccessibilityGuard, and dual-backend DeviceController"
```

---

### Task 6: Multi-OEM Unlock Controller with Single-Attempt & Cross-Day Circuit Breaker

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/UnlockController.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/engine/UnlockControllerTest.kt`

**Interfaces:**
- Consumes: `DeviceController`, `AppConfig`, `EncryptedConfigStore`, `UnlockMode`, `BouncerTrigger`.
- Produces:
  - `open class DeviceLockedException(message: String) : RuntimeException(message)`
  - `class UnlockFailedException(message: String) : DeviceLockedException(message)`
  - `data class UnlockOutcome(val mode: UnlockMode, val attempted: Boolean, val unlockedByScript: Boolean, val detail: String)`
  - `class UnlockController(private val device: DeviceController, private val configStore: EncryptedConfigStore, private val delayFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) })`:
    - `suspend fun unlockIfNeeded(config: AppConfig): UnlockOutcome`:
      - Already unlocked -> `unlockedByScript = false`.
      - `ABORT` -> throws `DeviceLockedException`.
      - `PIN` with `config.pinCircuitBreakerTripped == true` -> throws `DeviceLockedException` explaining PIN circuit breaker is active and must be reset in app (ZERO keyevents injected!).
      - `PIN`: validates non-empty digits; executes `wakeScreen()` -> 800ms -> (`openPinBouncerByEnter()` or `swipeUpToUnlock()` per `bouncerTrigger`) -> 1000ms -> `inputPinKeyevents(pin, pressEnter = config.pressEnterAfterPin)` -> 1500ms -> re-check `checkLockStatus()`. If still locked: **immediately persists `pinCircuitBreakerTripped = true` + reason into `configStore`** and throws `UnlockFailedException`.
      - `SWIPE`: `wakeScreen()` -> 800ms -> `swipeUpToUnlock()` -> 1200ms -> re-check; throws `UnlockFailedException` if still locked (does not trip PIN breaker).
    - `suspend fun lockAfterRunIfNeeded(config: AppConfig, outcome: UnlockOutcome?): Boolean` (calls `device.sleepScreen()` ONLY when `config.lockAfterRun && outcome?.unlockedByScript == true`).
    - `fun resetPinCircuitBreaker()` (clears `pinCircuitBreakerTripped = false`, `pinCircuitBreakerReason = ""`).

- [ ] **Step 1: Write failing tests in `UnlockControllerTest.kt`**

Cover:
- `alreadyUnlockedSkipsUnlockAndDoesNotSleepAfterRun`
- `abortModeThrowsDeviceLockedWithoutTouchingScreen`
- `pinFailureTripsCrossDayCircuitBreakerAndNeverInjectsSecondAttempt` (verifies `inputPinKeyevents` called once on Run 1, `pinCircuitBreakerTripped == true` persisted, and Run 2 throws `DeviceLockedException` with 0 `inputPinKeyevents` calls until `resetPinCircuitBreaker()`).
- `pinRespectsSwipeUpBouncerAndNoEnterOptionForChineseOems`
- `sleepScreenOnlyCalledWhenUnlockedByScriptAndEnabled`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.UnlockControllerTest"`
Expected: FAIL.

- [ ] **Step 3: Implement `UnlockController.kt`**

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.UnlockControllerTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/engine/UnlockController.kt android/app/src/test/java/io/github/lkyauto/lynkco/engine/UnlockControllerTest.kt
git commit -m "feat(android): implement multi-OEM unlock controller with single-attempt and cross-day circuit breaker"
```

---

### Task 7: Dual-Engine WeChat Share Executor, Offline OCR Matcher & 4-Point Calibrator

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ocr/OcrModels.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ocr/OcrEngine.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ocr/MlKitChineseOcrEngine.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ocr/WeChatOcrLocator.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/calibration/CalibrationModels.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/calibration/CalibrationStore.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/calibration/WeChatCalibrationSession.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/calibration/CalibrationActionReceiver.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/WeChatShareExecutor.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/engine/WeChatDualEngineTest.kt`

**Interfaces:**
- Consumes: `DeviceController`, `AppConfig`, `ShareMode`, `NodeBounds`, `PrivilegedShell`.
- Produces:
  - `data class OcrLine(val text: String, val bounds: NodeBounds)`
  - `interface OcrEngine { suspend fun recognizePng(pngBytes: ByteArray): List<OcrLine> }` + `MlKitChineseOcrEngine` (wraps `TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())`, decodes `BitmapFactory.decodeByteArray`, zero GMS).
  - `enum class WeChatStep(val index: Int, val label: String) { SELECT_CHAT(1, "选择目标聊天"), CONFIRM_SEND(2, "确认发送按钮"), STAY_IN_WECHAT(3, "留在微信按钮"), OPEN_SHARED_CARD(4, "打开分享卡片") }`
  - `data class CalibrationPoint(val rx: Double, val ry: Double)`
  - `data class CalibrationProfile(val points: Map<Int, CalibrationPoint>, val calibratedWidth: Int, val calibratedHeight: Int, val updatedAtIso: String)`:
    - `fun isComplete(): Boolean` (all 4 steps 1..4 present with `0.0 <= rx, ry <= 1.0`).
    - `fun isAspectRatioCompatible(curWidth: Int, curHeight: Int, maxDrift: Double = 0.08): Boolean` (checks `abs(curRatio - calRatio) / calRatio <= maxDrift`).
    - `fun resolvePixel(step: WeChatStep, curWidth: Int, curHeight: Int): Pair<Int, Int>?`.
  - `class CalibrationStore(private val file: File)`: `load(): CalibrationProfile?`, `save(profile: CalibrationProfile)`, `clear()`.
  - `object WeChatOcrLocator`:
    - `fun findTargetChat(lines: List<OcrLine>, targetName: String, screenH: Int): OcrLine?` (ignores status bar `bounds.centerY < screenH * 0.08`; matches exact/contains `targetName`, plus truncated prefix match `>= 4` chars when `targetName.length >= 4`, e.g., `"文件传输"` in WeChat's horizontal recent-forward strip).
    - `fun findConfirmSendButton(lines: List<OcrLine>, screenW: Int, screenH: Int): OcrLine?` (exact `"发送"` excluding `"发送给"`/`"已发送"`, preferring `centerY >= screenH * 0.45` and rightmost).
    - `fun findStayInWeChatButton(lines: List<OcrLine>, screenH: Int): OcrLine?` (matches `"留在微信"`).
    - `fun isAlreadyInTargetChat(lines: List<OcrLine>, targetName: String, screenH: Int): Boolean` (matches `targetName` in top app bar `y in [0.04*H, 0.16*H]`).
    - `fun findSharedCard(lines: List<OcrLine>, postTitle: String, screenH: Int): OcrLine?` (within message area `y in [0.15*H, 0.86*H]`, prefers bottom-most line matching 4+ char substring of `postTitle`, else bottom-most line containing `"领克"`).
  - `data class WeChatShareOutcome(val ok: Boolean, val detail: String, val engineTrace: List<String>)`
  - `class WeChatShareExecutor(private val device: DeviceController, private val ocrEngine: OcrEngine, private val calibrationStore: CalibrationStore, private val delayFn: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) })`:
    - `suspend fun execute(config: AppConfig, postTitle: String, onStepFailureDump: suspend (String) -> Unit): WeChatShareOutcome`:
      - Waits for `com.tencent.mm`; if foreground component matches common OEM app-chooser/dual-app picker (`ChooserActivity`, `ResolverActivity`, `DualApp`, `Clone`, `miui.app.Resolver`, `oplus`, `vivo`, `huawei` twin resolver) for > 3s, aborts immediately with clear message: `"检测到微信双开/应用分身选择弹窗，首版暂不支持双开选择器"`.
      - Step 1 (`SMART_OCR_FIRST`): scans OCR; if not found, scrolls down recent chat list up to 2 times (`swipe(0.5, 0.78 -> 0.5, 0.30)`) and re-scans OCR; if STILL not found:
        - If OCR returned non-empty screen lines AND `!config.allowStep1CalibratedFallback`: **aborts safely** (anti-spam hard rule!).
        - Only falls back to calibrated Point 1 if `(ocrLines.isEmpty() || config.allowStep1CalibratedFallback)` AND `calibration.isAspectRatioCompatible(w, h)`.
      - Steps 2–4 (`SMART_OCR_FIRST`): OCR first -> safe fallback to valid calibrated point (aspect ratio drift ≤ 8%). Step 3 auto-advances if `isAlreadyInTargetChat` is true.
      - `OCR_ONLY`: never touches calibration.
      - `CALIBRATED_ONLY`: requires complete + aspect-ratio-compatible calibration, fails fast otherwise.
      - After tapping Step 4 card, sleeps 4000ms and switches back to `com.lynkco.customer`.
  - `class WeChatCalibrationSession(private val context: Context, private val shell: PrivilegedShell, private val capturesDir: File)` + `CalibrationActionReceiver` (posts ongoing notification with `"截取步骤 X/4"` action button; on tap runs `shell.captureScreenPng()`, saves `step_X.png`, vibrates lightly, advances notification to next step without leaving WeChat Share SDK stack).

- [ ] **Step 1: Write failing tests in `WeChatDualEngineTest.kt`**

Cover:
- `smartModeCompletesAllFourStepsViaOcrIncludingTitleMatchedCard`
- `smartModeStep1ScrollsAndAbortsSafelyWhenTargetNotFoundAndOcrReadable` (verifies zero blind taps on Point 1 when OCR sees other chats like `"老板"` and `allowStep1CalibratedFallback=false`).
- `smartModeStep1FallsBackOnlyWhenOcrEmptyOrUserExplicitlyOptedIn`
- `smartModeSteps2To4FallbackToValidCalibrationWhenOcrMisses`
- `aspectRatioDriftOver8PercentDisablesCalibrationFallback` (calibrated on 1080x2400 unfolded/bar vs running on 1800x2200 foldable -> refuses stale calibration safely).
- `dualWeChatChooserDialogTriggersClearSingleWeChatError`
- `calibratedOnlyModeFailsFastWhenUncalibrated`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.WeChatDualEngineTest"`
Expected: FAIL.

- [ ] **Step 3: Implement OCR, Calibration, and `WeChatShareExecutor.kt`**

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.WeChatDualEngineTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/ocr/ android/app/src/main/java/io/github/lkyauto/lynkco/calibration/ android/app/src/main/java/io/github/lkyauto/lynkco/engine/WeChatShareExecutor.kt android/app/src/test/java/io/github/lkyauto/lynkco/engine/WeChatDualEngineTest.kt
git commit -m "feat(android): implement dual-engine WeChat share executor with offline OCR and 4-point calibrator"
```

---

### Task 8: Fault-Tolerant Daily Workflow Engine, Exact Alarm Scheduler & Foreground Service

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/PopupInterceptor.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/engine/DailyWorkflowEngine.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/DailyAlarmScheduler.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/DailyAlarmReceiver.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/BootRescheduleReceiver.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/AutomationForegroundService.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/engine/DailyWorkflowEngineTest.kt`

**Interfaces:**
- Consumes: `DeviceController`, `AccessibilityGuard`, `UnlockController`, `RulesRepository`, `SelectorEngine`, `WeChatShareExecutor`, `EncryptedConfigStore`, `DailyDoneStore`, `RunArchiveStore`, `NotificationDispatcher`.
- Produces:
  - `class PopupInterceptor(private val device: DeviceController, private val rulesDoc: RulesDocument, private val maxDismiss: Int, private val delayFn: suspend (Long) -> Unit)`: `intercept(runDir: File, stage: String, currentRoots: List<UiNode>? = null): Int`, `dumpUnknownBlocker(runDir: File, stage: String, stepName: String)`.
  - `data class WorkflowRunOptions(val forceRun: Boolean = false, val signOnlyOverride: Boolean = false, val sendNotifications: Boolean = true, val triggeredByAlarm: Boolean = false)`
  - `class DailyWorkflowEngine(...)`:
    - `suspend fun run(options: WorkflowRunOptions = WorkflowRunOptions()): RunRecord`:
      - State sequence: `INIT -> PRECHECK -> UNLOCK_CHECK -> ENABLE_A11Y -> LAUNCH_APP -> CLEAR_POPUPS -> DAILY_SIGN -> POST_SHARE -> METRICS_AND_ARCHIVE -> DISABLE_A11Y -> SLEEP_LOCK -> NOTIFY`.
      - `PRECHECK`: checks `DailyDoneStore` (fast-skip without touching Shizuku or screen when `!forceRun` and already done today, optionally sending skip notice if `config.notifyOnSkip`); checks `Shizuku.isShizukuAliveAndAuthorized()` (sends high-priority offline alert if dead).
      - `DAILY_SIGN`: handles sign guide overlay (`^sign_guide_i_know_btn`), `already_signed_markers` double-check (1.2s recheck parity with `workflow.py`), `do_sign`, `sign_success_markers`.
      - `POST_SHARE`: skips if `signOnlyOverride || config.shareMode == ShareMode.SIGN_ONLY`; else leaves sign page, opens explore feed, extracts card fingerprint, retries next scrolled post card when `open_share` not found, extracts `postTitle` before clicking share, taps `tap_share_wechat_friend`, delegates WeChat steps to `WeChatShareExecutor`.
      - `finally`: GUARANTEES `a11yGuard.release(session)`, `unlockController.lockAfterRunIfNeeded(...)`, `dailyDoneStore.recordSuccess(...)` (on success), `runArchiveStore.saveRecord(...)` & `pruneOldRuns()`, and `notificationDispatcher.dispatch(...)`.
  - `class DailyAlarmScheduler(private val context: Context)`:
    - `fun scheduleNextDaily(config: AppConfig, nowMillis: Long = System.currentTimeMillis()): Long?` (uses `AlarmManager.setAlarmClock` when enabled).
    - `fun scheduleTransientRetry(config: AppConfig, nowMillis: Long = System.currentTimeMillis()): Long` (`+retryDelayMinutes`, distinct request code).
    - `fun cancelAll()`.
    - Pure helper `computeNextTriggerMillis(hour: Int, minute: Int, now: ZonedDateTime): Long` (unit tested!).
  - `AutomationForegroundService` (`foregroundServiceType="specialUse"`, 5-minute guarded `PARTIAL_WAKE_LOCK`, re-arms next day's alarm immediately on start, triggers single transient retry only on non-unlock/non-shizuku-offline failures when `triggeredByAlarm && retryOnceOnTransientError`).
  - `BootRescheduleReceiver`: handles `BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED`, re-arms daily alarm and runs `a11yGuard.recoverPendingCleanupIfNeeded()`.

- [ ] **Step 1: Write failing tests in `DailyWorkflowEngineTest.kt`**

Cover:
- `alreadyDoneTodaySkipsWithoutTouchingShizukuOrUnlock`
- `shizukuOfflineSendsHighPriorityAlertWithoutWakingScreen`
- `fullSignAndShareWorkflowDismissesPopupAndSignGuideAndRecordsDailyDoneAndReleasesA11y`
- `unshareableFirstPostCardAutoScrollsToSecondDistinctCard`
- `failureMidRunArchivesXmlAndPngAndStillReleasesA11yAndSleepsIfUnlockedByScript`
- `computeNextTriggerMillisSchedulesTodayOrTomorrowCorrectly`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.DailyWorkflowEngineTest"`
Expected: FAIL.

- [ ] **Step 3: Implement `PopupInterceptor.kt`, `DailyWorkflowEngine.kt`, and `scheduler/` classes**

- [ ] **Step 4: Run tests to verify they pass**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.engine.DailyWorkflowEngineTest"`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add android/app/src/main/java/io/github/lkyauto/lynkco/engine/PopupInterceptor.kt android/app/src/main/java/io/github/lkyauto/lynkco/engine/DailyWorkflowEngine.kt android/app/src/main/java/io/github/lkyauto/lynkco/scheduler/ android/app/src/test/java/io/github/lkyauto/lynkco/engine/DailyWorkflowEngineTest.kt
git commit -m "feat(android): implement daily workflow state machine, popup interceptor, and exact alarm foreground runner"
```

---

### Task 9: Material 3 Compose UI (Zero-PC Onboarding, Dashboard, 4-Point Calibration, Logs/Export, Settings/Rules) & Full Build Verification

**Files:**
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/LynkCoApp.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/AppContainer.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/AppTheme.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/MainViewModel.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/MainActivity.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/OnboardingFlow.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/DashboardScreen.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/CalibrationScreen.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/RunHistoryScreen.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/SettingsScreen.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/RulesEditorScreen.kt`
- Test: `android/app/src/test/java/io/github/lkyauto/lynkco/ui/OemGuideHelperTest.kt`

**Interfaces:**
- Consumes: All modules from Tasks 2–8 via `AppContainer`.
- Produces:
  - `LynkCoApp : Application()`: checks `Application.getProcessName()` to **skip all UI/container setup** inside Shizuku's `:shizuku` remote process; initializes `AppContainer` in main process and launches background `recoverPendingCleanupIfNeeded()`.
  - `OemGuideHelper.guideForManufacturer(manufacturer: String)` returning tailored Chinese setup tips for Xiaomi/Redmi, OPPO/OnePlus/Realme, vivo/iQOO, Huawei/Honor, Samsung, and Google Pixel/AOSP.
  - 4-step `OnboardingFlow`:
    1. Shizuku status badge + open/install button + request permission + live `probeCapabilities()` self-test (shows Full Shizuku vs Manual A11y Fallback guidance + post-reboot activation tip).
    2. Notifications permission (`POST_NOTIFICATIONS`), exact alarm permission (`canScheduleExactAlarms()`), ignore battery optimizations (`isIgnoringBatteryOptimizations()`), plus OEM autostart checklist.
    3. Schedule time picker, unlock mode (`ABORT` default / `SWIPE` / `PIN` with bouncer & enter options + 5s live unlock test), WeChat share mode (`SMART_OCR_FIRST` default / `OCR_ONLY` / `CALIBRATED_ONLY` / `SIGN_ONLY`, target chat name, quick link to 4-point calibration), optional Bark/Feishu/DingTalk/WeCom setup with test buttons.
    4. One-tap live dry/full test run showing live stage progress -> finish onboarding.
  - `DashboardScreen`: PIN circuit breaker alert banner (with one-tap reset), today's sign & share badges, Shizuku status pill, next scheduled run time, quick buttons ("立即执行", "强制重跑", "仅签到", "微信 4 点标定"), recent run cards.
  - `CalibrationScreen`: Start notification-guided 4-step capture session OR pick gallery screenshot per step + interactive touch crosshair over screenshot showing `(rx, ry)` + saved aspect-ratio compatibility badge + clear calibration button.
  - `RunHistoryScreen`: List of recent runs, detail modal showing state trace, Co points/energy, error text, thumbnails of failure screenshots, and "导出脱敏诊断包 (ZIP)" via `FileProvider` `ACTION_SEND`.
  - `SettingsScreen` & `RulesEditorScreen`: Edit all settings, re-open onboarding guide, test notifications, paste/import `rules.json` (showing parser warnings if WeChat `ratio_tap` was stripped), reset to bundled default rules.

- [ ] **Step 1: Write failing unit test `OemGuideHelperTest.kt` for OEM manufacturer routing and process guard**

Cover Xiaomi/Redmi, OPPO/OnePlus, vivo/iQOO, Huawei/Honor, Samsung, Pixel/unknown manufacturer tips and `isMainProcess(pkg, processName)`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat testDebugUnitTest --tests "io.github.lkyauto.lynkco.ui.OemGuideHelperTest"`
Expected: FAIL.

- [ ] **Step 3: Implement `LynkCoApp.kt`, `AppContainer.kt`, `MainActivity.kt`, `MainViewModel.kt`, and all Compose screens**

Ensure all strings are clean, user-friendly Chinese copy with zero personal data; PIN fields use `PasswordVisualTransformation`; navigation uses bottom bar (主页 / 记录 / 标定 / 设置) with automatic first-launch route to `OnboardingFlow`.

- [ ] **Step 4: Run full Android unit test suite and assemble debug + release APKs**

Run (in `android/`):
```powershell
.\gradlew.bat testDebugUnitTest assembleDebug assembleRelease
```
Expected:
- `BUILD SUCCESSFUL`
- All JVM unit tests pass (Tasks 1–9).
- `android/app/build/outputs/apk/debug/app-debug.apk` exists and is ~10–20 MB (`arm64-v8a` with bundled Chinese OCR).
- Verify APK contains zero Google Play Services ML Kit artifacts and zero personal serial strings.

- [ ] **Step 5: Run existing Python regression suite to confirm zero breakage**

Run (in repo root `<repo-root>`):
```powershell
.\.venv\Scripts\python.exe -m compileall -q src tests; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; .\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v
```
Expected: All 49 existing Python tests PASS.

- [ ] **Step 6: Commit**

```powershell
git add android/
git commit -m "feat(android): add Material 3 onboarding wizard, dashboard, 4-point calibrator, and verify APK build"
```
