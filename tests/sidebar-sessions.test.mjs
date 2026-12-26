import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKSPACE_SESSION_AUTO_MAX,
  WORKSPACE_SESSION_PAGE_SIZE,
  groupConversationsByWorkspace,
  workspaceSessionWatermark,
} from "../src/lib/format.ts";

function conversation(id, overrides = {}) {
  return {
    id,
    title: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    profileId: "server-1",
    hostName: "server",
    local: false,
    workspaceLocal: "/home/me/project",
    workspaceRemote: "/srv/project",
    filesSide: "A",
    envAllow: "AB",
    harnessLabel: "DSH",
    harnessKind: "dsh",
    status: "idle",
    pendingPermission: null,
    pendingQuestions: [],
    ...overrides,
  };
}

test("sidebar sessions: shows one page by default and reveals active or selected rows", () => {
  const conversations = Array.from({ length: 10 }, (_, index) => conversation(`c${index}`));
  assert.equal(workspaceSessionWatermark(conversations, null), WORKSPACE_SESSION_PAGE_SIZE);
  assert.equal(workspaceSessionWatermark(conversations, "c7"), 8);
  assert.equal(
    workspaceSessionWatermark(
      conversations.map((item, index) => (index === 8 ? { ...item, status: "running" } : item)),
      null,
    ),
    9,
  );
  assert.equal(
    workspaceSessionWatermark(
      conversations.map((item, index) => (index === 9 ? { ...item, pendingPermission: {} } : item)),
      null,
    ),
    10,
  );
  assert.equal(
    workspaceSessionWatermark(
      conversations.map((item, index) =>
        index === 3 ? { ...item, pendingQuestions: [{ requestId: "q" }] } : item,
      ),
      null,
    ),
    5,
  );
  assert.equal(
    workspaceSessionWatermark(
      Array.from({ length: 60 }, (_, index) =>
        conversation(`c${index}`, index === WORKSPACE_SESSION_AUTO_MAX + 5 ? { status: "running" } : {}),
      ),
      null,
    ),
    WORKSPACE_SESSION_PAGE_SIZE,
  );
  assert.equal(
    workspaceSessionWatermark(Array.from({ length: 60 }, (_, index) => conversation(`c${index}`)), "c55"),
    56,
  );
});

test("sidebar sessions: workspace groups carry the host and file side for the add button", () => {
  const remote = groupConversationsByWorkspace(
    [conversation("remote", { filesSide: "B", workspaceRemote: "/srv/project" })],
    [{ id: "server-1", name: "Server" }],
  );
  assert.equal(remote[0].profileId, "server-1");
  assert.equal(remote[0].filesSide, "B");

  const local = groupConversationsByWorkspace(
    [
      conversation("local", {
        profileId: "local",
        local: true,
        filesSide: "A",
        workspaceLocal: "/home/me/project",
      }),
    ],
    [{ id: "local", name: "本机" }],
  );
  assert.equal(local[0].profileId, "local");
  assert.equal(local[0].filesSide, "A");
});
