// Plugin discovery, enablement, lifecycle, and extension-host supervision.
//
// Plugins are trusted local code. Each enabled plugin is loaded in a separate
// host process (plugin-host.mjs) so a crash or runaway handler does not take
// down the Electron main process; the host is NOT a security sandbox.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PLUGIN_API_VERSION,
  PLUGIN_EVENT_SET,
} from "./plugin-protocol.mjs";
import { SecretStore } from "./plugin-secrets.mjs";
import {
  DEFAULT_PLUGIN_MARKET_URL,
  downloadPluginPackage,
  extractPluginPackage,
  fetchMarketIndex,
} from "./plugin-market.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;
const MAX_PENDING_EVENTS = 200;
const HOST_READY_TIMEOUT_MS = 15000;
const CRASH_WINDOW_MS = 60000;
const MAX_CRASHES = 3;

function readDefaultAppVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8"));
    return typeof pkg?.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function isInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function parseSemver(value) {
  const match = String(value || "")
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] || "",
  };
}

function comparePrerelease(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xn) {
      return -1;
    } else if (yn) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function compareSemver(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  return comparePrerelease(a.pre, b.pre);
}

/** Check a version against a small but practical subset of semver ranges. */
export function satisfiesVersion(version, range) {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const text = String(range ?? "").trim();
  if (!text || text === "*") return true;
  for (const rawPart of text.split(/\s+/).filter(Boolean)) {
    let op = "=";
    let targetText = rawPart;
    for (const prefix of [">=", "<=", ">", "<", "^", "~", "="]) {
      if (rawPart.startsWith(prefix)) {
        op = prefix;
        targetText = rawPart.slice(prefix.length);
        break;
      }
    }
    const target = parseSemver(targetText);
    if (!target) return false;
    const cmp = compareSemver(parsed, target);
    if (op === "=" && cmp !== 0) return false;
    if (op === ">" && cmp <= 0) return false;
    if (op === ">=" && cmp < 0) return false;
    if (op === "<" && cmp >= 0) return false;
    if (op === "<=" && cmp > 0) return false;
    if (op === "^") {
      if (cmp < 0) return false;
      if (target.major > 0) {
        if (parsed.major !== target.major) return false;
      } else if (target.minor > 0) {
        if (parsed.major !== 0 || parsed.minor !== target.minor) return false;
      } else if (parsed.major !== 0 || parsed.minor !== 0 || parsed.patch !== target.patch) {
        return false;
      }
    }
    if (op === "~") {
      if (cmp < 0) return false;
      if (parsed.major !== target.major || parsed.minor !== target.minor) return false;
    }
  }
  return true;
}

