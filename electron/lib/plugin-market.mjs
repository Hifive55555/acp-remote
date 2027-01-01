// Plugin marketplace client: fetch the catalog index, download a verified
// package, and unpack it safely. Publishing/verification metadata (publisher,
// signatures, revocation) is reserved for later; the current trusted model only
// checks the catalog SHA-256 of every package.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { t } from "./i18n.mjs";
import { normalizeLocalizedFields } from "./locale.mjs";

export const DEFAULT_PLUGIN_MARKET_URL = "https://extension.hi55555.cn/index.json";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;
const SEMVER_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const PLUGIN_CATEGORIES = new Set([
  "harness",
  "integrations",
  "appearance",
  "productivity",
  "other",
]);
export const PLUGIN_PLATFORMS = Object.freeze(["desktop", "android"]);
const PLUGIN_PLATFORM_SET = new Set(PLUGIN_PLATFORMS);
const MAX_TAGS = 6;
const MAX_TAG_LENGTH = 24;

function isInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function cleanString(value, max = 4000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function normalizePublisher(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name = cleanString(value.name, 120);
  const url = cleanString(value.url, 500);
  const id = cleanString(value.id, 120);
  if (!name && !url && !id) return null;
  return { id: id || null, name: name || null, url: url || null };
}

export function normalizePluginCategory(value, id) {
  if (typeof value !== "string") return { category: "other", warning: null };
  const normalized = value.trim();
  if (!normalized) return { category: "other", warning: null };
  if (PLUGIN_CATEGORIES.has(normalized)) return { category: normalized, warning: null };
  return {
    category: "other",
    warning: t('Plugin {id} has an invalid category and was placed in "other"', { id }),
  };
}

export function normalizePluginTags(value, id) {
  if (!Array.isArray(value)) return { tags: [], warning: null };
  const tags = [];
  const seen = new Set();
  let changed = false;
  for (const item of value) {
    if (typeof item !== "string") {
      changed = true;
      continue;
    }
    let tag = item.trim();
    tag = tag.replace(/^(?:#+\s*)+/, "").trim();
    tag = tag.replace(/\s+/g, " ").toLowerCase();
    if (!tag || [...tag].length > MAX_TAG_LENGTH) {
      changed = true;
      continue;
    }
    if (seen.has(tag)) {
      changed = true;
      continue;
    }
    if (tags.length >= MAX_TAGS) {
      changed = true;
      continue;
    }
    seen.add(tag);
    tags.push(tag);
  }
  return {
    tags,
    warning: changed
      ? t("Plugin {id} has invalid tags that were ignored or truncated", { id })
      : null,
  };
}

export function normalizePluginPlatforms(value, id) {
  if (value === undefined) return { platforms: [], warning: null };
  if (!Array.isArray(value)) {
    return {
      platforms: [],
      warning: t("Plugin {id} has invalid platforms and was treated as desktop-only", { id }),
    };
  }
  const platforms = [];
  const seen = new Set();
  let changed = false;
  for (const item of value) {
    if (typeof item !== "string") {
      changed = true;
      continue;
    }
    const platform = item.trim().toLowerCase();
    if (!PLUGIN_PLATFORM_SET.has(platform)) {
      changed = true;
      continue;
    }
    if (seen.has(platform)) {
      changed = true;
      continue;
    }
    seen.add(platform);
    platforms.push(platform);
  }
  return {
    platforms,
    warning: changed
      ? t("Plugin {id} has invalid platforms that were ignored or truncated", { id })
      : null,
  };
}

function normalizeDetection(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = Array.isArray(value.commands) ? value.commands : [];
  const commands = [];
  for (const raw of source) {
    if (typeof raw !== "string") continue;
    const command = raw.trim();
    if (
      !command ||
      command.length > 64 ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(command) ||
      commands.includes(command)
    ) {
      continue;
    }
    commands.push(command);
    if (commands.length >= 32) break;
  }
  if (!commands.length) return null;
  return { commands, autoInstall: value.autoInstall === true };
}

function normalizeEntry(item, indexUrl) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error(t("Market entry must be an object"));
  }
  const id = cleanString(item.id, 160);
  if (!id || !ID_RE.test(id)) throw new Error(t("Missing valid plugin id"));
  const version = cleanString(item.version, 80);
  if (!SEMVER_RE.test(version)) {
    throw new Error(t("Plugin {id} has an invalid version", { id }));
  }
  const apiVersion = item.apiVersion;
  if (!Number.isInteger(apiVersion)) {
    throw new Error(t("Plugin {id} is missing a valid apiVersion", { id }));
  }
  const download = item.download && typeof item.download === "object" ? item.download : {};
  const rawUrl =
    typeof download.url === "string"
      ? download.url
      : typeof item.downloadUrl === "string"
        ? item.downloadUrl
        : "";
  if (!rawUrl.trim()) throw new Error(t("Plugin {id} is missing a download URL", { id }));
  let url;
  try {
    url = new URL(rawUrl, indexUrl).href;
  } catch {
    throw new Error(t("Plugin {id} has an invalid download URL", { id }));
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(t("Plugin {id} download URL must be http(s)", { id }));
  }
  const sha256 =
    typeof download.sha256 === "string"
      ? download.sha256.trim()
      : typeof item.sha256 === "string"
        ? item.sha256.trim()
        : "";
  if (!SHA256_RE.test(sha256)) {
    throw new Error(t("Plugin {id} is missing a valid sha256 checksum", { id }));
  }
  const engines = item.engines && typeof item.engines === "object" && !Array.isArray(item.engines)
    ? { acpRemote: typeof item.engines.acpRemote === "string" ? item.engines.acpRemote : null }
    : null;
  const permissions = Array.isArray(item.permissions)
    ? item.permissions.filter((permission) => typeof permission === "string")
    : [];
  const size = Number(item.download?.size ?? item.size);
  const category = normalizePluginCategory(item.category, id);
  const tags = normalizePluginTags(item.tags, id);
  const platforms = normalizePluginPlatforms(item.platforms, id);
  const warnings = [];
  if (category.warning) warnings.push(category.warning);
  if (tags.warning) warnings.push(tags.warning);
  if (platforms.warning) warnings.push(platforms.warning);
  const entry = {
    id,
    name: cleanString(item.name, 160) || id,
    version,
    description: cleanString(item.description, 2000),
    usage: cleanString(item.usage, 2000),
    apiVersion,
    ...(platforms.platforms.length ? { platforms: platforms.platforms } : {}),
    main: cleanString(item.main, 300) || "index.mjs",
    engines,
    permissions,
    category: category.category,
    tags: tags.tags,
    detection: normalizeDetection(item.detection),
    download: {
      url,
      sha256: sha256.toLowerCase(),
      size: Number.isFinite(size) && size > 0 ? Math.floor(size) : null,
    },
    publisher: normalizePublisher(item.publisher),
    homepage: cleanString(item.homepage, 500) || null,
    license: cleanString(item.license, 120) || null,
    changelog: cleanString(item.changelog, 10000) || null,
    locales: normalizeLocalizedFields(item.locales, {
      name: 160,
      description: 2000,
      usage: 2000,
      changelog: 10000,
    }),
    publishedAt: cleanString(item.publishedAt, 80) || null,
  };
  return { entry, warnings };
}

/** Normalize a market index document. Invalid entries are skipped with warnings. */
export function normalizeMarketIndex(raw, indexUrl) {
  if (!raw || typeof raw !== "object") {
    throw new Error(t("Plugin market index must be a JSON object"));
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.plugins) ? raw.plugins : null;
  if (!list) throw new Error(t("Plugin market index is missing the plugins array"));
  const warnings = [];
  const plugins = [];
  const seen = new Set();
  for (const item of list) {
    try {
      const { entry, warnings: entryWarnings } = normalizeEntry(item, indexUrl);
      if (seen.has(entry.id)) {
        warnings.push(
          t("Duplicate plugin id {id} in plugin market index; later entries were ignored", {
            id: entry.id,
          }),
        );
        continue;
      }
      seen.add(entry.id);
      warnings.push(...entryWarnings);
      plugins.push(entry);
    } catch (error) {
      warnings.push(
        t("Ignoring invalid market entry: {error}", {
          error: error && error.message ? error.message : String(error),
        }),
      );
    }
  }
  return {
    version: !Array.isArray(raw) && Number.isInteger(raw.version) ? raw.version : 1,
    updatedAt: !Array.isArray(raw) ? cleanString(raw.updatedAt, 80) || null : null,
    plugins,
    revoked: Array.isArray(raw.revoked) ? raw.revoked.filter(row =>
      typeof row?.id === "string" && typeof row.version === "string" &&
      typeof row.sha256 === "string" && /^[a-f0-9]{64}$/i.test(row.sha256)) : [],
    warnings,
  };
}

export async function fetchMarketIndex(
  indexUrl = DEFAULT_PLUGIN_MARKET_URL,
  { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {},
) {
  if (typeof fetchImpl !== "function") throw new Error(t("Network requests are not supported in this environment"));
  let url;
  try {
    url = new URL(indexUrl).href;
  } catch {
    throw new Error(t("Invalid plugin market URL: {url}", { url: indexUrl }));
  }
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(
      t("Unable to connect to plugin market: {error}", {
        error: error?.message ? String(error.message) : String(error),
      }),
    );
  }
  if (!response.ok) {
    throw new Error(t("Plugin market returned HTTP {status}", { status: response.status }));
  }
  let raw;
  try {
    raw = await response.json();
  } catch {
    throw new Error(t("Plugin market index is not valid JSON"));
  }
  return normalizeMarketIndex(raw, url);
}

export async function downloadPluginPackage(
  entry,
  archivePath,
  { fetchImpl = globalThis.fetch, timeoutMs = 30000, onProgress } = {},
) {
  if (typeof fetchImpl !== "function") throw new Error(t("Network requests are not supported in this environment"));
  const reportProgress = (update) => {
    if (typeof onProgress !== "function") return;
    try {
      onProgress(update);
    } catch {
      /* progress reporting is best-effort */
    }
  };
  let response;
  try {
    response = await fetchImpl(entry.download.url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(
      t("Failed to download plugin package: {error}", {
        error: error?.message ? String(error.message) : String(error),
      }),
    );
  }
  if (!response.ok) {
    throw new Error(
      t("Failed to download plugin package: HTTP {status}", { status: response.status }),
    );
  }
  const contentLength = Number(response.headers?.get?.("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_PACKAGE_BYTES) {
    throw new Error(t("Plugin package is too large"));
  }
  const declaredSize = Number(entry.download?.size);
  const totalBytes =
    Number.isFinite(declaredSize) && declaredSize > 0
      ? declaredSize
      : Number.isFinite(contentLength) && contentLength > 0
        ? contentLength
        : null;
  const percentFor = (bytes) =>
    totalBytes ? Math.min(100, Math.max(0, Math.round((bytes / totalBytes) * 100))) : null;
  let buffer;
  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const chunks = [];
    let received = 0;
    let tooLarge = false;
    reportProgress({ phase: "downloading", bytes: 0, totalBytes, percent: totalBytes ? 0 : null });
    try {
      const reader = body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value == null) continue;
        const chunk = Buffer.from(value);
        received += chunk.length;
        if (received > MAX_PACKAGE_BYTES) {
          tooLarge = true;
          try {
            await reader.cancel();
          } catch {
            /* best-effort cancel */
          }
          break;
        }
        chunks.push(chunk);
        reportProgress({
          phase: "downloading",
          bytes: received,
          totalBytes,
          percent: percentFor(received),
        });
      }
    } catch (error) {
      throw new Error(
        t("Failed to download plugin package: {error}", {
          error: error?.message ? String(error.message) : String(error),
        }),
      );
    }
    if (tooLarge) throw new Error(t("Plugin package is too large"));
    buffer = Buffer.concat(chunks, received);
  } else if (typeof response.arrayBuffer === "function") {
    reportProgress({ phase: "downloading", bytes: 0, totalBytes, percent: totalBytes ? 0 : null });
    buffer = Buffer.from(await response.arrayBuffer());
    reportProgress({
      phase: "downloading",
      bytes: buffer.length,
      totalBytes,
      percent: percentFor(buffer.length),
    });
  } else {
    throw new Error(t("Failed to download plugin package: {error}", { error: "empty response body" }));
  }
  if (buffer.length > MAX_PACKAGE_BYTES) throw new Error(t("Plugin package is too large"));
  reportProgress({
    phase: "verifying",
    bytes: buffer.length,
    totalBytes: totalBytes || buffer.length,
    percent: 100,
  });
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  if (sha256 !== entry.download.sha256) {
    throw new Error(t("Plugin package SHA-256 verification failed"));
  }
  if (entry.download.size && buffer.length !== entry.download.size) {
    throw new Error(t("Plugin package size does not match the market index"));
  }
  mkdirSync(dirname(archivePath), { recursive: true });
  writeFileSync(archivePath, buffer);
  return { archivePath, sha256, bytes: buffer.length };
}

