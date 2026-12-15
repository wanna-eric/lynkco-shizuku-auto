/**
 * iOS 代理客户端 MITM 自动凭据捕获脚本（兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket）：
 * - 拦截领克 App 发出的登录/续期响应与业务请求头，无感提取 refreshToken、token、deviceId 及应用公开头；
 * - 使用 SHA-256 指纹去重通知，避免刷屏，且绝不阻断领克 App 正常流量。
 */

import { extractCapturedCredentials } from "../core/capture.js";
import { sha256Hex } from "../core/crypto.js";
import { applyCapturedOrLoginCredentials } from "../core/state.js";
import { STORE_KEYS, createProxyEnv } from "./proxy_env.js";

export function runProxyCaptureMain(g = globalThis) {
  const env = createProxyEnv(g);
  try {
    const req = typeof g.$request !== "undefined" && g.$request ? g.$request : {};
    const resp = typeof g.$response !== "undefined" && g.$response ? g.$response : {};

    const extracted = extractCapturedCredentials({
      url: req.url || "",
      requestHeaders: req.headers || {},
      responseBody: resp.body || "",
    });

    if (!extracted.matched) {
      return env.done({});
    }

    const currentConfig = env.loadConfig();
    const currentState = env.loadState();

    // 同步保存捕获到的非敏感应用公开标识（若尚未手动配置）
    const configPatch = {};
    if (extracted.fields.nativeAppKey && !currentConfig.nativeAppKey) {
      configPatch.nativeAppKey = extracted.fields.nativeAppKey;
    }
    if (extracted.fields.nativeAppCode && !currentConfig.nativeAppCode) {
      configPatch.nativeAppCode = extracted.fields.nativeAppCode;
    }
    if (extracted.fields.deviceId) {
      configPatch.deviceId = extracted.fields.deviceId;
    }
    if (extracted.fields.refreshToken) {
      configPatch.refreshToken = extracted.fields.refreshToken;
    }
    if (Object.keys(configPatch).length > 0) {
      env.saveConfigPatch(configPatch);
    }

    // 原子更新运行态状态（防旧配置回退）
    if (extracted.hasCredential || extracted.fields.deviceId) {
      const nextState = applyCapturedOrLoginCredentials(currentState, extracted.fields, {
        source: "mitm_capture",
        configRefreshToken: extracted.fields.refreshToken || currentConfig.refreshToken,
      });
      env.saveState(nextState);
    }

    // 基于脱敏指纹去重提示：仅在捕获到新 refreshToken 或首次捕获到关键字段时通知用户
    const fpMaterial = `${extracted.fields.refreshToken || ""}|${extracted.fields.deviceId || ""}|${
      extracted.fields.nativeAppKey || ""
    }`;
    const nextFp = sha256Hex(fpMaterial);
    const prevFp = env.readStore(STORE_KEYS.CAPTURE_FP);
    if (nextFp && nextFp !== prevFp && (extracted.hasRefreshToken || extracted.fields.deviceId)) {
      env.writeStore(STORE_KEYS.CAPTURE_FP, nextFp);
      env.notify(
        "领克自动签到 · 凭据捕获成功",
        extracted.summary,
        extracted.hasRefreshToken
          ? "已自动保存 30 天 RefreshToken，现在可以关闭 HTTPS 解密(MITM)了！"
          : "已捕获设备标识；如需自动续期，请在开启 MITM 时退出并重新登录一次领克 App。"
      );
      env.log(`MITM 捕获更新: ${extracted.summary}`);
    }
  } catch (err) {
    env.log(`[CAPTURE-WARN] ${err && err.message ? err.message : err}`);
  }
  return env.done({});
}
