// Host-side managed Harness installation (harness.install):
// - real `node host/host.mjs` child speaking newline-delimited JSON-RPC;
// - an isolated HOME/PATH with a fake npm (no real npm, no network);
// - managed dir ~/.acp-remote/harness-tools/<pluginId>/<harnessId>;
// - PATH discovery, version probing, HOME expansion and strict package validation.
//
// The subprocess scenarios are POSIX-only because the fake npm/Harness are
// executable POSIX scripts. Windows compatibility for PATH/PATHEXT and
// buildSpawnSpec is covered by pure unit tests in host-platform.test.mjs.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

/** Minimal executable that only reports `--version` (for HOME-expansion tests). */
function versionStubSource(versionText) {
  return [
    `#!${process.execPath}`,
    'if (process.argv.includes("--version")) {',
    `  process.stdout.write(${JSON.stringify(`${versionText}\n`)});`,
    "  process.exit(0);",
    "}",
    "process.exit(0);",
    "",
  ].join("\n");
}

/**
 * Fake npm: parses `--prefix <dir>` and `packages`, logs its argv, then writes
 * `<prefix>/node_modules/.bin/<command>` executable Node stubs that answer
 * `--version`. A package name containing "fail-package" exits 1 with ANSI
 * output (including a long run of noise) so failure handling can be checked.
 */
function fakeNpmSource() {
  return `#!${process.execPath}
const { chmodSync, mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const args = process.argv.slice(2);
if (process.env.NPM_CONFIG_FAKE_LOG) {
  writeFileSync(
    process.env.NPM_CONFIG_FAKE_LOG,
    JSON.stringify({
      argv: args,
      cwd: process.cwd(),
      injectedSecret: process.env.FAKE_HARNESS_SECRET ?? null,
      npmConfigToken: process.env.NPM_CONFIG_FAKE_TOKEN ?? null,
      envFileSecret: process.env.ENVFILE_SECRET ?? null,
      envFileToken: process.env.NPM_CONFIG_ENVFILE_TOKEN ?? null,
      nodeUseEnvProxy: process.env.NODE_USE_ENV_PROXY ?? null,
    }) + "\\n",
  );
}

let prefix = null;
const packages = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--prefix") {
    prefix = args[++i];
    continue;
  }
  if (arg === "install" || arg.startsWith("--")) continue;
  packages.push(arg);
}
if (!prefix || packages.length === 0) {
  process.stderr.write("fake npm: missing --prefix or packages\\n");
  process.exit(2);
}
if (packages.some((spec) => spec.includes("fail-package"))) {
  process.stderr.write(
    "\\u001b[31mBEGIN_MARKER " +
      "N".repeat(6000) +
      " END_MARKER LEAK_SECRET=" +
      (process.env.FAKE_HARNESS_SECRET || "absent") +
      " LEAK_TOKEN=" +
      (process.env.NPM_CONFIG_FAKE_TOKEN || "absent") +
      " LEAK_ENVFILE_SECRET=" +
      (process.env.ENVFILE_SECRET || "absent") +
      " LEAK_ENVFILE_TOKEN=" +
      (process.env.NPM_CONFIG_ENVFILE_TOKEN || "absent") +
      "\\u001b[0m\\n",
  );
  process.exit(1);
}

const parseSpec = (spec) => {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  const name = at === -1 ? spec : spec.slice(0, at);
  const version = at === -1 ? "1.0.0" : spec.slice(at + 1);
  return { name, version };
};

const binDir = join(prefix, "node_modules", ".bin");
mkdirSync(binDir, { recursive: true });
for (const spec of packages) {
  const { name, version } = parseSpec(spec);
  const command = name.split("/").pop();
  const versionText = command + " " + version;
  const bin = join(binDir, command);
  const lines = [
    "#!" + process.execPath,
    "if (process.argv.includes(\\"--version\\")) {",
    "  process.stdout.write(" + JSON.stringify(versionText + "\\n") + ");",
    "  process.exit(0);",
    "}",
    "process.exit(0);",
    "",
  ];
  writeFileSync(bin, lines.join("\\n"));
  chmodSync(bin, 0o755);
}
process.exit(0);
`;
}

