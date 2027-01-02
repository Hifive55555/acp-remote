#!/usr/bin/env node

// Build a disposable copy of the extension market with a deterministic mock
// ACP Harness plugin added. User-perspective QA can install it through the
// normal market flow and exercise real conversation interactions without
// provider credentials or network access.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "../tests/helpers.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const args = process.argv.slice(2);
function option(name, fallback, { resolvePath = false } = {}) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  args.splice(index, 2);
  if (!value) throw new Error(`${name} 缺少参数`);
  return resolvePath ? resolve(value) : value;
}
const base = option("--base", resolve(repoRoot, "..", "acp-remote-extensions", "public"), {
  resolvePath: true,
});
const output = option("--output", join(tmpdir(), "acp-remote-qa-market", "public"), {
  resolvePath: true,
});
const scenario = option("--scenario", "basic");

const work = mkdtempSync(join(tmpdir(), "acp-qa-mock-plugin-"));
try {
  writeMockHarnessPlugin({ root: work, scenario });
  const packagePath = join(work, "official.mock-harness-0.0.1.tar.gz");
  const tar = spawnSync("tar", ["-czf", packagePath, "-C", join(work, "mock-harness"), "plugin.json", "index.mjs"], {
    encoding: "utf8",
  });
  if (tar.status !== 0) throw new Error(`无法创建 mock 插件包：${tar.stderr || tar.status}`);
  const packageBytes = readFileSync(packagePath);
  const sha256 = createHash("sha256").update(packageBytes).digest("hex");
  const index = JSON.parse(readFileSync(join(base, "index.json"), "utf8"));
  if (!Array.isArray(index.plugins)) throw new Error("市场索引缺少 plugins 数组");
  const entry = {
    id: "official.mock-harness",
    name: "Mock Harness（QA）",
    version: "0.0.1",
    description: "发布前验收用模拟 ACP Harness 插件，提供可预测的对话、工具与权限回合。",
    category: "harness",
    tags: ["qa", "mock"],
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.14" },
    main: "index.mjs",
    permissions: [],
    publisher: {
      id: "acp-remote",
      name: "ACP Remote",
      url: "https://github.com/Hifive55555/acp-remote",
    },
    download: {
      url: "packages/official.mock-harness-0.0.1.tar.gz",
      sha256,
      size: statSync(packagePath).size,
    },
  };
  index.plugins = index.plugins.filter((plugin) => plugin.id !== entry.id);
  index.plugins.push(entry);
  index.updatedAt = new Date().toISOString();
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  cpSync(join(base, "packages"), join(output, "packages"), { recursive: true });
  cpSync(packagePath, join(output, "packages", "official.mock-harness-0.0.1.tar.gz"));
  writeFileSync(join(output, "index.json"), JSON.stringify(index, null, 2) + "\n");
  console.log(JSON.stringify({ market: output, mockPlugin: entry.id, version: entry.version, plugins: index.plugins.length }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
