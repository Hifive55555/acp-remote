import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { defaultCredentialRef } from "../electron/lib/harness-profiles.mjs";

async function localController(t, scenario = "basic") {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-profile-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-profile-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  let disposed = false;
  t.after(() => {
    if (disposed) return;
    disposed = true;
    controller.dispose();
  });
  return { home, controller };
}

function modelOptions(currentValue) {
  return [{
    id: "model",
    name: "Model",
    type: "select",
    category: "model",
    currentValue,
    choices: [
      { value: "mock-model", name: "Mock Model" },
      { value: "mock-model-pro", name: "Mock Model Pro" },
    ],
  }];
}

test("new-conversation probe uses the active Harness Profile binding", { timeout: 120000 }, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const rt = controller.connectionFor("localhost");
  const harness = rt.info.harnesses.find((item) => item.id === "mock");
  assert.ok(harness);
  const profile = controller.rememberHarnessProfile("localhost", harness, modelOptions("mock-model-pro"));
  assert.ok(profile?.id);
  assert.ok(profile?.revision);
  const expectedCredentialRef = defaultCredentialRef({
    hostId: "localhost",
    pluginId: harness.pluginId || "core",
    harnessId: harness.id,
  });
  assert.equal(profile.credentialRef, expectedCredentialRef);

  const agent = rt.agent;
  const originalRequest = agent.request.bind(agent);
  const calls = [];
  agent.request = async (method, params, ...rest) => {
    calls.push([method, params]);
    const result = await originalRequest(method, params, ...rest);
    // Simulate an older default Harness environment that still advertises a
    // retired model. Only the Profile-bound session exposes the current list.
    if (method === "session.create" && params.profileId !== profile.id) {
      for (const option of result.configOptions || []) {
        if (option.id === "model") option.choices.push({ value: "stale-model", name: "Stale Model" });
      }
    }
    return result;
  };

  const draft = await controller.configureNewConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(draft.ok, draft.error);
  const probeCreate = calls.find(([method]) => method === "session.create");
  assert.ok(probeCreate, "draft probe creates a temporary Harness session");
  assert.equal(probeCreate[1].profileId, profile.id, "draft probe uses the active Profile");
  assert.equal(probeCreate[1].profileRevision, profile.revision, "draft probe uses the active Profile revision");
  assert.equal(probeCreate[1].credentialRef, expectedCredentialRef, "draft probe uses the Profile credential scope");
  const draftModel = draft.configOptions.find((option) => option.id === "model");
  assert.ok(draftModel.choices.some((choice) => choice.value === "mock-model-pro"));
  assert.equal(
    draftModel.choices.some((choice) => choice.value === "stale-model"),
    false,
    "draft model list does not come from the default Harness environment",
  );
});

test("conversation refresh probe keeps the conversation's bound Profile", { timeout: 120000 }, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const rt = controller.connectionFor("localhost");
  const harness = rt.info.harnesses.find((item) => item.id === "mock");
  assert.ok(harness);

  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const boundProfileId = conv.harnessProfileId;
  const boundRevision = conv.harnessProfileRevision || null;
  assert.ok(boundProfileId);

  // Switching the active Profile for future conversations must not change the
  // Profile used to probe an existing conversation.
  const nextProfile = controller.rememberHarnessProfile("localhost", harness, modelOptions("mock-model"));
  assert.ok(nextProfile?.id);
  assert.notEqual(nextProfile.id, boundProfileId);

  const agent = rt.agent;
  const originalRequest = agent.request.bind(agent);
  const calls = [];
  agent.request = async (method, params, ...rest) => {
    calls.push([method, params]);
    return originalRequest(method, params, ...rest);
  };

  const refreshed = await controller.refreshConversationOptions(created.id);
  assert.ok(refreshed.ok, refreshed.error);
  const probeCreate = calls.find(([method, params]) => method === "session.create" && !params.resumeNativeId);
  assert.ok(probeCreate, "refresh probes with a temporary session");
  assert.equal(probeCreate[1].profileId, boundProfileId);
  assert.equal(probeCreate[1].profileRevision, boundRevision || undefined);
  assert.equal(probeCreate[1].credentialRef, conv.harnessCredentialRef);
  assert.equal(probeCreate[1].credentialRef, defaultCredentialRef({
    hostId: "localhost",
    pluginId: harness.pluginId || "core",
    harnessId: harness.id,
  }));
});

