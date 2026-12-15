/**
 * 统一 iOS 代理客户端运行时适配器：
 * 自动识别 Quantumult X / Loon / Surge / Stash / Shadowrocket（及 Node 测试替身），
 * 屏蔽各宿主在存储、HTTP 请求、通知与本地 Mock 响应之间的接口差异。
 */

import { createEmptyState, normalizeState } from "../core/state.js";

export const STORE_KEYS = {
  STATE: "lynkco_auto_state_v1",
  CAPTURE_FP: "lynkco_auto_capture_fp_v1",
  REFRESH_TOKEN: "lynkco_refresh_token",
  DEVICE_ID: "lynkco_device_id",
  TOKEN: "lynkco_token",
  APP_SECRETS: "lynkco_app_secrets",
  NATIVE_APP_KEY: "lynkco_native_app_key",
  NATIVE_APP_SECRET: "lynkco_native_app_secret",
  NATIVE_APP_CODE: "lynkco_native_app_code",
  LOGIN_APP_CODE: "lynkco_login_app_code",
  DO_SHARE: "lynkco_do_share",
  SKIP_IF_DONE: "lynkco_skip_if_done",
  NOTIFY_ON_SKIP: "lynkco_notify_on_skip",
  ENABLE_LOCAL_NOTIFY: "lynkco_enable_local_notify",
  ENERGY_DELAY: "lynkco_energy_delay",
  TIMEOUT_SEC: "lynkco_timeout_sec",
  RETRIES: "lynkco_retries",
  IS_USING_VPN: "lynkco_is_using_vpn",
  IS_SET_PROXY: "lynkco_is_set_proxy",
  BARK_KEY: "lynkco_bark_key",
  BARK_GROUP: "lynkco_bark_group",
  BARK_TTL: "lynkco_bark_ttl",
  BARK_METHOD: "lynkco_bark_method",
  BARK_ICON: "lynkco_bark_icon",
  FEISHU_WEBHOOK: "lynkco_feishu_webhook",
  DINGTALK_WEBHOOK: "lynkco_dingtalk_webhook",
  WECOM_WEBHOOK: "lynkco_wecom_webhook",
};

function parseBool(val, defaultVal) {
  if (val === undefined || val === null || val === "") {
    return defaultVal;
  }
  if (typeof val === "boolean") {
    return val;
  }
  const s = String(val).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  return defaultVal;
}

