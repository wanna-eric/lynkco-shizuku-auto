import assert from "node:assert/strict";
import test from "node:test";

import { extractCapturedCredentials } from "../src/core/capture.js";
import { buildGeetestMobileHtml } from "../src/core/client.js";
import { runProxyCaptureMain } from "../src/hosts/proxy_capture.js";
import { STORE_KEYS } from "../src/hosts/proxy_env.js";
import { runProxyTaskMain } from "../src/hosts/proxy_task.js";
import {
  KEYCHAIN_CONFIG_KEY,
  KEYCHAIN_STATE_KEY,
  createScriptableSleep,
  mergeImportedScriptableConfig,
  parseShortcutParam,
  runScriptableMain,
} from "../src/hosts/scriptable_app.js";

function createSurgeMockGlobal(extra = {}) {
  const store = new Map();
  const notifications = [];
  let doneValue = null;
  const g = {
    $persistentStore: {
      read: (k) => (store.has(k) ? store.get(k) : null),
      write: (v, k) => {
        store.set(k, String(v));
        return true;
      },
    },
    $notification: {
      post: (t, s, b) => notifications.push({ t, s, b }),
    },
    $httpClient: {
      get: (opts, cb) => cb(null, { status: 200, headers: {} }, JSON.stringify({ code: "success", data: {} })),
      post: (opts, cb) => cb(null, { status: 200, headers: {} }, JSON.stringify({ code: "success", data: {} })),
    },
    $done: (val) => {
      doneValue = val;
      return val;
    },
    ...extra,
  };
  return { g, store, notifications, getDone: () => doneValue };
}

test("MITM capture extracts refreshToken/deviceId/appKey and deduplicates notifications without leaking secrets", () => {
  const sampleRt = "bearerRT-CAPTURED-99887766";
  const sampleAt = "bearerAT-CAPTURED-11223344";
  const extracted = extractCapturedCredentials({
    url: "https://app-services.lynkco.com.cn/auth/login/mobileCodeLogin?deviceId=dev-iphone-01",
    requestHeaders: { "X-Ca-Key": "203999999" },
    responseBody: JSON.stringify({
      code: "success",
      data: {
        centerTokenDto: {
          token: sampleAt,
          refreshToken: sampleRt,
          expireAt: 1800000000000,
          refreshExpireAt: 1802592000000,
        },
      },
    }),
  });
  assert.equal(extracted.matched, true);
  assert.equal(extracted.hasRefreshToken, true);
  assert.equal(extracted.fields.refreshToken, sampleRt);
  assert.equal(extracted.fields.deviceId, "dev-iphone-01");
  assert.equal(extracted.fields.nativeAppKey, "203999999");
  assert.ok(!extracted.summary.includes(sampleRt));
  assert.ok(!extracted.summary.includes(sampleAt));

  const mock = createSurgeMockGlobal({
    $request: {
      url: "https://app-services.lynkco.com.cn/auth/login/mobileCodeLogin?deviceId=dev-iphone-01",
      headers: { "X-Ca-Key": "203999999" },
    },
    $response: {
      body: JSON.stringify({
        code: "success",
        data: { centerTokenDto: { token: sampleAt, refreshToken: sampleRt } },
      }),
    },
  });

  runProxyCaptureMain(mock.g);
  assert.equal(mock.notifications.length, 1);
  assert.ok(!mock.notifications[0].b.includes(sampleRt));
  assert.equal(mock.store.get(STORE_KEYS.DEVICE_ID), "dev-iphone-01");
  assert.equal(mock.store.get(STORE_KEYS.REFRESH_TOKEN), sampleRt);

  // 重复捕获同一组凭据时不应重复弹窗刷屏
  runProxyCaptureMain(mock.g);
  assert.equal(mock.notifications.length, 1);
});

