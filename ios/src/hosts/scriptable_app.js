/**
 * Scriptable（iOS App Store 免费正版宿主）全功能入口：
 * - 零付费、免 Mac、免开发者账号、永不掉签；
 * - 敏感凭据与密钥加密存储于 iOS 系统 Keychain，非敏感脱敏摘要缓存于本地/iCloud 文件供桌面小组件秒开；
 * - 4 种运行形态自动识别：
 *   1. 快捷指令 / Siri 自动化模式（静默定时签到 + 分享 + 系统/Bark/Webhook 推送 + 返回结构化结果）；
 *   2. iOS 桌面小组件模式（小号/中号暗色主题 Widget 展示今日签到、能量体与连签天数）；
 *   3. 交互式原生 iOS 图形界面（UITable 仪表盘 + 配置向导 + 一键粘贴 JSON + 内置 WebView 极验滑块短信登录 + 脱敏诊断导出）；
 *   4. Node 离线测试支持（通过注入 Scriptable API 替身验证全部逻辑）。
 */

import {
  LynkCoClient,
  applyCapturedOrLoginCredentials,
  buildGeetestMobileHtml,
} from "../core/client.js";
import { base64ToBytes, randomDeviceId16, sha256Hex } from "../core/crypto.js";
import { fetchAppSecretsFromOfficialApk } from "../core/keyvault.js";
import {
  UPDATE_MANIFEST_FILENAME,
  UPDATE_SCRIPT_FILENAME,
  getEnabledUpdateMirrors,
} from "../core/mirrors.js";
import { extractGrowth, extractPoint } from "../core/notify.js";
import { createRedactor } from "../core/redact.js";
import { runDailyWorkflow, runDryRun, runStatusOnly } from "../core/runner.js";
import {
  clearTodayDone,
  createEmptyState,
  getChinaDateKey,
  isTodayDone,
  normalizeState,
  resolveSecrets,
} from "../core/state.js";

export const KEYCHAIN_CONFIG_KEY = "lynkco_ios_scriptable_config_v1";
export const KEYCHAIN_STATE_KEY = "lynkco_ios_scriptable_state_v1";
export const SUMMARY_FILE_NAME = "lynkco_ios_widget_summary.json";
export const BACKUP_FILE_NAME = "lynkco_ios_scriptable_backup.bak";
export const DEFAULT_UPDATE_URLS = getEnabledUpdateMirrors().map((m) => m.scriptUrl);

export function defaultScriptableConfig() {
  return {
    refreshToken: "",
    deviceId: "",
    token: "",
    appSecrets: "",
    nativeAppKey: "",
    nativeAppSecret: "",
    nativeAppCode: "",
    loginAppCode: "",
    updateUrl: "",
    doShare: true,
    skipIfDone: true,
    notifyOnSkip: false,
    enableLocalNotify: true,
    energyDelaySec: 5,
    timeoutMs: 30000,
    retries: 2,
    isUsingVpn: false,
    isSetProxy: false,
    barkKey: "",
    barkGroup: "example",
    barkTtl: "600",
    barkMethod: "get",
    barkIcon: "",
    feishuWebhook: "",
    dingtalkWebhook: "",
    wecomWebhook: "",
  };
}

/**
 * 解析来自「快捷指令」的入参（支持纯字符串命令或 JSON 对象）。
 */
export function parseShortcutParam(raw) {
  if (raw === null || raw === undefined || raw === "") {
    return { mode: "auto", force: false };
  }
  if (typeof raw === "object") {
    return {
      mode: String(raw.mode || "auto").toLowerCase(),
      force: Boolean(raw.force),
      doShare: raw.doShare,
      doNotify: raw.doNotify,
    };
  }
  const text = String(raw).trim();
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      return parseShortcutParam(parsed);
    } catch {
      // 回退为字符串模式名
    }
  }
  const lower = text.toLowerCase();
  if (lower === "force") {
    return { mode: "auto", force: true };
  }
  return { mode: lower || "auto", force: false };
}

export function createScriptableStorage(g = globalThis) {
  const kc = g.Keychain;
  const fm =
    typeof g.FileManager !== "undefined"
      ? (() => {
          try {
            return g.FileManager.iCloud();
          } catch {
            return g.FileManager.local();
          }
        })()
      : null;

  function kcRead(key) {
    if (!kc || typeof kc.contains !== "function") return "";
    if (!kc.contains(key)) return "";
    return String(kc.get(key) || "");
  }

  function kcWrite(key, value) {
    if (!kc || typeof kc.set !== "function") return;
    kc.set(key, String(value));
  }

  function kcRemove(key) {
    if (!kc) return;
    const exists = typeof kc.contains === "function" ? kc.contains(key) : true;
    if (!exists) return;
    if (typeof kc.remove === "function") {
      kc.remove(key);
    } else if (typeof kc.set === "function") {
      kc.set(key, "");
    }
  }

  function loadConfig() {
    const base = defaultScriptableConfig();
    const raw = kcRead(KEYCHAIN_CONFIG_KEY);
    if (!raw) return base;
    try {
      const parsed = JSON.parse(raw);
      return { ...base, ...(parsed && typeof parsed === "object" ? parsed : {}) };
    } catch {
      return base;
    }
  }

  function saveConfig(cfg) {
    kcWrite(KEYCHAIN_CONFIG_KEY, JSON.stringify({ ...defaultScriptableConfig(), ...cfg }));
  }

  function loadState() {
    const raw = kcRead(KEYCHAIN_STATE_KEY);
    if (!raw) return normalizeState(null);
    try {
      return normalizeState(JSON.parse(raw));
    } catch {
      return normalizeState(null);
    }
  }

  function saveWidgetSnapshot(state) {
    if (!fm) return;
    try {
      const dir = fm.documentsDirectory();
      const path = fm.joinPath(dir, SUMMARY_FILE_NAME);
      const safeSnapshot = {
        updatedAt: new Date().toISOString(),
        dailyDone: state.dailyDone,
        lastRun: state.lastRun,
        hasRefreshToken: Boolean(state.user && state.user.refreshToken),
        refreshExpireAt: state.user ? state.user.refreshExpireAt : null,
      };
      fm.writeString(path, JSON.stringify(safeSnapshot, null, 2));
    } catch {
      // 文件快照非关键路径，失败不影响 Keychain 主状态
    }
  }

  function saveState(state) {
    const normalized = normalizeState(state);
    kcWrite(KEYCHAIN_STATE_KEY, JSON.stringify(normalized));
    saveWidgetSnapshot(normalized);
  }

  function clearAllSecrets() {
    kcRemove(KEYCHAIN_CONFIG_KEY);
    kcRemove(KEYCHAIN_STATE_KEY);
    saveWidgetSnapshot(createEmptyState());
  }

  return { loadConfig, saveConfig, loadState, saveState, clearAllSecrets };
}

