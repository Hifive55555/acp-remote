// Self-tests for scripts/codex-live-smoke.mjs. All runs use the deterministic
// fake codex-acp fixture (or tiny local fakes) in isolated HOME/tmp roots; no
// real network or user credentials are touched.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const smokeScript = join(repoRoot, "scripts", "codex-live-smoke.mjs");
const fakeCodexAcp = join(repoRoot, "tests", "fixtures", "fake-codex-acp.mjs");
const DEFAULT_PROMPT = "Reply with exactly OK. Do not run tools or modify files.";
const ALLOWED_SUMMARY_KEYS = new Set([
  "status",
  "sessionId",
  "model",
  "prompt",
  "assistantTextTail",
  "durationMs",
  "errorCode",
  "errorMessage",
]);

function createSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-live-smoke-test-"));
  t.after(() => {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  const home = join(root, "home");
  const temp = join(root, "tmp");
  mkdirSync(home, { recursive: true });
  mkdirSync(temp, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
  };
  for (const key of [
    "CODEX_HOME",
    "ACP_REMOTE_CODEX_HOME",
    "CODEX_ACP_BIN",
    "ACP_REMOTE_CODEX_ACP_BIN",
    "ACP_REMOTE_LOCALE",
    "ACP_REMOTE_PROFILE_DIR",
  ]) {
    delete env[key];
  }
  return { root, home, temp, env };
}

function writeAuth(codexHome, auth) {
  mkdirSync(codexHome, { recursive: true });
  const authPath = join(codexHome, "auth.json");
  writeFileSync(authPath, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
  return authPath;
}

function writeAgent(root, name, source) {
  const agentsDir = join(root, "agents");
  mkdirSync(agentsDir, { recursive: true });
  const agentPath = join(agentsDir, name);
  writeFileSync(agentPath, source, "utf8");
  return agentPath;
}

function runSmoke(args, { env, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [smokeScript, ...args], {
      cwd: repoRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      finish(() =>
        reject(
          new Error(
            `smoke script did not exit within ${timeoutMs}ms\nstdout=${stdout}\nstderr=${stderr}`,
          ),
        ),
      );
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code, signal) => finish(() => resolve({ code, signal, stdout, stderr })));
  });
}

