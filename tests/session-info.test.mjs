import test from "node:test";
import assert from "node:assert/strict";
import { setLocale } from "../src/lib/i18n.ts";
import {
  contextUsagePercent,
  formatRelativeTime,
  sessionInfo,
} from "../src/lib/session-info.ts";

// These assertions cover the original Chinese UI copy.
setLocale("zh-CN");

test("session info: context percentage rounds and ignores missing or invalid usage", () => {
  assert.equal(contextUsagePercent(null), null);
  assert.equal(contextUsagePercent({ contextUsed: null, contextSize: 100, cost: null }), null);
  assert.equal(contextUsagePercent({ contextUsed: 10, contextSize: 0, cost: null }), null);
  assert.equal(contextUsagePercent({ contextUsed: -1, contextSize: 100, cost: null }), null);
  assert.equal(contextUsagePercent({ contextUsed: 188996, contextSize: 258400, cost: null }), 73);
  assert.equal(contextUsagePercent({ contextUsed: 0, contextSize: 100, cost: null }), 0);
});

test("session info: formats relative update times", () => {
  setLocale("zh-CN");
  const now = new Date(2026, 11, 27, 12, 0, 0).getTime();
  assert.equal(formatRelativeTime(new Date(2026, 11, 27, 11, 59, 30).toISOString(), now), "刚刚");
  assert.equal(formatRelativeTime(new Date(2026, 11, 27, 11, 55, 0).toISOString(), now), "5 分钟前");
  assert.equal(formatRelativeTime(new Date(2026, 11, 27, 10, 0, 0).toISOString(), now), "2 小时前");
  assert.equal(formatRelativeTime(new Date(2026, 11, 25, 12, 0, 0).toISOString(), now), "2 天前");
  assert.equal(formatRelativeTime(new Date(2026, 11, 27, 12, 5, 0).toISOString(), now), "刚刚");
  assert.equal(formatRelativeTime("not-a-date", now), "");
  assert.equal(formatRelativeTime(null, now), "");
});

test("session info: summary and tooltip detail combine available facts", () => {
  setLocale("zh-CN");
  const now = new Date(2026, 11, 27, 12, 0, 0).getTime();
  const updatedAt = new Date(2026, 11, 27, 11, 41, 0).toISOString();
  const info = sessionInfo(
    {
      messageCount: 11,
      usage: { contextUsed: 188996, contextSize: 258400, cost: null },
      updatedAt,
      harnessLabel: "Codex ACP · 0.16.0",
      hostName: "devbox",
    },
    now,
  );
  assert.equal(info.summary, "11 条消息 · 上下文 73% · 19 分钟前");
  assert.equal(
    info.detail,
    "Codex ACP · 0.16.0 · devbox · 11 条消息 · 上下文 188,996 / 258,400 tokens（73%） · 更新于 2026-12-27 11:41",
  );
});

test("session info: hides unknown facts and marks empty conversations", () => {
  setLocale("zh-CN");
  assert.deepEqual(
    sessionInfo(
      {
        messageCount: 0,
        usage: null,
        updatedAt: null,
        harnessLabel: "DSH · 0.1.0",
        hostName: null,
      },
      new Date(2026, 11, 27, 12, 0, 0).getTime(),
    ),
    { summary: "暂无消息", detail: "DSH · 0.1.0 · 0 条消息" },
  );
  assert.deepEqual(sessionInfo({}), { summary: "", detail: "" });
});

test("session info: marks context usage unknown after compaction until usage is reported", () => {
  setLocale("zh-CN");
  const info = sessionInfo({
    messageCount: 2,
    usage: { contextUsed: 10000, contextSize: 20000, cost: null },
    contextUsageUnknown: true,
    updatedAt: null,
    harnessLabel: "Codex ACP · 0.16.0",
  });
  assert.equal(info.summary, "2 条消息 · 上下文占用未知");
  assert.equal(info.detail, "Codex ACP · 0.16.0 · 2 条消息 · 上下文占用未知");
});
