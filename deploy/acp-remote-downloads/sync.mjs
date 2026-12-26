#!/usr/bin/env node
// Mirror published GitHub Releases of ACP Remote to the static download
// directory served by https://api.hi55555.cn/dl/acp-remote/.
//
// Channels:
//   stable/  newest release without a semver prerelease suffix
//   beta/    newest release overall (prereleases included)
//   latest/  alias of beta/ for manual downloads
//
// Each channel is a symlink to an immutable per-release directory, switched
// atomically after every asset has been downloaded and verified.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UPDATE_REPO = "Hifive55555/acp-remote";
export const RELEASES_API = `https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=30`;

const DEFAULT_RELEASES_DIR = "/var/www/acp-remote-releases";
const DEFAULT_LINKS_DIR = "/var/www/acp-remote-dl";
const DEFAULT_STATE_FILE = "/var/lib/acp-remote-downloads/state.json";
const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
const USER_AGENT = "acp-remote-downloads-sync";
const DOWNLOAD_CONCURRENCY = 3;
const DOWNLOAD_ATTEMPTS = 5;

/** Parse a release tag like v0.1.0-beta.1 into a semver-ish object. */
export function parseVersion(tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(tag || "").trim());
  if (!match) return null;
  return {
    raw: String(tag).trim(),
    main: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  };
}

function comparePreIdentifier(a, b) {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare two parsed versions; positive when a is newer than b. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a.main[i] !== b.main[i]) return a.main[i] - b.main[i];
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const length = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < length; i += 1) {
    if (a.pre[i] === undefined) return -1;
    if (b.pre[i] === undefined) return 1;
    const result = comparePreIdentifier(a.pre[i], b.pre[i]);
    if (result !== 0) return result;
  }
  return 0;
}

