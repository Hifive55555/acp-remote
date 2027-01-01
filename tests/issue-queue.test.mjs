import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IssueQueue,
  IssueQueueError,
  defaultIssueQueueDir,
  deriveFingerprint,
  normalizeActor,
} from "../electron/lib/issue-queue.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cli = join(root, "scripts", "issue-queue.mjs");

function tempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), "acp-issue-queue-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args, options = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: root,
      env: {
        ...process.env,
        ACP_REMOTE_LOCALE: "zh-CN",
        ...(options.env || {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

test("local issue queue: actor ids, default directory and fingerprints", () => {
  assert.equal(normalizeActor("qa-chat"), "agent:qa-chat");
  assert.equal(normalizeActor("agent:qa-chat"), "agent:qa-chat");
  assert.equal(normalizeActor("human:lead"), "human:lead");
  assert.equal(normalizeActor("system:ci"), "system:ci");
  assert.equal(normalizeActor(undefined), "human:local");
  assert.throws(() => normalizeActor("agent:"), IssueQueueError);
  assert.throws(() => normalizeActor("invalid:actor name"), IssueQueueError);
  assert.throws(() => normalizeActor("agent:" + "x".repeat(80)), IssueQueueError);

  const base = { ACP_REMOTE_STATE_DIR: "/tmp/state" };
  assert.equal(
    defaultIssueQueueDir(base, "linux"),
    join(resolve("/tmp/state"), "issue-queue"),
    "state-dir queue path resolves against the host path style",
  );
  assert.equal(
    defaultIssueQueueDir({ ...base, ACP_REMOTE_ISSUE_QUEUE_DIR: "/tmp/custom" }, "linux"),
    resolve("/tmp/custom"),
  );
  assert.equal(
    defaultIssueQueueDir({ XDG_CONFIG_HOME: "/tmp/xdg" }, "linux"),
    join(resolve("/tmp/xdg"), "acp-remote", "issue-queue"),
  );

  const fp1 = deriveFingerprint({ area: "chat", kind: "bug", title: "  Settings   page  crashes " });
  const fp2 = deriveFingerprint({ area: "chat", kind: "bug", title: "settings page crashes" });
  const fp3 = deriveFingerprint({ area: "sidebar", kind: "bug", title: "settings page crashes" });
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fp3);
});

test("local issue queue: create, validate, persist and recover from backup", (t) => {
  const dir = tempStore(t);
  const queue = new IssueQueue({ dir, actor: "agent:qa-chat" });
  const { issue, duplicate } = queue.create({
    title: "Sidebar tag filter disappears",
    body: "Steps:\n1. open sidebar\n2. select tag\n\nActual: filter resets",
    severity: "major",
    area: "sidebar",
    kind: "bug",
    labels: ["beta13-qa", "sidebar"],
    evidence: ["command:node scripts/sandbox-ctl.mjs text", "see screenshot /tmp/shot.png"],
    links: { branch: "fix/beta13-chat-tags" },
  });
  assert.equal(duplicate, false);
  assert.equal(issue.id, "local-0001");
  assert.equal(issue.status, "open");
  assert.equal(issue.reporter, "agent:qa-chat");
  assert.equal(issue.fingerprint, deriveFingerprint({ area: "sidebar", kind: "bug", title: issue.title }));
  assert.equal(issue.evidence.length, 2);
  assert.equal(issue.evidence[0].type, "command");
  assert.equal(issue.links.branch, "fix/beta13-chat-tags");

  assert.throws(() => queue.create({ title: "" }), /title is required/);
  assert.throws(() => queue.create({ title: "x", severity: "urgent" }), /severity must be one of/);
  assert.throws(() => queue.create({ title: "x", kind: "task" }), /kind must be one of/);
  assert.throws(() => queue.create({ title: "x".repeat(301) }), /longer than 300/);
  assert.throws(() => queue.get("local-9999"), /Issue not found/);

  // Reopen from disk and verify atomic store + audit log.
  const reopened = new IssueQueue({ dir, actor: "human:lead" });
  assert.equal(reopened.list().length, 1);
  assert.equal(reopened.get("local-0001").title, issue.title);
  assert.ok(existsSync(join(dir, "issues.json")));
  assert.ok(existsSync(join(dir, "events.jsonl")));
  const events = reopened.events();
  assert.equal(events[0].action, "issue.created");
  assert.equal(events[0].actor, "agent:qa-chat");

  // A second write rotates the backup; corrupting the primary recovers it.
  reopened.create({ title: "Second issue", area: "settings" });
  assert.ok(existsSync(join(dir, "issues.json.bak")));
  writeFileSync(join(dir, "issues.json"), "{ broken json", "utf8");
  const recovered = new IssueQueue({ dir });
  const recoveredIssues = recovered.list();
  assert.equal(recoveredIssues.length, 1);
  assert.equal(recoveredIssues[0].id, "local-0001");

  // If both files are broken, reads fail with a clear error.
  writeFileSync(join(dir, "issues.json.bak"), "also broken", "utf8");
  assert.throws(() => recovered.list(), /corrupt and backup is unusable/);
});

test("local issue queue: workflow transitions, multi-assignee and audit history", (t) => {
  const dir = tempStore(t);
  const queue = new IssueQueue({ dir, actor: "agent:qa-chat" });
  const { issue } = queue.create({
    title: "Follow-up messages disappear while streaming",
    severity: "blocker",
    area: "chat",
  });
  assert.equal(issue.id, "local-0001");

  // Assigning an open issue to multiple fixers starts it automatically.
  const assigned = queue.assign(issue.id, ["agent:fixer-chat", "agent:fixer-ui"], {
    actor: "agent:lead",
  });
  assert.deepEqual(assigned.assignees, ["agent:fixer-chat", "agent:fixer-ui"]);
  assert.equal(assigned.status, "in_progress");
  assert.equal(assigned.history.at(-1).to, "in_progress");

  // Assigning again is idempotent and does not duplicate history entries.
  const historyLength = assigned.history.length;
  queue.assign(issue.id, ["agent:fixer-chat"], { actor: "agent:lead" });
  assert.equal(queue.get(issue.id).history.length, historyLength);

  assert.throws(() => queue.verify(issue.id), /Invalid transition in_progress -> verified/);
  const fixed = queue.fix(issue.id, { actor: "agent:fixer-chat", note: "queued messages now persist" });
  assert.equal(fixed.status, "fixed");
  assert.ok(fixed.fixedAt);
  assert.throws(() => queue.close(issue.id), /Invalid transition fixed -> closed/);
  const closed = queue.close(issue.id, { actor: "agent:qa-chat", force: true, note: "forced close" });
  assert.equal(closed.status, "closed");
  assert.equal(closed.closedAt, closed.verifiedAt);
  assert.equal(closed.history.at(-1).forced, true);

  const reopened = queue.reopen(issue.id, { actor: "human:lead", note: "regression on beta13" });
  assert.equal(reopened.status, "open");
  assert.equal(reopened.fixedAt, null);
  assert.equal(reopened.verifiedAt, null);
  assert.equal(reopened.closedAt, null);
  assert.equal(reopened.assignees.length, 2);

  const claimed = queue.claim(issue.id, { actor: "agent:fixer-post" });
  assert.deepEqual(claimed.assignees, ["agent:fixer-chat", "agent:fixer-ui", "agent:fixer-post"]);
  assert.equal(claimed.status, "in_progress");
  queue.fix(issue.id, { actor: "agent:fixer-post" });
  queue.verify(issue.id, { actor: "agent:qa-chat", note: "retested in sandbox" });
  const done = queue.close(issue.id, { actor: "agent:qa-chat" });
  assert.equal(done.status, "closed");
  assert.ok(done.verifiedAt);
  assert.ok(done.closedAt);
  assert.equal(done.history.filter((entry) => entry.action === "status").length >= 6, true);

  const unassigned = queue.unassign(issue.id, "agent:fixer-ui", { actor: "agent:lead" });
  assert.deepEqual(unassigned.assignees, ["agent:fixer-chat", "agent:fixer-post"]);
  assert.ok(queue.events().some((event) => event.action === "issue.unassigned"));

  // A duplicate is linked and can be reopened.
  const dup = queue.create({ title: "Another title", area: "chat" }).issue;
  const marked = queue.duplicate(dup.id, issue.id, { actor: "agent:qa-chat" });
  assert.equal(marked.status, "duplicate");
  assert.equal(marked.duplicateOf, issue.id);
  assert.equal(queue.reopen(dup.id, { actor: "agent:qa-chat" }).status, "open");
  assert.throws(() => queue.duplicate(issue.id, issue.id), /cannot duplicate itself/);
});

test("local issue queue: fingerprint deduplication and comment/evidence merge", (t) => {
  const dir = tempStore(t);
  const queue = new IssueQueue({ dir, actor: "agent:qa-chat" });
  const first = queue.create({
    title: "Duplicate notification appears after reconnect",
    body: "First report",
    severity: "major",
    area: "notifications",
    fingerprint: "qa:notifications:completion-toast",
    evidence: ["log:first log line"],
  }).issue;
  const second = queue.create(
    {
      title: "Completion toast repeats",
      body: "Same issue seen again",
      severity: "blocker",
      area: "notifications",
      fingerprint: "qa:notifications:completion-toast",
      evidence: ["log:second log line"],
      labels: ["regression"],
    },
    { actor: "agent:qa-notifications" },
  );
  assert.equal(second.duplicate, true);
  assert.equal(second.issue.id, first.id);
  assert.equal(second.issue.occurrences, 2);
  assert.equal(second.issue.severity, "major");
  assert.equal(second.issue.reporter, "agent:qa-chat");
  assert.equal(second.issue.evidence.length, 2);
  assert.equal(second.issue.comments.length, 1);
  assert.equal(second.issue.comments[0].kind, "dedupe");
  assert.equal(second.issue.comments[0].author, "agent:qa-notifications");
  assert.deepEqual(second.issue.labels, ["regression"]);
  assert.ok(queue.events().some((event) => event.action === "issue.deduplicated"));

  const explicit = queue.create(
    {
      title: "Duplicate notification appears after reconnect",
      area: "notifications",
      fingerprint: "qa:notifications:completion-toast",
    },
    { dedupe: false },
  );
  assert.equal(explicit.duplicate, false);
  assert.notEqual(explicit.issue.id, first.id);

  const commented = queue.comment(first.id, "Verified in build 001", { actor: "human:lead" });
  assert.equal(commented.comments.at(-1).author, "human:lead");
  assert.equal(commented.comments.at(-1).kind, "comment");

  queue.close(first.id, { actor: "agent:qa-chat", force: true });
  queue.close(explicit.issue.id, { actor: "agent:qa-chat", force: true });
  // Closed issues are not merged into; a new report gets a fresh local issue.
  const fresh = queue.create({
    title: "Duplicate notification appears after reconnect",
    area: "notifications",
    fingerprint: "qa:notifications:completion-toast",
  });
  assert.equal(fresh.duplicate, false);
  assert.notEqual(fresh.issue.id, first.id);
});

test("local issue queue: filters, stats and exports", (t) => {
  const dir = tempStore(t);
  const queue = new IssueQueue({ dir, actor: "agent:qa-lead" });
  const blocker = queue.create({
    title: "Git panel crashes on binary diff",
    severity: "blocker",
    area: "git",
    kind: "bug",
    labels: ["beta13-qa"],
  }).issue;
  queue.assign(blocker.id, ["agent:fixer-git"], { actor: "agent:qa-lead" });
  const polish = queue.create({
    title: "Titlebar spacing slightly tight",
    severity: "polish",
    area: "layout",
    kind: "enhancement",
    source: "reviewer",
    labels: ["beta13-qa"],
  }).issue;
  const question = queue.create({
    title: "Should local queue sync to GitHub automatically?",
    severity: "minor",
    area: "iteration",
    kind: "question",
    source: "user",
  }).issue;

  assert.deepEqual(
    queue.list({ status: "open" }).map((issue) => issue.id),
    [polish.id, question.id],
  );
  assert.deepEqual(queue.list({ assignee: "agent:fixer-git" }).map((issue) => issue.id), [blocker.id]);
  assert.deepEqual(queue.list({ area: "layout" }).map((issue) => issue.id), [polish.id]);
  assert.deepEqual(queue.list({ kind: "question" }).map((issue) => issue.id), [question.id]);
  assert.deepEqual(queue.list({ label: "beta13-qa" }).map((issue) => issue.id), [blocker.id, polish.id]);
  assert.deepEqual(queue.list({ search: "binary" }).map((issue) => issue.id), [blocker.id]);
  assert.deepEqual(queue.list({ severity: "blocker", status: ["open", "in_progress"] }).map((issue) => issue.id), [blocker.id]);

  const stats = queue.stats();
  assert.equal(stats.total, 3);
  assert.equal(stats.unresolved, 3);
  assert.deepEqual(stats.openBlockers, [blocker.id]);
  assert.equal(stats.byStatus.open, 2);
  assert.equal(stats.byStatus.in_progress, 1);
  assert.equal(stats.bySeverity.blocker, 1);
  assert.equal(stats.byArea.git, 1);
  assert.equal(stats.byAssignee["agent:fixer-git"], 1);

  const markdown = queue.export("markdown");
  assert.match(markdown, /Local Issue Queue Report/);
  assert.match(markdown, /local-0001/);
  assert.match(markdown, /Git panel crashes on binary diff/);
  assert.match(markdown, /## open \(2\)/);
  const json = JSON.parse(queue.export("json"));
  assert.equal(json.version, 1);
  assert.equal(json.issues.length, 3);
  const github = JSON.parse(queue.export("github", { label: "beta13-qa" }));
  assert.equal(github.length, 2);
  assert.match(github[0].title, /\[Local Issue local-0001\]/);
  assert.match(github[0].body, /Reporter: agent:qa-lead/);
  assert.doesNotThrow(() => queue.export("markdown", { status: "open" }));
  assert.throws(() => queue.export("xml"), /Unsupported export format/);
});

test("local issue queue CLI: create, list, claim, fix, verify, close and export", async (t) => {
  const dir = tempStore(t);
  const env = {
    ACP_REMOTE_ISSUE_QUEUE_DIR: dir,
    ACP_REMOTE_AGENT_ID: "qa-cli",
  };
  const create = await runCli(
    [
      "--json",
      "create",
      "--title",
      "Settings form loses unsaved edits",
      "--severity",
      "major",
      "--area",
      "settings",
      "--body",
      "Open settings, edit a field, close and reopen.",
      "--evidence",
      "command:click-text 设置",
      "--label",
      "beta13-qa",
      "--link",
      "branch=fix/beta13-cli",
    ],
    { env },
  );
  assert.equal(create.code, 0, create.stderr);
  const created = JSON.parse(create.stdout);
  assert.equal(created.duplicate, false);
  assert.equal(created.issue.id, "local-0001");
  assert.equal(created.issue.reporter, "agent:qa-cli");
  assert.equal(created.issue.links.branch, "fix/beta13-cli");

  const duplicate = await runCli(
    [
      "create",
      "--title",
      "Settings form loses unsaved edits",
      "--area",
      "settings",
      "--fingerprint",
      created.issue.fingerprint,
    ],
    { env },
  );
  assert.equal(duplicate.code, 0, duplicate.stderr);
  assert.match(duplicate.stdout, /重复上报已合并/);

  const claimed = await runCli(
    ["--json", "claim", "local-0001", "--actor", "fixer-settings"],
    { env },
  );
  assert.equal(claimed.code, 0, claimed.stderr);
  const claimedIssue = JSON.parse(claimed.stdout);
  assert.equal(claimedIssue.status, "in_progress");
  assert.deepEqual(claimedIssue.assignees, ["agent:fixer-settings"]);

  assert.equal((await runCli(["fix", "local-0001", "--note", "saved state restored"], { env })).code, 0);
  assert.equal((await runCli(["verify", "local-0001", "--note", "manual recheck"], { env })).code, 0);
  const closed = await runCli(["--json", "close", "local-0001", "--note", "verified in sandbox"], { env });
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(JSON.parse(closed.stdout).status, "closed");

  const listed = await runCli(["--json", "list", "--status", "closed"], { env });
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).length, 1);

  const table = await runCli(["list"], { env });
  assert.match(table.stdout, /local-0001/);
  assert.match(table.stdout, /Settings form loses unsaved edits/);

  const stats = await runCli(["--json", "stats"], { env });
  assert.equal(JSON.parse(stats.stdout).byStatus.closed, 1);

  const events = await runCli(["--json", "events", "--limit", "3"], { env });
  assert.equal(events.code, 0, events.stderr);
  const eventList = JSON.parse(events.stdout);
  assert.equal(eventList.length, 3);
  assert.equal(eventList.at(-1).action, "issue.status");
  assert.equal(eventList.at(-1).to, "closed");

  const outputFile = join(dir, "report.md");
  const exported = await runCli(["export", "--format", "markdown", "--output", outputFile], { env });
  assert.equal(exported.code, 0, exported.stderr);
  assert.match(readFileSync(outputFile, "utf8"), /Settings form loses unsaved edits/);

  // Already closed: rejected by the state machine.
  const bad = await runCli(["close", "local-0001"], { env });
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /already closed/);

  const invalid = await runCli(["transition", "local-0001", "bogus"], { env });
  assert.notEqual(invalid.code, 0);
  assert.match(invalid.stderr, /status must be one of/);
});