test("proxy_task built-in web console serves HTML, saves config safely, and supports Quantumult X echo format", async () => {
  // 1) Shadowrocket / Surge 家族内置控制台 HTML
  const htmlMock = createSurgeMockGlobal({
    $request: { method: "GET", url: "http://lynkco.auto/" },
  });
  await runProxyTaskMain(htmlMock.g);
  const doneHtml = htmlMock.getDone();
  assert.equal(doneHtml.response.status, 200);
  assert.ok(doneHtml.response.body.includes("领克自动签到 · iOS 控制台"));

  // 2) 保存配置时，敏感框留空不得覆盖已有密文
  htmlMock.store.set(STORE_KEYS.BARK_KEY, "existing_bark_key_123");
  htmlMock.g.$request = {
    method: "POST",
    url: "http://lynkco.auto/api/config",
    body: JSON.stringify({
      barkKey: "",
      barkGroup: "mygroup",
      doShare: false,
    }),
  };
  await runProxyTaskMain(htmlMock.g);
  assert.equal(htmlMock.store.get(STORE_KEYS.BARK_KEY), "existing_bark_key_123");
  assert.equal(htmlMock.store.get(STORE_KEYS.BARK_GROUP), "mygroup");
  assert.equal(htmlMock.store.get(STORE_KEYS.DO_SHARE), "false");

  // 3) Quantumult X 宿主适配（$task + $prefs + HTTP/1.1 200 OK 格式）
  const qxStore = new Map();
  let qxDone = null;
  const qxGlobal = {
    $prefs: {
      valueForKey: (k) => (qxStore.has(k) ? qxStore.get(k) : null),
      setValueForKey: (v, k) => {
        qxStore.set(k, String(v));
        return true;
      },
    },
    $task: {
      fetch: async () => ({ statusCode: 200, headers: {}, body: "{}" }),
    },
    $notify: () => {},
    $request: { method: "GET", url: "http://lynkco.auto/dryrun" },
    $done: (val) => {
      qxDone = val;
      return val;
    },
  };
  await runProxyTaskMain(qxGlobal);
  assert.equal(qxDone.status, "HTTP/1.1 200 OK");
  const dryBody = JSON.parse(qxDone.body);
  assert.equal(dryBody.mode, "dry_run");
  assert.equal(dryBody.networkCalls, 0);
});

test("Scriptable host supports Widget rendering, Shortcuts headless mode, and Geetest WebView HTML", async () => {
  assert.deepEqual(parseShortcutParam("force"), { mode: "auto", force: true });
  assert.deepEqual(parseShortcutParam('{"mode":"status"}'), {
    mode: "status",
    force: false,
    doShare: undefined,
    doNotify: undefined,
  });

  const kcMap = new Map();
  let shortcutOutput = null;
  let completed = false;
  let widgetAttached = null;

  class FakeWidget {
    constructor() {
      this.texts = [];
    }
    setPadding() {}
    addText(t) {
      const node = { text: t };
      this.texts.push(node);
      return node;
    }
    addSpacer() {}
  }

  const baseScriptable = {
    Keychain: {
      contains: (k) => kcMap.has(k),
      get: (k) => kcMap.get(k),
      set: (k, v) => kcMap.set(k, v),
    },
    ListWidget: FakeWidget,
    LinearGradient: class {},
    Color: class {
      constructor(hex) {
        this.hex = hex;
      }
    },
    Font: {
      boldSystemFont: (n) => n,
      semiboldSystemFont: (n) => n,
      mediumSystemFont: (n) => n,
      systemFont: (n) => n,
    },
    Script: {
      setWidget: (w) => {
        widgetAttached = w;
      },
      setShortcutOutput: (o) => {
        shortcutOutput = o;
      },
      complete: () => {
        completed = true;
      },
    },
  };

  // 1) 桌面小组件模式
  await runScriptableMain({ ...baseScriptable, config: { runsInWidget: true }, args: {} });
  assert.ok(widgetAttached);
  assert.ok(widgetAttached.texts.some((x) => x.text.includes("领克自动签到")));
  assert.equal(completed, true);

  // 2) 快捷指令 dryrun 无头模式（零网络）
  completed = false;
  kcMap.set(
    KEYCHAIN_CONFIG_KEY,
    JSON.stringify({ nativeAppKey: "203999999", nativeAppSecret: "SyntheticSecret32Chars1234567890" })
  );
  await runScriptableMain({
    ...baseScriptable,
    config: { runsInWidget: false, runsWithSiri: true },
    args: { shortcutParameter: "dryrun" },
  });
  assert.equal(completed, true);
  assert.equal(shortcutOutput.mode, "dry_run");
  assert.equal(shortcutOutput.networkCalls, 0);
  assert.equal(shortcutOutput.secrets.NATIVE_APP_KEY.configured, true);

  // 3) 内置极验滑块 HTML（验证自定义 scheme 回传桥）
  const html = buildGeetestMobileHtml({
    apiServer: "https://captcha4.geely.com",
    captchaId: "cap_test_123",
    scene: "mobileLoginSendsms",
  });
  assert.ok(html.includes("https://captcha4.geely.com/www/gt4.js"));
  assert.ok(html.includes("cap_test_123"));
  assert.ok(html.includes("window.__GEETEST_RESULT__"));
  assert.ok(html.includes("lynkco-geetest://done?data="));
});

