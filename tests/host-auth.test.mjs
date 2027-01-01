// Host-side guided sign-in jobs (`harness.auth` / `harness.authInput` /
// `harness.authCancel`): real Host child process with a fake login command,
// streamed output, ANSI stripping, secret redaction, stdin forwarding, cancel,
// failure reporting, and managed Profile environment seeding.

import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  credentialScopeDigest,
  expectedCredentialDir,
  expectedProfileDir,
  harnessSyncEntry,
  startHostRpc,
  writeExecutable,
} from "./helpers.mjs";

const skipOnWindows = process.platform === "win32";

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
    'if (/logout/i.test(mode)) { console.log("SIGNED_OUT=1"); process.exit(0); }',
    'if (mode === "--write-auth") {',
    '  const authPath = require("node:path").join(codexHome, "auth.json");',
    '  const tmpPath = authPath + ".tmp";',
    '  fs.writeFileSync(tmpPath, JSON.stringify({ tokens: { access_token: "login-profile-token" } }) + "\\n");',
    '  fs.renameSync(tmpPath, authPath);',
    '  console.log("WROTE_AUTH=1");',
    '  process.exit(0);',
    '}',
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

function startHost({ home, binDir }) {
  return startHostRpc({
    home,
    pathDir: binDir,
    locale: "en",
    env: { NO_BROWSER: "1" },
  });
}

async function waitForProgress(host, match, timeoutMs = 8000) {
  const message = await host.waitForNotification(
    (item) => item.method === "harness.authProgress" && match(item.params),
    { timeoutMs, label: "harness.authProgress" },
  );
  return message.params;
}

