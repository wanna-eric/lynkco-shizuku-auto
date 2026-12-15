/**
 * 领克 App 协议 API 核心客户端（登录/续期/签到/成长/任务/动态探索文章/两步与三步分享）。
 * 所有网络调用均通过外部注入的 `httpRequest` 适配器完成，天然兼容 Scriptable、各代理客户端与 Node 测试。
 */

import { randomDeviceId16 } from "./crypto.js";
import {
  APP_VERSION,
  BASE_URL,
  IOS_DEVICE_MODEL,
  NATIVE_BASE_URL,
  buildIosSecurityInfo,
  buildIosSignature,
  buildNativeAppHeaders,
  buildNativeSignature,
  buildRequestUrl,
  formatLocalDateTime,
  normalizeBearerToken,
} from "./signature.js";
import {
  applyCapturedOrLoginCredentials,
  applyRefreshedCredentials,
  resolveCredentials,
  resolveSecrets,
} from "./state.js";

export const EP_USER_INFO = "/auth/user/info";
export const EP_REFRESH = "/auth/login/refresh";
export const EP_SECURITY_CONFIG = "/auth/v1/security/config";
export const EP_GEETEST_VALIDATE = "/auth/v1/security/geeTestV4/validate";
export const EP_SEND_SMS = "/auth/login/sliding/sendSms";
export const EP_MOBILE_CODE_LOGIN = "/auth/login/mobileCodeLogin";

export const EP_SIGN_DAY_INFO = "/up/api/v1/user/sign/day/info";
export const EP_SIGN_UPGRADE = "/up/api/v1/user/sign/upgrade";
export const EP_CONTINUE_DAYS = "/up/api/v1/userReward/getContinueDaysAndSignCard";
export const EP_MY_GROWTH = "/app/energy/my/growth";
export const EP_TASK_LIST = "/up/api/v1/userReward/getTaskList";
export const EP_MY_ENERGY = "/app/energy/myEnergy";

export const EP_GET_SHARE_CODE = "/app/v1/task/getShareCode";
export const EP_SHARE_LOOKUP = "/app/v1/task/shareCodeToUserId";
export const EP_SHARE_CHECK = "/app/v1/task/shareContentContectCheck";
export const EP_SHARE_REPORT = "/app/v1/task/shareContentContectReporting";
export const EP_SHARE_REPORTING_SIMPLE = "/app/v1/task/shareReporting";
export const EP_EXPLORE_SQUARE_INDEX = "/app/explore/home-page/square/index2";

export const H5_SHARE_ORIGIN = "https://h5.lynkco.com";
export const DEFAULT_SHARE_ARTICLE_ID = "2075054309774663680";
export const EXPLORE_SQUARE_PAGE_COUNT = 5;
export const TOKEN_CACHE_SAFETY_MARGIN_MS = 60 * 1000;

export function articleShareUrl(articleId) {
  return (
    "https://h5.lynkco.com/app-h5/dist/web/pages/exploration/article/index.html" +
    `?id=${articleId}&isShare=lynkco%3A%2F%2Fwx%2F%3FrouteUrl%3D%2Fpages%2Fexploration%2Farticle%2Findex.js%3Fid%3D${articleId}`
  );
}

/**
 * 递归查找广场文章流中第一篇『文章』类型内容。
 */
export function findArticle(value) {
  if (!value || typeof value !== "object") {
    return {};
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findArticle(item);
      if (found.articleId) {
        return found;
      }
    }
    return {};
  }
  const articleId = value.articleId;
  const contentType = value.contentType || value.contentTypeCode;
  if (articleId && (!contentType || contentType === "文章" || contentType === "article")) {
    return {
      articleId: String(articleId),
      title: String(value.title || ""),
    };
  }
  for (const child of Object.values(value)) {
    const found = findArticle(child);
    if (found.articleId) {
      return found;
    }
  }
  return {};
}