test("session.create carries the shared credential reference across draft, create, restore, health and title", { timeout: 120000 }, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const rt = controller.connectionFor("localhost");
  const harness = rt.info.harnesses.find((item) => item.id === "mock");
  assert.ok(harness);
  const expectedCredentialRef = defaultCredentialRef({
    hostId: "localhost",
    pluginId: harness.pluginId || "core",
    harnessId: harness.id,
  });

  const agent = rt.agent;
  const originalRequest = agent.request.bind(agent);
  const calls = [];
  agent.request = async (method, params, ...rest) => {
    calls.push([method, params]);
    return originalRequest(method, params, ...rest);
  };

  const firstProfile = controller.rememberHarnessProfile("localhost", harness, modelOptions("mock-model"));
  const secondProfile = controller.rememberHarnessProfile("localhost", harness, modelOptions("mock-model-pro"));
  assert.ok(firstProfile?.id && secondProfile?.id);
  assert.notEqual(firstProfile.id, secondProfile.id, "different routes create different Profiles");
  assert.equal(firstProfile.credentialRef, expectedCredentialRef);
  assert.equal(
    secondProfile.credentialRef,
    expectedCredentialRef,
    "a new route Profile keeps the shared credential scope",
  );

  // Draft probe.
  const draft = await controller.configureNewConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(draft.ok, draft.error);
  const probeCreate = calls.find(([method]) => method === "session.create");
  assert.ok(probeCreate, "draft probe creates a temporary session");
  assert.equal(probeCreate[1].profileId, secondProfile.id);
  assert.equal(probeCreate[1].credentialRef, expectedCredentialRef);

  // Health check temporary session.
  calls.length = 0;
  const health = await controller.runHarnessHealthCheck("localhost", harness);
  assert.ok(health.ok, health.error);
  const healthCreate = calls.find(([method]) => method === "session.create");
  assert.ok(healthCreate, "health check creates a temporary session");
  assert.equal(healthCreate[1].profileId, secondProfile.id);
  assert.equal(healthCreate[1].credentialRef, expectedCredentialRef);

  // Real conversation creation.
  calls.length = 0;
  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const createCall = calls.find(([method]) => method === "session.create");
  assert.ok(createCall, "createConversation starts its session");
  assert.equal(createCall[1].credentialRef, expectedCredentialRef);
  assert.equal(conv.harnessCredentialRef, expectedCredentialRef);
  assert.equal(conv.harnessProfileId, secondProfile.id);

  // Restore/resume path.
  const nativeSessionId = conv.nativeSessionId;
  assert.ok(nativeSessionId);
  controller.runtime.delete(conv.id);
  calls.length = 0;
  const resumed = await controller.startConversationSession(conv);
  assert.ok(resumed.ok, resumed.error);
  const resumeCall = calls.find(
    ([method, params]) => method === "session.create" && params.resumeNativeId === nativeSessionId,
  );
  assert.ok(resumeCall, "reconnect resumes the native session");
  assert.equal(resumeCall[1].credentialRef, expectedCredentialRef);

  // Fresh-session path after the native session disappears.
  conv.nativeSessionId = null;
  for (const entry of Object.values(conv.nativeSessions || {})) entry.nativeSessionId = null;
  controller.runtime.delete(conv.id);
  calls.length = 0;
  const restarted = await controller.startConversationSession(conv);
  assert.ok(restarted.ok, restarted.error);
  const freshCall = calls.find(
    ([method, params]) => method === "session.create" && !params.resumeNativeId,
  );
  assert.ok(freshCall, "reconnect creates a new native session without a resume id");
  assert.equal(freshCall[1].credentialRef, expectedCredentialRef);

  // Title/model-completion temporary session.
  calls.length = 0;
  const completed = await controller.completeWithConversationHarness({
    conversationId: created.id,
    prompt: "Generate a short title",
  });
  assert.equal(completed.ok, true, completed.error);
  const titleCreate = calls.find(([method]) => method === "session.create");
  assert.ok(titleCreate, "title generation starts a temporary session");
  assert.equal(titleCreate[1].credentialRef, expectedCredentialRef);
});

test("Codex-style session/new Internal error keeps the RPC data detail and classifies as auth", { timeout: 120000 }, async (t) => {
  const { home, controller } = await localController(t, "auth-token-revoked");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const draft = await controller.configureNewConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.equal(draft.ok, false);
  assert.match(draft.error, /^Internal error: Your access token could not be refreshed because your refresh token was revoked\./);
  assert.match(draft.error, /You have been logged out\. Please try again\./);
  assert.equal(draft.errorInfo?.code, "EACP_RPC");
  assert.equal(draft.errorInfo?.kind, "auth");
  assert.match(draft.errorInfo?.title || "", /Authentication|需要认证/);
});
