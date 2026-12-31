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
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UPDATE_REPO = "Hifive55555/acp-remote";
export const RELEASES_API = `https://api.github.com/repos/${UPDATE_REPO}/releases?per_page=30`;

const REPOSITORY_URL = `https://github.com/${UPDATE_REPO}`;
const RELEASES_PAGE_URL = `${REPOSITORY_URL}/releases`;
const SITE_URL = "https://api.hi55555.cn/dl/acp-remote/";
const RELEASE_KEYRING_PATH = "/dl/acp-remote/apt/acp-remote-archive-keyring.asc";
const RELEASE_KEY_FINGERPRINT = "4726 C98F 6EBD C4BF 3611 75EA 1ABA 6E42 C6EF FF46";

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
    // `dist/` is the historical format (sha256sum ran in the repository root);
    // newer manifests use bare file names. Both are accepted.
    const match = /^([0-9a-f]{64})\s+(?:dist\/)?([^/\\]+)$/i.exec(line.trim());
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

function extractTarGz(archive, destination) {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-xzf", archive, "-C", destination, "--no-same-owner"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`tar exit ${code}: ${stderr.trim()}`));
    });
  });
}

/**
 * Extract signed `acp-remote-apt-<suite>.tar.gz` assets next to the other
 * release files. The extracted `apt/<suite>` directory is a self-contained
 * APT repository (dists/<suite>/... and pool/...).
 */
async function extractAptRepositories(directory) {
  for (const suite of ["stable", "beta"]) {
    const archive = join(directory, `acp-remote-apt-${suite}.tar.gz`);
    if (!(await pathExists(archive))) continue;
    const destination = join(directory, "apt", suite);
    if (await pathExists(join(destination, "dists", suite, "InRelease"))) continue;
    const temporary = `${destination}.tmp-${process.pid}`;
    await rm(temporary, { recursive: true, force: true });
    await mkdir(temporary, { recursive: true, mode: 0o755 });
    try {
      await extractTarGz(archive, temporary);
      if (!(await pathExists(join(temporary, "dists", suite, "InRelease")))) {
        throw new Error(`缺少 dists/${suite}/InRelease`);
      }
      await rm(destination, { recursive: true, force: true });
      await mkdir(dirname(destination), { recursive: true, mode: 0o755 });
      await rename(temporary, destination);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
      throw new Error(
        `解压 ${archive} 失败：${error instanceof Error ? error.message : String(error)}`,
      );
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

async function releaseChecksumsMatch(release, directory) {
  // Rebuilding an existing release tag replaces its assets in place. GitHub
  // exposes a SHA-256 digest for each asset, so compare the published
  // SHA256SUMS.txt with the cached copy before trusting an existing directory.
  // Older API responses and local fixtures may omit the digest; preserve the
  // historical immutable-directory behavior in that case.
  const asset = (release.assets || []).find((item) => item?.name === "SHA256SUMS.txt");
  const match = /^sha256:([0-9a-f]{64})$/i.exec(String(asset?.digest || ""));
  if (!match) return true;
  const actual = await sha256File(join(directory, "SHA256SUMS.txt"));
  return actual.toLowerCase() === match[1].toLowerCase();
}

async function ensureRelease(release, releasesDir) {
  const tag = releaseDirectoryName(release.tag_name);
  const targetDir = join(releasesDir, tag);
  if (await pathExists(join(targetDir, "SHA256SUMS.txt"))) {
    if (await releaseChecksumsMatch(release, targetDir)) {
      await normalizeManifests(targetDir, tag);
      await verifyChecksums(targetDir);
      await extractAptRepositories(targetDir);
      return targetDir;
    }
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
    await extractAptRepositories(stagingDir);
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
  // A rebuilt tag updates the directory in place. Keep the existing link,
  // especially on Windows where renaming over a directory link can fail.
  try {
    if (await readlink(linkPath) === targetDir) return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const tempLink = `${linkPath}.tmp-${process.pid}`;
  await rm(tempLink, { force: true });
  await symlink(targetDir, tempLink);
  await rename(tempLink, linkPath);
}

/**
 * Expose the per-suite APT repositories and the archive keyring under
 * `/dl/acp-remote/apt/`. The keyring is copied from the newest release that
 * carries one; the suite symlinks follow the stable/beta channel selection.
 */
async function updateAptLinks(linksDir, releasesDir, channels, log) {
  const aptLinksDir = join(linksDir, "apt");
  await mkdir(aptLinksDir, { recursive: true, mode: 0o755 });
  for (const channel of ["stable", "beta"]) {
    const release = channels[channel];
    if (!release) continue;
    const tag = releaseDirectoryName(release.tag_name);
    const target = join(releasesDir, tag, "apt", channel);
    const linkPath = join(aptLinksDir, channel);
    if (await pathExists(target)) {
      await switchSymlink(linkPath, target);
      log.log(`[downloads] apt/${channel} -> ${tag}`);
    } else {
      await rm(linkPath, { force: true });
    }
  }
  for (const release of [channels.beta, channels.stable]) {
    if (!release) continue;
    const tag = releaseDirectoryName(release.tag_name);
    const source = join(releasesDir, tag, "acp-remote-archive-keyring.asc");
    if (!(await pathExists(source))) continue;
    const destination = join(aptLinksDir, "acp-remote-archive-keyring.asc");
    const temp = `${destination}.tmp-${process.pid}`;
    await copyFile(source, temp);
    await chmod(temp, 0o644);
    await rename(temp, destination);
    break;
  }
}

const PAGE_TITLE = "下载 ACP Remote — 远程 Harness 工作台";
const PAGE_DESCRIPTION =
  "ACP Remote 是一个远程 Harness 工作台：通过 SSH 将桌面客户端连接到你的服务器，工作区文件留在本机，Harness 在远端运行。下载 Windows、Linux 与 Android 安装包。";

const ICON_PATHS = {
  windows:
    '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/>',
  appimage:
    '<path d="M12 3 4.5 7.2v9.6L12 21l7.5-4.2V7.2L12 3Z"/><path d="M4.5 7.2 12 11.4l7.5-4.2M12 11.4V21"/>',
  deb: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  link:
    '<path d="M10.5 13.5a4.5 4.5 0 0 0 6.4 0l2.1-2.1a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M13.5 10.5a4.5 4.5 0 0 0-6.4 0l-2.1 2.1a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>',
  layers:
    '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/><path d="m3 18 9 5 9-5"/>',
  shield:
    '<path d="M12 3 5 6v6c0 4.4 2.9 7.7 7 9 4.1-1.3 7-4.6 7-9V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>',
  laptop: '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 19h20"/>',
  server:
    '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.5h.01M8 16.5h.01M12 7.5h4M12 16.5h4"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  external:
    '<path d="M14 4h6v6M20 4 11 13M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
};

/**
 * Release artifacts we can describe on the download page. The release
 * directory is the source of truth; extension matching keeps the page in step
 * with whatever the packaging jobs upload.
 */
const DOWNLOAD_PLATFORMS = [
  {
    id: "android",
    os: "android",
    pattern: /\.apk$/i,
    icon: "file",
    title: "Android APK",
    meta: "Android 8+ · ARM64 / x86_64",
    description: "安装后可通过共享网关连接电脑上的会话。",
  },
  {
    id: "windows",
    os: "windows",
    pattern: /\.exe$/i,
    icon: "windows",
    title: "Windows 安装包",
    meta: "x64 · NSIS 安装包",
    description: "推荐大多数用户使用，双击即可安装。",
  },
  {
    id: "appimage",
    os: "linux",
    pattern: /\.AppImage$/i,
    icon: "appimage",
    title: "Linux AppImage",
    meta: "x64 · 免安装",
    description: "下载后添加可执行权限即可运行。",
  },
  {
    id: "deb",
    os: "linux",
    pattern: /\.deb$/i,
    icon: "deb",
    title: "Linux .deb",
    meta: "x64 · Debian / Ubuntu",
    description: "通过 apt 安装，接入系统包管理。",
  },
];

const CHANNEL_SPECS = [
  { channel: "stable", label: "正式版", badge: "Stable", description: "稳定通道，适合日常使用。" },
  { channel: "beta", label: "预发布", badge: "Beta", description: "包含最新改动，版本可能不稳定。" },
];

function icon(name, className = "") {
  return `<svg${className ? ` class="${className}"` : ""} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ""}</svg>`;
}

function brandMarkSvg() {
  return '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="m8.5 9.5 7 6.5-7 6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M17.5 22.5h6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/><circle cx="25" cy="8.5" r="2.4" fill="#4CD07D"/></svg>';
}

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#101114"/><path d="m17 19 13 13-13 13" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M33 45h15" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/><circle cx="49" cy="17" r="5" fill="#4CD07D"/></svg>';
const FAVICON_URI = `data:image/svg+xml;base64,${Buffer.from(FAVICON_SVG).toString("base64")}`;

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const decimals = exponent === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[exponent]}`;
}

function formatReleaseDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function manifestReleaseDate(content) {
  const match = /^releaseDate:\s*["']?([^"'\r\n]+)["']?\s*$/m.exec(content);
  return match ? match[1].trim() : null;
}

function detectChecksumLayout(content) {
  for (const line of content.split(/\r?\n/)) {
    const match = /^[0-9a-f]{64}\s+(\S+)\s*$/i.exec(line.trim());
    if (match) return match[1].startsWith("dist/") ? "dist" : "bare";
  }
  return null;
}

const PAGE_STYLES = `
:root {
  color-scheme: light;
  --canvas: #f5f5f2;
  --surface: #ffffff;
  --ink: #0d0f12;
  --ink-soft: #1b1e24;
  --muted: #565c66;
  --faint: #6b717b;
  --line: #e3e4df;
  --line-strong: #ced1cb;
  --ok: #2aa86a;
  --ok-bright: #4cd07d;
  --container: 1120px;
  --font-sans: "Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  --font-mono: "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  --shadow-sm: 0 1px 2px rgba(13, 15, 18, 0.05);
  --shadow-md: 0 22px 50px -28px rgba(13, 15, 18, 0.32);
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  -webkit-text-size-adjust: 100%;
  scroll-behavior: smooth;
  scroll-padding-top: 84px;
}

body {
  margin: 0;
  background: var(--canvas);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: 16px;
  line-height: 1.7;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

h1,
h2,
h3,
h4,
p {
  margin-top: 0;
}

a {
  color: inherit;
  text-decoration: none;
}

button {
  font: inherit;
}

svg {
  display: block;
}

::selection {
  background: var(--ink);
  color: #fff;
}

:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 3px;
}

.skip-link {
  position: absolute;
  top: -60px;
  left: 16px;
  z-index: 100;
  padding: 8px 14px;
  border-radius: 8px;
  background: var(--ink);
  color: #fff;
  font-size: 13px;
}

.skip-link:focus {
  top: 12px;
}

.container {
  width: 100%;
  max-width: var(--container);
  margin: 0 auto;
  padding: 0 24px;
}

.mono {
  font-family: var(--font-mono);
}

.site-header {
  position: sticky;
  top: 0;
  z-index: 50;
  border-bottom: 1px solid rgba(13, 15, 18, 0.07);
  background: rgba(255, 255, 255, 0.84);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
  backdrop-filter: blur(16px) saturate(150%);
}

.header-inner {
  display: flex;
  align-items: center;
  gap: 26px;
  height: 68px;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--ink);
}

.brand-mark {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--ink);
  color: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
}

.brand-mark svg {
  width: 18px;
  height: 18px;
}

.brand-name {
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.nav {
  display: flex;
  align-items: center;
  gap: 24px;
  margin-left: 6px;
}

.nav a {
  color: var(--muted);
  font-size: 13.5px;
  transition: color 0.15s ease;
}

.nav a:hover {
  color: var(--ink);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-left: auto;
}

.version-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.75);
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: nowrap;
  transition: border-color 0.15s ease, color 0.15s ease;
}

.version-chip:hover {
  border-color: var(--line-strong);
  color: var(--ink);
}

.chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 3px rgba(42, 168, 106, 0.14);
}