function parseNum(val, defaultVal) {
  if (val === undefined || val === null || String(val).trim() === "") {
    return defaultVal;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : defaultVal;
}

/**
 * 解析 Loon / Surge / Stash 传入的 `$argument`（支持对象或 `k1=v1&k2=v2` 字符串）。
 */
export function parseHostArgument(rawArg) {
  if (!rawArg) {
    return {};
  }
  if (typeof rawArg === "object" && !Array.isArray(rawArg)) {
    return rawArg;
  }
  const str = String(rawArg).trim();
  if (!str) {
    return {};
  }
  if (str.startsWith("{")) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // 回退为 querystring 解析
    }
  }
  const out = {};
  for (const part of str.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[decodeURIComponent(k)] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function createProxyEnv(g = globalThis) {
  const isQX = typeof g.$task !== "undefined" && typeof g.$prefs !== "undefined";
  const isLoon = typeof g.$loon !== "undefined";
  const isSurgeFamily = typeof g.$httpClient !== "undefined" && typeof g.$persistentStore !== "undefined";
  const runtimeName = isQX
    ? "quantumultx"
    : isLoon
    ? "loon"
    : isSurgeFamily
    ? "surge_family"
    : "generic";

  const memStore = new Map();

  function readStore(key) {
    if (isQX) {
      const val = g.$prefs.valueForKey(key);
      return val === undefined || val === null ? "" : String(val);
    }
    if (isSurgeFamily) {
      const val = g.$persistentStore.read(key);
      return val === undefined || val === null ? "" : String(val);
    }
    return memStore.has(key) ? memStore.get(key) : "";
  }

  function writeStore(key, value) {
    const strVal = value === undefined || value === null ? "" : String(value);
    if (isQX) {
      return Boolean(g.$prefs.setValueForKey(strVal, key));
    }
    if (isSurgeFamily) {
      return Boolean(g.$persistentStore.write(strVal, key));
    }
    memStore.set(key, strVal);
    return true;
  }

  function loadState() {
    const raw = readStore(STORE_KEYS.STATE);
    if (!raw) {
      return normalizeState(null);
    }
    try {
      return normalizeState(JSON.parse(raw));
    } catch {
      return normalizeState(null);
    }
  }

  function saveState(state) {
    return writeStore(STORE_KEYS.STATE, JSON.stringify(state));
  }

  function loadConfig() {
    const arg = parseHostArgument(typeof g.$argument !== "undefined" ? g.$argument : null);
    const pickStr = (storeKey, argKey = "") => {
      const stored = readStore(storeKey).trim();
      if (stored) return stored;
      if (argKey && arg[argKey] !== undefined && arg[argKey] !== null) {
        return String(arg[argKey]).trim();
      }
      return "";
    };
    const pickVal = (storeKey, argKey = "") => {
      const stored = readStore(storeKey);
      if (stored !== "") return stored;
      if (argKey && arg[argKey] !== undefined) return arg[argKey];
      return "";
    };

    const timeoutSec = parseNum(pickVal(STORE_KEYS.TIMEOUT_SEC, "timeoutSec"), 30);
    return {
      refreshToken: pickStr(STORE_KEYS.REFRESH_TOKEN, "refreshToken"),
      deviceId: pickStr(STORE_KEYS.DEVICE_ID, "deviceId"),
      token: pickStr(STORE_KEYS.TOKEN, "token"),
      appSecrets: pickStr(STORE_KEYS.APP_SECRETS, "appSecrets"),
      nativeAppKey: pickStr(STORE_KEYS.NATIVE_APP_KEY, "nativeAppKey"),
      nativeAppSecret: pickStr(STORE_KEYS.NATIVE_APP_SECRET, "nativeAppSecret"),
      nativeAppCode: pickStr(STORE_KEYS.NATIVE_APP_CODE, "nativeAppCode"),
      loginAppCode: pickStr(STORE_KEYS.LOGIN_APP_CODE, "loginAppCode"),
      doShare: parseBool(pickVal(STORE_KEYS.DO_SHARE, "doShare"), true),
      skipIfDone: parseBool(pickVal(STORE_KEYS.SKIP_IF_DONE, "skipIfDone"), true),
      notifyOnSkip: parseBool(pickVal(STORE_KEYS.NOTIFY_ON_SKIP, "notifyOnSkip"), false),
      enableLocalNotify: parseBool(pickVal(STORE_KEYS.ENABLE_LOCAL_NOTIFY, "enableLocalNotify"), true),
      energyDelaySec: parseNum(pickVal(STORE_KEYS.ENERGY_DELAY, "energyDelaySec"), 5),
      timeoutMs: timeoutSec > 0 ? timeoutSec * 1000 : 30000,
      retries: parseNum(pickVal(STORE_KEYS.RETRIES, "retries"), 2),
      isUsingVpn: parseBool(pickVal(STORE_KEYS.IS_USING_VPN, "isUsingVpn"), false),
      isSetProxy: parseBool(pickVal(STORE_KEYS.IS_SET_PROXY, "isSetProxy"), false),
      barkKey: pickStr(STORE_KEYS.BARK_KEY, "barkKey"),
      barkGroup: pickStr(STORE_KEYS.BARK_GROUP, "barkGroup") || "example",
      barkTtl: pickStr(STORE_KEYS.BARK_TTL, "barkTtl") || "600",
      barkMethod: pickStr(STORE_KEYS.BARK_METHOD, "barkMethod") || "get",
      barkIcon: pickStr(STORE_KEYS.BARK_ICON, "barkIcon"),
      feishuWebhook: pickStr(STORE_KEYS.FEISHU_WEBHOOK, "feishuWebhook"),
      dingtalkWebhook: pickStr(STORE_KEYS.DINGTALK_WEBHOOK, "dingtalkWebhook"),
      wecomWebhook: pickStr(STORE_KEYS.WECOM_WEBHOOK, "wecomWebhook"),
    };
  }

  /**
   * 增量保存配置：敏感文本框留空时不覆盖已有密文，显式传 `"__CLEAR__"` 才清空。
   */
  function saveConfigPatch(patch = {}) {
    const secretFieldMap = {
      refreshToken: STORE_KEYS.REFRESH_TOKEN,
      token: STORE_KEYS.TOKEN,
      appSecrets: STORE_KEYS.APP_SECRETS,
      nativeAppSecret: STORE_KEYS.NATIVE_APP_SECRET,
      nativeAppCode: STORE_KEYS.NATIVE_APP_CODE,
      loginAppCode: STORE_KEYS.LOGIN_APP_CODE,
      barkKey: STORE_KEYS.BARK_KEY,
      feishuWebhook: STORE_KEYS.FEISHU_WEBHOOK,
      dingtalkWebhook: STORE_KEYS.DINGTALK_WEBHOOK,
      wecomWebhook: STORE_KEYS.WECOM_WEBHOOK,
    };
    const plainFieldMap = {
      deviceId: STORE_KEYS.DEVICE_ID,
      nativeAppKey: STORE_KEYS.NATIVE_APP_KEY,
      doShare: STORE_KEYS.DO_SHARE,
      skipIfDone: STORE_KEYS.SKIP_IF_DONE,
      notifyOnSkip: STORE_KEYS.NOTIFY_ON_SKIP,
      enableLocalNotify: STORE_KEYS.ENABLE_LOCAL_NOTIFY,
      energyDelaySec: STORE_KEYS.ENERGY_DELAY,
      timeoutSec: STORE_KEYS.TIMEOUT_SEC,
      retries: STORE_KEYS.RETRIES,
      isUsingVpn: STORE_KEYS.IS_USING_VPN,
      isSetProxy: STORE_KEYS.IS_SET_PROXY,
      barkGroup: STORE_KEYS.BARK_GROUP,
      barkTtl: STORE_KEYS.BARK_TTL,
      barkMethod: STORE_KEYS.BARK_METHOD,
      barkIcon: STORE_KEYS.BARK_ICON,
    };

    const updated = [];
    for (const [field, storeKey] of Object.entries(secretFieldMap)) {
      if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
      const val = String(patch[field] ?? "").trim();
      if (val === "__CLEAR__") {
        writeStore(storeKey, "");
        updated.push(field);
      } else if (val) {
        writeStore(storeKey, val);
        updated.push(field);
      }
    }
    for (const [field, storeKey] of Object.entries(plainFieldMap)) {
      if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
      const raw = patch[field];
      if (raw === undefined || raw === null) continue;
      writeStore(storeKey, String(raw).trim());
      updated.push(field);
    }
    return updated;
  }

  /**
   * 彻底清空已保存的全部签名密钥、账号凭据、推送密钥与运行态缓存。
   */
  function clearAllSecrets() {
    const keysToClear = [
      STORE_KEYS.APP_SECRETS,
      STORE_KEYS.NATIVE_APP_KEY,
      STORE_KEYS.NATIVE_APP_SECRET,
      STORE_KEYS.NATIVE_APP_CODE,
      STORE_KEYS.LOGIN_APP_CODE,
      STORE_KEYS.REFRESH_TOKEN,
      STORE_KEYS.DEVICE_ID,
      STORE_KEYS.TOKEN,
      STORE_KEYS.BARK_KEY,
      STORE_KEYS.FEISHU_WEBHOOK,
      STORE_KEYS.DINGTALK_WEBHOOK,
      STORE_KEYS.WECOM_WEBHOOK,
      STORE_KEYS.CAPTURE_FP,
    ];
    for (const key of keysToClear) {
      writeStore(key, "");
    }
    saveState(createEmptyState());
    return keysToClear;
  }

  function httpRequest({ method = "GET", url, headers = {}, body = null, timeoutMs = 30000 }) {
    const upper = String(method || "GET").toUpperCase();
    if (isQX) {
      return g.$task
        .fetch({
          url,
          method: upper,
          headers,
          body: body !== null && body !== undefined ? body : undefined,
          timeout: Math.ceil(timeoutMs / 1000),
        })
        .then((resp) => {
          const text = String(resp.body ?? "");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          return {
            status: Number(resp.statusCode ?? resp.status ?? 200),
            headers: resp.headers || {},
            text,
            json,
          };
        });
    }

    if (isSurgeFamily) {
      return new Promise((resolve, reject) => {
        const fnName = upper.toLowerCase();
        const clientFn =
          typeof g.$httpClient[fnName] === "function"
            ? g.$httpClient[fnName].bind(g.$httpClient)
            : g.$httpClient.post.bind(g.$httpClient);
        const opts = {
          url,
          headers,
          timeout: Math.ceil(timeoutMs / 1000),
        };
        if (body !== null && body !== undefined && upper !== "GET" && upper !== "HEAD") {
          opts.body = body;
        }
        clientFn(opts, (err, resp, data) => {
          if (err) {
            const e = new Error(typeof err === "string" ? err : err.message || String(err));
            e.retryable = true;
            reject(e);
            return;
          }
          const text = typeof data === "string" ? data : String(data ?? "");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({
            status: Number((resp && (resp.status || resp.statusCode)) || 200),
            headers: (resp && resp.headers) || {},
            text,
            json,
          });
        });
      });
    }

    throw new Error("当前运行环境未提供 $httpClient 或 $task.fetch");
  }

  function notify(title, subtitle = "", body = "") {
    if (isQX && typeof g.$notify === "function") {
      g.$notify(String(title), String(subtitle), String(body));
      return;
    }
    if (typeof g.$notification !== "undefined" && typeof g.$notification.post === "function") {
      g.$notification.post(String(title), String(subtitle), String(body));
      return;
    }
    if (typeof console !== "undefined" && typeof console.log === "function") {
      console.log(`[NOTIFY] ${title} | ${subtitle} | ${body}`);
    }
  }

  function log(msg) {
    if (typeof console !== "undefined" && typeof console.log === "function") {
      console.log(`[LynkCo-iOS] ${msg}`);
    }
  }

  function done(value) {
    if (typeof g.$done === "function") {
      g.$done(value);
    }
    return value;
  }

  function finishHttpMock({ status = 200, headers = {}, body = "" }) {
    const safeHeaders = {
      "Cache-Control": "no-store",
      ...headers,
    };
    if (isQX) {
      const reason = status === 200 ? "OK" : status === 400 ? "Bad Request" : "Error";
      return done({
        status: `HTTP/1.1 ${status} ${reason}`,
        headers: safeHeaders,
        body: String(body),
      });
    }
    return done({
      response: {
        status,
        headers: safeHeaders,
        body: String(body),
      },
    });
  }

  return {
    runtimeName,
    isQX,
    isLoon,
    isSurgeFamily,
    readStore,
    writeStore,
    loadState,
    saveState,
    loadConfig,
    saveConfigPatch,
    clearAllSecrets,
    httpRequest,
    notify,
    log,
    done,
    finishHttpMock,
  };
}
