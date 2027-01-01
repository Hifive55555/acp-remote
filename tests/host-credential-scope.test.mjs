// End-to-end Host credential-scope tests: real Host subprocess, isolated
// Codex Profiles and session lifecycle logout detection (ACP prompt, process
// exit, session close and session.create failure cleanup).

import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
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

function fakeAcpAgentSource() {
  return [
    `#!${process.execPath}`,
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    'const readline = require("node:readline");',
    'const mode = process.env.CRED_AGENT_MODE || process.argv[2] || "--noop";',
    'const codexHome = process.env.CODEX_HOME || "";',
    'const authPath = codexHome ? path.join(codexHome, "auth.json") : "";',
    'const unlinkAuth = () => { try { if (authPath) fs.unlinkSync(authPath); } catch {} };',
    'const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");',
    'if (process.argv.includes("--version")) { console.log("cred-agent 1.0.0"); process.exit(0); }',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  const trimmed = line.trim();',
    '  if (!trimmed) return;',
    '  let msg;',
    '  try { msg = JSON.parse(trimmed); } catch { return; }',
    '  if (typeof msg.method !== "string") return;',
    '  const id = msg.id;',
    '  if (msg.method === "initialize") {',
    '    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentInfo: { name: "cred-agent", version: "1.0.0" }, agentCapabilities: {}, authMethods: [] } });',
    "    return;",
    "  }",
    '  if (msg.method === "session/new") {',
    '    if (mode === "--unlink-on-new") {',
    "      unlinkAuth();",
    '      send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Authentication required" } });',
    "      return;",
    "    }",
    '    send({ jsonrpc: "2.0", id, result: { sessionId: "cred-session-1", configOptions: [] } });',
    "    return;",
    "  }",
    '  if (msg.method === "session/prompt") {',
    '    if (mode === "--unlink-on-prompt-exit") {',
    "      unlinkAuth();",
    "      process.exit(0);",
    "    }",
    '    if (mode === "--unlink-on-prompt") unlinkAuth();',
    '    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });',
    "    return;",
    "  }",
    '  if (msg.method === "session/close") {',
    '    if (mode === "--unlink-on-close") unlinkAuth();',
    '    send({ jsonrpc: "2.0", id, result: {} });',
    "    return;",
    "  }",
    '  if (id !== undefined) send({ jsonrpc: "2.0", id, result: {} });',
    "});",
    'process.stdin.on("end", () => process.exit(0));',
    "",
  ].join("\n");
}

function prepareHome() {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-credential-scope-home-"));
  const binDir = join(home, "bin");
  const workspace = join(home, "workspace");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), 'model_provider = "custom"\n');
  writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"host-token"}}\n');
  const agentScriptPath = writeExecutable(join(binDir, "cred-agent.cjs"), fakeAcpAgentSource());
  return { home, binDir, workspace, agentScriptPath };
}

function assertCredentialLinked(profileDir, canonicalPath, kind, credentialRef, content) {
  const fileName = kind === "dsh" ? ".credentials.yaml" : "auth.json";
  const markerName =
    kind === "dsh" ? ".acp-remote-dsh-credentials" : ".acp-remote-codex-credentials";
  const profileCredential = join(profileDir, fileName);
  assert.equal(readFileSync(profileCredential, "utf8"), content);
  assert.equal(readFileSync(canonicalPath, "utf8"), content);
  assert.equal(statSync(profileCredential).ino, statSync(canonicalPath).ino);
  assert.equal(
    readFileSync(join(profileDir, markerName), "utf8").trim(),
    credentialScopeDigest(kind, credentialRef),
  );
}