test("Shadowrocket migration export feeds Scriptable clipboard import and Timer.schedule sleep works without setTimeout", async () => {
  // 1) 代理控制台 POST /api/export-migration 优先导出运行态最新轮换出的 refreshToken
  const migMock = createSurgeMockGlobal({
    $request: { method: "POST", url: "http://lynkco.auto/api/export-migration" },
  });
  migMock.store.set(
    STORE_KEYS.APP_SECRETS,
    JSON.stringify({ nativeAppKey: "203999999", nativeAppSecret: "SyntheticSecret32Chars1234567890" })
  );
  migMock.store.set(STORE_KEYS.REFRESH_TOKEN, "bearerOLD-MANUAL-RT");
  migMock.store.set(STORE_KEYS.DEVICE_ID, "dev-old-01");
  migMock.store.set(STORE_KEYS.BARK_KEY, "bark_mig_key");
  migMock.store.set(
    STORE_KEYS.STATE,
    JSON.stringify({
      schemaVersion: 1,
      user: {
        refreshToken: "bearerNEW-ROLLED-RT",
        deviceId: "dev-rolled-02",
        token: "bearerAT-01",
      },
      meta: {
        lastConfigRefreshTokenHash: "",
      },
    })
  );
  // 模拟手工配置未变更：先让 resolveCredentials 识别为 state 优先（用实际 sha256 或仅检查已写入字段）
  migMock.store.set(STORE_KEYS.REFRESH_TOKEN, "");
  await runProxyTaskMain(migMock.g);
  const res = migMock.getDone();
  assert.equal(res.response.status, 200);
  assert.equal(res.response.headers["Cache-Control"], "no-store");
  const exported = JSON.parse(res.response.body);
  assert.equal(exported.refreshToken, "bearerNEW-ROLLED-RT");
  assert.equal(exported.deviceId, "dev-rolled-02");
  assert.equal(exported.barkKey, "bark_mig_key");

  // 2) Scriptable 导入合并逻辑兼容对象 appSecrets 且保留既有非空字段
  const merged = mergeImportedScriptableConfig(
    { feishuWebhook: "https://existing.feishu.invalid/hook" },
    { ...exported, feishuWebhook: "", appSecrets: { nativeAppKey: "203999999", nativeAppSecret: "SyntheticSecret32Chars1234567890" } }
  );
  assert.equal(merged.config.refreshToken, "bearerNEW-ROLLED-RT");
  assert.equal(merged.config.deviceId, "dev-rolled-02");
  assert.equal(merged.config.barkKey, "bark_mig_key");
  assert.equal(merged.config.feishuWebhook, "https://existing.feishu.invalid/hook");
  assert.equal(typeof merged.config.appSecrets, "string");
  assert.ok(merged.updatedLabels.includes("RefreshToken"));

  // 3) Scriptable sleep 优先调用 Timer.schedule（无 setTimeout）
  const scheduled = [];
  const sleep = createScriptableSleep({
    Timer: {
      schedule: (ms, repeats, cb) => {
        scheduled.push({ ms, repeats });
        cb();
      },
    },
  });
  await sleep(150);
  assert.deepEqual(scheduled, [{ ms: 150, repeats: false }]);
});