export function createScriptableSleep(g = globalThis) {
  return (ms) => {
    const delay = Math.max(0, Number(ms) || 0);
    if (delay <= 0) {
      return Promise.resolve();
    }
    if (g.Timer && typeof g.Timer.schedule === "function") {
      return new Promise((resolve) => {
        g.Timer.schedule(delay, false, () => resolve());
      });
    }
    if (typeof g.setTimeout === "function") {
      return new Promise((resolve) => g.setTimeout(resolve, delay));
    }
    return Promise.resolve();
  };
}

/**
 * 合并来自剪贴板/迁移导出的 JSON 配置：
 * - 自动兼容 `appSecrets` 为对象或字符串；
 * - 忽略空字符串，防止覆盖 Keychain 中已有的有效密文；
 * - 返回合并后的新配置与已更新项的人类可读清单（绝不回显明文）。
 */
export function mergeImportedScriptableConfig(currentConfig, rawImported) {
  if (!rawImported || typeof rawImported !== "object" || Array.isArray(rawImported)) {
    throw new Error("导入内容必须是 JSON 对象");
  }
  const next = { ...defaultScriptableConfig(), ...currentConfig };
  const updatedLabels = [];
  const labelMap = {
    appSecrets: "签名密钥 JSON",
    nativeAppKey: "nativeAppKey",
    nativeAppSecret: "nativeAppSecret",
    nativeAppCode: "nativeAppCode",
    loginAppCode: "loginAppCode",
    refreshToken: "RefreshToken",
    deviceId: "DeviceId",
    token: "静态 Token",
    barkKey: "Bark Key",
    barkGroup: "Bark 分组",
    barkTtl: "Bark TTL",
    barkMethod: "Bark 方式",
    barkIcon: "Bark 图标",
    feishuWebhook: "飞书 Webhook",
    dingtalkWebhook: "钉钉 Webhook",
    wecomWebhook: "企微 Webhook",
    updateUrl: "自定义更新地址",
    doShare: "每日分享开关",
    skipIfDone: "当日防重锁",
    notifyOnSkip: "跳过通知开关",
    enableLocalNotify: "iOS 本地通知",
    energyDelaySec: "积分复查延迟",
    timeoutMs: "超时设置",
    retries: "重试次数",
    isUsingVpn: "VPN 标记",
    isSetProxy: "代理标记",
  };
  const allowedKeys = Object.keys(defaultScriptableConfig());
  const boolKeys = new Set([
    "doShare",
    "skipIfDone",
    "notifyOnSkip",
    "enableLocalNotify",
    "isUsingVpn",
    "isSetProxy",
  ]);
  const numKeys = new Set(["energyDelaySec", "timeoutMs", "retries"]);

  for (const key of allowedKeys) {
    if (!Object.prototype.hasOwnProperty.call(rawImported, key)) continue;
    let val = rawImported[key];
    if (val === undefined || val === null) continue;
    if (key === "appSecrets" && typeof val === "object" && !Array.isArray(val)) {
      val = JSON.stringify(val);
    }
    if (boolKeys.has(key)) {
      next[key] = Boolean(val);
      updatedLabels.push(labelMap[key] || key);
    } else if (numKeys.has(key)) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) {
        next[key] = n;
        updatedLabels.push(labelMap[key] || key);
      }
    } else {
      const str = String(val).trim();
      if (!str) continue;
      next[key] = str;
      updatedLabels.push(labelMap[key] || key);
    }
  }
  return { config: next, updatedLabels };
}

export function createScriptableHttp(g = globalThis) {
  return async function httpRequest({ method = "GET", url, headers = {}, body = null, timeoutMs = 30000 }) {
    const req = new g.Request(url);
    req.method = String(method || "GET").toUpperCase();
    req.headers = headers || {};
    req.timeoutInterval = Math.max(5, Math.ceil(timeoutMs / 1000));
    if (body !== null && body !== undefined && req.method !== "GET" && req.method !== "HEAD") {
      req.body = body;
    }
    const text = await req.loadString();
    const status = Number((req.response && req.response.statusCode) || 200);
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      status,
      headers: (req.response && req.response.headers) || {},
      text,
      json,
    };
  };
}

/**
 * Scriptable 原生二进制 HTTP Range 切片传输器（优先使用 `Data.toBase64String()` 快速跨越 Swift/JSC 桥接）。
 */
export function createScriptableBinaryRangeFetcher(g = globalThis) {
  return async function fetchRange(url, start, end) {
    const req = new g.Request(url);
    req.method = "GET";
    req.headers = { Range: `bytes=${start}-${end}` };
    req.timeoutInterval = 25;
    const data = await req.load();
    const status = Number((req.response && req.response.statusCode) || 200);
    const headers = (req.response && req.response.headers) || {};
    let bytes;
    if (data && typeof data.toBase64String === "function") {
      bytes = base64ToBytes(data.toBase64String());
    } else if (data && typeof data.getBytes === "function") {
      bytes = Uint8Array.from(data.getBytes());
    } else if (data instanceof Uint8Array) {
      bytes = data;
    } else {
      throw new Error("Scriptable Request.load() 未返回可读的二进制 Data");
    }
    return { status, headers, bytes };
  };
}

/**
 * 校验远端拉取的 Scriptable 脚本内容是否合法且语法无误（防止 404/HTML/截断内容破坏本地脚本）。
 */
export function validateRemoteScriptableBundle(code) {
  const normalized = String(code ?? "").replace(/\r\n/g, "\n");
  if (normalized.length < 20000) {
    throw new Error(`远端内容过短（${normalized.length} 字节），疑似错误页或下载截断`);
  }
  if (!normalized.startsWith("// Variables used by Scriptable.")) {
    throw new Error("远端内容缺少 Scriptable 文件头标记，已拒绝覆写");
  }
  if (!normalized.includes("Lynk & Co iOS Auto") || !normalized.includes("runScriptableMain")) {
    throw new Error("远端内容不是领克自动签到 Scriptable 发行包，已拒绝覆写");
  }
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    new AsyncFunction(normalized);
  } catch (err) {
    throw new Error(`远端脚本语法校验失败，已拒绝覆写: ${err && err.message ? err.message : err}`);
  }
  return normalized;
}

function resolveSelfScriptTarget(g = globalThis) {
  if (!g.FileManager || !g.Script || typeof g.Script.name !== "function") {
    throw new Error("当前环境缺少 Scriptable FileManager / Script.name 接口，无法定位本脚本文件");
  }
  const scriptName = String(g.Script.name() || "").trim();
  if (!scriptName) {
    throw new Error("无法获取当前脚本名称，请先保存脚本后再尝试在线更新");
  }
  const fileName = scriptName.endsWith(".js") ? scriptName : `${scriptName}.js`;
  const managers = [];
  if (typeof g.FileManager.iCloud === "function") {
    try {
      managers.push({ kind: "iCloud", fm: g.FileManager.iCloud() });
    } catch {
      // 未开启 iCloud Drive 时回退本地存储
    }
  }
  if (typeof g.FileManager.local === "function") {
    try {
      managers.push({ kind: "local", fm: g.FileManager.local() });
    } catch {
      // 忽略异常
    }
  }

  for (const item of managers) {
    const { fm, kind } = item;
    if (!fm || typeof fm.documentsDirectory !== "function" || typeof fm.joinPath !== "function") {
      continue;
    }
    const targetPath = fm.joinPath(fm.documentsDirectory(), fileName);
    if (typeof fm.fileExists === "function" && fm.fileExists(targetPath)) {
      return { fm, kind, targetPath, scriptName };
    }
  }

  if (managers.length > 0) {
    const first = managers[0];
    return {
      fm: first.fm,
      kind: first.kind,
      targetPath: first.fm.joinPath(first.fm.documentsDirectory(), fileName),
      scriptName,
    };
  }
  throw new Error("未找到可用的 Scriptable 存储目录");
}

