/**
 * 多渠道通知与报告构建模块（对齐 `src/lynkco/notify.py`）：
 * - 支持 iOS 本地系统通知 + Bark（GET 默认 / 可选 POST）+ 飞书 + 钉钉 + 企业微信；
 * - 严格实现单渠道异常隔离，绝不因通知失败导致主任务失败或泄露敏感 Key/Webhook。
 */

import { buildRequestUrl } from "./signature.js";

export const BARK_DEFAULT_BASE = "https://api.day.app";
export const BARK_DEFAULT_GROUP = "example";
export const BARK_DEFAULT_TTL = 600;
export const BARK_DEFAULT_METHOD = "get";

export function extractPoint(energyResp) {
  const point = energyResp && energyResp.data ? energyResp.data.point : undefined;
  return point !== undefined && point !== null ? String(point) : "?";
}

export function extractGrowth(growthResp) {
  const data = (growthResp && growthResp.data) || {};
  const level = data.accountLevelVo || data;
  return [
    level.name !== undefined && level.name !== null ? String(level.name) : "?",
    level.growth !== undefined && level.growth !== null ? String(level.growth) : "?",
  ];
}

export function extractTasks(tasksResp) {
  const rawTasks = (tasksResp && tasksResp.data) || [];
  if (!Array.isArray(rawTasks)) {
    return [];
  }
  const out = [];
  for (const task of rawTasks) {
    if (!task || typeof task !== "object") {
      continue;
    }
    const rewards = task.rewardContent;
    const reward = Array.isArray(rewards)
      ? rewards.map((x) => String(x)).join(", ")
      : rewards
      ? String(rewards)
      : "";
    out.push({
      name: String(task.taskName || "?"),
      process: String(task.taskProcess || "?"),
      reward: reward || "无奖励字段",
    });
  }
  return out;
}

/**
 * 组装完整 Markdown 推送正文（与 Python `build_markdown_report` 保持完全一致格式）。
 */
export function buildMarkdownReport(result) {
  const lines = [];

  if (result.alreadySigned) {
    lines.push("### 签到");
    lines.push("- 今日已签到，无需重复签到");
  } else {
    const signResult = result.signResult || {};
    const signOk = Boolean(signResult.success);
    const signData = signResult.data || {};
    if (signOk) {
      lines.push("### 签到成功");
      if (signData.rewardEnergyNumber !== undefined && signData.rewardEnergyNumber !== null && Number(signData.rewardEnergyNumber) !== 0) {
        lines.push(`- 本次奖励能量体：**+${signData.rewardEnergyNumber}**`);
      }
      if (signData.rewardPointNumber !== undefined && signData.rewardPointNumber !== null && Number(signData.rewardPointNumber) !== 0) {
        lines.push(`- 本次奖励 Co 积分：**+${signData.rewardPointNumber}**`);
      }
      if (signData.rewardSignCardNumber !== undefined && signData.rewardSignCardNumber !== null && Number(signData.rewardSignCardNumber) !== 0) {
        lines.push(`- 本次奖励补签卡：**+${signData.rewardSignCardNumber} 张**`);
      }
    } else {
      lines.push("### 签到失败");
      lines.push(`- ${signResult.message || "未知错误"}`);
    }
  }

  const continueData = (result.continueInfo && result.continueInfo.data) || {};
  if (continueData.continueDays !== undefined && continueData.continueDays !== null) {
    lines.push(`- 连续签到：**${continueData.continueDays} 天**`);
  }
  if (continueData.signCardNumber !== undefined && continueData.signCardNumber !== null) {
    lines.push(`- 签到卡剩余：**${continueData.signCardNumber} 张**`);
  }

  if (result.shareResult !== null && result.shareResult !== undefined) {
    lines.push("\n### 分享任务");
    if (result.shareResult.ok) {
      lines.push("- 状态：**上报成功**");
      if (result.shareResult.articleTitle) {
        lines.push(`- 分享文章：${result.shareResult.articleTitle}`);
      }
    } else {
      const detail = result.shareResult.detail || {};
      lines.push(`- 状态：**失败**（${detail.message || "详情见日志"}）`);
    }
  }

  const [lvlBefore, growthBefore] = extractGrowth(result.growthBefore || {});
  const [lvlAfter, growthAfter] = extractGrowth(result.growthAfter || {});
  lines.push("\n### 能量体（成长值）");
  let growthDeltaStr = "";
  const gBeforeNum = Number(growthBefore);
  const gAfterNum = Number(growthAfter);
  if (
    growthBefore !== "?" &&
    growthAfter !== "?" &&
    Number.isFinite(gBeforeNum) &&
    Number.isFinite(gAfterNum)
  ) {
    const gDelta = Math.trunc(gAfterNum) - Math.trunc(gBeforeNum);
    growthDeltaStr = gDelta > 0 ? `（+${gDelta}）` : gDelta < 0 ? `（${gDelta}）` : "（无变化）";
  }
  lines.push(`- ${lvlBefore} ${growthBefore} -> **${lvlAfter} ${growthAfter}** ${growthDeltaStr}`.trimEnd());

  const tasks = extractTasks(result.tasksAfter || result.tasksBefore || {});
  if (tasks.length > 0) {
    lines.push("\n### 任务进度");
    for (const task of tasks) {
      lines.push(`- ${task.name}：\`${task.process}\`（${task.reward}）`);
    }
  }

  const pointBefore = extractPoint(result.energyBefore || {});
  const pointAfter = extractPoint(result.energyAfter || {});
  lines.push("\n### Co 积分变化");
  let deltaStr = "";
  const beforeNum = Number(pointBefore);
  const afterNum = Number(pointAfter);
  if (
    pointBefore !== "?" &&
    pointAfter !== "?" &&
    Number.isFinite(beforeNum) &&
    Number.isFinite(afterNum)
  ) {
    const delta = Math.trunc(afterNum) - Math.trunc(beforeNum);
    deltaStr = delta > 0 ? `（+${delta}）` : delta < 0 ? `（${delta}）` : "（无变化）";
  }
  lines.push(`- ${pointBefore} -> **${pointAfter}** ${deltaStr}`.trimEnd());

  return lines.join("\n");
}

