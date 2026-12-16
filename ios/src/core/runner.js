/**
 * 顶层任务编排模块：
 * - `runDryRun`：零网络请求配置自检与脱敏签名预览；
 * - `runStatusOnly`：仅只读查询当前签到、积分、成长值与任务列表；
 * - `runDailyWorkflow`：完整每日签到 + 分享 + 延迟复查 + 防重锁 + 历史归档 + 多渠道通知。
 */

import {
  EP_GET_SHARE_CODE,
  EP_SIGN_DAY_INFO,
  EP_SIGN_UPGRADE,
  LynkCoClient,
  loadOrRefreshToken,
} from "./client.js";
import {
  buildMarkdownReport,
  buildShortSummary,
  extractGrowth,
  extractPoint,
  getConfiguredNotifyChannels,
  sendAllNotifications,
} from "./notify.js";
import { createRedactor } from "./redact.js";
import {
  BASE_URL,
  buildIosSecurityInfo,
  buildIosSignature,
  buildNativeAppHeaders,
  normalizeBoolString,
} from "./signature.js";
import {
  appendRunHistory,
  getChinaDateKey,
  isTodayDone,
  markTodayDone,
  normalizeState,
  resolveCredentials,
  resolveSecrets,
} from "./state.js";

/**
 * 离线 Dry-run 自检：严禁发起任何网络请求，输出脱敏后的配置就绪度与签名请求预览。
 */
export function runDryRun({ config = {}, state = null } = {}) {
  const redactor = createRedactor();
  const creds = resolveCredentials(config, state);
  const secrets = resolveSecrets(config);
  const notifyChannels = getConfiguredNotifyChannels(config);

  redactor.registerMany([
    creds.refreshToken,
    creds.token,
    secrets.nativeAppSecret,
    secrets.nativeAppCode,
    secrets.loginAppCode,
    config.barkKey,
    config.feishuWebhook,
    config.dingtalkWebhook,
    config.wecomWebhook,
  ]);

  const hasRefreshPair = Boolean(creds.refreshToken && creds.deviceId);
  const hasStaticToken = Boolean(creds.token);
  const hasSignSecrets = Boolean(secrets.nativeAppKey && secrets.nativeAppSecret);

  const missingRequired = [];
  if (!hasRefreshPair && !hasStaticToken) {
    missingRequired.push("refreshToken + deviceId (或 token)");
  }
  if (!secrets.nativeAppKey) {
    missingRequired.push("nativeAppKey (或 appSecrets.nativeAppKey)");
  }
  if (!secrets.nativeAppSecret) {
    missingRequired.push("nativeAppSecret (或 appSecrets.nativeAppSecret)");
  }

  const previewMode = hasSignSecrets ? "configured_secrets" : "placeholder_secrets";
  const previewKey = hasSignSecrets ? secrets.nativeAppKey : "DRY_RUN_APP_KEY";
  const previewSecret = hasSignSecrets ? secrets.nativeAppSecret : "DRY_RUN_APP_SECRET";
  const previewToken = "bearerDRY_RUN_TOKEN_PLACEHOLDER";
  const previewDeviceId = creds.deviceId || "dry_run_device_id";

  const buildPreview = (method, path, body = null) => {
    const sigHeaders = buildIosSignature({
      method,
      path,
      token: previewToken,
      body,
      appKey: previewKey,
      appSecret: previewSecret,
    });
    const fullHeaders = {
      ...sigHeaders,
      ca_version: "1",
      "x-requiretoken": "false",
      ...buildNativeAppHeaders({ deviceId: previewDeviceId, token: previewToken }),
    };
    return {
      method,
      url: `${BASE_URL}${path}`,
      hasContentMd5: Object.prototype.hasOwnProperty.call(sigHeaders, "content-md5"),
      signatureGenerated: Boolean(sigHeaders["x-ca-signature"]),
      headers: redactor.maskSensitive(fullHeaders),
    };
  };

  const securityInfoPreview = JSON.parse(
    buildIosSecurityInfo({
      deviceId: previewDeviceId,
      isUsingVpn: config.isUsingVpn,
      isSetProxy: config.isSetProxy,
    })
  );

  return redactor.maskSensitive({
    mode: "dry_run",
    networkCalls: 0,
    readyForLiveRun: missingRequired.length === 0,
    missingRequired,
    credentials: {
      decision: creds.decision,
      configRefreshTokenUpdated: creds.configRefreshTokenUpdated,
      hasRefreshToken: Boolean(creds.refreshToken),
      hasDeviceId: Boolean(creds.deviceId),
      hasStaticOrCachedToken: Boolean(creds.token),
      tokenExpireAt: creds.tokenExpireAt,
      refreshExpireAt: creds.refreshExpireAt,
    },
    secrets: secrets.status,
    notifyChannels,
    runtime: {
      timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 30000,
      retries: Number(config.retries) >= 0 ? Number(config.retries) : 2,
      energyDelaySec: Number(config.energyDelaySec) >= 0 ? Number(config.energyDelaySec) : 5,
      isUsingVpn: normalizeBoolString(config.isUsingVpn, false),
      isSetProxy: normalizeBoolString(config.isSetProxy, false),
    },
    securityInfoPreview: {
      isUsingVpn: securityInfoPreview.isUsingVpn,
      isSetProxy: securityInfoPreview.isSetProxy,
      appVersion: securityInfoPreview.appVersion,
    },
    signaturePreviewMode: previewMode,
    requestPreviews: [
      buildPreview("GET", EP_SIGN_DAY_INFO),
      buildPreview("POST", EP_SIGN_UPGRADE, "{}"),
      buildPreview("GET", EP_GET_SHARE_CODE),
    ],
  });
}

