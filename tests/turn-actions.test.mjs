import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller, normalizeTurnTiming, normalizeTurnUsage } from "../electron/lib/controller.mjs";
import { normalizePromptUsage } from "../host/host.mjs";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { copyConversationAttachments, saveMessageAttachments, readStoredAttachment } from "../electron/lib/message-attachments.mjs";
import {
  formatTurnCompletedAt,
  formatTurnDuration,
  formatTurnUsage,
  groupTranscriptTurns,
  turnCopyText,
} from "../src/lib/turn.ts";
import { setLocale } from "../src/lib/i18n.ts";
import { setLocale as setBackendLocale } from "../electron/lib/i18n.mjs";

const HOST_SCRIPT = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 30 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

test("turn usage normalization keeps bounded token counters and aliases", () => {
  assert.equal(normalizePromptUsage(null), null);
  assert.equal(normalizePromptUsage([]), null);
  assert.equal(normalizePromptUsage({ totalTokens: "12" }), null);
  assert.deepEqual(
    normalizePromptUsage({
      totalTokens: 12000.9,
      inputTokens: 3000,
      outputTokens: 500,
      thoughtTokens: 120,
      cachedReadTokens: 8500,
      cachedWriteTokens: 0,
      extra: 99,
    }),
    {
      totalTokens: 12000,
      inputTokens: 3000,
      outputTokens: 500,
      thoughtTokens: 120,
      cachedReadTokens: 8500,
      cachedWriteTokens: 0,
    },
  );
  assert.deepEqual(
    normalizeTurnUsage({ cacheReadTokens: 4, cacheWriteTokens: 2, totalTokens: -1 }),
    { cachedReadTokens: 4, cachedWriteTokens: 2 },
  );

  assert.equal(normalizeTurnTiming(null), null);
  assert.equal(normalizeTurnTiming({ completedAt: "not-a-date", durationMs: -1 }), null);
  assert.deepEqual(
    normalizeTurnTiming({ completedAt: "2026-01-01T00:00:02.000Z", durationMs: 1999.9 }),
    { completedAt: "2026-01-01T00:00:02.000Z", durationMs: 1999 },
  );
});

test("turn grouping, copy text and usage formatting", () => {
  setLocale("zh-CN");
  const messages = [
    { id: "u1", role: "user", text: "第一个问题", at: "2026-01-01T00:00:00.000Z" },
    {
      id: "a1",
      role: "assistant",
      at: "2026-01-01T00:00:01.000Z",
      turnTiming: { completedAt: "2026-01-01T00:00:02.000Z", durationMs: 2000 },
      turnUsage: {
        totalTokens: 12000,
        inputTokens: 3000,
        outputTokens: 500,
        thoughtTokens: 120,
        cachedReadTokens: 8500,
        cachedWriteTokens: 0,
      },
      blocks: [
        { type: "thought", text: "想一下" },
        { type: "text", text: "第一个回答" },
      ],
    },
    { id: "u2", role: "user", text: "第二个问题", at: "2026-01-01T00:00:02.000Z" },
    { id: "a2", role: "assistant", at: "2026-01-01T00:00:03.000Z", blocks: [{ type: "text", text: "第二个回答" }] },
  ];
  const turns = groupTranscriptTurns(messages);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].anchorMessageId, "u1");
  assert.equal(turns[0].userMessage?.id, "u1");
  assert.equal(turns[0].usage?.totalTokens, 12000);
  assert.equal(turns[1].usage, null);
  assert.equal(turns[0].completedAt, "2026-01-01T00:00:02.000Z");
  assert.equal(turns[0].durationMs, 2000);
  assert.equal(turns[1].completedAt, "2026-01-01T00:00:03.000Z");
  assert.equal(turns[1].durationMs, 1000);
  assert.equal(turnCopyText(turns[0]), "第一个回答");
  assert.equal(turnCopyText(turns[1]), "第二个回答");

  const runningTurns = groupTranscriptTurns(messages, { running: true });
  assert.equal(runningTurns[0].completedAt, "2026-01-01T00:00:02.000Z");
  assert.equal(runningTurns[0].durationMs, 2000);
  assert.equal(runningTurns[1].completedAt, null);
  assert.equal(runningTurns[1].durationMs, null);

  const completedAt = new Date(2026, 0, 1, 8, 5).toISOString();
  assert.equal(formatTurnCompletedAt(completedAt), "2026-01-01 08:05");
  assert.equal(formatTurnCompletedAt("bad"), "");
  assert.equal(formatTurnDuration(200), "1秒");
  assert.equal(formatTurnDuration(65000), "1分5秒");
  assert.equal(formatTurnDuration(3665000), "1小时1分5秒");
  assert.equal(formatTurnDuration(null), "");

  const usage = formatTurnUsage(turns[0].usage);
  assert.deepEqual(
    usage.rows.map((row) => [row.key, row.label, row.value, row.note ?? ""]),
    [
      ["total", "总消耗", "12,000 tok", ""],
      ["cacheHit", "缓存命中", "73.9%", ""],
      ["input", "未缓存输入", "3,000 tok", ""],
      ["cachedRead", "缓存读取", "8,500 tok", ""],
      ["cachedWrite", "缓存写入", "0 tok", ""],
      ["output", "输出", "500 tok", "（其中推理 120 tok）"],
    ],
  );
  assert.match(usage.summary, /1\.2万 tok/);
  assert.deepEqual(formatTurnUsage(null), { rows: [], summary: "" });

  const partial = groupTranscriptTurns([{ id: "a0", role: "assistant", blocks: [{ type: "text", text: "尾段" }], at: "2026-01-01T00:00:00.000Z" }]);
  assert.equal(partial.length, 1);
  assert.equal(partial[0].userMessage, null);
  assert.equal(turnCopyText(partial[0]), "尾段");
});