.header-link {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fff;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.header-link svg {
  width: 14px;
  height: 14px;
}

.header-link:hover {
  border-color: var(--line-strong);
  background: #fafaf8;
}

.hero {
  position: relative;
  overflow: hidden;
  padding: clamp(56px, 7.5vw, 96px) 0 0;
  background: var(--canvas);
}

.hero::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(to right, rgba(13, 15, 18, 0.055) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(13, 15, 18, 0.055) 1px, transparent 1px);
  background-size: 56px 56px;
  -webkit-mask-image: radial-gradient(ellipse 85% 75% at 58% 18%, #000 25%, transparent 75%);
  mask-image: radial-gradient(ellipse 85% 75% at 58% 18%, #000 25%, transparent 75%);
  pointer-events: none;
}

.hero::after {
  content: "";
  position: absolute;
  top: -220px;
  right: -180px;
  width: 640px;
  height: 640px;
  background: radial-gradient(circle, rgba(76, 208, 125, 0.09), transparent 65%);
  pointer-events: none;
}

.hero > .container {
  position: relative;
  z-index: 1;
}

.hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) minmax(0, 0.94fr);
  gap: clamp(36px, 6vw, 76px);
  align-items: center;
}

.hero-copy {
  min-width: 0;
}

.eyebrow {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0 0 16px;
  color: var(--faint);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.17em;
  line-height: 1.5;
  text-transform: uppercase;
}

.eyebrow-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok);
  box-shadow: 0 0 0 3px rgba(42, 168, 106, 0.14);
}

h1 {
  margin: 0;
  font-size: clamp(2rem, 1.35rem + 2.5vw, 3.05rem);
  font-weight: 650;
  letter-spacing: -0.035em;
  line-height: 1.2;
}

.lead {
  max-width: 48ch;
  margin: 22px 0 0;
  color: var(--muted);
  font-size: clamp(1rem, 0.96rem + 0.18vw, 1.075rem);
  line-height: 1.85;
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 30px;
}

.hero-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-top: 22px;
  color: var(--faint);
  font-size: 12px;
}

.hero-meta .mono {
  color: var(--muted);
  font-size: 11px;
}

.hero-visual {
  position: relative;
  min-width: 0;
}

.session-card {
  position: relative;
  overflow: hidden;
  padding: 22px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 22px;
  background: radial-gradient(120% 100% at 85% 0%, #272b34 0%, #15171c 46%, #0c0d10 100%);
  box-shadow:
    0 36px 70px -40px rgba(9, 10, 13, 0.5),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
  color: #f4f5f7;
}

.session-card::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.035) 1px, transparent 1px);
  background-size: 32px 32px;
  -webkit-mask-image: linear-gradient(to bottom, #000, transparent 78%);
  mask-image: linear-gradient(to bottom, #000, transparent 78%);
  pointer-events: none;
}

.session-card > * {
  position: relative;
  z-index: 1;
}

.session-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}

.visual-label {
  color: #8b929d;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
}

.online-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 9px;
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.035);
  color: #bdc3cc;
  font-size: 10.5px;
  white-space: nowrap;
}

