(() => {
  const APP_CONFIG = window.__APP__ || {};
  const IS_MOBILE = !!APP_CONFIG.isMobile;
  const IS_IOS = /iphone|ipad|ipod/i.test((navigator.userAgent || "").toLowerCase());

  function normalizeBaseUrl(input) {
    const raw = (input || "").trim();
    if (!raw) return "";
    if (raw.startsWith("/")) return `${window.location.origin}${raw}`;
    if (/^https?:\/\//i.test(raw)) return raw;
    return `${window.location.origin}/${raw.replace(/^\/+/, "")}`;
  }

  function makeAbsoluteUrl(base, maybeUrl) {
    const raw = (maybeUrl || "").trim();
    if (!raw) return raw;
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith("/")) return `${base}${raw}`;
    return `${base}/${raw.replace(/^\.?\//, "")}`;
  }

  function isDebugEnabled() {
    try {
      return new URLSearchParams(window.location.search).get("debug") === "1";
    } catch (_) {
      return false;
    }
  }

  function normalizeTileserverOrigin(input) {
    const base = normalizeBaseUrl(input);
    if (!base) return base;
    // If configured as localhost/127.0.0.1, rewrite to the current host so other devices can access.
    // Example: http://127.0.0.1:8080 -> http://<server-ip>:8080 (when opened from another device)
    const m = base.match(/^(https?:\/\/)(127\.0\.0\.1|localhost)(:\d+)?(\/.*)?$/i);
    if (!m) return base;
    const protocol = m[1];
    const port = m[3] || "";
    const rest = m[4] || "";
    return `${protocol}${window.location.hostname}${port}${rest}`;
  }

  const TILESERVER_ORIGIN = normalizeTileserverOrigin(
    (APP_CONFIG.tileserverOrigin && String(APP_CONFIG.tileserverOrigin)) ||
      `${window.location.protocol}//${window.location.hostname}:8080`
  );
  const TILESET_ID = (APP_CONFIG.tilesetId && String(APP_CONFIG.tilesetId).trim()) || "v3";

  window.__APP_UTIL__ = {
    APP_CONFIG,
    IS_MOBILE,
    IS_IOS,
    normalizeBaseUrl,
    makeAbsoluteUrl,
    isDebugEnabled,
    TILESERVER_ORIGIN,
    TILESET_ID,
  };
})();
