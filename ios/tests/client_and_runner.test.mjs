import assert from "node:assert/strict";
import test from "node:test";

import { LynkCoClient, loadOrRefreshToken, requestWithRetry } from "../src/core/client.js";
import { buildMarkdownReport, sendAllNotifications } from "../src/core/notify.js";
import { createRedactor } from "../src/core/redact.js";
import { runDailyWorkflow, runDryRun, runStatusOnly } from "../src/core/runner.js";
import { BASE_URL } from "../src/core/signature.js";
import { createEmptyState } from "../src/core/state.js";

const BASE_CONFIG = {
  nativeAppKey: "203999999",
  nativeAppSecret: "SyntheticTestSecretKey32Chars123",
  nativeAppCode: "SyntheticAppCode123456",
  deviceId: "dev-runner-01",
  token: "bearerTEST-AT-001",
  energyDelaySec: 0,
  retries: 1,
  retryDelayMs: 0,
};

function okResp(obj) {
  return { status: 200, headers: {}, text: JSON.stringify(obj), json: obj };
}

test("requestWithRetry regenerates fresh nonce header per retry attempt", async () => {
  const nonces = [];
  let count = 0;
  const nonceList = ["n-1", "n-2"];
  const resp = await requestWithRetry({
    method: "GET",
    url: "https://example.invalid/ping",
    retries: 2,
    retryDelayMs: 0,
    buildHeaders: () => ({ "X-Ca-Nonce": nonceList[count] }),
    httpRequest: async ({ headers }) => {
      nonces.push(headers["X-Ca-Nonce"]);
      count += 1;
      if (count === 1) {
        const err = new Error("socket timeout");
        err.retryable = true;
        throw err;
      }
      return okResp({ code: "success" });
    },
  });
  assert.equal(resp.json.code, "success");
  assert.deepEqual(nonces, ["n-1", "n-2"]);
});

test("refreshToken falls back from AppCode to HMAC signature and cache skips network", async () => {
  let calls = 0;
  const httpRequest = async ({ url }) => {
    calls += 1;
    assert.ok(url.includes("/auth/login/refresh"));
    if (calls === 1) {
      throw new Error("AppCode channel 503");
    }
    return okResp({
      code: "success",
      data: {
        centerTokenDto: {
          token: "bearerNEW-AT-SIG",
          refreshToken: "bearerNEW-RT-SIG",
          expireAt: 9999999999000,
          refreshExpireAt: 9999999999999,
        },
      },
    });
  };

  let persisted = createEmptyState();
  const auth = await loadOrRefreshToken({
    config: { ...BASE_CONFIG, token: "", refreshToken: "bearerOLD-RT-001" },
    state: persisted,
    saveState: (s) => {
      persisted = s;
    },
    httpRequest,
    nowMs: 1700000000000,
  });
  assert.equal(calls, 2);
  assert.equal(auth.source, "refresh");
  assert.equal(auth.token, "bearerNEW-AT-SIG");
  assert.equal(persisted.user.refreshToken, "bearerNEW-RT-SIG");

  // 命中未过期缓存，严禁再发网络请求
  const cachedAuth = await loadOrRefreshToken({
    config: { ...BASE_CONFIG, token: "", refreshToken: "bearerOLD-RT-001" },
    state: persisted,
    saveState: () => {},
    httpRequest: async () => {
      throw new Error("不应发起网络请求");
    },
    nowMs: 1700000000000,
  });
  assert.equal(cachedAuth.source, "cache");
  assert.equal(cachedAuth.token, "bearerNEW-AT-SIG");
});

