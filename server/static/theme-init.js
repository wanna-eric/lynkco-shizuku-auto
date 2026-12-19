(() => {
  "use strict";

  const STORAGE_KEY = "lky_color_scheme_v2";

  function readStored() {
    try {
      const val = window.localStorage.getItem(STORAGE_KEY);
      if (val === "light" || val === "dark" || val === "system") return val;
    } catch {
      // Ignore storage access errors in strict privacy modes
    }
    return "";
  }

  function applyMeta(pref) {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (!meta) return;
    // Default to Mist-Gray editorial light unless user explicitly opts into dark or system
    if (pref === "dark") {
      meta.setAttribute("content", "dark");
    } else if (pref === "system") {
      meta.setAttribute("content", "light dark");
    } else {
      meta.setAttribute("content", "light");
    }
  }

  applyMeta(readStored());

  function getResolvedScheme() {
    const stored = readStored();
    if (stored === "dark") return "dark";
    if (stored === "system") {
      return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    }
    return "light";
  }

  function setPreference(pref) {
    const normalized = pref === "dark" || pref === "system" ? pref : "light";
    applyMeta(normalized);
    try {
      if (normalized === "light") {
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, normalized);
      }
    } catch {
      // Theme still applies in current page even if persistence is blocked
    }
    window.dispatchEvent(
      new CustomEvent("lky:theme-change", {
        detail: { preference: normalized, resolved: getResolvedScheme() },
      })
    );
  }

  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY) {
      const pref = readStored();
      applyMeta(pref);
      window.dispatchEvent(
        new CustomEvent("lky:theme-change", {
          detail: { preference: pref || "light", resolved: getResolvedScheme() },
        })
      );
    }
  });

  window.LkyTheme = {
    getPreference() {
      return readStored() || "light";
    },
    setPreference,
    getResolvedScheme,
  };
})();
