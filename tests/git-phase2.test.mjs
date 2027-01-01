import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  beginGitTurnSnapshot,
  discardGitTurnSnapshot,
  finishGitTurnSnapshot,
  getGitLog,
  getGitRefs,
} from "../electron/lib/git.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  validateWorkspaceGitLogPayload,
  validateWorkspaceGitPayload,
  validateWorkspaceGitTurnDiffPayload,
} from "../electron/lib/ipc-input.mjs";
import { startSshd, writeMockHarnessPlugin } from "./helpers.mjs";

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
}

const cleanupDir = (dir) =>
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
const waitExit = (child, timeoutMs = 3000) =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });

function initRepo(root) {
  git(root, "init", "-q");
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  git(root, "config", "user.name", "Phase Two");
  git(root, "config", "user.email", "phase2@example.com");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  git(root, "config", "core.autocrlf", "false");
}

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

async function makeBranchRepo() {
  const root = await mkdtemp(join(tmpdir(), "acp-git-phase2-refs-"));
  initRepo(root);
  writeFileSync(join(root, "a.txt"), "one\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "one");
  git(root, "tag", "v1");
  git(root, "checkout", "-q", "-b", "feature");
  writeFileSync(join(root, "f.txt"), "feat 1\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "feature one");
  writeFileSync(join(root, "f.txt"), "feat 2\n");
  git(root, "commit", "-q", "-am", "feature two");
  git(root, "checkout", "-q", "main");
  writeFileSync(join(root, "b.txt"), "main\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main change");
  git(root, "remote", "add", "origin", "https://example.com/repo.git");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

test("git phase 2: refs listing and history filtering by branch, remote and tag", async (t) => {
  const root = await makeBranchRepo();
  t.after(() => cleanupDir(root));

  const { refs } = await getGitRefs(root);
  assert.deepEqual(
    refs.map((ref) => [ref.name, ref.fullName, ref.type, Boolean(ref.current)]),
    [
      ["main", "refs/heads/main", "branch", true],
      ["feature", "refs/heads/feature", "branch", false],
      ["origin/main", "refs/remotes/origin/main", "remote", false],
      ["v1", "refs/tags/v1", "tag", false],
    ],
  );

  const all = await getGitLog(root, { limit: 10 });
  assert.deepEqual(all.commits.map((commit) => commit.subject).sort(), [
    "feature one",
    "feature two",
    "main change",
    "one",
  ]);
  const feature = await getGitLog(root, { limit: 10, ref: "refs/heads/feature" });
  assert.deepEqual(feature.commits.map((commit) => commit.subject), [
    "feature two",
    "feature one",
    "one",
  ]);
  assert.equal(feature.hasMore, false);
  const tag = await getGitLog(root, { limit: 10, ref: "refs/tags/v1" });
  assert.deepEqual(tag.commits.map((commit) => commit.subject), ["one"]);
  const remote = await getGitLog(root, { limit: 10, ref: "refs/remotes/origin/main" });
  assert.ok(remote.commits.some((commit) => commit.subject === "main change"));

  // Paging stays within the selected ref.
  const page = await getGitLog(root, { limit: 1, skip: 0, ref: "refs/heads/feature" });
  assert.deepEqual(page.commits.map((commit) => commit.subject), ["feature two"]);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextSkip, 1);
  const next = await getGitLog(root, { limit: 1, skip: 1, ref: "refs/heads/feature" });
  assert.deepEqual(next.commits.map((commit) => commit.subject), ["feature one"]);

  await assert.rejects(
    () => getGitLog(root, { ref: "refs/heads/does-not-exist" }),
    /Git 引用不存在/,
  );
  await assert.rejects(
    () => getGitLog(root, { ref: "refs/heads/../main" }),
    /无效的 Git 引用过滤条件/,
  );
  await assert.rejects(
    () => getGitLog(root, { ref: "refs/heads/main --all" }),
    /无效的 Git 引用过滤条件/,
  );
});

test("git phase 2: per-turn snapshots capture working-tree changes without writing repo objects or index", async (t) => {
  const root = await makeBranchRepo();
  t.after(() => cleanupDir(root));

  // Pre-existing uncommitted work belongs to the baseline, not the turn.
  writeFileSync(join(root, "a.txt"), "one\npre-existing dirty\n");
  git(root, "add", "a.txt");
  writeFileSync(join(root, "baseline-untracked.txt"), "already here\n");
  const indexBefore = readFileSync(join(root, ".git", "index"));
  const objectCountBefore = readdirSync(join(root, ".git", "objects"), { recursive: true })
    .filter((name) => /^[0-9a-f]{2}\/[0-9a-f]{38}$/.test(String(name))).length;

  const snapshot = await beginGitTurnSnapshot(root);
  assert.equal(typeof snapshot.token, "string");
  await writeFile(join(root, "a.txt"), "one\npre-existing dirty\nfrom turn\n");
  await writeFile(join(root, "new.txt"), "new from turn\n");
  await writeFile(join(root, "baseline-untracked.txt"), "changed during turn\n");
  const result = await finishGitTurnSnapshot(root, snapshot.token);
  assert.deepEqual(
    result.files.map((file) => [file.path, file.status]).sort(),
    [
      ["a.txt", "M"],
      ["baseline-untracked.txt", "M"],
      ["new.txt", "A"],
    ],
  );
  assert.equal(result.fileCount, 3);
  assert.equal(result.additions, 3);
  assert.equal(result.deletions, 1);
  assert.equal(result.patchTruncated, false);
  assert.match(result.patch, /\+from turn/);
  assert.match(result.patch, /\+new from turn/);
  assert.match(result.patch, /-already here/);
  assert.doesNotMatch(result.patch, /^[+-]pre-existing dirty$/m);
  assert.doesNotMatch(result.patch, /diff --git a\/pre\.txt/);

  // Real index and object database stay untouched; snapshot objects live in a temp dir.
  assert.deepEqual(readFileSync(join(root, ".git", "index")), indexBefore);
  const objectCountAfter = readdirSync(join(root, ".git", "objects"), { recursive: true })
    .filter((name) => /^[0-9a-f]{2}\/[0-9a-f]{38}$/.test(String(name))).length;
  assert.equal(objectCountAfter, objectCountBefore);

  const unchanged = await beginGitTurnSnapshot(root);
  const noChanges = await finishGitTurnSnapshot(root, unchanged.token);
  assert.equal(noChanges.fileCount, 0);
  assert.equal(noChanges.patch, "");
  assert.equal(noChanges.additions, 0);
  assert.equal(noChanges.deletions, 0);

  const discarded = await beginGitTurnSnapshot(root);
  assert.equal(await discardGitTurnSnapshot(discarded.token), true);
  assert.equal(await discardGitTurnSnapshot(discarded.token), false);
  await assert.rejects(() => finishGitTurnSnapshot(root, discarded.token), /本轮改动记录已不可用/);
  await assert.rejects(() => finishGitTurnSnapshot(root, "missing-token"), /本轮改动记录已不可用/);

  // A snapshot from another workspace root cannot be finished with this root.
  const other = await makeBranchRepo();
  t.after(() => cleanupDir(other));
  const foreign = await beginGitTurnSnapshot(root);
  await assert.rejects(() => finishGitTurnSnapshot(other, foreign.token), /本轮改动记录已不可用/);
});

test("git phase 2: controller caches status/refs/log per workspace source+path and bypasses on fresh", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "acp-git-phase2-cache-"));
  initRepo(root);
  writeFileSync(join(root, "a.txt"), "one\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "one");
  const stateDir = await mkdtemp(join(tmpdir(), "acp-git-phase2-cache-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  t.after(async () => {
    controller.dispose();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await cleanupDir(stateDir);
    await cleanupDir(root);
  });
  const now = new Date().toISOString();
  const base = {
    title: "cache",
    createdAt: now,
    updatedAt: now,
    profileId: "localhost",
    hostName: "local",
    local: true,
    harnessId: "dsh",
    harnessKind: "dsh",
    harnessLabel: "DSH",
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: root,
    workspaceRemote: root,
    nativeSessionId: null,
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    status: "idle",
    statusText: null,
    error: null,
    lastSyncedAt: null,
    messages: [],
  };
  controller.state.conversations.push(
    { ...base, id: "cache-a", title: "a" },
    { ...base, id: "cache-b", title: "b" },
  );

  const clean = await controller.getWorkspaceGitStatus("cache-a");
  assert.equal(clean.ok, true);
  assert.equal(clean.status.dirty, false);
  writeFileSync(join(root, "dirty.txt"), "dirty\n");
  const cached = await controller.getWorkspaceGitStatus("cache-a");
  assert.equal(cached.status.dirty, false, "status is served from the short-lived cache");
  const fresh = await controller.getWorkspaceGitStatus("cache-a", { fresh: true });
  assert.equal(fresh.status.dirty, true);
  assert.ok(fresh.status.changes.some((change) => change.path === "dirty.txt"));

  // A second conversation on the same workspace shares the cache without a new scan.
  writeFileSync(join(root, "dirty2.txt"), "dirty 2\n");
  const shared = await controller.getWorkspaceGitStatus("cache-b");
  assert.deepEqual(
    shared.status.changes.map((change) => change.path),
    ["dirty.txt"],
    "cache keys use workspace source and path, not conversation id",
  );
  const refreshedForB = await controller.getWorkspaceGitStatus("cache-b", { fresh: true });
  assert.deepEqual(
    refreshedForB.status.changes.map((change) => change.path).sort(),
    ["dirty.txt", "dirty2.txt"],
  );
  const updatedForA = await controller.getWorkspaceGitStatus("cache-a");
  assert.equal(updatedForA.status.changes.length, 2, "fresh refresh updates the shared cache entry");

  const refsBefore = await controller.getWorkspaceGitRefs("cache-a");
  assert.equal(refsBefore.ok, true);
  assert.deepEqual(refsBefore.refs.map((ref) => ref.name), ["main"]);
  git(root, "branch", "new-branch");
  const refsCached = await controller.getWorkspaceGitRefs("cache-a");
  assert.deepEqual(refsCached.refs.map((ref) => ref.name), ["main"]);
  const refsFresh = await controller.getWorkspaceGitRefs("cache-a", { fresh: true });
  assert.deepEqual(refsFresh.refs.map((ref) => ref.name), ["main", "new-branch"]);

  const logBefore = await controller.getWorkspaceGitLog("cache-a", { skip: 0, limit: 10 });
  assert.equal(logBefore.commits.length, 1);
  writeFileSync(join(root, "committed.txt"), "commit\n");
  git(root, "add", "committed.txt");
  git(root, "commit", "-q", "-m", "two");
  const logCached = await controller.getWorkspaceGitLog("cache-a", { skip: 0, limit: 10 });
  assert.equal(logCached.commits.length, 1);
  const logFresh = await controller.getWorkspaceGitLog("cache-a", {
    skip: 0,
    limit: 10,
    fresh: true,
  });
  assert.equal(logFresh.commits.length, 2);
  assert.equal(logFresh.commits[0].subject, "two");
  const refLog = await controller.getWorkspaceGitLog("cache-a", {
    skip: 0,
    limit: 10,
    ref: "refs/heads/main",
  });
  assert.equal(refLog.ok, true);
  assert.equal(refLog.commits.length, 2);
});