test("local issue queue CLI: concurrent writers keep unique ids and no lost updates", async (t) => {
  const dir = tempStore(t);
  const env = {
    ACP_REMOTE_ISSUE_QUEUE_DIR: dir,
    ACP_REMOTE_LOCALE: "zh-CN",
  };
  const count = 8;
  const results = await Promise.all(
    Array.from({ length: count }, (_, index) =>
      runCli(
        [
          "--json",
          "--actor",
          `agent:qa-${index}`,
          "create",
          "--title",
          `Concurrent issue ${index}`,
          "--area",
          "concurrency",
          "--fingerprint",
          `concurrent-${index}`,
        ],
        { env },
      ),
    ),
  );
  for (const result of results) {
    assert.equal(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.duplicate, false);
    assert.match(parsed.issue.id, /^local-\d{4}$/);
  }
  const ids = results.map((result) => JSON.parse(result.stdout).issue.id);
  assert.equal(new Set(ids).size, count);
  const list = await runCli(["--json", "list"], { env });
  assert.equal(list.code, 0, list.stderr);
  const issues = JSON.parse(list.stdout);
  assert.equal(issues.length, count);
  const events = await runCli(["--json", "events"], { env });
  assert.equal(JSON.parse(events.stdout).filter((event) => event.action === "issue.created").length, count);
  assert.equal(readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").length, count);
});

test("local issue queue: recovers a stale lock left by a dead process", async (t) => {
  const dir = tempStore(t);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, ".lock"),
    JSON.stringify({ pid: 999999, token: "dead", at: new Date(Date.now() - 60_000).toISOString() }),
    "utf8",
  );
  const result = await runCli(
    ["--json", "create", "--title", "Survives stale lock", "--area", "queue"],
    { env: { ACP_REMOTE_ISSUE_QUEUE_DIR: dir } },
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).issue.id, "local-0001");
  assert.equal(existsSync(join(dir, ".lock")), false);
});