test("runDailyWorkflow executes full sign + dynamic article share + idempotent skip + force rerun", async () => {
  const visited = [];
  let energyCalls = 0;

  const httpRequest = async ({ method, url, headers, body }) => {
    const pathname = url.replace(BASE_URL, "").split("?")[0];
    visited.push([method, pathname]);
    if (pathname === "/app/energy/myEnergy") {
      energyCalls += 1;
      return okResp({ code: "success", data: { point: energyCalls === 1 ? 100 : 115 } });
    }
    if (pathname === "/up/api/v1/user/sign/day/info") {
      return okResp({ success: true, data: { signStatus: 0 } });
    }
    if (pathname === "/up/api/v1/user/sign/upgrade") {
      assert.equal(body, "{}");
      assert.ok(headers["content-md5"]);
      return okResp({ success: true, data: { rewardEnergyNumber: 10 } });
    }
    if (pathname === "/up/api/v1/userReward/getContinueDaysAndSignCard") {
      return okResp({ code: "success", data: { continueDays: 12, signCardNumber: 2 } });
    }
    if (pathname === "/app/energy/my/growth") {
      return okResp({ code: "success", data: { accountLevelVo: { name: "二级", growth: 500 } } });
    }
    if (pathname === "/up/api/v1/userReward/getTaskList") {
      return okResp({ code: "success", data: [] });
    }
    if (pathname === "/app/explore/home-page/square/index2") {
      return okResp({
        code: "success",
        data: [{ articleId: "99887766", contentType: "文章", title: "测试文章标题" }],
      });
    }
    if (pathname === "/app/v1/task/getShareCode") {
      return okResp({ code: "success", data: "SC123456" });
    }
    if (pathname === "/app/v1/task/shareReporting") {
      return okResp({ code: "success", message: "ok" });
    }
    throw new Error(`Unexpected path: ${pathname}`);
  };

  let state = createEmptyState();
  const localNotes = [];
  const fixedNow = new Date("2026-12-15T00:30:00Z");

  const first = await runDailyWorkflow({
    config: BASE_CONFIG,
    state,
    saveState: (s) => {
      state = s;
    },
    httpRequest,
    localNotify: (t, b) => localNotes.push([t, b]),
    sleep: async () => {},
    now: fixedNow,
  });

  assert.equal(first.ok, true);
  assert.equal(first.skipped, false);
  assert.equal(first.result.shareResult.ok, true);
  assert.equal(first.result.shareResult.articleTitle, "测试文章标题");
  assert.ok(first.markdownBody.includes("### Co 积分变化"));
  assert.ok(first.markdownBody.includes("100 -> **115** （+15）"));
  assert.ok(first.markdownBody.includes("### 能量体（成长值）"));
  assert.ok(first.shortSummary.includes("Co积分 100→115"));
  assert.ok(first.shortSummary.includes("能量体 500→500"));
  assert.equal(localNotes.length, 1);
  assert.equal(state.dailyDone.date, "2026-12-15");
  assert.equal(state.dailyDone.growthAfter, "500");

  // 同一天再次运行应命中防重锁，零网络跳过
  const second = await runDailyWorkflow({
    config: BASE_CONFIG,
    state,
    saveState: (s) => {
      state = s;
    },
    httpRequest: async () => {
      throw new Error("命中当日完成锁不应发起网络请求");
    },
    sleep: async () => {},
    now: fixedNow,
  });
  assert.equal(second.ok, true);
  assert.equal(second.skipped, true);

  // force=true 绕过当日锁重跑
  energyCalls = 0;
  const third = await runDailyWorkflow({
    config: BASE_CONFIG,
    state,
    saveState: (s) => {
      state = s;
    },
    httpRequest,
    sleep: async () => {},
    now: fixedNow,
    options: { force: true, doNotify: false },
  });
  assert.equal(third.ok, true);
  assert.equal(third.skipped, false);
});

test("share client falls back to full 3-step share when simple reporting fails", async () => {
  const client = new LynkCoClient({
    secrets: {
      nativeAppKey: BASE_CONFIG.nativeAppKey,
      nativeAppSecret: BASE_CONFIG.nativeAppSecret,
    },
    deviceId: BASE_CONFIG.deviceId,
    token: BASE_CONFIG.token,
    retries: 0,
    httpRequest: async ({ url }) => {
      const p = url.replace(BASE_URL, "").split("?")[0];
      if (p === "/app/v1/task/getShareCode") return okResp({ code: "success", data: "SC_FB" });
      if (p === "/app/v1/task/shareReporting") throw new Error("simple unavailable");
      if (p === "/app/v1/task/shareCodeToUserId") return okResp({ code: "success", data: {} });
      if (p === "/app/v1/task/shareContentContectCheck") return okResp({ code: "success" });
      if (p === "/app/v1/task/shareContentContectReporting") {
        return okResp({ code: "500", message: "今日已分享" });
      }
      throw new Error(`Unexpected: ${p}`);
    },
  });
  const res = await client.doShare({ articleId: "art-1", contentId: "art-1", useSimple: true });
  assert.equal(res.ok, true);
  assert.equal(res.via, "full");
});

