import assert from "node:assert/strict";
import test from "node:test";
import { countTranscriptActivity, formatConversationMetrics } from "../src/lib/conversation-metrics.ts";
import { setLocale } from "../src/lib/i18n.ts";

test("conversation metrics count prompts and tool calls, not chunks or plans", () => {
  const activity = countTranscriptActivity([
    { role: "system", text: "Session resumed" },
    { role: "user", text: "Hello" },
    { role: "assistant", blocks: [
      { type: "thought", text: "Thinking" },
      { type: "plan", entries: [] },
      { type: "tool", toolCallId: "one" },
      { type: "text", text: "Output" },
      { type: "tool", toolCallId: "two" },
    ] },
    { role: "user", text: "Continue" },
    { role: "assistant" },
  ]);
  assert.deepEqual(activity, { turns: 2, toolCalls: 2 });
});

test("conversation metrics mark partial history and omit unreported context usage", () => {
  setLocale("en");
  const activity = countTranscriptActivity([{ role: "user" }]);
  assert.deepEqual(formatConversationMetrics(activity, null, true), {
    turns: "1+ turns",
    toolCalls: "0+ tool calls",
    context: null,
  });
  assert.deepEqual(formatConversationMetrics(activity, { contextUsed: -5 }, false), {
    turns: "1 turn",
    toolCalls: "0 tool calls",
    context: null,
  });
});

test("conversation metrics show reported context tokens and occupancy", () => {
  setLocale("en");
  const activity = { turns: 1, toolCalls: 1 };
  const metrics = formatConversationMetrics(activity, { contextUsed: 294010, contextSize: 320000 }, false);
  assert.deepEqual(metrics, {
    turns: "1 turn",
    toolCalls: "1 tool call",
    context: {
      summary: "294K context tok",
      share: "92%",
      detail: "Context: 294,010 / 320,000 tokens (92%)",
    },
  });
  assert.deepEqual(formatConversationMetrics(activity, { contextUsed: 0, contextSize: 0 }, false).context, {
    summary: "0 context tok",
    share: null,
    detail: "Context: 0 tokens",
  });

  setLocale("zh-CN");
  assert.deepEqual(formatConversationMetrics(activity, { contextUsed: 10000, contextSize: 20000 }, false), {
    turns: "1 轮",
    toolCalls: "1 个工具调用",
    context: {
      summary: "上下文 1万 tok",
      share: "50%",
      detail: "上下文 10,000 / 20,000 tokens（50%）",
    },
  });
});

test("conversation metrics show an unknown context after compaction without new usage", () => {
  setLocale("en");
  const activity = { turns: 1, toolCalls: 0 };
  assert.deepEqual(
    formatConversationMetrics(
      activity,
      { contextUsed: 10000, contextSize: 20000 },
      false,
      true,
    ),
    {
      turns: "1 turn",
      toolCalls: "0 tool calls",
      context: {
        summary: "Context usage unknown",
        share: null,
        detail: "No post-compaction context usage was reported; it will update when the Harness reports it.",
      },
    },
  );
  setLocale("zh-CN");
  assert.equal(
    formatConversationMetrics(activity, null, false, true).context.summary,
    "上下文占用未知",
  );
});