export function validatePluginManifest(manifest, { dir, appVersion } = {}) {
  const errors = [];
  const warnings = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { errors: ["plugin.json 必须是 JSON 对象"], warnings, manifest: null };
  }
  const id = typeof manifest.id === "string" ? manifest.id.trim() : "";
  if (!id) errors.push("缺少 id");
  else if (!ID_RE.test(id)) errors.push("id 只能包含字母、数字、. _ - @");
  const name =
    typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : id || "未命名插件";
  const version =
    typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : "0.0.0";
  const description = typeof manifest.description === "string" ? manifest.description : "";
  const apiVersion = manifest.apiVersion;
  if (!Number.isInteger(apiVersion)) errors.push("apiVersion 必须是整数");
  else if (apiVersion !== PLUGIN_API_VERSION) {
    errors.push(`不支持的插件 API 版本 ${apiVersion}，当前支持 ${PLUGIN_API_VERSION}`);
  }
  const main = typeof manifest.main === "string" ? manifest.main.trim() : "";
  let mainPath = null;
  if (!main) errors.push("缺少 main");
  else if (isAbsolute(main)) errors.push("main 必须是相对插件目录的路径");
  else if (dir) {
    mainPath = resolve(dir, main);
    if (!isInside(dir, mainPath)) {
      errors.push("main 必须位于插件目录内");
      mainPath = null;
    } else if (!existsSync(mainPath)) {
      errors.push(`入口文件不存在：${main}`);
    }
  }
  let engines = null;
  if (manifest.engines !== undefined) {
    if (!manifest.engines || typeof manifest.engines !== "object" || Array.isArray(manifest.engines)) {
      errors.push("engines 必须是对象");
    } else {
      const range = manifest.engines.acpRemote;
      if (range !== undefined) {
        if (typeof range !== "string" || !range.trim()) {
          errors.push("engines.acpRemote 必须是非空字符串");
        } else {
          if (appVersion && !satisfiesVersion(appVersion, range)) {
            errors.push(`需要 acpRemote ${range}，当前为 ${appVersion}`);
          } else if (!appVersion) {
            warnings.push("缺少宿主版本，无法检查 engines.acpRemote");
          }
          engines = { acpRemote: range };
        }
      }
    }
  }
  let permissions = [];
  if (manifest.permissions !== undefined) {
    if (
      !Array.isArray(manifest.permissions) ||
      manifest.permissions.some((item) => typeof item !== "string")
    ) {
      warnings.push("permissions 必须是字符串数组，已忽略");
    } else {
      permissions = [...manifest.permissions];
    }
  }
  return {
    errors,
    warnings,
    manifest: {
      id,
      name,
      version,
      description,
      apiVersion,
      engines,
      main,
      mainPath,
      permissions,
    },
  };
}

export class PluginManager {
  constructor({
    stateDir,
    userPluginsDir,
    officialPluginsDir,
    hostScriptPath,
    appVersion,
    secretCodec,
    marketUrl,
    fetchImpl,
    log,
    onChange,
  } = {}) {
    if (!stateDir) throw new Error("PluginManager 需要 stateDir");
    this.stateDir = stateDir;
    this.userPluginsDir = userPluginsDir || join(stateDir, "plugins");
    this.officialPluginsDir = officialPluginsDir || null;
    this.hostScriptPath = hostScriptPath || join(__dirname, "plugin-host.mjs");
    this.appVersion = appVersion || readDefaultAppVersion();
    this.marketUrl = marketUrl || DEFAULT_PLUGIN_MARKET_URL;
    this.fetchImpl = typeof fetchImpl === "function" ? fetchImpl : null;
    this.marketBusy = new Set();
    this.statePath = join(stateDir, "plugins.json");
    this.log = typeof log === "function" ? log : (level, pluginId, message) => {
      if (level === "error") console.error(`[plugin${pluginId ? ` ${pluginId}` : ""}] ${message}`);
    };
    this.changeListeners = new Set();
    if (typeof onChange === "function") this.changeListeners.add(onChange);
    this.secrets = new SecretStore({
      file: join(stateDir, "plugin-secrets.json"),
      codec: secretCodec || null,
      log: (level, pluginId, message) => this.emitLog(pluginId, level, message),
    });
    this.plugins = [];
    this.enabled = {};
    this.coreCall = null;
    this.generation = 0;
    this.requestSeq = 0;
    this.pendingRequests = new Map();
    this.child = null;
    this.rl = null;
    this.ready = false;
    this.activeIds = new Set();
    this.pendingEvents = [];
    this.resolveReady = null;
    this.restartTimer = null;
    this.crashTimes = [];
    this.disposed = false;
    this.hostPromise = Promise.resolve({ ok: true });
  }