function readHeaderString(header, start, length) {
  const end = header.indexOf(0, start);
  const slice = header.subarray(start, end >= 0 && end < start + length ? end : start + length);
  return slice.toString("utf8").trim();
}

function parsePaxAttributes(content) {
  const attributes = {};
  let offset = 0;
  while (offset < content.length) {
    const space = content.indexOf(0x20, offset);
    if (space < 0) break;
    const length = Number(content.subarray(offset, space).toString("utf8"));
    if (!Number.isFinite(length) || length <= 0) break;
    const record = content.subarray(space + 1, offset + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0) attributes[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return attributes;
}

function normalizeArchivePath(raw) {
  let value = String(raw || "").replace(/\\/g, "/");
  while (value.startsWith("./")) value = value.slice(2);
  if (!value || value === ".") return null;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    throw new Error(t("Plugin package contains an absolute path"));
  }
  const parts = value.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error(t("Plugin package contains an unsafe path"));
  return parts.length ? parts.join("/") : null;
}

export function findPluginPackageRoot(extractDir) {
  if (existsSync(join(extractDir, "plugin.json"))) return extractDir;
  const candidates = readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("__MACOSX"))
    .map((entry) => join(extractDir, entry.name))
    .filter((dir) => existsSync(join(dir, "plugin.json")));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0) throw new Error(t("Plugin package does not contain plugin.json"));
  throw new Error(t("Plugin package root directory is ambiguous: multiple directories contain plugin.json"));
}