.online-pill i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ok-bright);
  box-shadow: 0 0 0 3px rgba(76, 208, 125, 0.16);
}

.node {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 14px;
  border: 1px solid rgba(255, 255, 255, 0.085);
  border-radius: 13px;
  background: rgba(255, 255, 255, 0.045);
}

.node-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.07);
  color: #dfe3e9;
}

.node-icon svg {
  width: 18px;
  height: 18px;
}

.node-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.node-title {
  color: #f1f3f6;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.45;
}

.node-sub {
  color: #9097a2;
  font-size: 11px;
  line-height: 1.5;
}

.node-tag {
  flex: none;
  margin-left: auto;
  padding: 3px 7px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  color: #858c97;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.07em;
}

.connector {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding-left: 31px;
}

.connector-line {
  width: 1px;
  height: 100%;
  background: repeating-linear-gradient(to bottom, rgba(255, 255, 255, 0.24) 0 4px, transparent 4px 8px);
}

.connector-label {
  padding: 2px 8px;
  border: 1px solid rgba(255, 255, 255, 0.085);
  border-radius: 999px;
  background: #121419;
  color: #8d94a0;
  font-size: 10px;
  line-height: 1.5;
}

.visual-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  padding-top: 15px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: #8d94a0;
  font-size: 10.5px;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}

.chips span {
  padding: 3px 8px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  color: #b9bfc8;
  font-size: 9.5px;
}

.trust-bar {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  margin: clamp(46px, 6vw, 68px) 0 0;
  padding: 0;
  border-top: 1px solid var(--line);
  list-style: none;
}

.trust-bar li {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 16px 20px;
  border-left: 1px solid var(--line);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.trust-bar li:first-child {
  padding-left: 0;
  border-left: 0;
}

.trust-bar li:last-child {
  padding-right: 0;
}

.trust-bar svg {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--ink);
}

.badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: #fff;
  color: var(--muted);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1;
  text-transform: uppercase;
}

.badge-stable {
  border-color: #cfe8db;
  background: #eef8f2;
  color: #176a45;
}

.badge-beta {
  border-color: #dcdfd9;
  background: #f2f3f0;
  color: #4b5159;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  height: 46px;
  padding: 0 20px;
  border: 1px solid transparent;
  border-radius: 11px;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.005em;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background 0.16s ease,
    border-color 0.16s ease,
    box-shadow 0.16s ease,
    transform 0.16s ease;
}

.btn svg {
  width: 17px;
  height: 17px;
}

.btn-primary {
  background: var(--ink);
  color: #fff;
  box-shadow: 0 12px 26px -14px rgba(13, 15, 18, 0.65);
}

.btn-primary:hover {
  background: #1c1f25;
  transform: translateY(-1px);
}

.btn-secondary {
  border-color: var(--line-strong);
  background: #fff;
  color: var(--ink);
}

.btn-secondary:hover {
  border-color: #b5b8b2;
  background: #fbfbf9;
  transform: translateY(-1px);
}

.btn-download {
  height: 38px;
  padding: 0 14px;
  border-radius: 9px;
  background: var(--ink);
  color: #fff;
  font-size: 12.5px;
}

.btn-download:hover {
  background: #1c1f25;
}

.btn-download svg {
  width: 14px;
  height: 14px;
}

.section {
  position: relative;
  padding: clamp(64px, 8vw, 104px) 0;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 22px 32px;
  margin-bottom: clamp(28px, 4vw, 40px);
}

.section-head-copy {
  min-width: 0;
  max-width: 680px;
}

h2 {
  margin: 0;
  font-size: clamp(1.65rem, 1.3rem + 1.25vw, 2.2rem);
  font-weight: 650;
  letter-spacing: -0.03em;
  line-height: 1.28;
}

.section-desc {
  max-width: 62ch;
  margin: 14px 0 0;
  color: var(--muted);
  font-size: 14.5px;
  line-height: 1.85;
}

.channel-hint {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 12px 0 0;
  color: var(--faint);
  font-size: 12px;
  line-height: 1.6;
}

.channel-hint svg {
  flex: none;
  width: 14px;
  height: 14px;
}

.download {
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}

.channel-tabs {
  display: inline-flex;
  flex: none;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #f3f3f0;
}

.channel-tabs[hidden] {
  display: none;
}

.channel-tab {
  appearance: none;
  padding: 8px 15px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.channel-tab:hover {
  color: var(--ink);
}

.channel-tab[aria-selected="true"] {
  background: #fff;
  color: var(--ink);
  box-shadow: 0 1px 3px rgba(13, 15, 18, 0.14);
}

.channel-panel {
  padding: clamp(18px, 2.6vw, 28px);
  border: 1px solid var(--line);
  border-radius: 22px;
  background: #fbfbf9;
  box-shadow: var(--shadow-sm);
}

.channel-panel + .channel-panel {
  margin-top: 26px;
}

.channel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px 28px;
  margin-bottom: 22px;
}

.channel-intro h3 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
  margin: 0;
  font-size: 1.05rem;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.4;
}

.channel-intro p {
  margin: 7px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.channel-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  color: var(--faint);
  font-size: 11.5px;
}

.channel-meta .mono {
  color: var(--muted);
  font-size: 10.5px;
}

.channel-meta a {
  color: var(--muted);
  text-decoration: underline;
  text-decoration-color: var(--line-strong);
  text-underline-offset: 3px;
}

.channel-meta a:hover {
  color: var(--ink);
}

.meta-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--line-strong);
}

.platform-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.platform-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: #fff;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
}

.platform-card:hover {
  border-color: var(--line-strong);
  box-shadow: var(--shadow-md);
  transform: translateY(-2px);
}

.platform-card.is-compatible {
  border-color: rgba(13, 15, 18, 0.26);
  box-shadow: 0 0 0 1px rgba(13, 15, 18, 0.07), var(--shadow-sm);
}

.platform-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.platform-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: #f3f3f0;
  color: var(--ink);
}

.platform-icon svg {
  width: 20px;
  height: 20px;
}

.platform-title-wrap {
  min-width: 0;
}

.platform-title-wrap h4 {
  margin: 1px 0 0;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.4;
}

.platform-meta {
  margin: 3px 0 0;
  color: var(--faint);
  font-size: 11px;
  line-height: 1.5;
}

.platform-desc {
  margin: 14px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.65;
}

.asset {
  margin: 14px 0 0;
  padding: 9px 11px;
  border: 1px solid #ebebe7;
  border-radius: 9px;
  background: #f7f7f4;
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.platform-foot {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  margin-top: auto;
  padding-top: 18px;
}

.platform-info {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
}

.device-badge {
  display: none;
  align-items: center;
  gap: 4px;
  color: #176a45;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1;
}

.device-badge svg {
  width: 11px;
  height: 11px;
}

.platform-card.is-compatible .device-badge {
  display: inline-flex;
}

.file-size {
  color: var(--faint);
  font-size: 11px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.download-notes {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 18px 0 0;
}

.download-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  color: var(--faint);
  font-size: 11.5px;
  line-height: 1.75;
}

.download-note svg {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 2px;
}

.download-note a {
  color: var(--muted);
  text-decoration: underline;
  text-decoration-color: var(--line-strong);
  text-underline-offset: 3px;
}

.download-note a:hover {
  color: var(--ink);
}

.apt-block {
  margin-top: 22px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: #fbfbf9;
}

.apt-block summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
  list-style: none;
  cursor: pointer;
}

.apt-block summary::-webkit-details-marker {
  display: none;
}