function parseJsonStrict(resp, label) {
  if (resp.json && typeof resp.json === "object") {
    return resp.json;
  }
  try {
    return JSON.parse(resp.text || "");
  } catch {
    const snippet = String(resp.text || "").slice(0, 200);
    throw new Error(`[${label}] 接口未返回有效 JSON（HTTP ${resp.status}），响应体前200字符: ${snippet}`);
  }
}

function parseRefreshResponse(data, fallbackRefreshToken, redactor) {
  if (!data || data.code !== "success") {
    const safe = redactor ? JSON.stringify(redactor.maskSensitive(data)) : "[redacted]";
    throw new Error(
      `refreshToken 续期失败，接口返回: ${safe}。可能是 refreshToken 已过期（约 30 天有效），请重新登录或重新捕获凭据。`
    );
  }
  const tokenDto = (data.data && data.data.centerTokenDto) || {};
  const token = tokenDto.token;
  if (!token) {
    throw new Error("refreshToken 续期响应异常，未找到 centerTokenDto.token 字段");
  }
  const newRefreshToken = tokenDto.refreshToken || fallbackRefreshToken || "";
  if (redactor) {
    redactor.register(token);
    redactor.register(newRefreshToken);
  }
  return {
    token: String(token),
    refreshToken: String(newRefreshToken),
    expireAt: tokenDto.expireAt ?? null,
    refreshExpireAt: tokenDto.refreshExpireAt ?? null,
  };
}

function isRetryableNetworkError(err) {
  if (!err) {
    return false;
  }
  if (err.retryable === true) {
    return true;
  }
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("network") ||
    msg.includes("connection") ||
    msg.includes("econnreset") ||
    msg.includes("socket") ||
    msg.includes("offline")
  );
}

/**
 * 带重试的 HTTP 请求封装：每次重试都会重新调用 `buildHeaders()` 生成全新 nonce 与时间戳签名。
 */