test("git phase 2: completed turn records exact changes, persists sidecar across restart and cleans up on delete", { timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "acp-git-phase2-turn-"));
  initRepo(root);
  writeFileSync(join(root, "a.txt"), "one\n");
  writeFileSync(join(root, "pre.txt"), "pre\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  writeFileSync(join(root, "pre.txt"), "pre changed before turn\n");
  const home = mkdtempSync(join(tmpdir(), "acp-git-phase2-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const stateDir = await mkdtemp(join(tmpdir(), "acp-git-phase2-turn-state-"));
  const officialPluginsDir = writeMockHarnessPlugin({
    scenario: "cancelable",
    extraArgs: ["--prompt-delay-ms", "200"],
  });
  const createController = () => {
    const controller = new Controller({
      statePath: join(stateDir, "state.json"),
      hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
      officialPluginsDir,
    });
    controller.load();
    return controller;
  };
  const controller = createController();
  let restarted = null;
  t.after(async () => {
    try {
      controller.dispose();
    } catch {
      /* ignore */
    }
    try {
      restarted?.dispose();
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    await cleanupDir(stateDir);
    await cleanupDir(root);
    await cleanupDir(home);
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });
  assert.equal((await controller.connectProfile({ mode: "local" })).ok, true);
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: root,
    title: "turn changes",
  });
  assert.equal(created.ok, true, created.error);
  const sent = await controller.sendPrompt(created.id, "edit the workspace");
  assert.equal(sent.ok, true, sent.error);
  // The snapshot was taken before sendPrompt resolved; edits from here belong
  // to this turn, while pre.txt's earlier edit stays in the baseline.
  writeFileSync(join(root, "a.txt"), "one\ntwo\n");
  writeFileSync(join(root, "new.txt"), "new file\n");
  const conv = await waitFor(() => {
    const candidate = controller.findConversation(created.id);
    const assistant = candidate?.messages?.findLast((message) => message.role === "assistant");
    return candidate?.status === "idle" && assistant?.turnStatus === "completed" && assistant?.turnChanges
      ? candidate
      : null;
  });
  const assistant = conv.messages.findLast((message) => message.role === "assistant");
  assert.deepEqual(assistant.turnChanges, {
    turnId: sent.turnId,
    fileCount: 2,
    additions: 2,
    deletions: 0,
  });
  const diff = await controller.getWorkspaceGitTurnDiff(created.id, sent.turnId);
  assert.equal(diff.ok, true, diff.error);
  assert.deepEqual(
    diff.diff.files.map((file) => [file.path, file.status]),
    [
      ["a.txt", "M"],
      ["new.txt", "A"],
    ],
  );
  assert.match(diff.diff.patch, /\+two/);
  assert.match(diff.diff.patch, /\+new file/);
  assert.doesNotMatch(diff.diff.patch, /pre changed before turn/);
  assert.equal(diff.diff.additions, 2);
  assert.equal(diff.diff.deletions, 0);

  // Fork copies transcript content but not the original turn-diff link.
  const firstUser = conv.messages.find((message) => message.role === "user");
  const forked = await controller.forkConversation(created.id, firstUser.id);
  assert.equal(forked.ok, true, forked.error);
  const forkedConv = controller.findConversation(forked.id);
  assert.equal(
    forkedConv.messages.find((message) => message.role === "assistant")?.turnChanges,
    undefined,
  );

  // A turn that changes nothing has no "view changes" button metadata.
  await controller.sendPrompt(created.id, "no file edits");
  await waitFor(() => {
    const candidate = controller.findConversation(created.id);
    const last = candidate?.messages?.findLast((message) => message.role === "assistant");
    return candidate?.status === "idle" && last?.turnStatus === "completed" ? candidate : null;
  });
  const noChangeAssistant = controller.findConversation(created.id).messages.findLast(
    (message) => message.role === "assistant",
  );
  assert.equal(noChangeAssistant.turnChanges, undefined);

  // Sidecar survives a controller restart.
  controller.dispose();
  restarted = createController();
  const restartedConv = restarted.findConversation(created.id);
  const restartedAssistant = restartedConv.messages.findLast(
    (message) => message.role === "assistant" && message.turnChanges,
  );
  assert.equal(restartedAssistant.turnChanges.turnId, sent.turnId);
  const reloadedDiff = await restarted.getWorkspaceGitTurnDiff(created.id, sent.turnId);
  assert.equal(reloadedDiff.ok, true, reloadedDiff.error);
  assert.equal(reloadedDiff.diff.fileCount, 2);
  assert.equal("locations" in reloadedDiff.diff, false);
  const missing = await restarted.getWorkspaceGitTurnDiff(created.id, "missing-turn");
  assert.equal(missing.ok, false);
  assert.match(missing.error, /本轮改动记录已不可用/);

  // The sidecar directory exists until the conversation is deleted.
  const sidecarFiles = () => {
    const base = join(stateDir, "git-turn-diffs");
    if (!existsSync(base)) return [];
    return readdirSync(base, { recursive: true }).filter((name) => String(name).endsWith(".json"));
  };
  assert.equal(sidecarFiles().length, 1);
  assert.equal((await restarted.deleteConversation(created.id)).ok, true);
  assert.equal(sidecarFiles().length, 0);
});

