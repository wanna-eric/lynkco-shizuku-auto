import assert from "node:assert/strict";
import test from "node:test";

import { sha256Hex } from "../src/core/crypto.js";
import { createRedactor, maskMobile } from "../src/core/redact.js";
import {
  appendRunHistory,
  applyCapturedOrLoginCredentials,
  applyRefreshedCredentials,
  clearTodayDone,
  createEmptyState,
  getChinaDateKey,
  isTodayDone,
  markTodayDone,
  resolveCredentials,
  resolveSecrets,
} from "../src/core/state.js";

test("resolveSecrets prioritizes direct fields over bundled appSecrets JSON", () => {
  const sec = resolveSecrets({
    appSecrets: JSON.stringify({
      nativeAppKey: "bundled_key",
      nativeAppSecret: "bundled_secret",
      nativeAppCode: "bundled_code",
    }),
    nativeAppKey: "override_key",
  });
  assert.equal(sec.nativeAppKey, "override_key");
  assert.equal(sec.nativeAppSecret, "bundled_secret");
  assert.equal(sec.nativeAppCode, "bundled_code");
  assert.equal(sec.loginAppCode, "");
  assert.equal(sec.status.NATIVE_APP_KEY.source, "direct");
  assert.equal(sec.status.NATIVE_APP_SECRET.source, "appSecrets");
  assert.equal(sec.status.LOGIN_APP_CODE.configured, false);

  // 畸形 JSON 不会抛异常
  const broken = resolveSecrets({ appSecrets: "{invalid-json" });
  assert.equal(broken.status.NATIVE_APP_KEY.configured, false);
});

test("credential state machine enforces anti-rollback and supports manual override", () => {
  // 1) 初始手动配置 RT1
  const r1 = resolveCredentials(
    { refreshToken: "bearerRT1-initial-111", deviceId: "dev-001" },
    createEmptyState()
  );
  assert.equal(r1.decision, "config_override");
  assert.equal(r1.refreshToken, "bearerRT1-initial-111");
  assert.equal(r1.deviceId, "dev-001");

  // 2) 自动续期轮换为 RT2 + AT2
  const s2 = applyRefreshedCredentials(
    r1.state,
    {
      token: "bearerAT2-refreshed-222",
      refreshToken: "bearerRT2-rotated-222",
      expireAt: 9999999999000,
    },
    "dev-001"
  );

  // 3) 下次运行配置里仍是旧 RT1，绝不能回退
  const r2 = resolveCredentials(
    { refreshToken: "bearerRT1-initial-111", deviceId: "dev-001" },
    s2
  );
  assert.equal(r2.decision, "state");
  assert.equal(r2.configRefreshTokenUpdated, false);
  assert.equal(r2.refreshToken, "bearerRT2-rotated-222");
  assert.equal(r2.stateToken, "bearerAT2-refreshed-222");

  // 4) 用户显式更新手动配置为 RT3 -> 覆盖状态并清空旧 AT2
  const r3 = resolveCredentials(
    { refreshToken: "bearerRT3-manual-333", deviceId: "dev-003" },
    s2
  );
  assert.equal(r3.decision, "config_override");
  assert.equal(r3.configRefreshTokenUpdated, true);
  assert.equal(r3.refreshToken, "bearerRT3-manual-333");
  assert.equal(r3.deviceId, "dev-003");
  assert.equal(r3.stateToken, "");
  assert.equal(r3.state.meta.lastConfigRefreshTokenHash, sha256Hex("bearerRT3-manual-333"));

  // 5) 交互/MITM 登录后快照当前旧配置指纹，阻止下次启动回退
  const sLogin = applyCapturedOrLoginCredentials(
    r3.state,
    { token: "bearerFRESH-LOGIN", refreshToken: "bearerFRESH-RT", deviceId: "dev-login" },
    { source: "scriptable_login", configRefreshToken: "bearerRT3-manual-333" }
  );
  const rAfterLogin = resolveCredentials(
    { refreshToken: "bearerRT3-manual-333", deviceId: "dev-003" },
    sLogin
  );
  assert.equal(rAfterLogin.decision, "state");
  assert.equal(rAfterLogin.refreshToken, "bearerFRESH-RT");
  assert.equal(rAfterLogin.deviceId, "dev-login");
});

test("Beijing date key, daily done idempotency lock, and history ring buffer", () => {
  // UTC 2026-12-15T16:30:00Z == 北京时间 2026-12-16 00:30:00
  const utcEvening = new Date("2026-12-15T16:30:00Z");
  assert.equal(getChinaDateKey(utcEvening), "2026-12-16");

  let st = createEmptyState();
  assert.equal(isTodayDone(st, utcEvening), false);

  st = markTodayDone(st, { signOk: true, shareOk: true, pointAfter: "250" }, utcEvening);
  assert.equal(isTodayDone(st, utcEvening), true);
  assert.equal(isTodayDone(st, new Date("2026-12-16T15:59:59Z")), true);
  assert.equal(isTodayDone(st, new Date("2026-12-16T16:00:00Z")), false);

  st = clearTodayDone(st);
  assert.equal(isTodayDone(st, utcEvening), false);

  for (let i = 0; i < 25; i++) {
    st = appendRunHistory(st, { idx: i });
  }
  assert.equal(st.history.length, 20);
  assert.equal(st.history[0].idx, 24);
});

test("redactor scrubs registered secrets, bearer tokens, APPCODE, KV pairs and preserves metadata", () => {
  const redactor = createRedactor();
  redactor.register("bearerSECRET_ABC123456");
  redactor.register("mySuperBarkKey999");

  const scrubbed = redactor.redactText(
    "Authorization: APPCODE appcode_xyz987 | bearerSECRET_ABC123456 | bare=SECRET_ABC123456 | bark=mySuperBarkKey999 | password=topsecret"
  );
  assert.ok(!scrubbed.includes("SECRET_ABC123456"));
  assert.ok(!scrubbed.includes("appcode_xyz987"));
  assert.ok(!scrubbed.includes("mySuperBarkKey999"));
  assert.ok(!scrubbed.includes("topsecret"));

  const maskedObj = redactor.maskSensitive({
    token: "bearerANY_TOKEN_VALUE",
    refreshToken: "bearerANY_RT_VALUE",
    tokenExpireAt: 1799999999000,
    lastConfigRefreshTokenHash: "abcdef123456",
    nested: { barkKey: "bark_12345", note: "ok" },
  });
  assert.equal(maskedObj.token, "***");
  assert.equal(maskedObj.refreshToken, "***");
  assert.equal(maskedObj.tokenExpireAt, 1799999999000);
  assert.equal(maskedObj.lastConfigRefreshTokenHash, "abcdef123456");
  assert.equal(maskedObj.nested.barkKey, "***");
  assert.equal(maskedObj.nested.note, "ok");

  assert.equal(maskMobile("13812345678"), "138****5678");
  assert.equal(maskMobile("123"), "***");
});