function authChunks(host, loginId, phase) {
  return host.notifications
    .filter(
      (item) =>
        item.method === "harness.authProgress" &&
        item.params.loginId === loginId &&
        item.params.phase === phase,
    )
    .map((item) => item.params.chunk || "")
    .join("");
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
    assert.equal(hello.capabilities.harnessCredentials, true);

    const pluginId = "test.auth-host";
    const harness = harnessSyncEntry(pluginId, {
      id: "fake",
      kind: "fake",
      name: "Fake Harness",
      command: "fake-harness",
      environment: "system",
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

    const first = await waitForProgress(
      host,
      (item) => item.loginId === loginId && item.phase === "running" && /SECRET=/.test(item.chunk || ""),
    );
    assert.equal(first.pluginId, pluginId);
    assert.equal(first.harnessId, "fake");
    assert.equal(first.methodId, "test-login");
    const output = authChunks(host, loginId, "running");
    assert.match(output, /https:\/\/example\.test\/device/);
    assert.match(output, /CODE: TEST-1234/);
    assert.doesNotMatch(output, /\u001b\[/);
    assert.match(output, /SECRET=\[redacted\]/);
    assert.doesNotMatch(output, /secret-value-987654/);

    const input = await host.request("harness.authInput", { loginId, input: "AUTH-CODE-42" });
    assert.deepEqual(input, { ok: true });
    await waitForProgress(
      host,
      (item) => item.loginId === loginId && item.phase === "running" && /INPUT:AUTH-CODE-42/.test(item.chunk || ""),
    );

    const cancelled = await host.request("harness.authCancel", { loginId });
    assert.deepEqual(cancelled, { ok: true });
    const final = await waitForProgress(
      host,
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
        harnessSyncEntry(pluginId, {
          id: "fake",
          kind: "fake",
          name: "Fake Harness",
          command: "fake-harness",
          environment: "system",
        }),
      ],
    });

    for (const credentialRef of ["", "   ", "x".repeat(201), "bad\0ref", "bad\rref", "bad\nref", 42]) {
      await assert.rejects(
        host.request("harness.auth", {
          pluginId,
          harnessId: "fake",
          methodId: "test-login",
          command: "fake-login",
          credentialRef,
        }),
        (error) => {
          assert.equal(error.code, "EINVAL");
          assert.match(error.message, /credentialRef/i);
          return true;
        },
      );
    }
    await assert.rejects(
      host.request("session.create", {
        harnessId: "fake",
        cwd: home,
        credentialRef: "",
      }),
      (error) => {
        assert.equal(error.code, "EINVAL");
        assert.match(error.message, /credentialRef/i);
        return true;
      },
    );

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
    const failed = await waitForProgress(
      host,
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
        harnessSyncEntry(pluginId, {
          id: "codex",
          kind: "codex",
          name: "Fake Codex",
          command: "fake-harness",
          environment: "system",
        }),
      ],
    });
    const profileId = "codex-login-profile";
    const expectedDir = expectedProfileDir(home, profileId);
    const credentialRef = "codex-managed-login";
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
      credentialRef,
    });
    const final = await waitForProgress(
      host,
      (item) => item.loginId === loginId && item.phase === "succeeded",
    );
    assert.equal(final.phase, "succeeded");
    const output = authChunks(host, loginId, "running");
    assert.match(output, new RegExp(`CODEX_HOME=${expectedDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(output, /CONFIG_PRESENT=1/);
    assert.equal(existsSync(join(expectedDir, "config.toml")), true);
    assert.equal(existsSync(join(expectedDir, "auth.json")), true);
    assert.equal(readFileSync(join(expectedDir, "config.toml"), "utf8"), 'model_provider = "custom"\n');
  },
);

test(
  "Host harness.auth treats logout commands case-insensitively and clears the shared scope",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-host-auth-logout-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeExecutable(join(binDir, "fake-harness"), `#!${process.execPath}\nconsole.log("fake-harness 1.0.0");\n`);
    writeExecutable(join(binDir, "fake-login"), fakeLoginSource());
    const host = startHost({ home, binDir });
    t.after(() => host.stop());

    const pluginId = "test.auth-host-logout";
    await host.request("harness.sync", {
      harnesses: [
        harnessSyncEntry(pluginId, {
          id: "codex",
          kind: "codex",
          name: "Fake Codex",
          command: "fake-harness",
          environment: "system",
        }),
      ],
    });

    const profileId = "logout-case-profile";
    const credentialRef = "logout-case-ref";
    const canonicalPath = join(expectedCredentialDir(home, "codex", credentialRef), "auth.json");
    const profileDir = expectedProfileDir(home, profileId);

    // Seed the scope through a successful guided login, then log out with a
    // mixed-case argument: logout detection must be case-insensitive.
    const login = await host.request("harness.auth", {
      pluginId,
      harnessId: "codex",
      methodId: "chatgpt-login",
      command: "fake-login",
      args: ["--write-auth"],
      profileId,
      credentialRef,
      wait: true,
      timeoutMs: 5000,
    });
    assert.equal(login.ok, true);
    assert.equal(login.phase, "succeeded");
    assert.match(login.output, /WROTE_AUTH=1/);
    assert.equal(existsSync(canonicalPath), true);
    assert.equal(existsSync(join(profileDir, "auth.json")), true);

    // A successful logout command (case-insensitive argument) clears the
    // canonical credential and bound Profile, keeping markers.
    const logout = await host.request("harness.auth", {
      pluginId,
      harnessId: "codex",
      methodId: "chatgpt-logout",
      command: "fake-login",
      args: ["LoGoUt"],
      profileId,
      credentialRef,
      wait: true,
      timeoutMs: 5000,
    });
    assert.equal(logout.ok, true);
    assert.equal(logout.phase, "succeeded");
    assert.match(logout.output, /SIGNED_OUT=1/);
    assert.equal(existsSync(canonicalPath), false);
    assert.equal(existsSync(join(profileDir, "auth.json")), false);
    assert.equal(
      readFileSync(join(profileDir, ".acp-remote-codex-credentials"), "utf8").trim(),
      credentialScopeDigest("codex", credentialRef),
    );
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
        harnessSyncEntry(pluginId, {
          id: "fake",
          kind: "fake",
          name: "Fake Harness",
          command: "fake-harness",
          environment: "system",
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
