import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller } from "../electron/lib/controller.mjs";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import {
  MAX_VISIBLE_NOTIFICATIONS,
  countApprovals,
  createNotificationTracker,
  diffConversationNotifications,
  isConversationActive,
  mergeNotifications,
  pruneNotifications,
  sortNotifications,
  splitVisibleNotifications,
} from "../src/lib/conversation-notifications.ts";

function conversation(overrides = {}) {
  return {
    id: "c1",
    title: "Conversation 1",
    status: "idle",
    error: null,
    errorCode: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    cancelling: false,
    running: false,
    pendingPermission: null,
    ...overrides,
  };
}

function permission(requestId = "p1") {
  return {
    requestId,
    turnId: "t1",
    toolCall: { toolCallId: "tool-1", title: "Run command", kind: "execute", rawInput: "ls" },
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  };
}

const flush = (tracker, snapshot, options = {}) =>
  diffConversationNotifications(tracker, snapshot, { now: 1000, ...options });

test("notifications: active statuses mirror running turns", () => {
  for (const status of ["running", "starting", "syncing", "syncing-back"]) {
    assert.equal(isConversationActive({ status }), true, status);
  }
  assert.equal(isConversationActive({ status: "idle" }), false);
  assert.equal(isConversationActive({ status: "idle", running: true }), true);
  assert.equal(isConversationActive(null), false);
  assert.equal(isConversationActive(undefined), false);
});

test("notifications: seeding the first snapshot only surfaces pending approvals", () => {
  const tracker = createNotificationTracker();
  const created = flush(
    tracker,
    [
      conversation({ id: "done", status: "idle", unread: true }),
      conversation({ id: "failed", status: "error", error: "boom" }),
      conversation({ id: "active", status: "running" }),
      conversation({ id: "blocked", status: "running" }),
      conversation({ id: "approval", status: "running", pendingPermission: permission("req-1") }),
    ],
    { seed: true },
  );
  assert.deepEqual(created.map((item) => [item.kind, item.conversationId, item.requestId]), [
    ["approval", "approval", "req-1"],
  ]);
  assert.equal(created[0].id, "approval:approval:req-1");
  assert.equal(created[0].permission.requestId, "req-1");

  // The running conversation finishing later still notifies normally.
  const finished = flush(tracker, [
    conversation({ id: "active", status: "idle", updatedAt: "2026-01-01T00:00:01.000Z" }),
    conversation({ id: "approval", status: "running", pendingPermission: permission("req-1") }),
  ]);
  assert.deepEqual(finished.map((item) => [item.kind, item.conversationId]), [
    ["completed", "active"],
  ]);
});

test("notifications: a completed turn fires once and errors are not also completions", () => {
  const tracker = createNotificationTracker();
  flush(tracker, [conversation({ status: "idle" })], { seed: true });

  const starting = flush(tracker, [conversation({ status: "starting", updatedAt: "t1" })]);
  assert.deepEqual(starting, []);
  const running = flush(tracker, [conversation({ status: "running", updatedAt: "t2" })]);
  assert.deepEqual(running, []);

  const completed = flush(tracker, [
    conversation({ status: "idle", updatedAt: "t3", unread: true }),
  ]);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].kind, "completed");
  assert.equal(completed[0].title, "Conversation 1");

  // Repeated snapshots without a new turn do not repeat the notification.
  assert.deepEqual(
    flush(tracker, [conversation({ status: "idle", updatedAt: "t3", unread: true })]),
    [],
  );
  // A new turn can complete again.
  flush(tracker, [conversation({ status: "running", updatedAt: "t4" })]);
  const second = flush(tracker, [conversation({ status: "idle", updatedAt: "t5" })]);
  assert.equal(second.length, 1);
  assert.equal(second[0].kind, "completed");
  assert.notEqual(second[0].id, completed[0].id);

  // Running -> error produces only an error notice.
  flush(tracker, [conversation({ status: "running", updatedAt: "t6" })]);
  const failed = flush(tracker, [
    conversation({
      status: "error",
      error: "provider failed",
      errorCode: "EACP_RPC",
      updatedAt: "t7",
    }),
  ]);
  assert.deepEqual(failed.map((item) => [item.kind, item.error, item.errorCode]), [
    ["error", "provider failed", "EACP_RPC"],
  ]);
  assert.equal(failed.some((item) => item.kind === "completed"), false);
  // Same error snapshot is not repeated.
  assert.deepEqual(
    flush(tracker, [
      conversation({ status: "error", error: "provider failed", errorCode: "EACP_RPC", updatedAt: "t7" }),
    ]),
    [],
  );
  // A different error message on the same conversation is reported.
  const changed = flush(tracker, [
    conversation({ status: "error", error: "quota exceeded", updatedAt: "t8" }),
  ]);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].kind, "error");
  assert.equal(changed[0].error, "quota exceeded");
});

