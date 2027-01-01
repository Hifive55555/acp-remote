import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setLocale, t } from "../src/lib/i18n.ts";
import {
  UNTAGGED_TAG_FILTER,
  filterConversationsByQuery,
  filterConversationsByTag,
  filterConversationsByTags,
  findVisibleConversation,
  firstVisibleConversationId,
  groupConversationsForSidebar,
  isConversationVisibleInView,
  nextVisibleConversationId,
  parseSidebarArchiveFilter,
  readSidebarTagToken,
  readSidebarStatusToken,
  tagDisplayName,
  workspaceSessionWatermark,
} from "../src/lib/format.ts";
import { menuFocusIndex } from "../src/lib/menu-keyboard.ts";

// These assertions cover the original Chinese UI copy.
setLocale("zh-CN");

function conversation(id, overrides = {}) {
  return {
    id,
    title: id,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    profileId: "local",
    hostName: "localhost",
    local: true,
    harnessLabel: "DSH",
    harnessKind: "dsh",
    workspaceLocal: "/home/me/project",
    workspaceRemote: "",
    filesSide: "A",
    envAllow: "AB",
    status: "idle",
    pendingPermission: null,
    pendingQuestions: [],
    tagIds: [],
    ...overrides,
  };
}

const tags = [
  { id: "tag-important", name: "重要", color: "#e56b8a", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "tag-plugin", name: "Plugin tag", color: "#3ba7ff", createdAt: "2026-01-01T00:00:00.000Z" },
  { id: "system:archived", name: "Archived", color: "#7d8796", createdAt: "2026-01-01T00:00:00.000Z", system: true },
];

test("conversation tags: rows can filter by tag, untagged, and search tag names", () => {
  const important = conversation("important", { title: "Release notes", tagIds: ["tag-important"] });
  const pluginTagged = conversation("plugin", { title: "Plugin work", tagIds: ["tag-plugin"] });
  const archivedOnly = conversation("archived", {
    title: "Old work",
    archivedAt: "2026-02-01T00:00:00.000Z",
    tagIds: ["system:archived"],
  });
  const untagged = conversation("untagged", { title: "Fresh work", tagIds: [] });
  const items = [important, pluginTagged, archivedOnly, untagged];

  assert.deepEqual(
    filterConversationsByTag(items, "tag-important", tags).map((item) => item.id),
    ["important"],
  );
  assert.deepEqual(
    filterConversationsByTag(items, "tag-plugin", tags).map((item) => item.id),
    ["plugin"],
  );
  assert.deepEqual(
    filterConversationsByTag(items, UNTAGGED_TAG_FILTER, tags).map((item) => item.id),
    ["archived", "untagged"],
  );
  assert.equal(filterConversationsByTag(items, null, tags).length, 4);

  // Tag search uses the localized display name of system tags and plugin tags.
  assert.deepEqual(
    filterConversationsByQuery(items, "重要", tags).map((item) => item.id),
    ["important"],
  );
  assert.deepEqual(
    filterConversationsByQuery(items, "已归档", tags).map((item) => item.id),
    ["archived"],
  );
});

test("conversation tags: search supports multiple tags and #/tag: tokens", () => {
  const both = conversation("both", { tagIds: ["tag-important", "tag-plugin"] });
  const onlyImportant = conversation("important", { tagIds: ["tag-important"] });
  const untagged = conversation("untagged", { tagIds: [] });
  const items = [both, onlyImportant, untagged];

  assert.deepEqual(
    filterConversationsByTags(items, ["tag-important", "tag-plugin"], tags).map((item) => item.id),
    ["both"],
    "multiple selected tags require every tag",
  );
  assert.deepEqual(
    filterConversationsByTags(items, ["tag-important"], tags).map((item) => item.id),
    ["both", "important"],
  );
  assert.deepEqual(
    filterConversationsByTags(items, [UNTAGGED_TAG_FILTER], tags).map((item) => item.id),
    ["untagged"],
  );
  assert.deepEqual(
    filterConversationsByTags(items, [UNTAGGED_TAG_FILTER, "tag-important"], tags),
    [],
    "untagged cannot be combined with a real tag",
  );
  assert.equal(filterConversationsByTags(items, [], tags), items);

  assert.deepEqual(readSidebarTagToken("#重"), {
    before: "",
    term: "重",
    prefix: "#",
  });
  assert.deepEqual(readSidebarTagToken("release #Plug"), {
    before: "release ",
    term: "Plug",
    prefix: "#",
  });
  assert.deepEqual(readSidebarTagToken("foo tag:重要"), {
    before: "foo ",
    term: "重要",
    prefix: "tag:",
  });
  assert.deepEqual(readSidebarTagToken("TAG:"), {
    before: "",
    term: "",
    prefix: "TAG:",
  });
  assert.equal(readSidebarTagToken("foo#bar"), null);
  assert.equal(readSidebarTagToken("#tag "), null);
  assert.equal(readSidebarTagToken("plain search"), null);
});