export async function requestWithRetry({
  httpRequest,
  method,
  url,
  buildHeaders,
  body = null,
  retries = 2,
  timeoutMs = 30000,
  retryDelayMs = 3000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onRetry = null,
}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const headers = buildHeaders();
    try {
      return await httpRequest({
        method,
        url,
        headers,
        body,
        timeoutMs,
      });
    } catch (err) {
      lastErr = err;
      if (attempt < retries && isRetryableNetworkError(err)) {
        if (typeof onRetry === "function") {
          onRetry(attempt + 1, retries, err);
        }
        if (retryDelayMs > 0) {
          await sleep(retryDelayMs);
        }
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * 领克 App 协议客户端。
 */
export class LynkCoClient {
  constructor({
    httpRequest,
    secrets,
    deviceId = "",
    token = "",
    redactor = null,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    timeoutMs = 30000,
    retries = 2,
    retryDelayMs = 3000,
    isUsingVpn = false,
    isSetProxy = false,
    logger = null,
  }) {
    if (typeof httpRequest !== "function") {
      throw new Error("LynkCoClient 需要有效的 httpRequest 传输函数");
    }
    this.httpRequest = httpRequest;
    this.secrets = secrets || {};
    this.deviceId = String(deviceId || "").trim();
    this.token = normalizeBearerToken(token);
    this.redactor = redactor;
    this.sleep = sleep;
    this.timeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000;
    this.retries = Number(retries) >= 0 ? Number(retries) : 2;
    this.retryDelayMs = Number(retryDelayMs) >= 0 ? Number(retryDelayMs) : 3000;
    this.isUsingVpn = isUsingVpn;
    this.isSetProxy = isSetProxy;
    this.logger = logger;

    if (this.redactor) {
      this.redactor.registerMany([
        this.token,
        this.secrets.nativeAppSecret,
        this.secrets.nativeAppCode,
        this.secrets.loginAppCode,
      ]);
    }
  }

  setToken(token) {
    this.token = normalizeBearerToken(token);
    if (this.redactor) {
      this.redactor.register(this.token);
    }
  }

  setDeviceId(deviceId) {
    this.deviceId = String(deviceId || "").trim();
  }

  _requireSecret(field, label) {
    const val = String(this.secrets[field] || "").trim();
    if (!val) {
      throw new Error(`未配置 ${label}，请先在配置面板/脚本设置中补齐领克应用签名密钥`);
    }
    return val;
  }

  async _send({
    baseUrl = BASE_URL,
    method,
    path,
    query = null,
    body = null,
    buildHeaders,
    expectStatus2xx = false,
    label = `${method} ${path}`,
  }) {
    const url = buildRequestUrl(baseUrl, path, query);
    const resp = await requestWithRetry({
      httpRequest: this.httpRequest,
      method,
      url,
      body,
      buildHeaders,
      retries: this.retries,
      timeoutMs: this.timeoutMs,
      retryDelayMs: this.retryDelayMs,
      sleep: this.sleep,
      onRetry: (attempt, max, err) => {
        if (this.logger) {
          this.logger.warn(
            `请求超时/断连，重试第 ${attempt}/${max} 次: ${
              this.redactor ? this.redactor.redactText(String(err.message || err)) : err.message
            }`
          );
        }
      },
    });
    if (expectStatus2xx && (resp.status < 200 || resp.status >= 300)) {
      throw new Error(`[${label}] HTTP 状态码异常: ${resp.status}`);
    }
    return parseJsonStrict(resp, label);
  }

  // ------------------------- 登录与 Token 续期 -------------------------

  async refreshTokenByAppCode(refreshTokenValue, deviceId = this.deviceId) {
    const appCode = this._requireSecret("nativeAppCode", "NATIVE_APP_CODE");
    const query = {
      refreshToken: refreshTokenValue,
      deviceId,
      deviceType: "IOS",
      appVersion: APP_VERSION,
    };
    const data = await this._send({
      baseUrl: NATIVE_BASE_URL,
      method: "GET",
      path: EP_REFRESH,
      query,
      expectStatus2xx: true,
      label: "AppCode Refresh",
      buildHeaders: () => ({
        Authorization: `APPCODE ${appCode}`,
        accept: "application/json",
        "content-type": "application/json; charset=UTF-8",
        token: "",
        "x-ca-version": "1",
        ...buildNativeAppHeaders({ deviceId }),
      }),
    });
    return parseRefreshResponse(data, refreshTokenValue, this.redactor);
  }

  async refreshTokenBySignature(refreshTokenValue, deviceId = this.deviceId) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    const query = { deviceId, refreshToken: refreshTokenValue };
    const data = await this._send({
      baseUrl: NATIVE_BASE_URL,
      method: "GET",
      path: EP_REFRESH,
      query,
      expectStatus2xx: true,
      label: "HMAC Refresh",
      buildHeaders: () => ({
        ...buildIosSignature({
          method: "GET",
          path: EP_REFRESH,
          query,
          token: "",
          appKey,
          appSecret,
        }),
        ca_version: "1",
        "x-requiretoken": "false",
        oauth: "false",
        ...buildNativeAppHeaders({ deviceId }),
      }),
    });
    return parseRefreshResponse(data, refreshTokenValue, this.redactor);
  }

  async refreshToken(refreshTokenValue, deviceId = this.deviceId) {
    let appCodeErr = null;
    if (this.secrets.nativeAppCode) {
      try {
        return await this.refreshTokenByAppCode(refreshTokenValue, deviceId);
      } catch (err) {
        appCodeErr = err;
        if (this.logger) {
          this.logger.warn(
            `AppCode 续期失败，自动回退 HMAC 签名方案: ${
              this.redactor ? this.redactor.redactText(String(err.message || err)) : err.message
            }`
          );
        }
      }
    }
    try {
      return await this.refreshTokenBySignature(refreshTokenValue, deviceId);
    } catch (sigErr) {
      const m1 = appCodeErr ? String(appCodeErr.message || appCodeErr) : "未配置 nativeAppCode";
      const m2 = String(sigErr.message || sigErr);
      throw new Error(
        `refreshToken 续期失败，两套认证方案均未成功。方案一(AppCode): ${m1} | 方案二(HMAC签名): ${m2}`
      );
    }
  }

  async getSecurityConfig(deviceId = this.deviceId || randomDeviceId16()) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    const loginAppCode = String(this.secrets.loginAppCode || "").trim();
    const query = { type: "GEE_TEST_V4" };
    return this._send({
      baseUrl: NATIVE_BASE_URL,
      method: "GET",
      path: EP_SECURITY_CONFIG,
      query,
      expectStatus2xx: true,
      label: "Geetest Config",
      buildHeaders: () => {
        const sigHeaders = loginAppCode
          ? buildNativeSignature({
              method: "GET",
              path: EP_SECURITY_CONFIG,
              query,
              accept: "application/json; charset=utf-8",
              contentType: "application/x-www-form-urlencoded; charset=utf-8",
              signatureHeadersOrder: "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
              extraCaHeaders: { "x-ca-appcode": loginAppCode },
              appKey,
              appSecret,
            })
          : buildIosSignature({
              method: "GET",
              path: EP_SECURITY_CONFIG,
              query,
              token: "",
              appKey,
              appSecret,
            });
        return {
          ...sigHeaders,
          ca_version: "1",
          tenantid: "569001643002",
          "x-refresh-token": "true",
          ...buildNativeAppHeaders({ deviceId }),
        };
      },
    });
  }

  async validateGeetest(
    deviceId,
    { lotNumber, captchaOutput, passToken, genTime, scene = "mobileLoginSendsms" }
  ) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    const loginAppCode = String(this.secrets.loginAppCode || "").trim();
    const body = JSON.stringify({
      passToken,
      lotNumber,
      genTime,
      captchaOutput,
      scene,
    });
    return this._send({
      baseUrl: NATIVE_BASE_URL,
      method: "POST",
      path: EP_GEETEST_VALIDATE,
      body,
      expectStatus2xx: true,
      label: "Geetest Validate",
      buildHeaders: () => {
        const sigHeaders = loginAppCode
          ? buildNativeSignature({
              method: "POST",
              path: EP_GEETEST_VALIDATE,
              accept: "application/json; charset=utf-8",
              contentType: "application/json; charset=utf-8",
              signatureHeadersOrder: "x-ca-appcode,x-ca-nonce,x-ca-key,x-ca-timestamp",
              body,
              extraCaHeaders: { "x-ca-appcode": loginAppCode },
              appKey,
              appSecret,
            })
          : buildIosSignature({
              method: "POST",
              path: EP_GEETEST_VALIDATE,
              body,
              token: "",
              appKey,
              appSecret,
            });
        return {
          ...sigHeaders,
          ca_version: "1",
          tenantid: "569001643002",
          "x-refresh-token": "true",
          ...buildNativeAppHeaders({ deviceId }),
        };
      },
    });
  }

  async sendLoginSms(deviceId, mobile, certifyId) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    const body = JSON.stringify({ mobile, challenge: certifyId });
    return this._send({
      baseUrl: NATIVE_BASE_URL,
      method: "POST",
      path: EP_SEND_SMS,
      body,
      expectStatus2xx: true,
      label: "Send SMS",
      buildHeaders: () => ({
        ...buildIosSignature({
          method: "POST",
          path: EP_SEND_SMS,
          body,
          accept: "application/json",
          contentType: "application/json; charset=UTF-8",
          appKey,
          appSecret,
        }),
        ca_version: "1",
        ...buildNativeAppHeaders({ deviceId }),
      }),
    });
  }

  async loginByMobileCode(deviceId, mobile, verificationCode) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    const query = {
      deviceType: "IOS",
      appVersion: APP_VERSION,
      hardwareDeviceId: deviceId,
      mobile,
      deviceModel: IOS_DEVICE_MODEL,
      verificationCode,
    };
    const body = "{}";
    const data = await this._send({
      baseUrl: NATIVE_BASE_URL,
      method: "POST",
      path: EP_MOBILE_CODE_LOGIN,
      query,
      body,
      expectStatus2xx: true,
      label: "Mobile Login",
      buildHeaders: () => ({
        ...buildIosSignature({
          method: "POST",
          path: EP_MOBILE_CODE_LOGIN,
          query,
          body,
          accept: "application/json",
          contentType: "application/json; charset=UTF-8",
          appKey,
          appSecret,
        }),
        certifyid: "",
        ca_version: "1",
        ...buildNativeAppHeaders({ deviceId }),
      }),
    });
    const parsed = parseRefreshResponse(data, "", this.redactor);
    return { ...parsed, deviceId };
  }

  // ------------------------- 每日签到与状态查询 -------------------------

  _signedGatewayRequest({ method, path, query = null, body = null, extraHeaders = null, includeTokenInNativeHeaders = false }) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    if (!this.token) {
      throw new Error("token 不能为空");
    }
    return this._send({
      baseUrl: BASE_URL,
      method,
      path,
      query,
      body,
      buildHeaders: () => ({
        ...buildIosSignature({
          method,
          path,
          token: this.token,
          query,
          body,
          accept: "application/json",
          contentType: "application/json; charset=UTF-8",
          appKey,
          appSecret,
        }),
        ca_version: "1",
        "x-requiretoken": "false",
        ...buildNativeAppHeaders({
          deviceId: this.deviceId,
          token: includeTokenInNativeHeaders ? this.token : "",
        }),
        ...(extraHeaders || {}),
      }),
    });
  }

  async getMyEnergy() {
    return this._signedGatewayRequest({ method: "GET", path: EP_MY_ENERGY });
  }

  async getSignDayInfo() {
    return this._signedGatewayRequest({ method: "GET", path: EP_SIGN_DAY_INFO });
  }

  async doSign() {
    return this._signedGatewayRequest({
      method: "POST",
      path: EP_SIGN_UPGRADE,
      body: "{}",
    });
  }

  async getContinueDays() {
    return this._signedGatewayRequest({ method: "GET", path: EP_CONTINUE_DAYS });
  }

  async getGrowth() {
    return this._signedGatewayRequest({ method: "GET", path: EP_MY_GROWTH });
  }

  async getTaskList() {
    return this._signedGatewayRequest({ method: "GET", path: EP_TASK_LIST });
  }

  // ------------------------- 每日文章分享 -------------------------

  async _h5Request({ method, path, query = null, jsonBody = null, extraHeaders = null }) {
    const body = jsonBody !== null ? JSON.stringify(jsonBody) : null;
    return this._signedGatewayRequest({
      method,
      path,
      query,
      body,
      includeTokenInNativeHeaders: true,
      extraHeaders: {
        Origin: "https://h5.lynkco.cn",
        Referer: "https://h5.lynkco.cn/",
        ...(extraHeaders || {}),
      },
    });
  }

  async _nativeShareRequest({ method, path, query = null, extraHeaders = null }) {
    const appKey = this._requireSecret("nativeAppKey", "NATIVE_APP_KEY");
    const appSecret = this._requireSecret("nativeAppSecret", "NATIVE_APP_SECRET");
    return this._send({
      baseUrl: BASE_URL,
      method,
      path,
      query,
      buildHeaders: () => ({
        ...buildIosSignature({
          method,
          path,
          token: this.token,
          query,
          accept: "application/json",
          contentType: "application/json; charset=UTF-8",
          appKey,
          appSecret,
        }),
        ca_version: "1",
        appversion: APP_VERSION,
        ...buildNativeAppHeaders({ deviceId: this.deviceId, token: this.token }),
        ...(extraHeaders || {}),
      }),
    });
  }

  async getLatestArticle() {
    for (let pageNo = 1; pageNo <= EXPLORE_SQUARE_PAGE_COUNT; pageNo++) {
      try {
        const respJson = await this._h5Request({
          method: "POST",
          path: EP_EXPLORE_SQUARE_INDEX,
          jsonBody: {
            dynamicSort: "new",
            uniqueId: "",
            refreshType: "MORE",
            pageNo,
          },
        });
        const found = findArticle(respJson);
        if (found.articleId) {
          return found;
        }
      } catch (err) {
        if (this.logger) {
          this.logger.warn(`拉取第 ${pageNo} 页广场文章异常: ${err.message || err}`);
        }
      }
    }
    return {};
  }

  async getShareCode(articleId = DEFAULT_SHARE_ARTICLE_ID, accountId = "") {
    const targetArticle = articleId || DEFAULT_SHARE_ARTICLE_ID;
    const riskRequestInfo = JSON.stringify({
      openTimeStamp: formatLocalDateTime(),
      shareContentType: 1,
      shareContentURL: articleShareUrl(targetArticle),
    });
    const extraHeaders = {
      risk_type: "1",
      risk_request_info: riskRequestInfo,
      sweet_security_info: buildIosSecurityInfo({
        deviceId: this.deviceId,
        isUsingVpn: this.isUsingVpn,
        isSetProxy: this.isSetProxy,
      }),
      os: "13",
    };
    if (accountId) {
      extraHeaders.gl_user_id = accountId;
    }
    return this._nativeShareRequest({
      method: "GET",
      path: EP_GET_SHARE_CODE,
      extraHeaders,
    });
  }

  async shareReporting(
    shareCode,
    businessNo = DEFAULT_SHARE_ARTICLE_ID,
    firstClassification = "文章",
    secondClassification = ""
  ) {
    return this._h5Request({
      method: "POST",
      path: EP_SHARE_REPORTING_SIMPLE,
      query: { shareCode },
      jsonBody: {
        businessNo: businessNo || DEFAULT_SHARE_ARTICLE_ID,
        eventData: {
          firstClassification,
          secondClassification,
        },
      },
      extraHeaders: {
        Origin: H5_SHARE_ORIGIN,
        Referer: `${H5_SHARE_ORIGIN}/`,
      },
    });
  }

  async shareLookup(shareCode) {
    return this._h5Request({
      method: "POST",
      path: EP_SHARE_LOOKUP,
      jsonBody: { shareCode },
    });
  }

  async shareCheck(contentId, shareCode) {
    return this._h5Request({
      method: "POST",
      path: EP_SHARE_CHECK,
      jsonBody: { contentId, shareCode },
    });
  }

  async shareReport(contentId, shareCode) {
    return this._h5Request({
      method: "POST",
      path: EP_SHARE_REPORT,
      jsonBody: { contentId, shareCode },
    });
  }

  async doShare({
    articleId = "",
    accountId = "",
    contentId = "",
    useSimple = true,
  } = {}) {
    let targetArticleId = articleId;
    let articleTitle = "";
    if (!targetArticleId) {
      const latest = await this.getLatestArticle();
      targetArticleId = latest.articleId || DEFAULT_SHARE_ARTICLE_ID;
      articleTitle = latest.title || "";
    }

    const isAlreadyDoneMsg = (msg) =>
      ["已分享", "已领取", "今日已", "已结束"].some((kw) => String(msg || "").includes(kw));

    if (useSimple) {
      try {
        const codeInfo = await this.getShareCode(targetArticleId, accountId);
        const shareCode = (codeInfo && codeInfo.data) || "";
        if (!shareCode) {
          throw new Error("getShareCode 未返回有效 shareCode");
        }
        const result = await this.shareReporting(shareCode, targetArticleId);
        const codeStr = String((result && result.code) ?? "");
        const msg = String((result && result.message) || "");
        if (codeStr === "200" || codeStr === "success" || isAlreadyDoneMsg(msg)) {
          return {
            ok: true,
            via: "simple",
            articleId: targetArticleId,
            articleTitle,
            detail: { getShareCode: codeInfo, shareReporting: result },
          };
        }
        if (!contentId) {
          return {
            ok: false,
            via: "simple",
            articleId: targetArticleId,
            articleTitle,
            detail: { message: msg || `分享上报返回 code=${codeStr}`, shareReporting: result },
          };
        }
      } catch (err) {
        if (!contentId) {
          return {
            ok: false,
            via: "simple",
            articleId: targetArticleId,
            articleTitle,
            detail: { message: `简化两步法失败: ${err.message || err}` },
          };
        }
      }
    }

    if (!contentId) {
      return {
        ok: false,
        via: "simple",
        articleId: targetArticleId,
        articleTitle,
        detail: { message: "简化两步法未成功，且未提供 contentId 无法回退三步法" },
      };
    }

    let shareCodeForFull = "";
    try {
      const info = await this.getShareCode(targetArticleId, accountId);
      shareCodeForFull = (info && info.data) || "";
    } catch {
      // 保留空串交给后端错误透传
    }
    const lookup = await this.shareLookup(shareCodeForFull);
    const check = await this.shareCheck(contentId, shareCodeForFull);
    const report = await this.shareReport(contentId, shareCodeForFull);
    const codeStr = String((report && report.code) ?? "");
    const msg = String((report && report.message) || "");
    const ok = codeStr === "200" || codeStr === "success" || isAlreadyDoneMsg(msg);
    return {
      ok,
      via: "full",
      articleId: targetArticleId,
      articleTitle,
      detail: { lookup, check, report },
    };
  }
}