test("runStatusOnly issues only GET requests and runDryRun issues zero network requests", async () => {
  const calls = [];
  const st = await runStatusOnly({
    config: BASE_CONFIG,
    state: createEmptyState(),
    httpRequest: async ({ method, url }) => {
      const p = url.replace(BASE_URL, "").split("?")[0];
      calls.push([method, p]);
      if (p === "/up/api/v1/user/sign/day/info") {
        return okResp({ success: true, data: { signStatus: 1 } });
      }
      return okResp({ code: "success", data: { point: 666 } });
    },
  });
  assert.equal(st.alreadySigned, true);
  assert.ok(calls.every(([m]) => m === "GET"));
  assert.ok(!calls.some(([, p]) => p === "/up/api/v1/user/sign/upgrade"));

  const dry = runDryRun({ config: { barkKey: "bark_secret_key_xyz" }, state: createEmptyState() });
  assert.equal(dry.networkCalls, 0);
  assert.equal(dry.readyForLiveRun, false);
  assert.equal(dry.securityInfoPreview.isUsingVpn, "false");
  assert.equal(dry.securityInfoPreview.isSetProxy, "false");
  const upgrade = dry.requestPreviews.find((x) => x.url.endsWith("/sign/upgrade"));
  assert.equal(upgrade.hasContentMd5, true);
  assert.equal(upgrade.signatureGenerated, true);
  assert.equal(upgrade.headers["x-ca-signature"], "***");
  assert.equal(upgrade.headers.token, "***");
});

test("notifications isolate channel errors, redact Bark key, and support GET/POST Bark formats", async () => {
  const seen = [];
  const redactor = createRedactor();

  const res = await sendAllNotifications({
    title: "领克/签到 通知",
    markdownBody: buildMarkdownReport({
      alreadySigned: true,
      energyBefore: { data: { point: 10 } },
      energyAfter: { data: { point: 10 } },
    }),
    shortSummary: "摘要",
    config: {
      barkKey: "bark_secret_001",
      barkGroup: "grp1",
      barkTtl: "900",
      barkMethod: "get",
      wecomWebhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom_secret_999",
    },
    redactor,
    httpRequest: async (req) => {
      seen.push(req);
      if (req.url.includes("api.day.app")) {
        throw new Error("connect fail for bark_secret_001");
      }
      return okResp({ errcode: 0 });
    },
  });

  assert.equal(res.bark.skipped, true);
  assert.ok(!res.bark.error.includes("bark_secret_001"));
  assert.equal(res.wecom.errcode, 0);
  assert.equal(res.feishu.skipped, true);
  assert.equal(res.dingtalk.skipped, true);
  assert.ok(seen[0].url.includes("group=grp1"));
  assert.ok(seen[0].url.includes("ttl=900"));

  // Bark POST 模式与 ttl=0 省略验证
  const postSeen = [];
  await sendAllNotifications({
    title: "T",
    markdownBody: "B",
    config: { barkKey: "bark_post_002", barkMethod: "post", barkTtl: "0", enableLocalNotify: false },
    httpRequest: async (req) => {
      postSeen.push(req);
      return okResp({ code: 200 });
    },
  });
  assert.equal(postSeen[0].method, "POST");
  const bodyObj = JSON.parse(postSeen[0].body);
  assert.equal(bodyObj.group, "example");
  assert.equal(bodyObj.ttl, undefined);
});

test("Geetest login and dryRun readyForLiveRun work with only nativeAppKey + nativeAppSecret", async () => {
  const seenHeaders = [];
  const client = new LynkCoClient({
    secrets: {
      nativeAppKey: BASE_CONFIG.nativeAppKey,
      nativeAppSecret: BASE_CONFIG.nativeAppSecret,
    },
    deviceId: "dev-geetest-01",
    retries: 0,
    httpRequest: async ({ url, headers }) => {
      seenHeaders.push({ url, headers });
      if (url.includes("/auth/v1/security/config")) {
        return okResp({ code: "success", data: { captchaId: "cap_001", apiServer: "https://captcha4.geely.com" } });
      }
      if (url.includes("/auth/v1/security/geeTestV4/validate")) {
        return okResp({ code: "success", data: { certifyId: "cert_001" } });
      }
      throw new Error(`Unexpected url: ${url}`);
    },
  });

  const cfg = await client.getSecurityConfig("dev-geetest-01");
  assert.equal(cfg.data.captchaId, "cap_001");
  assert.equal(seenHeaders[0].headers["X-Ca-Key"], BASE_CONFIG.nativeAppKey);
  assert.equal(seenHeaders[0].headers["x-ca-appcode"], undefined);

  const val = await client.validateGeetest("dev-geetest-01", {
    lotNumber: "lot",
    captchaOutput: "out",
    passToken: "pt",
    genTime: "123",
  });
  assert.equal(val.data.certifyId, "cert_001");
  assert.ok(seenHeaders[1].headers["content-md5"]);

  const dry = runDryRun({
    config: {
      nativeAppKey: BASE_CONFIG.nativeAppKey,
      nativeAppSecret: BASE_CONFIG.nativeAppSecret,
      refreshToken: "bearerRT-ONLY-TWO-KEYS",
      deviceId: "dev-geetest-01",
    },
    state: createEmptyState(),
  });
  assert.equal(dry.readyForLiveRun, true);
  assert.deepEqual(dry.missingRequired, []);
});