function writeFakeNpm(binDir) {
  return writeExecutable(join(binDir, "npm"), fakeNpmSource());
}

function syncEntry(pluginId, harness) {
  return {
    pluginId,
    pluginVersion: "0.1.0",
    harness: {
      args: [],
      versionArgs: ["--version"],
      supportsOnlyA: false,
      ...harness,
    },
  };
}

/**
 * Start host/host.mjs with an isolated HOME and a minimal PATH containing only
 * the test's fake tool directory (so real npm/bash cannot be picked up).
 */
function startHost({ home, pathDir, env = {} }) {
  const child = spawn(process.execPath, [hostScriptPath], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: pathDir,
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let sequence = 0;
  const pending = new Map();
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

  const request = (method, params = {}, { timeoutMs = 60000 } = {}) =>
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

  return { request, stop, child, stderr: () => stderr };
}

test(
  "host harness.install installs npm packages into the managed dir and PATH discovery finds the CLI",
  { skip: skipOnWindows, timeout: 120000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-install-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFakeNpm(binDir);

    const pluginId = "official.harness-fake";
    const harnessId = "fake-harness";
    const managedRoot = join(home, ".acp-remote", "harness-tools");
    const managedDir = join(managedRoot, pluginId, harnessId);
    const managedBin = join(managedDir, "node_modules", ".bin");
    const npmLog = join(home, "fake-npm-log.json");
    const homeBin = join(home, ".local", "bin");
    mkdirSync(homeBin, { recursive: true });
    const homeTool = writeExecutable(join(homeBin, "home-tool"), versionStubSource("home-tool 9.9.9"));
    const braceTool = writeExecutable(join(homeBin, "brace-tool"), versionStubSource("brace-tool 8.8.8"));
    const tildeTool = writeExecutable(join(homeBin, "tilde-tool"), versionStubSource("tilde-tool 7.7.7"));
    const noExecTool = join(homeBin, "noexec-tool");
    writeFileSync(noExecTool, versionStubSource("noexec-tool 1.0.0"));
    chmodSync(noExecTool, 0o644);
    // Host-level env file: its secret is not passed to npm, while an
    // allowlisted npm_config_* variable is forwarded and redacted on failure.
    mkdirSync(join(home, ".acp-remote"), { recursive: true });
    writeFileSync(
      join(home, ".acp-remote", "env"),
      [
        "ENVFILE_SECRET=env-file-secret-789",
        "NPM_CONFIG_ENVFILE_TOKEN=env-file-token-abc",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );

    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.stop();
      rmSync(home, { recursive: true, force: true });
    });

    const host = startHost({
      home,
      pathDir: binDir,
      env: {
        // Keep the fake npm first on PATH while retaining the basic POSIX
        // utilities that a login shell's /etc/profile and installer scripts
        // expect on CI runners.
        PATH: `${binDir}:/usr/bin:/bin`,
        NPM_CONFIG_FAKE_LOG: npmLog,
        NPM_CONFIG_FAKE_TOKEN: "npm-config-secret-456",
        FAKE_HARNESS_SECRET: "host-secret-value-123",
        ACP_REMOTE_LOCALE: "en",
      },
    });
    hosts.push(host);

    const hello = await host.request("hello");
    assert.equal(hello.protocol, 2);
    assert.equal(hello.hostVersion, "0.8.0");
    assert.equal(hello.capabilities.harnessInstall, true);
    assert.equal(Object.prototype.hasOwnProperty.call(hello.capabilities, "harnessSync"), false);

    const synced = await host.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, {
          id: harnessId,
          kind: harnessId,
          name: "Fake Harness",
          command: "fake-harness",
        }),
        syncEntry(pluginId, {
          id: "managed-harness",
          kind: "managed-harness",
          name: "Managed Harness",
          command: "fake-harness",
          environment: "managed",
        }),
        syncEntry(pluginId, {
          id: "priority-harness",
          kind: "priority-harness",
          name: "Priority Harness",
          command: "priority-harness",
          environment: "auto",
        }),
        syncEntry(pluginId, {
          id: "script-harness",
          kind: "script-harness",
          name: "Script Harness",
          command: "script-harness",
          environment: "auto",
        }),
        syncEntry(pluginId, {
          id: "home-tool",
          kind: "home-tool",
          name: "Home Tool",
          command: "$HOME/.local/bin/home-tool",
        }),
        syncEntry(pluginId, {
          id: "brace-tool",
          kind: "brace-tool",
          name: "Brace Tool",
          command: "${HOME}/.local/bin/brace-tool",
        }),
        syncEntry(pluginId, {
          id: "tilde-tool",
          kind: "tilde-tool",
          name: "Tilde Tool",
          command: "~/.local/bin/tilde-tool",
        }),
        syncEntry(pluginId, {
          id: "dir-command",
          kind: "dir-command",
          name: "Directory Command",
          command: "$HOME/.local/bin",
        }),
        syncEntry(pluginId, {
          id: "noexec-command",
          kind: "noexec-command",
          name: "Non-executable Command",
          command: "$HOME/.local/bin/noexec-tool",
        }),
      ],
    });
    assert.deepEqual(synced, {
      ok: true,
      harnesses: [
        harnessId,
        "managed-harness",
        "priority-harness",
        "script-harness",
        "home-tool",
        "brace-tool",
        "tilde-tool",
        "dir-command",
        "noexec-command",
      ],
    });

    const before = await host.request("harness.list");
    const beforeById = new Map(before.harnesses.map((harness) => [harness.id, harness]));
    const missing = beforeById.get(harnessId);
    assert.equal(missing.available, false);
    assert.match(missing.error, /Command not found: fake-harness/);
    const managedMissing = beforeById.get("managed-harness");
    assert.equal(managedMissing.available, false);
    assert.match(managedMissing.error, /ACP Remote managed tools/);
    assert.equal(beforeById.get("priority-harness").available, false);
    const dirCommand = beforeById.get("dir-command");
    assert.equal(dirCommand.available, false, "a directory is not runnable as a Harness");
    assert.match(dirCommand.error, /Command is a directory/);
    const noExecCommand = beforeById.get("noexec-command");
    assert.equal(noExecCommand.available, false, "a non-executable file is not runnable");
    assert.match(noExecCommand.error, /not executable/);

    // Command-type Harness command paths expand $HOME, ${HOME} and a leading ~/
    // without a shell, so tools outside PATH can still be addressed.
    for (const [id, expectedPath, expectedVersion] of [
      ["home-tool", homeTool, "home-tool 9.9.9"],
      ["brace-tool", braceTool, "brace-tool 8.8.8"],
      ["tilde-tool", tildeTool, "tilde-tool 7.7.7"],
    ]) {
      const found = beforeById.get(id);
      assert.equal(found.available, true, id);
      assert.equal(found.command, expectedPath, id);
      assert.equal(found.version, expectedVersion, id);
    }

    // Strict package-spec validation happens before npm or disk side effects.
    const invalidSpecs = [
      "pkg; rm -rf /",
      "--prefix",
      "https://evil.example/pkg.tgz",
      "file:./local-pkg",
      "../local-pkg",
      "pkg with space",
      "@scope/pkg@1.0.0; rm -rf /",
      "pkg@1.0.0 --global",
      "pkg@1.0.0|id",
    ];
    for (const spec of invalidSpecs) {
      await assert.rejects(
        host.request("harness.install", { pluginId, harnessId, packages: [spec] }),
        (error) => {
          assert.equal(error.code, "EINVAL", spec);
          assert.match(error.message, /invalid package spec:/, error.message);
          assert.ok(error.message.includes(spec), `message should include ${spec}: ${error.message}`);
          return true;
        },
        `should reject package spec ${JSON.stringify(spec)}`,
      );
    }
    for (const packages of [
      [],
      Array.from({ length: 9 }, (_, index) => `pkg-${index}`),
      ["x".repeat(201)],
      [123],
      "not-an-array",
      undefined,
    ]) {
      await assert.rejects(
        host.request("harness.install", { pluginId, harnessId, packages }),
        (error) => {
          assert.equal(error.code, "EINVAL", JSON.stringify(packages));
          assert.match(error.message, /harness\.install\.packages/, error.message);
          return true;
        },
        `should reject packages ${JSON.stringify(packages)}`,
      );
    }
    await assert.rejects(
      host.request("harness.install", { pluginId: "../evil", harnessId, packages: ["fake-harness"] }),
      (error) => {
        assert.equal(error.code, "EINVAL");
        assert.match(error.message, /pluginId/);
        return true;
      },
    );
    await assert.rejects(
      host.request("harness.install", { pluginId, harnessId: "bad/id", packages: ["fake-harness"] }),
      (error) => {
        assert.equal(error.code, "EINVAL");
        assert.match(error.message, /harnessId/);
        return true;
      },
    );
    assert.equal(existsSync(npmLog), false, "rejected requests must not invoke npm");
    assert.equal(existsSync(managedDir), false, "rejected requests must not create the managed dir");

    // A failed first install removes the freshly created managed directory so
    // a partial node_modules/.bin cannot be picked up by PATH discovery.
    await assert.rejects(
      host.request("harness.install", { pluginId, harnessId, packages: ["fail-package@1.0.0"] }),
      (error) => {
        assert.equal(error.code, "EINTERNAL");
        assert.match(error.message, /Failed to install Harness packages/);
        return true;
      },
    );
    assert.equal(
      existsSync(managedDir),
      false,
      "a failed first install cleans up its newly created managed directory",
    );

    const packages = ["fake-harness@1.2.3", "@acme/tool@latest"];
    const installed = await host.request("harness.install", { pluginId, harnessId, packages });
    assert.deepEqual(installed, { ok: true, dir: managedDir, packages });
    assert.ok(existsSync(join(managedBin, "fake-harness")));
    assert.ok(existsSync(join(managedBin, "tool")));

    const npmInvocation = JSON.parse(readFileSync(npmLog, "utf8"));
    assert.deepEqual(npmInvocation.argv, [
      "install",
      "--prefix",
      managedDir,
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      ...packages,
    ]);
    assert.equal(npmInvocation.cwd, managedDir);
    assert.equal(
      npmInvocation.injectedSecret,
      null,
      "variables from ~/.acp-remote/env (and arbitrary Host secrets) are not passed to npm",
    );
    assert.equal(
      npmInvocation.npmConfigToken,
      "npm-config-secret-456",
      "necessary npm_config_* variables are still forwarded",
    );
    assert.equal(
      npmInvocation.envFileSecret,
      null,
      "secret variables from ~/.acp-remote/env are not passed to npm",
    );
    assert.equal(
      npmInvocation.envFileToken,
      "env-file-token-abc",
      "allowlisted npm_config_* variables from the env file are forwarded",
    );
    assert.equal(
      npmInvocation.nodeUseEnvProxy,
      "0",
      "npm uses its own proxy handling instead of Node's incompatible env-proxy hook",
    );

    const listed = await host.request("harness.list");
    const listedById = new Map(listed.harnesses.map((harness) => [harness.id, harness]));
    const installedHarness = listedById.get(harnessId);
    assert.equal(installedHarness.available, true);
    assert.equal(installedHarness.command, join(managedBin, "fake-harness"));
    assert.equal(installedHarness.version, "fake-harness 1.2.3");

    const managedInstall = await host.request("harness.install", {
      pluginId,
      harnessId: "managed-harness",
      packages: ["fake-harness@1.2.3"],
      // Keep this subprocess test offline. The Harness still uses the
      // managed command environment, while npm itself uses the test's fake
      // system runtime for installation.
      environment: "system",
    });
    assert.equal(managedInstall.ok, true);
    const afterManaged = await host.request("harness.list");
    const managedHarness = new Map(afterManaged.harnesses.map((harness) => [harness.id, harness])).get("managed-harness");
    assert.equal(managedHarness.available, true);
    assert.equal(managedHarness.environment, "managed");

    await host.request("harness.install", {
      pluginId,
      harnessId: "priority-harness",
      packages: ["priority-harness@1.2.3"],
    });
    const systemPriority = writeExecutable(
      join(binDir, "priority-harness"),
      versionStubSource("priority-harness 9.9.9"),
    );
    const afterPriority = await host.request("harness.list");
    const priorityHarness = new Map(afterPriority.harnesses.map((harness) => [harness.id, harness])).get("priority-harness");
    const priorityManagedBin = join(managedRoot, pluginId, "priority-harness", "node_modules", ".bin");
    assert.equal(priorityHarness.available, true);
    assert.equal(priorityHarness.command, join(priorityManagedBin, "priority-harness"));
    assert.equal(priorityHarness.version, "priority-harness 1.2.3");
    assert.equal(installedHarness.error, undefined);

    const scriptInstall = await host.request("harness.install", {
      pluginId,
      harnessId: "script-harness",
      packages: [],
      command: "mkdir -p \"$HOME/.local/bin\" && printf '#!/bin/sh\\nexit 0\\n' > \"$HOME/.local/bin/script-harness\" && chmod +x \"$HOME/.local/bin/script-harness\"",
    });
    assert.equal(scriptInstall.ok, true);
    const afterScript = await host.request("harness.list");
    const scriptHarness = new Map(afterScript.harnesses.map((harness) => [harness.id, harness])).get("script-harness");
    assert.equal(scriptHarness.available, true);

    // A failed npm run reports EINTERNAL with the sanitized/truncated output
    // tail and the target directory, without removing the existing install.
    await assert.rejects(
      host.request("harness.install", { pluginId, harnessId, packages: ["fail-package@1.0.0"] }),
      (error) => {
        assert.equal(error.code, "EINTERNAL");
        assert.ok(error.message.includes(managedDir), `message should include dir: ${error.message.slice(0, 200)}`);
        assert.ok(error.message.includes("END_MARKER"), "error should keep the npm output tail");
        assert.equal(error.message.includes("BEGIN_MARKER"), false, "error output should be truncated");
        assert.equal(error.message.includes("\u001b"), false, "ANSI escapes should be stripped");
        assert.equal(
          error.message.includes("host-secret-value-123"),
          false,
          "Host secrets are not passed to npm or echoed",
        );
        assert.equal(
          error.message.includes("npm-config-secret-456"),
          false,
          "secret-like npm_config values are redacted from output",
        );
        assert.ok(error.message.includes("LEAK_SECRET=absent"));
        assert.ok(error.message.includes("LEAK_TOKEN=[redacted]"));
        assert.equal(error.message.includes("env-file-secret-789"), false);
        assert.equal(error.message.includes("env-file-token-abc"), false);
        assert.ok(error.message.includes("LEAK_ENVFILE_SECRET=absent"));
        assert.ok(error.message.includes("LEAK_ENVFILE_TOKEN=[redacted]"));
        assert.ok(error.message.length < 3000, `error message too long: ${error.message.length}`);
        return true;
      },
    );
    assert.ok(
      existsSync(join(managedBin, "fake-harness")),
      "a failed install must not remove the previous successful install",
    );
    const afterFailure = await host.request("harness.list");
    const stillInstalled = afterFailure.harnesses.find((harness) => harness.id === harnessId);
    assert.equal(stillInstalled.available, true);
    assert.equal(stillInstalled.version, "fake-harness 1.2.3");
  },
);