test("notifications: starting without a running turn (session reconnect) does not notify completion", () => {
  const tracker = createNotificationTracker();
  flush(tracker, [conversation({ status: "idle" })], { seed: true });

  // Refreshing the model list or reconnecting the session moves the
  // conversation through "starting" and back to "idle" without a prompt.
  assert.deepEqual(
    flush(tracker, [conversation({ status: "starting", updatedAt: "t1" })]),
    [],
  );
  assert.deepEqual(
    flush(tracker, [conversation({ status: "idle", updatedAt: "t2" })]),
    [],
  );

  // A real turn still notifies once its running state has been observed.
  flush(tracker, [conversation({ status: "starting", updatedAt: "t3" })]);
  flush(tracker, [conversation({ status: "running", updatedAt: "t4" })]);
  const completed = flush(tracker, [conversation({ status: "idle", updatedAt: "t5" })]);
  assert.deepEqual(completed.map((item) => item.kind), ["completed"]);
});

test("notifications: cancelled and disconnected turns are handled distinctly", () => {
  const tracker = createNotificationTracker();
  flush(tracker, [conversation({ status: "running" })], { seed: true });

  const cancelled = flush(tracker, [
    conversation({ status: "running", cancelling: true, updatedAt: "t1" }),
  ]);
  assert.deepEqual(cancelled, []);
  const afterCancel = flush(tracker, [
    conversation({ status: "idle", cancelled: true, updatedAt: "t2" }),
  ]);
  assert.deepEqual(afterCancel, []);

  flush(tracker, [conversation({ status: "running", updatedAt: "t3" })]);
  const interrupted = flush(tracker, [
    conversation({ status: "disconnected", updatedAt: "t4" }),
  ]);
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0].kind, "error");
  assert.equal(interrupted[0].interrupted, true);

  // A disconnected notice survives reconnection/unrelated snapshots until a
  // new turn starts, then it is cleared.
  assert.equal(
    pruneNotifications(interrupted, [conversation({ status: "disconnected", updatedAt: "t4" })]).length,
    1,
  );
  assert.equal(
    pruneNotifications(interrupted, [conversation({ status: "idle", updatedAt: "t4" })]).length,
    1,
  );
  assert.equal(
    pruneNotifications(interrupted, [conversation({ status: "running", updatedAt: "t5" })]).length,
    0,
  );
});

test("notifications: approvals are level-triggered per requestId", () => {
  const tracker = createNotificationTracker();
  flush(tracker, [conversation({ status: "running" })], { seed: true });

  const first = flush(tracker, [
    conversation({ status: "running", pendingPermission: permission("req-1") }),
  ]);
  assert.deepEqual(first.map((item) => [item.kind, item.requestId]), [["approval", "req-1"]]);

  // Snapshot updates with the same pending request do not duplicate it.
  assert.deepEqual(
    flush(tracker, [
      conversation({ status: "running", pendingPermission: permission("req-1"), updatedAt: "t2" }),
    ]),
    [],
  );

  // Answering it and receiving a new request produces a fresh notification.
  flush(tracker, [conversation({ status: "running", pendingPermission: null })]);
  const second = flush(tracker, [
    conversation({ status: "running", pendingPermission: permission("req-2") }),
  ]);
  assert.deepEqual(second.map((item) => item.requestId), ["req-2"]);
});

test("notifications: multiple conversations finishing together are all reported", () => {
  const tracker = createNotificationTracker();
  flush(tracker, [
    conversation({ id: "a", status: "running" }),
    conversation({ id: "b", status: "running" }),
    conversation({ id: "c", status: "running" }),
  ], { seed: true });
  const created = flush(tracker, [
    conversation({ id: "a", status: "idle", updatedAt: "ta" }),
    conversation({ id: "b", status: "error", error: "bad", updatedAt: "tb" }),
    conversation({ id: "c", status: "idle", updatedAt: "tc" }),
  ]);
  assert.deepEqual(
    created.map((item) => [item.kind, item.conversationId]).sort(),
    [
      ["completed", "a"],
      ["completed", "c"],
      ["error", "b"],
    ],
  );
});