test(
  "Codex sessions share canonical credentials and prompt-time logout clears every bound Profile",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const { home, workspace, agentScriptPath } = prepareHome();
    const host = startHostRpc({ home, locale: "en", env: { NO_BROWSER: "1" } });
    t.after(() => host.stop());
    const hello = await host.request("hello");
    assert.equal(hello.capabilities.harnessCredentials, true);

    const pluginId = "test.credential-scope-prompt";
    await host.request("harness.sync", {
      harnesses: [
        harnessSyncEntry(pluginId, {
          id: "codex",
          kind: "codex",
          name: "Credential codex",
          command: process.execPath,
          args: [agentScriptPath],
          versionArgs: [agentScriptPath, "--version"],
          environment: "system",
        }),
      ],
    });

    const credentialRef = "session-shared";
    const canonicalDir = expectedCredentialDir(home, "codex", credentialRef);
    const canonicalPath = join(canonicalDir, "auth.json");
    const digest = credentialScopeDigest("codex", credentialRef);

    const sessionA = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "session-profile-a",
      credentialRef,
      clientBridge: false,
    });
    const dirA = expectedProfileDir(home, "session-profile-a");
    assert.equal(sessionA.profile.directory, dirA);
    assertCredentialLinked(
      dirA,
      canonicalPath,
      "codex",
      credentialRef,
      '{"tokens":{"access_token":"host-token"}}\n',
    );
    assert.equal(readFileSync(join(dirA, "config.toml"), "utf8"), 'model_provider = "custom"\n');
    if (process.platform !== "win32") {
      assert.equal(statSync(canonicalDir).mode & 0o777, 0o700);
      assert.equal(statSync(canonicalPath).mode & 0o777, 0o600);
    }

    const sessionB = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "session-profile-b",
      credentialRef,
      clientBridge: false,
    });
    const dirB = expectedProfileDir(home, "session-profile-b");
    assert.equal(statSync(join(dirA, "auth.json")).ino, statSync(canonicalPath).ino);
    assert.equal(statSync(join(dirB, "auth.json")).ino, statSync(canonicalPath).ino);

    // A normal close with credentials intact never logs the scope out.
    await host.request("session.close", { sessionId: sessionA.sessionId });
    assert.equal(existsSync(canonicalPath), true);
    assert.equal(existsSync(join(dirA, "auth.json")), true);
    assert.equal(existsSync(join(dirB, "auth.json")), true);

    // A Codex session that deletes auth.json during a turn logs out the whole
    // credential scope once the prompt completes.
    const sessionC = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "session-profile-c",
      credentialRef,
      env: { CRED_AGENT_MODE: "--unlink-on-prompt" },
      clientBridge: false,
    });
    const dirC = expectedProfileDir(home, "session-profile-c");
    assert.equal(statSync(join(dirC, "auth.json")).ino, statSync(canonicalPath).ino);
    const prompt = await host.request("session.prompt", {
      sessionId: sessionC.sessionId,
      text: "log out",
    });
    assert.equal(prompt.stopReason, "end_turn");
    assert.equal(existsSync(canonicalPath), false);
    for (const dir of [dirA, dirB, dirC]) {
      assert.equal(existsSync(join(dir, "auth.json")), false);
      assert.equal(
        readFileSync(join(dir, ".acp-remote-codex-credentials"), "utf8").trim(),
        digest,
      );
    }
    assert.equal(existsSync(join(canonicalDir, ".initialized")), true);

    await host.request("session.close", { sessionId: sessionB.sessionId });
    await host.request("session.close", { sessionId: sessionC.sessionId });
    assert.equal(existsSync(canonicalPath), false);
    assert.equal(existsSync(join(dirA, "auth.json")), false);
  },
);

