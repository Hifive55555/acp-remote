#!/usr/bin/env node
// Sanity check for packaged builds: app.asar must contain every module that
// the packaged code imports with a relative specifier, and the standalone
// resources (host and plugin host) must be present next to the asar.
//
// Usage: node scripts/check-asar-imports.mjs <path/to/resources>
//        (the directory that contains app.asar, e.g. release/linux-unpacked/resources)
import { readdir, readFile, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const IMPORT_RE = /(?:^|[^\w$.])(?:import|export)\s+(?:[^"'()]*?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']|import\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
const REQUIRED_RESOURCES = [
  "host/host.mjs",
  "icon.png",
  "plugin-host/plugin-host.mjs",
  "plugin-host/plugin-protocol.mjs",
  "plugin-host/theme-protocol.mjs",
  "plugin-host/i18n.mjs",
  "plugin-host/locale.mjs",
  "plugin-host/i18n/zh-CN/index.mjs",
  "plugin-host/electron/lib/node-network/transport-host.mjs",
  "plugin-host/electron/lib/node-network/gateway-provider.mjs",
  "plugin-host/gateway/vendor/ws/wrapper.mjs",
  "plugin-kit/acp-plugin-kit.tar.gz",
  "official-plugins/official.ssh-node-transport/plugin.json",
  "official-plugins/official.ssh-node-transport/index.mjs",
  "official-plugins/official.ssh-node-transport/transport.mjs",
  "windows-node-agent/windows-node-agent.mjs",
  "windows-node-agent/deploy-windows-node.mjs",
];

function walk(node, prefix = "", out = []) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (entry.files) walk(entry, path, out);
    else out.push(path);
  }
  return out;
}

async function readAsar(path) {
  const buffer = await readFile(path);
  const headerSize = buffer.readUInt32LE(4);
  const jsonLength = buffer.readUInt32LE(12);
  const header = JSON.parse(buffer.subarray(16, 16 + jsonLength).toString("utf8"));
  const baseOffset = 8 + headerSize;
  function read(path) {
    const parts = path.split("/");
    let node = header;
    for (const part of parts) node = node.files?.[part];
    if (!node || node.files) return null;
    return buffer.subarray(baseOffset + Number(node.offset), baseOffset + Number(node.offset) + node.size);
  }
  return { files: new Set(walk(header)), read };
}

function resolveRelative(fromPath, specifier) {
  const target = posix.normalize(posix.join(posix.dirname(fromPath), specifier));
  if (!target.startsWith("../")) return target;
  return target;
}

export async function checkResources(resourcesDir) {
  const asarPath = join(resourcesDir, "app.asar");
  const { files, read } = await readAsar(asarPath);
  const errors = [];

  for (const required of REQUIRED_RESOURCES) {
    try {
      await stat(join(resourcesDir, required));
    } catch {
      errors.push(`missing external resource: ${required}`);
    }
  }

  for (const file of files) {
    if (!file.endsWith(".mjs") && !file.endsWith(".js") && !file.endsWith(".cjs")) continue;
    const content = read(file)?.toString("utf8") ?? "";
    for (const match of content.matchAll(IMPORT_RE)) {
      const specifier = match[1] ?? match[2];
      const target = resolveRelative(file, specifier);
      if (target.startsWith("../")) {
        errors.push(`${file}: relative import escapes asar: ${specifier}`);
        continue;
      }
      const candidates = [target, `${target}.js`, `${target}.mjs`, `${target}/index.mjs`, `${target}/index.js`];
      if (candidates.some((candidate) => files.has(candidate))) continue;
      // highlight.js optionally imports html_renderer; it is not required at runtime.
      if (file.startsWith("node_modules/highlight.js/") && target.endsWith("html_renderer")) continue;
      errors.push(`${file}: unresolved relative import: ${specifier}`);
    }
  }
  return errors;
}

async function findResources() {
  if (process.argv[2]) return process.argv[2];
  const releaseDir = join(process.cwd(), "release");
  const entries = await readdir(releaseDir, { withFileTypes: true });
  const unpacked = entries.find((entry) => entry.isDirectory() && entry.name.endsWith("-unpacked"));
  if (!unpacked) throw new Error(`no *-unpacked directory found in ${releaseDir}`);
  return join(releaseDir, unpacked.name, "resources");
}

export function isDirectRun(importMetaUrl, scriptPath = process.argv[1]) {
  if (!scriptPath) return false;
  return importMetaUrl === pathToFileURL(scriptPath).href;
}

if (isDirectRun(import.meta.url)) {
  const target = await findResources();
  const errors = await checkResources(target);
  if (errors.length > 0) {
    for (const error of errors) console.error(`ERROR ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`asar check passed: ${target}`);
  }
}