.apt-summary {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.apt-summary > svg {
  flex: none;
  width: 17px;
  height: 17px;
  color: var(--muted);
}

.apt-summary small {
  display: inline-block;
  margin-left: 7px;
  color: var(--faint);
  font-size: 10.5px;
  font-weight: 400;
  letter-spacing: 0;
}

.apt-chevron {
  flex: none;
  width: 16px !important;
  height: 16px !important;
  color: var(--faint);
  transition: transform 0.18s ease;
}

.apt-block[open] .apt-chevron {
  transform: rotate(180deg);
}

.apt-body {
  padding: 0 20px 20px;
}

.apt-body > p {
  margin: 16px 0 0;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.7;
}

.apt-body .code-card {
  margin-top: 10px;
  border-radius: 12px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 52px 20px;
  border: 1px dashed var(--line-strong);
  border-radius: 18px;
  background: #fbfbf9;
  text-align: center;
}

.empty-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #fff;
  color: var(--muted);
}

.empty-icon svg {
  width: 19px;
  height: 19px;
}

.empty-state h3 {
  margin: 0 0 7px;
  font-size: 14px;
  font-weight: 650;
}

.empty-state p {
  max-width: 46ch;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}

.empty-state a {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.features {
  position: relative;
  overflow: hidden;
  background: #0c0d10;
  color: #f4f5f7;
}

.features::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.035) 1px, transparent 1px);
  background-size: 64px 64px;
  -webkit-mask-image: radial-gradient(ellipse 70% 85% at 30% 15%, #000 20%, transparent 75%);
  mask-image: radial-gradient(ellipse 70% 85% at 30% 15%, #000 20%, transparent 75%);
  pointer-events: none;
}

.features::after {
  content: "";
  position: absolute;
  top: -180px;
  right: -160px;
  width: 560px;
  height: 560px;
  background: radial-gradient(circle, rgba(76, 208, 125, 0.09), transparent 65%);
  pointer-events: none;
}

.features > .container {
  position: relative;
  z-index: 1;
}

.features .eyebrow {
  color: #8e95a0;
}

.features .eyebrow-dot {
  background: var(--ok-bright);
  box-shadow: 0 0 0 3px rgba(76, 208, 125, 0.14);
}

.features h2 {
  color: #fff;
}

.features .section-head {
  align-items: flex-end;
}

.features .section-desc {
  max-width: 44ch;
  margin: 0;
  color: #9fa6b0;
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: clamp(26px, 4vw, 48px);
  margin-top: clamp(34px, 5vw, 52px);
}

.feature {
  padding-top: 22px;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

.feature-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 18px;
}

.feature-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.04);
  color: #d4d9e0;
}

.feature-icon svg {
  width: 19px;
  height: 19px;
}

.feature-index {
  color: #666d78;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
}

.feature h3 {
  margin: 0 0 10px;
  color: #fff;
  font-size: 1rem;
  font-weight: 600;
  letter-spacing: -0.015em;
  line-height: 1.5;
}

.feature p {
  margin: 0;
  color: #9ea5af;
  font-size: 13px;
  line-height: 1.85;
}

.verify {
  background: var(--surface);
}

.verify-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
  gap: clamp(32px, 6vw, 76px);
  align-items: start;
}

.verify-copy,
.verify-side {
  min-width: 0;
}

.verify-copy .section-desc {
  margin-top: 14px;
}

.fingerprint {
  margin-top: 22px;
  padding: 15px 17px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: #fafaf8;
}

.fingerprint-label {
  display: block;
  margin-bottom: 6px;
  color: var(--faint);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.fingerprint code {
  color: var(--ink);
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.7;
  word-break: break-word;
}

.verify-links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 20px;
}

.link-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fff;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.link-pill:hover {
  border-color: var(--line-strong);
  background: #fafaf8;
  color: var(--ink);
}

.link-pill svg {
  flex: none;
  width: 14px;
  height: 14px;
}

.link-pill .pill-suffix {
  color: var(--faint);
  font-size: 10px;
}

.code-card {
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 18px;
  background: #0d0e11;
  box-shadow: 0 30px 60px -38px rgba(9, 10, 13, 0.55);
  color: #e6e8ec;
}

.code-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.code-card-title {
  color: #8d949f;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.13em;
  text-transform: uppercase;
}

.copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.06);
  color: #c8cdd5;
  font-size: 10.5px;
  line-height: 1.2;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.copy-btn:hover {
  background: rgba(255, 255, 255, 0.11);
  color: #fff;
}

.copy-btn[hidden] {
  display: none;
}

.copy-btn.is-copied {
  border-color: rgba(76, 208, 125, 0.35);
  color: #9ee6bc;
}

.copy-btn svg {
  width: 13px;
  height: 13px;
}

.code-card pre {
  margin: 0;
  padding: 18px;
  overflow-x: auto;
  color: #dfe3e9;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.85;
  tab-size: 2;
}

.code-card .code-note {
  margin: 0;
  padding: 12px 18px 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  color: #8d949f;
  font-size: 11px;
  line-height: 1.75;
}

.code-card.compact pre {
  padding: 14px 16px;
  font-size: 11px;
}

.code-card :focus-visible,
.features :focus-visible,
.site-footer :focus-visible {
  outline-color: #fff;
}

.site-footer {
  background: #0b0c0f;
  color: #b0b6bf;
}

.footer-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 32px;
  align-items: start;
  padding-top: 56px;
  padding-bottom: 32px;
}

.footer-brand .brand {
  color: #fff;
}

.footer-brand .brand-mark {
  background: #f5f5f2;
  color: #0c0d10;
}

.footer-brand p {
  max-width: 40ch;
  margin: 14px 0 0;
  color: #8c939e;
  font-size: 12px;
  line-height: 1.8;
}

.footer-links {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 12px 24px;
  padding-top: 6px;
}

.footer-links a {
  color: #b2b8c1;
  font-size: 12px;
  transition: color 0.15s ease;
}

.footer-links a:hover {
  color: #fff;
}

.footer-bottom {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 24px;
  padding-top: 18px;
  padding-bottom: 28px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: #747b86;
  font-size: 11px;
  line-height: 1.6;
}

@media (max-width: 980px) {
  .hero-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 44px;
  }

  .hero-copy {
    max-width: 640px;
  }

  .hero-visual {
    width: 100%;
    max-width: 620px;
    margin: 0 auto;
  }

  .feature-grid {
    gap: 28px;
  }
}

@media (max-width: 920px) {
  .platform-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .verify-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 32px;
  }

  .features .section-desc {
    margin-top: 12px;
  }
}

@media (max-width: 860px) {
  .nav {
    display: none;
  }

  .feature-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .trust-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .trust-bar li {
    padding: 13px 0;
    border-left: 0;
  }

  .trust-bar li:nth-child(n + 3) {
    border-top: 1px solid var(--line);
  }

  .trust-bar li:nth-child(even) {
    padding-left: 18px;
    border-left: 1px solid var(--line);
  }
}

@media (max-width: 720px) {
  .container {
    padding: 0 18px;
  }

  .header-inner {
    gap: 16px;
  }

  .version-chip {
    display: none;
  }

  .channel-meta .meta-dot {
    display: none;
  }

  .section-head {
    align-items: flex-start;
  }

  .platform-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .footer-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
    padding-top: 44px;
  }

  .footer-links {
    justify-content: flex-start;
  }
}

