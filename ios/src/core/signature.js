/**
 * 阿里云 API 网关 HMAC-SHA256 签名与领克 App iOS 原生请求头构造模块。
 * 与 `src/lynkco/common.py` 逐字节对齐，并由 `ios/tests/crypto_and_signature.test.mjs` 做跨语言验证。
 */

import { hmacSha256Base64, md5Base64, randomUuidV4 } from "./crypto.js";

export const BASE_URL = "https://app-api-gw-toc.lynkco.com";
export const NATIVE_BASE_URL = "https://app-services.lynkco.com.cn";
export const NATIVE_APP_UA = "CA_iOS_SDK_2.0";

export const APP_VERSION = "4.2.8";
export const APP_BUILD = "40208072";
export const IOS_DEVICE_NAME = "iPhone";
export const IOS_DEVICE_MODEL = "iPhone 15 Pro";
export const IOS_OS_VERSION = "27.0.1";
export const IOS_SIGNATURE_HEADERS =
  "X-Ca-Key,X-Ca-Nonce,X-Ca-Signature-Method,X-Ca-Timestamp,X-Ca-Version,token";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * 格式化 RFC 1123 GMT 时间戳，与 Python `time.strftime("%a, %d %b %Y %H:%M:%S GMT", gmtime)` 一致。
 * @param {Date} [date]
 * @returns {string}
 */
export function formatGmtDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad2 = (n) => String(n).padStart(2, "0");
  return (
    `${WEEKDAYS[d.getUTCDay()]}, ${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ` +
    `${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} GMT`
  );
}

/**
 * 格式化本地（或东八区）`YYYY-MM-DD HH:MM:SS` 时间戳，用于 `openTimeStamp`。
 * @param {Date} [date]
 * @returns {string}
 */
export function formatLocalDateTime(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad2 = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

/**
 * 将布尔配置归一化为字符串 `"true"` 或 `"false"`。
 * @param {unknown} value
 * @param {boolean} [defaultVal=false]
 * @returns {"true" | "false"}
 */
export function normalizeBoolString(value, defaultVal = false) {
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) {
    return defaultVal ? "true" : "false";
  }
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") {
    return "true";
  }
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") {
    return "false";
  }
  return defaultVal ? "true" : "false";
}

/**
 * 规范化 Bearer token（若缺失前缀则自动补齐 `bearer`）。
 * @param {string} token
 * @returns {string}
 */
export function normalizeBearerToken(token) {
  const cleaned = String(token ?? "").trim();
  if (!cleaned) {
    return "";
  }
  return cleaned.toLowerCase().startsWith("bearer") ? cleaned : `bearer${cleaned}`;
}

/**
 * 构造通用原生 App 请求头集合。
 */
export function buildNativeAppHeaders({
  deviceId = "",
  token = "",
  accountId = "",
  extra = null,
} = {}) {
  const headers = {
    "User-Agent": NATIVE_APP_UA,
    appVersionCode: APP_VERSION,
    appVersionName: APP_BUILD,
    publicPlatform: "iOS",
    gl_dev_name: IOS_DEVICE_NAME,
    gl_dev_model: IOS_DEVICE_MODEL,
    gl_dev_brand: "Apple",
    gl_dev_platform: "iOS",
    gl_os_version: IOS_OS_VERSION,
    gl_app_version: APP_VERSION,
    gl_app_build: APP_BUILD,
    gl_dev_id: String(deviceId ?? "").trim(),
  };
  if (token) {
    headers.svcsid = token;
  }
  if (accountId) {
    headers.gl_user_id = accountId;
  }
  if (extra && typeof extra === "object") {
    Object.assign(headers, extra);
  }
  return headers;
}

/**
 * 构造分享接口所需的非敏感风控元数据 JSON。
 * `isUsingVpn` / `isSetProxy` 默认 `"false"`，避免硬编码 true 触发风控。
 */
export function buildIosSecurityInfo({
  deviceId = "",
  isUsingVpn = false,
  isSetProxy = false,
} = {}) {
  const devId = String(deviceId ?? "").trim();
  return JSON.stringify({
    osVersion: IOS_OS_VERSION,
    platform: "ios",
    os: "iOS",
    brand: "Apple",
    model: IOS_DEVICE_MODEL,
    appVersion: APP_VERSION,
    isUsingVpn: normalizeBoolString(isUsingVpn, false),
    isSetProxy: normalizeBoolString(isSetProxy, false),
    isJailbreak: "false",
    isCharging: "4",
    battery: "95",
    networkType: "NETWORK_5G",
    screenResolution: "1179 * 2556",
    channel: "ios%E5%AE%98%E6%96%B9",
    geelyDeviceId: devId,
    deviceUUID: devId,
    deviceToken: "",
  });
}

/**
 * 构造按字典序拼接的查询字符串（忽略 null/undefined/空串），对齐 Python `build_native_signature`。
 * 注意：签名串使用未 URL 编码的原始值（与 Python `f"{k}={v}"` 保持一致）。
 * @param {Record<string, unknown> | null | undefined} query
 * @returns {string}
 */