test(
  "git phase 2: remote B turn changes, refs and filtering go through the Host and degrade on old Host capabilities",
  { timeout: 120000, skip: process.platform === "win32" },
  async (t) => {
    const sshd = await startSshd();
    t.after(() => sshd.stop());
    const officialPluginsDir = writeMockHarnessPlugin({
      scenario: "cancelable",
      extraArgs: ["--prompt-delay-ms", "200"],
    });
    const stateDir = await mkdtemp(join(tmpdir(), "acp-git-phase2-remote-state-"));
    const controller = new Controller({
      statePath: join(stateDir, "state.json"),
      hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
      officialPluginsDir,
    });
    controller.load();
    t.after(async () => {
      controller.dispose();
      await new Promise((resolve) => setTimeout(resolve, 150));
      await cleanupDir(stateDir);
    });
    const connected = await controller.connectProfile({ ...sshd.profile, name: "git phase2 server" });
    assert.equal(connected.ok, true, connected.error);
    const workspaceDir = join(sshd.home, "phase2-git-workspace");
    await mkdir(workspaceDir, { recursive: true });
    initRepo(workspaceDir);
    await writeFile(join(workspaceDir, "server.txt"), "one\n");
    git(workspaceDir, "add", "-A");
    git(workspaceDir, "commit", "-q", "-m", "server base");
    git(workspaceDir, "tag", "server-v1");
    const created = await controller.createConversation({
      harnessId: "mock",
      filesSide: "B",
      envAllow: "B",
      remoteWorkspace: workspaceDir,
      title: "remote phase2",
    });
    assert.equal(created.ok, true, created.error);
    const refs = await controller.getWorkspaceGitRefs(created.id);
    assert.equal(refs.ok, true, refs.error);
    assert.ok(refs.refs.some((ref) => ref.fullName === "refs/heads/main" && ref.current));
    assert.ok(refs.refs.some((ref) => ref.fullName === "refs/tags/server-v1"));
    const filtered = await controller.getWorkspaceGitLog(created.id, {
      skip: 0,
      limit: 10,
      ref: "refs/tags/server-v1",
    });
    assert.equal(filtered.ok, true, filtered.error);
    assert.equal(filtered.commits.length, 1);
    assert.equal(filtered.commits[0].subject, "server base");

    const sent = await controller.sendPrompt(created.id, "change server files");
    assert.equal(sent.ok, true, sent.error);
    await writeFile(join(workspaceDir, "server.txt"), "one\ntwo\n");
    await writeFile(join(workspaceDir, "added.txt"), "server new\n");
    const conv = await waitFor(() => {
      const candidate = controller.findConversation(created.id);
      const assistant = candidate?.messages?.findLast((message) => message.role === "assistant");
      return candidate?.status === "idle" && assistant?.turnStatus === "completed" && assistant?.turnChanges
        ? candidate
        : null;
    });
    const assistant = conv.messages.findLast((message) => message.role === "assistant");
    assert.deepEqual(assistant.turnChanges, {
      turnId: sent.turnId,
      fileCount: 2,
      additions: 2,
      deletions: 0,
    });
    const turnDiff = await controller.getWorkspaceGitTurnDiff(created.id, sent.turnId);
    assert.equal(turnDiff.ok, true, turnDiff.error);
    assert.deepEqual(
      turnDiff.diff.files.map((file) => file.path).sort(),
      ["added.txt", "server.txt"],
    );
    assert.match(turnDiff.diff.patch, /\+two/);

    // Old experimental Hosts that lack the new capability bits degrade safely.
    const rt = controller.connectionFor(controller.state.activeProfileId);
    assert.equal(rt.info.capabilities.workspaceGitRefs, true);
    assert.equal(rt.info.capabilities.workspaceGitTurns, true);
    delete rt.info.capabilities.workspaceGitRefs;
    delete rt.info.capabilities.workspaceGitTurns;
    const noRefs = await controller.getWorkspaceGitRefs(created.id, { fresh: true });
    assert.equal(noRefs.ok, true);
    assert.deepEqual(noRefs.refs, []);
    const filteredOld = await controller.getWorkspaceGitLog(created.id, {
      skip: 0,
      limit: 10,
      ref: "refs/heads/main",
    });
    assert.equal(filteredOld.ok, false);
    assert.match(filteredOld.error, /Host 暂不支持 Git 视图/);
    // Fresh turns on that Host simply do not record per-turn changes.
    const second = await controller.sendPrompt(created.id, "second turn");
    assert.equal(second.ok, true, second.error);
    await waitFor(() => {
      const candidate = controller.findConversation(created.id);
      const last = candidate?.messages?.findLast((message) => message.role === "assistant");
      return candidate?.status === "idle" &&
        last?.turnStatus === "completed" &&
        last !== assistant
        ? candidate
        : null;
    });
    const lastAssistant = controller
      .findConversation(created.id)
      .messages.findLast((message) => message.role === "assistant");
    assert.equal(lastAssistant.turnChanges, undefined);
  },
);

