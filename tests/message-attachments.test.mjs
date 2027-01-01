import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readStoredAttachment,
  removeConversationAttachments,
  saveMessageAttachments,
} from "../electron/lib/message-attachments.mjs";
import {
  isImageAttachment,
  messageAttachmentsEqual,
  messageTextWithoutAttachmentLines,
} from "../src/lib/attachments.ts";

test("message attachments: stored copies keep metadata and preview kinds", (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-message-attachments-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const imageData = Buffer.from("image-bytes").toString("base64");
  const stored = saveMessageAttachments(root, "conv-1", [
    { name: "shot.png", mimeType: "image/png", data: imageData },
    { name: "notes.txt", mimeType: "text/plain", data: Buffer.from("hello").toString("base64") },
    { name: "paper.pdf", mimeType: "application/pdf", data: Buffer.from("%PDF-1.4").toString("base64") },
    { name: "voice.ogg", mimeType: "audio/ogg", data: Buffer.from("ogg").toString("base64") },
  ]);
  assert.equal(stored.length, 4);
  assert.deepEqual(
    stored.map((item) => [item.name, item.mimeType, item.size]),
    [
      ["shot.png", "image/png", 11],
      ["notes.txt", "text/plain", 5],
      ["paper.pdf", "application/pdf", 8],
      ["voice.ogg", "audio/ogg", 3],
    ],
  );

  const image = readStoredAttachment(root, "conv-1", stored[0]);
  assert.equal(image.kind, "image");
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.base64, imageData);
  assert.equal(image.path, "shot.png");

  const text = readStoredAttachment(root, "conv-1", stored[1]);
  assert.equal(text.kind, "text");
  assert.equal(text.text, "hello");

  const pdf = readStoredAttachment(root, "conv-1", stored[2]);
  assert.equal(pdf.kind, "pdf");
  assert.equal(Buffer.from(pdf.base64, "base64").toString("utf8"), "%PDF-1.4");

  const audio = readStoredAttachment(root, "conv-1", stored[3]);
  assert.equal(audio.kind, "audio");
  assert.equal(audio.mimeType, "audio/ogg");

  assert.throws(() => readStoredAttachment(root, "conv-1", { id: "../escape" }), /找不到附件/);
  assert.throws(
    () => readStoredAttachment(root, "conv-1", { id: "00000000-0000-0000-0000-000000000000" }),
    /附件文件不存在/,
  );
  removeConversationAttachments(root, "conv-1");
  assert.throws(() => readStoredAttachment(root, "conv-1", stored[0]), /附件文件不存在/);
});

test("message attachments: bubble text drops only the matching trailing attachment lines", () => {
  const attachments = [
    { id: "a1", name: "a.png", mimeType: "image/png", size: 10 },
    { id: "a2", name: "notes.txt", mimeType: "text/plain", size: 5 },
  ];
  assert.equal(
    messageTextWithoutAttachmentLines("看看这些\n📎 a.png\n📎 notes.txt", attachments),
    "看看这些",
  );
  assert.equal(messageTextWithoutAttachmentLines("📎 a.png\n📎 notes.txt", attachments), "");
  assert.equal(
    messageTextWithoutAttachmentLines("keep\n📎 a.png", attachments),
    "keep\n📎 a.png",
    "a partial suffix match leaves the original text intact",
  );
  assert.equal(messageTextWithoutAttachmentLines("plain", []), "plain");
  assert.equal(messageTextWithoutAttachmentLines(undefined, attachments), "");
});

test("message attachments: equality and image detection use metadata fields", () => {
  const left = [{ id: "a1", name: "a.png", mimeType: "image/png", size: 10 }];
  const same = [{ id: "a1", name: "a.png", mimeType: "image/png", size: 10 }];
  assert.equal(messageAttachmentsEqual(left, same), true);
  assert.equal(messageAttachmentsEqual(left, [{ ...same[0], size: 11 }]), false);
  assert.equal(messageAttachmentsEqual(left, undefined), false);
  assert.equal(messageAttachmentsEqual(undefined, undefined), true);
  assert.equal(isImageAttachment(left[0]), true);
  assert.equal(isImageAttachment({ ...left[0], mimeType: "text/plain" }), false);
});

test("message attachments: file chips keep their own height beside image thumbnails", () => {
  const css = readFileSync(
    fileURLToPath(new URL("../src/styles.css", import.meta.url)),
    "utf8",
  );
  const container = /\.message-attachments\s*\{([^}]*)\}/.exec(css);
  assert.ok(container, "missing .message-attachments rule");
  assert.match(container[1], /align-items:\s*flex-end/);
  const chip = /\.message-attachment-chip\s*\{([^}]*)\}/.exec(css);
  assert.ok(chip, "missing .message-attachment-chip rule");
  assert.match(chip[1], /align-self:\s*flex-end/);
  assert.match(chip[1], /min-height:\s*30px/);
});