export function buildSortedRawQuery(query) {
  if (!query || typeof query !== "object") {
    return "";
  }
  const keys = Object.keys(query).sort();
  const pairs = [];
  for (const k of keys) {
    const v = query[k];
    if (v !== null && v !== undefined && v !== "") {
      pairs.push(`${k}=${String(v)}`);
    }
  }
  return pairs.join("&");
}

/**
 * 构造实际发送的 URL（带标准 URL 编码 query 参数）。
 * @param {string} baseUrl
 * @param {string} path
 * @param {Record<string, unknown> | null | undefined} query
 * @returns {string}
 */
export function buildRequestUrl(baseUrl, path, query) {
  const url = `${baseUrl}${path}`;
  if (!query || typeof query !== "object") {
    return url;
  }
  const parts = [];
  for (const [k, v] of Object.entries(query)) {
    if (v !== null && v !== undefined) {
      parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
  }
  if (parts.length === 0) {
    return url;
  }
  return url.includes("?") ? `${url}&${parts.join("&")}` : `${url}?${parts.join("&")}`;
}

/**
 * 阿里云 API 网关标准 HMAC-SHA256 请求签名：
 * METHOD\nAccept\nContent-MD5\nContent-Type\nDate\n(header:value\n)*path(?sorted_query)
 */
export function buildNativeSignature({
  method,
  path,
  query = null,
  accept = "application/json; charset=utf-8",
  contentType = "application/x-www-form-urlencoded; charset=utf-8",
  signatureHeadersOrder = "x-ca-nonce,x-ca-timestamp,x-ca-key",
  body = null,
  extraCaHeaders = null,
  signatureHeaderItems = null,
  appKey = "",
  appSecret = "",
  nonce = "",
  timestamp = "",
  dateStr = "",
}) {
  if (!appSecret) {
    throw new Error("缺少 NATIVE_APP_SECRET，无法生成阿里云 API 网关签名");
  }
  const resolvedNonce = nonce || randomUuidV4();
  const resolvedTimestamp = timestamp || String(Date.now());
  const resolvedDate = dateStr || formatGmtDate();

  let contentMd5 = "";
  if (body !== null && body !== undefined && body.length > 0) {
    contentMd5 = md5Base64(body);
  }

  const parts = [
    String(method || "GET").toUpperCase(),
    "\n",
    accept,
    "\n",
    contentMd5,
    "\n",
    contentType,
    "\n",
    resolvedDate,
    "\n",
  ];

  const resultHeaders = {};
  if (signatureHeaderItems !== null && signatureHeaderItems !== undefined) {
    const items =
      typeof signatureHeaderItems === "function"
        ? signatureHeaderItems(resolvedNonce, resolvedTimestamp)
        : signatureHeaderItems;
    for (const [headerName, headerVal] of items) {
      parts.push(`${headerName}:${headerVal}`);
      parts.push("\n");
      resultHeaders[headerName] = headerVal;
    }
  } else {
    if (!appKey) {
      throw new Error("缺少 NATIVE_APP_KEY，无法生成阿里云 API 网关签名");
    }
    const caHeaders = {
      "x-ca-key": appKey,
      "x-ca-nonce": resolvedNonce,
      "x-ca-timestamp": resolvedTimestamp,
    };
    if (extraCaHeaders && typeof extraCaHeaders === "object") {
      Object.assign(caHeaders, extraCaHeaders);
    }
    for (const k of Object.keys(caHeaders).sort()) {
      parts.push(`${k}:${caHeaders[k]}`);
      parts.push("\n");
    }
    Object.assign(resultHeaders, caHeaders);
  }

  parts.push(path);
  const sortedQuery = buildSortedRawQuery(query);
  if (sortedQuery) {
    parts.push("?");
    parts.push(sortedQuery);
  }

  const stringToSign = parts.join("");
  const signature = hmacSha256Base64(appSecret, stringToSign);

  const result = {
    ...resultHeaders,
    "x-ca-signature-headers": signatureHeadersOrder,
    "x-ca-signature": signature,
    date: resolvedDate,
    accept,
    "content-type": contentType,
  };
  if (contentMd5) {
    result["content-md5"] = contentMd5;
  }
  return result;
}

/**
 * 构造领克 App iOS 网关标准签名请求头集合。
 */
export function buildIosSignature({
  method,
  path,
  token = "",
  query = null,
  body = null,
  accept = "application/json",
  contentType = "application/json; charset=UTF-8",
  appKey = "",
  appSecret = "",
  nonce = "",
  timestamp = "",
  dateStr = "",
}) {
  if (!appKey) {
    throw new Error("缺少 NATIVE_APP_KEY，无法生成 iOS 网关签名");
  }
  const normalizedToken = token || "";
  return buildNativeSignature({
    method,
    path,
    query,
    accept,
    contentType,
    body,
    signatureHeadersOrder: IOS_SIGNATURE_HEADERS,
    signatureHeaderItems: (curNonce, curTimestamp) => [
      ["X-Ca-Key", appKey],
      ["X-Ca-Nonce", curNonce],
      ["X-Ca-Signature-Method", "HmacSHA256"],
      ["X-Ca-Timestamp", curTimestamp],
      ["X-Ca-Version", "1"],
      ["token", normalizedToken],
    ],
    appKey,
    appSecret,
    nonce,
    timestamp,
    dateStr,
  });
}