test("fork copies attachments into the forked conversation directory", (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-turn-attachments-"));
  const files = saveMessageAttachments(root, "source-conv", [
    { name: "note.txt", mimeType: "text/plain", data: Buffer.from("hello").toString("base64") },
  ]);
  assert.equal(files.length, 1);
  copyConversationAttachments(root, "source-conv", "fork-conv");
  const copied = readStoredAttachment(root, "fork-conv", files[0]);
  assert.equal(copied.kind, "text");
  assert.equal(copied.text, "hello");
  t.after(() => {});
});

test("local controller records turn usage and forks at a selected turn", { timeout: 90000 }, async (t) => {
  setBackendLocale("zh-CN");
  const home = mkdtempSync(join(tmpdir(), "acp-turn-home-"));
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
  const officialPluginsDir = writeMockHarnessPlugin({
    scenario: "basic",
    extraArgs: ["--prompt-usage"],
  });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-turn-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: HOST_SCRIPT,
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const workspace = mkdtempSync(join(tmpdir(), "acp-turn-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
    title: "turn source",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  const send = async (text) => {
    const result = await controller.sendPrompt(created.id, text);
    assert.equal(result.ok, true, result.error);
    await waitFor(() => conv.status === "idle" && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).blocks?.some((b) => b.type === "text"));
  };
  await send("first question");
  await send("second question");
  assert.equal(conv.messages.length, 4);
  assert.equal(conv.messages[1].turnUsage.totalTokens, 12000);
  assert.equal(conv.messages[1].turnUsage.cachedReadTokens, 8500);
  assert.equal(conv.messages[3].turnUsage.totalTokens, 12000);
  for (const message of [conv.messages[1], conv.messages[3]]) {
    assert.ok(Number.isFinite(Date.parse(message.turnTiming.completedAt)));
    assert.equal(Number.isInteger(message.turnTiming.durationMs), true);
    assert.ok(message.turnTiming.durationMs >= 0);
  }
  assert.ok(
    Date.parse(conv.messages[1].turnTiming.completedAt) <=
      Date.parse(conv.messages[3].turnTiming.completedAt),
  );
  const log = readFileSync(controller.conversationLogPath(created.id), "utf8");
  assert.match(log, /"turnUsage":\{"totalTokens":12000/);
  assert.match(log, /"turnTiming":\{"completedAt":"[^"]+","durationMs":\d+\}/);

  const forkFirst = await controller.forkConversation(created.id, conv.messages[0].id);
  assert.equal(forkFirst.ok, true, forkFirst.error);
  assert.ok(forkFirst.id && forkFirst.id !== created.id);
  const first = controller.findConversation(forkFirst.id);
  assert.equal(first.messages.length, 2);
  assert.deepEqual(first.messages.map((m) => m.id), conv.messages.slice(0, 2).map((m) => m.id));
  assert.equal(first.messages[1].turnUsage.totalTokens, 12000);
  assert.deepEqual(first.messages[1].turnTiming, conv.messages[1].turnTiming);
  assert.equal(first.workspaceLocal, workspace);
  assert.equal(first.harnessId, "mock");
  assert.equal(first.nativeSessions.localhost.watermark, 0);
  assert.match(first.title, /副本/);
  assert.equal(readFileSync(controller.conversationLogPath(first.id), "utf8").includes("第二个问题"), false);

  const forkSecond = await controller.forkConversation(created.id, conv.messages[2].id);
  assert.equal(forkSecond.ok, true, forkSecond.error);
  const second = controller.findConversation(forkSecond.id);
  assert.equal(second.messages.length, 4);
  assert.deepEqual(second.messages.map((m) => m.id), conv.messages.map((m) => m.id));

  const missing = await controller.forkConversation(created.id, "missing-message");
  assert.equal(missing.ok, false);
  assert.equal(missing.error, "未找到所选的回合");
  const shared = await controller.forkConversation("peer:peer-1:conv-1", conv.messages[0].id);
  assert.equal(shared.ok, false);
  assert.match(shared.error, /共享会话/);
});
