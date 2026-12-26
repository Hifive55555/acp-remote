// Real Windows validation (skipped elsewhere): an npm-style `.cmd` harness
// wrapper is discovered, its version is probed through cmd.exe, and a
// localhost conversation streams a reply from it.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

test(
  "windows: a .cmd harness wrapper is discovered and runs a localhost conversation",
  { skip: process.platform !== "win32", timeout: 120000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-win-home-"));
    const workspace = mkdtempSync(join(tmpdir(), "acp-win-ws-"));
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    const agent = fileURLToPath(new URL("./mock-acp-agent.mjs", import.meta.url));
    const cmd = join(bin, "mock-acp.cmd");
    // Same shape as the shims `npm install -g` generates on Windows.
    writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${agent}" %*\r\n`);
    // The mock plugin contributes a command Harness pointing at the .cmd shim;
    // the controller syncs it to the local Host, whose discovery still probes
    // the shim through cmd.exe.
    const officialPluginsDir = writeMockHarnessPlugin({
      id: "mock-cmd",
      kind: "mock",
      name: "Mock cmd harness",
      command: cmd,
      args: ["--scenario", "basic"],
      versionArgs: ["--version"],
    });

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

    const controller = new Controller({
      statePath: join(home, "state.json"),
      hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
      officialPluginsDir,
    });
    controller.load();
    t.after(() => controller.dispose());

    const connected = await controller.connectProfile({ mode: "local" });
    assert.equal(connected.ok, true, connected.error);
    const snapshot = controller.getSnapshot();
    assert.equal(snapshot.connection.info.protocol, 2);
    assert.equal(snapshot.connection.info.capabilities.localExec.shell, "powershell");
    assert.equal(snapshot.connection.clientCapabilities.platform, "win32");
    assert.equal(snapshot.connection.clientCapabilities.mount, false);

    const harness = snapshot.connection.info.harnesses.find((h) => h.id === "mock-cmd");
    assert.ok(harness, "the .cmd harness is discovered");
    assert.equal(harness.available, true, harness.error || "not available");
    assert.ok(harness.version, "version is probed through cmd.exe");

    const created = await controller.createConversation({
      harnessId: "mock-cmd",
      localWorkspace: workspace,
      title: "win chat",
    });
    assert.equal(created.ok, true, created.error);
    const sent = await controller.sendPrompt(created.id, "hello");
    assert.equal(sent.ok, true, sent.error);

    const replied = await waitFor(() => {
      const c = controller.findConversation(created.id);
      const assistant = (c?.messages || []).find(
        (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
      );
      return assistant && c.status === "idle" ? assistant : null;
    });
    const text = replied.blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
    assert.match(text, /from mock ACP agent\./);
  },
);