test("git phase 2: host RPC supports refs and turn snapshots and reports new capabilities", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "acp-git-phase2-host-"));
  initRepo(root);
  writeFileSync(join(root, "a.txt"), "one\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "one");
  git(root, "tag", "v1");

  const hostScript = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
  const child = spawn(process.execPath, [hostScript], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ACP_REMOTE_LOCALE: "zh-CN" },
  });
  const lines = createInterface({ input: child.stdout });
  t.after(async () => {
    try {
      lines.close();
    } catch {
      /* ignore */
    }
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    await waitExit(child);
    await cleanupDir(root);
  });
  let nextId = 0;
  const pending = new Map();
  lines.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });

  const hello = await request("hello", {});
  assert.equal(hello.capabilities.workspaceGit, true);
  assert.equal(hello.capabilities.workspaceGitRefs, true);
  assert.equal(hello.capabilities.workspaceGitTurns, true);
  assert.equal(hello.capabilities.workspaceGitLocations, true);
  const refs = await request("workspace.gitRefs", { root });
  assert.ok(refs.refs.some((ref) => ref.fullName === "refs/heads/main" && ref.current));
  assert.ok(refs.refs.some((ref) => ref.fullName === "refs/tags/v1"));
  const tagLog = await request("workspace.gitLog", {
    root,
    ref: "refs/tags/v1",
    limit: 10,
  });
  assert.equal(tagLog.commits.length, 1);
  const begin = await request("workspace.gitTurnBegin", { root });
  assert.equal(typeof begin.token, "string");
  await writeFile(join(root, "a.txt"), "one\ntwo\n");
  const finish = await request("workspace.gitTurnFinish", { root, token: begin.token });
  assert.equal(finish.fileCount, 1);
  assert.equal(finish.additions, 1);
  assert.match(finish.patch, /\+two/);
  const discard = await request("workspace.gitTurnDiscard", { token: begin.token });
  assert.deepEqual(discard, { ok: true, discarded: false });
});

