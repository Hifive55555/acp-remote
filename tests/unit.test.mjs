import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfigOptions } from "../host/host.mjs";
import {
  listSshAliases,
  profileLabel,
  remoteSpec,
  sshArgs,
  sshCommandString,
  sshOptionArgs,
} from "../electron/lib/ssh.mjs";
import {
  applyCompactionUpdate,
  normalizeCompactionData,
  prettyToolTitle,
  sanitizeDisplayUpdate,
} from "../electron/lib/controller.mjs";

test("prettyToolTitle describes subagent delegations from tool arguments", () => {
  assert.equal(
    prettyToolTitle("subagent", { name: "platform", description: "Platform helpers" }),
    "启动子代理 platform：Platform helpers",
  );
  assert.equal(
    prettyToolTitle("subagent_fork", '{"name":"reviewer","description":"Review diff"}'),
    "启动分叉子代理 reviewer：Review diff",
  );
  assert.equal(prettyToolTitle("subagent", { description: "No explicit name" }), "启动子代理：No explicit name");
  assert.equal(prettyToolTitle("subagent", "not json"), "启动子代理");
  assert.equal(prettyToolTitle("local_shell", { command: "ls" }), "在本机上执行命令");
  assert.equal(prettyToolTitle("other_tool", { name: "x" }), "other_tool");
});