function appendCacheBuster(url) {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}_ts=${Date.now()}`;
}

function deriveManifestUrl(scriptUrl) {
  const [clean, query = ""] = String(scriptUrl || "").split("?");
  if (clean.endsWith(`/${UPDATE_SCRIPT_FILENAME}`)) {
    const base = `${clean.slice(0, -UPDATE_SCRIPT_FILENAME.length)}${UPDATE_MANIFEST_FILENAME}`;
    return query ? `${base}?${query}` : base;
  }
  return "";
}

function buildUpdateCandidates(config = {}, state = null) {
  const customUrl = String(config.updateUrl || "").trim();
  if (customUrl) {
    return [
      {
        id: "custom",
        name: "自定义更新源",
        region: "custom",
        scriptUrl: customUrl,
        manifestUrl: deriveManifestUrl(customUrl),
      },
    ];
  }
  const mirrors = getEnabledUpdateMirrors();
  const lastGood = String(state && state.meta && state.meta.lastGoodUpdateUrl ? state.meta.lastGoodUpdateUrl : "").trim();
  if (!lastGood) {
    return mirrors;
  }
  const idx = mirrors.findIndex((m) => m.scriptUrl === lastGood);
  if (idx <= 0) {
    return mirrors;
  }
  const reordered = [...mirrors];
  const [promoted] = reordered.splice(idx, 1);
  reordered.unshift(promoted);
  return reordered;
}

/**
 * 在线检查并覆写当前 Scriptable 脚本文件（高冗余多源故障切换 + Manifest SHA-256 校验 + 写前备份回滚 + 保留全部 Keychain 密钥）。
 */
export async function checkAndSelfUpdateScript(
  g = globalThis,
  { config = {}, state = null, saveState = null, httpRequest, redactor = null } = {}
) {
  const target = resolveSelfScriptTarget(g);
  let localCode = "";
  try {
    if (
      typeof target.fm.fileExists === "function" &&
      target.fm.fileExists(target.targetPath)
    ) {
      if (
        typeof target.fm.isFileStoredIniCloud === "function" &&
        target.fm.isFileStoredIniCloud(target.targetPath) &&
        typeof target.fm.downloadFileFromiCloud === "function"
      ) {
        await target.fm.downloadFileFromiCloud(target.targetPath);
      }
      if (typeof target.fm.readString === "function") {
        localCode = String(target.fm.readString(target.targetPath) || "").replace(/\r\n/g, "\n");
      }
    }
  } catch {
    localCode = "";
  }

  const localFullHash = localCode ? sha256Hex(localCode) : "";
  const localHash = localFullHash ? localFullHash.slice(0, 8) : "";

  const candidates = buildUpdateCandidates(config, state);
  const seenUrls = new Set(candidates.map((c) => c.scriptUrl));
  const errors = [];
  let remoteCode = "";
  let remoteFullHash = "";
  let matchedMirror = null;
  let fastChecked = false;
  let remoteBytes = 0;

  const persistLastGood = async (mirror) => {
    if (typeof saveState !== "function" || !mirror || !mirror.scriptUrl || mirror.id === "custom") {
      return;
    }
    try {
      const nextState = normalizeState(state);
      if (nextState.meta.lastGoodUpdateUrl !== mirror.scriptUrl) {
        nextState.meta.lastGoodUpdateUrl = mirror.scriptUrl;
        await saveState(nextState);
      }
    } catch {
      // 记忆最快源失败不影响更新主结果
    }
  };

  for (let i = 0; i < candidates.length; i++) {
    const mirror = candidates[i];
    try {
      let expectedSha256 = "";
      if (mirror.manifestUrl) {
        try {
          const mResp = await httpRequest({
            method: "GET",
            url: appendCacheBuster(mirror.manifestUrl),
            headers: { "Cache-Control": "no-cache" },
            timeoutMs: 10000,
          });
          if (mResp.status >= 200 && mResp.status < 300) {
            const manifest = mResp.json || (mResp.text ? JSON.parse(mResp.text) : null);
            if (
              manifest &&
              manifest.schemaVersion === 1 &&
              typeof manifest.sha256 === "string" &&
              /^[0-9a-f]{64}$/i.test(manifest.sha256)
            ) {
              expectedSha256 = manifest.sha256.toLowerCase();
              remoteBytes = Number(manifest.bytes) || 0;
              // 动态吸收清单里新增的官方 HTTPS 镜像（仅在未指定自定义源时）
              if (mirror.id !== "custom" && Array.isArray(manifest.mirrors)) {
                for (const extra of manifest.mirrors) {
                  const u = String((extra && extra.scriptUrl) || "").trim();
                  if (!u || !/^https:\/\//i.test(u) || seenUrls.has(u)) continue;
                  seenUrls.add(u);
                  candidates.push({
                    id: String(extra.id || u),
                    name: String(extra.name || extra.id || u),
                    region: extra.region === "cn" ? "cn" : "global",
                    scriptUrl: u,
                    manifestUrl: String(extra.manifestUrl || deriveManifestUrl(u)),
                  });
                }
              }
              if (localFullHash && localFullHash === expectedSha256) {
                matchedMirror = mirror;
                remoteFullHash = expectedSha256;
                fastChecked = true;
                break;
              }
            }
          }
        } catch {
          // Manifest 不可用时降级为直接拉取脚本 + 5 层语法校验
        }
      }

      const resp = await httpRequest({
        method: "GET",
        url: appendCacheBuster(mirror.scriptUrl),
        headers: { "Cache-Control": "no-cache" },
        timeoutMs: 18000,
      });
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const validated = validateRemoteScriptableBundle(resp.text);
      const actualSha256 = sha256Hex(validated);
      if (expectedSha256 && actualSha256 !== expectedSha256) {
        throw new Error(
          `SHA-256 校验不一致（清单 ${expectedSha256.slice(0, 8)} != 脚本 ${actualSha256.slice(0, 8)}，可能为 CDN 缓存同步中）`
        );
      }
      remoteCode = validated;
      remoteFullHash = actualSha256;
      remoteBytes = validated.length;
      matchedMirror = mirror;
      break;
    } catch (err) {
      const msg = redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err);
      errors.push(`[${mirror.name}] ${msg}`);
    }
  }

  if (!matchedMirror) {
    throw new Error(
      `全部 ${candidates.length} 个更新源均拉取失败：\n${errors.join("\n")}\n\n提示：若当前国内网络屏蔽全部 GitHub/jsDelivr 节点，请开启代理后重试，或在「2. 设置自定义更新地址」填入国内镜像或本机局域网地址（http://192.168.x.x:8765/dist/lynkco-scriptable.js）。`
    );
  }

  await persistLastGood(matchedMirror);

  const remoteHash = remoteFullHash.slice(0, 8);
  if (fastChecked || (localFullHash && localFullHash === remoteFullHash)) {
    return {
      ok: true,
      updated: false,
      fastCheck: fastChecked,
      sourceName: matchedMirror.name,
      sourceUrl: matchedMirror.scriptUrl,
      storageKind: target.kind,
      scriptName: target.scriptName,
      localHash,
      remoteHash,
      bytes: remoteBytes || localCode.length,
    };
  }

  // 写入前备份旧版脚本（非 .js 扩展名，避免在 Scriptable 列表中出现重复条目），写失败自动回滚
  const backupPath =
    typeof target.fm.documentsDirectory === "function" && typeof target.fm.joinPath === "function"
      ? target.fm.joinPath(target.fm.documentsDirectory(), BACKUP_FILE_NAME)
      : "";
  if (localCode && backupPath) {
    try {
      target.fm.writeString(backupPath, localCode);
    } catch {
      // 备份失败不阻断，但保留内存中的 localCode 供回滚
    }
  }
  try {
    target.fm.writeString(target.targetPath, remoteCode);
  } catch (writeErr) {
    if (localCode) {
      try {
        target.fm.writeString(target.targetPath, localCode);
      } catch {
        // 忽略回滚二次异常
      }
    }
    throw new Error(`写入新版脚本失败（已尝试保留旧版）: ${writeErr && writeErr.message ? writeErr.message : writeErr}`);
  }

  return {
    ok: true,
    updated: true,
    fastCheck: false,
    sourceName: matchedMirror.name,
    sourceUrl: matchedMirror.scriptUrl,
    storageKind: target.kind,
    scriptName: target.scriptName,
    localHash,
    remoteHash,
    bytes: remoteCode.length,
  };
}