@media (max-width: 560px) {
  .hero {
    padding-top: 48px;
  }

  .hero-actions .btn {
    flex: 1 1 100%;
  }

  .session-card {
    padding: 18px;
    border-radius: 18px;
  }

  .node-tag {
    display: none;
  }

  .visual-foot {
    align-items: flex-start;
  }

  .chips {
    margin-left: 0;
  }

  .trust-bar {
    grid-template-columns: minmax(0, 1fr);
  }

  .trust-bar li {
    padding-left: 0;
    padding-right: 0;
    border-left: 0;
  }

  .trust-bar li:nth-child(even) {
    padding-left: 0;
    border-left: 0;
  }

  .trust-bar li:nth-child(n + 2) {
    border-top: 1px solid var(--line);
  }

  .channel-tabs {
    width: 100%;
  }

  .channel-tab {
    flex: 1;
  }

  .channel-head {
    align-items: flex-start;
  }

  .code-card pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}

@media (max-width: 380px) {
  h1 {
    font-size: 1.85rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }

  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
  }

  .platform-card:hover,
  .btn:hover {
    transform: none;
  }
}
`;

const PAGE_SCRIPT = `
(function () {
  "use strict";

  document.documentElement.classList.add("js");

  function setActiveChannel(name) {
    var tabs = document.querySelectorAll("[data-channel-tab]");
    var panels = document.querySelectorAll("[data-channel-panel]");
    Array.prototype.forEach.call(tabs, function (tab) {
      var active = tab.getAttribute("data-channel-tab") === name;
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
    });
    Array.prototype.forEach.call(panels, function (panel) {
      panel.hidden = panel.getAttribute("data-channel-panel") !== name;
    });
  }

  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-channel-tab]"));
  if (tabs.length > 1) {
    var tablist = document.querySelector("[data-channel-tabs]");
    if (tablist) tablist.hidden = false;
    tabs.forEach(function (tab, index) {
      tab.addEventListener("click", function () {
        setActiveChannel(tab.getAttribute("data-channel-tab"));
      });
      tab.addEventListener("keydown", function (event) {
        var nextIndex = null;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = tabs.length - 1;
        if (nextIndex === null) return;
        event.preventDefault();
        var next = tabs[nextIndex];
        setActiveChannel(next.getAttribute("data-channel-tab"));
        next.focus();
      });
    });
    setActiveChannel(tabs[0].getAttribute("data-channel-tab"));
  }

  var userAgent = navigator.userAgent || "";
  var os = "";
  if (/Windows NT/i.test(userAgent)) os = "windows";
  else if (/Android/i.test(userAgent)) os = "android";
  else if (!/iPhone|iPad|iPod|CrOS/i.test(userAgent) && /Linux|X11/i.test(userAgent)) os = "linux";
  if (os) {
    Array.prototype.forEach.call(
      document.querySelectorAll('.platform-card[data-os="' + os + '"]'),
      function (card) {
        card.classList.add("is-compatible");
      },
    );
  }

  function legacyCopy(text) {
    return new Promise(function (resolve, reject) {
      var textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      var copied = false;
      try {
        copied = document.execCommand("copy");
      } catch (error) {
        copied = false;
      }
      document.body.removeChild(textarea);
      if (copied) resolve();
      else reject(new Error("copy failed"));
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () {
        return legacyCopy(text);
      });
    }
    return legacyCopy(text);
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-copy-target]"), function (button) {
    button.hidden = false;
    var label = button.querySelector(".copy-label");
    if (!label) return;
    var original = label.textContent || "复制";
    var timer = null;
    button.addEventListener("click", function () {
      var target = document.getElementById(button.getAttribute("data-copy-target"));
      if (!target) return;
      copyText(target.textContent || "")
        .then(function () {
          label.textContent = "已复制";
          button.classList.add("is-copied");
        })
        .catch(function () {
          label.textContent = "复制失败";
        })
        .then(function () {
          window.clearTimeout(timer);
          timer = window.setTimeout(function () {
            label.textContent = original;
            button.classList.remove("is-copied");
          }, 1800);
        });
    });
  });
})();
`;

function copyButton(targetId) {
  return `<button class="copy-btn" type="button" data-copy-target="${escapeHtml(targetId)}" hidden>${icon("copy")}<span class="copy-label">复制</span></button>`;
}

function renderCodeCard(id, title, code, noteHtml = "") {
  return `<div class="code-card">
  <div class="code-card-head">
    <span class="code-card-title">${escapeHtml(title)}</span>
    ${copyButton(id)}
  </div>
  <pre id="${escapeHtml(id)}">${escapeHtml(code)}</pre>
  ${noteHtml ? `<p class="code-note">${noteHtml}</p>` : ""}
</div>`;
}

function renderHeader(primary) {
  const versionChip = primary
    ? `<a class="version-chip" href="#download" aria-label="查看 ${escapeHtml(primary.tag)} 的下载"><span class="chip-dot"></span>${escapeHtml(primary.tag)}</a>`
    : "";
  return `<header class="site-header">
  <div class="container header-inner">
    <a class="brand" href="/dl/acp-remote/" aria-label="ACP Remote 下载首页">
      <span class="brand-mark">${brandMarkSvg()}</span>
      <span class="brand-name">ACP Remote</span>
    </a>
    <nav class="nav" aria-label="主导航">
      <a href="#download">下载</a>
      <a href="#features">特性</a>
      <a href="#verify">校验</a>
    </nav>
    <div class="header-actions">
      ${versionChip}
      <a class="header-link" href="${REPOSITORY_URL}" target="_blank" rel="noopener noreferrer" aria-label="ACP Remote GitHub 仓库（新窗口）">${icon("external")}<span>GitHub</span></a>
    </div>
  </div>
</header>`;
}

function renderHeroVisual() {
  return `<div class="hero-visual" aria-hidden="true">
    <div class="session-card">
      <div class="session-head">
        <span class="visual-label">REMOTE SESSION</span>
        <span class="online-pill"><i></i>SSH 已连接</span>
      </div>
      <div class="node">
        <span class="node-icon">${icon("laptop")}</span>
        <span class="node-copy">
          <span class="node-title">我的电脑 A</span>
          <span class="node-sub">工作区 · 本地文件</span>
        </span>
        <span class="node-tag">LOCAL</span>
      </div>
      <div class="connector">
        <span class="connector-line"></span>
        <span class="connector-label">SSH 加密隧道</span>
      </div>
      <div class="node">
        <span class="node-icon">${icon("server")}</span>
        <span class="node-copy">
          <span class="node-title">服务器 B</span>
          <span class="node-sub">Harness · 远程执行</span>
        </span>
        <span class="node-tag">REMOTE</span>
      </div>
      <div class="visual-foot">
        <span>Harness 由插件提供</span>
        <span class="chips"><span>DSH</span><span>Codex</span><span>Claude</span><span>Antigravity</span></span>
      </div>
    </div>
  </div>`;
}

function renderTrustBar(anySigned) {
  const items = [
    [icon("laptop"), "工作区留在本机"],
    [icon("link"), "SSH 直连自有服务器"],
    [icon("layers"), "Harness 插件化"],
    [icon("shield"), anySigned ? "PGP 签名与 SHA-256 校验" : "SHA-256 校验"],
  ];
  return `<ul class="trust-bar">
  ${items.map(([glyph, text]) => `<li>${glyph}<span>${escapeHtml(text)}</span></li>`).join("\n  ")}