test("normalizeConfigOptions keeps provider groups, leaf names and exact route IDs", () => {
  const firstRoute = "deepseek-official:deepseek-v4-flash";
  const secondRoute = "hifive-gateway:deepseek-v4-flash";
  const options = normalizeConfigOptions([
    {
      id: "model",
      name: "Model",
      type: "select",
      category: "model",
      currentValue: firstRoute,
      options: [
        {
          group: "deepseek-official",
          name: "DeepSeek API",
          options: [{ value: firstRoute, name: "DeepSeek-V4.1-Flash", description: "Official API" }],
        },
        {
          group: "hifive-gateway",
          options: [{ value: secondRoute, name: "DeepSeek-V4.1-Flash" }],
        },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning effort",
      type: "select",
      currentValue: "high",
      options: [
        { value: "off", name: "Off", description: "Simple tasks" },
        { value: "high", name: "High" },
      ],
    },
  ]);
  assert.equal(options.length, 2);
  assert.equal(options[0].category, "model");
  assert.equal(options[0].currentValue, firstRoute);
  assert.deepEqual(options[0].choices, [
    {
      value: firstRoute,
      name: "DeepSeek-V4.1-Flash",
      description: "Official API",
      group: { id: "deepseek-official", name: "DeepSeek API" },
    },
    {
      value: secondRoute,
      name: "DeepSeek-V4.1-Flash",
      description: null,
      group: { id: "hifive-gateway", name: "hifive-gateway" },
    },
  ]);
  assert.equal(options[1].choices[0].description, "Simple tasks");
  assert.equal(options[1].choices[0].group, undefined);
  assert.equal(options[1].currentValue, "high");
});

test("ssh arguments for manual profiles and rsync -e", () => {
  const profile = {
    mode: "manual",
    host: "125.40.95.125",
    port: 2222,
    user: "root",
    identityFile: "/tmp/key",
  };
  const args = sshArgs(profile);
  assert.ok(args.includes("-p"));
  assert.equal(args[args.indexOf("-p") + 1], "2222");
  assert.ok(args.includes("-i"));
  assert.equal(args[args.indexOf("-i") + 1], "/tmp/key");
  assert.deepEqual(args.slice(-2), ["--", "root@125.40.95.125"]);
  assert.equal(remoteSpec(profile), "root@125.40.95.125");
  assert.equal(profileLabel(profile), "root@125.40.95.125:2222");

  // rsync appends the host itself: the -e command must not contain a target.
  const optionArgs = sshOptionArgs(profile);
  assert.ok(!optionArgs.includes("root@125.40.95.125"));
  const command = sshCommandString(profile);
  assert.ok(!command.includes("125.40.95.125"));
  assert.ok(command.startsWith("ssh "));
});

test("ssh alias mode delegates host resolution to OpenSSH config", () => {
  const profile = { mode: "alias", alias: "buildbox" };
  const args = sshArgs(profile);
  assert.deepEqual(args.slice(-2), ["--", "buildbox"]);
  assert.equal(remoteSpec(profile), "buildbox");
  assert.equal(profileLabel(profile), "buildbox");
  assert.ok(!sshCommandString(profile).includes("buildbox"));
});

test("listSshAliases parses host blocks without wildcards", () => {
  const file = join(mkdtempSync(join(tmpdir(), "acp-remote-sshcfg-")), "config");
  writeFileSync(
    file,
    [
      "Host buildbox",
      "  HostName 10.0.0.5",
      "  User root",
      "  Port 2222",
      "",
      "Host *.internal",
      "  User ignored",
      "",
      "Host gpu",
      "  HostName gpu.example.com",
    ].join("\n"),
  );
  const aliases = listSshAliases(file);
  assert.equal(aliases.length, 2);
  assert.equal(aliases[0].alias, "buildbox");
  assert.equal(aliases[0].hostname, "10.0.0.5");
  assert.equal(aliases[0].port, 2222);
  assert.equal(aliases[1].alias, "gpu");
});

test("normalizeCompactionData bounds fields and maps statuses", () => {
  const normalized = normalizeCompactionData({
    status: "in_progress",
    trigger: "manual",
    items: 2.9,
    tokens: -1,
    summary: `  ${"s".repeat(60000)}`,
    error: "e".repeat(5000),
    id: "i".repeat(300),
    unexpected: true,
  });
  assert.equal(normalized.status, "running");
  assert.equal(normalized.trigger, "manual");
  assert.equal(normalized.items, 2);
  assert.equal(normalized.tokens, null);
  assert.equal(normalized.preTokens, null);
  assert.equal(normalized.postTokens, null);
  assert.equal(normalized.durationMs, null);
  const sized = normalizeCompactionData({ preTokens: 1200.9, postTokens: 280, durationMs: 950 });
  assert.equal(sized.preTokens, 1200);
  assert.equal(sized.postTokens, 280);
  assert.equal(sized.durationMs, 950);
  assert.ok(normalized.summary.length <= 50000);
  assert.ok(normalized.error.length <= 4000);
  assert.equal(normalized.id.length, 200);
  assert.equal("unexpected" in normalized, false);
  assert.equal(normalizeCompactionData({ status: "cancelled" }).status, "cancelled");
  assert.equal(normalizeCompactionData({ status: "canceled" }).status, "cancelled");
  assert.equal(normalizeCompactionData({ status: "completed" }).status, "done");
  assert.equal(normalizeCompactionData(null), null);
  assert.equal(normalizeCompactionData([]), null);
});

test("applyCompactionUpdate merges id-addressed custom notices and standard patches", () => {
  const blocks = [];
  const update = (value) => {
    const before = blocks.length;
    assert.equal(applyCompactionUpdate(blocks, value), true);
    return blocks.length > before ? blocks.at(-1) : blocks[0];
  };

  const custom = update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compacted 3 history items (~120 tokens)." },
    _meta: {
      "acp-remote.compaction": {
        id: "c-1",
        status: "running",
        trigger: "manual",
        items: 3,
        tokens: 120,
        summary: "Earlier work",
      },
    },
  });
  assert.equal(custom.type, "compaction");
  assert.equal(custom.status, "running");
  assert.equal(custom.summary, "Earlier work");

  const finished = update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compacted 3 history items (~120 tokens)." },
    _meta: {
      "acp-remote.compaction": {
        id: "c-1",
        status: "failed",
        error: "boom",
      },
    },
  });
  assert.equal(finished, custom);
  assert.equal(finished.status, "failed");
  assert.equal(finished.error, "boom");
  assert.equal(finished.trigger, "manual");
  assert.equal(finished.items, 3);
  assert.equal(finished.tokens, 120);
  assert.equal(finished.summary, "Earlier work");

  assert.equal(
    applyCompactionUpdate(blocks, {
      sessionUpdate: "compaction_summary_chunk",
      compactionId: "std-1",
      content: { type: "text", text: "Step one" },
    }),
    true,
  );
  const standard = blocks.find((block) => block.type === "compaction" && block.id === "std-1");
  assert.equal(standard.status, "running");
  assert.equal(standard.summary, "Step one");

  applyCompactionUpdate(blocks, {
    sessionUpdate: "compaction_update",
    compactionId: "std-1",
    status: "completed",
  });
  assert.equal(standard.status, "done");

  // Missing/null status is a patch: it must not reset a completed notice.
  applyCompactionUpdate(blocks, {
    sessionUpdate: "compaction_update",
    compactionId: "std-1",
    status: null,
    error: "ignored",
  });
  assert.equal(standard.status, "done");
  assert.equal(standard.error, "ignored");

  applyCompactionUpdate(blocks, {
    sessionUpdate: "compaction_summary_chunk",
    compactionId: "std-1",
    content: { type: "text", text: " + two" },
  });
  assert.equal(standard.summary, "Step one + two");

  applyCompactionUpdate(blocks, {
    sessionUpdate: "compaction_update",
    compactionId: "std-1",
    summary: [{ type: "text", text: "Replacement" }],
    error: null,
  });
  assert.equal(standard.summary, "Replacement");
  assert.equal(standard.error, null);

  applyCompactionUpdate(blocks, {
    sessionUpdate: "compaction_update",
    compactionId: "std-1",
    summary: [],
  });
  assert.equal(standard.summary, null);

  const events = {};
  assert.equal(
    applyCompactionUpdate(blocks, {
      sessionUpdate: "compaction_update",
      compactionId: "std-2",
      status: "completed",
    }, events),
    true,
  );
  assert.equal(events.compactionDone, true, "a freshly completed standard compaction reports the transition");
  const repeated = {};
  applyCompactionUpdate(blocks, {
    sessionUpdate: "compaction_update",
    compactionId: "std-2",
    summary: [{ type: "text", text: "late summary" }],
  }, repeated);
  assert.equal(repeated.compactionDone, undefined, "a summary patch does not re-trigger the transition");
});

