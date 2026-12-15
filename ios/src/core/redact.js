/**
 * 全链路脱敏模块：对齐 `src/lynkco/common.py` 的脱敏策略，
 * 保障日志、运行历史、诊断导出与通知错误中绝不出现明文 Token、AppSecret、BarkKey 或 Webhook。
 */

const NON_SENSITIVE_KEYS = new Set([
  "tokenexpireat",
  "token_expire_at",
  "refreshexpireat",
  "refresh_expire_at",
  "expireat",
  "expire_at",
  "lastenvrefreshtokenhash",
  "last_env_refresh_token_hash",
  "lastconfigrefreshtokenhash",
  "token_source",
  "source",
]);

const SENSITIVE_EXACT_KEYS = new Set([
  "token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "ceptoken",
  "cep_token",
  "svctoken",
  "svc_token",
  "svcsid",
  "userid",
  "user_id",
  "accountid",
  "account_id",
  "gl_user_id",
  "appsecret",
  "app_secret",
  "nativeappsecret",
  "native_app_secret",
  "nativeappcode",
  "native_app_code",
  "loginappcode",
  "login_app_code",
  "password",
  "authorization",
  "x_ca_signature",
  "barkkey",
  "bark_key",
  "feishuwebhook",
  "feishu_webhook",
  "dingtalkwebhook",
  "dingtalk_webhook",
  "wecomwebhook",
  "wecom_webhook",
  "passtoken",
  "pass_token",
  "captchaoutput",
  "captcha_output",
]);

const BEARER_PATTERN = /\bbearer[0-9A-Za-z._-]{6,}/gi;
const APPCODE_PATTERN = /\bAPPCODE\s+[0-9A-Za-z._-]{6,}/gi;
const KV_SECRET_PATTERN =
  /((?:^|[^A-Za-z0-9_])["']?(?:token|accessToken|access_token|refreshToken|refresh_token|cepToken|svcToken|svcsid|userId|user_id|accountId|account_id|gl_user_id|appSecret|app_secret|nativeAppSecret|native_app_secret|password)["']?\s*[:=]\s*["']?)([^"',\s{}\[\]]+)/gi;

const SAFE_KV_LITERALS = new Set([
  "***",
  "None",
  "null",
  "undefined",
  "True",
  "False",
  "true",
  "false",
]);

/**
 * 手机号脱敏，仅保留前 3 位与后 4 位。
 * @param {string} mobile
 * @returns {string}
 */
export function maskMobile(mobile) {
  const cleaned = String(mobile ?? "").trim();
  if (cleaned.length >= 7) {
    return `${cleaned.slice(0, 3)}****${cleaned.slice(-4)}`;
  }
  return "***";
}

function isSensitiveKey(key) {
  const normalized = String(key).replace(/-/g, "_").toLowerCase();
  if (NON_SENSITIVE_KEYS.has(normalized)) {
    return false;
  }
  return SENSITIVE_EXACT_KEYS.has(normalized);
}

/**
 * 创建独立的脱敏上下文，避免并发或单测之间的全局状态串扰。
 */
export function createRedactor() {
  const registered = new Set();

  function register(value) {
    if (typeof value !== "string") {
      return;
    }
    const cleaned = value.trim();
    if (cleaned.length < 6) {
      return;
    }
    registered.add(cleaned);
    if (cleaned.toLowerCase().startsWith("bearer") && cleaned.length > 12) {
      registered.add(cleaned.slice(6));
    }
  }

  function registerMany(values) {
    if (!values) {
      return;
    }
    for (const val of values) {
      register(val);
    }
  }

  function clear() {
    registered.clear();
  }

  function collectSecrets(extraSecrets) {
    const all = new Set(registered);
    if (extraSecrets) {
      for (const item of extraSecrets) {
        if (typeof item === "string" && item.trim().length >= 6) {
          const cleaned = item.trim();
          all.add(cleaned);
          if (cleaned.toLowerCase().startsWith("bearer") && cleaned.length > 12) {
            all.add(cleaned.slice(6));
          }
        }
      }
    }
    return Array.from(all).sort((a, b) => b.length - a.length);
  }

  function redactText(text, extraSecrets) {
    if (typeof text !== "string" || !text) {
      return text;
    }
    let out = text;
    for (const secret of collectSecrets(extraSecrets)) {
      if (out.includes(secret)) {
        out = out.split(secret).join("***");
      }
    }
    out = out.replace(BEARER_PATTERN, "bearer***");
    out = out.replace(APPCODE_PATTERN, "APPCODE ***");
    out = out.replace(KV_SECRET_PATTERN, (full, prefix, val) => {
      if (SAFE_KV_LITERALS.has(val)) {
        return full;
      }
      return `${prefix}***`;
    });
    return out;
  }

  function maskSensitive(data, extraSecrets) {
    if (data === null || data === undefined) {
      return data;
    }
    if (typeof data === "string") {
      return redactText(data, extraSecrets);
    }
    if (Array.isArray(data)) {
      return data.map((item) => maskSensitive(item, extraSecrets));
    }
    if (typeof data === "object") {
      const out = {};
      for (const [k, v] of Object.entries(data)) {
        const isPrimitive =
          v === null ||
          v === undefined ||
          (typeof v !== "object" && !Array.isArray(v));
        if (isSensitiveKey(k) && v !== null && v !== undefined && v !== "" && isPrimitive) {
          out[k] = "***";
        } else {
          out[k] = maskSensitive(v, extraSecrets);
        }
      }
      return out;
    }
    return data;
  }

  return {
    register,
    registerMany,
    clear,
    redactText,
    maskSensitive,
    maskMobile,
  };
}