/**
 * 组装适合 iOS 弹窗/通知横幅展示的精简摘要。
 */
export function buildShortSummary(result) {
  const signPart = result.alreadySigned
    ? "签到: 今日已签"
    : result.signResult && result.signResult.success
    ? "签到: 成功"
    : "签到: 失败";
  const sharePart =
    result.shareResult === null || result.shareResult === undefined
      ? "分享: 已跳过"
      : result.shareResult.ok
      ? "分享: 成功"
      : "分享: 失败";
  const pBefore = extractPoint(result.energyBefore || {});
  const pAfter = extractPoint(result.energyAfter || {});
  const [, gBefore] = extractGrowth(result.growthBefore || {});
  const [, gAfter] = extractGrowth(result.growthAfter || {});
  const energyPart = gAfter !== "?" ? ` · 能量体 ${gBefore}→${gAfter}` : "";
  const continueDays =
    result.continueInfo && result.continueInfo.data && result.continueInfo.data.continueDays;
  const daysPart = continueDays !== undefined && continueDays !== null ? ` · 连签${continueDays}天` : "";
  return `${signPart} | ${sharePart} | Co积分 ${pBefore}→${pAfter}${energyPart}${daysPart}`;
}

export function getConfiguredNotifyChannels(config = {}) {
  return {
    bark: Boolean(String(config.barkKey || "").trim()),
    feishu: Boolean(String(config.feishuWebhook || "").trim()),
    dingtalk: Boolean(String(config.dingtalkWebhook || "").trim()),
    wecom: Boolean(String(config.wecomWebhook || "").trim()),
  };
}

function resolveBarkTtl(rawTtl) {
  if (rawTtl === undefined || rawTtl === null || String(rawTtl).trim() === "") {
    return BARK_DEFAULT_TTL;
  }
  const lowered = String(rawTtl).trim().toLowerCase();
  if (lowered === "0" || lowered === "none" || lowered === "off" || lowered === "false") {
    return null;
  }
  const num = Number.parseInt(lowered, 10);
  return Number.isFinite(num) && num > 0 ? num : BARK_DEFAULT_TTL;
}