  onChange(fn) {
    if (typeof fn !== "function") return () => {};
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  setCoreCall(fn) {
    this.coreCall = typeof fn === "function" ? fn : null;
  }

  emitChange() {
    for (const listener of [...this.changeListeners]) {
      try {
        listener();
      } catch {
        /* listeners must not break plugin lifecycle */
      }
    }
  }

  emitLog(pluginId, level, message) {
    try {
      this.log(level, pluginId || null, String(message ?? ""));
    } catch {
      /* ignore logger failures */
    }
  }

  readState() {
    let parsed = null;
    try {
      if (existsSync(this.statePath)) parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
    } catch (error) {
      this.emitLog(null, "warn", `无法读取插件状态文件：${error.message || error}`);
    }
    const enabled = parsed && typeof parsed === "object" ? parsed.enabled : null;
    this.enabled =
      enabled && typeof enabled === "object" && !Array.isArray(enabled)
        ? Object.fromEntries(
            Object.entries(enabled).filter(([key, value]) => typeof key === "string" && typeof value === "boolean"),
          )
        : {};
  }

  saveState() {
    try {
      mkdirSync(this.stateDir, { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, enabled: this.enabled }, null, 2), { mode: 0o600 });
      renameSync(tmp, this.statePath);
    } catch (error) {
      this.emitLog(null, "error", `保存插件状态失败：${error.message || error}`);
    }
  }

  pluginEnabled(plugin) {
    if (!plugin.valid) return false;
    if (Object.prototype.hasOwnProperty.call(this.enabled, plugin.id)) {
      return this.enabled[plugin.id] === true;
    }
    return plugin.source === "official";
  }