export async function sendScriptableLocalNotification(g, title, body) {
  if (typeof g.Notification === "undefined") {
    return;
  }
  const n = new g.Notification();
  n.title = String(title);
  n.body = String(body);
  n.sound = "default";
  await n.schedule();
}

/**
 * 构建 Scriptable 桌面小组件（支持小号 / 中号尺寸）。
 */
export function buildHomeWidget(g, { config, state, now = new Date() }) {
  const widget = new g.ListWidget();
  const grad = new g.LinearGradient();
  grad.colors = [new g.Color("#0f172a"), new g.Color("#1e293b")];
  grad.locations = [0, 1];
  widget.backgroundGradient = grad;
  widget.setPadding(14, 14, 14, 14);

  const doneToday = isTodayDone(state, now);
  const dryRun = runDryRun({ config, state });

  const header = widget.addText("领克自动签到");
  header.font = g.Font.boldSystemFont(14);
  header.textColor = new g.Color("#38bdf8");
  widget.addSpacer(6);

  let statusText = "⏳ 今日待执行";
  let statusColor = "#fbbf24";
  if (!dryRun.readyForLiveRun) {
    statusText = "⚠️ 待补配置";
    statusColor = "#f87171";
  } else if (doneToday) {
    statusText = "✅ 今日已完成";
    statusColor = "#4ade80";
  }
  const st = widget.addText(statusText);
  st.font = g.Font.semiboldSystemFont(16);
  st.textColor = new g.Color(statusColor);
  widget.addSpacer(6);

  const pt = (state.dailyDone && state.dailyDone.pointAfter) || "--";
  const energyVal = (state.dailyDone && state.dailyDone.growthAfter) || "";
  const days =
    state.dailyDone && state.dailyDone.continueDays !== null && state.dailyDone.continueDays !== undefined
      ? `${state.dailyDone.continueDays}天`
      : "--";
  const metricText = energyVal
    ? `Co积分 ${pt} · 能量体 ${energyVal}`
    : `Co积分 ${pt} · 连签 ${days}`;
  const metric = widget.addText(metricText);
  metric.font = g.Font.mediumSystemFont(12);
  metric.textColor = new g.Color("#e2e8f0");
  widget.addSpacer(4);

  const dateLabel =
    state.lastRun && state.lastRun.time
      ? String(state.lastRun.date || getChinaDateKey(now))
      : getChinaDateKey(now);
  const footerText = energyVal
    ? `连签 ${days} · ${dateLabel}`
    : state.lastRun && state.lastRun.time
    ? `最近运行: ${dateLabel}`
    : `业务日: ${dateLabel}`;
  const footer = widget.addText(footerText);
  footer.font = g.Font.systemFont(10);
  footer.textColor = new g.Color("#94a3b8");

  return widget;
}

async function showAlert(g, title, message, actions = ["好"], cancelAction = null) {
  const alert = new g.Alert();
  alert.title = String(title);
  alert.message = String(message);
  for (const act of actions) {
    alert.addAction(act);
  }
  if (cancelAction) {
    alert.addCancelAction(cancelAction);
  }
  return alert.presentAlert();
}

async function promptText(g, title, message, placeholder = "", current = "", secure = false) {
  const alert = new g.Alert();
  alert.title = title;
  alert.message = message;
  if (secure) {
    alert.addSecureTextField(placeholder, current);
  } else {
    alert.addTextField(placeholder, current);
  }
  alert.addAction("保存");
  alert.addCancelAction("取消");
  const idx = await alert.presentAlert();
  if (idx < 0) return null;
  return alert.textFieldValue(0).trim();
}

/**
 * 在 iPhone 本机 Scriptable 内置 WebView 中完成极验滑块 + 短信验证码登录（零抓包、零电脑）。
 */