test("git phase 2: IPC validators cover fresh, ref filters and turn ids", () => {
  assert.deepEqual(validateWorkspaceGitPayload({ conversationId: "c1", fresh: true }), {
    conversationId: "c1",
    fresh: true,
  });
  assert.throws(
    () => validateWorkspaceGitPayload({ conversationId: "c1", fresh: "yes" }),
    /Git 缓存标记/,
  );
  assert.deepEqual(
    validateWorkspaceGitLogPayload({
      conversationId: "c1",
      skip: 10,
      limit: 20,
      ref: "refs/heads/main",
      fresh: true,
    }),
    { conversationId: "c1", skip: 10, limit: 20, ref: "refs/heads/main", fresh: true },
  );
  for (const ref of [
    "refs/heads/../main",
    "refs/heads/main --all",
    "--all",
    "refs/heads/.hidden",
  ]) {
    assert.throws(
      () => validateWorkspaceGitLogPayload({ conversationId: "c1", ref }),
      /Git 引用过滤条件/,
    );
  }
  assert.deepEqual(
    validateWorkspaceGitTurnDiffPayload({ conversationId: "c1", turnId: "turn-1_abc" }),
    { conversationId: "c1", turnId: "turn-1_abc" },
  );
  assert.throws(
    () => validateWorkspaceGitTurnDiffPayload({ conversationId: "c1", turnId: "../escape" }),
    /回合 ID/,
  );
  assert.throws(
    () => validateWorkspaceGitTurnDiffPayload({ conversationId: "c1" }),
    /回合 ID/,
  );
});