test(
  "host startup prepends managed Harness bins to PATH so installed CLIs survive a restart",
  { skip: skipOnWindows, timeout: 120000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-restart-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFakeNpm(binDir);
    const pluginId = "official.harness-fake";
    const harnessId = "fake-harness";
    const managedBin = join(
      home,
      ".acp-remote",
      "harness-tools",
      pluginId,
      harnessId,
      "node_modules",
      ".bin",
    );

    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.stop();
      rmSync(home, { recursive: true, force: true });
    });

    const first = startHost({ home, pathDir: binDir, env: { ACP_REMOTE_LOCALE: "en" } });
    hosts.push(first);
    const firstHello = await first.request("hello");
    assert.equal(firstHello.capabilities.harnessInstall, true);
    await first.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, {
          id: harnessId,
          kind: harnessId,
          name: "Fake Harness",
          command: "fake-harness",
        }),
      ],
    });
    const installed = await first.request("harness.install", {
      pluginId,
      harnessId,
      packages: ["fake-harness@2.0.0"],
    });
    assert.equal(installed.ok, true);
    await first.stop();

    // A new Host process has no harness.install call in this test: hello must
    // already see the command because main() scanned the managed tools dir.
    const second = startHost({ home, pathDir: binDir, env: { ACP_REMOTE_LOCALE: "en" } });
    hosts.push(second);
    const secondHello = await second.request("hello");
    const found = secondHello.harnesses.find((harness) => harness.id === harnessId);
    assert.equal(found.available, true);
    assert.equal(found.command, join(managedBin, "fake-harness"));
    assert.equal(found.version, "fake-harness 2.0.0");
  },
);