test(
  "session.create failure, session.close and process exit detect Codex logout and clear shared credentials",
  { skip: skipOnWindows, timeout: 30000 },
  async (t) => {
    const { home, workspace, agentScriptPath } = prepareHome();
    const host = startHostRpc({ home, locale: "en", env: { NO_BROWSER: "1" } });
    t.after(() => host.stop());
    await host.request("hello");
    const pluginId = "test.credential-scope-lifecycle";
    await host.request("harness.sync", {
      harnesses: [
        harnessSyncEntry(pluginId, {
          id: "codex",
          kind: "codex",
          name: "Credential codex",
          command: process.execPath,
          args: [agentScriptPath],
          versionArgs: [agentScriptPath, "--version"],
          environment: "system",
        }),
      ],
    });

    // 1. session.create failure cleanup.
    const failRef = "fail-scope";
    const failCanonical = join(expectedCredentialDir(home, "codex", failRef), "auth.json");
    const failOtherDir = expectedProfileDir(home, "fail-other");
    const failActiveDir = expectedProfileDir(home, "fail-active");
    const failOther = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "fail-other",
      credentialRef: failRef,
      clientBridge: false,
    });
    assert.equal(existsSync(failCanonical), true);
    assert.equal(existsSync(join(failOtherDir, "auth.json")), true);
    await assert.rejects(
      host.request("session.create", {
        harnessId: "codex",
        cwd: workspace,
        profileId: "fail-active",
        credentialRef: failRef,
        env: { CRED_AGENT_MODE: "--unlink-on-new" },
        clientBridge: false,
      }),
      /Authentication required|EACP_RPC|failed/i,
    );
    assert.equal(existsSync(failCanonical), false);
    assert.equal(existsSync(join(failOtherDir, "auth.json")), false);
    assert.equal(existsSync(join(failActiveDir, "auth.json")), false);
    assert.equal(
      readFileSync(join(failActiveDir, ".acp-remote-codex-credentials"), "utf8").trim(),
      credentialScopeDigest("codex", failRef),
    );
    await host.request("session.close", { sessionId: failOther.sessionId });

    // 2. session.close cleanup after codex-acp removes auth.json.
    const closeRef = "close-scope";
    const closeCanonical = join(expectedCredentialDir(home, "codex", closeRef), "auth.json");
    const closeOtherDir = expectedProfileDir(home, "close-other");
    const closeActiveDir = expectedProfileDir(home, "close-active");
    const closeOther = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "close-other",
      credentialRef: closeRef,
      clientBridge: false,
    });
    const closeActive = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "close-active",
      credentialRef: closeRef,
      env: { CRED_AGENT_MODE: "--unlink-on-close" },
      clientBridge: false,
    });
    assert.equal(existsSync(closeCanonical), true);
    assert.equal(existsSync(join(closeOtherDir, "auth.json")), true);
    assert.equal(existsSync(join(closeActiveDir, "auth.json")), true);
    await host.request("session.close", { sessionId: closeActive.sessionId });
    assert.equal(existsSync(closeCanonical), false);
    assert.equal(existsSync(join(closeOtherDir, "auth.json")), false);
    assert.equal(existsSync(join(closeActiveDir, "auth.json")), false);
    assert.equal(existsSync(join(closeOtherDir, ".acp-remote-codex-credentials")), true);
    await host.request("session.close", { sessionId: closeOther.sessionId });

    // 3. Harness process exit cleanup.
    const exitRef = "exit-scope";
    const exitCanonical = join(expectedCredentialDir(home, "codex", exitRef), "auth.json");
    const exitOtherDir = expectedProfileDir(home, "exit-other");
    const exitActiveDir = expectedProfileDir(home, "exit-active");
    const exitOther = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "exit-other",
      credentialRef: exitRef,
      clientBridge: false,
    });
    const exitActive = await host.request("session.create", {
      harnessId: "codex",
      cwd: workspace,
      profileId: "exit-active",
      credentialRef: exitRef,
      env: { CRED_AGENT_MODE: "--unlink-on-prompt-exit" },
      clientBridge: false,
    });
    assert.equal(existsSync(exitCanonical), true);
    assert.equal(existsSync(join(exitOtherDir, "auth.json")), true);
    assert.equal(existsSync(join(exitActiveDir, "auth.json")), true);
    await assert.rejects(
      host.request("session.prompt", { sessionId: exitActive.sessionId, text: "trigger exit" }),
      (error) => {
        assert.equal(error.code, "EACP_DISCONNECTED");
        return true;
      },
    );
    await host.waitFor(() => !existsSync(exitCanonical), {
      timeoutMs: 5000,
      label: "canonical removed after process exit",
    });
    assert.equal(existsSync(join(exitOtherDir, "auth.json")), false);
    assert.equal(existsSync(join(exitActiveDir, "auth.json")), false);
    // Other sessions/processes in the same scope remain usable.
    await host.request("session.close", { sessionId: exitOther.sessionId });
  },
);
