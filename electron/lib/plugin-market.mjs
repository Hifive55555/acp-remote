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

export const DEFAULT_PLUGIN_MARKET_URL = "https://extension.hi55555.cn/index.json";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;
const SEMVER_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;

function isInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function cleanString(value, max = 4000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizePublisher(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const name = cleanString(value.name, 120);
  const url = cleanString(value.url, 500);
  const id = cleanString(value.id, 120);
  if (!name && !url && !id) return null;
  return { id: id || null, name: name || null, url: url || null };
}

function normalizeEntry(item, indexUrl) {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new Error("市场条目必须是对象");
  }
  const id = cleanString(item.id, 160);
  if (!id || !ID_RE.test(id)) throw new Error("缺少有效的插件 id");
  const version = cleanString(item.version, 80);
  if (!SEMVER_RE.test(version)) throw new Error(`插件 ${id} 的 version 无效`);
  const apiVersion = item.apiVersion;
  if (!Number.isInteger(apiVersion)) throw new Error(`插件 ${id} 缺少有效的 apiVersion`);
  const download = item.download && typeof item.download === "object" ? item.download : {};
  const rawUrl =
    typeof download.url === "string"
      ? download.url
      : typeof item.downloadUrl === "string"
        ? item.downloadUrl
        : "";
  if (!rawUrl.trim()) throw new Error(`插件 ${id} 缺少下载地址`);
  let url;
  try {
    url = new URL(rawUrl, indexUrl).href;
  } catch {
    throw new Error(`插件 ${id} 的下载地址无效`);
  }
  if (!/^https?:\/\//i.test(url)) throw new Error(`插件 ${id} 的下载地址必须是 http(s)`);
  const sha256 =
    typeof download.sha256 === "string"
      ? download.sha256.trim()
      : typeof item.sha256 === "string"
        ? item.sha256.trim()
        : "";
  if (!SHA256_RE.test(sha256)) {
    throw new Error(`插件 ${id} 缺少有效的 sha256 校验值`);
  }
  const engines = item.engines && typeof item.engines === "object" && !Array.isArray(item.engines)
    ? { acpRemote: typeof item.engines.acpRemote === "string" ? item.engines.acpRemote : null }
    : null;
  const permissions = Array.isArray(item.permissions)
    ? item.permissions.filter((permission) => typeof permission === "string")
    : [];
  const size = Number(item.download?.size ?? item.size);
  return {
    id,
    name: cleanString(item.name, 160) || id,
    version,
    description: cleanString(item.description, 2000),
    apiVersion,
    main: cleanString(item.main, 300) || "index.mjs",
    engines,
    permissions,
    download: {
      url,
      sha256: sha256.toLowerCase(),
      size: Number.isFinite(size) && size > 0 ? Math.floor(size) : null,
    },
    publisher: normalizePublisher(item.publisher),
    homepage: cleanString(item.homepage, 500) || null,
    license: cleanString(item.license, 120) || null,
    changelog: cleanString(item.changelog, 10000) || null,
    publishedAt: cleanString(item.publishedAt, 80) || null,
  };
}

/** Normalize a market index document. Invalid entries are skipped with warnings. */
export function normalizeMarketIndex(raw, indexUrl) {
  if (!raw || typeof raw !== "object") {
    throw new Error("插件市场索引必须是 JSON 对象");
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.plugins) ? raw.plugins : null;
  if (!list) throw new Error("插件市场索引缺少 plugins 数组");
  const warnings = [];
  const plugins = [];
  const seen = new Set();
  for (const item of list) {
    try {
      const entry = normalizeEntry(item, indexUrl);
      if (seen.has(entry.id)) {
        warnings.push(`插件市场索引中 ${entry.id} 重复，已忽略后续条目`);
        continue;
      }
      seen.add(entry.id);
      plugins.push(entry);
    } catch (error) {
      warnings.push(
        `忽略无效的市场条目：${error && error.message ? error.message : String(error)}`,
      );
    }
  }
  return {
    version: !Array.isArray(raw) && Number.isInteger(raw.version) ? raw.version : 1,
    updatedAt: !Array.isArray(raw) ? cleanString(raw.updatedAt, 80) || null : null,
    plugins,
    warnings,
  };
}

export async function fetchMarketIndex(
  indexUrl = DEFAULT_PLUGIN_MARKET_URL,
  { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {},
) {
  if (typeof fetchImpl !== "function") throw new Error("当前环境不支持网络请求");
  let url;
  try {
    url = new URL(indexUrl).href;
  } catch {
    throw new Error(`插件市场地址无效：${indexUrl}`);
  }
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`无法连接插件市场：${error?.message ? String(error.message) : String(error)}`);
  }
  if (!response.ok) throw new Error(`插件市场返回 HTTP ${response.status}`);
  let raw;
  try {
    raw = await response.json();
  } catch {
    throw new Error("插件市场索引不是有效的 JSON");
  }
  return normalizeMarketIndex(raw, url);
}

export async function downloadPluginPackage(
  entry,
  archivePath,
  { fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {},
) {
  if (typeof fetchImpl !== "function") throw new Error("当前环境不支持网络请求");
  let response;
  try {
    response = await fetchImpl(entry.download.url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(
      `下载插件包失败：${error?.message ? String(error.message) : String(error)}`,
    );
  }
  if (!response.ok) throw new Error(`下载插件包失败：HTTP ${response.status}`);
  const contentLength = Number(response.headers?.get?.("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_PACKAGE_BYTES) {
    throw new Error("插件包过大");
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_PACKAGE_BYTES) throw new Error("插件包过大");
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  if (sha256 !== entry.download.sha256) {
    throw new Error("插件包 SHA-256 校验失败");
  }
  if (entry.download.size && buffer.length !== entry.download.size) {
    throw new Error("插件包大小与市场索引不一致");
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
    throw new Error("插件包包含绝对路径");
  }
  const parts = value.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error("插件包包含不安全的路径");
  return parts.length ? parts.join("/") : null;
}

export function findPluginPackageRoot(extractDir) {
  if (existsSync(join(extractDir, "plugin.json"))) return extractDir;
  const candidates = readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("__MACOSX"))
    .map((entry) => join(extractDir, entry.name))
    .filter((dir) => existsSync(join(dir, "plugin.json")));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0) throw new Error("插件包内没有 plugin.json");
  throw new Error("插件包根目录不明确：发现多个包含 plugin.json 的目录");
}

/** Extract a .tar.gz plugin package (root files or a single top-level folder). */
export function extractPluginPackage(archivePath, extractDir) {
  const compressed = readFileSync(archivePath);
  if (compressed.length > MAX_PACKAGE_BYTES) throw new Error("插件包过大");
  let tar;
  try {
    tar = gunzipSync(compressed, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    throw new Error(`无法解压插件包：${error?.message ? String(error.message) : String(error)}`);
  }
  if (tar.length > MAX_UNPACKED_BYTES) throw new Error("插件包解压后过大");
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
    if (size < 0 || offset + size > tar.length) throw new Error("插件包格式损坏");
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
      throw new Error(`插件包包含不支持的文件类型：${type}`);
    }
    const relativePath = normalizeArchivePath(rawName);
    if (!relativePath) continue;
    const target = resolve(extractDir, relativePath);
    if (!isInside(extractDir, target)) throw new Error("插件包包含越界路径");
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
