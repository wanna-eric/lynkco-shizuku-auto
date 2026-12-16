import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { generateAllArtifacts } from "../scripts/build.mjs";
import { createLocalDebugServer } from "../tools/serve_local.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IOS_ROOT = path.resolve(__dirname, "..");

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") })
        );
      })
      .on("error", reject);
  });
}

test("dist bundles and modules are strictly synced with source and contain zero Node/external imports", () => {
  const { distFiles, moduleFiles } = generateAllArtifacts();

  for (const [name, expected] of Object.entries(distFiles)) {
    const filePath = path.join(IOS_ROOT, "dist", name);
    assert.ok(fs.existsSync(filePath), `缺少产物 ${name}`);
    const actual = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
    assert.equal(actual, expected, `产物 ${name} 与源码不同步，请重新执行 node ios/scripts/build.mjs`);
    if (name.endsWith(".js")) {
      assert.ok(!/^\s*(import|export)\s+/m.test(actual), `${name} 不得包含未打包的 ES import/export`);
      assert.ok(!/\brequire\s*\(/.test(actual), `${name} 不得包含 Node require()`);
    }
  }

  // 校验 update-manifest.json 的 SHA-256 与 lynkco-scriptable.js 严格一致
  const manifest = JSON.parse(distFiles["update-manifest.json"]);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.scriptFile, "lynkco-scriptable.js");
  const expectedSha = crypto.createHash("sha256").update(distFiles["lynkco-scriptable.js"], "utf8").digest("hex");
  assert.equal(manifest.sha256, expectedSha);
  assert.ok(Array.isArray(manifest.mirrors) && manifest.mirrors.length >= 6);
  assert.ok(manifest.mirrors.every((m) => /^https:\/\//.test(m.scriptUrl)));
  assert.ok(manifest.mirrors.some((m) => m.id === "cnb-cn" && m.region === "cn"));
  assert.ok(manifest.mirrors.some((m) => m.id === "gitcode-cn" && m.region === "cn"));

  for (const [name, expected] of Object.entries(moduleFiles)) {
    const filePath = path.join(IOS_ROOT, "modules", name);
    assert.ok(fs.existsSync(filePath), `缺少模块 ${name}`);
    const actual = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
    assert.equal(actual, expected, `模块 ${name} 与源码不同步`);
  }

  // 校验 BoxJS JSON 合法性与关键结构
  const boxjs = JSON.parse(moduleFiles["lynkco.boxjs.json"]);
  assert.equal(boxjs.apps.length, 1);
  assert.ok(boxjs.apps[0].keys.includes("lynkco_app_secrets"));
  assert.ok(boxjs.apps[0].keys.includes("lynkco_refresh_token"));

  // 校验各代理模块关键字段、默认分支 raw 链接与本地控制台域名
  for (const [name, content] of Object.entries(moduleFiles)) {
    assert.ok(
      !content.includes("/lynkco-shizuku-auto/main/ios"),
      `模块 ${name} 不得引用不存在的 main 分支 URL`
    );
    assert.ok(
      content.includes("https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/dist/"),
      `模块 ${name} 必须指向 master 分支 raw 脚本地址`
    );
  }
  assert.ok(moduleFiles["lynkco-auto.plugin"].includes("[Argument]"));
  assert.ok(moduleFiles["lynkco-auto.plugin"].includes("lynkco.auto = 127.0.0.1"));
  assert.ok(moduleFiles["lynkco-auto.sgmodule"].includes("type=cron"));
  assert.ok(moduleFiles["lynkco-auto.stoverride"].includes("script-providers:"));
  assert.ok(moduleFiles["lynkco-auto.qx.conf"].includes("script-analyze-echo-response"));
  assert.ok(moduleFiles["lynkco-auto-shadowrocket.sgmodule"].includes("http:\\/\\/lynkco\\.auto(\\/|$)"));
});

test("dist bundles execute cleanly inside isolated JavaScriptCore-like vm.Context (no Node globals)", async () => {
  // 1) lynkco-proxy-task.js 执行 /dryrun
  const taskCode = fs.readFileSync(path.join(IOS_ROOT, "dist", "lynkco-proxy-task.js"), "utf8");
  const taskDone = await new Promise((resolve) => {
    const store = new Map();
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      $persistentStore: {
        read: (k) => (store.has(k) ? store.get(k) : null),
        write: (v, k) => {
          store.set(k, String(v));
          return true;
        },
      },
      $httpClient: { get: () => {}, post: () => {} },
      $notification: { post: () => {} },
      $request: { method: "GET", url: "http://lynkco.auto/dryrun" },
      $done: (val) => resolve(val),
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(taskCode, sandbox);
  });
  assert.equal(taskDone.response.status, 200);
  const parsedDry = JSON.parse(taskDone.response.body);
  assert.equal(parsedDry.mode, "dry_run");
  assert.equal(parsedDry.networkCalls, 0);

  // 2) lynkco-proxy-capture.js 执行 MITM 捕获
  const captureCode = fs.readFileSync(path.join(IOS_ROOT, "dist", "lynkco-proxy-capture.js"), "utf8");
  const capStore = new Map();
  let capDone = false;
  const capSandbox = {
    console,
    $persistentStore: {
      read: (k) => (capStore.has(k) ? capStore.get(k) : null),
      write: (v, k) => {
        capStore.set(k, String(v));
        return true;
      },
    },
    $httpClient: { get: () => {}, post: () => {} },
    $notification: { post: () => {} },
    $request: {
      url: "https://app-services.lynkco.com.cn/auth/login/refresh?deviceId=vm-dev-01",
      headers: {},
    },
    $response: {
      body: JSON.stringify({
        code: "success",
        data: { centerTokenDto: { token: "bearerVM_AT_123456", refreshToken: "bearerVM_RT_123456" } },
      }),
    },
    $done: () => {
      capDone = true;
    },
  };
  capSandbox.globalThis = capSandbox;
  vm.runInNewContext(captureCode, capSandbox);
  assert.equal(capDone, true);
  assert.equal(capStore.get("lynkco_refresh_token"), "bearerVM_RT_123456");

  // 3) lynkco-scriptable.js 在无 setTimeout、仅提供 Timer.schedule 的纯 Scriptable 异步上下文中执行
  const scriptableCode = fs.readFileSync(
    path.join(IOS_ROOT, "dist", "lynkco-scriptable.js"),
    "utf8"
  );
  const scriptableOut = await new Promise((resolve, reject) => {
    const kc = new Map();
    const sandbox = {
      console,
      Timer: {
        schedule: (ms, _repeats, cb) => setTimeout(cb, ms),
      },
      config: { runsInWidget: false, runsWithSiri: true },
      args: { shortcutParameter: "dryrun" },
      Keychain: {
        contains: (k) => kc.has(k),
        get: (k) => kc.get(k),
        set: (k, v) => kc.set(k, v),
      },
      Script: {
        setShortcutOutput: (o) => resolve(o),
        complete: () => {},
      },
    };
    sandbox.globalThis = sandbox;
    const promise = vm.runInNewContext(`(async () => {\n${scriptableCode}\n})()`, sandbox);
    Promise.resolve(promise).catch(reject);
  });
  assert.equal(scriptableOut.mode, "dry_run");
  assert.equal(scriptableOut.networkCalls, 0);
});

test("local LAN debug server rewrites module URLs safely and never leaks .env", async () => {
  const { server } = createLocalDebugServer({ host: "127.0.0.1", port: 0, publicHost: "127.0.0.1" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const idx = await httpGetText(`${base}/`);
    assert.equal(idx.status, 200);
    assert.ok(idx.text.includes("lynkco-auto-shadowrocket.sgmodule"));
    assert.ok(idx.text.includes("copyPreloadedScript"));
    assert.ok(idx.text.includes("/download/lynkco-scriptable.js"));

    const sr = await httpGetText(`${base}/modules/lynkco-auto-shadowrocket.sgmodule`);
    assert.equal(sr.status, 200);
    assert.ok(sr.text.includes(`${base}/dist/lynkco-proxy-task.js`));

    const js = await httpGetText(`${base}/dist/lynkco-scriptable.js`);
    assert.equal(js.status, 200);
    assert.ok(js.text.includes("Variables used by Scriptable"));

    const dl = await httpGetText(`${base}/download/lynkco-scriptable.js`);
    assert.equal(dl.status, 200);
    assert.ok(dl.text.includes("Variables used by Scriptable"));

    const mf = await httpGetText(`${base}/dist/update-manifest.json`);
    assert.equal(mf.status, 200);
    const mfJson = JSON.parse(mf.text);
    assert.equal(
      mfJson.sha256,
      crypto.createHash("sha256").update(js.text, "utf8").digest("hex")
    );

    const envAttempt = await httpGetText(`${base}/.env`);
    assert.equal(envAttempt.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("security audit: no hardcoded real secrets, tokens, or personal serials inside ios/", () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else out.push(full);
    }
    return out;
  };
  const files = walk(IOS_ROOT).filter((f) => !f.includes(`${path.sep}tests${path.sep}`));
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    assert.ok(
      !/bearer[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(content),
      `发现疑似真实 Bearer UUID 凭据泄漏: ${file}`
    );
    assert.ok(
      !/https:\/\/api\.day\.app\/[0-9A-Za-z]{16,}/i.test(content),
      `发现疑似真实 Bark Key 泄漏: ${file}`
    );
    assert.ok(
      !/https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[0-9a-f-]{16,}/i.test(content),
      `发现疑似真实飞书 Webhook 泄漏: ${file}`
    );
  }
});
