import test from "node:test";
import assert from "node:assert/strict";
import {
  conversationTodoKey,
  DEFAULT_TODO_COLLAPSED,
  loadConversationTodoCollapsed,
  loadTodoCollapsed,
  latestSessionTodoItems,
  saveConversationTodoCollapsed,
  saveTodoCollapsed,
  sessionTodoProgress,
  TODO_COLLAPSED_STORAGE_KEY,
} from "../src/lib/session-todo.ts";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values,
  };
}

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

test("session todo: lists start collapsed and expanded state is cached per conversation and scope", () => {
  const storage = memoryStorage();
  assert.equal(DEFAULT_TODO_COLLAPSED, true);
  assert.equal(loadConversationTodoCollapsed("conv-a", false, storage), true);

  // Expanding records an explicit false; untouched conversations stay collapsed.
  saveConversationTodoCollapsed("conv-a", false, false, storage);
  saveConversationTodoCollapsed("conv-b", false, false, storage);
  saveConversationTodoCollapsed("conv-a", false, true, storage);

  assert.equal(loadConversationTodoCollapsed("conv-a", false, storage), false);
  assert.equal(loadConversationTodoCollapsed("conv-b", false, storage), false);
  assert.equal(loadConversationTodoCollapsed("conv-a", true, storage), false);
  assert.equal(loadConversationTodoCollapsed("conv-c", false, storage), true);
  assert.deepEqual(loadTodoCollapsed(storage), {
    [conversationTodoKey("conv-a", false)]: false,
    [conversationTodoKey("conv-b", false)]: false,
    [conversationTodoKey("conv-a", true)]: false,
  });

  // Collapsing again removes only that conversation's expanded exception.
  saveConversationTodoCollapsed("conv-a", true, false, storage);
  assert.equal(loadConversationTodoCollapsed("conv-a", false, storage), true);
  assert.equal(loadConversationTodoCollapsed("conv-b", false, storage), false);
  assert.equal(loadConversationTodoCollapsed("conv-a", true, storage), false);

  // Clearing the last expanded entry removes the storage key entirely.
  saveConversationTodoCollapsed("conv-b", true, false, storage);
  saveConversationTodoCollapsed("conv-a", true, true, storage);
  assert.equal(storage.values.has(TODO_COLLAPSED_STORAGE_KEY), false);
  assert.equal(loadConversationTodoCollapsed("", true, storage), true);
  saveConversationTodoCollapsed("", true, false, storage);
});

test("session todo: malformed or unavailable collapsed-state storage falls back safely", () => {
  const corrupt = memoryStorage();
  corrupt.setItem(TODO_COLLAPSED_STORAGE_KEY, "{not json");
  assert.deepEqual(loadTodoCollapsed(corrupt), {});
  assert.equal(loadConversationTodoCollapsed("conv-a", false, corrupt), true);

  const odd = memoryStorage();
  odd.setItem(
    TODO_COLLAPSED_STORAGE_KEY,
    JSON.stringify({ "local:a": true, "local:b": false, "local:c": 1, "shared:a": true }),
  );
  assert.deepEqual(loadTodoCollapsed(odd), {
    "local:a": true,
    "local:b": false,
    "shared:a": true,
  });

  assert.deepEqual(loadTodoCollapsed(null), {});
  saveTodoCollapsed({ "local:a": false }, null);
  saveTodoCollapsed({}, null);
});