test("sidebar search: is: qualifiers map open and archived scopes", () => {
  assert.deepEqual(readSidebarStatusToken("is:arch"), {
    before: "",
    term: "arch",
    prefix: "is:",
  });
  assert.deepEqual(readSidebarStatusToken("release is:cl"), {
    before: "release ",
    term: "cl",
    prefix: "is:",
  });
  assert.deepEqual(readSidebarStatusToken("IS:"), {
    before: "",
    term: "",
    prefix: "IS:",
  });
  assert.equal(readSidebarStatusToken("island"), null);
  assert.equal(readSidebarStatusToken("is:archived "), null);

  for (const value of ["open", "unarchived", "active", "未归档", "OPEN"]) {
    assert.equal(parseSidebarArchiveFilter(value), "open", value);
  }
  for (const value of ["archived", "archive", "closed", "close", "已归档", "归档"]) {
    assert.equal(parseSidebarArchiveFilter(value), "archived", value);
  }
  assert.equal(parseSidebarArchiveFilter(""), null);
  assert.equal(parseSidebarArchiveFilter("unknown"), null);
});

test("conversation tags: grouping labels localize tags and the untagged bucket", () => {
  const items = [
    conversation("tagged", { tagIds: ["tag-important"] }),
    conversation("bare", { tagIds: [] }),
  ];
  const groups = groupConversationsForSidebar(items, [], tags, "workspace-tag");
  const names = groups.map((group) => group.name).sort();
  assert.deepEqual(names, ["project · 未标记", "project · 重要"]);
  assert.equal(names.some((name) => name.includes("Untagged")), false);

  const tagFirst = groupConversationsForSidebar(items, [], tags, "tag-workspace");
  assert.ok(tagFirst.some((group) => group.name === "未标记"));
  assert.ok(tagFirst.some((group) => group.name === "重要"));

  // System tags resolve to the localized archived label instead of the saved fallback.
  assert.equal(tagDisplayName({ id: "system:archived", name: "Archived", system: true }), "已归档");

  setLocale("en");
  assert.equal(tagDisplayName({ id: "system:archived", name: "Archived", system: true }), "Archived");
  assert.equal(t("Untagged"), "Untagged");
  setLocale("zh-CN");
  assert.equal(t("Untagged"), "未标记");
});

