/**
 * 配置解析、凭据防回退状态机、当日幂等防重锁与运行历史环缓模块。
 * - 密钥优先级：独立字段 > 整合 JSON（appSecrets）；
 * - 凭据防回退：自动续期轮换产生的新 refreshToken 永不被旧手动配置回退，仅在手动配置值指纹变化时覆盖。
 */

import { sha256Hex } from "./crypto.js";

export const STATE_SCHEMA_VERSION = 1;
export const DEFAULT_HISTORY_LIMIT = 20;

export function createEmptyState() {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    user: {
      token: "",
      refreshToken: "",
      deviceId: "",
      tokenExpireAt: null,
      refreshExpireAt: null,
    },
    meta: {
      lastConfigRefreshTokenHash: "",
      source: "",
      updatedAt: "",
      lastGoodUpdateUrl: "",
    },
    dailyDone: {
      date: "",
      completedAt: "",
      alreadySigned: false,
      signOk: false,
      shareOk: false,
      pointBefore: "",
      pointAfter: "",
      growthBefore: "",
      growthAfter: "",
      growthLevel: "",
      continueDays: null,
    },
    lastRun: null,
    history: [],
  };
}

/**
 * 归一化读取到的状态对象，避免旧版或部分字段缺失引发异常。
 * @param {unknown} raw
 */
export function normalizeState(raw) {
  const base = createEmptyState();
  if (!raw || typeof raw !== "object") {
    return base;
  }
  const src = raw;
  if (src.user && typeof src.user === "object") {
    base.user = {
      token: String(src.user.token ?? "").trim(),
      refreshToken: String(src.user.refreshToken ?? "").trim(),
      deviceId: String(src.user.deviceId ?? "").trim(),
      tokenExpireAt: src.user.tokenExpireAt ?? null,
      refreshExpireAt: src.user.refreshExpireAt ?? null,
    };
  }
  if (src.meta && typeof src.meta === "object") {
    base.meta = {
      lastConfigRefreshTokenHash: String(
        src.meta.lastConfigRefreshTokenHash ?? src.meta.lastEnvRefreshTokenHash ?? ""
      ).trim(),
      source: String(src.meta.source ?? "").trim(),
      updatedAt: String(src.meta.updatedAt ?? "").trim(),
      lastGoodUpdateUrl: String(src.meta.lastGoodUpdateUrl ?? "").trim(),
    };
  }
  if (src.dailyDone && typeof src.dailyDone === "object") {
    base.dailyDone = {
      ...base.dailyDone,
      ...src.dailyDone,
    };
  }
  if (src.lastRun && typeof src.lastRun === "object") {
    base.lastRun = src.lastRun;
  }
  if (Array.isArray(src.history)) {
    base.history = src.history.slice(0, DEFAULT_HISTORY_LIMIT);
  }
  return base;
}

/**
 * 解析应用级签名密钥（独立字段优先于整合 JSON `appSecrets`）。
 * @param {Record<string, unknown>} config
 */
