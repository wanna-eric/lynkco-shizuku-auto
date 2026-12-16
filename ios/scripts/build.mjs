#!/usr/bin/env node
/**
 * 零外部依赖构建脚本：
 * - 将 `ios/src/` 模块按拓扑顺序打包为可直接导入 iOS 的单文件零依赖产物（`ios/dist/*.js`）；
 * - 从单一事实来源生成全生态代理模块与 BoxJS 订阅（`ios/modules/*`）；
 * - 支持 `--check` 校验产物与源码是否完全同步（无脏漂移），以及 `--base-url <url>` 自定义脚本托管前缀。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  UPDATE_MANIFEST_FILENAME,
  UPDATE_SCRIPT_FILENAME,
  getEnabledUpdateMirrors,
} from "../src/core/mirrors.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IOS_ROOT = path.resolve(__dirname, "..");
const SRC_ROOT = path.join(IOS_ROOT, "src");
const DIST_ROOT = path.join(IOS_ROOT, "dist");
const MODULES_ROOT = path.join(IOS_ROOT, "modules");

export const DEFAULT_REPO_RAW_BASE =
  "https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios";
export const VERSION = "1.0.0-beta.1";

function normalizeModuleId(absPath) {
  return path.relative(SRC_ROOT, absPath).split(path.sep).join("/");
}

function collectGraph(entryAbsPath, visited = new Set(), order = []) {
  const resolved = path.resolve(entryAbsPath);
  if (visited.has(resolved)) {
    return order;
  }
  visited.add(resolved);
  const code = fs.readFileSync(resolved, "utf8");
  const importRe = /import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']\s*;/g;
  let match;
  while ((match = importRe.exec(code)) !== null) {
    const spec = match[2];
    if (!spec.startsWith(".")) {
      throw new Error(`禁止在 iOS 零依赖源码中导入外部包: ${spec} (${resolved})`);
    }
    const depPath = path.resolve(path.dirname(resolved), spec);
    collectGraph(depPath, visited, order);
  }
  order.push(resolved);
  return order;
}

function transformModuleToFactory(absPath) {
  const modId = normalizeModuleId(absPath);
  const raw = fs.readFileSync(absPath, "utf8").replace(/\r\n/g, "\n");
  const exportedNames = new Set();

  // 1. 替换 ES import 为 __m[...] 解构
  let body = raw.replace(
    /import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']\s*;/g,
    (_, bindings, spec) => {
      const depId = normalizeModuleId(path.resolve(path.dirname(absPath), spec));
      const mapped = bindings
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((item) => {
          const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(item);
          return asMatch ? `${asMatch[1]}: ${asMatch[2]}` : item;
        })
        .join(", ");
      return `const { ${mapped} } = __m[${JSON.stringify(depId)}];`;
    }
  );

  // 2. 收集并剥离 export 声明
  body = body.replace(
    /^export\s+(async\s+function|function|class|const|let|var)\s+([A-Za-z0-9_$]+)/gm,
    (_, kind, name) => {
      exportedNames.add(name);
      return `${kind} ${name}`;
    }
  );

  // 3. 收集并剥离独立 `export { a, b };`
  body = body.replace(/^export\s+\{([^}]+)\}\s*;/gm, (_, names) => {
    for (const part of names.split(",")) {
      const cleaned = part.trim();
      if (!cleaned) continue;
      const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(cleaned);
      if (asMatch) {
        exportedNames.add(`${asMatch[2]}: ${asMatch[1]}`);
      } else {
        exportedNames.add(cleaned);
      }
    }
    return "";
  });

  if (/^\s*(import|export)\s+/m.test(body)) {
    throw new Error(`模块 ${modId} 仍残留未转换的 import/export 语句，请检查语法`);
  }

  const exportList = Array.from(exportedNames).join(", ");
  return `  __m[${JSON.stringify(modId)}] = (function () {\n${body
    .split("\n")
    .map((line) => (line ? `    ${line}` : ""))
    .join("\n")}\n    return { ${exportList} };\n  })();`;
}

export function buildBundle({ entryRelPath, headerComment, bootstrapCode, topLevelAwait = false }) {
  const entryAbs = path.join(SRC_ROOT, entryRelPath);
  const order = collectGraph(entryAbs);
  const factories = order.map((file) => transformModuleToFactory(file)).join("\n\n");
  const entryId = normalizeModuleId(entryAbs);

  const openWrapper = topLevelAwait
    ? "await (async function (globalScope) {"
    : "(function (globalScope) {";
  const output = `${headerComment.trimEnd()}
${openWrapper}
  "use strict";
  const __m = Object.create(null);

${factories}

  const __entry = __m[${JSON.stringify(entryId)}];
${bootstrapCode}
})(typeof globalThis !== "undefined" ? globalThis : this);
`;

  // 离线语法校验（仅编译检查，不执行）
  if (topLevelAwait) {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    new AsyncFunction(output);
  } else {
    new Function(output);
  }
  return output;
}

export function generateModules(baseUrl = DEFAULT_REPO_RAW_BASE) {
  const cleanBase = String(baseUrl || DEFAULT_REPO_RAW_BASE).replace(/\/+$/, "");
  const taskUrl = `${cleanBase}/dist/lynkco-proxy-task.js`;
  const captureUrl = `${cleanBase}/dist/lynkco-proxy-capture.js`;
  const repoUrl = "https://github.com/zimiaonei/lynkco-shizuku-auto";

  const loonPlugin = `#!name=领克自动签到
#!desc=领克 App 每日自动签到、帖子分享与多渠道推送（支持内置 Web 控制台 http://lynkco.auto/ 与可选一次 MITM 捕获 RefreshToken）
#!author=zimiaonei
#!homepage=${repoUrl}
#!tag=签到,领克,自动化
#!system=iOS
#!date=2026-12-15

[Argument]
cronExpr = input, "30 7 * * *", tag=每日定时 Cron, desc=默认每天 07:30 自动签到并分享（5位 Cron：分 时 日 月 周）
doShare = switch, true, tag=每日帖子分享, desc=关闭后仅执行每日签到
skipIfDone = switch, true, tag=当日防重跳过, desc=今日已完成时自动跳过
enableLocalNotify = switch, true, tag=iOS 本地通知, desc=任务完成后推送系统通知
barkGroup = input, "example", tag=Bark 推送分组, desc=仅在配置 Bark Key 后生效
barkMethod = select, "get", "post", tag=Bark 请求方式, desc=推荐默认 GET

[Host]
lynkco.auto = 127.0.0.1

[Script]
# 1. 每日定时自动签到 + 分享
cron {cronExpr} script-path=${taskUrl}, timeout=60, tag=领克每日自动签到, argument={doShare,skipIfDone,enableLocalNotify,barkGroup,barkMethod}

# 2. 内置零依赖 Web 控制台与手动触发（浏览器打开 http://lynkco.auto/）
http-request ^http:\\/\\/lynkco\\.auto(\\/|$) script-path=${taskUrl}, requires-body=true, timeout=60, tag=领克本地控制台

# 3. 可选：捕获领克登录/续期响应中的 30 天 RefreshToken 与 DeviceId（兼容短信/一键/续期等全部 /auth/ 接口，捕完即可关闭 MITM）
http-response ^https:\\/\\/app-services\\.lynkco\\.com\\.cn\\/auth\\/ script-path=${captureUrl}, requires-body=true, timeout=15, tag=领克捕获RefreshToken, enable=false

# 4. 可选：捕获业务请求头中的 DeviceId 与 X-Ca-Key
http-request ^https:\\/\\/app-api-gw-toc\\.lynkco\\.com\\/(up|app)\\/ script-path=${captureUrl}, requires-body=false, timeout=15, tag=领克捕获设备标识, enable=false

[MitM]
hostname = *.lynkco.com.cn, *.lynkco.com
`;

  const surgeModule = `#!name=领克自动签到
#!desc=领克 App 每日自动签到、帖子分享与多渠道推送；内置本地控制台 http://lynkco.auto/（无需 BoxJS 亦可配置）
#!system=ios
#!category=自动化

[Host]
lynkco.auto = 127.0.0.1

[Script]
领克每日自动签到 = type=cron, cronexp="30 7 * * *", wake-system=1, timeout=60, script-path=${taskUrl}
领克本地控制台 = type=http-request, pattern=^http:\\/\\/lynkco\\.auto(\\/|$), requires-body=1, timeout=60, script-path=${taskUrl}
领克捕获RefreshToken = type=http-response, pattern=^https:\\/\\/app-services\\.lynkco\\.com\\.cn\\/auth\\/, requires-body=1, timeout=15, script-path=${captureUrl}
领克捕获设备标识 = type=http-request, pattern=^https:\\/\\/app-api-gw-toc\\.lynkco\\.com\\/(up|app)\\/, requires-body=0, timeout=15, script-path=${captureUrl}

[MITM]
hostname = %APPEND% *.lynkco.com.cn, *.lynkco.com
`;

  const stashOverride = `name: "领克自动签到"
desc: "领克 App 每日自动签到、帖子分享与多渠道推送；浏览器访问 http://lynkco.auto/ 打开内置配置面板"
category: "自动化"
author: "zimiaonei"

hosts:
  lynkco.auto: 127.0.0.1

http:
  mitm:
    - "*.lynkco.com.cn"
    - "*.lynkco.com"
  script:
    - match: "^http:\\\\/\\\\/lynkco\\\\.auto(\\\\/|$)"
      name: "lynkco-proxy-task"
      type: request
      require-body: true
      timeout: 60
    - match: "^https:\\\\/\\\\/app-services\\\\.lynkco\\\\.com\\\\.cn\\\\/auth\\\\/"
      name: "lynkco-proxy-capture"
      type: response
      require-body: true
      timeout: 15
    - match: "^https:\\\\/\\\\/app-api-gw-toc\\\\.lynkco\\\\.com\\\\/(up|app)\\\\/"
      name: "lynkco-proxy-capture"
      type: request
      require-body: false
      timeout: 15

cron:
  script:
    - name: "lynkco-proxy-task"
      cron: "30 7 * * *"
      timeout: 60

script-providers:
  lynkco-proxy-task:
    url: "${taskUrl}"
    interval: 86400
  lynkco-proxy-capture:
    url: "${captureUrl}"
    interval: 86400
`;

  const qxConf = `# 领克自动签到 · Quantumult X 配置片段
# 使用说明：
# 1. 将 [task_local] 内容添加到 Quantumult X 配置文件的 [task_local] 段；
# 2. 将 [rewrite_local] 与 [mitm] 内容作为远程重写引用，或直接合并到本地配置；
# 3. 开启后在 Safari 打开 http://lynkco.auto/ 即可可视化配置密钥与测试。

[task_local]
30 7 * * * ${taskUrl}, tag=领克每日自动签到, enabled=true

[rewrite_local]
^http:\\/\\/lynkco\\.auto(\\/|$) url script-analyze-echo-response ${taskUrl}
^https:\\/\\/app-services\\.lynkco\\.com\\.cn\\/auth\\/ url script-response-body ${captureUrl}
^https:\\/\\/app-api-gw-toc\\.lynkco\\.com\\/(up|app)\\/ url script-request-header ${captureUrl}

[mitm]
hostname = *.lynkco.com.cn, *.lynkco.com
`;

  const shadowrocketModule = `#!name=领克自动签到（小火箭专用）
#!desc=适配 Shadowrocket：内置本地控制台 http://lynkco.auto/ 与快捷指令定时入口 http://lynkco.auto/run，并支持开启一次 HTTPS 解密自动捕获 RefreshToken
#!system=ios

[Host]
lynkco.auto = 127.0.0.1

[Script]
# 1. 内置可视化控制台（Safari 打开 http://lynkco.auto/）与快捷指令定时触发入口（http://lynkco.auto/run）
领克控制台与快捷指令触发 = type=http-request, pattern=^http:\\/\\/lynkco\\.auto(\\/|$), requires-body=1, timeout=60, script-path=${taskUrl}

# 2. 开启 HTTPS 解密后退出并重登一次领克 App，自动捕获 30 天 RefreshToken（兼容短信/一键/续期等全部 /auth/ 接口，捕完可关解密）
领克捕获RefreshToken = type=http-response, pattern=^https:\\/\\/app-services\\.lynkco\\.com\\.cn\\/auth\\/, requires-body=1, timeout=15, script-path=${captureUrl}

# 3. 捕获业务请求头中的 DeviceId 与 X-Ca-Key
领克捕获设备标识 = type=http-request, pattern=^https:\\/\\/app-api-gw-toc\\.lynkco\\.com\\/(up|app)\\/, requires-body=0, timeout=15, script-path=${captureUrl}

[MITM]
hostname = %APPEND% *.lynkco.com.cn, *.lynkco.com
`;

  const boxjsObj = {
    id: "io.github.lkyauto.lynkco.ios",
    name: "领克自动签到（iOS）",
    author: "@zimiaonei",
    repo: repoUrl,
    apps: [
      {
        id: "lynkco_ios_auto",
        name: "领克每日签到与分享",
        author: "@zimiaonei",
        repo: repoUrl,
        keys: [
          "lynkco_app_secrets",
          "lynkco_native_app_key",
          "lynkco_native_app_secret",
          "lynkco_native_app_code",
          "lynkco_login_app_code",
          "lynkco_refresh_token",
          "lynkco_device_id",
          "lynkco_token",
          "lynkco_do_share",
          "lynkco_skip_if_done",
          "lynkco_notify_on_skip",
          "lynkco_enable_local_notify",
          "lynkco_energy_delay",
          "lynkco_bark_key",
          "lynkco_bark_group",
          "lynkco_bark_ttl",
          "lynkco_bark_method",
          "lynkco_feishu_webhook",
          "lynkco_dingtalk_webhook",
          "lynkco_wecom_webhook",
          "lynkco_auto_state_v1",
        ],
        descs_html: [
          "<b>快速上手：</b>",
          "1. 填入应用签名密钥（推荐直接粘贴 <code>LYNKCO_APP_SECRETS</code> JSON）；",
          "2. 填入 <code>refreshToken</code> + <code>deviceId</code>（或在代理工具开启一次 MITM 后重登领克 App 自动捕获）；",
          "3. 不装 BoxJS 也可直接用 Safari 访问 <code>http://lynkco.auto/</code> 管理配置与手动试跑。",
        ],
        settings: [
          {
            id: "lynkco_app_secrets",
            name: "整合签名密钥 JSON（推荐）",
            val: "",
            type: "textarea",
            placeholder: '{"nativeAppKey":"","nativeAppSecret":"","nativeAppCode":"","loginAppCode":""}',
            desc: "与桌面/Python 版的 LYNKCO_APP_SECRETS 格式一致；单独填写下方字段时会覆盖 JSON 同名项。",
          },
          {
            id: "lynkco_native_app_key",
            name: "Native AppKey（可选覆盖）",
            val: "",
            type: "text",
            desc: "9 位数字应用标识，MITM 捕获或单独填写。",
          },
          {
            id: "lynkco_native_app_secret",
            name: "Native AppSecret（可选覆盖）",
            val: "",
            type: "text",
            desc: "32 位阿里云网关 HMAC 签名密钥。",
          },
          {
            id: "lynkco_native_app_code",
            name: "Native AppCode（可选覆盖）",
            val: "",
            type: "text",
            desc: "refreshToken 优先续期通道所需 AppCode。",
          },
          {
            id: "lynkco_refresh_token",
            name: "RefreshToken（30 天自动续期）",
            val: "",
            type: "textarea",
            placeholder: "bearer...",
            desc: "开启 MITM 重登领克 App 可自动填入；后续自动续期的新值存放在运行态，不会被旧值覆盖。",
          },
          {
            id: "lynkco_device_id",
            name: "DeviceId",
            val: "",
            type: "text",
            desc: "与 RefreshToken 配套的设备标识（gl_dev_id / deviceId）。",
          },
          {
            id: "lynkco_do_share",
            name: "执行每日帖子分享",
            val: true,
            type: "boolean",
            desc: "关闭后仅执行每日签到。",
          },
          {
            id: "lynkco_skip_if_done",
            name: "当日幂等防重跳过",
            val: true,
            type: "boolean",
            desc: "北京时间当日已完成时自动跳过，避免重复请求。",
          },
          {
            id: "lynkco_enable_local_notify",
            name: "iOS 系统本地通知",
            val: true,
            type: "boolean",
            desc: "运行完成后推送本地系统横幅。",
          },
          {
            id: "lynkco_bark_key",
            name: "Bark Key（可选）",
            val: "",
            type: "text",
            desc: "Bark App 推送 Key，留空跳过。",
          },
          {
            id: "lynkco_bark_group",
            name: "Bark 分组",
            val: "example",
            type: "text",
            desc: "默认 example。",
          },
          {
            id: "lynkco_bark_method",
            name: "Bark 请求方式",
            val: "get",
            type: "radios",
            items: [
              { key: "get", label: "GET（默认）" },
              { key: "post", label: "POST JSON" },
            ],
            desc: "默认 GET 兼容全部 Bark 服务端。",
          },
          {
            id: "lynkco_feishu_webhook",
            name: "飞书 Webhook（可选）",
            val: "",
            type: "text",
          },
          {
            id: "lynkco_dingtalk_webhook",
            name: "钉钉 Webhook（可选）",
            val: "",
            type: "text",
          },
          {
            id: "lynkco_wecom_webhook",
            name: "企业微信 Webhook（可选）",
            val: "",
            type: "text",
          },
        ],
        scripts: [
          {
            name: "立即执行每日签到与分享",
            script: taskUrl,
          },
        ],
      },
    ],
  };

  return {
    "lynkco-auto.plugin": loonPlugin,
    "lynkco-auto.sgmodule": surgeModule,
    "lynkco-auto.stoverride": stashOverride,
    "lynkco-auto.qx.conf": qxConf,
    "lynkco-auto-shadowrocket.sgmodule": shadowrocketModule,
    "lynkco.boxjs.json": `${JSON.stringify(boxjsObj, null, 2)}\n`,
  };
}

export function generateAllArtifacts(baseUrl = DEFAULT_REPO_RAW_BASE) {
  const scriptableHeader = `// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-blue; icon-glyph: car;
/**
 * Lynk & Co iOS Auto (Scriptable 全功能独立版 v${VERSION})
 * 零外部依赖 · 密钥存 iOS Keychain · 支持桌面小组件 + 快捷指令每日自动运行 + 内置滑块短信登录
 * Source: https://github.com/zimiaonei/lynkco-shizuku-auto
 */`;

  const proxyTaskHeader = `/**
 * Lynk & Co iOS Auto (代理客户端通用任务 & 内置 Web 控制台 v${VERSION})
 * 兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket · 零外部依赖
 * Source: https://github.com/zimiaonei/lynkco-shizuku-auto
 */`;

  const proxyCaptureHeader = `/**
 * Lynk & Co iOS Auto (代理客户端 MITM 凭据捕获脚本 v${VERSION})
 * 兼容 Loon / Surge / Stash / Quantumult X / Shadowrocket · 零外部依赖
 * Source: https://github.com/zimiaonei/lynkco-shizuku-auto
 */`;

  const scriptableBundle = buildBundle({
    entryRelPath: "hosts/scriptable_app.js",
    headerComment: scriptableHeader,
    topLevelAwait: true,
    bootstrapCode: `  if (globalScope && globalScope.__LYNKCO_IOS_EXPORT_ONLY__) {
    globalScope.__LYNKCO_IOS_BUNDLE__ = __entry;
    return;
  }
  try {
    await __entry.runScriptableMain(globalScope);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (typeof console !== "undefined" && console.error) {
      console.error("[LynkCo-Scriptable] " + msg);
    }
    if (globalScope.Script && typeof globalScope.Script.complete === "function") {
      globalScope.Script.complete();
    }
  }`,
  });

  const scriptableSha256 = crypto.createHash("sha256").update(scriptableBundle, "utf8").digest("hex");
  const cleanBase = String(baseUrl || DEFAULT_REPO_RAW_BASE).replace(/\/+$/, "");
  const isCustomBase = cleanBase !== DEFAULT_REPO_RAW_BASE;
  const manifestMirrors = isCustomBase
    ? [
        {
          id: "custom-base",
          name: "当前分发源",
          region: "cn",
          scriptUrl: `${cleanBase}/dist/${UPDATE_SCRIPT_FILENAME}`,
          manifestUrl: `${cleanBase}/dist/${UPDATE_MANIFEST_FILENAME}`,
        },
      ]
    : getEnabledUpdateMirrors().map(({ id, name, region, scriptUrl, manifestUrl }) => ({
        id,
        name,
        region,
        scriptUrl,
        manifestUrl,
      }));
  const updateManifestJson = `${JSON.stringify(
    {
      schemaVersion: 1,
      version: VERSION,
      scriptFile: UPDATE_SCRIPT_FILENAME,
      sha256: scriptableSha256,
      bytes: Buffer.byteLength(scriptableBundle, "utf8"),
      mirrors: manifestMirrors,
    },
    null,
    2
  )}\n`;

  const distFiles = {
    "lynkco-scriptable.js": scriptableBundle,
    "update-manifest.json": updateManifestJson,
    "lynkco-proxy-task.js": buildBundle({
      entryRelPath: "hosts/proxy_task.js",
      headerComment: proxyTaskHeader,
      bootstrapCode: `  if (globalScope && globalScope.__LYNKCO_IOS_EXPORT_ONLY__) {
    globalScope.__LYNKCO_IOS_BUNDLE__ = __entry;
    return;
  }
  Promise.resolve()
    .then(() => __entry.runProxyTaskMain(globalScope))
    .catch((err) => {
      const msg = err && err.message ? err.message : String(err);
      if (typeof console !== "undefined" && console.log) {
        console.log("[LynkCo-ProxyTask] FATAL: " + msg);
      }
      if (typeof globalScope.$done === "function") {
        globalScope.$done({});
      }
    });`,
    }),
    "lynkco-proxy-capture.js": buildBundle({
      entryRelPath: "hosts/proxy_capture.js",
      headerComment: proxyCaptureHeader,
      bootstrapCode: `  if (globalScope && globalScope.__LYNKCO_IOS_EXPORT_ONLY__) {
    globalScope.__LYNKCO_IOS_BUNDLE__ = __entry;
    return;
  }
  __entry.runProxyCaptureMain(globalScope);`,
    }),
  };

  const moduleFiles = generateModules(baseUrl);
  return { distFiles, moduleFiles };
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const baseIdx = args.indexOf("--base-url");
  const baseUrl = baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : DEFAULT_REPO_RAW_BASE;

  const { distFiles, moduleFiles } = generateAllArtifacts(baseUrl);
  const allTargets = [
    ...Object.entries(distFiles).map(([name, content]) => ({
      filePath: path.join(DIST_ROOT, name),
      content,
    })),
    ...Object.entries(moduleFiles).map(([name, content]) => ({
      filePath: path.join(MODULES_ROOT, name),
      content,
    })),
  ];

  if (checkOnly) {
    const drifted = [];
    for (const { filePath, content } of allTargets) {
      if (!fs.existsSync(filePath)) {
        drifted.push(`缺失产物: ${path.relative(IOS_ROOT, filePath)}`);
        continue;
      }
      const existing = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
      if (existing !== content) {
        drifted.push(`产物与源码不一致: ${path.relative(IOS_ROOT, filePath)}`);
      }
    }
    if (drifted.length > 0) {
      console.error("[build --check] 校验失败:\n" + drifted.join("\n"));
      process.exit(1);
    }
    console.log(`[build --check] 通过：共校验 ${allTargets.length} 个分发产物，均与源码同步。`);
    return;
  }

  fs.mkdirSync(DIST_ROOT, { recursive: true });
  fs.mkdirSync(MODULES_ROOT, { recursive: true });
  for (const { filePath, content } of allTargets) {
    fs.writeFileSync(filePath, content, "utf8");
    console.log(`Generated ${path.relative(IOS_ROOT, filePath)} (${Buffer.byteLength(content, "utf8")} bytes)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