function parseSummary(result) {
  const trimmed = result.stdout.trim();
  assert.ok(
    trimmed.startsWith("{"),
    `expected a JSON summary on stdout, got:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
  return JSON.parse(trimmed);
}

function assertNoSecrets(result, secrets) {
  const combined = `${result.stdout}\n${result.stderr}`;
  for (const secret of secrets) {
    assert.ok(!combined.includes(secret), `output leaked secret: ${secret}`);
  }
}

test("live smoke completes the minimal ACP flow with fake codex-acp", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile");
  const authPath = writeAuth(profileDir, {
    auth_mode: "chatgpt",
    tokens: { access_token: "fresh-profile-token", refresh_token: "fresh-refresh-token" },
  });
  const beforeContent = readFileSync(authPath, "utf8");
  const beforeMtime = statSync(authPath).mtimeMs;

  const result = await runSmoke(
    ["--codex-home", profileDir, "--codex-acp", fakeCodexAcp, "--json"],
    { env: sandbox.env },
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const summary = parseSummary(result);
  for (const key of Object.keys(summary)) {
    assert.ok(ALLOWED_SUMMARY_KEYS.has(key), `unexpected summary key: ${key}`);
  }
  assert.equal(summary.status, "success");
  assert.equal(summary.sessionId, "fake-session-1");
  assert.equal(summary.model, "fake-model-a");
  assert.equal(summary.prompt, DEFAULT_PROMPT);
  assert.equal(typeof summary.durationMs, "number");
  assert.ok(summary.durationMs >= 0);
  assert.match(summary.assistantTextTail, /ok:fresh-profile-token/);
  assert.match(summary.assistantTextTail, /Reply with exactly OK/);
  assert.equal("errorCode" in summary, false);
  assert.equal("errorMessage" in summary, false);
  assert.ok(!result.stderr.includes("fresh-profile-token"));

  // The temporary auth file must not be rewritten. The fixture echoes the
  // access token in its assistant reply to prove profile selection, but the
  // script itself must not print the rest of auth.json.
  assert.equal(readFileSync(authPath, "utf8"), beforeContent);
  assert.equal(statSync(authPath).mtimeMs, beforeMtime);
  assertNoSecrets(result, ["fresh-refresh-token", "auth_mode"]);
  // Default temporary cwd is removed after the run.
  assert.deepEqual(readdirSync(sandbox.temp), []);
});

test("live smoke selects a model via session/set_config_option", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile-model");
  writeAuth(profileDir, {
    auth_mode: "chatgpt",
    tokens: { access_token: "fresh-profile-token", refresh_token: "fresh-refresh-token" },
  });
  const result = await runSmoke(
    [
      "--codex-home",
      profileDir,
      "--codex-acp",
      fakeCodexAcp,
      "--model",
      "fake-model-b",
      "--json",
    ],
    { env: sandbox.env },
  );
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  const summary = parseSummary(result);
  assert.equal(summary.status, "success");
  assert.equal(summary.model, "fake-model-b");
  assert.match(summary.assistantTextTail, /ok:fresh-profile-token/);
});

test("live smoke fails with an auth hint when explicit --codex-home has no credentials", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const emptyProfile = join(sandbox.root, "empty-profile");
  mkdirSync(emptyProfile, { recursive: true });
  // Even if another profile is discoverable, explicit --codex-home wins.
  const autoProfile = join(
    sandbox.home,
    ".acp-remote",
    "profiles",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );
  const autoAuth = writeAuth(autoProfile, {
    tokens: { access_token: "fresh-profile-token" },
  });
  const beforeAuto = readFileSync(autoAuth, "utf8");

  const result = await runSmoke(
    ["--codex-home", emptyProfile, "--codex-acp", fakeCodexAcp, "--json"],
    { env: sandbox.env },
  );
  assert.notEqual(result.code, 0);
  const summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.equal(summary.errorCode, "auth_missing");
  assert.match(summary.errorMessage, /No usable Codex credential/i);
  assert.match(summary.errorMessage, /sign in|api key/i);
  assert.equal(existsSync(join(emptyProfile, "auth.json")), false);
  assert.equal(readFileSync(autoAuth, "utf8"), beforeAuto);
});

test("live smoke auto-discovers the newest usable profile and never falls back to ~/.codex", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  // A ~/.codex auth.json must not be used implicitly.
  writeAuth(join(sandbox.home, ".codex"), {
    tokens: { access_token: "home-codex-token" },
  });
  let result = await runSmoke(["--codex-acp", fakeCodexAcp, "--json"], { env: sandbox.env });
  assert.notEqual(result.code, 0);
  let summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.equal(summary.errorCode, "auth_missing");
  assert.match(summary.errorMessage, /sign in|api key/i);

  const profilesRoot = join(sandbox.home, ".acp-remote", "profiles");
  const oldProfile = join(profilesRoot, "11111111111111111111111111111111");
  const newProfile = join(profilesRoot, "22222222222222222222222222222222");
  const oldAuth = writeAuth(oldProfile, { tokens: { access_token: "old-profile-token" } });
  const newAuth = writeAuth(newProfile, { tokens: { access_token: "new-profile-token" } });
  const oldTime = new Date(Date.now() - 60000);
  utimesSync(oldAuth, oldTime, oldTime);
  const newTime = new Date();
  utimesSync(newAuth, newTime, newTime);
  const beforeNew = readFileSync(newAuth, "utf8");

  result = await runSmoke(["--codex-acp", fakeCodexAcp, "--json"], { env: sandbox.env });
  assert.equal(result.code, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  summary = parseSummary(result);
  assert.equal(summary.status, "success");
  assert.match(summary.assistantTextTail, /ok:new-profile-token/);
  assert.ok(!result.stdout.includes("old-profile-token"));
  assert.equal(readFileSync(newAuth, "utf8"), beforeNew);
  assert.ok(existsSync(join(sandbox.home, ".codex", "auth.json")));
});

test("live smoke merges codex-acp Internal error data and points to re-login", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile-revoked");
  writeAuth(profileDir, {
    auth_mode: "chatgpt",
    tokens: { access_token: "stale-host-token", refresh_token: "fresh-refresh-token" },
  });
  const result = await runSmoke(
    ["--codex-home", profileDir, "--codex-acp", fakeCodexAcp, "--json"],
    { env: sandbox.env },
  );
  assert.notEqual(result.code, 0);
  const summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.equal(summary.errorCode, "auth_required");
  assert.match(summary.errorMessage, /session\/new failed/);
  assert.match(summary.errorMessage, /Internal error/);
  assert.match(summary.errorMessage, /refresh token was revoked/i);
  assert.match(summary.errorMessage, /sign in|log out/i);
  assert.match(summary.errorMessage, /api key/i);
  assertNoSecrets(result, ["stale-host-token", "fresh-refresh-token"]);
});

test("live smoke redacts auth tokens, Bearer strings and sk- keys from errors", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile-leaky");
  writeAuth(profileDir, {
    tokens: { access_token: "auth-token-very-secret", refresh_token: "refresh-token-very-secret" },
  });
  const agentPath = writeAgent(
    sandbox.root,
    "leaky-agent.mjs",
    [
      'import { readFileSync } from "node:fs";',
      'import { createInterface } from "node:readline";',
      'import { join } from "node:path";',
      'const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");',
      'const rl = createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const trimmed = line.trim();',
      '  if (!trimmed) return;',
      '  let message;',
      '  try { message = JSON.parse(trimmed); } catch { return; }',
      '  if (typeof message.method !== "string" || message.id === undefined) return;',
      '  if (message.method === "initialize") {',
      '    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });',
      '    return;',
      '  }',
      '  if (message.method === "session/new") {',
      '    const auth = JSON.parse(readFileSync(join(process.env.CODEX_HOME, "auth.json"), "utf8"));',
      '    const data = "leaked " + auth.tokens.access_token + " Bearer bearer-secret-123 sk-leaksecret456";',
      '    send({ id: message.id, error: { code: -32603, message: "Internal error", data } });',
      '    return;',
      '  }',
      '});',
      "",
    ].join("\n"),
  );
  const result = await runSmoke(
    ["--codex-home", profileDir, "--codex-acp", agentPath, "--json"],
    { env: sandbox.env },
  );
  assert.notEqual(result.code, 0);
  const summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.match(summary.errorMessage, /Internal error/);
  assert.match(summary.errorMessage, /\[redacted\]/);
  assertNoSecrets(result, [
    "auth-token-very-secret",
    "refresh-token-very-secret",
    "bearer-secret-123",
    "sk-leaksecret456",
  ]);
});

test("live smoke handles an embedded error object from session/prompt", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile-embedded");
  writeAuth(profileDir, { tokens: { access_token: "fresh-profile-token" } });
  const agentPath = writeAgent(
    sandbox.root,
    "embedded-error-agent.mjs",
    [
      'import { createInterface } from "node:readline";',
      'const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");',
      'const rl = createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const trimmed = line.trim();',
      '  if (!trimmed) return;',
      '  let message;',
      '  try { message = JSON.parse(trimmed); } catch { return; }',
      '  if (typeof message.method !== "string" || message.id === undefined) return;',
      '  if (message.method === "initialize") {',
      '    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });',
      '    return;',
      '  }',
      '  if (message.method === "session/new") {',
      '    send({ id: message.id, result: { sessionId: "embed-session", configOptions: [] } });',
      '    return;',
      '  }',
      '  if (message.method === "session/prompt") {',
      '    send({ id: message.id, result: { error: { code: -32603, message: "Internal error", data: "model request failed" } } });',
      '    return;',
      '  }',
      '  if (message.method === "session/close") {',
      '    send({ id: message.id, result: {} });',
      '    return;',
      '  }',
      '});',
      "",
    ].join("\n"),
  );
  const result = await runSmoke(
    ["--codex-home", profileDir, "--codex-acp", agentPath, "--json"],
    { env: sandbox.env },
  );
  assert.notEqual(result.code, 0);
  const summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.equal(summary.sessionId, "embed-session");
  assert.equal(summary.errorCode, "prompt_failed");
  assert.match(summary.errorMessage, /session\/prompt failed/);
  assert.match(summary.errorMessage, /Internal error: model request failed/);
});

test("live smoke times out a hanging prompt and terminates the child", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile-timeout");
  writeAuth(profileDir, { tokens: { access_token: "fresh-profile-token" } });
  const agentPath = writeAgent(
    sandbox.root,
    "hang-prompt-agent.mjs",
    [
      'import { createInterface } from "node:readline";',
      'const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");',
      'const rl = createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      '  const trimmed = line.trim();',
      '  if (!trimmed) return;',
      '  let message;',
      '  try { message = JSON.parse(trimmed); } catch { return; }',
      '  if (typeof message.method !== "string" || message.id === undefined) return;',
      '  if (message.method === "initialize") {',
      '    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });',
      '    return;',
      '  }',
      '  if (message.method === "session/new") {',
      '    send({ id: message.id, result: { sessionId: "hang-session", configOptions: [] } });',
      '    return;',
      '  }',
      '  // session/prompt deliberately never responds.',
      '});',
      "",
    ].join("\n"),
  );
  const startedAt = Date.now();
  const result = await runSmoke(
    [
      "--codex-home",
      profileDir,
      "--codex-acp",
      agentPath,
      "--timeout-ms",
      "500",
      "--json",
    ],
    { env: sandbox.env, timeoutMs: 10000 },
  );
  const elapsedMs = Date.now() - startedAt;
  assert.notEqual(result.code, 0);
  const summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.equal(summary.errorCode, "timeout");
  assert.match(summary.errorMessage, /timed out after 500ms/i);
  assert.match(summary.errorMessage, /session\/prompt/);
  assert.ok(elapsedMs < 8000, `timeout cleanup took too long: ${elapsedMs}ms`);
});

test("live smoke reports a missing codex-acp executable with an actionable hint", { timeout: 30000 }, async (t) => {
  const sandbox = createSandbox(t);
  const profileDir = join(sandbox.root, "profile-missing-bin");
  writeAuth(profileDir, { tokens: { access_token: "fresh-profile-token" } });
  const missing = join(sandbox.root, "no-such-codex-acp");
  const result = await runSmoke(
    ["--codex-home", profileDir, "--codex-acp", missing, "--json"],
    { env: sandbox.env },
  );
  assert.notEqual(result.code, 0);
  const summary = parseSummary(result);
  assert.equal(summary.status, "error");
  assert.equal(summary.errorCode, "codex_acp_missing");
  assert.match(summary.errorMessage, /--codex-acp/);
  assert.match(summary.errorMessage, /codex-acp/i);
});
