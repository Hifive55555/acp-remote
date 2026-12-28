// Node only reads HTTP(S)_PROXY at process startup when NODE_USE_ENV_PROXY is
// set. Desktop sessions commonly export the standard proxy variables without
// that opt-in, so ACP Remote's Node children (the plugin host, the local Host
// and the ACP adapters they start) would otherwise connect directly.

export const NETWORK_PROXY_MODES = Object.freeze(["system", "manual", "direct"]);
export const DEFAULT_NETWORK_PROXY = Object.freeze({ mode: "system", url: "" });
const PROXY_ENV_KEYS = [
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "socks_proxy",
  "ftp_proxy",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "SOCKS_PROXY",
  "FTP_PROXY",
];

/**
 * Whether an environment contains an HTTP(S) proxy variable. Both the upper
 * and lower case spellings are accepted, matching Node/undici and Windows env
 * lookup. ALL_PROXY/SOCKS is intentionally excluded: Node's environment proxy
 * support only implements HTTP(S) proxies.
 */
export function hasHttpProxyEnv(env = process.env) {
  for (const [name, value] of Object.entries(env || {})) {
    const lower = name.toLowerCase();
    if (lower !== "http_proxy" && lower !== "https_proxy") continue;
    if (typeof value === "string" && value.trim()) return true;
  }
  return false;
}

/**
 * Return an environment that enables Node's environment proxy when the host
 * exported an HTTP(S) proxy. An explicit NODE_USE_ENV_PROXY value (including
 * "0") always wins, so users can opt out without changing their proxy setup.
 */
export function withNodeEnvProxy(env = process.env) {
  if (!env || env.NODE_USE_ENV_PROXY !== undefined) return env;
  if (!hasHttpProxyEnv(env)) return env;
  return { ...env, NODE_USE_ENV_PROXY: "1" };
}

/** Whether a value is an absolute HTTP(S) proxy URL accepted by Node's env proxy. */
export function isValidHttpProxyUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Sanitize a persisted setting. Invalid data falls back to the previous
 * setting or the safe default (follow the host environment).
 */
export function normalizeNetworkProxy(input, fallback = DEFAULT_NETWORK_PROXY) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const base =
    fallback && typeof fallback === "object" && !Array.isArray(fallback)
      ? fallback
      : DEFAULT_NETWORK_PROXY;
  let mode = NETWORK_PROXY_MODES.includes(source.mode) ? source.mode : base.mode;
  if (!NETWORK_PROXY_MODES.includes(mode)) mode = "system";
  let url = "";
  if (typeof source.url === "string" && isValidHttpProxyUrl(source.url)) url = source.url.trim();
  if (mode === "manual" && !url) {
    const fallbackUrl = typeof base.url === "string" && isValidHttpProxyUrl(base.url) ? base.url.trim() : "";
    if (base.mode === "manual" && fallbackUrl) url = fallbackUrl;
    else {
      mode = "system";
      url = "";
    }
  }
  return { mode, url };
}

/**
 * Apply an explicit setting to a process environment. Only manual/direct need
 * changes here; the default "system" mode keeps the inherited environment
 * (and withNodeEnvProxy enables Node's opt-in per child).
 */
export function applyNetworkProxyEnv(settings, env = process.env) {
  const mode = NETWORK_PROXY_MODES.includes(settings?.mode) ? settings.mode : "system";
  if (mode === "system") return env;
  for (const key of PROXY_ENV_KEYS) delete env[key];
  if (mode === "manual") {
    for (const key of ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"]) {
      env[key] = settings.url;
    }
    env.NODE_USE_ENV_PROXY = "1";
  } else {
    env.NODE_USE_ENV_PROXY = "0";
  }
  return env;
}
