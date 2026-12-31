#!/usr/bin/env node

// Launch a disposable ACP Remote desktop sandbox against a local plugin market.
// The sandbox owns its HOME, Electron user-data directory, and market server.
// Closing the app tears down the HTTP server and removes the temporary tree.

import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const defaultArtifact = join(repoRoot, "release", "acp-remote-0.1.0-beta.12-linux-x86_64.AppImage");
const defaultMarket = resolve(repoRoot, "..", "acp-remote-extensions", "public");

function parseArgs(argv) {
  const options = { artifact: defaultArtifact, market: defaultMarket, keep: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--keep") options.keep = true;
    else if (value === "--artifact") options.artifact = resolve(argv[++index] || "");
    else if (value === "--market") options.market = resolve(argv[++index] || "");
    else if (value === "--help" || value === "-h") {
      console.log(`Usage: pnpm sandbox [options]

Options
  --artifact PATH  Electron AppImage to launch
  --market PATH    local market public directory
  --keep           keep the temporary sandbox after the app exits
`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${value}`);
    }
  }
  return options;
}

async function assertFile(path, label) {
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error(`${label} is not a file: ${path}`);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`${label} does not exist: ${path}`);
    throw error;
  }
}

async function assertMarket(marketDir) {
  const indexPath = join(marketDir, "index.json");
  await assertFile(indexPath, "Market index");
  const index = JSON.parse(await readFile(indexPath, "utf8"));
  const plugins = Array.isArray(index?.plugins) ? index.plugins : [];
  if (!plugins.length) throw new Error(`Market index has no plugins: ${indexPath}`);
  for (const entry of plugins) {
    if (!entry?.download?.url) continue;
    const packagePath = join(marketDir, entry.download.url.replace(/^packages\//, "packages/"));
    await assertFile(packagePath, `Market package ${entry.id}`);
  }
  return { indexPath, count: plugins.length, updatedAt: index.updatedAt || "unknown" };
}

function startMarketServer(marketDir) {
  const root = resolve(marketDir);
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== "GET") {
        response.writeHead(405, { Allow: "GET" });
        response.end();
        return;
      }
      const requestPath = decodeURIComponent(new URL(request.url || "/", "http://127.0.0.1").pathname);
      const relative = requestPath.replace(/^\/+/, "") || "index.json";
      const target = resolve(root, relative);
      if (target !== root && !target.startsWith(`${root}${sep}`)) {
        response.writeHead(403);
        response.end("forbidden");
        return;
      }
      const body = await readFile(target);
      response.writeHead(200, {
        "Cache-Control": "no-store",
        "Content-Type": target.endsWith(".json") ? "application/json" : "application/gzip",
      });
      response.end(body);
    } catch (error) {
      response.writeHead(error?.code === "ENOENT" ? 404 : 500);
      response.end(error?.code === "ENOENT" ? "not found" : "server error");
    }
  });
  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${address.port}/index.json` });
    });
  });
}

const options = parseArgs(process.argv.slice(2));
await assertFile(options.artifact, "AppImage");
const market = await assertMarket(options.market);
const sandboxRoot = await mkdtemp(join(tmpdir(), "acp-remote-beta12-sandbox-"));
const home = join(sandboxRoot, "home");
const userData = join(sandboxRoot, "electron-user-data");
const config = join(home, ".config");
const data = join(home, ".local", "share");
const cache = join(home, ".cache");
const { server, url: marketUrl } = await startMarketServer(options.market);

const environment = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: config,
  XDG_DATA_HOME: data,
  XDG_CACHE_HOME: cache,
  ACP_REMOTE_LOCALE: process.env.ACP_REMOTE_LOCALE || "zh-CN",
  ACP_REMOTE_PLUGIN_MARKET_URL: marketUrl,
  ACP_REMOTE_ALLOW_MULTIPLE_INSTANCES: "1",
};
delete environment.ELECTRON_RUN_AS_NODE;

console.log(`ACP Remote Beta12 sandbox`);
console.log(`AppImage       ${options.artifact}`);
console.log(`Local market   ${market.indexPath}`);
console.log(`Market URL     ${marketUrl}`);
console.log(`Market plugins ${market.count} (updated ${market.updatedAt})`);
console.log(`Sandbox state  ${sandboxRoot}`);
console.log(options.keep ? "Cleanup       disabled (--keep)" : "Cleanup       automatic on exit");

const child = spawn(options.artifact, ["--user-data-dir", userData, "--remote-debugging-port=9229"], {
  cwd: repoRoot,
  env: environment,
  stdio: "inherit",
});
let shuttingDown = false;

async function cleanup(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  await new Promise((resolveClose) => server.close(() => resolveClose()));
  if (!options.keep) await rm(sandboxRoot, { recursive: true, force: true });
  process.exitCode = exitCode;
}

child.once("error", async (error) => {
  console.error(`Unable to launch AppImage: ${error.message}`);
  await cleanup(1);
});
child.once("exit", async (code, signal) => {
  if (signal) console.log(`ACP Remote exited with ${signal}`);
  await cleanup(typeof code === "number" ? code : 1);
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.once(signal, () => {
    if (!child.killed) child.kill(signal);
    if (!options.keep) rmSync(sandboxRoot, { recursive: true, force: true });
    void cleanup(0);
  });
}
