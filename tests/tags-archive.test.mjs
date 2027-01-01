import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupDir, waitForChildExit, writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const ARCHIVED_TAG_ID = "system:archived";
const DEFAULT_TAG_COLOR = "#7c8cf8";
const HOST_SCRIPT = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function readState(statePath) {
  return JSON.parse(readFileSync(statePath, "utf8"));
}

function seedConversation(id, overrides = {}) {
  return {
    id,
    title: id,
    titleSource: "manual",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    profileId: "localhost",
    harnessId: "mock",
    harnessKind: "mock",
    local: true,
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: "/tmp/workspace",
    workspaceRemote: "/tmp/workspace",
    status: "idle",
    pinned: false,
    tagIds: [],
    archivedAt: null,
    ...overrides,
  };
}

function createHarness(t) {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-tags-"));
  const home = mkdtempSync(join(tmpdir(), "acp-remote-tags-home-"));
  const cleanupDirs = [stateDir, home];
  const controllers = [];
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const statePath = join(stateDir, "state.json");

  t.after(async () => {
    const exits = controllers.map((controller) =>
      waitForChildExit(controller.pluginManager.child),
    );
    while (controllers.length) controllers.pop().dispose();
    await Promise.all(exits);
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    for (const dir of cleanupDirs.reverse()) await cleanupDir(dir);
  });

  return {
    stateDir,
    statePath,
    home,
    addCleanupDir(dir) {
      cleanupDirs.push(dir);
    },
    open({ seed, officialPluginsDir, hostScriptPath } = {}) {
      if (seed) {
        writeFileSync(
          statePath,
          JSON.stringify({
            version: 3,
            profiles: [],
            activeProfileId: null,
            connectedProfileIds: [],
            conversations: [],
            tags: [],
            ...seed,
          }),
        );
      }
      const controller = new Controller({
        statePath,
        ...(officialPluginsDir ? { officialPluginsDir } : {}),
        ...(hostScriptPath ? { hostScriptPath } : {}),
      });
      controller.load();
      controllers.push(controller);
      return controller;
    },
    dispose(controller) {
      const index = controllers.indexOf(controller);
      if (index >= 0) controllers.splice(index, 1);
      controller.dispose();
    },
  };
}

