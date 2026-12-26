// Pure browser security policy helpers used by the Electron main process and
// unit tests: Content-Security-Policy for production/dev and navigation rules.

const PRODUCTION_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' data: blob:",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
];

function parseOrigin(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return { origin: parsed.origin, protocol: parsed.protocol, host: parsed.host };
  } catch {
    return null;
  }
}

/**
 * CSP for the renderer. Production is strict; the Vite dev server gets
 * script-src inline/eval plus a connect-src for its HMR websocket only.
 */
export function buildContentSecurityPolicy({ devServerUrl = null } = {}) {
  if (!devServerUrl) return PRODUCTION_DIRECTIVES.join("; ");
  const parsed = parseOrigin(devServerUrl);
  const origin = parsed?.origin || "";
  const wsOrigin = parsed ? `${parsed.protocol === "https:" ? "wss:" : "ws:"}//${parsed.host}` : "";
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${origin ? ` ${origin}` : ""}`,
    "font-src 'self' data:",
    `connect-src 'self'${origin ? ` ${origin}` : ""}${wsOrigin ? ` ${wsOrigin}` : ""}`,
    "media-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** True when `url` is an http(s) URL safe to hand to shell.openExternal. */
export function isHttpUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The renderer is a single-page app; only the Vite dev server origin may be
 * navigated to (HMR/full reload). Production blocks every renderer-initiated
 * navigation; external links go through openExternal instead.
 */
export function isAllowedNavigation(url, { devServerUrl = null } = {}) {
  if (!devServerUrl) return false;
  const target = parseOrigin(url);
  const dev = parseOrigin(devServerUrl);
  if (!target || !dev) return false;
  return target.origin === dev.origin;
}