export async function sendBarkNotification({
  title,
  markdownBody,
  config = {},
  httpRequest,
  redactor = null,
}) {
  const barkKey = String(config.barkKey || "").trim();
  if (!barkKey) {
    return { skipped: true };
  }
  if (redactor) {
    redactor.register(barkKey);
  }
  const group = String(config.barkGroup || "").trim() || BARK_DEFAULT_GROUP;
  const ttl = resolveBarkTtl(config.barkTtl);
  const method = String(config.barkMethod || BARK_DEFAULT_METHOD).trim().toLowerCase() === "post"
    ? "post"
    : "get";
  const icon = String(config.barkIcon || "").trim();
  const baseUrl = String(config.barkBaseUrl || BARK_DEFAULT_BASE).trim().replace(/\/+$/, "");

  if (method === "get") {
    const path = `/${barkKey}/${encodeURIComponent(String(title))}/${encodeURIComponent(
      String(markdownBody)
    )}`;
    const params = { group };
    if (ttl !== null) {
      params.ttl = String(ttl);
    }
    if (icon) {
      params.icon = icon;
    }
    const url = buildRequestUrl(baseUrl, path, params);
    const resp = await httpRequest({ method: "GET", url, headers: {}, timeoutMs: 15000 });
    return resp.json || { statusCode: resp.status };
  }

  const payload = {
    title: String(title),
    markdown: String(markdownBody),
    group,
    level: "active",
  };
  if (ttl !== null) {
    payload.ttl = ttl;
  }
  if (icon) {
    payload.icon = icon;
  }
  const resp = await httpRequest({
    method: "POST",
    url: `${baseUrl}/${barkKey}`,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
    timeoutMs: 15000,
  });
  return resp.json || { statusCode: resp.status };
}

async function postWebhook({ url, payload, httpRequest, redactor }) {
  const cleaned = String(url || "").trim();
  if (!cleaned) {
    return { skipped: true };
  }
  if (redactor) {
    redactor.register(cleaned);
  }
  const resp = await httpRequest({
    method: "POST",
    url: cleaned,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
    timeoutMs: 15000,
  });
  return resp.json || { statusCode: resp.status };
}

export async function sendAllNotifications({
  title,
  markdownBody,
  shortSummary,
  config = {},
  httpRequest,
  localNotify = null,
  redactor = null,
}) {
  const results = {};

  if (typeof localNotify === "function" && config.enableLocalNotify !== false) {
    try {
      await localNotify(title, shortSummary || markdownBody);
      results.local = { ok: true };
    } catch (err) {
      results.local = {
        skipped: true,
        error: redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err),
      };
    }
  } else {
    results.local = { skipped: true };
  }

  const runChannel = async (name, fn) => {
    try {
      results[name] = await fn();
    } catch (err) {
      results[name] = {
        skipped: true,
        error: redactor ? redactor.redactText(String(err.message || err)) : String(err.message || err),
      };
    }
  };

  await runChannel("bark", () =>
    sendBarkNotification({ title, markdownBody, config, httpRequest, redactor })
  );
  await runChannel("wecom", () =>
    postWebhook({
      url: config.wecomWebhook,
      payload: { msgtype: "markdown", markdown: { content: `# ${title}\n\n${markdownBody}` } },
      httpRequest,
      redactor,
    })
  );
  await runChannel("dingtalk", () =>
    postWebhook({
      url: config.dingtalkWebhook,
      payload: { msgtype: "markdown", markdown: { title, text: `## ${title}\n\n${markdownBody}` } },
      httpRequest,
      redactor,
    })
  );
  await runChannel("feishu", () =>
    postWebhook({
      url: config.feishuWebhook,
      payload: {
        msg_type: "interactive",
        card: {
          header: { title: { tag: "plain_text", content: title }, template: "blue" },
          elements: [{ tag: "markdown", content: markdownBody }],
        },
      },
      httpRequest,
      redactor,
    })
  );

  return results;
}
