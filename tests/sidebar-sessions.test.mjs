import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConversationMarker } from "../electron/lib/conversation-marker.mjs";
import { resolveHarnessMarker } from "../src/lib/harness-marker.ts";
import {
  WORKSPACE_SESSION_AUTO_MAX,
  WORKSPACE_SESSION_PAGE_SIZE,
  filterConversationsByQuery,
  groupConversationsByWorkspace,
  groupSharedConversations,
  harnessTone,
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

test("sidebar workspace names parse Windows drive and UNC paths", () => {
  assert.equal(groupConversationsByWorkspace([conversation("drive", { workspaceLocal: "D:\\work\\demo" })])[0].name, "demo");
  assert.equal(
    groupConversationsByWorkspace([conversation("unc", { workspaceLocal: "\\\\server\\share\\demo\\" })])[0].name,
    "demo",
  );
  assert.equal(
    groupConversationsByWorkspace([conversation("mixed", { workspaceLocal: "C:\\work/demo/" })])[0].name,
    "demo",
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

test("sidebar search: filters conversations by title, workspace, host, and Harness", () => {
  const items = [
    conversation("alpha", {
      title: "Fix login bug",
      hostName: "devbox",
      harnessLabel: "DSH · 1.0",
      harnessKind: "dsh",
    }),
    conversation("beta", {
      title: "Polish sidebar",
      workspaceLocal: "/home/me/design",
      hostName: "studio",
      harnessLabel: "Codex",
      harnessKind: "codex",
    }),
    conversation("gamma", {
      title: "Deploy notes",
      workspaceLocal: "/srv/ops",
      harnessLabel: "Claude",
      harnessKind: "claude",
    }),
  ];

  assert.deepEqual(
    filterConversationsByQuery(items, "").map((conv) => conv.id),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(
    filterConversationsByQuery(items, "  ").map((conv) => conv.id),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(
    filterConversationsByQuery(items, "LOGIN").map((conv) => conv.id),
    ["alpha"],
  );
  assert.deepEqual(
    filterConversationsByQuery(items, "design").map((conv) => conv.id),
    ["beta"],
  );
  assert.deepEqual(
    filterConversationsByQuery(items, "studio").map((conv) => conv.id),
    ["beta"],
  );
  assert.deepEqual(
    filterConversationsByQuery(items, "claude").map((conv) => conv.id),
    ["gamma"],
  );
  // Every whitespace-separated term must match.
  assert.deepEqual(
    filterConversationsByQuery(items, "sidebar design").map((conv) => conv.id),
    ["beta"],
  );
  assert.deepEqual(filterConversationsByQuery(items, "sidebar login"), []);
});

test("sidebar sessions: plugin markers validate and resolve provider icon plus badge", () => {
  assert.deepEqual(
    normalizeConversationMarker({ icon: " Codex ", badge: "SmartRouter" }),
    { icon: "codex", badge: "smartrouter" },
  );
  assert.deepEqual(
    normalizeConversationMarker({ icon: "claude", badge: "unknown" }),
    { icon: "claude" },
  );
  assert.equal(normalizeConversationMarker({ icon: "../codex", badge: "http://evil" }), null);
  assert.equal(normalizeConversationMarker(null), null);

  assert.deepEqual(resolveHarnessMarker("smartrouter-conn-1", { icon: "claude", badge: "smartrouter" }), {
    kind: "claude",
    iconFile: "claude.svg",
    badgeFile: "smartrouter.svg",
  });
  assert.deepEqual(resolveHarnessMarker("smartrouter-conn-1", { icon: "codex", badge: "smartrouter" }), {
    kind: "codex",
    iconFile: "codex.png",
    badgeFile: "smartrouter.svg",
  });
  assert.deepEqual(
    resolveHarnessMarker("smartrouter-conn-1", { icon: "antigravity", badge: "smartrouter" }),
    { kind: "antigravity", iconFile: "antigravity.svg", badgeFile: "smartrouter.svg" },
  );
  // Unknown marker keys are ignored; SmartRouter falls back to its letter marker.
  assert.deepEqual(resolveHarnessMarker("smartrouter-conn-1", { icon: "evil", badge: "evil" }), {
    kind: "smartrouter",
    iconFile: "",
    badgeFile: "",
  });
});

test("sidebar sessions: SmartRouter harnesses use the banana tone", () => {
  assert.equal(harnessTone("smartrouter"), "tone-banana");
  assert.equal(harnessTone("smartrouter-conn-1"), "tone-banana");
  assert.equal(harnessTone("SmartRouter-conn-1"), "tone-banana");
  assert.equal(harnessTone("dsh"), "tone-blue");
  assert.equal(harnessTone("codex"), "tone-green");
  assert.equal(harnessTone("claude"), "tone-amber");
  assert.equal(harnessTone("antigravity"), "tone-violet");
  assert.equal(harnessTone("plugin-other"), "tone-gray");
});

test("sidebar sessions: pinned conversations stay first and bring their workspace to the top", () => {
  const olderPinned = conversation("older-pinned", {
    pinned: true,
    lastUserMessageAt: "2026-01-01T00:00:00.000Z",
  });
  const newerNormal = conversation("newer-normal", {
    lastUserMessageAt: "2026-02-01T00:00:00.000Z",
  });
  assert.deepEqual(
    groupConversationsByWorkspace([newerNormal, olderPinned]).map((group) =>
      group.conversations.map((conv) => conv.id),
    ),
    [["older-pinned", "newer-normal"]],
  );

  const pinnedOldWorkspace = conversation("pinned-old", {
    pinned: true,
    workspaceLocal: "/home/me/old",
    lastUserMessageAt: "2025-01-01T00:00:00.000Z",
  });
  const newestWorkspace = conversation("newest", {
    workspaceLocal: "/home/me/new",
    lastUserMessageAt: "2026-02-01T00:00:00.000Z",
  });
  assert.deepEqual(
    groupConversationsByWorkspace([newerNormal, pinnedOldWorkspace, newestWorkspace]).map(
      (group) => group.key,
    ),
    ["server-1|/home/me/old", "server-1|/home/me/new", "server-1|/home/me/project"],
  );
});

const sidebarGroupings = {
  workspace: groupConversationsByWorkspace,
  shared: (conversations) =>
    groupSharedConversations(conversations.map((conv) => ({
      ...conv,
      shared: {
        peerId: "peer",
        peerName: "Peer",
        workspaceId: conv.workspaceLocal,
        workspacePath: conv.workspaceLocal,
        mode: "continue",
        readOnly: false,
        online: true,
      },
    }))),
};

for (const [kind, groupConversations] of Object.entries(sidebarGroupings)) {
  const groupOrder = (conversations) => groupConversations(conversations).map(
    (group) => group.conversations.map((conv) => conv.id),
  );

  test(`sidebar sessions: concurrent output keeps ${kind} order stable until a user sends a prompt`, () => {
    const first = conversation("first", {
      lastUserMessageAt: "2026-01-02T00:00:00.000Z",
    });
    const second = conversation("second", {
      lastUserMessageAt: "2026-01-03T00:00:00.000Z",
    });
    const other = conversation("other", {
      lastUserMessageAt: "2026-01-04T00:00:00.000Z",
      workspaceLocal: "/home/me/other",
    });
    let conversations = [first, second, other];
    const expected = [["other"], ["second", "first"]];
    assert.deepEqual(groupOrder(conversations), expected);

    // Each incoming update moves its conversation to the front of the backend's
    // snapshot. Adjacent updates alternate between two concurrent streams.
    [first.id, second.id, first.id, second.id].forEach((id, index) => {
      const source = conversations.find((conv) => conv.id === id);
      const updatedAt = new Date(Date.UTC(2026, 0, 5, 0, 0, index)).toISOString();
      conversations = [
        { ...source, updatedAt, status: "running" },
        ...conversations.filter((conv) => conv.id !== id),
      ];
      const snapshotOrder = conversations.map((conv) => conv.id);
      assert.deepEqual(groupOrder(conversations), expected);
      assert.deepEqual(conversations.map((conv) => conv.id), snapshotOrder);
    });

    conversations = conversations.map((conv) => conv.id === first.id
      ? { ...conv, lastUserMessageAt: "2026-01-06T00:00:00.000Z" }
      : conv);
    assert.deepEqual(groupOrder(conversations), [["first", "second"], ["other"]]);
  });

  test(`sidebar sessions: ${kind} uses creation dates for legacy sessions and stable keys for ties`, () => {
    const legacy = conversation("legacy", { createdAt: "2026-01-02T00:00:00.000Z" });
    const oldest = conversation("oldest", { createdAt: "invalid" });
    const invalid = conversation("b", {
      lastUserMessageAt: "invalid",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    const tied = conversation("a");
    const tiedWorkspace = conversation("another workspace", { workspaceLocal: "/home/me/zzz" });
    const latestWorkspace = conversation("latest workspace", {
      workspaceLocal: "/home/me/after",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const conversations = [oldest, invalid, tiedWorkspace, legacy, latestWorkspace, tied];
    const expected = [["latest workspace"], ["legacy", "a", "b", "oldest"], ["another workspace"]];
    assert.deepEqual(groupOrder(conversations), expected);
    assert.deepEqual(groupOrder([...conversations].reverse()), expected);
  });

  test(`sidebar sessions: a new empty session keeps its ${kind} group in place until the first prompt`, () => {
    const other = conversation("other", {
      workspaceLocal: "/home/me/other",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    const empty = conversation("empty", { createdAt: "2026-01-04T00:00:00.000Z" });

    for (const lastUserMessageAt of [undefined, "2026-01-02T00:00:00.000Z"]) {
      const older = conversation("older", { lastUserMessageAt });
      assert.deepEqual(groupOrder([older, other]), [["other"], ["older"]]);
      assert.deepEqual(groupOrder([empty, older, other]), [["other"], ["empty", "older"]]);
      assert.deepEqual(
        groupOrder([{ ...empty, lastUserMessageAt: "2026-01-05T00:00:00.000Z" }, older, other]),
        [["empty", "older"], ["other"]],
      );
    }
  });
}

test("shared sidebar: search across peer and workspace names, without merging devices", () => {
  const items = ["Laptop", "Desktop"].map((peerName) => conversation("peer:" + peerName + ":123", {
    title: "Review changes",
    shared: {
      peerId: peerName,
      peerName,
      workspaceId: "project",
      workspaceName: "ACP Remote",
      workspacePath: "/work/repository",
      online: peerName === "Desktop",
      readOnly: peerName !== "Desktop",
      mode: "continue",
    },
  }));
  const matches = filterConversationsByQuery(items, "laptop Acp review repository");
  assert.deepEqual(matches, [items[0]]);
  const groups = groupSharedConversations(filterConversationsByQuery(items, "ACP"));
  assert.equal(groups.length, 2);
  assert.equal(groups.find(g => g.peerName === "Laptop").online, false);
  assert.equal(groups.find(g => g.peerName === "Desktop").readOnly, false);
  assert.deepEqual(filterConversationsByQuery(items, "unknown device"), []);
});