test("conversation tags: archived rows stay out of the active view and its fallback selection", () => {
  const active = conversation("active", { updatedAt: "2026-01-02T00:00:00.000Z" });
  const archived = conversation("archived", {
    archivedAt: "2026-01-03T00:00:00.000Z",
    updatedAt: "2026-01-03T00:00:00.000Z",
  });
  const shared = { ...conversation("shared"), shared: { peerId: "peer" } };
  const conversations = [archived, active];

  assert.equal(isConversationVisibleInView(active, false), true);
  assert.equal(isConversationVisibleInView(archived, false), false);
  assert.equal(isConversationVisibleInView(archived, true), true);

  // With no explicit selection, the active view selects the active conversation.
  assert.equal(
    findVisibleConversation(conversations, [], null, false)?.id,
    "active",
  );
  // All-archived state: no fallback in the active view, so the main pane is empty.
  assert.equal(findVisibleConversation([archived], [], null, false), null);
  assert.equal(findVisibleConversation([archived], [], "archived", false), null);
  // Archived view only uses archived conversations, not a raw fallback.
  assert.equal(findVisibleConversation(conversations, [], "archived", true)?.id, "archived");
  assert.equal(findVisibleConversation(conversations, [], "active", true), null);
  // Shared conversations are visible in both views.
  assert.equal(findVisibleConversation(conversations, [shared], "shared", true)?.id, "shared");

  // Archiving the selected conversation picks the next visible row in the current view.
  assert.equal(nextVisibleConversationId(conversations, [], false, "active"), null);
  assert.equal(
    nextVisibleConversationId(
      [active, conversation("second")],
      [],
      false,
      "active",
    ),
    "second",
  );
  assert.equal(
    nextVisibleConversationId([archived, conversation("old", { archivedAt: "2026-01-04T00:00:00.000Z" })], [], true, "archived"),
    "old",
  );
  assert.equal(firstVisibleConversationId(conversations, [], true), "archived");
  assert.equal(firstVisibleConversationId(conversations, [], false), "active");
});

test("context menu: roving focus wraps with arrow keys and supports Home/End", () => {
  assert.equal(menuFocusIndex(-1, 4, "ArrowDown"), 0);
  assert.equal(menuFocusIndex(-1, 4, "ArrowUp"), 3);
  assert.equal(menuFocusIndex(0, 4, "ArrowDown"), 1);
  assert.equal(menuFocusIndex(3, 4, "ArrowDown"), 0);
  assert.equal(menuFocusIndex(0, 4, "ArrowUp"), 3);
  assert.equal(menuFocusIndex(2, 4, "ArrowUp"), 1);
  assert.equal(menuFocusIndex(2, 4, "Home"), 0);
  assert.equal(menuFocusIndex(1, 4, "End"), 3);
  assert.equal(menuFocusIndex(0, 4, "Enter"), null);
  assert.equal(menuFocusIndex(0, 4, "Tab"), null);
  assert.equal(menuFocusIndex(0, 0, "ArrowDown"), null);
});

