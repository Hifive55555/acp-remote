import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

test("localhost: the client runs its own host, workspace and env are the same machine", { timeout: 120000 }, async (t) => {
  // The local host uses ~ (HOME) for harness config and env; isolate it.
  const home = mkdtempSync(join(tmpdir(), "acp-remote-local-home-"));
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

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-local-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());

  const initial = controller.getSnapshot();
  assert.equal(initial.profiles[0].mode, "local", "localhost is the first built-in profile");
  assert.equal(initial.activeProfileId, "localhost", "localhost is the default server");

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.local, true);
  const mock = snapshot.connection.info.harnesses.find((h) => h.id === "mock");
  assert.ok(mock, "local host lists the mock harness contributed by the official plugin");
  assert.equal(mock.available, true);
  assert.equal(mock.source, "plugin", "the harness reached the local Host through harness.sync");

  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-local-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    title: "local chat",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(conv.local, true);
  assert.equal(conv.filesSide, "A");
  assert.equal(conv.envAllow, "A");
  assert.equal(conv.workspaceLocal, localDir);
  assert.equal(conv.workspaceRemote, localDir, "the host's cwd is the same local workspace");
  assert.equal(conv.status, "idle", conv.error || conv.statusText);

  const sent = await controller.sendPrompt(created.id, "hello");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c &&
      c.status === "idle" &&
      c.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? c
      : null;
  });

  assert.equal(
    existsSync(join(home, ".acp-remote", "workspaces")),
    false,
    "localhost never creates workspace copies on a server",
  );
});
