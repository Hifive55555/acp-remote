// Host-side guided sign-in jobs (`harness.auth` / `harness.authInput` /
// `harness.authCancel`): real Host child process with a fake login command,
// streamed output, ANSI stripping, secret redaction, stdin forwarding, cancel,
// failure reporting, and managed Profile environment seeding.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const skipOnWindows = process.platform === "win32";

function writeExecutable(file, source) {
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  return file;
}

function fakeLoginSource() {
  return [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    'const mode = process.argv[2] || "--wait";',
    'const codexHome = process.env.CODEX_HOME || "";',
    'const configPresent = codexHome && fs.existsSync(require("node:path").join(codexHome, "config.toml"));',
    'console.log("\\u001b[32mOpen sign-in:\\u001b[0m https://example.test/device");',
    'console.log("CODE: TEST-1234");',
    'console.log("CODEX_HOME=" + codexHome);',
    'console.log("CONFIG_PRESENT=" + (configPresent ? "1" : "0"));',
    'console.log("SECRET=" + (process.env.FAKE_API_KEY || "none"));',
    'if (mode === "--fail") { console.error("sign-in rejected"); process.exit(3); }',
    'if (mode === "--exit") process.exit(0);',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (chunk) => {',
    '  process.stdout.write("INPUT:" + chunk.trim() + "\\n");',
    '});',
    "setTimeout(() => {}, 20000);",
    "",
  ].join("\n");
}

function syncEntry(pluginId, harness) {
  return {
    pluginId,
    pluginVersion: "0.1.0",
    harness: {
      args: [],
      versionArgs: ["--version"],
      supportsOnlyA: false,
      environment: "system",
      ...harness,
    },
  };
}

function startHost({ home, binDir }) {
  const child = spawn(process.execPath, [hostScriptPath], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: binDir,
      ACP_REMOTE_LOCALE: "en",
      NO_BROWSER: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let sequence = 0;
  const pending = new Map();
  const notifications = [];
  const waiters = [];
  const rejectPending = (error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.method === "harness.authProgress") {
        notifications.push(message.params);
        for (const waiter of [...waiters]) {
          if (!waiter.match(message.params)) continue;
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(message.params);
        }
        continue;
      }
      if (message.id === undefined || !pending.has(message.id)) continue;
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        const error = new Error(message.error.message || "Host request failed");
        error.code = message.error.code;
        entry.reject(error);
      } else {
        entry.resolve(message.result);
      }
    }
  });
  child.on("exit", (code, signal) => {
    rejectPending(new Error(`Host exited (${code ?? signal}): ${stderr.trim()}`));
  });
  child.on("error", (error) => rejectPending(error));

  const request = (method, params = {}, { timeoutMs = 15000 } = {}) =>
    new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        reject(new Error(`Host is not running: ${stderr.trim()}`));
        return;
      }
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Host request timed out: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });

  const waitForProgress = (match, timeoutMs = 8000) =>
    new Promise((resolve, reject) => {
      const existing = notifications.find(match);
      if (existing) {
        resolve(existing);
        return;
      }
      const waiter = {
        match,
        resolve,
        timer: setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error("Timed out waiting for harness.authProgress"));
        }, timeoutMs),
      };
      waiters.push(waiter);
    });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
        finish();
      }, 3000);
      timer.unref?.();
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    });
  };

  return { request, waitForProgress, notifications, stop };
}