test("notifications: merge de-duplicates, sorts by priority and keeps approvals when trimming", () => {
  const completed = { id: "completed:1", kind: "completed", conversationId: "1", title: "one", createdAt: 1 };
  const error = { id: "error:2", kind: "error", conversationId: "2", title: "two", createdAt: 2, error: "e" };
  const approvalA = {
    id: "approval:3:a",
    kind: "approval",
    conversationId: "3",
    title: "three",
    createdAt: 3,
    requestId: "a",
    permission: permission("a"),
  };
  const approvalB = {
    id: "approval:4:b",
    kind: "approval",
    conversationId: "4",
    title: "four",
    createdAt: 4,
    requestId: "b",
    permission: permission("b"),
  };

  const current = [completed];
  const merged = mergeNotifications(current, [error, approvalA, approvalA, completed]);
  assert.deepEqual(merged.map((item) => item.id), [completed.id, error.id, approvalA.id]);
  // No new entries keeps the same array reference.
  assert.equal(mergeNotifications(merged, [completed, approvalA]), merged);

  const sorted = sortNotifications([completed, approvalB, error, approvalA]);
  assert.deepEqual(sorted.map((item) => item.kind), ["approval", "approval", "error", "completed"]);
  assert.deepEqual(sorted.slice(0, 2).map((item) => item.createdAt), [3, 4]);

  // Trimming evicts finished notices before pending approvals.
  const capped = mergeNotifications([approvalA, approvalB], [completed, error], 2);
  assert.equal(capped.length, 2);
  assert.equal(capped.every((item) => item.kind === "approval"), true);
  assert.equal(countApprovals(capped), 2);

  const { ordered, visible, overflow } = splitVisibleNotifications(
    [completed, error, approvalA, approvalB],
    MAX_VISIBLE_NOTIFICATIONS,
  );
  assert.equal(ordered.length, 4);
  assert.equal(visible.length, 3);
  assert.equal(overflow.length, 1);
  assert.deepEqual(visible.map((item) => item.kind), ["approval", "approval", "error"]);
  assert.equal(ordered[3].id, completed.id);
});

test("notifications: prune follows current conversation state", () => {
  const approval = {
    id: "approval:c1:req-1",
    kind: "approval",
    conversationId: "c1",
    title: "C1",
    createdAt: 1,
    requestId: "req-1",
    permission: permission("req-1"),
  };
  const completed = {
    id: "completed:c1:t1",
    kind: "completed",
    conversationId: "c1",
    title: "C1",
    createdAt: 1,
  };
  const error = {
    id: "error:c1:t1",
    kind: "error",
    conversationId: "c1",
    title: "C1",
    createdAt: 1,
    error: "boom",
  };
  const all = [approval, completed, error];

  // Pending approval and error survive while current; old completion is
  // dropped once the conversation moves to an error.
  const pending = pruneNotifications(all, [
    conversation({ id: "c1", status: "error", error: "boom", pendingPermission: permission("req-1") }),
  ]);
  assert.deepEqual(pending.map((item) => item.kind).sort(), ["approval", "error"]);

  // Answering the request drops the approval; deleting the conversation drops
  // all of its notices.
  const answered = pruneNotifications(pending, [
    conversation({ id: "c1", status: "idle", error: null }),
  ]);
  assert.deepEqual(answered, []);
  assert.deepEqual(pruneNotifications(all, []), []);

  // An idle completion notice is kept until the next turn starts.
  assert.deepEqual(
    pruneNotifications([completed], [conversation({ id: "c1", status: "idle" })]),
    [completed],
  );
  assert.deepEqual(
    pruneNotifications([completed], [conversation({ id: "c1", status: "running" })]),
    [],
  );
});

test("notifications: fast controller turns deliver an active snapshot before completing", { timeout: 30000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-notify-home-"));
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
  const stateDir = mkdtempSync(join(tmpdir(), "acp-notify-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const workspace = mkdtempSync(join(tmpdir(), "acp-notify-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
    title: "fast turns",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);

  const tracker = createNotificationTracker();
  const notifications = [];
  const statuses = [];
  let seeded = false;
  const consume = (snapshot) => {
    const conversations = [
      ...(snapshot.conversations || []),
      ...(snapshot.sharedConversations || []),
    ];
    const current = conversations.find((item) => item.id === created.id);
    if (current) statuses.push(current.status);
    const incoming = diffConversationNotifications(tracker, conversations, { seed: !seeded });
    seeded = true;
    notifications.push(...incoming);
  };
  controller.on("state", consume);
  consume(controller.getRendererSnapshot());

  for (let turn = 1; turn <= 5; turn += 1) {
    const noticeStart = notifications.length;
    const statusStart = statuses.length;
    const sent = await controller.sendPrompt(created.id, `fast turn ${turn}`);
    assert.equal(sent.ok, true, sent.error);
    const deadline = Date.now() + 10000;
    while (
      Date.now() < deadline &&
      !notifications
        .slice(noticeStart)
        .some((item) => item.kind === "completed" && item.conversationId === created.id)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const completed = notifications
      .slice(noticeStart)
      .filter((item) => item.kind === "completed" && item.conversationId === created.id);
    assert.equal(completed.length, 1, `turn ${turn} should notify completion`);
    assert.deepEqual(
      statuses.slice(statusStart).includes("running"),
      true,
      `turn ${turn} should deliver its running snapshot before idle`,
    );
    while (conv.status !== "idle") {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
});
