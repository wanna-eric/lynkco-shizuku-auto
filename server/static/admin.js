(() => {
  "use strict";

  let pendingConfirmAction = null;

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
    const toast = document.getElementById("admin-toast");
    const announcer = document.getElementById("admin-live-announcer");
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
      throw err;
    }
    return data;
  }

  function bindPasswordToggles() {
    document.querySelectorAll(".toggle-pw-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.target || "");
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.setAttribute("aria-pressed", show ? "true" : "false");
        btn.textContent = show ? "隐藏" : "显示";
      });
    });
  }

  function openConfirm(title, desc, onConfirm) {
    pendingConfirmAction = onConfirm;
    document.getElementById("admin-confirm-title").textContent = title;
    document.getElementById("admin-confirm-desc").textContent = desc;
    const dialog = document.getElementById("admin-confirm-dialog");
    if (!dialog.open) dialog.showModal();
  }

  function renderOverview(ov) {
    document.getElementById("admin-login-section").hidden = true;
    document.getElementById("admin-dashboard-section").hidden = false;
    document.getElementById("btn-admin-logout").hidden = false;

    document.getElementById("ov-date").textContent = ov.today_cst || "--";
    const quota = ov.quota || {};
    document.getElementById("ov-quota").textContent = `${quota.accounts_count ?? 0} / ${quota.max_accounts ?? 0}（余 ${quota.remaining_slots ?? 0}）`;

    const stats = ov.stats || {};
    document.getElementById("ov-today-ok").textContent = String(stats.today_success ?? 0);
    document.getElementById("ov-today-fail").textContent = `${stats.today_partial_failed ?? 0} / ${stats.today_failed ?? 0}`;
    document.getElementById("ov-auth-invalid").textContent = String(stats.auth_invalid ?? 0);

    const sched = ov.scheduler || {};
    document.getElementById("ov-scheduler").textContent = sched.paused
      ? "已暂停 / 熔断"
      : sched.running
        ? "运行中"
        : "待命";

    const circuitBanner = document.getElementById("circuit-banner");
    circuitBanner.hidden = !sched.paused;
    document.getElementById("circuit-reason-text").textContent =
      sched.pause_reason || "管理员已手动暂停后台任务调度。";

    const sec = ov.secrets || {};
    document.getElementById("ov-secrets").textContent = sec.configured ? "已加密就绪" : "未配置";
    document.getElementById("secrets-meta-line").textContent = sec.configured
      ? `来源：${sec.source || "--"} · APK 版本：${sec.apk_version || "未知"} · nativeAppCode：${sec.has_native_app_code ? "有" : "无"} · loginAppCode：${sec.has_login_app_code ? "有" : "无"} · 更新：${sec.updated_at || "--"}`
      : "当前尚未配置领克应用签名密钥，请点击上方按钮从官方 CDN 提取或手动导入。";

    const settings = ov.settings || {};
    document.getElementById("adm-max-accounts").value = String(settings.max_accounts ?? 20);
    document.getElementById("adm-announcement").value = settings.announcement || "";
    document.getElementById("adm-scheduler-paused").checked = Boolean(sched.paused);

    const reqInviteBox = document.getElementById("adm-require-invite");
    reqInviteBox.checked = Boolean(settings.require_invite_code);
    const isPublic = settings.run_mode === "public";
    reqInviteBox.disabled = isPublic;
    document.getElementById("adm-invite-lock-label").textContent = isPublic
      ? "注册强制要求邀请码（公网模式已锁定开启）"
      : "注册要求邀请码";
  }

  function renderInvites(invites) {
    const tbody = document.getElementById("invites-tbody");
    tbody.replaceChildren();
    if (!Array.isArray(invites) || invites.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.className = "muted";
      td.textContent = "暂无邀请码";
      tr.append(td);
      tbody.append(tr);
      return;
    }

    for (const inv of invites) {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.className = "mono";
      th.textContent = inv.code;
      tr.append(th);

      const tdNote = document.createElement("td");
      tdNote.dataset.label = "备注";
      tdNote.textContent = inv.note || "--";
      tr.append(tdNote);

      const tdRem = document.createElement("td");
      tdRem.dataset.label = "余量";
      tdRem.textContent = `${inv.remaining} / ${inv.max_uses}（已用 ${inv.used_count}）`;
      tr.append(tdRem);

      const tdStatus = document.createElement("td");
      tdStatus.dataset.label = "状态";
      tdStatus.textContent = inv.enabled ? "启用" : "停用";
      tr.append(tdStatus);

      const tdExp = document.createElement("td");
      tdExp.dataset.label = "过期时间";
      tdExp.textContent = inv.expires_at || "永久有效";
      tr.append(tdExp);

      const tdAct = document.createElement("td");
      tdAct.dataset.label = "操作";
      const wrap = document.createElement("div");
      wrap.className = "btn-row";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-sm";
      copyBtn.textContent = "复制";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(inv.code);
          showToast(`已复制邀请码 ${inv.code}`, "success");
        } catch {
          showToast("复制失败，请手动选中复制", "warning");
        }
      });

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "btn-sm";
      toggleBtn.textContent = inv.enabled ? "停用" : "启用";
      toggleBtn.addEventListener("click", async () => {
        try {
          await apiFetch(`/api/admin/invites/${inv.id}`, {
            method: "PATCH",
            body: JSON.stringify({ enabled: !inv.enabled }),
          });
          await loadInvites();
          showToast("邀请码状态已更新", "success");
        } catch (err) {
          showToast(err.message, "danger");
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-sm btn-danger";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => {
        openConfirm("删除邀请码", `确认删除邀请码 ${inv.code} 吗？`, async () => {
          await apiFetch(`/api/admin/invites/${inv.id}`, { method: "DELETE" });
          await loadInvites();
          showToast("邀请码已删除", "success");
        });
      });

      wrap.append(copyBtn, toggleBtn, delBtn);
      tdAct.append(wrap);
      tr.append(tdAct);
      tbody.append(tr);
    }
  }

  function renderAccounts(accounts) {
    const tbody = document.getElementById("accounts-tbody");
    tbody.replaceChildren();
    if (!Array.isArray(accounts) || accounts.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 7;
      td.className = "muted";
      td.textContent = "暂无托管账号";
      tr.append(td);
      tbody.append(tr);
      return;
    }

    for (const acc of accounts) {
      const tr = document.createElement("tr");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = acc.display_label || acc.id;
      tr.append(th);

      const cells = [
        ["接入方式", `${acc.login_type}${acc.mobile_verified ? "（已绑手机）" : ""}`],
        ["状态", acc.status],
        ["错峰时段", `${acc.schedule_window} / ${acc.assigned_time}`],
        ["最近成功", `${acc.last_success_date || "无"}（${acc.last_run_status || "--"}）`],
        ["积分 / 连签", `${acc.last_point || "--"} / ${acc.last_continue_days ?? "--"} 天`],
      ];
      for (const [label, val] of cells) {
        const td = document.createElement("td");
        td.dataset.label = label;
        td.textContent = val;
        tr.append(td);
      }

      const tdAct = document.createElement("td");
      tdAct.dataset.label = "操作";
      const wrap = document.createElement("div");
      wrap.className = "btn-row";

      const isDisabled = acc.status === "disabled_by_admin";
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "btn-sm";
      toggleBtn.textContent = isDisabled ? "恢复" : "禁用";
      toggleBtn.addEventListener("click", async () => {
        try {
          await apiFetch(`/api/admin/accounts/${encodeURIComponent(acc.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ status: isDisabled ? "active" : "disabled_by_admin" }),
          });
          await refreshAll();
          showToast(isDisabled ? "已恢复该账号状态" : "已禁用该账号", "success");
        } catch (err) {
          showToast(err.message, "danger");
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn-sm btn-danger";
      delBtn.textContent = "销毁";
      delBtn.addEventListener("click", () => {
        openConfirm(
          "物理彻底销毁账号",
          `确认强制销毁脱敏账号 ${acc.display_label} 吗？其加密凭据与日志将被永久抹除并释放名额。`,
          async () => {
            await apiFetch(`/api/admin/accounts/${encodeURIComponent(acc.id)}`, {
              method: "DELETE",
            });
            await refreshAll();
            showToast("账号已物理销毁", "success");
          }
        );
      });

      wrap.append(toggleBtn, delBtn);
      tdAct.append(wrap);
      tr.append(tdAct);
      tbody.append(tr);
    }
  }

  async function loadInvites() {
    const res = await apiFetch("/api/admin/invites");
    renderInvites(res.invites || []);
  }

  async function loadAccounts() {
    const res = await apiFetch("/api/admin/accounts");
    renderAccounts(res.accounts || []);
  }

  function showAdminLogin() {
    document.getElementById("admin-login-section").hidden = false;
    document.getElementById("admin-dashboard-section").hidden = true;
    document.getElementById("btn-admin-logout").hidden = true;
  }

  async function refreshAll() {
    try {
      const ov = await apiFetch("/api/admin/overview");
      renderOverview(ov);
      await Promise.all([loadInvites(), loadAccounts()]);
    } catch (err) {
      if (err.status === 401) {
        showAdminLogin();
      } else {
        showToast(err.message, "danger");
      }
    }
  }

  function bindEvents() {
    bindPasswordToggles();

    document.getElementById("admin-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch("/api/admin/login", {
          method: "POST",
          body: JSON.stringify({
            token: document.getElementById("admin-token-input").value.trim(),
          }),
        });
        document.getElementById("admin-token-input").value = "";
        showToast("管理员登录成功", "success");
        await refreshAll();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-admin-logout").addEventListener("click", async () => {
      try {
        await apiFetch("/api/admin/logout", { method: "POST" });
        showToast("已退出管理员会话", "info");
        await refreshAll();
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-refresh-overview").addEventListener("click", refreshAll);
    document.getElementById("btn-refresh-accounts").addEventListener("click", async () => {
      try {
        await loadAccounts();
      } catch (err) {
        if (err.status === 401) {
          showAdminLogin();
          showToast("管理员会话已过期，请重新登录", "warning");
        } else {
          showToast(err.message, "danger");
        }
      }
    });

    document.getElementById("btn-resume-scheduler").addEventListener("click", async () => {
      try {
        await apiFetch("/api/admin/settings", {
          method: "PUT",
          body: JSON.stringify({ scheduler_paused: false }),
        });
        await refreshAll();
        showToast("已清空熔断原因并恢复后台调度", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("btn-refresh-cdn").addEventListener("click", async () => {
      const btn = document.getElementById("btn-refresh-cdn");
      btn.disabled = true;
      try {
        const res = await apiFetch("/api/admin/secrets/refresh-cdn", { method: "POST" });
        await refreshAll();
        showToast(`CDN 提取成功（APK ${res.apk_version || "最新"}，下载 ${res.downloaded_bytes ?? 0} B）`, "success");
      } catch (err) {
        showToast(err.message, "danger");
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById("manual-secrets-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {};
      const fields = [
        ["sec-raw-json", "raw_json"],
        ["sec-key", "nativeAppKey"],
        ["sec-secret", "nativeAppSecret"],
        ["sec-native-code", "nativeAppCode"],
        ["sec-login-code", "loginAppCode"],
      ];
      for (const [id, key] of fields) {
        const val = document.getElementById(id).value.trim();
        if (val) payload[key] = val;
      }
      try {
        await apiFetch("/api/admin/secrets/manual", {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        for (const [id] of fields) document.getElementById(id).value = "";
        await refreshAll();
        showToast("应用级签名密钥已加密入库", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("admin-settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      const reqInviteBox = document.getElementById("adm-require-invite");
      const payload = {
        max_accounts: Number.parseInt(document.getElementById("adm-max-accounts").value, 10),
        scheduler_paused: document.getElementById("adm-scheduler-paused").checked,
        announcement: document.getElementById("adm-announcement").value.trim(),
      };
      if (!reqInviteBox.disabled) {
        payload.require_invite_code = reqInviteBox.checked;
      }
      try {
        await apiFetch("/api/admin/settings", {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        await refreshAll();
        showToast("系统设置已保存", "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    document.getElementById("create-invite-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      if (!form.reportValidity()) return;
      const payload = {
        note: document.getElementById("inv-note").value.trim(),
        max_uses: Number.parseInt(document.getElementById("inv-max-uses").value || "1", 10),
      };
      const code = document.getElementById("inv-code").value.trim();
      if (code) payload.code = code;
      const expDays = document.getElementById("inv-expires-days").value.trim();
      if (expDays) payload.expires_in_days = Number.parseInt(expDays, 10);
      try {
        const created = await apiFetch("/api/admin/invites", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        document.getElementById("inv-code").value = "";
        document.getElementById("inv-note").value = "";
        await loadInvites();
        showToast(`已生成邀请码：${created.code}`, "success");
      } catch (err) {
        showToast(err.message, "danger");
      }
    });

    const confirmDialog = document.getElementById("admin-confirm-dialog");
    document.getElementById("btn-adm-cancel").addEventListener("click", () => {
      pendingConfirmAction = null;
      confirmDialog.close();
    });
    document.getElementById("btn-adm-confirm").addEventListener("click", async () => {
      const fn = pendingConfirmAction;
      pendingConfirmAction = null;
      confirmDialog.close();
      if (typeof fn === "function") {
        try {
          await fn();
        } catch (err) {
          showToast(err.message, "danger");
        }
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    refreshAll();
  });
})();