</ul>`;
}

function renderHero(primary, trustBarHtml) {
  const actions = [];
  if (primary) {
    const windows = primary.items.find((item) => item.platform === "windows");
    const linux =
      primary.items.find((item) => item.platform === "appimage") ||
      primary.items.find((item) => item.platform === "deb");
    if (windows) {
      actions.push(
        `<a class="btn btn-primary" href="${escapeHtml(windows.href)}" download="${escapeHtml(windows.file)}">${icon("download")}<span>下载 Windows 版</span></a>`,
      );
    }
    if (linux) {
      actions.push(
        `<a class="btn btn-secondary" href="${escapeHtml(linux.href)}" download="${escapeHtml(linux.file)}">${icon("download")}<span>下载 Linux 版</span></a>`,
      );
    }
  }
  if (actions.length === 0) {
    actions.push(
      `<a class="btn btn-primary" href="${RELEASES_PAGE_URL}">${icon("external")}<span>前往 GitHub Releases</span></a>`,
    );
  }
  const meta = primary
    ? `<div class="hero-meta">
        <span class="mono">${escapeHtml(primary.tag)}</span>
        <span class="badge badge-${primary.channel}">${escapeHtml(primary.badge)}</span>
        ${primary.dateLabel ? `<span>发布于 ${escapeHtml(primary.dateLabel)}</span>` : ""}
      </div>`
    : "";
  return `<section class="hero">
  <div class="container">
    <div class="hero-grid">
      <div class="hero-copy">
        <p class="eyebrow"><span class="eyebrow-dot"></span>REMOTE HARNESS WORKSPACE</p>
        <h1>工作区留在本地，<br>Harness 运行在服务器。</h1>
        <p class="lead">通过 SSH 将桌面客户端连接到你的服务器：工作区文件留在本机，Harness 在远端运行，命令的执行位置可按会话选择。</p>
        <div class="hero-actions">
          ${actions.join("\n          ")}
        </div>
        ${meta}
      </div>
      ${renderHeroVisual()}
    </div>
    ${trustBarHtml}
  </div>
</section>`;
}

function renderPlatformCard(item) {
  const size = item.sizeLabel
    ? `<span class="file-size">${escapeHtml(item.sizeLabel)}</span>`
    : "";
  return `<article class="platform-card" data-os="${escapeHtml(item.os)}">
        <div class="platform-head">
          <span class="platform-icon">${icon(item.icon)}</span>
          <div class="platform-title-wrap">
            <h4>${escapeHtml(item.title)}</h4>
            <p class="platform-meta">${escapeHtml(item.meta)}</p>
          </div>
        </div>
        <p class="platform-desc">${escapeHtml(item.description)}</p>
        <p class="asset" title="${escapeHtml(item.file)}">${escapeHtml(item.file)}</p>
        <div class="platform-foot">
          <div class="platform-info">
            <span class="device-badge">${icon("check")}<span>当前设备</span></span>
            ${size}
          </div>
          <a class="btn btn-download" href="${escapeHtml(item.href)}" download="${escapeHtml(item.file)}" aria-label="下载 ${escapeHtml(item.title)}（${escapeHtml(item.file)}）">${icon("download")}<span>下载</span></a>
        </div>
      </article>`;
}

function renderChannelPanel(entry, tabsEnabled) {
  const panelAttributes = tabsEnabled
    ? ` role="tabpanel" id="channel-${entry.channel}" aria-labelledby="channel-tab-${entry.channel}" data-channel-panel="${entry.channel}"`
    : ` data-channel-panel="${entry.channel}"`;
  const meta = [
    `<span class="mono">${escapeHtml(entry.tag)}</span>`,
    entry.dateLabel
      ? `<span class="meta-dot" aria-hidden="true"></span><span>${escapeHtml(entry.dateLabel)}发布</span>`
      : "",
    entry.checksum
      ? `<span class="meta-dot" aria-hidden="true"></span><a href="${escapeHtml(entry.checksum.url)}" download>SHA256SUMS.txt</a>`
      : "",
  ]
    .filter(Boolean)
    .join("");
  return `<section class="channel-panel"${panelAttributes}>
      <div class="channel-head">
        <div class="channel-intro">
          <h3>${escapeHtml(entry.label)}<span class="badge badge-${entry.channel}">${escapeHtml(entry.badge)}</span></h3>
          <p>${escapeHtml(entry.description)}</p>
        </div>
        <div class="channel-meta">${meta}</div>
      </div>
      <div class="platform-grid">
        ${entry.items.map((item) => renderPlatformCard(item)).join("\n        ")}
      </div>
    </section>`;
}

function renderAptBlock(apt) {
  if (!apt) return "";
  const sourceCommands = apt.channels
    .map((channel) => {
      const label = channel === "stable" ? "正式版（stable）" : "预发布（beta）";
      return `# ${label}
echo "deb [signed-by=/usr/share/keyrings/acp-remote-archive-keyring.gpg] ${SITE_URL}apt/${channel} ${channel} main" \\
  | sudo tee /etc/apt/sources.list.d/acp-remote.list`;
    })
    .join("\n\n");
  const channelChoice =
    apt.channels.length > 1
      ? "stable 与 beta 二选一"
      : `当前可用通道：${apt.channels.join("、")}`;
  const keyCommand = `curl -fsSL ${SITE_URL}apt/acp-remote-archive-keyring.asc \\
  | sudo gpg --dearmor -o /usr/share/keyrings/acp-remote-archive-keyring.gpg`;
  return `<details class="apt-block">
  <summary>
    <span class="apt-summary">${icon("appimage")}<span>通过 APT 源安装<small>Linux · 随系统包管理更新</small></span></span>
    ${icon("chevron", "apt-chevron")}
  </summary>
  <div class="apt-body">
    <p>安装仓库公钥：</p>
    ${renderCodeCard("apt-key", "导入公钥", keyCommand)}
    <p>按通道添加软件源（${escapeHtml(channelChoice)}）：</p>
    ${renderCodeCard("apt-source", "添加软件源", sourceCommands)}
    <p>更新索引并安装：</p>
    ${renderCodeCard("apt-install", "安装", "sudo apt update\nsudo apt install acp-remote")}
  </div>
</details>`;
}

function renderDownloadSection(channelEntries, apt, anyWindows, androidPreview) {
  const tabsEnabled = channelEntries.length > 1;
  const tabsHtml = tabsEnabled
    ? `<div class="channel-tabs" role="tablist" aria-label="版本通道" data-channel-tabs hidden>
        ${channelEntries
          .map(
            (entry, index) =>
              `<button class="channel-tab" type="button" role="tab" id="channel-tab-${entry.channel}" data-channel-tab="${entry.channel}" aria-controls="channel-${entry.channel}" aria-selected="${index === 0 ? "true" : "false"}" tabindex="${index === 0 ? "0" : "-1"}">${escapeHtml(entry.label)}</button>`,
          )
          .join("\n        ")}
      </div>`
    : "";
  const stableMissing =
    channelEntries.length > 0 && !channelEntries.some((entry) => entry.channel === "stable");
  const hint = stableMissing
    ? `<p class="channel-hint">${icon("info")}<span>正式版尚未发布，当前提供预发布版本。</span></p>`
    : "";
  const bodies = channelEntries.length
    ? channelEntries.map((entry) => renderChannelPanel(entry, tabsEnabled)).join("\n    ")
    : `<div class="empty-state">
        <span class="empty-icon">${icon("download")}</span>
        <h3>暂无可用版本</h3>
        <p>发布产物正在同步。请稍后刷新页面，或前往 <a href="${RELEASES_PAGE_URL}" target="_blank" rel="noopener noreferrer">GitHub Releases</a> 查看。</p>
      </div>`;
  const notes = [];
  if (channelEntries.length > 0 && anyWindows) {
    // Windows artifacts are currently not Authenticode-signed. Keep this note
    // in sync with the release pipeline if signing is added later.
    notes.push(
      `<p class="download-note">${icon("info")}<span>Windows 安装包尚未进行代码签名，首次运行时 SmartScreen 可能提示“未知发布者”，选择“仍要运行”即可。</span></p>`,
    );
  }
  if (channelEntries.some((entry) => entry.checksum)) {
    notes.push(
      `<p class="download-note">${icon("shield")}<span>下载后可通过 SHA-256 校验文件核对完整性，方法见 <a href="#verify">安全与校验</a>。</span></p>`,
    );
  }
  return `<section class="section download" id="download">
  <div class="container">
    <header class="section-head">
      <div class="section-head-copy">
        <p class="eyebrow"><span class="eyebrow-dot"></span>DOWNLOAD</p>
        <h2>选择你的平台</h2>
        <p class="section-desc">桌面安装包由 GitHub Releases 镜像提供。Android 预览版可单独下载。</p>
        ${hint}
      </div>
      ${tabsHtml}
    </header>
    <div class="channel-panels">
    ${bodies}
    </div>
    ${androidPreview ? `<div class="platform-grid">${renderPlatformCard(androidPreview)}</div>` : ""}
    ${notes.length ? `<div class="download-notes">${notes.join("\n      ")}</div>` : ""}
    ${renderAptBlock(apt)}
  </div>