async function runInteractiveSmsLogin(g, { storage, httpRequest, sleep, redactor }) {
  const config = storage.loadConfig();
  const secrets = resolveSecrets(config);
  if (!secrets.nativeAppKey || !secrets.nativeAppSecret) {
    await showAlert(
      g,
      "缺少签名密钥",
      "短信+滑块登录仅需配置 nativeAppKey 与 nativeAppSecret（在「配置向导 → 1. 从剪贴板一键导入配置」或「2. 粘贴签名密钥 JSON」填入即可，无需抓包）。"
    );
    return;
  }

  const mobile = await promptText(g, "短信验证码登录", "请输入领克账号手机号（11位）", "138xxxxxxxx");
  if (!mobile) return;

  const deviceId = config.deviceId || randomDeviceId16();
  const client = new LynkCoClient({
    httpRequest,
    secrets,
    deviceId,
    redactor,
    sleep,
    timeoutMs: config.timeoutMs,
    retries: config.retries,
  });

  try {
    const secCfg = await client.getSecurityConfig(deviceId);
    const data = (secCfg && secCfg.data) || {};
    if (!data.captchaId) {
      throw new Error("未从服务端获取到极验 captchaId");
    }

    const html = buildGeetestMobileHtml({
      apiServer: data.apiServer || "https://captcha4.geely.com",
      captchaId: data.captchaId,
      scene: "mobileLoginSendsms",
    });

    const webView = new g.WebView();
    let geetestResult = null;
    webView.shouldAllowRequest = (request) => {
      const reqUrl = String((request && request.url) || "");
      if (reqUrl.startsWith("lynkco-geetest://done")) {
        const idx = reqUrl.indexOf("data=");
        if (idx >= 0) {
          try {
            geetestResult = JSON.parse(decodeURIComponent(reqUrl.slice(idx + 5)));
          } catch {
            geetestResult = null;
          }
        }
        return false;
      }
      return true;
    };
    await webView.loadHTML(html, data.apiServer || "https://captcha4.geely.com");
    await webView.present(false);

    if ((!geetestResult || !geetestResult.lotNumber) && typeof webView.evaluateJavaScript === "function") {
      try {
        const evalRes = await webView.evaluateJavaScript("window.__GEETEST_RESULT__");
        if (evalRes && evalRes.lotNumber) {
          geetestResult = evalRes;
        }
      } catch {
        // 忽略关闭后 WebView 上下文不可读的情况
      }
    }

    if (!geetestResult || !geetestResult.lotNumber) {
      await showAlert(g, "滑块未完成", "未检测到滑块通过结果，请在滑块页面提示「滑块验证已通过」后再关闭窗口。");
      return;
    }

    const validateRes = await client.validateGeetest(deviceId, geetestResult);
    const certifyId = validateRes && validateRes.data && validateRes.data.certifyId;
    if (!certifyId) {
      throw new Error("极验校验未返回 certifyId");
    }

    await client.sendLoginSms(deviceId, mobile, certifyId);
    const smsCode = await promptText(g, "输入短信验证码", "短信已发送，请输入收到的验证码", "6位验证码");
    if (!smsCode) return;

    const loginRes = await client.loginByMobileCode(deviceId, mobile, smsCode);
    const nextState = applyCapturedOrLoginCredentials(storage.loadState(), loginRes, {
      source: "scriptable_login",
      configRefreshToken: config.refreshToken,
    });
    storage.saveState(nextState);
    if (!config.deviceId) {
      storage.saveConfig({ ...config, deviceId });
    }

    await showAlert(
      g,
      "登录成功",
      "已获取最新 30 天 RefreshToken 与 DeviceId 并加密存入 iOS 系统钥匙串（Keychain），现在可以点击「立即执行每日任务」试跑！"
    );
  } catch (err) {
    await showAlert(g, "登录失败", redactor.redactText(String(err.message || err)));
  }
}

async function importConfigFromClipboard(g, storage) {
  const cfg = storage.loadConfig();
  const clip = g.Pasteboard ? String(g.Pasteboard.paste() || "").trim() : "";
  if (!clip) {
    await showAlert(g, "剪贴板为空", "请先复制小火箭导出的迁移 JSON，或复制签名密钥 JSON 后再点导入。");
    return false;
  }
  try {
    const parsed = JSON.parse(clip);
    const { config: nextConfig, updatedLabels } = mergeImportedScriptableConfig(cfg, parsed);
    if (updatedLabels.length === 0) {
      await showAlert(g, "未识别到可导入字段", "剪贴板 JSON 中没有可识别的配置字段，请确认复制完整。");
      return false;
    }
    storage.saveConfig(nextConfig);
    await showAlert(
      g,
      "导入成功（已加密存入钥匙串）",
      `已更新 ${updatedLabels.length} 项：${updatedLabels.join("、")}\n\n现在可以返回主页点击「只读查验线上状态」或「立即执行每日任务」验证！`
    );
    return true;
  } catch (err) {
    await showAlert(g, "导入失败", `剪贴板内容不是有效 JSON 对象: ${err.message}`);
    return false;
  }
}

async function confirmAndClearAllSecrets(g, storage) {
  const alert = new g.Alert();
  alert.title = "删除已保存的所有密钥";
  alert.message =
    "将从 iOS 系统钥匙串（Keychain）彻底删除所有已保存的签名密钥（LYNKCO_APP_SECRETS）、RefreshToken / Token、DeviceId、Bark Key 与 Webhook，并清空运行态缓存。此操作不可撤销，确定继续？";
  if (typeof alert.addDestructiveAction === "function") {
    alert.addDestructiveAction("确认删除全部密钥");
  } else {
    alert.addAction("确认删除全部密钥");
  }
  alert.addCancelAction("取消");
  const idx = await alert.presentAlert();
  if (idx !== 0) return false;
  storage.clearAllSecrets();
  await showAlert(g, "已删除全部密钥", "已从 iOS 系统钥匙串彻底清除所有密钥、凭据与推送配置。");
  return true;
}

async function runOneTapFetchAppSecrets(g, { storage, httpRequest, fetchRange, sleep, redactor }) {
  try {
    const res = await fetchAppSecretsFromOfficialApk({
      fetchJson: async (url) => {
        const resp = await httpRequest({ method: "GET", url, timeoutMs: 12000 });
        return resp.json;
      },
      fetchRange,
      redactor,
      sleep,
      retries: 2,
    });
    const cfg = storage.loadConfig();
    const secretsJson = JSON.stringify({
      nativeAppKey: res.nativeAppKey,
      nativeAppSecret: res.nativeAppSecret,
    });
    storage.saveConfig({
      ...cfg,
      appSecrets: secretsJson,
      nativeAppKey: res.nativeAppKey,
      nativeAppSecret: res.nativeAppSecret,
    });
    const dlKb = Math.max(1, Math.round((res.downloadedBytes || 0) / 1024));
    await showAlert(
      g,
      "签名密钥已自动获取",
      `已从领克官方 v${res.apkVersion} 安装包切片（仅拉取约 ${dlKb} KB）提取并加密存入 iOS 系统钥匙串。\n\n` +
        `• nativeAppKey: ${res.nativeAppKey}\n` +
        `• nativeAppSecret: 已加密隐藏保存\n\n` +
        `接下来点击「📱 短信 + 极验滑块登录（免抓包）」即可完成全部配置！`
    );
    return true;
  } catch (err) {
    await showAlert(g, "自动获取密钥失败", redactor.redactText(String(err.message || err)));
    return false;
  }
}