test("clear-all-secrets removes all Keychain and proxy stored secrets and credentials", async () => {
  // 1) Scriptable 彻底删除 Keychain 中的密钥与运行态
  const kcMap = new Map();
  const removedKeys = [];
  kcMap.set(
    KEYCHAIN_CONFIG_KEY,
    JSON.stringify({
      appSecrets: JSON.stringify({ nativeAppKey: "203999999", nativeAppSecret: "SyntheticSecret32Chars1234567890" }),
      refreshToken: "bearerRT-TO-WIPE",
      deviceId: "dev-wipe-01",
      barkKey: "bark-wipe-key",
      feishuWebhook: "https://feishu.invalid/wipe",
    })
  );
  kcMap.set(
    KEYCHAIN_STATE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      user: { refreshToken: "bearerRT-ROLLED-WIPE", token: "bearerAT-WIPE", deviceId: "dev-wipe-01" },
    })
  );

  let shortcutOut = null;
  const g = {
    Keychain: {
      contains: (k) => kcMap.has(k),
      get: (k) => kcMap.get(k),
      set: (k, v) => kcMap.set(k, v),
      remove: (k) => {
        removedKeys.push(k);
        kcMap.delete(k);
      },
    },
    Script: {
      setShortcutOutput: (o) => {
        shortcutOut = o;
      },
      complete: () => {},
    },
    config: { runsInWidget: false, runsWithSiri: true },
    args: { shortcutParameter: "clear-secrets" },
  };

  await runScriptableMain(g);
  assert.equal(shortcutOut.ok, true);
  assert.equal(shortcutOut.mode, "clear-secrets");
  assert.deepEqual(removedKeys.sort(), [KEYCHAIN_CONFIG_KEY, KEYCHAIN_STATE_KEY].sort());
  assert.equal(kcMap.size, 0);

  // 删除后 dryrun 必须显示未就绪且无残留凭据/密钥
  await runScriptableMain({ ...g, args: { shortcutParameter: "dryrun" } });
  assert.equal(shortcutOut.readyForLiveRun, false);
  assert.equal(shortcutOut.credentials.hasRefreshToken, false);
  assert.equal(shortcutOut.secrets.NATIVE_APP_KEY.configured, false);
  assert.equal(shortcutOut.secrets.NATIVE_APP_SECRET.configured, false);

  // 2) 代理控制台 POST /api/clear-secrets 彻底清空所有敏感项与运行态
  const mock = createSurgeMockGlobal({
    $request: { method: "POST", url: "http://lynkco.auto/api/clear-secrets" },
  });
  mock.store.set(STORE_KEYS.APP_SECRETS, '{"nativeAppKey":"203999999","nativeAppSecret":"SyntheticSecret32Chars1234567890"}');
  mock.store.set(STORE_KEYS.REFRESH_TOKEN, "bearerRT-PROXY-WIPE");
  mock.store.set(STORE_KEYS.DEVICE_ID, "dev-proxy-wipe");
  mock.store.set(STORE_KEYS.BARK_KEY, "bark-proxy-wipe");
  mock.store.set(STORE_KEYS.FEISHU_WEBHOOK, "https://feishu.invalid/proxy");
  mock.store.set(
    STORE_KEYS.STATE,
    JSON.stringify({ schemaVersion: 1, user: { refreshToken: "bearerRT-STATE-WIPE", token: "bearerAT-STATE" } })
  );

  await runProxyTaskMain(mock.g);
  const clearResp = mock.getDone();
  assert.equal(clearResp.response.status, 200);
  const clearBody = JSON.parse(clearResp.response.body);
  assert.equal(clearBody.ok, true);
  assert.equal(mock.store.get(STORE_KEYS.APP_SECRETS), "");
  assert.equal(mock.store.get(STORE_KEYS.REFRESH_TOKEN), "");
  assert.equal(mock.store.get(STORE_KEYS.DEVICE_ID), "");
  assert.equal(mock.store.get(STORE_KEYS.BARK_KEY), "");
  assert.equal(mock.store.get(STORE_KEYS.FEISHU_WEBHOOK), "");

  mock.g.$request = { method: "POST", url: "http://lynkco.auto/api/export-migration" };
  await runProxyTaskMain(mock.g);
  const afterExport = JSON.parse(mock.getDone().response.body);
  assert.equal(afterExport.appSecrets, undefined);
  assert.equal(afterExport.refreshToken, undefined);
  assert.equal(afterExport.barkKey, undefined);
});
