import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MAX_QUEUED_PROMPT_ATTACHMENT_BYTES,
  MAX_QUEUED_PROMPT_ATTACHMENTS,
  appendQueuedPrompt,
  appendWithdrawnPrompt,
  combineQueuedPrompts,
  createQueuedPrompt,
  queuedPromptPreview,
  takeQueuedPromptBatch,
  withdrawQueuedPrompt,
} from "../src/lib/message-queue.ts";
import { setLocale, t } from "../src/lib/i18n.ts";

const source = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("message queue: append, withdraw and restore preserve order and attachments", () => {
  const first = createQueuedPrompt("first", [
    { name: "a.txt", mimeType: "text/plain", data: "YQ==", size: 1 },
  ], "q1");
  const second = createQueuedPrompt("second", undefined, "q2");

  let queue = appendQueuedPrompt([], first);
  queue = appendQueuedPrompt(queue, second);
  assert.deepEqual(queue.map((item) => item.id), ["q1", "q2"]);

  const withdrawn = withdrawQueuedPrompt(queue, "q1");
  assert.equal(withdrawn.item?.text, "first");
  assert.equal(withdrawn.item?.attachments?.[0].size, 1);
  assert.deepEqual(withdrawn.queue.map((item) => item.id), ["q2"]);
  assert.equal(withdrawQueuedPrompt(withdrawn.queue, "missing").item, null);

  // The caller's arrays are never mutated.
  assert.deepEqual(queue.map((item) => item.id), ["q1", "q2"]);
});

test("message queue: withdrawn text appends to the end of an existing draft", () => {
  assert.equal(appendWithdrawnPrompt("", "queued"), "queued");
  assert.equal(appendWithdrawnPrompt("draft", "queued"), "draft\nqueued");
  assert.equal(appendWithdrawnPrompt("draft\n", "queued"), "draft\nqueued");
  assert.equal(appendWithdrawnPrompt("draft", " queued"), "draft queued");
  assert.equal(appendWithdrawnPrompt("draft", ""), "draft");
});

test("message queue: multiple queued texts are sent together with their attachments", () => {
  const queue = [
    createQueuedPrompt("  first message  ", [
      { name: "a.png", mimeType: "image/png", data: "AQID", size: 3 },
    ]),
    createQueuedPrompt("", undefined),
    createQueuedPrompt("second message", [
      { name: "b.txt", mimeType: "text/plain", data: "aGk=", size: 2 },
    ]),
  ];
  const combined = combineQueuedPrompts(queue);
  assert.equal(combined.text, "first message\n\nsecond message");
  assert.deepEqual(combined.attachments, [
    { name: "a.png", mimeType: "image/png", data: "AQID" },
    { name: "b.txt", mimeType: "text/plain", data: "aGk=" },
  ]);
});

test("message queue: batches respect per-message attachment limits", () => {
  const attachment = (index, size = 1) => ({
    name: `file-${index}.txt`,
    mimeType: "text/plain",
    data: "YQ==",
    size,
  });
  const four = createQueuedPrompt("first");
  four.attachments = [0, 1, 2, 3].map((index) => attachment(index));
  const fifth = createQueuedPrompt("second");
  fifth.attachments = [attachment(4)];
  const split = takeQueuedPromptBatch([four, fifth]);
  assert.deepEqual(split.batch.map((item) => item.id), [four.id]);
  assert.deepEqual(split.rest.map((item) => item.id), [fifth.id]);
  assert.equal(MAX_QUEUED_PROMPT_ATTACHMENTS, 4);

  const large = createQueuedPrompt("large");
  large.attachments = [
    {
      name: "large.bin",
      mimeType: "image/png",
      data: "AAAA",
      size: MAX_QUEUED_PROMPT_ATTACHMENT_BYTES,
    },
  ];
  const next = createQueuedPrompt("next");
  next.attachments = [attachment(5)];
  const splitByBytes = takeQueuedPromptBatch([large, next]);
  assert.equal(splitByBytes.batch.length, 1);
  assert.equal(splitByBytes.rest.length, 1);

  const texts = [createQueuedPrompt("a"), createQueuedPrompt("b")];
  assert.equal(takeQueuedPromptBatch(texts).batch.length, 2);
});

test("message queue: preview falls back to attachment names and localizes controls", () => {
  assert.equal(queuedPromptPreview(createQueuedPrompt("  line one \n line two ")), "line one line two");
  assert.equal(
    queuedPromptPreview(createQueuedPrompt("", [
      { name: "photo.png", mimeType: "image/png", data: "AQID" },
    ])),
    "photo.png",
  );
  setLocale("zh-CN");
  assert.equal(t("Queued ({count})", { count: 2 }), "排队中（2）");
  assert.equal(t("Withdraw"), "撤回");
  assert.equal(t("Withdraw to input"), "撤回到输入框");
  assert.equal(t("Withdraw queued message"), "撤回排队消息");
  setLocale("en");
});

test("message queue: composer switches between stop and send and App flushes when idle", () => {
  const composer = source("src/components/Composer.tsx");
  assert.match(composer, /running && !hasInput/);
  assert.match(composer, /composer-queue-withdraw/);
  assert.match(composer, /appendWithdrawnPrompt/);
  assert.match(composer, /t\("Queued \(\{count\}\)", \{ count: queued\.length \}\)/);
  const app = source("src/App.tsx");
  assert.match(app, /conversation\.status === "running"/);
  assert.match(app, /conversation\.status !== "idle"/);
  assert.match(app, /flushQueuedPrompts/);
  assert.match(app, /combineQueuedPrompts/);
});
