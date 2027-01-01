import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layoutGitGraph } from "../src/lib/git-graph.ts";
import {
  diffRequestForChange,
  formatGitDate,
  formatGitDateTime,
  gitChangeStatusLabel,
  gitDiffScopeLabel,
  groupGitChanges,
} from "../src/lib/git.ts";
import { setLocale, t } from "../src/lib/i18n.ts";
import { groupTranscriptTurns } from "../src/lib/turn.ts";

const source = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

function commit(hash, parents = [], extra = {}) {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    parents,
    author: { name: "Tester", email: "tester@example.com" },
    date: "2027-01-01T00:00:00Z",
    refs: [],
    subject: `commit ${hash}`,
    body: "",
    ...extra,
  };
}

test("git graph: linear history stays on one lane", () => {
  const rows = layoutGitGraph([commit("c3", ["c2"]), commit("c2", ["c1"]), commit("c1", [])]);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((row) => row.lane),
    [0, 0, 0],
  );
  assert.deepEqual(rows[0].before, []);
  assert.deepEqual(rows[0].after, ["c2"]);
  assert.deepEqual(rows[0].parentLanes, [0]);
  assert.deepEqual(rows[1].before, ["c2"]);
  assert.deepEqual(rows[1].after, ["c1"]);
  assert.deepEqual(rows[1].parentLanes, [0]);
  assert.deepEqual(rows[2].before, ["c1"]);
  assert.deepEqual(rows[2].after, []);
  assert.deepEqual(rows[2].parentLanes, []);
  assert.equal(rows.every((row) => row.laneCount === 1 && !row.isMerge), true);
});

test("git graph: merge and branch commits allocate lanes, colors and converging edges", () => {
  const commits = [
    commit("m", ["main1", "feat1"]),
    commit("feat1", ["base"]),
    commit("main1", ["base"]),
    commit("base", []),
  ];
  const rows = layoutGitGraph(commits);
  assert.equal(rows[0].commit.hash, "m");
  assert.equal(rows[0].isMerge, true);
  assert.equal(rows[0].lane, 0);
  assert.equal(rows[0].laneCount, 2);
  assert.deepEqual(rows[0].parentLanes, [0, 1]);
  assert.deepEqual(rows[0].after, ["main1", "feat1"]);
  assert.equal(rows[0].afterColors[0], rows[0].color);
  assert.notEqual(rows[0].afterColors[1], rows[0].color);

  assert.equal(rows[1].commit.hash, "feat1");
  assert.equal(rows[1].lane, 1);
  assert.equal(rows[1].after[0], "main1");
  assert.equal(rows[1].after[1], "base");

  assert.equal(rows[2].commit.hash, "main1");
  assert.equal(rows[2].lane, 0);
  assert.deepEqual(rows[2].parentLanes, [1], "main converges into the lane already expecting base");
  assert.equal(rows[2].after[1], "base");

  assert.equal(rows[3].commit.hash, "base");
  assert.equal(rows[3].lane, 1);
  assert.deepEqual(rows[3].after, []);
  assert.deepEqual(rows[3].parentLanes, []);
});

test("git graph: octopus merges use distinct lanes and later pages preserve earlier rows", () => {
  const commits = [
    commit("octo", ["a", "b", "c"]),
    commit("a", ["base"]),
    commit("b", ["base"]),
    commit("c", ["base"]),
    commit("base", []),
  ];
  const full = layoutGitGraph(commits);
  assert.deepEqual(full[0].parentLanes, [0, 1, 2]);
  assert.equal(full[0].laneCount, 3);
  assert.equal(new Set(full[0].afterColors).size, 3);
  assert.deepEqual(
    full.slice(0, 2),
    layoutGitGraph(commits.slice(0, 2)),
    "layout of loaded pages is stable when more commits are appended",
  );

  const disconnected = layoutGitGraph([commit("r1", []), commit("r2", [])]);
  assert.deepEqual(
    disconnected.map((row) => row.lane),
    [0, 0],
  );
});