</section>`;
}

function renderFeatures() {
  const features = [
    {
      icon: "laptop",
      index: "01",
      title: "工作区由你掌控",
      body: "文件可以留在你的电脑上；需要时由服务器通过 SSH 反向隧道与 SSHFS 按需挂载，不复制、不同步。",
    },
    {
      icon: "link",
      index: "02",
      title: "执行位置按会话选择",
      body: "每个会话都可以单独选择工作区在电脑还是服务器，以及 Harness 命令允许在电脑、服务器或两端执行。",
    },
    {
      icon: "layers",
      index: "03",
      title: "Harness 由插件提供",
      body: "DSH、Codex、Claude、Antigravity 等 Harness 通过插件市场安装，Host 不内置任何具体 Harness。",
    },
  ];
  return `<section class="section features" id="features">
  <div class="container">
    <header class="section-head">
      <div class="section-head-copy">
        <p class="eyebrow"><span class="eyebrow-dot"></span>WHY ACP REMOTE</p>
        <h2>本地与远程，各司其职</h2>
      </div>
      <p class="section-desc">工作区、执行环境与 Harness 彼此解耦，每个会话都能明确选择文件与命令的落点。</p>
    </header>
    <div class="feature-grid">
      ${features
        .map(
          (feature) => `<article class="feature">
        <div class="feature-top">
          <span class="feature-icon">${icon(feature.icon)}</span>
          <span class="feature-index" aria-hidden="true">${feature.index}</span>
        </div>
        <h3>${escapeHtml(feature.title)}</h3>
        <p>${escapeHtml(feature.body)}</p>
      </article>`,
        )
        .join("\n      ")}
    </div>
  </div>
</section>`;
}

function renderVerification(primary, channelEntries, keyringAvailable) {
  const checksumLinks = channelEntries
    .filter((entry) => entry.checksum)
    .map(
      (entry) =>
        `<a class="link-pill" href="${escapeHtml(entry.checksum.url)}" download>${icon("file")}<span>SHA256SUMS.txt</span><span class="pill-suffix">${escapeHtml(entry.label)}</span></a>`,
    )
    .join("");
  const signed = Boolean(primary && primary.checksum && primary.checksum.signed);
  const signedAppImage = Boolean(primary && primary.items.some((item) => item.signed));
  const keyringUrl = signed
    ? keyringAvailable
      ? RELEASE_KEYRING_PATH
      : `${REPOSITORY_URL}/releases/download/${encodeURIComponent(primary.tag)}/acp-remote-archive-keyring.asc`
    : "";
  const keyringLink = signed
    ? `<a class="link-pill" href="${escapeHtml(keyringUrl)}">${icon("lock")}<span>发布公钥</span></a>`
    : "";
  const fallbackLink =
    checksumLinks.length === 0
      ? `<a class="link-pill" href="${RELEASES_PAGE_URL}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>GitHub Releases</span></a>`
      : "";
  const layout = primary && primary.checksum ? primary.checksum.layout : null;
  const commands = [];
  if (signed) {
    commands.push("gpg --import acp-remote-archive-keyring.asc");
    commands.push("gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt");
  }
  if (layout === "bare") {
    commands.push("sha256sum -c SHA256SUMS.txt");
  } else if (layout === "dist" && primary) {
    commands.push(`sha256sum ${primary.items.map((item) => item.file).join(" \\\n  ")}`);
  }
  let note = "";
  if (signed) {
    note = "将 SHA256SUMS.txt、SHA256SUMS.txt.asc 与安装包下载到同一目录后执行。";
    if (layout === "dist") {
      note += "校验文件使用历史格式（路径带 dist/ 前缀），请与文件中的记录逐项比对。";
    }
    if (signedAppImage) note += "AppImage 另附分离签名，可单独验证。";
  } else if (layout === "bare") {
    note = "将 SHA256SUMS.txt 与安装包下载到同一目录后执行。";
  } else if (layout === "dist") {
    note =
      "校验文件使用历史格式（路径带 dist/ 前缀）：计算安装包的 SHA-256，并与 SHA256SUMS.txt 中的记录比对。";
  } else {
    note = "当前通道暂未提供 SHA-256 校验文件，可在 GitHub Releases 中查看。";
  }
  if (commands.length > 0) {
    note += " Windows 可在 PowerShell 中使用 Get-FileHash -Algorithm SHA256 计算。";
  }
  const codeCard =
    commands.length > 0
      ? renderCodeCard("verify-code", "校验命令", commands.join("\n"), escapeHtml(note))
      : `<div class="code-card compact">
        <div class="code-card-head"><span class="code-card-title">校验</span></div>
        <p class="code-note">${escapeHtml(note)}</p>
      </div>`;
  const fingerprint = signed
    ? `<div class="fingerprint">
        <span class="fingerprint-label">发布密钥指纹</span>
        <code>${escapeHtml(RELEASE_KEY_FINGERPRINT)}</code>
      </div>`
    : "";
  const description = signed
    ? "发布清单使用项目发布密钥签名，安装包同时提供 SHA-256 校验。"
    : "下载后对照 SHA-256 校验文件，确认安装包完整且未被修改。";
  return `<section class="section verify" id="verify">
  <div class="container verify-grid">
    <div class="verify-copy">
      <p class="eyebrow"><span class="eyebrow-dot"></span>VERIFY</p>
      <h2>安全与校验</h2>
      <p class="section-desc">${description}</p>
      ${fingerprint}
      <div class="verify-links">${checksumLinks}${keyringLink}${fallbackLink}</div>
    </div>
    <div class="verify-side">${codeCard}</div>
  </div>
</section>`;
}

function renderFooter() {
  const year = new Date().getFullYear();
  return `<footer class="site-footer">
  <div class="container footer-grid">
    <div class="footer-brand">
      <a class="brand" href="/dl/acp-remote/" aria-label="ACP Remote 下载首页">
        <span class="brand-mark">${brandMarkSvg()}</span>
        <span class="brand-name">ACP Remote</span>
      </a>
      <p>工作区留在本地，Harness 运行在服务器。</p>
    </div>
    <nav class="footer-links" aria-label="页脚导航">
      <a href="#download">下载</a>
      <a href="#features">特性</a>
      <a href="#verify">校验</a>
      <a href="${REPOSITORY_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>
      <a href="${RELEASES_PAGE_URL}" target="_blank" rel="noopener noreferrer">版本记录</a>
      <a href="${REPOSITORY_URL}/blob/master/LICENSE" target="_blank" rel="noopener noreferrer">许可证</a>
    </nav>
  </div>
  <div class="container footer-bottom">
    <span>© ${year} ACP Remote by Hifive</span>
    <span>非商业学习许可 1.1 · 禁止商用 · 下载由 GitHub Releases 镜像提供</span>
  </div>
</footer>`;
}