test("conversation tags: system archive tag is migrated and persisted once across restarts", (t) => {
  const ctx = createHarness(t);
  const controller = ctx.open({
    seed: {
      tags: [
        {
          id: "tag-work",
          name: "Work",
          color: "#112233",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
  });

  const archivedTags = controller.state.tags.filter((tag) => tag.id === ARCHIVED_TAG_ID);
  assert.equal(archivedTags.length, 1, "missing system tag is seeded during load");
  assert.equal(archivedTags[0].system, true);
  assert.equal(archivedTags[0].name, "已归档");
  assert.equal(archivedTags[0].color, "#7d8796");
  assert.deepEqual(
    controller.state.tags.map((tag) => tag.id).sort(),
    [ARCHIVED_TAG_ID, "tag-work"].sort(),
  );
  assert.equal(
    controller.getRendererSnapshot().tags.filter((tag) => tag.id === ARCHIVED_TAG_ID).length,
    1,
  );

  const onDisk = readState(ctx.statePath);
  assert.equal(onDisk.tags.find((tag) => tag.id === ARCHIVED_TAG_ID)?.system, true);
  assert.equal(onDisk.tags.find((tag) => tag.id === "tag-work")?.name, "Work");

  ctx.dispose(controller);
  const reopened = ctx.open();
  const reloadedArchived = reopened.state.tags.filter((tag) => tag.id === ARCHIVED_TAG_ID);
  assert.equal(reloadedArchived.length, 1, "reload does not duplicate the system tag");
  assert.equal(reloadedArchived[0].system, true);
  assert.equal(reopened.state.tags.find((tag) => tag.id === "tag-work")?.color, "#112233");
});

test("conversation tags: creation trims names, validates duplicates, clamps length, and persists", (t) => {
  const ctx = createHarness(t);
  const controller = ctx.open();

  assert.deepEqual(controller.createConversationTag("   "), {
    ok: false,
    error: "标签名称不能为空",
  });
  assert.equal(controller.state.tags.length, 1, "only the system tag remains after an empty name");

  const created = controller.createConversationTag("  Work   items  ", "#Aa11bB");
  assert.equal(created.ok, true);
  assert.equal(created.tag.name, "Work items");
  assert.equal(created.tag.color, "#Aa11bB");
  assert.match(created.tag.id, /^tag-/);
  assert.equal(typeof created.tag.createdAt, "string");
  assert.equal(controller.state.tags.length, 2);

  assert.deepEqual(controller.createConversationTag(" work ITEMS "), {
    ok: false,
    error: "已存在同名标签",
  });
  assert.deepEqual(controller.createConversationTag("已归档"), {
    ok: false,
    error: "已存在同名标签",
  });
  assert.equal(controller.state.tags.length, 2);

  const fallbackColor = controller.createConversationTag("Fallback color", "red");
  assert.equal(fallbackColor.ok, true);
  assert.equal(fallbackColor.tag.color, DEFAULT_TAG_COLOR);

  const clamped = controller.createConversationTag(` ${"x".repeat(80)} `);
  assert.equal(clamped.ok, true);
  assert.equal(clamped.tag.name.length, 64);
  assert.equal(clamped.tag.name, "x".repeat(64));

  const onDisk = readState(ctx.statePath);
  assert.deepEqual(onDisk.tags.find((tag) => tag.id === created.tag.id), created.tag);
  assert.equal(onDisk.tags.find((tag) => tag.id === clamped.tag.id)?.name.length, 64);

  ctx.dispose(controller);
  const reopened = ctx.open();
  const persisted = reopened.state.tags.find((tag) => tag.id === created.tag.id);
  assert.equal(persisted?.name, "Work items");
  assert.equal(persisted?.color, "#Aa11bB");
  assert.equal(reopened.state.tags.filter((tag) => tag.id === ARCHIVED_TAG_ID).length, 1);
  assert.equal(reopened.state.tags.find((tag) => tag.id === clamped.tag.id)?.name, clamped.tag.name);
});

test("conversation tags: updates rename, recolor, reject duplicates and system tags, and persist", (t) => {
  const ctx = createHarness(t);
  const controller = ctx.open({
    seed: {
      tags: [
        {
          id: "tag-work",
          name: "Work",
          color: "#111111",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "tag-home",
          name: "Home",
          color: "#222222",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
  });

  assert.deepEqual(controller.updateConversationTag("tag-missing", { name: "X" }), {
    ok: false,
    error: "标签不存在",
  });
  assert.deepEqual(
    controller.updateConversationTag(ARCHIVED_TAG_ID, { name: "Done", color: "#000000" }),
    { ok: false, error: "该标签由系统管理" },
  );
  const systemTag = controller.state.tags.find((tag) => tag.id === ARCHIVED_TAG_ID);
  assert.equal(systemTag.name, "已归档");
  assert.equal(systemTag.color, "#7d8796");

  const renamed = controller.updateConversationTag("tag-work", { name: "  Work   2026 " });
  assert.equal(renamed.ok, true);
  const work = controller.state.tags.find((tag) => tag.id === "tag-work");
  assert.equal(work.name, "Work 2026");
  assert.equal(work.color, "#111111", "a name-only patch preserves the color");
  assert.equal(typeof work.updatedAt, "string");

  const recolored = controller.updateConversationTag("tag-work", { color: "#22AA33" });
  assert.equal(recolored.ok, true);
  assert.equal(work.name, "Work 2026");
  assert.equal(work.color, "#22AA33");

  const invalidColor = controller.updateConversationTag("tag-work", { color: "blue" });
  assert.equal(invalidColor.ok, true);
  assert.equal(work.color, DEFAULT_TAG_COLOR);

  assert.deepEqual(controller.updateConversationTag("tag-work", { name: "   " }), {
    ok: false,
    error: "标签名称不能为空",
  });
  assert.equal(work.name, "Work 2026");

  assert.deepEqual(controller.updateConversationTag("tag-home", { name: "work 2026" }), {
    ok: false,
    error: "已存在同名标签",
  });
  assert.equal(controller.state.tags.find((tag) => tag.id === "tag-home").name, "Home");

  const caseOnly = controller.updateConversationTag("tag-work", { name: "WORK 2026" });
  assert.equal(caseOnly.ok, true, caseOnly.error);
  assert.equal(work.name, "WORK 2026");

  const onDisk = readState(ctx.statePath);
  assert.equal(onDisk.tags.find((tag) => tag.id === "tag-work").name, "WORK 2026");
  assert.equal(onDisk.tags.find((tag) => tag.id === "tag-work").color, DEFAULT_TAG_COLOR);

  ctx.dispose(controller);
  const reopened = ctx.open();
  const persisted = reopened.state.tags.find((tag) => tag.id === "tag-work");
  assert.equal(persisted.name, "WORK 2026");
  assert.equal(persisted.color, DEFAULT_TAG_COLOR);
  assert.equal(persisted.updatedAt, work.updatedAt);
});

test("conversation tags: deletion detaches the tag from conversations and rejects system tags", (t) => {
  const ctx = createHarness(t);
  const controller = ctx.open({
    seed: {
      tags: [
        {
          id: "tag-work",
          name: "Work",
          color: "#111111",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "tag-home",
          name: "Home",
          color: "#222222",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      conversations: [
        seedConversation("c1", { title: "one", tagIds: ["tag-work", "tag-home"] }),
        seedConversation("c2", { title: "two", tagIds: ["tag-work"] }),
        seedConversation("c3", {
          title: "archived",
          tagIds: ["tag-work", ARCHIVED_TAG_ID],
          archivedAt: "2026-02-01T00:00:00.000Z",
        }),
      ],
    },
  });

  assert.deepEqual(controller.deleteConversationTag("tag-missing"), {
    ok: false,
    error: "标签不存在",
  });
  assert.deepEqual(controller.deleteConversationTag(ARCHIVED_TAG_ID), {
    ok: false,
    error: "该标签由系统管理",
  });
  assert.ok(controller.state.tags.some((tag) => tag.id === ARCHIVED_TAG_ID));

  const deleted = controller.deleteConversationTag("tag-work");
  assert.equal(deleted.ok, true);
  assert.equal(controller.state.tags.some((tag) => tag.id === "tag-work"), false);
  assert.deepEqual(controller.findConversation("c1").tagIds, ["tag-home"]);
  assert.deepEqual(controller.findConversation("c2").tagIds, []);
  assert.deepEqual(controller.findConversation("c3").tagIds, [ARCHIVED_TAG_ID]);
  assert.equal(controller.findConversation("c3").archivedAt, "2026-02-01T00:00:00.000Z");

  const onDisk = readState(ctx.statePath);
  assert.equal(onDisk.tags.some((tag) => tag.id === "tag-work"), false);
  assert.deepEqual(onDisk.conversations.find((conv) => conv.id === "c2").tagIds, []);
  assert.deepEqual(onDisk.conversations.find((conv) => conv.id === "c3").tagIds, [ARCHIVED_TAG_ID]);

  ctx.dispose(controller);
  const reopened = ctx.open();
  assert.equal(reopened.state.tags.some((tag) => tag.id === "tag-work"), false);
  assert.deepEqual(reopened.findConversation("c1").tagIds, ["tag-home"]);
  assert.deepEqual(reopened.findConversation("c3").tagIds, [ARCHIVED_TAG_ID]);
});

test("conversation tags: assignment filters invalid ids, keeps archived tags, and emits the plugin event", (t) => {
  const ctx = createHarness(t);
  const controller = ctx.open({
    seed: {
      tags: [
        {
          id: "tag-work",
          name: "Work",
          color: "#111111",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "tag-home",
          name: "Home",
          color: "#222222",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      conversations: [
        seedConversation("c1", { title: "active", tagIds: ["tag-home"] }),
        seedConversation("c2", {
          title: "archived",
          archivedAt: "2026-02-01T00:00:00.000Z",
          tagIds: [ARCHIVED_TAG_ID, "tag-home"],
        }),
      ],
    },
  });

  const events = [];
  controller.pluginManager.emitEvent = (name, payload) => events.push({ name, payload });

  assert.deepEqual(controller.setConversationTags("missing", ["tag-work"]), {
    ok: false,
    error: "会话不存在",
  });
  assert.deepEqual(controller.setConversationTags("peer:other:conv-1", ["tag-work"]), {
    ok: false,
    error: "共享会话由对方电脑管理",
  });
  assert.equal(events.length, 0);

  const assigned = controller.setConversationTags("c1", [
    "tag-work",
    "missing",
    "tag-work",
    42,
    null,
    "tag-home",
    "tag-work",
  ]);
  assert.equal(assigned.ok, true);
  assert.deepEqual(controller.findConversation("c1").tagIds, ["tag-work", "tag-home"]);
  assert.equal(events.length, 1);
  assert.equal(events[0].name, "conversation.tags.changed");
  assert.equal(events[0].payload.conversationId, "c1");
  assert.equal(events[0].payload.conversation.id, "c1");
  assert.equal(events[0].payload.conversation.title, "active");

  // Archived conversations must keep the system archive tag even when omitted.
  const archivedAssigned = controller.setConversationTags("c2", ["tag-work"]);
  assert.equal(archivedAssigned.ok, true);
  assert.deepEqual(controller.findConversation("c2").tagIds, ["tag-work", ARCHIVED_TAG_ID]);
  const archivedCleared = controller.setConversationTags("c2", []);
  assert.equal(archivedCleared.ok, true);
  assert.deepEqual(controller.findConversation("c2").tagIds, [ARCHIVED_TAG_ID]);
  assert.equal(events.length, 3);
  assert.equal(events[2].payload.conversationId, "c2");

  const onDisk = readState(ctx.statePath);
  assert.deepEqual(onDisk.conversations.find((conv) => conv.id === "c1").tagIds, [
    "tag-work",
    "tag-home",
  ]);
  assert.deepEqual(onDisk.conversations.find((conv) => conv.id === "c2").tagIds, [
    ARCHIVED_TAG_ID,
  ]);

  // Non-array input clears assignable tags but still preserves the archive tag.
  const nonArray = controller.setConversationTags("c2", "tag-work");
  assert.equal(nonArray.ok, true);
  assert.deepEqual(controller.findConversation("c2").tagIds, [ARCHIVED_TAG_ID]);
});

test("conversation archive: archives with the system tag, clears pin, restores, and persists", (t) => {
  const ctx = createHarness(t);
  const controller = ctx.open({
    seed: {
      tags: [
        {
          id: "tag-work",
          name: "Work",
          color: "#111111",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      conversations: [
        seedConversation("c1", { title: "one", pinned: true, tagIds: ["tag-work"] }),
        seedConversation("c2", { title: "two", pinned: true }),
      ],
    },
  });

  assert.deepEqual(controller.setConversationArchived("peer:other:conv-1", true), {
    ok: false,
    error: "共享会话由对方电脑管理",
  });
  assert.deepEqual(controller.setConversationArchived("missing", true), {
    ok: false,
    error: "会话不存在",
  });

  const archived = controller.setConversationArchived("c1", true);
  assert.equal(archived.ok, true, archived.error);
  const conv = controller.findConversation("c1");
  assert.equal(typeof conv.archivedAt, "string");
  assert.ok(!Number.isNaN(Date.parse(conv.archivedAt)));
  assert.equal(conv.pinned, false);
  assert.deepEqual(conv.tagIds, ["tag-work", ARCHIVED_TAG_ID]);

  const snapshot = controller.getRendererSnapshot();
  const snapshotConv = snapshot.conversations.find((item) => item.id === "c1");
  assert.equal(snapshotConv.archivedAt, conv.archivedAt);
  assert.equal(snapshotConv.pinned, false);
  assert.ok(snapshotConv.tagIds.includes(ARCHIVED_TAG_ID));

  let onDisk = readState(ctx.statePath);
  let persistedConv = onDisk.conversations.find((item) => item.id === "c1");
  assert.equal(persistedConv.archivedAt, conv.archivedAt);
  assert.equal(persistedConv.pinned, false);
  assert.deepEqual(persistedConv.tagIds, ["tag-work", ARCHIVED_TAG_ID]);

  const restored = controller.setConversationArchived("c1", false);
  assert.equal(restored.ok, true, restored.error);
  assert.equal(conv.archivedAt, null);
  assert.equal(conv.pinned, false, "unarchiving does not restore the previous pin");
  assert.deepEqual(conv.tagIds, ["tag-work"]);
  onDisk = readState(ctx.statePath);
  persistedConv = onDisk.conversations.find((item) => item.id === "c1");
  assert.equal(persistedConv.archivedAt, null);
  assert.deepEqual(persistedConv.tagIds, ["tag-work"]);

  assert.equal(controller.setConversationArchived("c1", true).ok, true);
  ctx.dispose(controller);
  const reopened = ctx.open();
  const persisted = reopened.findConversation("c1");
  assert.equal(typeof persisted.archivedAt, "string");
  assert.equal(persisted.pinned, false);
  assert.deepEqual(persisted.tagIds, ["tag-work", ARCHIVED_TAG_ID]);
  assert.equal(reopened.findConversation("c2").pinned, true);
  assert.deepEqual(reopened.findConversation("c2").tagIds, []);
  assert.equal(reopened.findConversation("c2").archivedAt, null);
});

test("conversation archive: rejects conversations that are starting or running", { timeout: 60000 }, async (t) => {
  const ctx = createHarness(t);
  const officialPluginsDir = writeMockHarnessPlugin({
    scenario: "cancelable",
    extraArgs: ["--prompt-delay-ms", "400"],
    supportsOnlyA: true,
  });
  ctx.addCleanupDir(officialPluginsDir);
  const controller = ctx.open({ officialPluginsDir, hostScriptPath: HOST_SCRIPT });
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);

  const agent = controller.connectionFor("localhost").agent;
  const originalRequest = agent.request.bind(agent);
  let releaseCreate;
  const createGate = new Promise((resolve) => {
    releaseCreate = resolve;
  });
  let markCreateReached;
  const createReached = new Promise((resolve) => {
    markCreateReached = resolve;
  });
  let delayedCreate = false;
  agent.request = async (...args) => {
    if (args[0] === "session.create" && !delayedCreate) {
      delayedCreate = true;
      markCreateReached();
      await createGate;
    }
    return originalRequest(...args);
  };

  const creating = controller.createConversation({
    harnessId: "mock",
    localWorkspace: ctx.home,
    title: "starting archive",
  });
  await createReached;
  const starting = controller.state.conversations.find((conv) => conv.title === "starting archive");
  assert.ok(starting, "conversation exists while session.create is pending");
  assert.equal(starting.status, "starting");
  const blockedStarting = controller.setConversationArchived(starting.id, true);
  assert.deepEqual(blockedStarting, { ok: false, error: "运行中的会话无法归档" });
  assert.equal(starting.archivedAt, null);
  assert.equal(starting.tagIds.includes(ARCHIVED_TAG_ID), false);

  releaseCreate();
  const created = await creating;
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(conv.status, "idle");

  const sent = await controller.sendPrompt(created.id, "keep running while archiving");
  assert.equal(sent.ok, true, sent.error);
  assert.equal(conv.status, "running");
  const blockedRunning = controller.setConversationArchived(created.id, true);
  assert.deepEqual(blockedRunning, { ok: false, error: "运行中的会话无法归档" });
  assert.equal(conv.archivedAt, null);
  assert.equal(conv.tagIds.includes(ARCHIVED_TAG_ID), false);

  const cancelled = await controller.cancelTurn(created.id);
  assert.equal(cancelled.ok, true, cancelled.error);
  await waitFor(() => conv.status !== "running" && conv.status !== "starting", {
    timeoutMs: 15000,
  });
});