async function runInteractiveSelfUpdate(g, { storage, httpRequest, redactor }) {
  const cfg = storage.loadConfig();
  const currentSource = cfg.updateUrl ? `自定义源（${cfg.updateUrl}）` : "官方默认源（GitHub Raw / jsDelivr）";
  const choice = await showAlert(
    g,
    "在线更新脚本",
    `当前更新源：${currentSource}\n更新仅覆盖脚本代码，已保存的密钥、Token 与推送配置全部保留。`,
    [
      "1. 🔄 立即检查并更新脚本",
      "2. 🌐 设置自定义更新地址（留空恢复官方源）",
    ],
    "返回"
  );
  if (choice < 0) return false;

  if (choice === 1) {
    const nextUrl = await promptText(
      g,
      "自定义更新地址",
      "可填写局域网调试地址（如 http://192.168.x.x:8765/dist/lynkco-scriptable.js）或自有仓库 Raw 链接；留空并保存即恢复官方默认源。",
      "https://... 或 http://...",
      cfg.updateUrl || "",
      false
    );
    if (nextUrl === null) return false;
    if (nextUrl && !/^https?:\/\//i.test(nextUrl)) {
      await showAlert(g, "地址格式错误", "更新地址必须以 http:// 或 https:// 开头。");
      return false;
    }
    storage.saveConfig({ ...cfg, updateUrl: nextUrl });
    await showAlert(
      g,
      "已保存更新源",
      nextUrl ? `已切换为自定义更新源：\n${nextUrl}` : "已恢复官方默认更新源（GitHub Raw / jsDelivr）。"
    );
    return false;
  }

  try {
    const res = await checkAndSelfUpdateScript(g, {
      config: cfg,
      state: storage.loadState(),
      saveState: (s) => storage.saveState(s),
      httpRequest,
      redactor,
    });
    const kb = Math.max(1, Math.round(res.bytes / 1024));
    if (!res.updated) {
      await showAlert(
        g,
        "已是最新版本",
        `脚本「${res.scriptName}」已是最新（指纹 ${res.remoteHash}，约 ${kb} KB，位置 ${res.storageKind}）。\n更新源：${res.sourceName}${
          res.fastCheck ? "（清单秒验命中，零流量下载）" : ""
        }`
      );
      return false;
    }
    await showAlert(
      g,
      "脚本更新成功",
      `已更新「${res.scriptName}」（${res.localHash || "旧版"} → ${res.remoteHash}，约 ${kb} KB，存储于 ${res.storageKind}）。\n更新源：${res.sourceName}\n\n` +
        `旧版已自动备份且所有钥匙串密钥与凭据均已保留。点击「好」关闭当前窗口后，重新点击运行本脚本即生效！`
    );
    return true;
  } catch (err) {
    await showAlert(g, "在线更新失败", redactor.redactText(String(err.message || err)));
    return false;
  }
}

async function runSetupWizard(g, { storage, httpRequest, fetchRange, sleep, redactor }) {
  const cfg = storage.loadConfig();
  const choice = await showAlert(
    g,
    "配置向导（加密存 iOS 钥匙串）",
    "推荐先点第 1 项一键获取签名密钥，或粘贴小火箭导出的迁移 JSON。",
    [
      "1. ⚡ 一键获取签名密钥（官方包切片 · 免抓包）",
      "2. 📋 从剪贴板一键导入配置（小火箭迁移 / 密钥 JSON）",
      "3. 🔑 手动粘贴 LYNKCO_APP_SECRETS JSON",
      "4. 🎫 手动填入 RefreshToken + DeviceId",
      "5. 🔔 配置 Bark 通知推送",
      "6. 💬 配置飞书/钉钉/企微 Webhook",
      "7. 🎛️ 切换任务开关（分享 / 防重锁 / 本地通知）",
      "8. 🗑️ 删除已保存的所有密钥",
    ],
    "返回"
  );
  if (choice < 0) return;

  if (choice === 0) {
    await runOneTapFetchAppSecrets(g, { storage, httpRequest, fetchRange, sleep, redactor });
  } else if (choice === 1) {
    await importConfigFromClipboard(g, storage);
  } else if (choice === 2) {
    const val = await promptText(
      g,
      "签名密钥 JSON",
      '粘贴 {"nativeAppKey":"...","nativeAppSecret":"..."}（仅需这 2 个核心字段）',
      "{...}",
      "",
      false
    );
    if (val) {
      try {
        const parsed = JSON.parse(val);
        const { config: nextConfig } = mergeImportedScriptableConfig(cfg, { appSecrets: parsed });
        storage.saveConfig(nextConfig);
        await showAlert(g, "已保存", "签名密钥 JSON 已加密写入 Keychain。");
      } catch {
        await showAlert(g, "格式错误", "输入不是合法 JSON，请检查括号与引号。");
      }
    }
  } else if (choice === 3) {
    const rt = await promptText(g, "RefreshToken", "输入抓包得到的 refreshToken（格式 bearer...）", "bearer...", "", true);
    if (rt === null) return;
    const dev = await promptText(g, "DeviceId", "输入对应的 deviceId / gl_dev_id", "deviceId", cfg.deviceId || "");
    if (dev === null) return;
    storage.saveConfig({
      ...cfg,
      refreshToken: rt || cfg.refreshToken,
      deviceId: dev || cfg.deviceId,
    });
    await showAlert(g, "已保存", "账号凭据已更新。");
  } else if (choice === 4) {
    const key = await promptText(g, "Bark Key", "输入 Bark 推送 Key（留空保持不变）", "Bark Key", "", true);
    if (key === null) return;
    const grp = await promptText(g, "Bark 分组名", "默认 example", "example", cfg.barkGroup || "example");
    if (grp === null) return;
    const methodIdx = await showAlert(g, "Bark 请求方式", "推荐默认 GET", ["GET（默认）", "POST JSON"], "取消");
    if (methodIdx < 0) return;
    storage.saveConfig({
      ...cfg,
      barkKey: key || cfg.barkKey,
      barkGroup: grp || "example",
      barkMethod: methodIdx === 1 ? "post" : "get",
    });
    await showAlert(g, "已保存", "Bark 通知配置已更新。");
  } else if (choice === 5) {
    const ch = await showAlert(g, "选择 Webhook 渠道", "任选其一配置", ["飞书", "钉钉", "企业微信"], "取消");
    if (ch < 0) return;
    const fields = ["feishuWebhook", "dingtalkWebhook", "wecomWebhook"];
    const names = ["飞书 Webhook", "钉钉 Webhook", "企业微信 Webhook"];
    const url = await promptText(g, names[ch], "粘贴完整 https:// Webhook 地址", "https://...", "", true);
    if (url !== null) {
      storage.saveConfig({ ...cfg, [fields[ch]]: url });
      await showAlert(g, "已保存", `${names[ch]} 已更新。`);
    }
  } else if (choice === 6) {
    const t = await showAlert(
      g,
      "切换任务开关",
      `当前：分享=${cfg.doShare ? "开" : "关"} | 防重锁=${cfg.skipIfDone ? "开" : "关"} | 本地通知=${
        cfg.enableLocalNotify ? "开" : "关"
      }`,
      [
        `切换每日分享（当前${cfg.doShare ? "开" : "关"}）`,
        `切换当日防重锁（当前${cfg.skipIfDone ? "开" : "关"}）`,
        `切换 iOS 本地通知（当前${cfg.enableLocalNotify ? "开" : "关"}）`,
      ],
      "返回"
    );
    if (t === 0) storage.saveConfig({ ...cfg, doShare: !cfg.doShare });
    if (t === 1) storage.saveConfig({ ...cfg, skipIfDone: !cfg.skipIfDone });
    if (t === 2) storage.saveConfig({ ...cfg, enableLocalNotify: !cfg.enableLocalNotify });
  } else if (choice === 7) {
    await confirmAndClearAllSecrets(g, storage);
  }
}

