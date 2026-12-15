/**
 * 代理工具 MITM 凭据自动捕获解析模块（纯函数，无宿主耦合）：
 * - 从领克 App 发起的登录（mobileCodeLogin）、续期（/auth/login/refresh）响应与业务请求头中，
 *   无感提取 refreshToken、token、deviceId、expireAt 与可选应用头（X-Ca-Key / APPCODE）；
 * - 全部对外提示摘要强制脱敏，绝不在通知中展示任何明文 Token 或密钥。
 */

import { normalizeBearerToken } from "./signature.js";

function parseQueryParams(url) {
  const out = {};
  const qIndex = String(url || "").indexOf("?");
  if (qIndex < 0) {
    return out;
  }
  const queryStr = String(url).slice(qIndex + 1).split("#")[0];
  for (const pair of queryStr.split("&")) {
    if (!pair) {
      continue;
    }
    const eq = pair.indexOf("=");
    const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
    const rawVal = eq >= 0 ? pair.slice(eq + 1) : "";
    try {
      const k = decodeURIComponent(rawKey).trim();
      const v = decodeURIComponent(rawVal).trim();
      if (k && v) {
        out[k] = v;
      }
    } catch {
      if (rawKey && rawVal) {
        out[rawKey] = rawVal;
      }
    }
  }
  return out;
}

function getHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== "object") {
    return "";
  }
  const target = String(name).toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === target && v !== undefined && v !== null) {
      return String(v).trim();
    }
  }
  return "";
}

/**
 * 解析一条被 MITM 拦截的领克请求/响应，提取可用凭据字段。
 * @param {{ url?: string, requestHeaders?: Record<string, string>, responseBody?: string | object }} input
 */
export function extractCapturedCredentials({
  url = "",
  requestHeaders = {},
  responseBody = "",
} = {}) {
  const fields = {};
  const updatedKeys = [];
  const urlStr = String(url || "");
  const query = parseQueryParams(urlStr);

  // 1. 提取 deviceId（优先 URL query 的 deviceId / hardwareDeviceId，其次请求头 gl_dev_id）
  const deviceId =
    query.deviceId ||
    query.hardwareDeviceId ||
    getHeaderCaseInsensitive(requestHeaders, "gl_dev_id");
  if (deviceId) {
    fields.deviceId = deviceId;
    updatedKeys.push("deviceId");
  }

  // 2. 从请求查询参数捕获 refreshToken（如触发 /auth/login/refresh 时）
  if (query.refreshToken) {
    fields.refreshToken = normalizeBearerToken(query.refreshToken);
    updatedKeys.push("refreshToken");
  }

  // 3. 从响应体提取 centerTokenDto（mobileCodeLogin 或 refresh 响应）
  if (responseBody) {
    let parsed = null;
    if (typeof responseBody === "string") {
      try {
        parsed = JSON.parse(responseBody);
      } catch {
        parsed = null;
      }
    } else if (typeof responseBody === "object") {
      parsed = responseBody;
    }
    const dto =
      (parsed && parsed.data && parsed.data.centerTokenDto) ||
      (parsed && parsed.centerTokenDto) ||
      (parsed && parsed.data && (parsed.data.refreshToken || parsed.data.token)
        ? parsed.data
        : null);
    if (dto && typeof dto === "object") {
      if (dto.refreshToken) {
        fields.refreshToken = normalizeBearerToken(dto.refreshToken);
        if (!updatedKeys.includes("refreshToken")) {
          updatedKeys.push("refreshToken");
        }
      }
      if (dto.token) {
        fields.token = normalizeBearerToken(dto.token);
        updatedKeys.push("token");
      }
      if (dto.expireAt !== undefined && dto.expireAt !== null) {
        fields.expireAt = dto.expireAt;
      }
      if (dto.refreshExpireAt !== undefined && dto.refreshExpireAt !== null) {
        fields.refreshExpireAt = dto.refreshExpireAt;
      }
    }
  }

  // 4. 若响应体没有 token，尝试从业务请求头抓取兜底 token
  if (!fields.token) {
    const reqToken =
      getHeaderCaseInsensitive(requestHeaders, "token") ||
      getHeaderCaseInsensitive(requestHeaders, "svcsid");
    if (reqToken && reqToken.length >= 12) {
      fields.token = normalizeBearerToken(reqToken);
      updatedKeys.push("token");
    }
  }

  // 5. 顺带提取非个人应用级公开标识（X-Ca-Key 与 APPCODE），辅助用户减少手填项
  const caKey = getHeaderCaseInsensitive(requestHeaders, "x-ca-key");
  if (caKey && /^\d{6,12}$/.test(caKey)) {
    fields.nativeAppKey = caKey;
    updatedKeys.push("nativeAppKey");
  }
  const authHeader = getHeaderCaseInsensitive(requestHeaders, "authorization");
  const appCodeMatch = /^APPCODE\s+([0-9A-Za-z._-]{8,})$/i.exec(authHeader);
  if (appCodeMatch && urlStr.includes("/auth/login/refresh")) {
    fields.nativeAppCode = appCodeMatch[1];
    updatedKeys.push("nativeAppCode");
  }

  const hasCredential = Boolean(fields.refreshToken || fields.token);
  const summaryParts = [];
  if (fields.refreshToken) summaryParts.push("refreshToken(30天自动续期)");
  if (fields.deviceId) summaryParts.push("deviceId");
  if (fields.token) summaryParts.push("token");
  if (fields.nativeAppKey) summaryParts.push("nativeAppKey");
  if (fields.nativeAppCode) summaryParts.push("nativeAppCode");

  return {
    matched: hasCredential || Boolean(fields.deviceId),
    hasRefreshToken: Boolean(fields.refreshToken),
    hasCredential,
    fields,
    updatedKeys,
    summary: summaryParts.length > 0 ? `已捕获: ${summaryParts.join("、")}` : "未命中领克凭据字段",
  };
}