test("git helpers: group changes, build diff requests, format dates and localize labels", () => {
  const changes = [
    {
      path: "conflict.ts",
      indexStatus: "U",
      worktreeStatus: "U",
      untracked: false,
      conflicted: true,
    },
    {
      path: "staged.ts",
      indexStatus: "M",
      worktreeStatus: ".",
      untracked: false,
      conflicted: false,
    },
    {
      path: "both.ts",
      oldPath: "old-both.ts",
      indexStatus: "R",
      worktreeStatus: "M",
      untracked: false,
      conflicted: false,
    },
    {
      path: "unstaged.ts",
      indexStatus: ".",
      worktreeStatus: "M",
      untracked: false,
      conflicted: false,
    },
    {
      path: "new.ts",
      indexStatus: "?",
      worktreeStatus: "?",
      untracked: true,
      conflicted: false,
    },
  ];
  const grouped = groupGitChanges(changes);
  assert.deepEqual(grouped.conflicts.map((item) => item.path), ["conflict.ts"]);
  assert.deepEqual(grouped.staged.map((item) => item.path), ["staged.ts", "both.ts"]);
  assert.deepEqual(grouped.unstaged.map((item) => item.path), ["both.ts", "unstaged.ts"]);
  assert.deepEqual(grouped.untracked.map((item) => item.path), ["new.ts"]);
  assert.deepEqual(grouped, {
    conflicts: [changes[0]],
    staged: [changes[1], changes[2]],
    unstaged: [changes[2], changes[3]],
    untracked: [changes[4]],
  });

  assert.deepEqual(diffRequestForChange(changes[0], "conflicts"), {
    scope: "conflict",
    path: "conflict.ts",
  });
  assert.deepEqual(diffRequestForChange(changes[2], "staged"), {
    scope: "staged",
    path: "both.ts",
    oldPath: "old-both.ts",
  });
  assert.deepEqual(diffRequestForChange(changes[2], "unstaged"), {
    scope: "working",
    path: "both.ts",
    oldPath: "old-both.ts",
  });
  assert.deepEqual(diffRequestForChange(changes[4], "untracked"), {
    scope: "untracked",
    path: "new.ts",
  });

  assert.equal(formatGitDate("not-a-date", "zh-CN"), "not-a-date");
  assert.equal(formatGitDateTime("", "zh-CN"), "");
  assert.ok(formatGitDate("2027-01-01T00:00:00Z", "en-US").length > 0);
  assert.ok(formatGitDateTime("2027-01-01T00:00:00Z", "zh-CN").length > 0);

  setLocale("zh-CN");
  assert.equal(t("Beta13 experiment"), "Beta13 实验");
  assert.equal(gitChangeStatusLabel("M"), "已修改");
  assert.equal(gitChangeStatusLabel("?"), "未跟踪");
  assert.equal(gitDiffScopeLabel("working"), "未暂存");
  assert.equal(gitDiffScopeLabel("commit"), "提交");
  assert.equal(t("All repositories"), "所有仓库");
  assert.equal(t("Switch repository"), "切换仓库");
  assert.equal(t("Worktree"), "工作树");
  assert.equal(t("Main repository: {name}", { name: "main-repo" }), "主仓库：main-repo");
  assert.equal(t("No Git repositories found in this workspace"), "此工作区中未找到 Git 仓库");
  assert.equal(t("Loading repositories…"), "正在加载仓库…");
  assert.equal(t("Failed to load Git repositories"), "加载 Git 仓库失败");
  assert.equal(
    t("Some folders were skipped while scanning for Git repositories"),
    "扫描 Git 仓库时跳过了部分文件夹",
  );
  assert.equal(t("{count} changes", { count: 3 }), "3 处更改");
  assert.equal(t("{count} repositories", { count: 2 }), "2 个仓库");
  assert.equal(t("{count} commits", { count: 5 }), "5 个提交");
  setLocale("en");
  assert.equal(t("Beta13 experiment"), "Beta13 experiment");
  assert.equal(gitChangeStatusLabel("M"), "Modified");
  assert.equal(gitDiffScopeLabel("untracked"), "Untracked");
  assert.equal(t("Turn changes"), "Turn changes");
  setLocale("zh-CN");
  assert.equal(t("Turn changes"), "本轮改动");
  assert.equal(t("Filter history by ref"), "按引用过滤提交历史");
  assert.equal(t("View this turn's changes"), "查看本轮改动");
  setLocale("en");
});