test("context menu: modals opened from the conversation menu restore focus to its trigger", () => {
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const modal = read("src/components/ui.tsx");
  assert.match(modal, /returnFocusTo\?: HTMLElement \| null/);
  assert.match(modal, /const explicit =[\s\S]*?returnFocusTo && returnFocusTo\.isConnected/);
  assert.match(modal, /explicit \?\? \(active && active !== document\.body/);
  assert.match(
    read("src/components/RenameConversationModal.tsx"),
    /<Modal[\s\S]*?returnFocusTo=\{returnFocusTo\}/,
  );
  assert.match(
    read("src/components/ConversationTagsModal.tsx"),
    /<Modal[\s\S]*?returnFocusTo=\{returnFocusTo\}/,
  );
  assert.match(
    read("src/components/ConfirmDialog.tsx"),
    /<Modal[\s\S]*?returnFocusTo=\{returnFocusTo\}/,
  );
  const sidebar = read("src/components/Sidebar.tsx");
  assert.match(sidebar, /actions\.renameConversation\(id, menu\.anchor\)/);
  assert.match(sidebar, /actions\.editConversationTags\(id, menu\.anchor\)/);
  assert.match(sidebar, /actions\.deleteConversation\(id, menu\.anchor\)/);
  const app = read("src/App.tsx");
  assert.match(
    app,
    /<RenameConversationModal[\s\S]*?returnFocusTo=\{renameReturnFocus\}/,
  );
  assert.match(
    app,
    /<ConversationTagsModal[\s\S]*?returnFocusTo=\{tagEditorReturnFocus\}/,
  );
  assert.match(
    app,
    /<ConfirmDialog[\s\S]*?returnFocusTo=\{deleteReturnFocus\}/,
  );
});

test("conversation tags: editor uses a chip input instead of a global tag list", () => {
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const modal = read("src/components/ConversationTagsModal.tsx");
  assert.match(modal, /className="tag-chip-list"/);
  assert.match(modal, /className="tag-chip"/);
  assert.match(modal, /event\.key === "Enter"[\s\S]*?addTag\(\)/);
  assert.match(modal, /className="tag-chip-remove"[\s\S]*?removeTag\(tag\.id\)/);
  assert.match(modal, /api\.setConversationTags\(conversation\.id, nextIds\)/);
  assert.doesNotMatch(modal, /type="checkbox"/);
  assert.doesNotMatch(modal, /tag-option-list/);
  assert.doesNotMatch(modal, /Manage tags/);
  const settings = read("src/components/AppSettingsModal.tsx");
  assert.doesNotMatch(settings, /ConversationTagsSettings/);
  assert.doesNotMatch(read("src/App.tsx"), /onManageTags/);
});

test("conversation tags: row tag display is a persisted opt-in setting", () => {
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const app = read("src/App.tsx");
  assert.match(app, /readPreference\("acp-remote-show-conversation-tags"\) === "1"/);
  assert.match(app, /savePreference\("acp-remote-show-conversation-tags"/);
  assert.match(app, /showConversationTags=\{showConversationTags\}/);
  const sidebar = read("src/components/Sidebar.tsx");
  assert.match(sidebar, /showConversationTags = false/);
  assert.match(sidebar, /showConversationTags\s*\?/);
  const settings = read("src/components/AppSettingsModal.tsx");
  assert.match(settings, /type="checkbox"[\s\S]*?showConversationTags/);
  assert.match(settings, /Show tags under conversation rows/);
  setLocale("zh-CN");
  assert.equal(t("Show tags under conversation rows"), "在会话行下方显示标签");
  assert.equal(t("Context usage unknown"), "上下文占用未知");
});

test("conversation tags: sidebar filter lives in the search field with removable chips", () => {
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const sidebar = read("src/components/Sidebar.tsx");
  assert.doesNotMatch(sidebar, /sidebar-tag-filter/);
  assert.match(sidebar, /filterConversationsByTags\(/);
  assert.match(sidebar, /readSidebarTagToken\(searchQuery\)/);
  assert.match(sidebar, /className="sidebar-search-tag"/);
  assert.match(sidebar, /className="sidebar-tag-suggestions"/);
  assert.match(sidebar, /className="sidebar-search-tag-remove"/);
  assert.match(sidebar, /openTagPicker/);
  assert.match(sidebar, /event\.key === "ArrowDown" \|\| event\.key === "ArrowUp"/);
  assert.match(sidebar, /event\.key === "Enter" && suggestionCount/);
  setLocale("zh-CN");
  assert.equal(t("Add tag filter"), "添加标签筛选");
  assert.equal(t("No matching tags"), "没有匹配的标签");
  assert.equal(t("Remove tag filter “{name}”", { name: "重要" }), "移除标签筛选「重要」");
});

test("sidebar search: archive filter uses is:open / is:archived and defaults to open", () => {
  const read = (path) =>
    readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const sidebar = read("src/components/Sidebar.tsx");
  assert.match(sidebar, /readSidebarStatusToken\(searchQuery\)/);
  assert.match(sidebar, /parseSidebarArchiveFilter\(term\)/);
  assert.match(sidebar, /chooseArchiveFilter/);
  assert.match(sidebar, /className=\{`icon-btn sidebar-search-status-btn/);
  assert.match(sidebar, /sidebar-search-status-chip/);
  assert.match(sidebar, /t\("Filter by archive status"\)/);
  assert.match(sidebar, /hint: "is:open"/);
  assert.match(sidebar, /hint: "is:archived"/);
  assert.doesNotMatch(sidebar, /sidebar-view-controls/);
  assert.doesNotMatch(sidebar, /sidebar-filter-chip/);
  const app = read("src/App.tsx");
  assert.match(app, /const \[showArchived, setShowArchived\] = useState\(false\)/);
  assert.doesNotMatch(app, /acp-remote-show-archived/);
  setLocale("zh-CN");
  assert.equal(t("Unarchived"), "未归档");
  assert.equal(t("Filter by archive status"), "按归档状态筛选");
  assert.equal(t("Remove archive filter"), "移除归档筛选");
});