export function resolveSecrets(config = {}) {
  let bundled = {};
  const rawBundled = config.appSecrets ?? config.LYNKCO_APP_SECRETS ?? "";
  if (typeof rawBundled === "string" && rawBundled.trim()) {
    try {
      const parsed = JSON.parse(rawBundled.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        bundled = parsed;
      }
    } catch {
      // 畸形 JSON 不抛出未捕获异常，由状态检查清晰提示
    }
  } else if (rawBundled && typeof rawBundled === "object" && !Array.isArray(rawBundled)) {
    bundled = rawBundled;
  }

  const pick = (directKeys, bundledKey) => {
    for (const k of directKeys) {
      const val = String(config[k] ?? "").trim();
      if (val) {
        return { value: val, source: "direct" };
      }
    }
    const bVal = String(bundled[bundledKey] ?? "").trim();
    if (bVal) {
      return { value: bVal, source: "appSecrets" };
    }
    return { value: "", source: "missing" };
  };

  const nativeAppKey = pick(["nativeAppKey", "LYNKCO_NATIVE_APP_KEY"], "nativeAppKey");
  const nativeAppSecret = pick(["nativeAppSecret", "LYNKCO_NATIVE_APP_SECRET"], "nativeAppSecret");
  const nativeAppCode = pick(["nativeAppCode", "LYNKCO_NATIVE_APP_CODE"], "nativeAppCode");
  const loginAppCode = pick(["loginAppCode", "LYNKCO_LOGIN_APP_CODE"], "loginAppCode");

  return {
    nativeAppKey: nativeAppKey.value,
    nativeAppSecret: nativeAppSecret.value,
    nativeAppCode: nativeAppCode.value,
    loginAppCode: loginAppCode.value,
    status: {
      NATIVE_APP_KEY: { configured: Boolean(nativeAppKey.value), source: nativeAppKey.source },
      NATIVE_APP_SECRET: {
        configured: Boolean(nativeAppSecret.value),
        source: nativeAppSecret.source,
      },
      NATIVE_APP_CODE: { configured: Boolean(nativeAppCode.value), source: nativeAppCode.source },
      LOGIN_APP_CODE: { configured: Boolean(loginAppCode.value), source: loginAppCode.source },
    },
  };
}

/**
 * 凭据防回退状态机：
 * 1. 当手动配置的 refreshToken 存在且其 SHA-256 指纹与上次不同，认定用户显式更新了凭据，覆盖运行态并清空旧 accessToken；
 * 2. 当指纹一致，沿用运行态持久化中已续期轮换出的最新 refreshToken / token / deviceId，严禁回退；
 * 3. 若无 refreshToken，支持静态兜底 token。
 */
export function resolveCredentials(config = {}, rawState = null) {
  const state = normalizeState(rawState);
  const cfgRt = String(config.refreshToken ?? config.LYNKCO_REFRESH_TOKEN ?? "").trim();
  const cfgDev = String(config.deviceId ?? config.LYNKCO_DEVICE_ID ?? "").trim();
  const cfgTok = String(config.token ?? config.LYNKCO_TOKEN ?? "").trim();

  const cfgRtHash = sha256Hex(cfgRt);
  const lastHash = state.meta.lastConfigRefreshTokenHash;
  const configRefreshTokenUpdated = Boolean(cfgRt && cfgRtHash !== lastHash);

  let mutated = false;
  let decision = "state";

  if (configRefreshTokenUpdated) {
    state.user.refreshToken = cfgRt;
    if (cfgDev) {
      state.user.deviceId = cfgDev;
    }
    state.user.token = "";
    state.user.tokenExpireAt = null;
    state.user.refreshExpireAt = null;
    state.meta.lastConfigRefreshTokenHash = cfgRtHash;
    state.meta.source = "config";
    state.meta.updatedAt = new Date().toISOString();
    mutated = true;
    decision = "config_override";
  } else {
    if (!state.user.refreshToken && cfgRt) {
      state.user.refreshToken = cfgRt;
      mutated = true;
      decision = "config_recover";
    }
    if (!state.user.deviceId && cfgDev) {
      state.user.deviceId = cfgDev;
      mutated = true;
    }
    if (!state.user.refreshToken && !state.user.token && cfgTok) {
      decision = "config_static_token";
    } else if (!state.user.refreshToken && !state.user.token && !cfgTok) {
      decision = "missing";
    } else if (decision !== "config_recover") {
      decision = "state";
    }
  }

  return {
    state,
    mutated,
    decision,
    configRefreshTokenUpdated,
    refreshToken: state.user.refreshToken,
    deviceId: state.user.deviceId,
    stateToken: state.user.token,
    token: state.user.token || cfgTok,
    tokenExpireAt: state.user.tokenExpireAt,
    refreshExpireAt: state.user.refreshExpireAt,
  };
}

/**
 * 续期成功后更新状态（保留 `lastConfigRefreshTokenHash` 防止下次被旧手动配置回退）。
 */
