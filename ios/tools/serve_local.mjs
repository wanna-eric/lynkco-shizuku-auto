#!/usr/bin/env node
/**
 * Windows 零 Mac 局域网调试与一键分发服务器：
 * - 在本机局域网启动轻量 HTTP 服务，动态将模块内的脚本 URL 指向当前局域网地址；
 * - 用 iPhone Safari 打开引导页即可一键复制/安装 Shadowrocket、Loon、Surge、Stash、QX 模块或 Scriptable 脚本；
 * - 严禁暴露或读取根目录 `.env` 或任何个人敏感文件，仅提供 `ios/dist` 与 `ios/modules` 公开构建产物。
 */

import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateAllArtifacts } from "../scripts/build.mjs";

const __filename = fileURLToPath(import.meta.url);

function detectLocalIps() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (addr.address.startsWith("169.254.")) continue;
      const isUsbHotspot = addr.address.startsWith("172.20.10.");
      const isPrivateLan =
        addr.address.startsWith("192.168.") || addr.address.startsWith("10.");
      const priority = isUsbHotspot ? 0 : isPrivateLan ? 1 : 2;
      candidates.push({ ip: addr.address, name, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.length > 0 ? candidates : [{ ip: "127.0.0.1", name: "loopback", priority: 9 }];
}

function detectLanIp() {
  return detectLocalIps()[0].ip;
}

function buildIndexHtml(baseUrl) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const links = [
    {
      name: "⭐ 推荐：Scriptable 全功能独立脚本（免费 · 不占 VPN · 永不掉签）",
      url: `${baseUrl}/dist/lynkco-scriptable.js`,
      downloadUrl: `${baseUrl}/download/lynkco-scriptable.js`,
      copyScriptContent: true,
      tip: "点击「一键复制完整脚本」→ 打开 Scriptable 点右上角 + 粘贴保存并命名为「领克自动签到」；也可点「下载 .js 文件」在 Safari 下载栏点共享 → 用 Scriptable 打开。",
    },
    {
      name: "Shadowrocket 小火箭专用模块 (.sgmodule)",
      url: `${baseUrl}/modules/lynkco-auto-shadowrocket.sgmodule`,
      deepLink: `shadowrocket://add/module?url=${encodeURIComponent(`${baseUrl}/modules/lynkco-auto-shadowrocket.sgmodule`)}`,
      deepLabel: "一键导入小火箭",
      tip: "注意：小火箭占用系统 VPN 槽位；若需从小火箭迁移现有配置到 Scriptable，请先点小火箭「更新模块」→ 打开 http://lynkco.auto/ 导出迁移 JSON。",
    },
    {
      name: "Loon 插件 (.plugin)",
      url: `${baseUrl}/modules/lynkco-auto.plugin`,
      deepLink: `loon://import?plugin=${encodeURIComponent(`${baseUrl}/modules/lynkco-auto.plugin`)}`,
      deepLabel: "一键导入 Loon",
      tip: "Loon → 配置 → 插件 → 添加远程插件",
    },
    {
      name: "Surge 模块 (.sgmodule)",
      url: `${baseUrl}/modules/lynkco-auto.sgmodule`,
      deepLink: `surge:///install-module?url=${encodeURIComponent(`${baseUrl}/modules/lynkco-auto.sgmodule`)}`,
      deepLabel: "一键导入 Surge",
      tip: "Surge → 模块 → 安装新模块",
    },
    {
      name: "Stash 覆写 (.stoverride)",
      url: `${baseUrl}/modules/lynkco-auto.stoverride`,
      deepLink: `stash://install-override?url=${encodeURIComponent(`${baseUrl}/modules/lynkco-auto.stoverride`)}`,
      deepLabel: "一键导入 Stash",
      tip: "Stash → 覆写 → 安装覆写",
    },
    {
      name: "Quantumult X 配置片段 (.qx.conf)",
      url: `${baseUrl}/modules/lynkco-auto.qx.conf`,
      tip: "复制到圈X本地配置或远程重写",
    },
    {
      name: "BoxJS 可视化配置订阅 (.boxjs.json)",
      url: `${baseUrl}/modules/lynkco.boxjs.json`,
      tip: "BoxJS → 订阅 → 添加此链接（不装 BoxJS 也可直接用内置 http://lynkco.auto/）",
    },
  ];

  const itemsHtml = links
    .map(
      (item) => `<div class="card">
      <div class="title">${esc(item.name)}</div>
      <div class="tip">${esc(item.tip)}</div>
      <div class="url"><a href="${esc(item.url)}">${esc(item.url)}</a></div>
      <div class="actions">
        ${item.copyScriptContent ? `<button id="copy-script-btn" class="btn primary" onclick="copyPreloadedScript(this)">加载脚本中...</button>` : ""}
        ${item.downloadUrl ? `<a class="btn" href="${esc(item.downloadUrl)}">下载 领克自动签到.js</a>` : ""}
        ${item.deepLink ? `<a class="btn primary" href="${esc(item.deepLink)}">${esc(item.deepLabel)}</a>` : ""}
        <button class="btn" onclick="copyText('${esc(item.url)}', this)">复制链接</button>
      </div>
    </div>`
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>领克自动签到 · iOS 本地调试分发页</title>
<style>
  body { margin:0; padding:18px 14px 40px; font-family:-apple-system,BlinkMacSystemFont,sans-serif; background:#0b1120; color:#f8fafc; }
  h1 { font-size:20px; margin:0 0 6px; }
  .sub { font-size:13px; color:#94a3b8; margin:0 0 16px; }
  .card { background:#111827; border:1px solid #1f2937; border-radius:12px; padding:14px; margin-bottom:12px; }
  .title { font-weight:600; font-size:15px; color:#38bdf8; }
  .tip { font-size:12px; color:#94a3b8; margin:6px 0 8px; line-height:1.5; }
  .url { font-family:ui-monospace,Menlo,monospace; font-size:12px; word-break:break-all; margin-bottom:10px; }
  .url a { color:#e2e8f0; }
  .actions { display:flex; flex-wrap:wrap; gap:8px; }
  .btn, button { display:inline-block; padding:8px 14px; border:0; border-radius:8px; background:#334155; color:#fff; font-size:13px; font-weight:600; text-decoration:none; cursor:pointer; }
  .btn.primary { background:#2563eb; }
</style>
</head>
<body>
  <h1>领克自动签到 · iOS 局域网安装与调试</h1>
  <p class="sub">当前服务地址：${esc(baseUrl)}（与电脑在同一 Wi-Fi 的 iPhone 均可直接导入）</p>
  ${itemsHtml}
  <textarea id="preload-copy-buf" readonly aria-hidden="true" style="position:fixed;left:-9999px;top:0;opacity:0;"></textarea>
<script>
let __scriptableCode = '';
async function preloadScriptableCode() {
  const btn = document.getElementById('copy-script-btn');
  if (!btn) return;
  try {
    const r = await fetch('/dist/lynkco-scriptable.js', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    __scriptableCode = await r.text();
    const kb = Math.round(__scriptableCode.length / 1024);
    btn.textContent = '一键复制完整脚本 (' + kb + ' KB)';
  } catch (e) {
    btn.textContent = '脚本加载失败，请点右侧下载 .js';
  }
}
function syncCopyText(txt) {
  const buf = document.getElementById('preload-copy-buf');
  buf.value = txt;
  buf.focus();
  buf.select();
  buf.setSelectionRange(0, buf.value.length);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}
function copyPreloadedScript(btn) {
  if (!__scriptableCode) {
    alert('脚本仍在加载或加载失败，请直接点击「下载 领克自动签到.js」。');
    return;
  }
  const orig = btn.textContent;
  if (syncCopyText(__scriptableCode)) {
    btn.textContent = '已复制完整脚本 ✓ 去 Scriptable 粘贴';
    setTimeout(() => btn.textContent = orig, 2500);
    return;
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(__scriptableCode).then(
      () => {
        btn.textContent = '已复制完整脚本 ✓ 去 Scriptable 粘贴';
        setTimeout(() => btn.textContent = orig, 2500);
      },
      () => { alert('Safari 自动复制受限，请直接点击右侧「下载 领克自动签到.js」。'); }
    );
  } else {
    alert('Safari 自动复制受限，请直接点击右侧「下载 领克自动签到.js」。');
  }
}
async function copyText(txt, btn) {
  if (syncCopyText(txt)) {
    btn.textContent = '已复制 ✓';
    setTimeout(() => btn.textContent = '复制链接', 1500);
    return;
  }
  try {
    await navigator.clipboard.writeText(txt);
    btn.textContent = '已复制 ✓';
    setTimeout(() => btn.textContent = '复制链接', 1500);
  } catch {
    prompt('请长按复制链接：', txt);
  }
}
preloadScriptableCode();
</script>
</body>
</html>`;
}

export function createLocalDebugServer({ host = "0.0.0.0", port = 8765, publicHost = "" } = {}) {
  const lanIp = publicHost || detectLanIp();
  const baseUrl = `http://${lanIp}:${port}`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || `${lanIp}:${port}`}`);
    const pathname = reqUrl.pathname;
    const reqBase = `http://${req.headers.host || `${lanIp}:${port}`}`;

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(buildIndexHtml(reqBase));
      return;
    }

    const { distFiles, moduleFiles } = generateAllArtifacts(reqBase);
    if (pathname === "/download/lynkco-scriptable.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Content-Disposition":
          "attachment; filename=\"lynkco-scriptable.js\"; filename*=UTF-8''%E9%A2%86%E5%85%8B%E8%87%AA%E5%8A%A8%E7%AD%BE%E5%88%B0.js",
        "Cache-Control": "no-store",
      });
      res.end(distFiles["lynkco-scriptable.js"]);
      return;
    }

    if (pathname.startsWith("/dist/")) {
      const name = pathname.slice("/dist/".length);
      if (Object.prototype.hasOwnProperty.call(distFiles, name)) {
        const isJson = name.endsWith(".json");
        res.writeHead(200, {
          "Content-Type": isJson
            ? "application/json; charset=utf-8"
            : "application/javascript; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(distFiles[name]);
        return;
      }
    }

    if (pathname.startsWith("/modules/")) {
      const name = pathname.slice("/modules/".length);
      if (Object.prototype.hasOwnProperty.call(moduleFiles, name)) {
        const isJson = name.endsWith(".json");
        res.writeHead(200, {
          "Content-Type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(moduleFiles[name]);
        return;
      }
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  return { server, host, port, baseUrl, lanIp };
}

function main() {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf("--port");
  const port = portIdx >= 0 && args[portIdx + 1] ? Number(args[portIdx + 1]) : 8765;
  const { server, host } = createLocalDebugServer({ port });
  server.listen(port, host, () => {
    console.log(`[LynkCo iOS Local Server] 已启动，可用访问地址：`);
    for (const item of detectLocalIps()) {
      console.log(`  - http://${item.ip}:${port}/  (${item.name})`);
    }
    console.log(`请在 iPhone Safari 中打开上述地址一键导入小火箭/Scriptable。按 Ctrl+C 退出。`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