async function presentDashboard(g, { storage, httpRequest, fetchRange, sleep, redactor }) {
  let keepOpen = true;
  while (keepOpen) {
    const config = storage.loadConfig();
    const state = storage.loadState();
    const dryRun = runDryRun({ config, state });
    const doneToday = isTodayDone(state);

    const table = new g.UITable();
    table.showSeparators = true;

    const addHeader = (title, subtitle) => {
      const row = new g.UITableRow();
      row.isHeader = true;
      row.height = 60;
      const cell = row.addText(title, subtitle);
      cell.titleFont = g.Font.boldSystemFont(17);
      cell.subtitleColor = new g.Color("#64748b");
      table.addRow(row);
    };

    const addItem = (title, subtitle, onSelect) => {
      const row = new g.UITableRow();
      row.height = 54;
      row.dismissOnSelect = Boolean(onSelect);
      const cell = row.addText(title, subtitle || "");
      cell.titleFont = g.Font.mediumSystemFont(15);
      cell.subtitleFont = g.Font.systemFont(12);
      cell.subtitleColor = new g.Color("#64748b");
      if (onSelect) {
        row.onSelect = onSelect;
      }
      table.addRow(row);
    };

    const pt = (state.dailyDone && state.dailyDone.pointAfter) || "--";
    const energyVal = (state.dailyDone && state.dailyDone.growthAfter) || "";
    const days =
      state.dailyDone && state.dailyDone.continueDays !== null && state.dailyDone.continueDays !== undefined
        ? `${state.dailyDone.continueDays}天`
        : "--";

    addHeader(
      "领克自动签到 · iOS",
      `${doneToday ? "✅ 今日已完成" : "⏳ 今日待签到"} ｜ Co积分 ${pt}${
        energyVal ? ` ｜ 能量体 ${energyVal}` : ""
      } ｜ 连签 ${days}`
    );

    addItem(
      `配置状态：${dryRun.readyForLiveRun ? "✅ 已就绪" : "⚠️ 尚缺必填项"}`,
      dryRun.readyForLiveRun
        ? `凭据=${dryRun.credentials.hasRefreshToken ? "RefreshToken" : "静态Token"} · 分享=${config.doShare ? "开" : "关"}`
        : dryRun.missingRequired.join("；"),
      null
    );

    let pendingAction = null;
    const secrets = resolveSecrets(config);
    if (!secrets.nativeAppKey || !secrets.nativeAppSecret) {
      addItem("⚡ 一键获取签名密钥（官方包切片 · 免抓包）", "仅拉取约 130 KB 切片，解析后直接加密存入钥匙串", () => {
        pendingAction = "fetch-secrets";
      });
    }
    if (!dryRun.readyForLiveRun) {
      addItem("📥 从剪贴板一键导入配置", "支持小火箭导出的迁移 JSON 或签名密钥 JSON", () => {
        pendingAction = "clipboard-import";
      });
    }
    addItem("▶️ 立即执行每日任务", "命中今日已完成锁时自动跳过", () => {
      pendingAction = "run";
    });
    addItem("🔁 强制立即重跑", "忽略今日完成锁，适合调试验证", () => {
      pendingAction = "force";
    });
    addItem("🔍 只读查验线上状态", "仅查 Co 积分、能量体与签到状态，绝不写操作", () => {
      pendingAction = "status";
    });
    addItem("🧪 离线 Dry-run 自检", "零网络校验密钥、状态机与签名头", () => {
      pendingAction = "dryrun";
    });
    addItem("📱 短信 + 极验滑块登录（免抓包）", "在手机内直接完成验证并写入钥匙串", () => {
      pendingAction = "login";
    });
    addItem("⚙️ 配置向导（密钥 / 凭据 / 推送）", "全部敏感项加密存 iOS 系统 Keychain", () => {
      pendingAction = "setup";
    });
    addItem("🔓 清除今日完成锁", "重置今日防重标记", () => {
      pendingAction = "clear-lock";
    });
    addItem("🗑️ 删除已保存的所有密钥", "彻底清空钥匙串中的签名密钥、Token 与推送密钥", () => {
      pendingAction = "clear-secrets";
    });
    addItem(
      "🔄 在线检查并更新脚本",
      config.updateUrl ? `自定义源: ${config.updateUrl}` : "官方 GitHub / jsDelivr 一键覆写更新，保留全部密钥",
      () => {
        pendingAction = "self-update";
      }
    );
    addItem("📋 复制脱敏诊断报告", "已自动剔除全部密钥/Token，可安全发 Issue 排错", () => {
      pendingAction = "diag";
    });
    addItem("📖 每日定时设置说明", "如何用 iPhone「快捷指令」每天自动运行", () => {
      pendingAction = "guide";
    });

    await table.present(false);
    if (!pendingAction) {
      keepOpen = false;
      break;
    }

    const localNotify = (t, b) => sendScriptableLocalNotification(g, t, b);
    if (pendingAction === "fetch-secrets") {
      await runOneTapFetchAppSecrets(g, { storage, httpRequest, fetchRange, sleep, redactor });
    } else if (pendingAction === "clipboard-import") {
      await importConfigFromClipboard(g, storage);
    } else if (pendingAction === "run" || pendingAction === "force") {
      const outcome = await runDailyWorkflow({
        config,
        state,
        saveState: (s) => storage.saveState(s),
        httpRequest,
        localNotify,
        sleep,
        options: { force: pendingAction === "force" },
      });
      await showAlert(
        g,
        outcome.ok ? "执行完成" : "执行异常",
        outcome.markdownBody || outcome.summary || outcome.error || "请查看日志"
      );
    } else if (pendingAction === "status") {
      try {
        const st = await runStatusOnly({
          config,
          state,
          saveState: (s) => storage.saveState(s),
          httpRequest,
          sleep,
        });
        const coPoints = extractPoint(st.energy || {});
        const [growthLevel, energyVal] = extractGrowth(st.growth || {});
        const cDays =
          (st.continueInfo && st.continueInfo.data && st.continueInfo.data.continueDays) ?? "?";
        await showAlert(
          g,
          "线上只读状态",
          `今日签到：${st.alreadySigned ? "已签到" : "未签到"}\nCo 积分：${coPoints}\n能量体：${energyVal}${
            growthLevel && growthLevel !== "?" ? `（${growthLevel}）` : ""
          }\n连续签到：${cDays} 天`
        );
      } catch (err) {
        await showAlert(g, "查验失败", redactor.redactText(String(err.message || err)));
      }
    } else if (pendingAction === "dryrun") {
      await showAlert(g, "离线 Dry-run（零网络）", JSON.stringify(dryRun, null, 2));
    } else if (pendingAction === "login") {
      await runInteractiveSmsLogin(g, { storage, httpRequest, sleep, redactor });
    } else if (pendingAction === "setup") {
      await runSetupWizard(g, { storage, httpRequest, fetchRange, sleep, redactor });
    } else if (pendingAction === "clear-lock") {
      storage.saveState(clearTodayDone(state));
      await showAlert(g, "已清除", "今日完成锁已重置。");
    } else if (pendingAction === "clear-secrets") {
      await confirmAndClearAllSecrets(g, storage);
    } else if (pendingAction === "self-update") {
      const updated = await runInteractiveSelfUpdate(g, { storage, httpRequest, redactor });
      if (updated) {
        keepOpen = false;
        break;
      }
    } else if (pendingAction === "diag") {
      const diag = redactor.maskSensitive({
        generatedAt: new Date().toISOString(),
        dryRun,
        dailyDone: state.dailyDone,
        history: (state.history || []).slice(0, 10),
      });
      const text = JSON.stringify(diag, null, 2);
      if (g.Pasteboard && typeof g.Pasteboard.copyString === "function") {
        g.Pasteboard.copyString(text);
      }
      await showAlert(g, "已复制脱敏诊断报告", "已安全剔除所有 Token、密钥与 Webhook，可直接粘贴排错。");
    } else if (pendingAction === "guide") {
      await showAlert(
        g,
        "快捷指令每日定时步骤",
        "1. 打开 iPhone 自带「快捷指令」App → 底部「自动化」→「+」→「特定时间」（如每天 07:30），勾选「立即运行」；\n" +
          "2. 添加操作：搜索「Scriptable」→ 选择「Run Script」；\n" +
          "3. 脚本选本脚本，点开箭头将「Parameter」填为 auto，并关闭「Run In App」；\n" +
          "4. 完成！每天锁屏状态下即可静默签到并推送通知。"
      );
    }
  }
}