/**
 * 统一 Token 加载与自动续期（带过期缓存与防回退持久化）。
 */
export async function loadOrRefreshToken({
  config,
  state,
  saveState,
  httpRequest,
  redactor = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs = Date.now(),
  forceRefresh = false,
  logger = null,
}) {
  const secrets = resolveSecrets(config);
  const resolved = resolveCredentials(config, state);
  let activeState = resolved.state;
  if (resolved.mutated && typeof saveState === "function") {
    await saveState(activeState);
  }

  if (redactor) {
    redactor.registerMany([
      resolved.refreshToken,
      resolved.token,
      secrets.nativeAppSecret,
      secrets.nativeAppCode,
      secrets.loginAppCode,
    ]);
  }

  // 1. 优先命中未过期缓存 token（距过期剩余 > 60 秒）
  if (!forceRefresh && resolved.stateToken && resolved.tokenExpireAt) {
    const remainMs = Number(resolved.tokenExpireAt) - Number(nowMs);
    if (Number.isFinite(remainMs) && remainMs > TOKEN_CACHE_SAFETY_MARGIN_MS) {
      if (logger) {
        logger.info(`命中缓存 token（距过期约 ${Math.floor(remainMs / 1000)} 秒），跳过续期。`);
      }
      return {
        token: normalizeBearerToken(resolved.stateToken),
        deviceId: resolved.deviceId,
        state: activeState,
        source: "cache",
      };
    }
  }

  // 2. 使用 refreshToken + deviceId 自动续期
  if (resolved.refreshToken && resolved.deviceId) {
    const client = new LynkCoClient({
      httpRequest,
      secrets,
      deviceId: resolved.deviceId,
      redactor,
      sleep,
      timeoutMs: config.timeoutMs,
      retries: config.retries,
      logger,
    });
    try {
      const refreshed = await client.refreshToken(resolved.refreshToken, resolved.deviceId);
      activeState = applyRefreshedCredentials(activeState, refreshed, resolved.deviceId);
      if (typeof saveState === "function") {
        await saveState(activeState);
      }
      if (logger) {
        logger.info("已通过 refreshToken 自动续期并持久化最新凭据。");
      }
      return {
        token: normalizeBearerToken(refreshed.token),
        deviceId: resolved.deviceId,
        state: activeState,
        source: "refresh",
      };
    } catch (err) {
      if (logger) {
        logger.warn(
          `refreshToken 自动续期失败，尝试回退静态 token: ${
            redactor ? redactor.redactText(String(err.message || err)) : err.message
          }`
        );
      }
      if (!resolved.token) {
        throw err;
      }
    }
  }

  // 3. 回退静态 token
  if (resolved.token) {
    return {
      token: normalizeBearerToken(resolved.token),
      deviceId: resolved.deviceId,
      state: activeState,
      source: "static",
    };
  }

  throw new Error(
    "未找到有效的领克凭据。请先配置 refreshToken + deviceId，或在 Scriptable 中使用「短信+滑块登录」/ 在代理工具中开启一次 MITM 自动捕获。"
  );
}

