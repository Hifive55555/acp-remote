// End-to-end Controller + real local Host + fake Codex ACP/CLI regression for
// shared credential scopes:
// guided login -> model switch creates a route Profile -> prompt succeeds ->
// logout clears canonical + every route Profile -> stale Host auth does not
// resurrect -> relogin restores the shared login.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  defaultCredentialRef,
  defaultProfileId,
  profileIdForRoute,
} from "../electron/lib/harness-profiles.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const fixturePath = fileURLToPath(new URL("./fixtures/fake-codex-acp.mjs", import.meta.url));
const FRESH_TOKEN = "fresh-profile-token";
const STALE_HOST_TOKEN = "stale-host-token";

function credentialScopeDigest(kind, credentialRef) {
  const trimmed = typeof credentialRef === "string" ? credentialRef.trim() : "";
  const key = trimmed ? `ref:${trimmed}` : `kind:${kind}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

function expectedProfileDir(home, profileId) {
  const digest = createHash("sha256").update(profileId).digest("hex").slice(0, 32);
  return join(home, ".acp-remote", "profiles", digest);
}

function expectedCredentialDir(home, kind, credentialRef) {
  return join(home, ".acp-remote", "credentials", credentialScopeDigest(kind, credentialRef));
}

function authToken(path) {
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  return parsed?.tokens?.access_token ?? parsed?.OPENAI_API_KEY ?? null;
}

function profileModel(configOptions) {
  return (configOptions || []).find((option) => option.id === "model")?.currentValue ?? null;
}

function assistantText(conv) {
  return (conv?.messages || [])
    .filter((message) => message.role === "assistant")
    .flatMap((message) =>
      (message.blocks || [])
        .filter((block) => block.type === "text")
        .map((block) => block.text),
    )
    .join("");
}

function listFilesRecursive(root) {
  if (!existsSync(root)) return [];
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...listFilesRecursive(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function assertNoTokenLeak(root, token, label) {
  const needle = Buffer.from(token);
  for (const file of listFilesRecursive(root)) {
    assert.equal(
      readFileSync(file).includes(needle),
      false,
      `${label} leaked the credential token into ${file}`,
    );
  }
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

async function waitForChildExit(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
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
    }, timeoutMs);
    timer.unref?.();
    child.once("exit", finish);
  });
}

function assertProfileCredential(profileDir, canonicalPath, scopeDigest, { linked = true } = {}) {
  const profileAuth = join(profileDir, "auth.json");
  assert.equal(existsSync(profileAuth), true, `missing credential file in ${profileDir}`);
  assert.equal(authToken(profileAuth), FRESH_TOKEN);
  assert.equal(authToken(canonicalPath), FRESH_TOKEN);
  assert.equal(
    readFileSync(join(profileDir, ".acp-remote-codex-credentials"), "utf8").trim(),
    scopeDigest,
    "route Profile is bound to the shared credential scope",
  );
  if (linked && process.platform !== "win32") {
    assert.equal(
      statSync(profileAuth).ino,
      statSync(canonicalPath).ino,
      "route Profile shares the canonical auth.json inode",
    );
  }
  return profileAuth;
}

test(
  "Codex credential scope: guided login, route Profiles share the login, logout stays logged out, relogin restores",
  { timeout: 30000 },
  async (t) => {
    const scratch = mkdtempSync(join(tmpdir(), "acp-remote-codex-scope-"));
    const home = join(scratch, "home");
    const stateDir = join(scratch, "state");
    const workspace = join(scratch, "workspace");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(workspace, { recursive: true });

    const hostAuthPath = join(home, ".codex", "auth.json");
    const hostConfigPath = join(home, ".codex", "config.toml");
    writeFileSync(
      hostAuthPath,
      `${JSON.stringify(
        {
          auth_mode: "chatgpt",
          tokens: { access_token: STALE_HOST_TOKEN, refresh_token: "stale-refresh" },
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(hostConfigPath, 'model = "fake-model-a"\n');
    const earlier = new Date(Date.now() - 60_000);
    utimesSync(hostAuthPath, earlier, earlier);
    utimesSync(hostConfigPath, earlier, earlier);

    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    const harnessDescriptor = {
      id: "codex",
      kind: "codex",
      name: "Fake Codex",
      command: process.execPath,
      args: [fixturePath],
      versionArgs: [fixturePath, "--version"],
      environment: "system",
      supportsOnlyA: false,
    };
    const officialPluginsDir = writeMockHarnessPlugin({
      root: join(scratch, "official-plugins"),
      harnesses: [harnessDescriptor],
    });
    const statePath = join(stateDir, "state.json");
    const controller = new Controller({
      statePath,
      hostScriptPath,
      officialPluginsDir,
    });
    let hostChild = null;
    let disposed = false;
    t.after(async () => {
      try {
        await controller.disconnect("localhost");
      } catch {
        /* ignore */
      }
      if (!disposed) {
        disposed = true;
        controller.dispose();
      }
      await waitForChildExit(hostChild);
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previousUserProfile;
      rmSync(scratch, { recursive: true, force: true });
    });

    controller.load();
    const connected = await controller.connectProfile({ mode: "local" });
    assert.equal(connected.ok, true, connected.error);
    const rt = controller.connectionFor("localhost");
    assert.equal(rt?.status, "online");
    hostChild = rt.agent?.child || null;
    assert.equal(rt.info?.capabilities?.harnessCredentials, true);
    const harness = rt.info.harnesses.find((item) => item.id === "codex");
    assert.ok(harness, "the fake Codex plugin Harness reaches the local Host");
    assert.equal(harness.available, true, harness.error || "fake Codex Harness must be available");
    assert.equal(harness.kind, "codex");
    const pluginId = harness.pluginId || "official.mock-harness";

    const identity = { hostId: "localhost", pluginId, harnessId: harness.id };
    const expectedCredentialRef = defaultCredentialRef(identity);
    const expectedDefaultProfileId = defaultProfileId(identity);
    const routeBProfileId = profileIdForRoute({ ...identity, route: "fake-model-b" });
    const routeAProfileId = profileIdForRoute({ ...identity, route: "fake-model-a" });
    assert.notEqual(routeBProfileId, expectedDefaultProfileId);
    assert.notEqual(routeAProfileId, expectedDefaultProfileId);
    assert.notEqual(routeAProfileId, routeBProfileId);

    const scopeDigest = credentialScopeDigest("codex", expectedCredentialRef);
    const canonicalDir = expectedCredentialDir(home, "codex", expectedCredentialRef);
    const canonicalPath = join(canonicalDir, "auth.json");
    const defaultProfileDir = expectedProfileDir(home, expectedDefaultProfileId);
    const routeBProfileDir = expectedProfileDir(home, routeBProfileId);
    const routeAProfileDir = expectedProfileDir(home, routeAProfileId);
    const runAuth = (methodId, args) =>
      controller.runHarnessAuthCommand(
        { rt, override: null },
        "localhost",
        pluginId,
        harness,
        methodId,
        { command: process.execPath, args: [fixturePath, ...args] },
      );

    // 1. Guided login runs on the Host with the shared credential scope.
    const login = await runAuth("login", ["--login"]);
    assert.equal(login.ok, true, login.error);
    assert.equal(login.phase, "succeeded");
    assert.equal(login.exitCode, 0);
    assert.doesNotMatch(JSON.stringify(login), new RegExp(FRESH_TOKEN));
    assert.equal(authToken(canonicalPath), FRESH_TOKEN);
    assert.equal(existsSync(join(canonicalDir, ".initialized")), true);
    assertProfileCredential(defaultProfileDir, canonicalPath, scopeDigest);
    // The login only writes the shared credential scope; the Host user's
    // original ~/.codex/auth.json stays untouched.
    assert.equal(authToken(hostAuthPath), STALE_HOST_TOKEN);
    assert.equal(JSON.parse(readFileSync(hostAuthPath, "utf8")).tokens.refresh_token, "stale-refresh");
    // The credential token is not persisted in controller state or logs.
    controller.flush();
    assert.equal(existsSync(statePath), true, "controller state file is written");
    assertNoTokenLeak(stateDir, FRESH_TOKEN, "controller state/logs");

    // 2. Draft probing reads the default catalog, then a model change creates
    // and activates a new route Profile with the same credentialRef.
    const draftDefaults = await controller.configureNewConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    });
    assert.equal(draftDefaults.ok, true, draftDefaults.error);
    assert.equal(profileModel(draftDefaults.configOptions), "fake-model-a");

    const draftB = await controller.configureNewConversation(
      {
        harnessId: "codex",
        profileId: "localhost",
        localWorkspace: workspace,
        filesSide: "A",
        envAllow: "A",
      },
      [],
      { id: "model", currentValue: "fake-model-b" },
    );
    assert.equal(draftB.ok, true, draftB.error);
    assert.equal(profileModel(draftB.configOptions), "fake-model-b");

    const bindingAfterDraft = controller.harnessProfileBinding("localhost", harness);
    assert.equal(bindingAfterDraft.id, routeBProfileId);
    assert.notEqual(bindingAfterDraft.id, expectedDefaultProfileId);
    assert.equal(bindingAfterDraft.credentialRef, expectedCredentialRef);
    const profilesAfterDraft = controller.harnessProfilesFor("localhost", harness);
    assert.equal(profilesAfterDraft.length, 1);
    assert.equal(profilesAfterDraft[0].id, routeBProfileId);
    assert.equal(profilesAfterDraft[0].credentialRef, expectedCredentialRef);
    assert.equal(controller.state.conversations.length, 0, "draft probing does not create a conversation");

    // 3. The first conversation binds to the model-B route Profile and sends
    // a prompt through the shared fresh login.
    const createdB = await controller.createConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
      initialOptions: [{ id: "model", currentValue: "fake-model-b" }],
    });
    assert.equal(createdB.ok, true, createdB.error);
    const convB = controller.findConversation(createdB.id);
    assert.ok(convB);
    assert.equal(convB.status, "idle", convB.error || convB.statusText);
    assert.equal(convB.harnessProfileId, routeBProfileId);
    assert.notEqual(convB.harnessProfileId, expectedDefaultProfileId);
    assert.equal(convB.harnessCredentialRef, expectedCredentialRef);
    assert.equal(profileModel(convB.configOptions), "fake-model-b");
    assertProfileCredential(routeBProfileDir, canonicalPath, scopeDigest);

    const sentB = await controller.sendPrompt(createdB.id, "hello credential scope");
    assert.equal(sentB.ok, true, sentB.error);
    const convBIdle = await waitFor(() => {
      const conv = controller.findConversation(createdB.id);
      if (!conv || conv.status !== "idle") return null;
      if (!assistantText(conv).includes(`ok:${FRESH_TOKEN}:hello credential scope`)) return null;
      return conv;
    });
    assert.equal(convBIdle.error, null);
    assert.equal(convBIdle.errorInfo, null);
    assert.match(assistantText(convBIdle), new RegExp(`ok:${FRESH_TOKEN}:hello credential scope`));
    const lastAssistantB = convBIdle.messages.filter((message) => message.role === "assistant").at(-1);
    assert.equal(lastAssistantB?.turnStatus, "completed");

    // 4. A second route Profile (model A) shares the same login without
    // logging in again.
    const draftA = await controller.configureNewConversation(
      {
        harnessId: "codex",
        profileId: "localhost",
        localWorkspace: workspace,
        filesSide: "A",
        envAllow: "A",
      },
      [],
      { id: "model", currentValue: "fake-model-a" },
    );
    assert.equal(draftA.ok, true, draftA.error);
    assert.equal(profileModel(draftA.configOptions), "fake-model-a");
    const bindingAfterA = controller.harnessProfileBinding("localhost", harness);
    assert.equal(bindingAfterA.id, routeAProfileId);
    assert.equal(bindingAfterA.credentialRef, expectedCredentialRef);

    const createdA = await controller.createConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
      initialOptions: [{ id: "model", currentValue: "fake-model-a" }],
    });
    assert.equal(createdA.ok, true, createdA.error);
    const convA = controller.findConversation(createdA.id);
    assert.ok(convA);
    assert.equal(convA.status, "idle", convA.error || convA.statusText);
    assert.equal(convA.harnessProfileId, routeAProfileId);
    assert.notEqual(convA.harnessProfileId, routeBProfileId);
    assert.equal(convA.harnessCredentialRef, expectedCredentialRef);
    assert.equal(profileModel(convA.configOptions), "fake-model-a");
    assertProfileCredential(routeAProfileDir, canonicalPath, scopeDigest);
    assertProfileCredential(routeBProfileDir, canonicalPath, scopeDigest);

    const sentA = await controller.sendPrompt(createdA.id, "second route shares login");
    assert.equal(sentA.ok, true, sentA.error);
    const convAIdle = await waitFor(() => {
      const conv = controller.findConversation(createdA.id);
      if (!conv || conv.status !== "idle") return null;
      if (!assistantText(conv).includes(`ok:${FRESH_TOKEN}:second route shares login`)) return null;
      return conv;
    });
    assert.equal(convAIdle.error, null);
    assert.equal(convAIdle.errorInfo, null);
    assert.match(assistantText(convAIdle), new RegExp(`ok:${FRESH_TOKEN}:second route shares login`));

    // 5. Guided logout clears the canonical file and every route Profile in the
    // same scope, while leaving the Host user's old auth file untouched.
    const logout = await runAuth("logout", ["--logout"]);
    assert.equal(logout.ok, true, logout.error);
    assert.equal(logout.phase, "succeeded");
    assert.equal(logout.exitCode, 0);
    assert.equal(existsSync(canonicalPath), false, "logout removes the canonical auth.json");
    for (const [label, profileId] of [
      ["default", expectedDefaultProfileId],
      ["model-b route", routeBProfileId],
      ["model-a route", routeAProfileId],
    ]) {
      const profileDir = expectedProfileDir(home, profileId);
      assert.equal(
        existsSync(join(profileDir, "auth.json")),
        false,
        `logout removes the ${label} Profile auth.json`,
      );
      assert.equal(
        readFileSync(join(profileDir, ".acp-remote-codex-credentials"), "utf8").trim(),
        scopeDigest,
      );
    }
    assert.equal(authToken(hostAuthPath), STALE_HOST_TOKEN);

    // 6. The initialized scope must not revive the stale Host auth. The draft
    // probe and a new conversation both fail with an auth error, never the
    // stale token's "Internal error" and never a created session.
    const draftLoggedOut = await controller.configureNewConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    });
    assert.equal(draftLoggedOut.ok, false);
    assert.match(draftLoggedOut.error, /Authentication required/i);
    assert.doesNotMatch(draftLoggedOut.error, /Internal error/i);
    assert.equal(draftLoggedOut.errorInfo?.kind, "auth");

    const conversationsBeforeFailedCreate = controller.state.conversations.length;
    const failedCreate = await controller.createConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    });
    assert.equal(failedCreate.ok, false);
    assert.match(failedCreate.error, /Authentication required/i);
    assert.doesNotMatch(failedCreate.error, /Internal error/i);
    assert.equal(controller.state.conversations.length, conversationsBeforeFailedCreate + 1);
    const failedConv = controller.findConversation(failedCreate.id);
    assert.equal(failedConv.status, "error");
    assert.match(failedConv.error || "", /Authentication required/i);
    assert.equal(failedConv.errorInfo?.kind, "auth");
    assert.equal(failedConv.harnessProfileId, routeAProfileId);
    assert.equal(failedConv.harnessCredentialRef, expectedCredentialRef);
    assert.equal(existsSync(canonicalPath), false, "failed session creation does not revive credentials");
    assert.equal(authToken(hostAuthPath), STALE_HOST_TOKEN);

    // 7. Relogin restores the shared login across every route Profile and new
    // conversations work again.
    const relogin = await runAuth("login", ["--login"]);
    assert.equal(relogin.ok, true, relogin.error);
    assert.equal(relogin.phase, "succeeded");
    assert.doesNotMatch(JSON.stringify(relogin), new RegExp(FRESH_TOKEN));
    assert.equal(authToken(canonicalPath), FRESH_TOKEN);
    assert.equal(authToken(hostAuthPath), STALE_HOST_TOKEN);
    assertProfileCredential(defaultProfileDir, canonicalPath, scopeDigest);
    assertProfileCredential(routeBProfileDir, canonicalPath, scopeDigest);
    assertProfileCredential(routeAProfileDir, canonicalPath, scopeDigest);

    const redraft = await controller.configureNewConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    });
    assert.equal(redraft.ok, true, redraft.error);
    assert.equal(profileModel(redraft.configOptions), "fake-model-a");

    const restored = await controller.createConversation({
      harnessId: "codex",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    });
    assert.equal(restored.ok, true, restored.error);
    const restoredConv = controller.findConversation(restored.id);
    assert.ok(restoredConv);
    assert.equal(restoredConv.status, "idle", restoredConv.error || restoredConv.statusText);
    assert.equal(restoredConv.harnessProfileId, routeAProfileId);
    assert.equal(restoredConv.harnessCredentialRef, expectedCredentialRef);
    assertProfileCredential(routeAProfileDir, canonicalPath, scopeDigest);

    const restoredSent = await controller.sendPrompt(restored.id, "after relogin");
    assert.equal(restoredSent.ok, true, restoredSent.error);
    const restoredIdle = await waitFor(() => {
      const conv = controller.findConversation(restored.id);
      if (!conv || conv.status !== "idle") return null;
      if (!assistantText(conv).includes(`ok:${FRESH_TOKEN}:after relogin`)) return null;
      return conv;
    });
    assert.equal(restoredIdle.error, null);
    assert.equal(restoredIdle.errorInfo, null);
    assert.match(assistantText(restoredIdle), new RegExp(`ok:${FRESH_TOKEN}:after relogin`));
  },
);