export function applyRefreshedCredentials(rawState, refreshed, deviceId) {
  const state = normalizeState(rawState);
  state.user.token = String(refreshed.token ?? "").trim();
  if (deviceId) {
    state.user.deviceId = String(deviceId).trim();
  }
  if (refreshed.refreshToken) {
    state.user.refreshToken = String(refreshed.refreshToken).trim();
  }
  if (refreshed.expireAt !== undefined && refreshed.expireAt !== null) {
    state.user.tokenExpireAt = refreshed.expireAt;
  }
  if (refreshed.refreshExpireAt !== undefined && refreshed.refreshExpireAt !== null) {
    state.user.refreshExpireAt = refreshed.refreshExpireAt;
  }
  state.meta.source = "refresh";
  state.meta.updatedAt = new Date().toISOString();
  return state;
}

/**
 * 交互登录或 MITM 捕获新凭据后更新状态，并快照当前手动配置的 refreshToken 指纹防回退。
 */
export function applyCapturedOrLoginCredentials(
  rawState,
  fields,
  { source = "login", configRefreshToken = "" } = {}
) {
  const state = normalizeState(rawState);
  if (fields.token !== undefined) {
    state.user.token = String(fields.token ?? "").trim();
  }
  if (fields.refreshToken !== undefined && String(fields.refreshToken).trim()) {
    state.user.refreshToken = String(fields.refreshToken).trim();
  }
  if (fields.deviceId !== undefined && String(fields.deviceId).trim()) {
    state.user.deviceId = String(fields.deviceId).trim();
  }
  if (fields.expireAt !== undefined) {
    state.user.tokenExpireAt = fields.expireAt;
  } else if (fields.tokenExpireAt !== undefined) {
    state.user.tokenExpireAt = fields.tokenExpireAt;
  }
  if (fields.refreshExpireAt !== undefined) {
    state.user.refreshExpireAt = fields.refreshExpireAt;
  }
  state.meta.source = source;
  state.meta.updatedAt = new Date().toISOString();
  if (configRefreshToken) {
    state.meta.lastConfigRefreshTokenHash = sha256Hex(String(configRefreshToken).trim());
  }
  return state;
}

/**
 * 计算东八区（北京时间 UTC+8）自然日键 `YYYY-MM-DD`，保证全球任意时区按领克业务日幂等。
 * @param {Date | number} [now]
 * @returns {string}
 */
export function getChinaDateKey(now = new Date()) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  const shanghai = new Date(ms + 8 * 3600 * 1000);
  const y = shanghai.getUTCFullYear();
  const m = String(shanghai.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shanghai.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isTodayDone(rawState, now = new Date()) {
  const state = normalizeState(rawState);
  return state.dailyDone.date === getChinaDateKey(now);
}

export function markTodayDone(rawState, summary = {}, now = new Date()) {
  const state = normalizeState(rawState);
  const dateKey = getChinaDateKey(now);
  state.dailyDone = {
    date: dateKey,
    completedAt: new Date(now instanceof Date ? now.getTime() : Number(now)).toISOString(),
    alreadySigned: Boolean(summary.alreadySigned),
    signOk: Boolean(summary.signOk),
    shareOk: Boolean(summary.shareOk),
    pointBefore: String(summary.pointBefore ?? ""),
    pointAfter: String(summary.pointAfter ?? ""),
    growthBefore: String(summary.growthBefore ?? ""),
    growthAfter: String(summary.growthAfter ?? ""),
    growthLevel: String(summary.growthLevel ?? ""),
    continueDays: summary.continueDays ?? null,
  };
  return state;
}

export function clearTodayDone(rawState) {
  const state = normalizeState(rawState);
  state.dailyDone = createEmptyState().dailyDone;
  return state;
}

export function appendRunHistory(rawState, record, maxItems = DEFAULT_HISTORY_LIMIT) {
  const state = normalizeState(rawState);
  state.lastRun = record;
  state.history = [record, ...(state.history || [])].slice(0, maxItems);
  return state;
}
