import test from "node:test";
import assert from "node:assert/strict";
import {
  RUNNING_CONVERSATION_STATUSES,
  finishedConversationIds,
  isConversationRunning,
  runningConversationIds,
} from "../src/lib/plugin-sidebar.ts";

test("plugin-sidebar: starting and running statuses count as running", () => {
  assert.deepEqual(RUNNING_CONVERSATION_STATUSES, ["starting", "running"]);

  assert.equal(isConversationRunning({ id: "a", status: "running" }), true);
  assert.equal(isConversationRunning({ id: "b", status: "starting" }), true);
  assert.equal(isConversationRunning({ id: "c", status: "running", running: true }), true);

  assert.equal(isConversationRunning({ id: "d", status: "idle" }), false);
  assert.equal(isConversationRunning({ id: "e", status: "error" }), false);
  assert.equal(isConversationRunning({ id: "f", status: "syncing" }), false);
  // The renderer's `running` flag is authoritative when it is true.
  assert.equal(isConversationRunning({ id: "g", status: "idle", running: true }), true);
  // A stale/missing `running` flag does not hide an active status.
  assert.equal(isConversationRunning({ id: "h", status: "running", running: false }), true);
  assert.equal(isConversationRunning({ id: "i", status: "starting", running: false }), true);

  assert.equal(isConversationRunning(null), false);
  assert.equal(isConversationRunning(undefined), false);
  assert.equal(isConversationRunning({}), false);
});

test("plugin-sidebar: runningConversationIds keeps only running conversations, sorted and deduped", () => {
  const conversations = [
    { id: "b", status: "running" },
    { id: "a", status: "starting" },
    { id: "c", status: "idle" },
    { id: "d", status: "error", running: false },
    { id: "e", status: "idle", running: true },
    { id: "a", status: "running" },
    null,
    undefined,
    { id: "", status: "running" },
  ];
  assert.deepEqual(runningConversationIds(conversations), ["a", "b", "e"]);
});

test("plugin-sidebar: a conversation leaving running/starting for idle, completed or error counts as finished", () => {
  for (const status of ["idle", "completed", "error"]) {
    assert.deepEqual(
      finishedConversationIds(["c1"], [{ id: "c1", status }]),
      ["c1"],
      `status ${status} should finish the turn`,
    );
  }
  assert.deepEqual(
    finishedConversationIds(["c1"], [{ id: "c1", status: "idle", running: false }]),
    ["c1"],
  );
});

test("plugin-sidebar: no finished conversation means no refresh trigger", () => {
  // Still running (streaming chunks keep status/running unchanged).
  assert.deepEqual(
    finishedConversationIds(["c1"], [{ id: "c1", status: "running", running: true }]),
    [],
  );
  // starting -> running is a startup transition, not a finished turn.
  assert.deepEqual(
    finishedConversationIds(["c1"], [{ id: "c1", status: "starting" }]),
    [],
  );
  assert.deepEqual(
    finishedConversationIds(["c1"], [{ id: "c1", status: "running" }]),
    [],
  );
  // Idle conversation starting a new turn is not a finished turn either.
  assert.deepEqual(finishedConversationIds([], [{ id: "c1", status: "running" }]), []);
  // Unrelated conversations changing do not affect the running set.
  assert.deepEqual(
    finishedConversationIds(["c1"], [
      { id: "c1", status: "running", running: true },
      { id: "c2", status: "idle" },
    ]),
    [],
  );
  // A stale `running: true` flag keeps the conversation in the running set.
  assert.deepEqual(
    finishedConversationIds(["c1"], [{ id: "c1", status: "idle", running: true }]),
    [],
  );
});

test("plugin-sidebar: finishedConversationIds reports only the conversations that ended", () => {
  // Accepts a Set as well as an array of previous running IDs.
  assert.deepEqual(
    finishedConversationIds(new Set(["c1", "c2"]), [
      { id: "c1", status: "running", running: true },
      { id: "c2", status: "error" },
    ]),
    ["c2"],
  );
  // Multiple turns ending together are all reported once, sorted.
  assert.deepEqual(
    finishedConversationIds(["c2", "c1"], [
      { id: "c1", status: "idle" },
      { id: "c2", status: "completed" },
    ]),
    ["c1", "c2"],
  );
  // A conversation that vanished from the snapshot is no longer running.
  assert.deepEqual(finishedConversationIds(["c1"], []), ["c1"]);
  // Previous running IDs that are not in the current snapshot do not leak in.
  assert.deepEqual(
    finishedConversationIds(["c1"], [{ id: "c2", status: "running" }]),
    ["c1"],
  );
});

test("plugin-sidebar: empty or malformed inputs are safe", () => {
  assert.deepEqual(runningConversationIds([]), []);
  assert.deepEqual(runningConversationIds(null), []);
  assert.deepEqual(runningConversationIds(undefined), []);

  assert.deepEqual(finishedConversationIds([], []), []);
  assert.deepEqual(finishedConversationIds(null, null), []);
  assert.deepEqual(finishedConversationIds(undefined, undefined), []);
  // No current snapshot: do not claim a turn finished.
  assert.deepEqual(finishedConversationIds(["c1"], null), []);
  assert.deepEqual(finishedConversationIds(["c1"], undefined), []);
  assert.deepEqual(finishedConversationIds([], [{ id: "c1", status: "running" }]), []);
  // A non-array previous value is ignored instead of crashing or iterating characters.
  assert.deepEqual(finishedConversationIds("c1", [{ id: "c1", status: "idle" }]), []);
});

test("plugin-sidebar: streaming chunks do not refresh, one finished turn refreshes exactly once", () => {
  // Mirrors SidebarPluginWidgets: remember the previous running IDs, refresh
  // only when finishedConversationIds reports at least one finished turn.
  let previousRunningIds = [];
  let refreshCount = 0;
  const applySnapshot = (conversations) => {
    const runningIds = runningConversationIds(conversations);
    const finished = finishedConversationIds(previousRunningIds, conversations);
    previousRunningIds = runningIds;
    if (finished.length > 0) refreshCount += 1;
    return finished;
  };

  // Turn starts as "starting", becomes "running", then streams many chunks.
  assert.deepEqual(applySnapshot([{ id: "c1", status: "starting", running: false }]), []);
  assert.deepEqual(
    applySnapshot([{ id: "c1", status: "running", running: true, statusText: "正在执行…" }]),
    [],
  );
  for (let chunk = 0; chunk < 10; chunk += 1) {
    const finished = applySnapshot([
      {
        id: "c1",
        status: "running",
        running: true,
        statusText: `chunk ${chunk}`,
        updatedAt: `t${chunk}`,
      },
    ]);
    assert.deepEqual(finished, []);
  }
  assert.equal(refreshCount, 0);

  // Turn ends once: a single refresh.
  assert.deepEqual(applySnapshot([{ id: "c1", status: "idle", running: false }]), ["c1"]);
  assert.equal(refreshCount, 1);

  // Subsequent idle snapshots do not refresh again.
  assert.deepEqual(applySnapshot([{ id: "c1", status: "idle", running: false }]), []);
  assert.equal(refreshCount, 1);
});