/**
 * 只读状态查验：绝不执行签到、分享或写入当日完成锁。
 */
export async function runStatusOnly({
  config = {},
  state = null,
  saveState = null,
  httpRequest,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = new Date(),
  logger = null,
}) {
  const redactor = createRedactor();
  const secrets = resolveSecrets(config);
  const auth = await loadOrRefreshToken({
    config,
    state,
    saveState,
    httpRequest,
    redactor,
    sleep,
    nowMs: now.getTime(),
    logger,
  });

  const client = new LynkCoClient({
    httpRequest,
    secrets,
    deviceId: auth.deviceId,
    token: auth.token,
    redactor,
    sleep,
    timeoutMs: config.timeoutMs,
    retries: config.retries,
    isUsingVpn: config.isUsingVpn,
    isSetProxy: config.isSetProxy,
    logger,
  });

  const energy = await client.getMyEnergy();
  const dayInfo = await client.getSignDayInfo();
  const continueInfo = await client.getContinueDays();
  const growth = await client.getGrowth();
  const tasks = await client.getTaskList();

  return {
    mode: "status_only",
    tokenSource: auth.source,
    alreadySigned: Boolean(dayInfo && dayInfo.data && dayInfo.data.signStatus === 1),
    energy,
    dayInfo,
    continueInfo,
    growth,
    tasks,
    state: auth.state,
  };
}

/**
 * 每日完整自动化编排：防重锁 -> 续期 -> 查积分 -> 签到 -> 分享 -> 延迟复查 -> 归档 -> 多渠道推送。
 */