  scan() {
    const found = [];
    const seen = new Set();
    const roots = [];
    if (this.officialPluginsDir) {
      roots.push({ dir: resolve(this.officialPluginsDir), source: "official" });
    }
    roots.push({ dir: resolve(this.userPluginsDir), source: "user" });
    for (const root of roots) {
      let entries = [];
      try {
        entries = readdirSync(root.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pluginDir = resolve(root.dir, entry.name);
        const manifestPath = join(pluginDir, "plugin.json");
        if (!existsSync(manifestPath)) continue;
        const errors = [];
        let raw = null;
        try {
          raw = JSON.parse(readFileSync(manifestPath, "utf8"));
        } catch (error) {
          errors.push(`无法解析 plugin.json：${error.message}`);
        }
        let validated = { errors: [], warnings: [], manifest: null };
        if (raw !== null) {
          validated = validatePluginManifest(raw, { dir: pluginDir, appVersion: this.appVersion });
          errors.push(...validated.errors);
        }
        const manifest = validated.manifest || {};
        const id =
          typeof manifest.id === "string" && manifest.id ? manifest.id : `${root.source}:${entry.name}`;
        if (seen.has(id)) errors.push(`插件 id 重复：${id} 已被前面的插件使用`);
        else seen.add(id);
        const valid = errors.length === 0;
        const descriptor = {
          id,
          name:
            manifest.name ||
            (raw && typeof raw.name === "string" && raw.name) ||
            entry.name,
          version:
            manifest.version ||
            (raw && typeof raw.version === "string" && raw.version) ||
            "0.0.0",
          description:
            manifest.description ||
            (raw && typeof raw.description === "string" && raw.description) ||
            "",
          source: root.source,
          dir: pluginDir,
          apiVersion:
            manifest.apiVersion ??
            (raw && Number.isInteger(raw.apiVersion) ? raw.apiVersion : null),
          mainPath: manifest.mainPath || null,
          permissions: manifest.permissions || [],
          valid,
          errors,
          warnings: validated.warnings || [],
          enabled: false,
          panels: [],
          sidebar: [],
          status: valid ? "disabled" : "invalid",
          error: valid ? null : errors.join("; "),
        };
        if (valid) descriptor.enabled = this.pluginEnabled(descriptor);
        found.push(descriptor);
      }
    }
    this.plugins = found;
    return found;
  }

  list() {
    return this.plugins.map((plugin) => ({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      source: plugin.source,
      dir: plugin.dir,
      apiVersion: plugin.apiVersion,
      permissions: [...(plugin.permissions || [])],
      enabled: plugin.enabled,
      panels: (plugin.panels || []).map((panel) => ({ ...panel })),
      sidebar: (plugin.sidebar || []).map((item) => ({ ...item })),
      valid: plugin.valid,
      status: plugin.status,
      error: plugin.error,
    }));
  }

  load() {
    this.disposed = false;
    this.readState();
    this.scan();
    this.hostPromise = this.restartHost().catch((error) => {
      this.emitLog(null, "error", `插件宿主启动失败：${error?.message || error}`);
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    });
  }

  async waitReady() {
    await this.hostPromise;
  }

  async reload() {
    this.readState();
    this.scan();
    return this.restart();
  }

  restart() {
    this.hostPromise = this.restartHost().catch((error) => {
      const message = error?.message ? String(error.message) : String(error);
      this.emitLog(null, "error", `插件宿主启动失败：${message}`);
      return { ok: false, error: message };
    });
    return this.hostPromise;
  }

  async setEnabled(pluginId, enabled) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: "缺少插件 id" };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: "插件不存在" };
    if (!plugin.valid) return { ok: false, error: "插件配置无效，不能启用" };
    this.enabled[plugin.id] = enabled === true;
    this.saveState();
    return this.restart();
  }

  getSecret(pluginId, key) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error("缺少插件 id");
    if (typeof key !== "string" || !key) throw new Error("缺少密钥名");
    return this.secrets.get(pluginId, key);
  }

  setSecret(pluginId, key, value) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error("缺少插件 id");
    if (typeof key !== "string" || !key) throw new Error("缺少密钥名");
    this.secrets.set(pluginId, key, value);
    return true;
  }

  deleteSecret(pluginId, key) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error("缺少插件 id");
    if (typeof key !== "string" || !key) throw new Error("缺少密钥名");
    this.secrets.delete(pluginId, key);
    return true;
  }

  requestHost(method, payload) {
    if (!this.ready || !this.child?.stdin?.writable) {
      return Promise.reject(new Error("插件宿主未运行"));
    }
    const child = this.child;
    const id = `req-${++this.requestSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error("插件请求超时"));
      }, 60000);
      this.pendingRequests.set(id, { resolve, reject, timer });
      this.writeChild(child, { op: "request", id, method, payload });
    });
  }

  async renderPanel(pluginId, panelId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: "缺少插件 id" };
    if (typeof panelId !== "string" || !panelId) return { ok: false, error: "缺少面板 id" };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: "插件不存在" };
    if (plugin.status !== "active") return { ok: false, error: "插件未启用或未加载成功" };
    try {
      const view = await this.requestHost("panel.render", {
        pluginId,
        panelId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: "插件返回的页面数据无效" };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async panelAction(pluginId, panelId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: "缺少插件 id" };
    if (typeof panelId !== "string" || !panelId) return { ok: false, error: "缺少面板 id" };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: "插件不存在" };
    if (plugin.status !== "active") return { ok: false, error: "插件未启用或未加载成功" };
    try {
      const result = await this.requestHost("panel.action", {
        pluginId,
        panelId,
        action: action && typeof action === "object" ? action : {},
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: "插件返回的操作结果无效" };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async renderSidebar(pluginId, sidebarId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: "缺少插件 id" };
    if (typeof sidebarId !== "string" || !sidebarId) return { ok: false, error: "缺少侧栏组件 id" };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: "插件不存在" };
    if (plugin.status !== "active") return { ok: false, error: "插件未启用或未加载成功" };
    try {
      const view = await this.requestHost("sidebar.render", {
        pluginId,
        sidebarId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: "插件返回的侧栏数据无效" };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async sidebarAction(pluginId, sidebarId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: "缺少插件 id" };
    if (typeof sidebarId !== "string" || !sidebarId) return { ok: false, error: "缺少侧栏组件 id" };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: "插件不存在" };
    if (plugin.status !== "active") return { ok: false, error: "插件未启用或未加载成功" };
    try {
      const result = await this.requestHost("sidebar.action", {
        pluginId,
        sidebarId,
        action: action && typeof action === "object" ? action : {},
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: "插件返回的操作结果无效" };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  marketFetchOptions() {
    return this.fetchImpl ? { fetchImpl: this.fetchImpl } : {};
  }

  async listPluginMarket() {
    try {
      const index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      const plugins = index.plugins.map((entry) => {
        const installed = this.plugins.find((item) => item.id === entry.id) || null;
        const installedParsed = installed ? parseSemver(installed.version) : null;
        const entryParsed = parseSemver(entry.version);
        const updateAvailable = Boolean(
          installedParsed && entryParsed && compareSemver(installedParsed, entryParsed) < 0,
        );
        let compatible = true;
        let incompatibleReason = null;
        if (entry.apiVersion !== PLUGIN_API_VERSION) {
          compatible = false;
          incompatibleReason = `需要插件 API 版本 ${entry.apiVersion}，当前支持 ${PLUGIN_API_VERSION}`;
        } else if (entry.engines?.acpRemote && !satisfiesVersion(this.appVersion, entry.engines.acpRemote)) {
          compatible = false;
          incompatibleReason = `需要 ACP Remote ${entry.engines.acpRemote}，当前为 ${this.appVersion}`;
        }
        return {
          id: entry.id,
          name: entry.name,
          version: entry.version,
          description: entry.description,
          apiVersion: entry.apiVersion,
          permissions: [...entry.permissions],
          publisher: entry.publisher,
          homepage: entry.homepage,
          license: entry.license,
          changelog: entry.changelog,
          publishedAt: entry.publishedAt,
          installed: Boolean(installed),
          installedVersion: installed?.version || null,
          enabled: Boolean(installed?.enabled),
          installedStatus: installed?.status || null,
          updateAvailable,
          compatible,
          incompatibleReason,
        };
      });
      return {
        ok: true,
        marketUrl: this.marketUrl,
        updatedAt: index.updatedAt,
        warnings: index.warnings,
        plugins,
      };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async installMarketPlugin(pluginId, { enable = true } = {}) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: "缺少插件 id" };
    if (this.marketBusy.has(pluginId)) {
      return { ok: false, error: "该插件正在安装或更新中" };
    }
    this.marketBusy.add(pluginId);
    let stagingDir = null;
    try {
      const index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      const entry = index.plugins.find((item) => item.id === pluginId);
      if (!entry) return { ok: false, error: "插件市场中不存在该插件" };
      if (entry.apiVersion !== PLUGIN_API_VERSION) {
        return {
          ok: false,
          error: `插件需要 API 版本 ${entry.apiVersion}，当前支持 ${PLUGIN_API_VERSION}`,
        };
      }
      if (
        entry.engines?.acpRemote &&
        !satisfiesVersion(this.appVersion, entry.engines.acpRemote)
      ) {
        return {
          ok: false,
          error: `插件需要 ACP Remote ${entry.engines.acpRemote}，当前为 ${this.appVersion}`,
        };
      }
      const existing = this.plugins.find((item) => item.id === pluginId) || null;
      if (existing) {
        const installedParsed = parseSemver(existing.version);
        const entryParsed = parseSemver(entry.version);
        if (installedParsed && entryParsed) {
          const cmp = compareSemver(installedParsed, entryParsed);
          if (cmp > 0) {
            return { ok: false, error: `已安装更高版本 ${existing.version}` };
          }
          if (cmp === 0) {
            return {
              ok: true,
              installed: false,
              updated: false,
              version: existing.version,
              message: "已是最新版本",
            };
          }
        }
      }
      mkdirSync(this.userPluginsDir, { recursive: true });
      stagingDir = join(
        this.userPluginsDir,
        ".staging",
        `${entry.id}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(stagingDir, { recursive: true });
      const archivePath = join(stagingDir, "package.tar.gz");
      const downloaded = await downloadPluginPackage(
        entry,
        archivePath,
        this.marketFetchOptions(),
      );
      const packageRoot = extractPluginPackage(archivePath, join(stagingDir, "extract"));
      let manifestRaw;
      try {
        manifestRaw = JSON.parse(readFileSync(join(packageRoot, "plugin.json"), "utf8"));
      } catch (error) {
        throw new Error(
          `插件包内 plugin.json 无效：${error?.message ? String(error.message) : String(error)}`,
        );
      }
      const validated = validatePluginManifest(manifestRaw, {
        dir: packageRoot,
        appVersion: this.appVersion,
      });
      if (validated.errors.length) {
        throw new Error(`插件包清单无效：${validated.errors.join("; ")}`);
      }
      const manifest = validated.manifest;
      if (manifest.id !== entry.id) {
        throw new Error(`插件包 id (${manifest.id}) 与市场条目 (${entry.id}) 不一致`);
      }
      if (manifest.version !== entry.version) {
        throw new Error(`插件包版本 (${manifest.version}) 与市场条目 (${entry.version}) 不一致`);
      }
      let targetDir = join(this.userPluginsDir, entry.id);
      if (existing) {
        if (!isInside(this.userPluginsDir, existing.dir)) {
          throw new Error(`同名插件已存在于其他目录：${existing.dir}`);
        }
        targetDir = existing.dir;
      }
      if (!isInside(this.userPluginsDir, targetDir)) {
        throw new Error("插件安装路径超出用户插件目录");
      }
      let backupDir = null;
      if (existsSync(targetDir)) {
        backupDir = join(stagingDir, "previous");
        renameSync(targetDir, backupDir);
      }
      try {
        renameSync(packageRoot, targetDir);
      } catch (error) {
        if (backupDir && existsSync(backupDir) && !existsSync(targetDir)) {
          try {
            renameSync(backupDir, targetDir);
          } catch {
            /* keep the original error */
          }
        }
        throw new Error(`安装插件失败：${error?.message ? String(error.message) : String(error)}`);
      }
      if (!Object.prototype.hasOwnProperty.call(this.enabled, entry.id) && enable) {
        this.enabled[entry.id] = true;
        this.saveState();
      }
      this.scan();
      await this.restart();
      return {
        ok: true,
        installed: true,
        updated: Boolean(existing),
        version: entry.version,
        sha256: downloaded.sha256,
      };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    } finally {
      this.marketBusy.delete(pluginId);
      if (stagingDir) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          /* best-effort cleanup */
        }
      }
    }
  }

  async updateMarketPlugin(pluginId) {
    const existing = this.plugins.find((item) => item.id === pluginId);
    if (!existing) return { ok: false, error: "插件尚未安装" };
    try {
      const index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      const entry = index.plugins.find((item) => item.id === pluginId);
      if (!entry) return { ok: false, error: "插件市场中不存在该插件" };
      const installedParsed = parseSemver(existing.version);
      const entryParsed = parseSemver(entry.version);
      if (installedParsed && entryParsed && compareSemver(installedParsed, entryParsed) >= 0) {
        return { ok: true, updated: false, version: existing.version, message: "已是最新版本" };
      }
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
    return this.installMarketPlugin(pluginId);
  }

  emitEvent(name, payload) {
    if (this.disposed) return;
    if (!PLUGIN_EVENT_SET.has(name)) {
      this.emitLog(null, "warn", `未知的插件事件：${String(name)}`);
      return;
    }
    if (!this.activeIds.size) return;
    const message = { op: "event", event: name, payload };
    if (this.ready && this.child?.stdin?.writable) {
      this.writeChild(this.child, message);
    } else {
      this.pendingEvents.push(message);
      if (this.pendingEvents.length > MAX_PENDING_EVENTS) this.pendingEvents.shift();
    }
  }

  writeChild(child, message) {
    try {
      if (child?.stdin?.writable) child.stdin.write(JSON.stringify(message) + "\n");
    } catch (error) {
      this.emitLog(null, "error", `写入插件宿主失败：${error?.message || error}`);
    }
  }

  flushEvents() {
    while (this.ready && this.child?.stdin?.writable && this.pendingEvents.length) {
      const message = this.pendingEvents.shift();
      this.writeChild(this.child, message);
    }
  }

  stopChild() {
    this.generation += 1;
    for (const entry of this.pendingRequests.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("插件宿主已停止"));
    }
    this.pendingRequests.clear();
    const child = this.child;
    this.child = null;
    try {
      this.rl?.close?.();
    } catch {
      /* ignore */
    }
    this.rl = null;
    const settle = this.resolveReady;
    this.resolveReady = null;
    this.ready = false;
    this.activeIds = new Set();
    if (child) {
      try {
        if (child.stdin?.writable) {
          child.stdin.write(JSON.stringify({ op: "shutdown" }) + "\n");
        }
      } catch {
        /* ignore */
      }
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    if (settle) settle({ stopped: true });
  }

  clearRestartTimer() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  failActive(active, message) {
    for (const plugin of active) {
      plugin.status = "failed";
      plugin.error = message;
      plugin.panels = [];
      plugin.sidebar = [];
    }
    this.activeIds = new Set();
    this.pendingEvents = [];
    this.emitChange();
    return { ok: false, error: message };
  }

  onHostCrash(code, signal, stderrTail) {
    const detail =
      `插件宿主进程异常退出 (code=${code ?? "null"}, signal=${signal ?? "null"})` +
      (stderrTail ? `：${stderrTail.trim().slice(-400)}` : "");
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((time) => now - time < CRASH_WINDOW_MS);
    this.crashTimes.push(now);
    const active = this.plugins.filter((plugin) => this.activeIds.has(plugin.id));
    if (this.crashTimes.length >= MAX_CRASHES) {
      for (const plugin of active) {
        plugin.status = "failed";
        plugin.error = `插件宿主连续崩溃，已停止自动重启。${detail}`;
      }
      this.activeIds = new Set();
      this.pendingEvents = [];
      this.emitChange();
      return;
    }
    for (const plugin of active) {
      plugin.status = "loading";
      plugin.error = `插件宿主异常退出，正在重启。${detail}`;
    }
    this.emitChange();
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.disposed) return;
      void this.restart();
    }, 1000);
    this.restartTimer.unref?.();
  }

  async handleCall(child, msg) {
    const pluginId = typeof msg.pluginId === "string" ? msg.pluginId : "";
    let reply;
    try {
      if (typeof this.coreCall !== "function") throw new Error("插件核心调用不可用");
      const method = typeof msg.method === "string" ? msg.method : "";
      const params =
        msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? msg.params : {};
      const result = await this.coreCall(pluginId, method, params);
      reply = { op: "result", id: msg.id, ok: true, result: result ?? null };
    } catch (error) {
      reply = {
        op: "result",
        id: msg.id,
        ok: false,
        error: error?.message ? String(error.message) : String(error),
      };
    }
    if (this.child === child) this.writeChild(child, reply);
  }

  async restartHost() {
    this.stopChild();
    const token = this.generation;
    for (const plugin of this.plugins) {
      if (!plugin.valid) {
        plugin.status = "invalid";
        plugin.enabled = false;
        continue;
      }
      plugin.enabled = this.pluginEnabled(plugin);
    }
    const active = this.plugins.filter((plugin) => plugin.valid && plugin.enabled);
    this.activeIds = new Set(active.map((plugin) => plugin.id));
    for (const plugin of this.plugins) {
      if (!plugin.valid) continue;
      plugin.panels = [];
      plugin.sidebar = [];
      if (plugin.enabled) {
        plugin.status = "loading";
        plugin.error = null;
      } else {
        plugin.status = "disabled";
        plugin.error = null;
      }
    }
    this.emitChange();
    if (!active.length) {
      this.pendingEvents = [];
      return { ok: true };
    }
    if (!this.hostScriptPath || !existsSync(this.hostScriptPath)) {
      return this.failActive(active, `找不到插件宿主脚本：${this.hostScriptPath}`);
    }
    let child;
    try {
      child = spawn(process.execPath, [this.hostScriptPath], {
        cwd: this.stateDir,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      return this.failActive(active, `无法启动插件宿主：${error?.message || error}`);
    }
    this.child = child;
    this.ready = false;
    let stderrTail = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      const text = String(chunk).trim();
      if (text) this.emitLog(null, "stderr", text);
    });
    let settled = false;
    let resolveReady;
    const readyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolveReady(value);
    };
    this.resolveReady = settle;
    const rl = createInterface({ input: child.stdout });
    this.rl = rl;
    rl.on("line", (line) => {
      if (this.child !== child) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      if (message.op === "ready") {
        settle({ results: Array.isArray(message.results) ? message.results : [] });
      } else if (message.op === "call") {
        void this.handleCall(child, message);
      } else if (message.op === "response") {
        const entry = this.pendingRequests.get(message.id);
        if (!entry) return;
        this.pendingRequests.delete(message.id);
        clearTimeout(entry.timer);
        if (message.ok) entry.resolve(message.result ?? null);
        else entry.reject(new Error(message.error || "插件请求失败"));
      } else if (message.op === "log") {
        this.emitLog(message.pluginId ?? null, message.level || "info", message.message ?? "");
      }
    });
    child.on("error", (error) => {
      settle({ error: `插件宿主进程错误：${error.message || error}` });
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      const wasReady = this.ready;
      this.child = null;
      this.ready = false;
      this.rl = null;
      for (const entry of this.pendingRequests.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("插件宿主已退出"));
      }
      this.pendingRequests.clear();
      settle({ exited: true, code, signal, stderr: stderrTail });
      if (wasReady && !this.disposed) this.onHostCrash(code, signal, stderrTail);
    });
    this.writeChild(child, {
      op: "init",
      apiVersion: PLUGIN_API_VERSION,
      appVersion: this.appVersion,
      plugins: active.map((plugin) => ({
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        dir: plugin.dir,
        main: plugin.mainPath,
      })),
    });
    const timeout = setTimeout(() => settle({ timeout: true }), HOST_READY_TIMEOUT_MS);
    const outcome = await readyPromise;
    clearTimeout(timeout);
    if (this.resolveReady === settle) this.resolveReady = null;
    if (token !== this.generation) return { ok: false, error: "插件宿主已重启" };
    if (outcome.stopped) return { ok: false, error: "插件宿主已停止" };
    if (outcome.timeout) {
      this.stopChild();
      return this.failActive(active, "插件宿主启动超时");
    }
    if (outcome.error) {
      this.stopChild();
      return this.failActive(active, outcome.error);
    }
    if (outcome.exited) {
      this.stopChild();
      const detail =
        `插件宿主进程退出 (code=${outcome.code ?? "null"}, signal=${outcome.signal ?? "null"})` +
        (stderrTail ? `：${stderrTail.trim().slice(-400)}` : "");
      return this.failActive(active, detail);
    }
    const results = new Map(
      (outcome.results || []).map((item) => [item && item.id, item]),
    );
    for (const plugin of active) {
      const result = results.get(plugin.id);
      if (result && result.ok === true) {
        plugin.status = "active";
        plugin.error = null;
        plugin.panels = Array.isArray(result.panels)
          ? result.panels
              .filter((panel) => panel && typeof panel.id === "string" && panel.id)
              .map((panel) => ({
                id: panel.id,
                title: typeof panel.title === "string" && panel.title ? panel.title : panel.id,
                description: typeof panel.description === "string" ? panel.description : "",
              }))
          : [];
        plugin.sidebar = Array.isArray(result.sidebar)
          ? result.sidebar
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                title: typeof item.title === "string" && item.title ? item.title : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
      } else {
        plugin.status = "failed";
        plugin.error = result?.error ? String(result.error) : "插件宿主未返回加载结果";
        plugin.panels = [];
        plugin.sidebar = [];
      }
    }
    this.ready = true;
    this.emitChange();
    this.flushEvents();
    return { ok: true };
  }

  dispose() {
    this.disposed = true;
    this.clearRestartTimer();
    this.stopChild();
    this.pendingEvents = [];
    this.changeListeners.clear();
  }
}