/**
 * Scriptable 主入口。
 */
export async function runScriptableMain(g = globalThis) {
  const storage = createScriptableStorage(g);
  const httpRequest = createScriptableHttp(g);
  const fetchRange = createScriptableBinaryRangeFetcher(g);
  const sleep = createScriptableSleep(g);
  const redactor = createRedactor();
  const cfgObj = g.config || {};
  const argsObj = g.args || {};

  // 1. 桌面小组件模式
  if (cfgObj.runsInWidget) {
    const widget = buildHomeWidget(g, {
      config: storage.loadConfig(),
      state: storage.loadState(),
    });
    if (g.Script && typeof g.Script.setWidget === "function") {
      g.Script.setWidget(widget);
    }
    if (g.Script && typeof g.Script.complete === "function") {
      g.Script.complete();
    }
    return { mode: "widget", widget };
  }

  // 2. 快捷指令 / Siri 自动化无头模式
  const hasShortcutTrigger =
    Boolean(cfgObj.runsWithSiri) ||
    (cfgObj.runsInApp === false && !cfgObj.runsInWidget) ||
    (argsObj.shortcutParameter !== undefined && argsObj.shortcutParameter !== null && argsObj.shortcutParameter !== "");

  if (hasShortcutTrigger) {
    const param = parseShortcutParam(argsObj.shortcutParameter);
    const config = storage.loadConfig();
    const state = storage.loadState();
    const localNotify = (t, b) => sendScriptableLocalNotification(g, t, b);
    let output;

    if (param.mode === "dryrun") {
      output = runDryRun({ config, state });
    } else if (param.mode === "clear-lock") {
      storage.saveState(clearTodayDone(state));
      output = { ok: true, mode: "clear-lock", message: "今日完成锁已清除" };
    } else if (param.mode === "reset-state") {
      storage.saveState(createEmptyState());
      output = { ok: true, mode: "reset-state", message: "运行态已重置" };
    } else if (param.mode === "clear-secrets") {
      storage.clearAllSecrets();
      output = { ok: true, mode: "clear-secrets", message: "已删除钥匙串中保存的所有密钥与凭据" };
    } else if (param.mode === "update") {
      try {
        output = await checkAndSelfUpdateScript(g, {
          config,
          state,
          saveState: (s) => storage.saveState(s),
          httpRequest,
          redactor,
        });
      } catch (err) {
        output = { ok: false, mode: "update", error: redactor.redactText(String(err.message || err)) };
      }
    } else if (param.mode === "fetch-secrets") {
      try {
        const res = await fetchAppSecretsFromOfficialApk({
          fetchJson: async (url) => {
            const resp = await httpRequest({ method: "GET", url, timeoutMs: 12000 });
            return resp.json;
          },
          fetchRange,
          redactor,
          sleep,
          retries: 2,
        });
        const secretsJson = JSON.stringify({
          nativeAppKey: res.nativeAppKey,
          nativeAppSecret: res.nativeAppSecret,
        });
        storage.saveConfig({
          ...config,
          appSecrets: secretsJson,
          nativeAppKey: res.nativeAppKey,
          nativeAppSecret: res.nativeAppSecret,
        });
        output = {
          ok: true,
          mode: "fetch-secrets",
          apkVersion: res.apkVersion,
          nativeAppKey: res.nativeAppKey,
          downloadedBytes: res.downloadedBytes,
        };
      } catch (err) {
        output = { ok: false, mode: "fetch-secrets", error: redactor.redactText(String(err.message || err)) };
      }
    } else if (param.mode === "status") {
      try {
        const res = await runStatusOnly({
          config,
          state,
          saveState: (s) => storage.saveState(s),
          httpRequest,
          sleep,
        });
        const coPoints = (res.energy && res.energy.data && res.energy.data.point) ?? null;
        const [growthLevel, energyVal] = extractGrowth(res.growth || {});
        output = {
          ok: true,
          mode: "status",
          alreadySigned: res.alreadySigned,
          point: coPoints,
          coPoints,
          energy: energyVal !== "?" ? energyVal : null,
          level: growthLevel !== "?" ? growthLevel : null,
          continueDays:
            (res.continueInfo && res.continueInfo.data && res.continueInfo.data.continueDays) ?? null,
        };
      } catch (err) {
        output = { ok: false, mode: "status", error: redactor.redactText(String(err.message || err)) };
      }
    } else {
      const outcome = await runDailyWorkflow({
        config,
        state,
        saveState: (s) => storage.saveState(s),
        httpRequest,
        localNotify,
        sleep,
        options: {
          force: param.force,
          doShare: param.doShare,
          doNotify: param.doNotify,
        },
      });
      output = {
        ok: outcome.ok,
        skipped: outcome.skipped,
        date: outcome.date,
        summary: outcome.shortSummary || outcome.summary || outcome.error || "",
      };
    }

    const safeOutput = redactor.maskSensitive(output);
    if (g.Script && typeof g.Script.setShortcutOutput === "function") {
      g.Script.setShortcutOutput(safeOutput);
    }
    if (g.Script && typeof g.Script.complete === "function") {
      g.Script.complete();
    }
    return safeOutput;
  }

  // 3. 应用内交互图形界面模式
  await presentDashboard(g, { storage, httpRequest, fetchRange, sleep, redactor });
  if (g.Script && typeof g.Script.complete === "function") {
    g.Script.complete();
  }
  return { mode: "app" };
}
