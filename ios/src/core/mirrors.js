/**
 * Scriptable 高冗余在线更新镜像源注册表（单一事实来源）：
 * - 严禁内置不受控的第三方公共代理站（如随机 ghproxy），防止供应链劫持；
 * - 优先使用作者本人可控的国内直连镜像（CNB / GitCode / EdgeOne Pages），随后自动回退官方多云 CDN 与 GitHub Raw；
 * - 开通任意国内镜像后，只需将对应项的 `enabled` 改为 `true` 并填入真实地址，重新运行 `node ios/scripts/build.mjs` 即可全网生效。
 */

export const UPDATE_SCRIPT_FILENAME = "lynkco-scriptable.js";
export const UPDATE_MANIFEST_FILENAME = "update-manifest.json";

export const UPDATE_MIRROR_REGISTRY = [
  // ---- 第一梯队：国内骨干网直连（作者自有公开镜像，永久免登录直连，由 GitHub Actions 自动同步） ----
  {
    id: "cnb-cn",
    name: "腾讯 CNB 镜像（国内骨干直连）",
    region: "cn",
    baseUrl: "https://cnb.cool/zimiaonei/lynkco-shizuku-auto/-/git/raw/master/ios/dist",
    enabled: true,
  },
  {
    id: "gitcode-cn",
    name: "GitCode 镜像（国内直连）",
    region: "cn",
    baseUrl: "https://api.gitcode.com/api/v5/repos/zzziao/lynkco-shizuku-auto/raw/ios/dist",
    query: "ref=master",
    enabled: true,
  },
  {
    id: "edgeone-cn",
    name: "腾讯云 EdgeOne 自定义备案域名（国内边缘）",
    region: "cn",
    baseUrl: "", // 若日后在 EdgeOne Makers 绑定已备案自定义域名，填入 https://你的域名/dist 并改 enabled: true
    enabled: false,
  },

  // ---- 第二梯队：全球多云独立 CDN 与源站自动回退 ----
  {
    id: "jsdelivr-cdn",
    name: "jsDelivr 默认智能节点",
    region: "global",
    baseUrl: "https://cdn.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
    enabled: true,
  },
  {
    id: "jsdelivr-fastly",
    name: "jsDelivr Fastly 节点",
    region: "global",
    baseUrl: "https://fastly.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
    enabled: true,
  },
  {
    id: "jsdelivr-testingcf",
    name: "jsDelivr Cloudflare 节点",
    region: "global",
    baseUrl: "https://testingcf.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
    enabled: true,
  },
  {
    id: "jsdelivr-gcore",
    name: "jsDelivr Gcore 节点",
    region: "global",
    baseUrl: "https://gcore.jsdelivr.net/gh/zimiaonei/lynkco-shizuku-auto@master/ios/dist",
    enabled: true,
  },
  {
    id: "edgeone-global",
    name: "腾讯云 EdgeOne Makers（海外边缘）",
    region: "global",
    baseUrl: "https://lynkco-shizuku-auto-968pvuum.edgeone.run/dist",
    enabled: true,
  },
  {
    id: "github-raw",
    name: "GitHub Raw 官方源",
    region: "global",
    baseUrl: "https://raw.githubusercontent.com/zimiaonei/lynkco-shizuku-auto/master/ios/dist",
    enabled: true,
  },
];

export function buildMirrorEntry(item) {
  const cleanBase = String(item.baseUrl || "").trim().replace(/\/+$/, "");
  const suffix = item.query ? `?${String(item.query).replace(/^\?/, "")}` : "";
  const scriptUrl = item.scriptUrl
    ? String(item.scriptUrl).trim()
    : cleanBase
      ? `${cleanBase}/${UPDATE_SCRIPT_FILENAME}${suffix}`
      : "";
  const manifestUrl = item.manifestUrl
    ? String(item.manifestUrl).trim()
    : cleanBase
      ? `${cleanBase}/${UPDATE_MANIFEST_FILENAME}${suffix}`
      : "";
  if (!scriptUrl) return null;
  return {
    id: String(item.id || scriptUrl),
    name: String(item.name || item.id || scriptUrl),
    region: item.region === "cn" ? "cn" : "global",
    baseUrl: cleanBase,
    scriptUrl,
    manifestUrl,
  };
}

export function getEnabledUpdateMirrors() {
  const out = [];
  for (const item of UPDATE_MIRROR_REGISTRY) {
    if (!item.enabled) continue;
    const built = buildMirrorEntry(item);
    if (built) out.push(built);
  }
  return out;
}