/**
 * 构造移动端自适应的极验 v4 滑块验证 HTML（供 Scriptable 内置 WebView 使用）。
 */
export function buildGeetestMobileHtml({
  apiServer = "https://captcha4.geely.com",
  captchaId,
  scene = "mobileLoginSendsms",
}) {
  const safeApiServer = String(apiServer || "https://captcha4.geely.com").replace(/\/+$/, "");
  const host = safeApiServer.replace(/^https?:\/\//i, "");
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>领克登录 · 滑块验证</title>
<script src="${esc(safeApiServer)}/www/gt4.js"></script>
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #0f172a; color: #f8fafc;
         display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; box-sizing: border-box; }
  h2 { font-size: 18px; margin: 0 0 8px; }
  p { font-size: 13px; color: #94a3b8; margin: 0 0 20px; text-align: center; }
  #status { margin-top: 16px; font-size: 14px; color: #4ade80; text-align: center; }
  #err { margin-top: 16px; font-size: 14px; color: #f87171; display: none; text-align: center; }
  button { margin-top: 14px; padding: 10px 18px; border: 0; border-radius: 10px; background: #3b82f6; color: #fff; font-size: 15px; }
</style>
</head>
<body>
  <h2>领克 App 短信登录验证</h2>
  <p>请完成下方极验滑块，通过后点击右上角「完成」即可自动发短信。</p>
  <div id="captcha-box"></div>
  <div id="status"></div>
  <div id="err">加载极验组件失败，请检查网络后重试。</div>
<script>
  window.__GEETEST_RESULT__ = null;
  var cfg = {
    captchaId: ${JSON.stringify(String(captchaId || ""))},
    apiServers: [${JSON.stringify(host)}],
    protocol: "https://"
  };
  if (typeof initGeetest === "function") {
    initGeetest(cfg, function (captchaObj) {
      captchaObj.onSuccess(function () {
        var r = captchaObj.getValidate();
        window.__GEETEST_RESULT__ = {
          lotNumber: r.lot_number,
          captchaOutput: r.captcha_output,
          passToken: r.pass_token,
          genTime: r.gen_time,
          scene: ${JSON.stringify(String(scene))}
        };
        document.getElementById("status").textContent = "滑块验证已通过！请点击左上角/右上角关闭窗口以自动发送短信。";
        window.location.href = "lynkco-geetest://done?data=" + encodeURIComponent(JSON.stringify(window.__GEETEST_RESULT__));
      });
      captchaObj.onError(function () {
        document.getElementById("err").style.display = "block";
      });
      captchaObj.onClose(function () {
        document.getElementById("captcha-box").innerHTML = '<button onclick="window.__c.showBox()">重新打开滑块</button>';
      });
      window.__c = captchaObj;
      captchaObj.appendTo("#captcha-box");
      captchaObj.showBox();
    });
  } else {
    document.getElementById("err").style.display = "block";
  }
</script>
</body>
</html>`;
}

export { applyCapturedOrLoginCredentials };