test("git UI wiring: Beta13 experimental Git tab, views and protocol hooks are present", () => {
  const sidebar = source("src/components/PreviewSidebar.tsx");
  assert.match(sidebar, /const GIT_OVERVIEW_KEY = "git:overview"/);
  assert.match(sidebar, /<GitBranch size=\{12\} \/>/);
  assert.match(
    sidebar,
    /import \{[\s\S]*?GitCommitView[\s\S]*?GitDiffView[\s\S]*?GitLocationsOverview[\s\S]*?GitOverview[\s\S]*?GitTurnDiffView[\s\S]*?\} from "\.\/GitPanel"/,
  );
  assert.doesNotMatch(sidebar, /t\("Beta13 experiment"\)/);
  assert.doesNotMatch(sidebar, /preview-beta-badge/);
  assert.doesNotMatch(sidebar, /preview-topbar/);
  assert.match(sidebar, /className="preview-tabbar"/);
  assert.match(sidebar, /className="preview-tabbar-scroll"/);
  assert.match(sidebar, /className="preview-tabbar-actions"/);
  assert.match(sidebar, /className="preview-breadcrumb"/);
  assert.match(sidebar, /className="pin-dot"/);
  assert.match(sidebar, /function resolveActiveGitLocation\(/);
  assert.match(sidebar, /if \(locations\.length === 1\) return locations\[0\]/);
  assert.match(sidebar, /\[gitLocationsError, setGitLocationsError\]/);
  assert.match(sidebar, /\[gitLocationStatuses, setGitLocationStatuses\]/);
  assert.match(sidebar, /api\.getWorkspaceGitStatus\(conversation\.id/);
  assert.match(sidebar, /api\.getWorkspaceGitLog\(conversation\.id/);
  assert.match(sidebar, /api\.getWorkspaceGitCommit\(conversation\.id/);
  assert.match(sidebar, /api\.getWorkspaceGitDiff\(conversation\.id/);
  assert.match(sidebar, /onLoadMore=\{\(\) => void loadMoreGit\(\)\}/);
  assert.match(sidebar, /api\.getWorkspaceGitRefs\(conversation\.id/);
  assert.match(sidebar, /api\.getWorkspaceGitTurnDiff\(conversation\.id/);
  assert.match(sidebar, /api\.getWorkspaceGitLocations\(conversation\.id, \{ fresh \}\)/);
  assert.match(sidebar, /api\.getWorkspaceGitStatus\(conversation\.id, \{\s*fresh,\s*locationId: location\.id,?\s*\}\)/);
  assert.match(sidebar, /api\.getWorkspaceGitCommit\(conversation\.id, tab\.git\.hash, \{\s*locationId: tab\.git\.locationId,?\s*\}\)/);
  assert.match(sidebar, /api\.getWorkspaceGitDiff\(conversation\.id, tab\.git\.request, \{\s*locationId: tab\.git\.locationId,?\s*\}\)/);
  assert.match(sidebar, /api\.getWorkspaceGitLog\(conversation\.id, \{[\s\S]*?locationId/);
  assert.match(sidebar, /api\.getWorkspaceGitRefs\(conversation\.id, \{ fresh, locationId: activeId \}\)/);
  assert.match(sidebar, /acp-remote-preview-git-location:/);
  assert.match(sidebar, /localStorage\.getItem\(`\$\{GIT_LOCATION_STORAGE_PREFIX\}\$\{conversationId\}`\)/);
  assert.match(sidebar, /localStorage\.setItem\(key, locationId\)/);
  assert.match(sidebar, /localStorage\.removeItem\(key\)/);
  assert.match(sidebar, /const selectGitLocation = useCallback/);
  assert.match(sidebar, /`git-commit:\$\{locationId \?\? "\."\}:\$\{hash\}`/);
  assert.match(sidebar, /`git-diff:\$\{locationId \?\? "\."\}/);
  assert.match(sidebar, /<GitLocationsOverview/);
  assert.match(sidebar, /location=\{activeGitLocation\}/);
  assert.match(sidebar, /onBackToLocations=\{\(\) => selectGitLocation\(null\)\}/);
  assert.match(sidebar, /const changeGitRef = useCallback/);
  assert.match(sidebar, /const autoRefreshGit = useCallback/);
  assert.match(sidebar, /window\.addEventListener\("focus", onFocus\)/);
  assert.match(sidebar, /refreshGit\(\{ fresh: true \}\)/);
  assert.match(sidebar, /const openGitTurn = useCallback/);
  assert.match(sidebar, /<GitTurnDiffView/);

  const panel = source("src/components/GitPanel.tsx");
  assert.match(panel, /layoutGitGraph\(commits\)/);
  assert.match(panel, /export function GitOverview/);
  assert.match(panel, /export function GitLocationsOverview/);
  assert.match(panel, /export function GitCommitView/);
  assert.match(panel, /export function GitDiffView/);
  assert.match(panel, /export function GitTurnDiffView/);
  assert.match(panel, /export function gitLocationLabel/);
  assert.match(panel, /t\("Beta13 experiment"\)/);
  assert.match(panel, /t\("Worktree"\)/);
  assert.match(panel, /t\("All repositories"\)/);
  assert.match(panel, /t\("Switch repository"\)/);
  assert.match(panel, /t\("Main repository: \{name\}"/);
  assert.match(panel, /t\("No Git repositories found in this workspace"\)/);
  assert.match(panel, /t\("Some folders were skipped while scanning for Git repositories"\)/);
  assert.match(panel, /className="git-location-row"/);
  assert.match(panel, /className="git-location-path"/);
  assert.match(panel, /className="git-repo-switcher"/);
  assert.match(panel, /className="git-repo-select"/);
  assert.match(panel, /className="git-worktree-badge"/);
  assert.match(panel, /className="git-repo-identity"/);
  assert.match(panel, /className="git-main-repo-hint"/);
  assert.match(panel, /className="git-scan-truncated"/);
  assert.match(panel, /location\.relativePath/);
  assert.match(panel, /location\.kind === "worktree"/);
  assert.match(panel, /diff\.locations\?\.length/);
  assert.match(panel, /className="git-turn-locations"/);
  assert.match(panel, /className="git-turn-location-head"/);
  assert.match(panel, /className="git-turn-location-path"/);
  assert.match(panel, /patch=\{location\.patch\}/);
  assert.match(panel, /<CodePreview text=\{patch\} language="diff" \/>/);
  assert.doesNotMatch(panel, /git-diff-info/);
  assert.match(panel, /className="git-ref-filter"/);
  assert.match(panel, /Filter history by ref/);
  assert.match(panel, /CodePreview text=\{diff\.text\} language="diff"/);
  assert.match(panel, /git-graph-svg/);

  const gitBackend = source("electron/lib/git.mjs");
  assert.match(gitBackend, /GIT_OPTIONAL_LOCKS: "0"/);
  assert.match(gitBackend, /GIT_LITERAL_PATHSPECS: "1"/);
  assert.match(gitBackend, /spawn\(\s*"git"/);
  assert.doesNotMatch(gitBackend, /shell:\s*true/);

  const host = source("host/host.mjs");
  assert.match(host, /export const HOST_VERSION = "0\.8\.0"/);
  assert.match(host, /workspaceGit: true/);
  assert.match(host, /case "workspace\.gitStatus"/);
  assert.match(host, /case "workspace\.gitLog"/);
  assert.match(host, /case "workspace\.gitShow"/);
  assert.match(host, /case "workspace\.gitDiff"/);

  const preload = source("electron/preload.cjs");
  assert.match(preload, /getWorkspaceGitStatus/);
  assert.match(preload, /"workspace:gitLog"/);
  assert.match(preload, /"workspace:gitDiff"/);
  assert.match(preload, /getWorkspaceGitRefs/);
  assert.match(preload, /getWorkspaceGitTurnDiff/);

  const mainSource = source("electron/main.mjs");
  assert.match(mainSource, /handle\("workspace:gitStatus"/);
  assert.match(mainSource, /handle\("workspace:gitShow"/);
  assert.match(mainSource, /handle\("workspace:gitRefs"/);
  assert.match(mainSource, /handle\("workspace:gitTurnDiff"/);

  const turnActions = source("src/components/TurnActions.tsx");
  assert.match(turnActions, /View this turn's changes/);
  assert.match(turnActions, /FileDiff/);
  const app = source("src/App.tsx");
  assert.match(app, /const openTurnChanges = useCallback/);
  assert.match(app, /previewTurnRequest/);
  assert.match(app, /onOpenTurnChanges=\{openTurnChanges\}/);

  const styles = source("src/styles.css");
  assert.match(styles, /--git-lane-1: var\(--info\)/);
  assert.match(styles, /--preview-canvas: var\(--background\)/);
  assert.match(styles, /--preview-chrome: color-mix\(/);
  assert.match(styles, /--preview-chrome-hover:/);
  assert.match(styles, /--preview-chrome-strong:/);
  assert.match(styles, /--preview-border: var\(--border\)/);
  assert.match(styles, /--preview-border-strong: var\(--border-strong\)/);
  assert.match(styles, /--preview-gutter:/);
  assert.match(styles, /--preview-badge:/);
  assert.match(styles, /\.git-panel/);
  assert.match(styles, /\.preview-beta-badge/);
  assert.match(styles, /\.preview-tabbar\s*\{/);
  assert.match(styles, /\.preview-tabbar-scroll\s*\{/);
  assert.match(styles, /\.preview-tabbar-actions\s*\{/);
  assert.match(styles, /\.preview-breadcrumb\s*\{/);
  assert.doesNotMatch(styles, /\.preview-topbar/);
  assert.match(styles, /\.preview-tab\.active\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.preview-tab\.active\s*\{[^}]*margin-bottom:\s*-1px/);
  assert.match(styles, /\.preview-tab\.active\s*\{[^}]*z-index:\s*2/);
  assert.match(styles, /\.preview-tab\.active\s*\{[^}]*height:\s*33px/);
  assert.match(styles, /\.preview-file-view\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.preview-placeholder\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.preview-markdown-scroll\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.code-scroll\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.preview-image-scroll\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.pdf-canvas-scroll\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(
    styles,
    /\.git-panel,\s*\.git-commit-view,\s*\.git-diff-view,\s*\.git-turn-view\s*\{[^}]*background:\s*var\(--preview-canvas\)/,
  );
  assert.match(styles, /\.git-repo-header\s*\{[^}]*background:\s*var\(--preview-canvas\)/);
  assert.match(styles, /\.git-commit-patch \.git-detail-section-head\s*\{[^}]*background:\s*transparent/);
  assert.doesNotMatch(styles, /\.git-diff-info/);
  assert.match(styles, /\.git-locations-overview/);
  assert.match(styles, /\.git-location-row/);
  assert.match(styles, /\.git-repo-switcher/);
  assert.match(styles, /\.git-worktree-badge/);
  assert.match(styles, /\.git-main-repo-hint/);
  assert.match(styles, /\.git-scan-truncated/);
  assert.match(styles, /\.git-turn-location/);
  assert.match(styles, /\.hljs-addition\s*\{[^}]*color-mix/);
  assert.match(styles, /\.hljs-deletion\s*\{[^}]*color-mix/);

  const docs = source("docs/git-graph.md");
  assert.match(docs, /Beta13 实验/);
  assert.match(docs, /只读/);
  assert.match(docs, /本轮改动/);
  assert.match(docs, /自动刷新/);
});

test("turn grouping: assistant turnChanges summary is surfaced and malformed values are ignored", () => {
  const at = "2027-01-01T00:00:00.000Z";
  const turns = groupTranscriptTurns([
    { id: "u1", role: "user", text: "edit", at },
    {
      id: "a1",
      role: "assistant",
      at,
      turnStatus: "completed",
      turnChanges: { turnId: "turn-1", fileCount: 3, additions: 5, deletions: 2 },
      blocks: [{ type: "text", text: "done" }],
    },
    { id: "u2", role: "user", text: "broken summary", at },
    {
      id: "a2",
      role: "assistant",
      at,
      turnStatus: "completed",
      turnChanges: { turnId: "../bad", fileCount: 1, additions: 1, deletions: 0 },
      blocks: [{ type: "text", text: "done" }],
    },
  ]);
  assert.deepEqual(turns[0].turnChanges, {
    turnId: "turn-1",
    fileCount: 3,
    additions: 5,
    deletions: 2,
  });
  assert.equal(turns[1].turnChanges, null);
});