/** Extract a .tar.gz plugin package (root files or a single top-level folder). */
export function extractPluginPackage(archivePath, extractDir) {
  const compressed = readFileSync(archivePath);
  if (compressed.length > MAX_PACKAGE_BYTES) throw new Error(t("Plugin package is too large"));
  let tar;
  try {
    tar = gunzipSync(compressed, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    throw new Error(
      t("Unable to extract plugin package: {error}", {
        error: error?.message ? String(error.message) : String(error),
      }),
    );
  }
  if (tar.length > MAX_UNPACKED_BYTES) throw new Error(t("Plugin package is too large after extraction"));
  mkdirSync(extractDir, { recursive: true });
  let offset = 0;
  let paxPath = null;
  let longName = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    offset += 512;
    const name = readHeaderString(header, 0, 100);
    const prefix = readHeaderString(header, 345, 155);
    const sizeText = readHeaderString(header, 124, 12);
    const size = Number.parseInt(sizeText, 8) || 0;
    if (size < 0 || offset + size > tar.length) throw new Error(t("Plugin package format is corrupted"));
    const content = tar.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    const type = String.fromCharCode(header[156] || 48);
    if (type === "x" || type === "g") {
      if (type === "x") {
        const attributes = parsePaxAttributes(content);
        if (attributes.path) paxPath = attributes.path;
      }
      continue;
    }
    if (type === "L") {
      longName = content.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    const rawName = paxPath || longName || (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    longName = null;
    if (type !== "0" && type !== "\0" && type !== "5") {
      throw new Error(t("Plugin package contains an unsupported file type: {type}", { type }));
    }
    const relativePath = normalizeArchivePath(rawName);
    if (!relativePath) continue;
    const target = resolve(extractDir, relativePath);
    if (!isInside(extractDir, target)) throw new Error(t("Plugin package contains an out-of-bounds path"));
    if (type === "5" || rawName.endsWith("/")) {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  }
  return findPluginPackageRoot(extractDir);
}

export function marketIndexUrl(env = process.env) {
  const override = env?.ACP_REMOTE_PLUGIN_MARKET_URL;
  return typeof override === "string" && override.trim()
    ? override.trim()
    : DEFAULT_PLUGIN_MARKET_URL;
}