test(
  "Host harness.auth streams sign-in output, forwards input, redacts secrets and cancels",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-host-auth-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeExecutable(join(binDir, "fake-harness"), `#!${process.execPath}\nconsole.log("fake-harness 1.0.0");\n`);
    writeExecutable(join(binDir, "fake-login"), fakeLoginSource());
    const host = startHost({ home, binDir });
    t.after(() => host.stop());

    const hello = await host.request("hello");
    assert.equal(hello.hostVersion, "0.8.0");
    assert.equal(hello.capabilities.harnessAuth, true);

    const pluginId = "test.auth-host";
    const harness = syncEntry(pluginId, {
      id: "fake",
      kind: "fake",
      name: "Fake Harness",
      command: "fake-harness",
    });
    await host.request("harness.sync", { harnesses: [harness] });

    const loginId = "login-test-1111-2222-3333";
    const started = await host.request("harness.auth", {
      pluginId,
      harnessId: "fake",
      methodId: "test-login",
      loginId,
      command: "fake-login",
      args: ["--wait"],
      env: { FAKE_API_KEY: "secret-value-987654" },
    });
    assert.deepEqual(started, { ok: true, loginId });

    const first = await host.waitForProgress(
      (item) => item.loginId === loginId && item.phase === "running" && /SECRET=/.test(item.chunk || ""),
    );
    assert.equal(first.pluginId, pluginId);
    assert.equal(first.harnessId, "fake");
    assert.equal(first.methodId, "test-login");
    const output = host.notifications
      .filter((item) => item.loginId === loginId && item.phase === "running")
      .map((item) => item.chunk || "")
      .join("");
    assert.match(output, /https:\/\/example\.test\/device/);
    assert.match(output, /CODE: TEST-1234/);
    assert.doesNotMatch(output, /\u001b\[/);
    assert.match(output, /SECRET=\[redacted\]/);
    assert.doesNotMatch(output, /secret-value-987654/);

    const input = await host.request("harness.authInput", { loginId, input: "AUTH-CODE-42" });
    assert.deepEqual(input, { ok: true });
    await host.waitForProgress(
      (item) => item.loginId === loginId && item.phase === "running" && /INPUT:AUTH-CODE-42/.test(item.chunk || ""),
    );

    const cancelled = await host.request("harness.authCancel", { loginId });
    assert.deepEqual(cancelled, { ok: true });
    const final = await host.waitForProgress(
      (item) => item.loginId === loginId && item.phase === "cancelled",
    );
    assert.equal(final.phase, "cancelled");
    await assert.rejects(
      host.request("harness.authCancel", { loginId }),
      /not running/i,
    );
  },
);

test(
  "Host harness.auth reports exit failures and validates sign-in parameters",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-host-auth-fail-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeExecutable(join(binDir, "fake-harness"), `#!${process.execPath}\nconsole.log("fake-harness 1.0.0");\n`);
    writeExecutable(join(binDir, "fake-login"), fakeLoginSource());
    const host = startHost({ home, binDir });
    t.after(() => host.stop());
    const pluginId = "test.auth-host-fail";
    await host.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, {
          id: "fake",
          kind: "fake",
          name: "Fake Harness",
          command: "fake-harness",
        }),
      ],
    });

    await assert.rejects(
      host.request("harness.auth", {
        pluginId,
        harnessId: "fake",
        methodId: "bad method!",
        command: "fake-login",
      }),
      /methodId/i,
    );
    await assert.rejects(
      host.request("harness.auth", {
        pluginId,
        harnessId: "missing",
        methodId: "login",
        command: "fake-login",
      }),
      /unavailable/i,
    );

    const loginId = "login-fail-1111-2222-3333";
    await host.request("harness.auth", {
      pluginId,
      harnessId: "fake",
      methodId: "test-login",
      loginId,
      command: "fake-login",
      args: ["--fail"],
    });
    const failed = await host.waitForProgress(
      (item) => item.loginId === loginId && item.phase === "failed",
    );
    assert.equal(failed.exitCode, 3);
    assert.match(failed.error, /code 3/i);
  },
);

