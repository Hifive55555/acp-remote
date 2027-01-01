import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin, MOCK_HARNESS_PLUGIN_ID } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

function createController({ stateDir, officialPluginsDir }) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  return controller;
}

async function localController(t) {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-host-memory-home-"));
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
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-host-memory-state-"));
  const controller = createController({ stateDir, officialPluginsDir });
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    controller.dispose();
  };
  t.after(dispose);
  return { home, controller, stateDir, officialPluginsDir, dispose };
}

test("host selection: last chosen Host is remembered for new conversations and Harness settings", { timeout: 120000 }, async (t) => {
  const { home, controller, stateDir, officialPluginsDir, dispose } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  await controller.pluginManager.waitReady();

  // A second, offline Host remains the active connection but must not steal
  // the default selection away from the last Host the user explicitly chose.
  controller.state.profiles.push({
    id: "server-b",
    name: "Server B",
    mode: "manual",
    alias: "",
    host: "example.invalid",
    port: 22,
    user: "root",
    identityFile: "",
  });
  controller.state.activeProfileId = "server-b";
  assert.deepEqual(await controller.setLastHostProfile("localhost"), { ok: true });
  assert.equal(controller.state.activeProfileId, "server-b", "remembering the selection does not switch connections");
  assert.equal(controller.getRendererSnapshot().lastHostProfileId, "localhost");

  const context = controller.pluginManager.harnessSettingsContext(MOCK_HARNESS_PLUGIN_ID);
  assert.ok(context);
  assert.equal(
    controller.resolveHarnessSettingsTarget(MOCK_HARNESS_PLUGIN_ID, context, {}).profileId,
    "localhost",
    "Harness settings default to the last chosen Host",
  );
  const settings = await controller.renderHarnessSettings(MOCK_HARNESS_PLUGIN_ID, {});
  assert.equal(settings.ok, true, settings.error);
  assert.equal(
    settings.view.controls.find((control) => control.id === "profileId")?.value,
    "localhost",
  );

  // Changing the Host control in Harness settings updates the remembered Host.
  assert.equal((await controller.renderHarnessSettings(MOCK_HARNESS_PLUGIN_ID, { profileId: "server-b" })).ok, true);
  assert.equal(controller.state.lastHostProfileId, "server-b");

  // Creating/opening a draft on another Host also updates the remembered Host.
  const draft = await controller.configureNewConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(draft.ok, draft.error);
  assert.equal(controller.state.lastHostProfileId, "localhost");

  const stored = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(stored.lastHostProfileId, "localhost");
  dispose();

  const reloaded = createController({ stateDir, officialPluginsDir });
  t.after(() => reloaded.dispose());
  assert.equal(reloaded.state.lastHostProfileId, "localhost");
  assert.equal(reloaded.getRendererSnapshot().lastHostProfileId, "localhost");
});

test("host selection: a failed connection does not overwrite the remembered or active Host", { timeout: 120000 }, async (t) => {
  const { controller, stateDir, dispose } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  await controller.pluginManager.waitReady();
  assert.equal(controller.state.activeProfileId, "localhost");
  assert.equal(controller.state.lastHostProfileId, "localhost");

  const failed = await controller.connectProfile({
    mode: "manual",
    name: "QA离线节点2",
    host: "127.0.0.1",
    port: 1,
    user: "nobody",
    identityFile: "",
  });
  assert.equal(failed.ok, false, "connecting to a closed port must fail");
  const failedProfile = controller.state.profiles.find((profile) => profile.name === "QA离线节点2");
  assert.ok(failedProfile, "the failed Host profile is still saved for later retry");
  assert.equal(controller.connectionFor(failedProfile.id)?.status, "error");
  assert.equal(
    controller.state.lastHostProfileId,
    "localhost",
    "a failed connection must not replace the last chosen Host",
  );
  assert.equal(
    controller.state.activeProfileId,
    "localhost",
    "a failed connection must not leave the offline Host active",
  );
  assert.equal(
    controller.connectionFor("localhost")?.status,
    "online",
    "the existing online Host stays connected",
  );
  const storedAfterFailure = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(storedAfterFailure.lastHostProfileId, "localhost");
  assert.equal(storedAfterFailure.activeProfileId, "localhost");

  // Harness settings and the New Conversation picker agree on the online Host.
  const context = controller.pluginManager.harnessSettingsContext(MOCK_HARNESS_PLUGIN_ID);
  assert.ok(context);
  const settings = await controller.renderHarnessSettings(MOCK_HARNESS_PLUGIN_ID, {});
  assert.equal(settings.ok, true, settings.error);
  assert.equal(
    settings.view.controls.find((control) => control.id === "profileId")?.value,
    "localhost",
  );
  assert.equal(controller.state.lastHostProfileId, "localhost");
  const snapshot = controller.getRendererSnapshot();
  const onlineConnections = snapshot.connections.filter((item) => item.status === "online");
  const newConversationDefault = onlineConnections.some(
    (item) => item.profileId === snapshot.lastHostProfileId,
  )
    ? snapshot.lastHostProfileId
    : onlineConnections.some((item) => item.profileId === snapshot.activeProfileId)
      ? snapshot.activeProfileId
      : onlineConnections[0]?.profileId;
  assert.equal(newConversationDefault, "localhost");
  assert.equal(
    controller.resolveHarnessSettingsTarget(MOCK_HARNESS_PLUGIN_ID, context, {}).profileId,
    "localhost",
  );

  // Even state left behind by an older build (remembering the offline Host)
  // resolves the Harness settings page to the online active Host.
  controller.state.lastHostProfileId = failedProfile.id;
  assert.equal(
    controller.resolveHarnessSettingsTarget(MOCK_HARNESS_PLUGIN_ID, context, {}).profileId,
    "localhost",
  );
  const recovered = await controller.renderHarnessSettings(MOCK_HARNESS_PLUGIN_ID, {});
  assert.equal(recovered.ok, true, recovered.error);
  assert.equal(
    recovered.view.controls.find((control) => control.id === "profileId")?.value,
    "localhost",
  );
  assert.equal(controller.state.lastHostProfileId, "localhost");

  // An explicit offline Host selection is still honored while editing it.
  const explicit = await controller.renderHarnessSettings(MOCK_HARNESS_PLUGIN_ID, {
    profileId: failedProfile.id,
  });
  assert.equal(explicit.ok, true, explicit.error);
  assert.equal(
    explicit.view.controls.find((control) => control.id === "profileId")?.value,
    failedProfile.id,
  );
  assert.ok(
    explicit.view.sections.some(
      (section) => section.type === "notice" && /当前离线|offline/i.test(section.text),
    ),
  );
  const fallbackAgain = await controller.renderHarnessSettings(MOCK_HARNESS_PLUGIN_ID, {});
  assert.equal(
    fallbackAgain.view.controls.find((control) => control.id === "profileId")?.value,
    "localhost",
  );
  assert.equal(controller.state.lastHostProfileId, "localhost");

  const stored = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(stored.activeProfileId, "localhost");
  assert.equal(stored.profiles.some((profile) => profile.id === failedProfile.id), true);
  dispose();
});
