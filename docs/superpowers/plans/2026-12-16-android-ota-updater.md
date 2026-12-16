# Android Online OTA Updater & Multi-Mirror Release CI Implementation Plan

> **For agentic workers:** Execute task-by-task using TDD (`RED -> GREEN`), keeping `ios/` and `.github/workflows/sync-ios-mirrors.yml` untouched.

**Goal:** Implement full-APK in-app OTA updates (multi-mirror manifest check, streaming multi-mirror APK download, byte-size + SHA-256 + signing-cert verification, FileProvider installer), initialize a permanent Release Keystore + GitHub Secrets, and add the automated Android Release CI workflow.

**Spec:** `docs/superpowers/specs/2026-12-16-android-ota-updater-design.md`

**Tech Stack:** Kotlin (JVM 17), Android SDK 29–35, Compose Material 3, OkHttp 4.12, kotlinx.serialization 1.7.3, JUnit 4 + MockWebServer, Python 3 stdlib scripts (`unittest`), GitHub Actions + `gh` CLI + JDK `keytool`.

---

### Task 1: Permanent Release Keystore & GitHub Actions Secrets
- Generate 2048-bit RSA Release Keystore (`C:\Users\21517\.android\lynkco-release.jks`, alias `lynkco-release`, 10000 days) outside repository.
- Record public certificate SHA-256 fingerprint (for verification & manifest baseline).
- Append `RELEASE_STORE_FILE`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD` to Git-ignored `android/local.properties` without disturbing `sdk.dir`.
- Push `RELEASE_KEYSTORE_BASE64`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD` via `gh secret set` (stdin, never echoed).
- Verify `git status --short` shows zero leaked secret files.

### Task 2: OTA Domain Models, Mirror Registry, Policy & Streaming Client (`io.github.lkyauto.lynkco.ota/`)
**Files:**
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/state/AppConfig.kt` (`lastOtaCheckAtMillis`, `dismissedOtaVersionCode`)
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ota/OtaManifest.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ota/OtaUpdateClient.kt`
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ota/ApkInstaller.kt`
- Create: `android/app/src/test/java/io/github/lkyauto/lynkco/ota/OtaUpdaterTest.kt`
**TDD checks:**
- `OtaUpdatePolicy` versionCode comparison, `minSdk` compatibility check, 24h auto-check throttle, dismissed version behavior.
- `OtaUpdateClient.fetchManifest`: falls back from failing/HTML mirror #1 to valid mirror #2; rejects non-HTTPS in prod mode; validates schema & 64-hex SHA-256.
- `OtaUpdateClient.downloadVerifiedApk`: falls back when mirror #1 returns HTTP 500 or HTML login page or SHA-256 mismatch, succeeds on mirror #2, reports progress, leaves zero `.part` files, and reuses already-verified cached APK without re-downloading.
- `ApkInstaller.compareSigningCertificates`: returns `MATCHED` vs `SIGNATURE_MISMATCH` accurately.

### Task 3: Permissions, FileProvider, AppContainer, ViewModel & Compose UI
**Files:**
- Modify: `android/app/src/main/AndroidManifest.xml` (`REQUEST_INSTALL_PACKAGES`)
- Modify: `android/app/src/main/res/xml/file_paths.xml` (`cache-path name="ota_apks" path="ota/"`)
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/AppContainer.kt` (`otaUpdateClient`, `otaCacheDir`)
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/LynkCoApp.kt` (startup cleanup of stale `cacheDir/ota/` files)
- Create: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/OtaUpdateDialog.kt`
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/MainViewModel.kt` (`OtaUiState`, auto/manual check, dismiss, download/cancel/verify)
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/DashboardScreen.kt` (update card when newer non-dismissed version found)
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/SettingsScreen.kt` (current version + check-update button)
- Modify: `android/app/src/main/java/io/github/lkyauto/lynkco/ui/MainActivity.kt` (wire `OtaUpdateDialog`, install launcher & unknown-sources settings intent)

### Task 4: CI Release Helper Scripts, Initial Manifest & GitHub Actions Workflow
**Files:**
- Create: `scripts/android/generate_ota_manifest.py`
- Create: `scripts/android/publish_cnb_release.py`
- Create: `tests/test_ota_scripts.py` (offline unittest with mocked HTTP for CNB 3-step upload, anonymous probe filtering, manifest generation)
- Create: `android/update-manifest.json` (initial baseline for `v1.0.4`, schemaVersion 1)
- Create: `.github/workflows/release-android.yml`

### Task 5: Full Verification & Independent Final Review
- Run Android: `cd android; .\gradlew.bat testDebugUnitTest assembleDebug assembleRelease`
- Verify signed Release APK (`android/app/build/outputs/apk/release/app-release.apk`) via `keytool -printcert -jarfile` matches our Release Keystore fingerprint!
- Run Python: `.\.venv\Scripts\python.exe -m compileall -q src scripts tests` + `unittest discover -s tests -p "test_*.py" -v`
- Run iOS: `node ios/scripts/build.mjs --check` + `node --test ios/tests/*.test.mjs`
- Dispatch independent fresh final reviewer on the OTA diff; run ONE TDD fix pass for any Critical/Important findings; commit cleanly without `git push`.