async function readChannelEntry(releasesDir, spec, release) {
  let tag;
  try {
    tag = releaseDirectoryName(release.tag_name);
  } catch {
    return null;
  }
  const directory = join(releasesDir, tag);
  if (!(await pathExists(directory))) return null;
  const names = (await readdir(directory).catch(() => [])).sort();
  const items = [];
  for (const platform of DOWNLOAD_PLATFORMS) {
    for (const file of names) {
      if (!platform.pattern.test(file)) continue;
      let size = 0;
      try {
        size = (await stat(join(directory, file))).size;
      } catch {
        size = 0;
      }
      items.push({
        platform: platform.id,
        os: platform.os,
        icon: platform.icon,
        title: platform.title,
        meta: platform.meta,
        description: platform.description,
        file,
        href: `/dl/acp-remote/${spec.channel}/${file}`,
        size,
        sizeLabel: formatFileSize(size),
        signed: names.includes(`${file}.asc`),
      });
    }
  }
  if (items.length === 0) return null;

  let releaseDate = null;
  for (const manifestName of ["latest.yml", "latest-linux.yml"]) {
    try {
      const date = manifestReleaseDate(await readFile(join(directory, manifestName), "utf8"));
      if (date) {
        releaseDate = date;
        break;
      }
    } catch {
      /* Manifest is optional for the download page. */
    }
  }

  let checksum = null;
  if (names.includes("SHA256SUMS.txt")) {
    try {
      const content = await readFile(join(directory, "SHA256SUMS.txt"), "utf8");
      checksum = {
        url: `/dl/acp-remote/${spec.channel}/SHA256SUMS.txt`,
        layout: detectChecksumLayout(content),
        signed: names.includes("SHA256SUMS.txt.asc"),
      };
    } catch {
      checksum = null;
    }
  }

  return {
    channel: spec.channel,
    label: spec.label,
    badge: spec.badge,
    description: spec.description,
    tag: release.tag_name,
    dateLabel: formatReleaseDate(releaseDate),
    items,
    checksum,
  };
}

async function readAptState(linksDir) {
  const channels = [];
  for (const channel of ["stable", "beta"]) {
    if (await pathExists(join(linksDir, "apt", channel))) channels.push(channel);
  }
  return channels.length > 0 ? { channels } : null;
}

export async function renderIndex(linksDir, releasesDir, channels) {
  const entries = [];
  for (const spec of CHANNEL_SPECS) {
    const release = channels ? channels[spec.channel] : null;
    if (!release) continue;
    const entry = await readChannelEntry(releasesDir, spec, release);
    if (entry) entries.push(entry);
  }
  let channelEntries = entries;
  if (channelEntries.length === 2 && channelEntries[0].tag === channelEntries[1].tag) {
    // beta is merely an alias of the newest stable release in this case.
    channelEntries = [channelEntries[0]];
  }
  const androidDir = join(linksDir, "android");
  const androidSpec = DOWNLOAD_PLATFORMS.find((platform) => platform.id === "android");
  const hasAndroidRelease = channelEntries.some((entry) =>
    entry.items.some((item) => item.platform === "android"),
  );
  const androidFile = hasAndroidRelease
    ? null
    : (await readdir(androidDir).catch(() => []))
        .filter((name) => /\.apk$/i.test(name))
        .sort()
        .at(-1) || null;
  const androidPath = androidFile ? join(androidDir, androidFile) : null;
  const androidStat = androidPath ? await stat(androidPath).catch(() => null) : null;
  const androidPreview = androidStat?.isFile() && androidStat.size > 0
    ? {
        ...androidSpec,
        title: "Android 预览版",
        description: "使用测试签名，通过共享网关连接电脑会话。",
        file: androidFile,
        href: "/dl/acp-remote/android/" + androidFile,
        sizeLabel: formatFileSize(androidStat.size),
      }
    : null;
  const primary =
    channelEntries.find((entry) => entry.channel === "stable") || channelEntries[0] || null;
  const anyWindows = channelEntries.some((entry) =>
    entry.items.some((item) => item.platform === "windows"),
  );
  const primarySigned = Boolean(primary && primary.checksum && primary.checksum.signed);
  const apt = await readAptState(linksDir);
  const keyringAvailable = await pathExists(
    join(linksDir, "apt", "acp-remote-archive-keyring.asc"),
  );

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#f5f5f2">
<title>${PAGE_TITLE}</title>
<meta name="description" content="${escapeHtml(PAGE_DESCRIPTION)}">
<link rel="canonical" href="${SITE_URL}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ACP Remote">
<meta property="og:title" content="${PAGE_TITLE}">
<meta property="og:description" content="${escapeHtml(PAGE_DESCRIPTION)}">
<meta property="og:url" content="${SITE_URL}">
<meta property="og:locale" content="zh_CN">
<meta name="twitter:card" content="summary">
<link rel="icon" href="${FAVICON_URI}">
<style>${PAGE_STYLES}</style>
</head>
<body>
<a class="skip-link" href="#main">跳到主要内容</a>
${renderHeader(primary)}
<main id="main">
${renderHero(primary, renderTrustBar(primarySigned))}
${renderDownloadSection(channelEntries, apt, anyWindows, androidPreview)}
${renderFeatures()}
${renderVerification(primary, channelEntries, keyringAvailable)}
</main>
${renderFooter()}
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
  const indexFile = join(linksDir, "index.html");
  let previous = null;
  try {
    previous = await readFile(indexFile, "utf8");
  } catch {
    previous = null;
  }
  if (previous !== html) {
    // Publish atomically: nginx may serve the page while the sync runs.
    const temporary = join(linksDir, `.index.html.tmp-${process.pid}`);
    await rm(temporary, { force: true });
    try {
      await writeFile(temporary, html, { mode: 0o644 });
      await rename(temporary, indexFile);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }
  return html;
}

export async function renderIndexFromLinks({
  releasesDir = DEFAULT_RELEASES_DIR,
  linksDir = DEFAULT_LINKS_DIR,
} = {}) {
  const channels = { stable: null, beta: null };
  for (const channel of ["stable", "beta"]) {
    let target;
    try {
      target = await readlink(join(linksDir, channel));
    } catch {
      continue;
    }
    try {
      channels[channel] = { tag_name: releaseDirectoryName(basename(target)) };
    } catch {
      /* Ignore an unexpected symlink target and keep the other channels. */
    }
  }
  await renderIndex(linksDir, releasesDir, channels);
  return channels;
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
    // Refresh the generated page from the existing symlinks so template
    // changes ship without waiting for the next GitHub release.
    await renderIndexFromLinks({ releasesDir, linksDir });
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
  await updateAptLinks(linksDir, releasesDir, channels, log);
  await renderIndex(linksDir, releasesDir, channels);
  const etag = response.headers.get("etag");
  await writeFile(
    stateFile,
    JSON.stringify({ etag, checkedAt: new Date().toISOString(), channels: Object.fromEntries(Object.entries(channels).map(([name, release]) => [name, release?.tag_name || null])) }, null, 2),
    { mode: 0o600 },
  );
  return { changed: true, channels };
}

async function main() {
  if (process.argv.includes("--render-only")) {
    const channels = await renderIndexFromLinks();
    const summary = Object.entries(channels)
      .filter(([, release]) => release)
      .map(([channel, release]) => `${channel} -> ${release.tag_name}`)
      .join(", ");
    console.log(`[downloads] index.html refreshed${summary ? ` (${summary})` : ""}`);
    return;
  }
  await syncReleases();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("[downloads] sync failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
