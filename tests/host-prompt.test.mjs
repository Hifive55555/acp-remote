import test from "node:test";
import assert from "node:assert/strict";
import { buildPromptBlocks, usesDshAcpProfile } from "../host/host.mjs";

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