export async function runDailyWorkflow({
  config = {},
  state = null,
  saveState = null,
  httpRequest,
  localNotify = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = new Date(),
  options = {},
  logger = null,
}) {
  const redactor = createRedactor();
  const skipIfDone = options.skipIfDone !== undefined ? Boolean(options.skipIfDone) : config.skipIfDone !== false;
  const force = Boolean(options.force);
  const doShare = options.doShare !== undefined ? Boolean(options.doShare) : config.doShare !== false;
  const doNotify = options.doNotify !== undefined ? Boolean(options.doNotify) : config.doNotify !== false;
  const energyDelaySec =
    config.energyDelaySec !== undefined && Number(config.energyDelaySec) >= 0
      ? Number(config.energyDelaySec)
      : 5;

  let activeState = normalizeState(state);
  const todayKey = getChinaDateKey(now);

  // 1. 当日幂等防重快跳
  if (!force && skipIfDone && isTodayDone(activeState, now)) {
    const summary = `今日（${todayKey}）已完成签到任务，已自动跳过`;
    if (logger) {
      logger.info(summary);
    }
    if (doNotify && config.notifyOnSkip && typeof localNotify === "function") {
      try {
        await localNotify("领克自动签到 · 已跳过", summary);
      } catch {
        // 忽略本地通知异常
      }
    }
    return {
      ok: true,
      skipped: true,
      date: todayKey,
      summary,
      state: activeState,
    };
  }

  const secrets = resolveSecrets(config);
  let auth;
  try {
    auth = await loadOrRefreshToken({
      config,
      state: activeState,
      saveState,
      httpRequest,
      redactor,
      sleep,
      nowMs: now.getTime(),
      forceRefresh: Boolean(options.forceRefresh),
      logger,
    });
    activeState = auth.state;
  } catch (err) {
    const safeMsg = redactor.redactText(String(err.message || err));
    const failRecord = {
      time: now.toISOString(),
      date: todayKey,
      ok: false,
      stage: "auth",
      summary: `凭据加载/续期失败: ${safeMsg}`,
    };
    activeState = appendRunHistory(activeState, failRecord);
    if (typeof saveState === "function") {
      await saveState(activeState);
    }
    if (doNotify) {
      await sendAllNotifications({
        title: "领克App · 凭据告警",
        markdownBody: `### 任务中止\n- ${safeMsg}\n- 请打开 Scriptable 重新登录或通过代理工具重新捕获凭据。`,
        shortSummary: `凭据失效: ${safeMsg}`,
        config,
        httpRequest,
        localNotify,
        redactor,
      });
    }
    return { ok: false, skipped: false, date: todayKey, error: safeMsg, state: activeState };
  }

  const client = new LynkCoClient({
    httpRequest,
    secrets,
    deviceId: auth.deviceId,
    token: auth.token,
    redactor,
    sleep,
    timeoutMs: config.timeoutMs,
    retries: config.retries,
    retryDelayMs: config.retryDelayMs,
    isUsingVpn: config.isUsingVpn,
    isSetProxy: config.isSetProxy,
    logger,
  });

  const result = {
    tokenSource: auth.source,
    energyBefore: null,
    dayInfo: null,
    alreadySigned: false,
    signResult: null,
    continueInfo: null,
    growthBefore: null,
    tasksBefore: null,
    shareResult: null,
    energyAfter: null,
    growthAfter: null,
    tasksAfter: null,
  };

  try {
    result.energyBefore = await client.getMyEnergy();
    result.dayInfo = await client.getSignDayInfo();
    result.alreadySigned = Boolean(
      result.dayInfo && result.dayInfo.data && result.dayInfo.data.signStatus === 1
    );

    if (!result.alreadySigned) {
      result.signResult = await client.doSign();
    }

    result.continueInfo = await client.getContinueDays();
    result.growthBefore = await client.getGrowth();
    result.tasksBefore = await client.getTaskList();

    if (doShare) {
      try {
        result.shareResult = await client.doShare({
          articleId: config.shareArticleId || "",
          contentId: config.shareContentId || "",
        });
      } catch (shareErr) {
        result.shareResult = {
          ok: false,
          via: "simple",
          detail: { message: `分享任务异常: ${redactor.redactText(String(shareErr.message || shareErr))}` },
        };
      }
    }

    const shouldDelay =
      energyDelaySec > 0 &&
      (!result.alreadySigned || (doShare && result.shareResult && result.shareResult.ok));
    if (shouldDelay) {
      await sleep(energyDelaySec * 1000);
    }

    result.energyAfter = await client.getMyEnergy();
    result.growthAfter = await client.getGrowth();
    result.tasksAfter = await client.getTaskList();
  } catch (err) {
    const safeMsg = redactor.redactText(String(err.message || err));
    const failRecord = {
      time: now.toISOString(),
      date: todayKey,
      ok: false,
      stage: "execute",
      summary: `执行异常: ${safeMsg}`,
    };
    activeState = appendRunHistory(activeState, failRecord);
    if (typeof saveState === "function") {
      await saveState(activeState);
    }
    if (doNotify) {
      await sendAllNotifications({
        title: "领克App · 执行失败",
        markdownBody: `### 每日任务异常\n- ${safeMsg}`,
        shortSummary: `执行失败: ${safeMsg}`,
        config,
        httpRequest,
        localNotify,
        redactor,
      });
    }
    return { ok: false, skipped: false, date: todayKey, error: safeMsg, state: activeState };
  }

  const signOk = result.alreadySigned || Boolean(result.signResult && result.signResult.success);
  const shareOk = !doShare || Boolean(result.shareResult && result.shareResult.ok);
  const overallOk = signOk && shareOk;

  const pointBefore = extractPoint(result.energyBefore || {});
  const pointAfter = extractPoint(result.energyAfter || {});
  const [, growthBefore] = extractGrowth(result.growthBefore || {});
  const [growthLevel, growthAfter] = extractGrowth(result.growthAfter || {});
  const continueDays =
    result.continueInfo && result.continueInfo.data
      ? result.continueInfo.data.continueDays ?? null
      : null;

  const markdownBody = buildMarkdownReport(result);
  const shortSummary = buildShortSummary(result);

  if (overallOk) {
    activeState = markTodayDone(
      activeState,
      {
        alreadySigned: result.alreadySigned,
        signOk,
        shareOk,
        pointBefore,
        pointAfter,
        growthBefore: growthBefore !== "?" ? growthBefore : "",
        growthAfter: growthAfter !== "?" ? growthAfter : "",
        growthLevel: growthLevel !== "?" ? growthLevel : "",
        continueDays,
      },
      now
    );
  }

  activeState = appendRunHistory(activeState, {
    time: now.toISOString(),
    date: todayKey,
    ok: overallOk,
    alreadySigned: result.alreadySigned,
    signOk,
    shareOk,
    pointBefore,
    pointAfter,
    growthBefore: growthBefore !== "?" ? growthBefore : "",
    growthAfter: growthAfter !== "?" ? growthAfter : "",
    growthLevel: growthLevel !== "?" ? growthLevel : "",
    continueDays,
    summary: shortSummary,
  });

  if (typeof saveState === "function") {
    await saveState(activeState);
  }

  let notifyResult = { skipped: true };
  if (doNotify) {
    notifyResult = await sendAllNotifications({
      title: "领克App · 每日任务",
      markdownBody,
      shortSummary,
      config,
      httpRequest,
      localNotify,
      redactor,
    });
  }

  return {
    ok: overallOk,
    skipped: false,
    date: todayKey,
    result,
    markdownBody,
    shortSummary,
    notifyResult,
    state: activeState,
  };
}