test("sanitizeDisplayUpdate keeps omitted custom compaction fields patchable", () => {
  const first = sanitizeDisplayUpdate({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compacted 1 history item (~10 tokens)." },
    _meta: {
      "acp-remote.compaction": {
        id: "c-2",
        status: "running",
        trigger: "auto",
        items: 1,
        tokens: 10,
        preTokens: 100,
        postTokens: 25,
        durationMs: 300,
        summary: "Kept",
      },
    },
  });
  const second = sanitizeDisplayUpdate({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compacted 1 history item (~10 tokens)." },
    _meta: {
      "acp-remote.compaction": { id: "c-2", status: "done" },
    },
  });
  const blocks = [];
  const events = {};
  assert.equal(applyCompactionUpdate(blocks, first), true);
  assert.equal(applyCompactionUpdate(blocks, second, events), true);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].status, "done");
  assert.equal(blocks[0].summary, "Kept");
  assert.equal(blocks[0].trigger, "auto");
  assert.equal(blocks[0].items, 1);
  assert.equal(blocks[0].tokens, 10);
  assert.equal(blocks[0].preTokens, 100);
  assert.equal(blocks[0].postTokens, 25);
  assert.equal(blocks[0].durationMs, 300);
  assert.equal(events.compactionDone, true);
  assert.deepEqual(second._meta["acp-remote.compaction"], { status: "done", id: "c-2" });
});
