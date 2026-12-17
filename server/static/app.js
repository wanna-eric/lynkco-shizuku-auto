(() => {
  "use strict";

  const ALLOWED_GEETEST_HOSTS = ["geely.com", "geetest.com", "lynkco.com"];

  const state = {
    publicInfo: null,
    account: null,
    geetestSessionId: "",
    geetestActiveMobile: "",
    geetestObj: null,
    loadedScriptServer: "",
    smsCooldownTimer: null,
    clearChannels: new Set(),
    confirmMode: "",
    legalModalRequired: false,
  };

  function getCookie(name) {
    const prefix = `${name}=`;
    const parts = document.cookie ? document.cookie.split(";") : [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
    return "";
  }

  function showToast(message, level = "info") {
    const toast = document.getElementById("global-toast");
    const announcer = document.getElementById("live-announcer");
    toast.className = "toast";
    if (level === "danger") toast.classList.add("alert-danger");
    else if (level === "warning") toast.classList.add("alert-warning");
    else if (level === "success") toast.classList.add("alert-success");
    toast.textContent = message;
    toast.hidden = false;
    announcer.textContent = message;
  }

  async function apiFetch(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    if (options.body !== undefined && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      const csrf = getCookie("lky_csrf");
      if (csrf) {
        headers["X-CSRF-Token"] = csrf;
      }
    }
    const resp = await fetch(url, {
      ...options,
      method,
      headers,
      credentials: "same-origin",
    });
    const text = await resp.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: "服务端返回了非 JSON 响应" };
      }
    }
    if (!resp.ok) {
      const err = new Error(data.message || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.code = data.code || "";
      err.detail = data.detail || null;
      throw err;
    }
    return data;
  }

  function isTrustedGeetestServer(apiServer) {
    try {
      const parsed = new URL(apiServer);
      if (parsed.protocol !== "https:") return false;
      const host = parsed.hostname.toLowerCase();
      return ALLOWED_GEETEST_HOSTS.some(
        (allowed) => host === allowed || host.endsWith(`.${allowed}`)
      );
    } catch {
      return false;
    }
  }

  function getGeetestInitFn() {
    if (typeof window.initGeetest === "function") return window.initGeetest;
    if (typeof window.initGeetest4 === "function") return window.initGeetest4;
    return null;
  }

  function loadGeetestScript(apiServer) {
    if (!isTrustedGeetestServer(apiServer)) {
      return Promise.reject(new Error("极验服务域名未通过安全白名单校验"));
    }
    const scriptUrl = `${apiServer.replace(/\/+$/, "")}/www/gt4.js`;
    if (getGeetestInitFn() && state.loadedScriptServer === apiServer) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-geetest-gt4="1"]');
      if (existing) existing.remove();
      const s = document.createElement("script");
      s.src = scriptUrl;
      s.async = true;
      s.dataset.geetestGt4 = "1";
      s.onload = () => {
        if (getGeetestInitFn()) {
          state.loadedScriptServer = apiServer;
          resolve();
        } else {
          reject(new Error("极验脚本加载成功但未暴露 initGeetest"));
        }
      };
      s.onerror = () => reject(new Error("极验验证脚本加载失败，请检查网络后重试"));
      document.head.append(s);
    });
  }

  function initAccessibleValidation() {
    const announcer = document.getElementById("live-announcer");
    const flagged = new WeakSet();
    const linkError = (el, shown) => {
      const errorId = el.dataset.error;
      if (!errorId) return;
      const ids = (el.getAttribute("aria-describedby") || "")
        .split(/\s+/)
        .filter((id) => id && id !== errorId);
      if (shown) ids.push(errorId);
      if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
      else el.removeAttribute("aria-describedby");
    };
    const syncAria = (el, announce = false) => {
      if (!el?.matches?.("input, select, textarea")) return;
      const invalid = el.matches(":user-invalid");
      if (invalid) {
        el.setAttribute("aria-invalid", "true");
        linkError(el, true);
        flagged.add(el);
        if (announce && announcer && el.dataset.error) {
          const errEl = document.getElementById(el.dataset.error);
          if (errEl) announcer.textContent = errEl.textContent || "";
        }
      } else if (flagged.has(el) || el.getAttribute("aria-invalid") !== "true") {
        el.setAttribute("aria-invalid", "false");
        linkError(el, false);
        flagged.delete(el);
      }
    };
    document.querySelectorAll("input, select, textarea").forEach((el) => syncAria(el));
    document.addEventListener("blur", (e) => syncAria(e.target, true), true);
    document.addEventListener("input", (e) => {
      if (e.target?.hasAttribute?.("aria-invalid")) syncAria(e.target);
    });
    document.addEventListener("change", (e) => syncAria(e.target, true), true);
    document.addEventListener("invalid", (e) => syncAria(e.target), true);
  }

  function bindPasswordToggles() {
    document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.target || "");
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.setAttribute("aria-pressed", show ? "true" : "false");
        btn.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
        btn.textContent = show ? "隐藏" : "显示";
      });
    });
  }

  function bindCustomTimeSelect(selectId, wrapId, inputId) {
    const sel = document.getElementById(selectId);
    const wrap = document.getElementById(wrapId);
    const input = document.getElementById(inputId);
    if (!sel || !wrap || !input) return;
    const sync = () => {
      const isCustom = sel.value === "custom";
      wrap.hidden = !isCustom;
      input.required = isCustom;
      if (!isCustom) {
        input.value = "";
      }
    };
    sel.addEventListener("change", sync);
    sync();
  }

  function renderLegalSections(container, sections) {
    container.replaceChildren();
    for (const sec of sections || []) {
      const box = document.createElement("article");
      box.className = "legal-section";
      if (sec.level === "danger") box.classList.add("legal-danger");
      else if (sec.level === "warning") box.classList.add("legal-warning");

      const h = document.createElement("h3");
      h.textContent = sec.title || "";
      box.append(h);

      if (sec.summary) {
        const p = document.createElement("p");
        p.style.margin = "0 0 0.35rem";
        p.style.fontWeight = "600";
        p.textContent = sec.summary;
        box.append(p);
      }

      if (Array.isArray(sec.items) && sec.items.length > 0) {
        const ul = document.createElement("ul");
        for (const item of sec.items) {
          const li = document.createElement("li");
          li.textContent = item;
          ul.append(li);
        }
        box.append(ul);
      }
      container.append(box);
    }
  }

  function activateTab(tabId) {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    for (const t of tabs) {
      const selected = t.id === tabId;
      t.setAttribute("aria-selected", selected ? "true" : "false");
      const panel = document.getElementById(t.getAttribute("aria-controls") || "");
      if (panel) panel.hidden = !selected;
    }
  }

  function setupTabs() {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => activateTab(tab.id));
      tab.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight") {
          const next = tabs[(idx + 1) % tabs.length];
          next.focus();
          activateTab(next.id);
        } else if (e.key === "ArrowLeft") {
          const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
          prev.focus();
          activateTab(prev.id);
        }
      });
    });
  }

  function applyPublicInfo(info) {
    state.publicInfo = info;
    const modeBadge = document.getElementById("badge-mode");
    modeBadge.textContent = info.run_mode === "public" ? "公网托管模式" : "私有自部署模式";

    const quotaBadge = document.getElementById("badge-quota");
    quotaBadge.textContent = `剩余名额 ${info.remaining_slots}/${info.max_accounts}`;
    quotaBadge.className = "pill";
    if (info.remaining_slots === 0) quotaBadge.classList.add("pill-danger");
    else if (info.remaining_slots <= 3) quotaBadge.classList.add("pill-warning");
    else quotaBadge.classList.add("pill-success");

    const secBadge = document.getElementById("badge-secrets");
    secBadge.textContent = info.secrets_ready ? "应用密钥已就绪" : "密钥未配置";
    secBadge.className = `pill ${info.secrets_ready ? "pill-success" : "pill-danger"}`;

    const annBanner = document.getElementById("announcement-banner");
    const annText = document.getElementById("announcement-text");
    if (info.announcement) {
      annText.textContent = info.announcement;
      annBanner.hidden = false;
    } else {
      annBanner.hidden = true;
    }

    document.getElementById("scheduler-paused-banner").hidden = !info.scheduler_paused;

    const allowCustom = Boolean(info.allow_custom_time);
    for (const selId of ["sms-window", "json-window", "set-window"]) {
      const sel = document.getElementById(selId);
      const customOpt = sel ? sel.querySelector('option[value="custom"]') : null;
      if (customOpt) customOpt.hidden = !allowCustom;
    }

    const smsMode = document.querySelector('input[name="sms_mode"]:checked')?.value || "register";
    syncInviteVisibility(smsMode);

    if (info.legal) {
      document.getElementById("legal-version-tag").textContent = info.legal.version || "";
      document.getElementById("modal-legal-version").textContent = info.legal.version || "";
      renderLegalSections(document.getElementById("inline-legal-sections"), info.legal.sections);
      renderLegalSections(document.getElementById("modal-legal-sections"), info.legal.sections);
    }
  }

  function syncInviteVisibility(smsMode) {
    const reqInvite = Boolean(state.publicInfo?.require_invite_code);
    const smsInviteWrap = document.getElementById("sms-invite-wrap");
    const smsInviteInput = document.getElementById("sms-invite-code");
    const smsInviteMark = document.getElementById("sms-invite-required-mark");
    const showSmsInvite = smsMode === "register";
    smsInviteWrap.hidden = !showSmsInvite;
    smsInviteInput.required = showSmsInvite && reqInvite;
    smsInviteMark.hidden = !(showSmsInvite && reqInvite);

    const jsonInviteWrap = document.getElementById("json-invite-wrap");
    const jsonInviteInput = document.getElementById("json-invite-code");
    jsonInviteWrap.hidden = !reqInvite;
    jsonInviteInput.required = reqInvite;
  }

  function openLegalDialog({ requiredForAccount = false } = {}) {
    const dialog = document.getElementById("legal-dialog");
    const checkbox = document.getElementById("modal-legal-checkbox");
    const confirmBtn = document.getElementById("btn-legal-confirm");
    const dismissBtn = document.getElementById("btn-legal-dismiss");
    state.legalModalRequired = requiredForAccount;
    checkbox.checked = false;
    confirmBtn.disabled = true;
    dismissBtn.textContent = requiredForAccount ? "暂不确认（仍可去注销或退出）" : "关闭";
    if (!dialog.open) dialog.showModal();
  }

  function startSmsCooldown(seconds) {
    const btn = document.getElementById("btn-geetest-sms");
    if (state.smsCooldownTimer) clearInterval(state.smsCooldownTimer);
    let left = seconds;
    const render = () => {
      if (left <= 0) {
        clearInterval(state.smsCooldownTimer);
        state.smsCooldownTimer = null;
        btn.disabled = false;
        btn.textContent = "1. 完成滑块验证并发送短信";
        return;
      }
      btn.disabled = true;
      btn.textContent = `短信已发送（${left}s 后可重试）`;
      left -= 1;
    };
    render();
    state.smsCooldownTimer = setInterval(render, 1000);
  }

  async function triggerGeetestAndSendSms() {
    const form = document.getElementById("sms-init-form");
    const mobile = document.getElementById("sms-mobile").value.trim();
    const mode = document.querySelector('input[name="sms_mode"]:checked')?.value || "register";
    const inviteCode = document.getElementById("sms-invite-code").value.trim();
    const legalAccepted = document.getElementById("sms-legal-accept").checked;
    const legalVersion = state.publicInfo?.legal?.version || "";
    const statusBox = document.getElementById("geetest-status-box");
    const captchaBox = document.getElementById("captcha-box");
    const reloadBtn = document.getElementById("btn-geetest-reload");
    const submitBtn = document.getElementById("btn-geetest-sms");

    if (!form.reportValidity()) return;
    if (!legalAccepted) {
      showToast("请先勾选同意全部合规条款与单设备互斥提示", "warning");
      return;
    }

    submitBtn.disabled = true;
    reloadBtn.hidden = true;
    if (captchaBox) captchaBox.replaceChildren();
    statusBox.textContent = "正在请求领克极验安全配置…";

    try {
      const initRes = await apiFetch("/api/auth/geetest/init", {
        method: "POST",
        body: JSON.stringify({
          mobile,
          mode,
          invite_code: inviteCode,
          legal_accepted: true,
          legal_version: legalVersion,
        }),
      });
      state.geetestSessionId = initRes.geetest_session_id;
      state.geetestActiveMobile = mobile;

      statusBox.textContent = "正在加载极验 v4 滑块组件…";
      await loadGeetestScript(initRes.apiServer);

      const useLegacyV4 = typeof window.initGeetest !== "function" && typeof window.initGeetest4 === "function";
      const initGeetestFn = getGeetestInitFn();
      if (!initGeetestFn) {
        throw new Error("极验验证组件尚未就绪，请重试");
      }

      const apiServerHost = new URL(initRes.apiServer).hostname;
      const gtConfig = {
        captchaId: initRes.captchaId,
        apiServers: [apiServerHost],
        protocol: "https://",
      };
      if (useLegacyV4) {
        gtConfig.product = "bind";
        gtConfig.language = "zho";
      }

      if (captchaBox) captchaBox.replaceChildren();
      statusBox.textContent = "请在弹出的滑块组件中完成拼图验证…";
      initGeetestFn(
        gtConfig,
        (captchaObj) => {
          state.geetestObj = captchaObj;
          let verificationSubmitted = false;
          captchaObj.onSuccess(async () => {
            const val = captchaObj.getValidate();
            if (!val) {
              statusBox.textContent = "未获取到滑块校验参数，请重试";
              submitBtn.disabled = false;
              reloadBtn.hidden = false;
              return;
            }
            verificationSubmitted = true;
            statusBox.textContent = "滑块校验完成，正在发送短信验证码…";
            try {
              const smsRes = await apiFetch("/api/auth/sms/send", {
                method: "POST",
                body: JSON.stringify({
                  geetest_session_id: state.geetestSessionId,
                  mobile: state.geetestActiveMobile,
                  lot_number: val.lot_number,
                  captcha_output: val.captcha_output,
                  pass_token: val.pass_token,
                  gen_time: val.gen_time,
                  scene: initRes.scene || "mobileLoginSendsms",
                }),
              });
              statusBox.textContent = `短信已发送至 ${smsRes.mobile_masked}，请填写验证码与站内密码。`;
              document.getElementById("sms-complete-form").hidden = false;
              document.getElementById("sms-code").focus();
              startSmsCooldown(60);
              showToast("短信验证码已发送", "success");
            } catch (err) {
              statusBox.textContent = err.message;
              submitBtn.disabled = false;
              reloadBtn.hidden = false;
              showToast(err.message, "danger");
            }
          });
          captchaObj.onError((geErr) => {
            const msg = geErr?.msg || "极验滑块加载或校验出错，请重新加载滑块";
            statusBox.textContent = msg;
            submitBtn.disabled = false;
            reloadBtn.hidden = false;
            showToast(msg, "danger");
          });
          captchaObj.onClose(() => {
            if (!verificationSubmitted) {
              statusBox.textContent = "滑块验证已关闭，请点击下方按钮重试";
              submitBtn.disabled = false;
              reloadBtn.hidden = false;
            }
          });
          if (typeof captchaObj.appendTo === "function" && typeof captchaObj.showBox === "function") {
            captchaObj.appendTo("#captcha-box");
            captchaObj.showBox();
          } else if (typeof captchaObj.showCaptcha === "function") {
            captchaObj.onReady(() => {
              captchaObj.showCaptcha();
            });
          }
        }
      );
    } catch (err) {
      statusBox.textContent = err.message;
      submitBtn.disabled = false;
      reloadBtn.hidden = false;
      showToast(err.message, "danger");
    }
  }

  function renderAccountDashboard(acc) {
    state.account = acc;
    state.clearChannels.clear();
    document.getElementById("auth-section").hidden = true;
    document.getElementById("dashboard-section").hidden = false;

    document.getElementById("dash-label").textContent = acc.display_label || "--";
    document.getElementById("dash-estimated-time").textContent = acc.estimated_run_time || "--:--";

    const statusPill = document.getElementById("dash-status-pill");
    statusPill.className = "pill";
    const statusMap = {
      active: ["正常运行中", "pill-success"],
      paused_by_user: ["已手动暂停", "pill-warning"],
      auth_invalid: ["登录态失效", "pill-danger"],
      disabled_by_admin: ["管理员已禁用", "pill-danger"],
    };
    const [label, cls] = statusMap[acc.status] || [acc.status, ""];
    statusPill.textContent = label;
    if (cls) statusPill.classList.add(cls);

    const invalidAlert = document.getElementById("dash-auth-invalid-alert");
    invalidAlert.hidden = acc.status !== "auth_invalid";
    if (acc.auth_invalid_reason) {
      document.getElementById("dash-auth-invalid-reason").textContent = acc.auth_invalid_reason;
    }

    const legalBanner = document.getElementById("dash-legal-banner");
    legalBanner.hidden = !acc.legal_reconsent_required;

    document.getElementById("stat-last-success").textContent = acc.last_success_date || "尚未完成";
    document.getElementById("stat-point").textContent = acc.last_point || "--";
    const lv = acc.last_growth_level || "--";
    const gv = acc.last_growth_value || "--";
    document.getElementById("stat-growth").textContent = `${lv} / ${gv}`;
    document.getElementById("stat-continue").textContent =
      acc.last_continue_days !== null && acc.last_continue_days !== undefined
        ? `${acc.last_continue_days} 天`
        : "--";

    const pauseBtn = document.getElementById("btn-toggle-pause");
    pauseBtn.textContent = acc.status === "paused_by_user" ? "恢复定时" : "暂停定时";
    pauseBtn.disabled = acc.status === "auth_invalid" || acc.status === "disabled_by_admin";

    document.getElementById("set-window").value = acc.schedule_window || "early_morning";
    const customWrap = document.getElementById("set-custom-time-wrap");
    const customInput = document.getElementById("set-custom-hhmm");
    const isCustom = acc.schedule_window === "custom";
    customWrap.hidden = !isCustom;
    customInput.required = isCustom;
    customInput.value = isCustom ? (acc.estimated_run_time || "") : "";

    document.getElementById("set-do-share").checked = Boolean(acc.do_share);
    document.getElementById("set-energy-delay").value = String(acc.energy_delay_sec ?? 5);

    const ch = acc.notify_channels || {};
    const channelLabels = [
      ["bark", "Bark"],
      ["feishu", "飞书"],
      ["dingtalk", "钉钉"],
      ["wecom", "企业微信"],
    ];
    const configuredNames = [];
    for (const [key, cn] of channelLabels) {
      const ok = Boolean(ch[key]);
      if (ok) configuredNames.push(cn);
      const el = document.getElementById(`badge-ch-${key}`);
      if (el) el.textContent = ok ? "已配置（加密）" : "未配置";
    }
    document.getElementById("notify-summary-pills").textContent = configuredNames.length
      ? `已配置：${configuredNames.join(" / ")}`
      : "未配置任何推送";

    // 清空秘密输入框，避免视觉误会或重复提交
    for (const id of ["set-bark-key", "set-bark-icon", "set-feishu", "set-dingtalk", "set-wecom"]) {
      document.getElementById(id).value = "";
    }
    document.getElementById("set-bark-group").value = acc.bark_group || "example";
    document.getElementById("set-bark-method").value = acc.bark_method || "get";
    document.getElementById("set-bark-ttl").value = String(acc.bark_ttl ?? 600);

    if (acc.legal_reconsent_required) {
      openLegalDialog({ requiredForAccount: true });
    } else {
      loadLogs();
    }
  }

  function renderLogsTable(logs) {
    const tbody = document.getElementById("logs-tbody");
    tbody.replaceChildren();
    if (!Array.isArray(logs) || logs.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 8;
      td.className = "muted";
      td.textContent = "暂无运行日志";
      tr.append(td);
      tbody.append(tr);
      return;
    }

    for (const item of logs) {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = item.biz_date || "--";
      tr.append(th);

      const cells = [
        ["来源", item.trigger_source || "--"],
        ["结果", item.status || "--"],
        ["签到/分享", `${item.sign_ok ? "签✓" : "签✗"} / ${item.share_ok ? "享✓" : "享-"}`],
        ["积分变化", `${item.point_before || "?"} -> ${item.point_after || "?"}`],
        ["连签", item.continue_days !== null && item.continue_days !== undefined ? `${item.continue_days} 天` : "--"],
        ["摘要", item.summary || ""],
        ["时间", item.created_at || "--"],
      ];
      for (const [label, val] of cells) {
        const td = document.createElement("td");
        td.dataset.label = label;
        td.textContent = val;
        tr.append(td);
      }
      tbody.append(tr);
    }
  }

  async function loadLogs() {
    try {
      const res = await apiFetch("/api/account/logs?limit=30");
      renderLogsTable(res.logs || []);
    } catch (err) {
      if (err.status !== 403) {
        showToast(err.message, "warning");
      }
    }
  }

  async function refreshSessionAndPublic() {
    const info = await apiFetch("/api/public/info");
    applyPublicInfo(info);
    try {
      const me = await apiFetch("/api/account/me");
      renderAccountDashboard(me);
    } catch (err) {
      if (err.status === 401) {
        state.account = null;
        document.getElementById("dashboard-section").hidden = true;
        document.getElementById("auth-section").hidden = false;
      } else {
        showToast(err.message, "danger");
      }
    }
  }

  function clearConfirmDialogSensitiveFields() {
    const pwInput = document.getElementById("confirm-password");
    const exportOut = document.getElementById("export-json-output");
    const exportWrap = document.getElementById("export-result-wrap");
    const errBox = document.getElementById("confirm-dialog-error");
    if (pwInput) pwInput.value = "";
    if (exportOut) exportOut.value = "";
    if (exportWrap) exportWrap.hidden = true;
    if (errBox) errBox.hidden = true;
  }

  function resetSensitiveDomState({ resetAuthForms = true } = {}) {
    const sensitiveIds = [
      "sms-code",
      "sms-password",
      "json-password",
      "json-raw",
      "login-password",
      "pw-old",
      "pw-new",
      "rebind-json-input",
      "confirm-password",
      "export-json-output",
      "set-bark-key",
      "set-bark-icon",
      "set-feishu",
      "set-dingtalk",
      "set-wecom",
    ];
    for (const id of sensitiveIds) {
      const el = document.getElementById(id);
      if (el) el.value = "";
    }
    clearConfirmDialogSensitiveFields();
    if (resetAuthForms) {
      const smsComplete = document.getElementById("sms-complete-form");
      if (smsComplete) smsComplete.hidden = true;
      const captchaBox = document.getElementById("captcha-box");
      if (captchaBox) captchaBox.replaceChildren();
      const reloadBtn = document.getElementById("btn-geetest-reload");
      if (reloadBtn) reloadBtn.hidden = true;
      const statusBox = document.getElementById("geetest-status-box");
      if (statusBox) {
        statusBox.textContent = "点击下方按钮后将按需加载领克极验 v4 滑块验证码并触发短信发送。";
      }
      state.geetestSessionId = "";
      state.geetestActiveMobile = "";
      state.geetestObj = null;
    }
  }

  function openConfirmDialog(mode) {
    state.confirmMode = mode;
    const dialog = document.getElementById("confirm-dialog");
    const title = document.getElementById("confirm-dialog-title");
    const desc = document.getElementById("confirm-dialog-desc");
    const submitBtn = document.getElementById("btn-confirm-submit");

    clearConfirmDialogSensitiveFields();
    submitBtn.hidden = false;

    if (mode === "destroy") {
      title.textContent = "一键物理彻底销毁账号";
      desc.textContent = "此操作不可逆！将在单一数据库事务中覆写密文、物理删除您的所有凭据、配置与运行日志，并立即释放 1 个名额。";
      submitBtn.textContent = "确认彻底销毁";
      submitBtn.className = "btn-danger";
    } else {
      title.textContent = "导出自有迁移 JSON";
      desc.textContent = "仅导出您自己的 refreshToken、deviceId 与通知配置，绝不含服务端应用签名密钥。";
      submitBtn.textContent = "验证密码并导出";
      submitBtn.className = "btn-primary";
    }
    if (!dialog.open) dialog.showModal();
  }

  function showActionResult(text, level = "info") {
    const box = document.getElementById("action-result-box");
    box.className = "alert";
    if (level === "success") box.classList.add("alert-success");
    else if (level === "danger") box.classList.add("alert-danger");
    else if (level === "warning") box.classList.add("alert-warning");
    box.textContent = text;
    box.hidden = false;
  }

  function bindEvents() {
    bindPasswordToggles();
    setupTabs();
    bindCustomTimeSelect("sms-window", "sms-custom-time-wrap", "sms-custom-hhmm");
    bindCustomTimeSelect("json-window", "json-custom-time-wrap", "json-custom-hhmm");
    bindCustomTimeSelect("set-window", "set-custom-time-wrap", "set-custom-hhmm");

    document.querySelectorAll('input[name="sms_mode"]').forEach((radio) => {
      radio.addEventListener("change", () => syncInviteVisibility(radio.value));
    });

    document.getElementById("btn-goto-reset").addEventListener("click", () => {
      activateTab("tab-sms");
      const resetRadio = document.querySelector('input[name="sms_mode"][value="reset_password"]');
      if (resetRadio) {
        resetRadio.checked = true;
        syncInviteVisibility("reset_password");
      }
      document.getElementById("sms-mobile").focus();
    });

    document.getElementById("btn-check-invite").addEventListener("click", async () => {
      const code = document.getElementById("sms-invite-code").value.trim();
      const hint = document.getElementById("sms-invite-hint");
      if (!code) {
        hint.textContent = "请先输入邀请码";
        return;
      }
      try {
        const res = await apiFetch("/api/auth/invite/check", {
          method: "POST",
          body: JSON.stringify({ code }),
        });
        hint.textContent = res.valid
          ? `邀请码有效，剩余可用次数：${res.remaining}${res.note ? `（${res.note}）` : ""}`
          : "邀请码无效、已停用、已过期或次数已耗尽";
      } catch (err) {
        hint.textContent = err.message;
      }
    });

    document.getElementById("open-legal-modal-btn").addEventListener("click", () => {
      openLegalDialog({ requiredForAccount: false });
    });
    document.getElementById("btn-reopen-legal").addEventListener("click", () => {
      openLegalDialog({ requiredForAccount: true });
    });

    const legalCheckbox = document.getElementById("modal-legal-checkbox");
    const legalConfirmBtn = document.getElementById("btn-legal-confirm");
    const legalDialog = document.getElementById("legal-dialog");

    legalCheckbox.addEventListener("change", () => {
      legalConfirmBtn.disabled = !legalCheckbox.checked;
    });
    document.getElementById("btn-legal-dismiss").addEventListener("click", () => {
      legalDialog.close();
    });
    legalConfirmBtn.addEventListener("click", async () => {
      if (!legalCheckbox.checked) return;
      const version = state.publicInfo?.legal?.version || "";
      if (state.account && state.legalModalRequired) {
        try {
          const updated = await apiFetch("/api/account/legal/accept", {
            method: "POST",
            body: JSON.stringify({ legal_version: version, accepted: true }),
          });
          legalDialog.close();
          showToast("新版合规条款确认成功，操作面板已解锁", "success");
          renderAccountDashboard(updated);
        } catch (err) {
          showToast(err.message, "danger");
        }
      } else {
        document.getElementById("sms-legal-accept").checked = true;
        document.getElementById("json-legal-accept").checked = true;
        legalDialog.close();
        showToast("已勾选同意合规与风险声明", "success");
      }
    });

    document.getElementById("sms-init-form").addEventListener("submit", (e) => {
      e.preventDefault();
      triggerGeetestAndSendSms();
    });
    document.getElementById("btn-geetest-reload").addEventListener("click", () => {
      triggerGeetestAndSendSms();
    });

    document.getElementById("sms-complete-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      const win = document.getElementById("sms-window").value;
      const delayParsed = Number.parseInt(document.getElementById("sms-energy-delay").value, 10);
      const payload = {
        geetest_session_id: state.geetestSessionId,
        mobile: state.geetestActiveMobile || document.getElementById("sms-mobile").value.trim(),
        verification_code: document.getElementById("sms-code").value.trim(),
        password: document.getElementById("sms-password").value,
        schedule_window: win,
        do_share: document.getElementById("sms-do-share").checked,
        energy_delay_sec: Number.isNaN(delayParsed) ? 5 : delayParsed,
      };
      if (win === "custom") {
        payload.custom_hhmm = document.getElementById("sms-custom-hhmm").value.trim();
      }
      try {
        await apiFetch("/api/auth/sms/complete", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        document.getElementById("sms-code").value = "";
        document.getElementById("sms-password").value = "";
        document.getElementById("sms-complete-form").hidden = true;
        const captchaBox = document.getElementById("captcha-box");
        if (captchaBox) captchaBox.replaceChildren();
        state.geetestSessionId = "";
        state.geetestActiveMobile = "";
        state.geetestObj = null;
        showToast("托管认证成功，欢迎进入个人控制台", "success");
        await refreshSessionAndPublic();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("import-json-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      const win = document.getElementById("json-window").value;
      const payload = {
        username: document.getElementById("json-username").value.trim(),
        password: document.getElementById("json-password").value,
        raw_json: document.getElementById("json-raw").value.trim(),
        invite_code: document.getElementById("json-invite-code").value.trim(),
        legal_accepted: document.getElementById("json-legal-accept").checked,
        legal_version: state.publicInfo?.legal?.version || "",
        schedule_window: win,
      };
      if (win === "custom") {
        payload.custom_hhmm = document.getElementById("json-custom-hhmm").value.trim();
      }
      try {
        await apiFetch("/api/auth/import-json", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        document.getElementById("json-password").value = "";
        document.getElementById("json-raw").value = "";
        showToast("迁移 JSON 在线核验并导入成功", "success");
        await refreshSessionAndPublic();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      try {
        await apiFetch("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({
            identifier: document.getElementById("login-identifier").value.trim(),
            password: document.getElementById("login-password").value,
          }),
        });
        document.getElementById("login-password").value = "";
        showToast("登录成功", "success");
        await refreshSessionAndPublic();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-logout").addEventListener("click", async () => {
      try {
        await apiFetch("/api/auth/logout", { method: "POST" });
        resetSensitiveDomState({ resetAuthForms: true });
        const actionBox = document.getElementById("action-result-box");
        if (actionBox) {
          actionBox.hidden = true;
          actionBox.textContent = "";
        }
        showToast("已安全退出登录", "info");
        await refreshSessionAndPublic();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-run-now").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/account/run-now", { method: "POST" });
        showActionResult(
          `执行结果：${res.summary}（积分 ${res.point_before} -> ${res.point_after}，连续签到 ${res.continue_days ?? "--"} 天）`,
          res.outcome_kind === "success" || res.outcome_kind === "already_done" ? "success" : "warning"
        );
        await refreshSessionAndPublic();
      } catch (err) {
        showActionResult(err.message, "danger");
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-status-check").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/account/status-check", { method: "POST" });
        showActionResult(
          `只读查验：今日${res.already_signed ? "已签到" : "未签到"}，当前积分 ${res.point}，成长 ${res.growth_level}/${res.growth_value}，连续签到 ${res.continue_days ?? "--"} 天`,
          "info"
        );
      } catch (err) {
        showActionResult(err.message, "danger");
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-test-notify").addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/account/test-notify", { method: "POST" });
        const summary = Object.entries(res.channels || {})
          .map(([ch, info]) => `${ch}:${info.ok ? "成功" : info.skipped ? "跳过" : "失败"}`)
          .join(" / ");
        showActionResult(
          res.any_sent ? `测试推送已发出（${summary}）` : `未发送任何推送，请先在下方配置渠道（${summary}）`,
          res.any_sent ? "success" : "warning"
        );
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-clear-lock").addEventListener("click", async () => {
      try {
        await apiFetch("/api/account/clear-today-lock", { method: "POST" });
        showToast("已清除今日完成锁，可手动重新执行", "success");
        await refreshSessionAndPublic();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-toggle-pause").addEventListener("click", async () => {
      if (!state.account) return;
      const wantPaused = state.account.status !== "paused_by_user";
      try {
        const updated = await apiFetch("/api/account/settings", {
          method: "PUT",
          body: JSON.stringify({ paused: wantPaused }),
        });
        renderAccountDashboard(updated);
        showToast(wantPaused ? "已暂停每日定时任务" : "已恢复每日定时任务", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.querySelectorAll(".clear-channel-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = btn.dataset.channel;
        if (!ch) return;
        state.clearChannels.add(ch);
        const badge = document.getElementById(`badge-ch-${ch}`);
        if (badge) badge.textContent = "待保存清空";
        showToast(`已标记清空 ${ch} 渠道，点击「保存配置」后生效`, "warning");
      });
    });

    document.getElementById("settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      const win = document.getElementById("set-window").value;
      const delayParsed = Number.parseInt(document.getElementById("set-energy-delay").value, 10);
      const payload = {
        do_share: document.getElementById("set-do-share").checked,
        energy_delay_sec: Number.isNaN(delayParsed) ? 5 : delayParsed,
        schedule_window: win,
      };
      if (win === "custom") {
        payload.custom_hhmm = document.getElementById("set-custom-hhmm").value.trim();
      }
      const barkKeyVal = document.getElementById("set-bark-key").value.trim();
      const hasOrSettingBark = Boolean(barkKeyVal) || Boolean(state.account?.notify_channels?.bark);
      if (hasOrSettingBark && !state.clearChannels.has("bark")) {
        const grp = document.getElementById("set-bark-group").value.trim();
        if (grp) payload.bark_group = grp;
        payload.bark_method = document.getElementById("set-bark-method").value;
        const ttlRaw = document.getElementById("set-bark-ttl").value.trim();
        const ttlParsed = Number.parseInt(ttlRaw, 10);
        if (ttlRaw !== "" && !Number.isNaN(ttlParsed)) {
          payload.bark_ttl = ttlParsed;
        }
      }

      const optionalFields = [
        ["set-bark-key", "bark_key"],
        ["set-bark-icon", "bark_icon"],
        ["set-feishu", "feishu_webhook"],
        ["set-dingtalk", "dingtalk_webhook"],
        ["set-wecom", "wecom_webhook"],
      ];
      for (const [elId, key] of optionalFields) {
        const val = document.getElementById(elId).value.trim();
        if (val) payload[key] = val;
      }

      for (const ch of state.clearChannels) {
        payload[`clear_${ch}`] = true;
      }

      try {
        const updated = await apiFetch("/api/account/settings", {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        renderAccountDashboard(updated);
        showToast("个人设置已保存", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("rebind-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      try {
        const updated = await apiFetch("/api/account/rebind-json", {
          method: "POST",
          body: JSON.stringify({
            raw_json: document.getElementById("rebind-json-input").value.trim(),
          }),
        });
        document.getElementById("rebind-json-input").value = "";
        renderAccountDashboard(updated);
        showToast("迁移凭据已重新绑定并恢复活跃", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("change-pw-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      try {
        await apiFetch("/api/account/password", {
          method: "PUT",
          body: JSON.stringify({
            old_password: document.getElementById("pw-old").value,
            new_password: document.getElementById("pw-new").value,
          }),
        });
        document.getElementById("pw-old").value = "";
        document.getElementById("pw-new").value = "";
        showToast("站内管理密码已更新，旧设备 Cookie 已全部失效", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-refresh-logs").addEventListener("click", loadLogs);
    document.getElementById("btn-open-export").addEventListener("click", () => openConfirmDialog("export"));
    document.getElementById("btn-open-destroy").addEventListener("click", () => openConfirmDialog("destroy"));

    const confirmDialog = document.getElementById("confirm-dialog");
    confirmDialog.addEventListener("close", clearConfirmDialogSensitiveFields);
    document.getElementById("btn-confirm-cancel").addEventListener("click", () => {
      clearConfirmDialogSensitiveFields();
      confirmDialog.close();
    });

    document.getElementById("confirm-dialog-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pw = document.getElementById("confirm-password").value;
      const errBox = document.getElementById("confirm-dialog-error");
      errBox.hidden = true;
      try {
        if (state.confirmMode === "destroy") {
          await apiFetch("/api/account/me", {
            method: "DELETE",
            body: JSON.stringify({ password: pw }),
          });
          resetSensitiveDomState({ resetAuthForms: true });
          confirmDialog.close();
          showToast("您的账号、密文与全部运行日志已物理彻底销毁", "success");
          await refreshSessionAndPublic();
        } else {
          const exported = await apiFetch("/api/account/export-migration", {
            method: "POST",
            body: JSON.stringify({ password: pw }),
          });
          document.getElementById("confirm-password").value = "";
          document.getElementById("export-json-output").value = JSON.stringify(exported, null, 2);
          document.getElementById("export-result-wrap").hidden = false;
          document.getElementById("btn-confirm-submit").hidden = true;
        }
      } catch (err) {
        errBox.textContent = err.message;
        errBox.hidden = false;
      }
    });

    document.getElementById("btn-copy-export").addEventListener("click", async () => {
      const text = document.getElementById("export-json-output").value;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showToast("已复制迁移 JSON 到剪贴板", "success");
      } catch {
        showToast("浏览器未授权剪贴板，请手动全选复制文本框内容", "warning");
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initAccessibleValidation();
    bindEvents();
    refreshSessionAndPublic().catch((err) => {
      showToast(err.message || "初始化失败", "danger");
    });
  });
})();