test(
  "Host harness.auth runs with the managed Profile CODEX_HOME and seeded Host config",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-host-auth-profile-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "config.toml"), 'model_provider = "custom"\n');
    writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"host"}}\n');
    writeExecutable(join(binDir, "fake-harness"), `#!${process.execPath}\nconsole.log("fake-harness 1.0.0");\n`);
    writeExecutable(join(binDir, "fake-login"), fakeLoginSource());
    const host = startHost({ home, binDir });
    t.after(() => host.stop());
    const pluginId = "test.auth-host-profile";
    await host.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, {
          id: "codex",
          kind: "codex",
          name: "Fake Codex",
          command: "fake-harness",
        }),
      ],
    });
    const profileId = "codex-login-profile";
    const digest = createHash("sha256").update(profileId).digest("hex").slice(0, 32);
    const expectedDir = join(home, ".acp-remote", "profiles", digest);
    const loginId = "login-profile-1111-2222-3333";
    await host.request("harness.auth", {
      pluginId,
      harnessId: "codex",
      methodId: "chatgpt-login",
      loginId,
      command: "fake-login",
      args: ["--exit"],
      profileId,
      profileRevision: "rev-1",
    });
    const final = await host.waitForProgress(
      (item) => item.loginId === loginId && item.phase === "succeeded",
    );
    assert.equal(final.phase, "succeeded");
    const output = host.notifications
      .filter((item) => item.loginId === loginId && item.phase === "running")
      .map((item) => item.chunk || "")
      .join("");
    assert.match(output, new RegExp(`CODEX_HOME=${expectedDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(output, /CONFIG_PRESENT=1/);
    assert.equal(existsSync(join(expectedDir, "config.toml")), true);
    assert.equal(existsSync(join(expectedDir, "auth.json")), true);
    assert.equal(readFileSync(join(expectedDir, "config.toml"), "utf8"), 'model_provider = "custom"\n');
  },
);

test(
  "Host harness.auth wait mode runs non-interactive provisioning with stdin and redacts it",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-host-auth-wait-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeExecutable(join(binDir, "fake-harness"), `#!${process.execPath}\nconsole.log("fake-harness 1.0.0");\n`);
    writeExecutable(
      join(binDir, "fake-provision"),
      [
        `#!${process.execPath}`,
        'process.stdin.setEncoding("utf8");',
        'let data = "";',
        'process.stdin.on("data", (chunk) => { data += chunk; });',
        'process.stdin.on("end", () => {',
        '  const value = data.trim();',
        '  console.log("RECEIVED=" + value);',
        '  console.log("ENVKEY=" + (process.env.FAKE_API_KEY || ""));',
        '  console.log("LEN=" + value.length);',
        '  process.exit(value === "bad" ? 4 : 0);',
        "});",
        "",
      ].join("\n"),
    );
    const host = startHost({ home, binDir });
    t.after(() => host.stop());
    const pluginId = "test.auth-wait";
    await host.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, {
          id: "fake",
          kind: "fake",
          name: "Fake Harness",
          command: "fake-harness",
        }),
      ],
    });

    const result = await host.request("harness.auth", {
      pluginId,
      harnessId: "fake",
      methodId: "api-key",
      command: "fake-provision",
      env: { FAKE_API_KEY: "env-secret-xyz" },
      stdin: "key-secret-12345",
      wait: true,
      timeoutMs: 5000,
    });
    assert.equal(result.ok, true);
    assert.equal(result.phase, "succeeded");
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /LEN=16/);
    assert.match(result.output, /RECEIVED=\[redacted\]/);
    assert.match(result.output, /ENVKEY=\[redacted\]/);
    assert.doesNotMatch(result.output, /key-secret-12345|env-secret-xyz/);

    const failed = await host.request("harness.auth", {
      pluginId,
      harnessId: "fake",
      methodId: "api-key",
      command: "fake-provision",
      stdin: "bad",
      wait: true,
      timeoutMs: 5000,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.phase, "failed");
    assert.equal(failed.exitCode, 4);
    assert.match(failed.error, /code 4/i);
    assert.doesNotMatch(failed.output, /RECEIVED=bad/);

    await assert.rejects(
      host.request("harness.auth", {
        pluginId,
        harnessId: "fake",
        methodId: "api-key",
        command: "fake-provision",
        wait: true,
        timeoutMs: 10,
      }),
      /timeout/i,
    );
  },
);
