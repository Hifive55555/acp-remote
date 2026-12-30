import test from "node:test";
import assert from "node:assert/strict";
import {
  latestSessionTodoItems,
  sessionTodoProgress,
} from "../src/lib/session-todo.ts";

test("session todo: uses the latest plan block across messages", () => {
  const messages = [
    {
      id: "a1",
      role: "assistant",
      blocks: [
        {
          type: "plan",
          entries: [
            { content: "旧步骤", priority: "medium", status: "completed" },
          ],
        },
      ],
    },
    { id: "u1", role: "user", text: "继续" },
    {
      id: "a2",
      role: "assistant",
      blocks: [
        { type: "thought", text: "先想想" },
        {
          type: "plan",
          entries: [
            { content: " 写测试 ", priority: "high", status: "completed" },
            { content: "实现", priority: "medium", status: "in_progress" },
            { content: "", priority: "low", status: "pending" },
            { content: "收尾", status: "pending" },
          ],
        },
        { type: "text", text: "开始" },
      ],
    },
  ];

  const entries = latestSessionTodoItems(messages);
  assert.deepEqual(entries, [
    { content: "写测试", priority: "high", status: "completed" },
    { content: "实现", priority: "medium", status: "in_progress" },
    { content: "收尾", priority: "medium", status: "pending" },
  ]);
  assert.deepEqual(sessionTodoProgress(entries), { done: 1, total: 3 });
});

test("session todo: empty or missing plans display nothing", () => {
  assert.deepEqual(latestSessionTodoItems([]), []);
  assert.deepEqual(
    latestSessionTodoItems([
      { id: "u1", role: "user", text: "hi" },
      { id: "a1", role: "assistant", blocks: [{ type: "text", text: "hello" }] },
    ]),
    [],
  );
  // An explicit empty plan clears the older TODO list.
  assert.deepEqual(
    latestSessionTodoItems([
      {
        id: "a1",
        role: "assistant",
        blocks: [
          {
            type: "plan",
            entries: [{ content: "旧步骤", priority: "medium", status: "completed" }],
          },
        ],
      },
      {
        id: "a2",
        role: "assistant",
        blocks: [{ type: "plan", entries: [] }],
      },
    ]),
    [],
  );
});
