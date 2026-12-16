/**
 * iOS 代理客户端统一任务与内置本地控制台入口（兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket）：
 * 1. Cron 模式（无 $request）：每天后台定时静默执行每日签到 + 分享 + 通知；
 * 2. 本地控制与快捷指令触发模式（拦截 `http://lynkco.auto/*`）：
 *    - `GET /` 或 `/setup`：零外部依赖内置 Web 可视化配置与状态面板（无需安装 BoxJS 也能用）；
 *    - `GET /run`（支持 `?force=1&noshare=1&nonotify=1`）：供 Shadowrocket + 快捷指令每日定时触发，返回 JSON；
 *    - `GET /status`：只读查询线上状态；
 *    - `GET /dryrun`：零网络配置与签名自检；
 *    - `GET /api/state` / `POST /api/config` / `POST /api/clear-lock` / `POST /api/clear-state`：内置控制台 API。
 */

import { runDailyWorkflow, runDryRun, runStatusOnly } from "../core/runner.js";
import { createRedactor } from "../core/redact.js";
import { clearTodayDone, createEmptyState, resolveCredentials } from "../core/state.js";
import { createProxyEnv } from "./proxy_env.js";

/**
 * 组装供 Scriptable 剪贴板一键导入的迁移配置 JSON（仅限本机虚拟控制台 `POST /api/export-migration` 按需触发）：
 * 优先取运行态最新续期轮换出的 refreshToken 与 deviceId，避免迁过去的是旧凭据。
 */
export function buildMigrationExportPayload(config = {}, state = null) {
  const creds = resolveCredentials(config, state);
  const out = {};
  const setNonEmpty = (key, value) => {
    const str = String(value ?? "").trim();
    if (str) out[key] = str;
  };
  setNonEmpty("appSecrets", config.appSecrets);
  setNonEmpty("nativeAppKey", config.nativeAppKey);
  setNonEmpty("nativeAppSecret", config.nativeAppSecret);
  setNonEmpty("nativeAppCode", config.nativeAppCode);
  setNonEmpty("loginAppCode", config.loginAppCode);
  setNonEmpty("refreshToken", creds.refreshToken || config.refreshToken);
  setNonEmpty("deviceId", creds.deviceId || config.deviceId);
  if (!out.refreshToken) {
    setNonEmpty("token", creds.token || config.token);
  }
  setNonEmpty("barkKey", config.barkKey);
  setNonEmpty("barkGroup", config.barkGroup);
  setNonEmpty("barkTtl", config.barkTtl);
  setNonEmpty("barkMethod", config.barkMethod);
  setNonEmpty("barkIcon", config.barkIcon);
  setNonEmpty("feishuWebhook", config.feishuWebhook);
  setNonEmpty("dingtalkWebhook", config.dingtalkWebhook);
  setNonEmpty("wecomWebhook", config.wecomWebhook);
  out.doShare = Boolean(config.doShare);
  out.skipIfDone = Boolean(config.skipIfDone);
  out.enableLocalNotify = Boolean(config.enableLocalNotify);
  return out;
}

function parseUrlParts(rawUrl) {
  const str = String(rawUrl || "");
  const withoutProto = str.replace(/^https?:\/\/[^/]+/i, "");
  const [pathnamePart, queryPart = ""] = withoutProto.split("?");
  const pathname = (pathnamePart || "/").replace(/\/+$/, "") || "/";
  const query = {};
  for (const pair of queryPart.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const k = eq >= 0 ? pair.slice(0, eq) : pair;
    const v = eq >= 0 ? pair.slice(eq + 1) : "1";
    try {
      query[decodeURIComponent(k)] = decodeURIComponent(v);
    } catch {
      query[k] = v;
    }
  }
  return { pathname, query };
}

function buildConsoleHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>领克自动签到 · iOS 控制台</title>
<style>
  :root { --bg:#0b1120; --card:#111827; --border:#1f2937; --text:#f8fafc; --muted:#94a3b8; --accent:#38bdf8; --ok:#22c55e; --warn:#f59e0b; --err:#ef4444; }
  * { box-sizing:border-box; }
  body { margin:0; padding:16px 14px 48px; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; background:var(--bg); color:var(--text); }
  h1 { font-size:20px; margin:0 0 4px; }
  .sub { font-size:12px; color:var(--muted); margin:0 0 14px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px; margin-bottom:12px; }
  .card h2 { font-size:15px; margin:0 0 10px; color:var(--accent); }
  .grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .stat { background:#0f172a; border:1px solid var(--border); border-radius:10px; padding:10px; }
  .stat .k { font-size:11px; color:var(--muted); }
  .stat .v { font-size:16px; font-weight:600; margin-top:4px; }
  .btn-row { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
  button { flex:1 1 46%; padding:10px 12px; border:0; border-radius:10px; font-size:13px; font-weight:600; color:#fff; background:#2563eb; cursor:pointer; }
  button.sec { background:#334155; }
  button.warn { background:#b45309; }
  button.danger { background:#991b1b; }
  label { display:block; font-size:12px; color:var(--muted); margin:10px 0 4px; }
  input[type=text], input[type=password], textarea, select { width:100%; padding:9px 10px; border-radius:8px; border:1px solid #334155; background:#0f172a; color:var(--text); font-size:13px; }
  textarea { min-height:66px; font-family:ui-monospace,Menlo,monospace; font-size:12px; }
  .chk { display:flex; align-items:center; gap:8px; margin:8px 0; font-size:13px; }
  pre { background:#020617; border:1px solid var(--border); border-radius:10px; padding:10px; font-size:11px; color:#cbd5e1; overflow:auto; max-height:260px; white-space:pre-wrap; word-break:break-all; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; }
  .b-ok { background:rgba(34,197,94,.2); color:#4ade80; }
  .b-warn { background:rgba(245,158,11,.2); color:#fbbf24; }
  .tip { font-size:12px; color:var(--muted); line-height:1.5; }
</style>
</head>
<body>
  <h1>领克自动签到 · iOS 控制台</h1>
  <p class="sub">零外部服务器 · 本地加密运行态 · 兼容小火箭 / Loon / Surge / Stash / 圈X</p>

  <div class="card">
    <h2>运行状态</h2>
    <div class="grid" id="stats">
      <div class="stat"><div class="k">今日状态</div><div class="v" id="st-today">加载中...</div></div>
      <div class="stat"><div class="k">Co 积分 / 能量体 / 连签</div><div class="v" id="st-point">--</div></div>
      <div class="stat"><div class="k">账号凭据</div><div class="v" id="st-cred">--</div></div>
      <div class="stat"><div class="k">签名密钥</div><div class="v" id="st-sec">--</div></div>
    </div>
    <div class="btn-row">
      <button onclick="callApi('/run')">立即签到并分享</button>
      <button class="warn" onclick="callApi('/run?force=1')">强制重跑</button>
      <button class="sec" onclick="callApi('/status')">只读查状态</button>
      <button class="sec" onclick="callApi('/dryrun')">离线 Dry-run</button>
      <button class="sec" onclick="callApi('/api/clear-lock','POST')">清除今日完成锁</button>
      <button class="danger" onclick="if(confirm('仅清空缓存 Token 与历史，不删配置？')) callApi('/api/clear-state','POST')">重置运行态</button>
      <button class="danger" onclick="clearAllSecrets()">删除所有已保存密钥</button>
    </div>
  </div>

  <div class="card">
    <h2>📤 一键迁移到 Scriptable（不占 VPN）</h2>
    <p class="tip">若日常需要使用其他 VPN，可将当前已就绪的 RefreshToken、DeviceId、签名密钥与推送配置导出为一段 JSON，直接去 <b>Scriptable → 领克自动签到 →「从剪贴板一键导入配置」</b>（仅在手机本地传输，不经过任何外部服务器）：</p>
    <div class="btn-row">
      <button class="sec" onclick="prepareMigration(this)">1. 生成迁移 JSON</button>
      <button id="copy-mig-btn" onclick="copyMigration(this)" disabled>2. 一键复制迁移 JSON</button>
    </div>
    <textarea id="migration-box" readonly style="display:none;margin-top:8px" placeholder="点击「生成迁移 JSON」后显示，也可长按全选复制"></textarea>
  </div>

  <div class="card">
    <h2>快捷指令每日定时地址（小火箭推荐）</h2>
    <p class="tip">在 iPhone「快捷指令」→「自动化」→「特定时间」添加 <b>获取 URL 内容</b>，填入下方地址并关闭「运行前询问」即可每天自动静默签到：</p>
    <pre>http://lynkco.auto/run</pre>
  </div>

  <div class="card">
    <h2>配置管理（敏感框留空保持原值不变）</h2>
    <label>整合签名密钥 LYNKCO_APP_SECRETS（推荐，JSON 字符串）</label>
    <textarea id="appSecrets" placeholder='{"nativeAppKey":"","nativeAppSecret":"","nativeAppCode":"","loginAppCode":""}'></textarea>
    <label>RefreshToken（可留空，开启一次 MITM 打开领克 App 自动捕获）</label>
    <input type="password" id="refreshToken" placeholder="bearer..." />
    <label>DeviceId（与 RefreshToken 配套）</label>
    <input type="text" id="deviceId" placeholder="自动捕获或手动填写" />
    <label>Bark Key（可选）</label>
    <input type="password" id="barkKey" placeholder="Bark 推送 Key" />
    <label>Bark 分组 / 方式</label>
    <div class="grid">
      <input type="text" id="barkGroup" placeholder="example" />
      <select id="barkMethod"><option value="get">GET（默认）</option><option value="post">POST</option></select>
    </div>
    <label>飞书 / 钉钉 / 企业微信 Webhook（可选）</label>
    <input type="password" id="feishuWebhook" placeholder="飞书 Webhook" style="margin-bottom:6px" />
    <input type="password" id="dingtalkWebhook" placeholder="钉钉 Webhook" style="margin-bottom:6px" />
    <input type="password" id="wecomWebhook" placeholder="企业微信 Webhook" />
    <label class="chk"><input type="checkbox" id="doShare" checked /> 启用每日帖子分享</label>
    <label class="chk"><input type="checkbox" id="skipIfDone" checked /> 命中今日完成锁自动跳过</label>
    <label class="chk"><input type="checkbox" id="enableLocalNotify" checked /> 推送 iOS 本地系统通知</label>
    <div class="btn-row"><button onclick="saveConfig()">保存配置</button></div>
  </div>

  <div class="card">
    <h2>执行输出与脱敏日志</h2>
    <pre id="out">点击上方按钮开始测试...</pre>
  </div>

<script>
async function refreshState() {
  try {
    const r = await fetch('/api/state');
    const d = await r.json();
    document.getElementById('st-today').innerHTML = d.dailyDone && d.dailyDone.date
      ? '<span class="badge b-ok">' + d.dailyDone.date + ' 已完成</span>'
      : '<span class="badge b-warn">未完成</span>';
    const pt = d.dailyDone && d.dailyDone.pointAfter ? d.dailyDone.pointAfter : '--';
    const en = d.dailyDone && d.dailyDone.growthAfter ? d.dailyDone.growthAfter : '--';
    const days = d.dailyDone && d.dailyDone.continueDays != null ? d.dailyDone.continueDays + '天' : '--';
    document.getElementById('st-point').textContent = pt + ' / ' + en + ' / ' + days;
    document.getElementById('st-cred').innerHTML = d.dryRun.credentials.hasRefreshToken
      ? '<span class="badge b-ok">RefreshToken 就绪</span>'
      : (d.dryRun.credentials.hasStaticOrCachedToken
        ? '<span class="badge b-warn">仅静态 Token</span>'
        : '<span class="badge b-warn">待配置/捕获</span>');
    document.getElementById('st-sec').innerHTML =
      d.dryRun.secrets.NATIVE_APP_KEY.configured && d.dryRun.secrets.NATIVE_APP_SECRET.configured
      ? '<span class="badge b-ok">密钥就绪</span>'
      : '<span class="badge b-warn">待补密钥</span>';
    document.getElementById('deviceId').value = d.publicConfig.deviceId || '';
    document.getElementById('barkGroup').value = d.publicConfig.barkGroup || 'example';
    document.getElementById('barkMethod').value = d.publicConfig.barkMethod || 'get';
    document.getElementById('doShare').checked = !!d.publicConfig.doShare;
    document.getElementById('skipIfDone').checked = !!d.publicConfig.skipIfDone;
    document.getElementById('enableLocalNotify').checked = !!d.publicConfig.enableLocalNotify;
    document.getElementById('out').textContent = JSON.stringify(d, null, 2);
  } catch (e) {
    document.getElementById('out').textContent = '加载失败: ' + e;
  }
}
async function callApi(path, method = 'GET') {
  document.getElementById('out').textContent = '正在执行 ' + path + ' ...';
  try {
    const r = await fetch(path, { method });
    const text = await r.text();
    document.getElementById('out').textContent = text;
    if (path !== '/dryrun') setTimeout(refreshState, 300);
  } catch (e) {
    document.getElementById('out').textContent = '请求异常: ' + e;
  }
}
async function saveConfig() {
  const payload = {
    appSecrets: document.getElementById('appSecrets').value,
    refreshToken: document.getElementById('refreshToken').value,
    deviceId: document.getElementById('deviceId').value,
    barkKey: document.getElementById('barkKey').value,
    barkGroup: document.getElementById('barkGroup').value,
    barkMethod: document.getElementById('barkMethod').value,
    feishuWebhook: document.getElementById('feishuWebhook').value,
    dingtalkWebhook: document.getElementById('dingtalkWebhook').value,
    wecomWebhook: document.getElementById('wecomWebhook').value,
    doShare: document.getElementById('doShare').checked,
    skipIfDone: document.getElementById('skipIfDone').checked,
    enableLocalNotify: document.getElementById('enableLocalNotify').checked
  };
  const r = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  document.getElementById('out').textContent = await r.text();
  ['appSecrets','refreshToken','barkKey','feishuWebhook','dingtalkWebhook','wecomWebhook']
    .forEach(id => { document.getElementById(id).value = ''; });
  refreshState();
}
async function clearAllSecrets() {
  if (!confirm('确认彻底删除所有已保存的签名密钥、RefreshToken、DeviceId、Bark Key 与 Webhook，并重置运行态？此操作不可撤销。')) {
    return;
  }
  __migrationJson = '';
  const box = document.getElementById('migration-box');
  if (box) { box.value = ''; box.style.display = 'none'; }
  const copyBtn = document.getElementById('copy-mig-btn');
  if (copyBtn) copyBtn.disabled = true;
  await callApi('/api/clear-secrets', 'POST');
}
let __migrationJson = '';
async function prepareMigration(btn) {
  if (!confirm('将从本机小火箭存储中生成包含明文 RefreshToken 与密钥的迁移 JSON，仅用于粘贴到本机 Scriptable 钥匙串，请勿泄露给他人。继续？')) {
    return;
  }
  btn.textContent = '生成中...';
  try {
    const r = await fetch('/api/export-migration', { method: 'POST' });
    const text = await r.text();
    if (!r.ok) {
      document.getElementById('out').textContent = '导出失败: ' + text;
      btn.textContent = '1. 生成迁移 JSON';
      return;
    }
    __migrationJson = text.trim();
    const box = document.getElementById('migration-box');
    box.value = __migrationJson;
    box.style.display = 'block';
    const copyBtn = document.getElementById('copy-mig-btn');
    copyBtn.disabled = false;
    btn.textContent = '1. 已生成 ✓';
  } catch (e) {
    document.getElementById('out').textContent = '导出异常: ' + e;
    btn.textContent = '1. 生成迁移 JSON';
  }
}
function copyMigration(btn) {
  if (!__migrationJson) return;
  const box = document.getElementById('migration-box');
  let ok = false;
  try {
    box.focus();
    box.select();
    box.setSelectionRange(0, box.value.length);
    ok = document.execCommand('copy');
  } catch {}
  if (ok) {
    btn.textContent = '已复制 ✓ 去 Scriptable 导入';
    setTimeout(() => { btn.textContent = '2. 一键复制迁移 JSON'; }, 2500);
    return;
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(__migrationJson).then(
      () => {
        btn.textContent = '已复制 ✓ 去 Scriptable 导入';
        setTimeout(() => { btn.textContent = '2. 一键复制迁移 JSON'; }, 2500);
      },
      () => { alert('自动复制受限，请直接长按下方文本框全选复制。'); }
    );
  } else {
    alert('自动复制受限，请直接长按下方文本框全选复制。');
  }
}
refreshState();
</script>
</body>
</html>`;
}

/**
 * 代理任务脚本主入口（支持传入全局对象以便单测隔离运行）。
 */
export async function runProxyTaskMain(g = globalThis) {
  const env = createProxyEnv(g);
  const redactor = createRedactor();
  const logger = {
    info: (m) => env.log(redactor.redactText(m)),
    warn: (m) => env.log(`[WARN] ${redactor.redactText(m)}`),
  };
  const localNotify = (title, body) => env.notify(title, "", body);

  const hasRequest = typeof g.$request !== "undefined" && g.$request && g.$request.url;

  if (!hasRequest) {
    // 原生 Cron 模式（Loon / Surge / Stash / Quantumult X）
    const config = env.loadConfig();
    const state = env.loadState();
    const outcome = await runDailyWorkflow({
      config,
      state,
      saveState: (nextState) => env.saveState(nextState),
      httpRequest: env.httpRequest,
      localNotify,
      logger,
    });
    env.log(outcome.shortSummary || outcome.summary || outcome.error || "执行完成");
    return env.done({});
  }

  // 本地控制台与快捷指令 HTTP 触发模式（http://lynkco.auto/*）
  const reqMethod = String(g.$request.method || "GET").toUpperCase();
  const { pathname, query } = parseUrlParts(g.$request.url);
  const jsonReply = (status, obj) =>
    env.finishHttpMock({
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(redactor.maskSensitive(obj), null, 2),
    });

  if (reqMethod === "GET" && (pathname === "/" || pathname === "/setup" || pathname === "/index.html")) {
    return env.finishHttpMock({
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
      body: buildConsoleHtml(),
    });
  }

  if (pathname === "/api/state") {
    const config = env.loadConfig();
    const state = env.loadState();
    const dryRun = runDryRun({ config, state });
    return jsonReply(200, {
      runtime: env.runtimeName,
      dailyDone: state.dailyDone,
      lastRun: state.lastRun,
      history: (state.history || []).slice(0, 10),
      dryRun,
      publicConfig: {
        deviceId: config.deviceId,
        doShare: config.doShare,
        skipIfDone: config.skipIfDone,
        enableLocalNotify: config.enableLocalNotify,
        barkGroup: config.barkGroup,
        barkMethod: config.barkMethod,
      },
    });
  }

  if (pathname === "/dryrun") {
    const config = env.loadConfig();
    const state = env.loadState();
    return jsonReply(200, runDryRun({ config, state }));
  }

  if (pathname === "/api/config" && reqMethod === "POST") {
    let payload = {};
    try {
      payload = JSON.parse(String(g.$request.body || "{}"));
    } catch {
      return jsonReply(400, { ok: false, error: "请求体不是有效 JSON" });
    }
    const updated = env.saveConfigPatch(payload);
    return jsonReply(200, { ok: true, updated });
  }

  if (pathname === "/api/clear-lock") {
    const nextState = clearTodayDone(env.loadState());
    env.saveState(nextState);
    return jsonReply(200, { ok: true, message: "今日完成锁已清除" });
  }

  if (pathname === "/api/clear-state") {
    env.saveState(createEmptyState());
    return jsonReply(200, { ok: true, message: "运行态缓存与历史已重置" });
  }

  if (pathname === "/api/clear-secrets" && reqMethod === "POST") {
    const clearedKeys = env.clearAllSecrets();
    return jsonReply(200, {
      ok: true,
      message: "已删除所有已保存的密钥、凭据与推送配置",
      clearedCount: clearedKeys.length,
    });
  }

  if (pathname === "/api/export-migration" && reqMethod === "POST") {
    const config = env.loadConfig();
    const state = env.loadState();
    const exported = buildMigrationExportPayload(config, state);
    return env.finishHttpMock({
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
      body: JSON.stringify(exported),
    });
  }

  if (pathname === "/status") {
    try {
      const config = env.loadConfig();
      const state = env.loadState();
      const res = await runStatusOnly({
        config,
        state,
        saveState: (nextState) => env.saveState(nextState),
        httpRequest: env.httpRequest,
        logger,
      });
      return jsonReply(200, { ok: true, ...res, state: undefined });
    } catch (err) {
      return jsonReply(500, { ok: false, error: redactor.redactText(String(err.message || err)) });
    }
  }

  if (pathname === "/run") {
    const config = env.loadConfig();
    const state = env.loadState();
    const force = query.force === "1" || query.force === "true";
    const doShare = query.noshare === "1" ? false : config.doShare;
    const doNotify = query.nonotify === "1" ? false : true;
    const outcome = await runDailyWorkflow({
      config,
      state,
      saveState: (nextState) => env.saveState(nextState),
      httpRequest: env.httpRequest,
      localNotify,
      options: { force, doShare, doNotify },
      logger,
    });
    return jsonReply(outcome.ok ? 200 : 500, {
      ok: outcome.ok,
      skipped: outcome.skipped,
      date: outcome.date,
      summary: outcome.shortSummary || outcome.summary || outcome.error || "",
      notifyResult: outcome.notifyResult || null,
    });
  }

  return jsonReply(404, {
    ok: false,
    error: `未知路径: ${pathname}`,
    endpoints: ["/", "/run", "/status", "/dryrun", "/api/state", "/api/config", "/api/clear-lock", "/api/clear-secrets"],
  });
}
