#!/usr/bin/env node

// Launch a disposable ACP Remote desktop sandbox against a local plugin market.
// The sandbox owns its HOME, Electron user-data directory, and market server.
// Closing the app tears down the HTTP server and removes the temporary tree.

import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const packageVersion = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
const defaultArtifact = join(repoRoot, "release", `acp-remote-${packageVersion}-linux-x86_64.AppImage`);
const defaultMarket = resolve(repoRoot, "..", "acp-remote-extensions", "public");
const RETRYABLE_REMOVE_CODES = new Set(["ENOTEMPTY", "EBUSY", "EPERM", "EACCES", "EMFILE", "ENFILE"]);
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function parseArgs(argv) {
  const options = {
    artifact: defaultArtifact,
    market: defaultMarket,
    keep: false,
    cdpPort: null,
    automationPort: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--keep") options.keep = true;
    else if (value === "--artifact") options.artifact = resolve(argv[++index] || "");
    else if (value === "--market") options.market = resolve(argv[++index] || "");
    else if (value === "--cdp-port") options.cdpPort = parsePort(argv[++index], "cdp-port");
    else if (value === "--automation-port") options.automationPort = parsePort(argv[++index], "automation-port");
    else if (value === "--help" || value === "-h") {
      console.log(`Usage: pnpm sandbox [options]

Options
  --artifact PATH  Electron AppImage to launch
  --market PATH    local market public directory
  --cdp-port PORT  fixed Chrome DevTools Protocol port (default: random)
  --automation-port PORT  fixed automation bridge port (default: random)
  --keep           keep the temporary sandbox after the app exits
`);
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${value}`);
    }
  }
  return options;
}

function parsePort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --${label} port: ${value}`);
  }
  return port;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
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
let artifactInfo = await stat(options.artifact).catch(() => null);
if (artifactInfo?.isDirectory()) {
  options.artifact = join(options.artifact, "acp-remote");
  artifactInfo = await stat(options.artifact).catch(() => null);
}
if (!artifactInfo?.isFile()) throw new Error(`AppImage or Electron executable does not exist: ${options.artifact}`);
if (process.platform !== "win32" && (artifactInfo.mode & 0o111) === 0) {
  throw new Error(`Electron executable is not runnable: ${options.artifact}`);
}
const market = await assertMarket(options.market);
const sandboxRoot = await mkdtemp(join(tmpdir(), "acp-remote-sandbox-"));
const home = join(sandboxRoot, "home");
const userData = join(sandboxRoot, "electron-user-data");
const config = join(home, ".config");
const data = join(home, ".local", "share");
const cache = join(home, ".cache");
const { server, url: marketUrl } = await startMarketServer(options.market);
const cdpPort = options.cdpPort || await freePort();
let automationPort = options.automationPort || await freePort();
while (!options.automationPort && automationPort === cdpPort) automationPort = await freePort();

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
  ACP_REMOTE_AUTOMATION_PORT: String(automationPort),
};
delete environment.ELECTRON_RUN_AS_NODE;

console.log(`ACP Remote ${packageVersion} sandbox`);
console.log(`AppImage       ${options.artifact}`);
console.log(`Local market   ${market.indexPath}`);
console.log(`Market URL     ${marketUrl}`);
console.log(`Market plugins ${market.count} (updated ${market.updatedAt})`);
console.log(`Sandbox state  ${sandboxRoot}`);
console.log(`CDP URL        http://127.0.0.1:${cdpPort}`);
console.log(`Automation URL http://127.0.0.1:${automationPort}`);
console.log(options.keep ? "Cleanup       disabled (--keep)" : "Cleanup       automatic on exit");

const electronArgs = [`--user-data-dir=${userData}`, `--remote-debugging-port=${cdpPort}`];
if (process.platform === "linux" && (!options.artifact.endsWith(".AppImage") || process.env.ACP_REMOTE_SANDBOX_NO_SANDBOX === "1")) {
  electronArgs.unshift("--no-sandbox");
}
const child = spawn(options.artifact, electronArgs, {
  cwd: repoRoot,
  env: environment,
  stdio: "inherit",
});
console.log(`SANDBOX_READY ${JSON.stringify({
  sandboxRoot,
  home,
  userData,
  config,
  data,
  cache,
  marketUrl,
  marketIndex: market.indexPath,
  marketCount: market.count,
  cdpPort,
  cdpUrl: `http://127.0.0.1:${cdpPort}`,
  automationPort,
  automationUrl: `http://127.0.0.1:${automationPort}`,
  appPid: child.pid,
  artifact: options.artifact,
  market: options.market,
  locale: environment.ACP_REMOTE_LOCALE,
})}`);
async function removeSandboxRoot() {
  if (options.keep) return true;
  let lastError = null;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      await rm(sandboxRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return true;
    } catch (error) {
      lastError = error;
      if (error?.code === "ENOENT") return true;
      if (!RETRYABLE_REMOVE_CODES.has(error?.code)) break;
      await sleep(100 * attempt);
    }
  }
  console.error(`Unable to remove sandbox directory ${sandboxRoot}: ${lastError?.message || lastError}`);
  return false;
}

let cleanupPromise = null;
let forceKillTimer = null;
let forwardedSignal = null;

async function cleanup(exitCode = 0) {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    try {
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      await new Promise((resolveClose) => {
        try {
          server.close(() => resolveClose());
          if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
        } catch {
          resolveClose();
        }
      });
      await removeSandboxRoot();
    } catch (error) {
      console.error(`Sandbox cleanup failed: ${error?.message || error}`);
    } finally {
      process.exitCode = exitCode;
    }
  })();
  return cleanupPromise;
}

child.once("error", async (error) => {
  console.error(`Unable to launch AppImage: ${error.message}`);
  await cleanup(1);
});
child.once("exit", async (code, signal) => {
  if (signal) console.log(`ACP Remote exited with ${signal}`);
  await cleanup(typeof code === "number" ? code : forwardedSignal ? 0 : 1);
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    forwardedSignal = signal;
    // Forward only: the child exit handler waits for Electron/Chromium to stop
    // writing and then cleans up the sandbox tree once, without racing rmSync.
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill(signal);
      } catch {
        /* child already gone; the exit handler will clean up */
      }
      if (!forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill("SIGKILL");
            } catch {
              /* ignore */
            }
          }
        }, 5000);
        forceKillTimer.unref?.();
      }
    }
  });
}