/** Pick the newest release for the stable and beta channels. */
export function selectChannels(releases) {
  let newest = null;
  let stable = null;
  for (const release of Array.isArray(releases) ? releases : []) {
    if (!release || release.draft) continue;
    const version = parseVersion(release.tag_name);
    if (!version) continue;
    if (!newest || compareVersions(version, newest.version) > 0) {
      newest = { release, version };
    }
    if (!release.prerelease && version.pre.length === 0) {
      if (!stable || compareVersions(version, stable.version) > 0) {
        stable = { release, version };
      }
    }
  }
  return {
    stable: stable ? stable.release : null,
    beta: newest ? newest.release : null,
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function releaseDirectoryName(tag) {
  const name = String(tag).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error(`不支持的 release tag：${tag}`);
  }
  return name;
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options = {}, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status >= 500 && attempt < attempts) {
        await response.body?.cancel?.().catch(() => {});
        lastError = new Error(`${url} 返回 ${response.status}`);
        await sleep(1500 * attempt);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(1500 * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function runCurl(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("curl", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

async function downloadFile(url, destination) {
  const proxy = process.env.ACP_REMOTE_DOWNLOAD_PROXY || "";
  const partial = `${destination}.part`;
  await rm(partial, { force: true });
  let lastError = "";
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    const args = [
      "-fL",
      "--silent",
      "--show-error",
      "--connect-timeout",
      "30",
      "--max-time",
      "1200",
      "--speed-limit",
      "1024",
      "--speed-time",
      "60",
      "-C",
      "-",
      "-o",
      partial,
    ];
    if (proxy) args.push("-x", proxy);
    args.push(url);
    let result;
    try {
      result = await runCurl(args);
    } catch (error) {
      throw new Error(`无法运行 curl：${error instanceof Error ? error.message : error}`);
    }
    if (result.code === 0) {
      await rename(partial, destination);
      await chmod(destination, 0o644);
      return;
    }
    lastError = result.stderr.trim() || `curl exit ${result.code}`;
    if (result.code === 33 || result.code === 36) {
      // Range not satisfied / resume failed: start this file from scratch.
      await rm(partial, { force: true });
    }
    if (attempt < DOWNLOAD_ATTEMPTS) await sleep(2000 * attempt);
  }
  try {
    await rm(partial, { force: true }).catch(() => {});
  } catch {
    /* ignore */
  }
  throw new Error(`下载失败 ${url}：${lastError}`);
}

async function sha256File(path) {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function verifyChecksums(directory) {
  const sumsPath = join(directory, "SHA256SUMS.txt");
  if (!(await pathExists(sumsPath))) return;
  const lines = (await readFile(sumsPath, "utf8")).split(/\r?\n/);
  for (const line of lines) {
    const match = /^([0-9a-f]{64})\s+dist\/(.+)$/i.exec(line.trim());
    if (!match) continue;
    const filename = match[2];
    const filePath = join(directory, filename);
    if (!(await pathExists(filePath))) {
      throw new Error(`SHA256SUMS.txt 里的文件不存在：${filename}`);
    }
    const actual = await sha256File(filePath);
    if (actual.toLowerCase() !== match[1].toLowerCase()) {
      throw new Error(`校验不匹配：${filename}`);
    }
  }
}

async function manifestVersion(directory, manifestName) {
  const content = await readFile(join(directory, manifestName), "utf8");
  const match = /^version:\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(content);
  return match ? match[1].trim() : null;
}

function hasReleaseAssets(release) {
  const names = new Set((release.assets || []).map((asset) => asset.name));
  const version = parseVersion(release.tag_name);
  const channel = version?.pre?.[0] || "latest";
  const hasWindowsManifest = names.has("latest.yml") || names.has(`${channel}.yml`);
  const hasLinuxManifest = names.has("latest-linux.yml") || names.has(`${channel}-linux.yml`);
  return (
    hasWindowsManifest &&
    hasLinuxManifest &&
    names.has("SHA256SUMS.txt") &&
    [...names].some((name) => name.endsWith(".exe")) &&
    [...names].some((name) => name.endsWith(".AppImage"))
  );
}

/** electron-builder writes `beta.yml` / `beta-linux.yml` for prerelease versions. */
export async function normalizeManifests(directory, tag) {
  const version = parseVersion(tag);
  const channel = version?.pre?.[0] || "latest";
  const pairs = [
    ["latest.yml", `${channel}.yml`],
    ["latest-linux.yml", `${channel}-linux.yml`],
  ];
  for (const [canonical, channelName] of pairs) {
    if (await pathExists(join(directory, canonical))) continue;
    if (channelName === canonical) continue;
    if (await pathExists(join(directory, channelName))) {
      await copyFile(join(directory, channelName), join(directory, canonical));
    }
  }
  return pairs.map(([canonical]) => canonical);
}

async function ensureRelease(release, releasesDir) {
  const tag = releaseDirectoryName(release.tag_name);
  const targetDir = join(releasesDir, tag);
  if (await pathExists(join(targetDir, "SHA256SUMS.txt"))) {
    await normalizeManifests(targetDir, tag);
    await verifyChecksums(targetDir);
    return targetDir;
  }
  if (!hasReleaseAssets(release)) {
    throw new Error(`Release ${tag} 的构建产物不完整`);
  }
  const stagingDir = join(releasesDir, `.${tag}.staging-${process.pid}`);
  await rm(stagingDir, { recursive: true, force: true });
  await mkdir(stagingDir, { recursive: true, mode: 0o755 });
  try {
    const assets = (release.assets || []).filter(
      (asset) => asset && asset.name && asset.browser_download_url,
    );
    for (const asset of assets) {
      if (!/^[A-Za-z0-9._+-]+$/.test(String(asset.name))) {
        throw new Error(`不支持的资源文件名：${asset.name}`);
      }
    }
    await mapLimit(assets, DOWNLOAD_CONCURRENCY, (asset) =>
      downloadFile(asset.browser_download_url, join(stagingDir, String(asset.name))),
    );
    await verifyChecksums(stagingDir);
    const version = String(release.tag_name).replace(/^v/, "");
    const manifestNames = await normalizeManifests(stagingDir, tag);
    for (const manifestName of manifestNames) {
      if (!(await pathExists(join(stagingDir, manifestName)))) {
        throw new Error(`${tag} 缺少更新清单 ${manifestName}`);
      }
      const versionInManifest = await manifestVersion(stagingDir, manifestName);
      if (versionInManifest && versionInManifest !== version) {
        throw new Error(`${tag} 的 ${manifestName} 版本不匹配：${versionInManifest}`);
      }
    }
    await chmod(stagingDir, 0o755);
    await rm(targetDir, { recursive: true, force: true });
    await rename(stagingDir, targetDir);
    return targetDir;
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function switchSymlink(linkPath, targetDir) {
  const tempLink = `${linkPath}.tmp-${process.pid}`;
  await rm(tempLink, { force: true });
  await symlink(targetDir, tempLink);
  await rename(tempLink, linkPath);
}

function parseManifestFiles(content) {
  const files = [];
  for (const match of content.matchAll(/^\s*-\s+url:\s*["']?([^"'\r\n]+)["']?\s*$/gm)) {
    files.push(match[1].trim());
  }
  return files;
}

async function renderIndex(linksDir, releasesDir, channels) {
  const sections = [];
  for (const [channel, label] of [
    ["stable", "稳定版"],
    ["beta", "预发布（beta）"],
    ["latest", "最新版本"],
  ]) {
    const release = channels[channel];
    if (!release) continue;
    const tag = releaseDirectoryName(release.tag_name);
    const directory = join(releasesDir, tag);
    if (!(await pathExists(directory))) continue;
    const files = await readdir(directory).catch(() => []);
    const items = [];
    for (const manifestName of ["latest.yml", "latest-linux.yml"]) {
      if (!files.includes(manifestName)) continue;
      const content = await readFile(join(directory, manifestName), "utf8");
      const manifestFiles = parseManifestFiles(content);
      for (const file of manifestFiles) {
        if (file.endsWith(".exe")) {
          items.push({ label: "Windows 安装包（x64）", file });
        } else if (file.endsWith(".AppImage")) {
          items.push({ label: "Linux AppImage（x64）", file });
        }
      }
    }
    for (const file of files) {
      if (file.endsWith(".deb")) {
        items.push({ label: "Linux .deb 安装包（x64）", file });
      }
    }
    if (items.length === 0) continue;
    const seen = new Set();
    const links = items
      .filter((item) => {
        if (seen.has(item.file)) return false;
        seen.add(item.file);
        return true;
      })
      .map(
        (item) =>
          `<li><a href="${escapeHtml(`/dl/acp-remote/${channel}/${item.file}`)}">${escapeHtml(item.label)}</a> <code>${escapeHtml(item.file)}</code></li>`,
      )
      .join("\n");
    sections.push(
      `<section><h2>${escapeHtml(label)} <small>${escapeHtml(release.tag_name)}</small></h2><ul>${links}</ul><p><a href="/dl/acp-remote/${channel}/SHA256SUMS.txt">SHA256SUMS.txt</a></p></section>`,
    );
  }
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ACP Remote 下载</title>
<style>body{font:14px/1.6 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#171717}h2{font-size:16px;margin:24px 0 8px}h2 small{font-weight:400;color:#666;font-size:12px}ul{padding-left:20px}li{margin:4px 0}code{color:#666;font-size:12px}</style>
</head><body>
<h1>ACP Remote 下载</h1>
<p>应用内更新使用同一站点的 <code>stable/latest*.yml</code> 与 <code>beta/latest*.yml</code> 清单。</p>
${sections.join("\n") || "<p>暂无可用版本。</p>"}
</body></html>
`;
  await writeFile(join(linksDir, "index.html"), html, { mode: 0o644 });
}

export async function syncReleases({
  releasesDir = DEFAULT_RELEASES_DIR,
  linksDir = DEFAULT_LINKS_DIR,
  stateFile = DEFAULT_STATE_FILE,
  apiUrl = RELEASES_API,
  log = console,
} = {}) {
  await mkdir(releasesDir, { recursive: true, mode: 0o755 });
  await mkdir(linksDir, { recursive: true, mode: 0o755 });
  await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });

  let state = {};
  try {
    state = JSON.parse(await readFile(stateFile, "utf8"));
  } catch {
    state = {};
  }
  const headers = { Accept: "application/vnd.github+json", "User-Agent": USER_AGENT };
  if (state.etag) headers["If-None-Match"] = state.etag;
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  const response = await fetchWithRetry(apiUrl, { headers });
  if (response.status === 304) {
    log.log("[downloads] releases unchanged (304)");
    return { changed: false };
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`GitHub Releases API 返回 HTTP ${response.status} ${body.slice(0, 200)}`);
  }
  const releases = await response.json();
  const selected = selectChannels(releases);
  const channels = {
    stable: selected.stable,
    beta: selected.beta,
    latest: selected.beta,
  };
  const synced = new Set();
  for (const [channel, release] of Object.entries(channels)) {
    if (!release) {
      log.log(`[downloads] no ${channel} release yet`);
      continue;
    }
    const tag = releaseDirectoryName(release.tag_name);
    let directory = join(releasesDir, tag);
    if (!synced.has(tag)) {
      log.log(`[downloads] syncing ${tag}`);
      directory = await ensureRelease(release, releasesDir);
      synced.add(tag);
    }
    await switchSymlink(join(linksDir, channel), directory);
    log.log(`[downloads] ${channel} -> ${tag}`);
  }
  await renderIndex(linksDir, releasesDir, channels);
  const etag = response.headers.get("etag");
  await writeFile(
    stateFile,
    JSON.stringify({ etag, checkedAt: new Date().toISOString(), channels: Object.fromEntries(Object.entries(channels).map(([name, release]) => [name, release?.tag_name || null])) }, null, 2),
    { mode: 0o600 },
  );
  return { changed: true, channels };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncReleases().catch((error) => {
    console.error("[downloads] sync failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