test(
  "host harness.install reports EUNSUPPORTED with a Chinese hint when npm is missing",
  { skip: skipOnWindows, timeout: 120000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-nonpm-home-"));
    // PATH points at an empty directory: no fake npm, no bash/sh fallback.
    const emptyBin = join(home, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });
    const pluginId = "official.harness-fake";
    const harnessId = "fake-harness";

    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.stop();
      rmSync(home, { recursive: true, force: true });
    });

    const host = startHost({ home, pathDir: emptyBin, env: { ACP_REMOTE_LOCALE: "zh-CN" } });
    hosts.push(host);
    const hello = await host.request("hello");
    assert.equal(hello.capabilities.harnessInstall, true);
    await host.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, {
          id: harnessId,
          kind: harnessId,
          name: "Fake Harness",
          command: "fake-harness",
          // Exercise the explicit system-runtime failure path. The default
          // auto mode intentionally prepares ACP Remote's managed Node.js.
          environment: "system",
        }),
      ],
    });
    await assert.rejects(
      host.request("harness.install", { pluginId, harnessId, packages: ["fake-harness@1.0.0"] }),
      (error) => {
        assert.equal(error.code, "EUNSUPPORTED");
        assert.match(error.message, /Host/);
        assert.match(error.message, /Node\.js\/npm/);
        assert.match(error.message, /请先安装/);
        return true;
      },
    );
    // Valid package-spec forms pass validation and reach the npm lookup; npm
    // is missing on this Host, so they all fail with EUNSUPPORTED.
    for (const packages of [
      ["fake-harness"],
      ["@scope/pkg"],
      ["pkg@1.2.3"],
      ["pkg@latest"],
      ["pkg@^1.2.3"],
      ["pkg@>=1.0.0"],
      ["@scope/pkg@1.2.3"],
    ]) {
      await assert.rejects(
        host.request("harness.install", { pluginId, harnessId, packages }),
        (error) => {
          assert.equal(error.code, "EUNSUPPORTED", JSON.stringify(packages));
          return true;
        },
        `valid package spec should reach npm lookup: ${JSON.stringify(packages)}`,
      );
    }
    assert.equal(
      existsSync(join(home, ".acp-remote", "harness-tools", pluginId, harnessId)),
      false,
      "no managed dir is created when npm is missing",
    );
  },
);
