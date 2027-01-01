import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPromptBlocks,
  sanitizeUpdateForClient,
  supportsCompactionUpdates,
  usesDshAcpProfile,
} from "../host/host.mjs";

const caps = { image: true, audio: true, embeddedContext: true };
const data = Buffer.from("内容").toString("base64");
const note = { name: "笔记 #1.txt", data, mimeType: "text/plain" };
const image = { name: "image.png", data, mimeType: "image/png" };
const audio = { name: "audio.mp4", data, mimeType: "audio/mp4" };
const pdf = { name: "plan.pdf", data, mimeType: "application/pdf" };

test("ACP prompt preserves the command, attachment order and content, with no filesystem URIs", () => {
  const text = "/review arg";
  const blocks = buildPromptBlocks({ text, attachments: [note, image, audio, pdf] }, caps);
  assert.deepEqual(blocks.map((block) => block.type), ["text", "resource", "image", "audio", "resource"]);
  assert.equal(blocks[0].text, text);
  const { uri, ...details } = blocks[1].resource;
  assert.equal(new URL(uri).protocol, "acp-attachment:");
  assert.equal(decodeURIComponent(new URL(uri).pathname), "/" + note.name);
  assert.deepEqual(details, { mimeType: note.mimeType, text: "内容" });
  assert.deepEqual(blocks[2], { type: "image", mimeType: image.mimeType, data });
  assert.deepEqual(blocks[3], { type: "audio", mimeType: audio.mimeType, data });
  assert.equal(blocks[4].resource.blob, data);
  assert.equal(blocks[4].resource.mimeType, pdf.mimeType);
});

test("ACP attachment-only prompts use plain text fallback and require explicit binary capabilities", () => {
  assert.deepEqual(buildPromptBlocks({ attachments: [note] }), [
    { type: "text", text: "--- 附件：笔记 #1.txt ---\n内容\n--- 附件结束 ---" },
  ]);
  for (const file of [image, audio, pdf]) {
    for (const capabilities of [undefined, { image: 1, audio: "yes", embeddedContext: {} }]) {
      assert.throws(() => buildPromptBlocks({ attachments: [file] }, capabilities), { code: "EUNSUPPORTED" });
    }
  }
});

test("Host rejects malformed attachments, including invalid UTF-8 and non-canonical base64", () => {
  for (const bad of [
    { name: "../escape" }, { name: "dir\\escape" }, { name: ".." }, { name: "x\n" },
    { name: "x".repeat(256) }, { data: "" }, { data: "AQ" }, { data: "AQ== " }, { data: "AR==" },
    { data: "/w==" }, { data: "AA==" }, { mimeType: "image/svg+xml" }, { mimeType: "audio/unknown" },
  ]) {
    assert.throws(() => buildPromptBlocks({ attachments: [{ ...note, ...bad }] }, caps), { code: "EINVAL" });
  }
  for (const attachments of [null, {}, [null], [note, note, note, note, note], []]) {
    assert.throws(() => buildPromptBlocks({ text: "  ", attachments }, caps), { code: "EINVAL" });
  }
});

test("Host enforces aggregate decoded byte budgets, including base64 padding boundaries", () => {
  for (const [file, limit] of [[note, 256 * 1024], [image, 2 * 1024 * 1024]]) {
    const half = { ...file, data: Buffer.alloc(limit / 2, 65).toString("base64") };
    const larger = { ...file, data: Buffer.alloc(limit / 2 + 1, 65).toString("base64") };
    assert.equal(buildPromptBlocks({ attachments: [half, half] }, caps).length, 2);
    assert.throws(() => buildPromptBlocks({ attachments: [half, larger] }, caps), { code: "EINVAL" });
  }
});

test("Host recognizes DSH CLI ACP harnesses for the default-model overlay", () => {
  assert.equal(usesDshAcpProfile({ kind: "dsh", command: "dsh", args: ["--profile", "acp"] }), true);
  assert.equal(usesDshAcpProfile({ kind: "other", command: "/opt/bin/dsh", args: ["--profile=acp"] }), true);
  assert.equal(usesDshAcpProfile({ kind: "dsh", command: "node", args: ["--profile", "acp"], adapterPath: "/adapter.mjs" }), false);
  assert.equal(usesDshAcpProfile({ kind: "dsh", command: "dsh", args: ["--profile", "web"] }), false);
  assert.equal(usesDshAcpProfile({ kind: "other", command: "other-agent", args: ["--profile", "acp"] }), false);
});

test("Host bounds structured compaction metadata on session updates", () => {
  const update = sanitizeUpdateForClient({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "Compacted 2 history items (~99 tokens)." },
    messageId: "compaction:1",
    _meta: {
      "acp-remote.compaction": {
        status: "done",
        trigger: "manual",
        items: 2.9,
        tokens: -5,
        preTokens: 1200.7,
        postTokens: 280.2,
        durationMs: 950.9,
        summary: "x".repeat(60000),
        error: "e".repeat(5000),
        id: "a".repeat(300),
        unexpected: true,
      },
      other: "keep",
    },
  });
  const meta = update._meta["acp-remote.compaction"];
  assert.equal(meta.status, "done");
  assert.equal(meta.trigger, "manual");
  assert.equal(meta.items, 2);
  assert.equal("tokens" in meta, false);
  assert.equal(meta.preTokens, 1200);
  assert.equal(meta.postTokens, 280);
  assert.equal(meta.durationMs, 950);
  assert.ok(meta.summary.length <= 50000);
  assert.ok(meta.summary.length < 60000, "compaction summary is bounded");
  assert.ok(meta.error.length <= 4000);
  assert.equal(meta.id.length, 200);
  assert.equal("unexpected" in meta, false);
  assert.equal(update._meta.other, "keep");
  assert.equal(update.content.text, "Compacted 2 history items (~99 tokens).");
});

test("Host detects client compaction capability and bounds standard compaction updates", () => {
  assert.equal(supportsCompactionUpdates(undefined), false);
  assert.equal(supportsCompactionUpdates({ session: {} }), false);
  assert.equal(supportsCompactionUpdates({ session: { compaction: null } }), false);
  assert.equal(supportsCompactionUpdates({ session: { compaction: [] } }), false);
  assert.equal(supportsCompactionUpdates({ session: { compaction: {} } }), true);

  const update = sanitizeUpdateForClient({
    sessionUpdate: "compaction_update",
    compactionId: "c".repeat(250),
    status: "completed",
    summary: [
      { type: "text", text: "s".repeat(60000) },
      { type: "image", mimeType: "image/png", data: "abc" },
    ],
    error: "e".repeat(5000),
  });
  assert.equal(update.compactionId.length, 200);
  assert.equal(update.summary.length, 1);
  assert.ok(update.summary[0].text.length <= 50000);
  assert.ok(update.error.length <= 4000);

  const chunk = sanitizeUpdateForClient({
    sessionUpdate: "compaction_summary_chunk",
    compactionId: "cmp-1",
    content: { type: "text", text: "x".repeat(60000) },
  });
  assert.ok(chunk.content.text.length <= 50000);

  const arrayChunk = sanitizeUpdateForClient({
    sessionUpdate: "compaction_summary_chunk",
    compactionId: "cmp-1",
    content: [
      { type: "text", text: "y".repeat(60000) },
      { type: "image", mimeType: "image/png", data: "abc" },
    ],
  });
  assert.equal(arrayChunk.content.length, 1);
  assert.ok(arrayChunk.content[0].text.length <= 50000);
});
