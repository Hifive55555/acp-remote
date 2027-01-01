import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addAttachments,
  attachmentIssue,
  clearComposerAttachments,
  commandSuggestions,
  composerAttachmentCacheKey,
  loadComposerAttachments,
  saveComposerAttachments,
  completionAt,
  nativeCommands,
  pathSuggestions,
} from "../src/lib/composer.ts";
import {
  compressImageWithCodec,
  imageAttachmentName,
  MAX_COMPRESSED_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  scaledImageDimensions,
} from "../src/lib/image-compression.ts";
import { setLocale } from "../src/lib/i18n.ts";

// These assertions cover the original Chinese UI copy.
setLocale("zh-CN");

const atEnd = (text) => completionAt(text, text.length);

test("composer: slash completion preserves agent names, hints and native precedence", () => {
  const commands = [
    { name: "help", description: "Agent help" },
    { name: "$repo:review", description: "Review", input: { hint: "[path]" } },
  ];
  assert.deepEqual(atEnd(" /$repo:"), { kind: "command", start: 1, query: "$repo:" });
  assert.deepEqual(commandSuggestions(commands, "$rep"), [
    { kind: "harness", name: "$repo:review", detail: "[path] · Review" },
  ]);
  assert.deepEqual(commandSuggestions(commands, "help").map((item) => item.kind), ["harness"]);
  assert.deepEqual(commandSuggestions([], ""), []);
  assert.deepEqual(commandSuggestions(commands, "tmp/test"), []);
  assert.equal(atEnd("text /review"), null);
  assert.equal(atEnd("/review arg"), null);
});

test("native commands follow the connected adapter and explicit updates always replace hints", () => {
  const codex = { hostSessionActive: true, agentInfo: { name: "@agentclientprotocol/codex-acp", version: "2.17.0" } };
  const claude = { hostSessionActive: true, agentInfo: { name: "@agentclientprotocol/claude-agent-acp", version: "0.119.2" } };
  for (const agent of [claude, codex]) {
    const names = nativeCommands(agent).map(({ name }) => name);
    assert.ok(names.includes("compact") && names.includes("goal"));
    assert.deepEqual(nativeCommands({ ...agent, hostSessionActive: false }), []);
    assert.deepEqual(nativeCommands({ ...agent, availableCommands: [] }), []);
    const live = [{ name: "project:command", description: "From session" }];
    assert.deepEqual(nativeCommands({ ...agent, availableCommands: live }), live);
  }
  assert.equal(commandSuggestions(nativeCommands(codex), "review").length, 3);
  assert.equal(commandSuggestions(nativeCommands(claude), "review").length, 0);
  assert.deepEqual(nativeCommands({ ...codex, agentInfo: { ...codex.agentInfo, version: "unknown" } }), []);
  assert.deepEqual(nativeCommands({ hostSessionActive: true, agentInfo: { name: "deepseek-harness-acp" } }), []);
});

test("composer: path completions use the current mention and quote paths with spaces", () => {
  assert.deepEqual(atEnd("看 @a @src/co"), { kind: "path", start: 5, directory: "src", query: "co" });
  assert.deepEqual(completionAt("看 @src/ 其他", 7), { kind: "path", start: 2, directory: "src", query: "" });
  const [folder] = pathSuggestions([{ type: "directory", name: "My docs", path: "My docs" }], "my");
  assert.equal(folder.insert, '@"My docs/');
  assert.deepEqual(atEnd(folder.insert), { kind: "path", start: 0, directory: "My docs", query: "" });
  const [file] = pathSuggestions([{ type: "file", name: "设计 #1.md", path: "My docs/设计 #1.md" }], "设");
  assert.equal(file.insert, '@"My docs/设计 #1.md"');
  assert.equal(atEnd(file.insert), null);
  for (const bad of ["email@host", "@/etc/", "@../", "@a/../b", "@C:/", "@a\\b", "@a//", "@abc "]) {
    assert.equal(atEnd(bad), null, bad);
  }
});

test("composer: file mentions match anywhere in the name, not only the prefix", () => {
  const entries = [
    { type: "file", name: "app.test.ts", path: "app.test.ts" },
    { type: "file", name: "README.md", path: "README.md" },
    { type: "file", name: "my-test-utils.ts", path: "my-test-utils.ts" },
    { type: "directory", name: "testing", path: "testing" },
    { type: "file", name: "CONTEST.md", path: "CONTEST.md" },
  ];
  assert.deepEqual(
    pathSuggestions(entries, "test").map((item) => item.name),
    ["app.test.ts", "my-test-utils.ts", "testing", "CONTEST.md"],
  );
  assert.deepEqual(
    pathSuggestions(entries, "README").map((item) => item.name),
    ["README.md"],
  );
  assert.deepEqual(pathSuggestions(entries, "missing"), []);
});

test("composer: encode selected UTF-8 text and supported media as raw base64", async () => {
  const text = new File(["你好"], "代码.ts", { type: "application/typescript" });
  const png = new File([Uint8Array.of(0, 128, 255)], "image.png");
  const selected = await addAttachments([], [text], { attachments: true });
  assert.deepEqual(selected, [{ name: "代码.ts", mimeType: "text/plain", data: "5L2g5aW9", size: 6 }]);
  const combined = await addAttachments(selected, [png], { image: true });
  assert.equal(combined[1].mimeType, "image/png");
  assert.equal(combined[1].data, "AID/");
  assert.equal(selected.length, 1);
  assert.match(attachmentIssue(combined, {}), /图片/);
  assert.equal(attachmentIssue(combined, undefined), null);
});

test("composer: validate capability, encoding, names, count and total bytes before send", async () => {
  const text = new File(["abc"], "a.txt");
  await assert.rejects(addAttachments([], [text], { attachments: false }), /Host/);
  await assert.rejects(addAttachments([], [new File(["x"], "a.pdf")], {}), /PDF/);
  await assert.rejects(addAttachments([], [new File(["x"], "a.mp3")], {}), /音频/);
  await assert.rejects(addAttachments([], [new File(["x"], "../a")], {}), /文件名/);
  await assert.rejects(addAttachments([], [new File([], "empty")], {}), /空文件/);
  await assert.rejects(addAttachments([], [new File([Uint8Array.of(255)], "a.bin")], {}), /UTF-8/);
  await assert.rejects(addAttachments([], [new File(["\0"], "a.bin")], {}), /UTF-8/);
  await assert.rejects(addAttachments([], Array(5).fill(text), {}), /4 个/);
  const large = new File([new Uint8Array(256 * 1024)], "a.txt");
  await assert.rejects(addAttachments([], [large, text], {}), /256 KiB/);
  const image = new File([new Uint8Array(2 * 1024 * 1024)], "a.png");
  await assert.rejects(addAttachments([], [image, text], { image: true }), /2 MiB/);
});

test("composer: pending attachments are cached per conversation and scope", () => {
  const image = { name: "shot.png", mimeType: "image/png", data: "AQID", size: 3 };
  const note = { name: "notes.txt", mimeType: "text/plain", data: "aGk=", size: 2 };
  clearComposerAttachments("cache-conv-a");
  clearComposerAttachments("cache-conv-b");
  clearComposerAttachments("cache-conv-a", true);

  assert.deepEqual(loadComposerAttachments("cache-conv-a"), []);
  saveComposerAttachments("cache-conv-a", false, [image]);
  saveComposerAttachments("cache-conv-b", false, [note]);
  saveComposerAttachments("cache-conv-a", true, [note]);

  assert.equal(composerAttachmentCacheKey("cache-conv-a"), "local:cache-conv-a");
  assert.equal(composerAttachmentCacheKey("cache-conv-a", true), "shared:cache-conv-a");
  assert.deepEqual(loadComposerAttachments("cache-conv-a"), [image]);
  assert.deepEqual(loadComposerAttachments("cache-conv-b"), [note]);
  assert.deepEqual(loadComposerAttachments("cache-conv-a", true), [note]);

  // Callers get a copy of the cached list, so edits cannot mutate the cache.
  loadComposerAttachments("cache-conv-a").push(note);
  assert.deepEqual(loadComposerAttachments("cache-conv-a"), [image]);

  saveComposerAttachments("cache-conv-a", false, []);
  assert.deepEqual(loadComposerAttachments("cache-conv-a"), []);
  assert.deepEqual(loadComposerAttachments("cache-conv-b"), [note]);
  clearComposerAttachments("cache-conv-b");
  assert.deepEqual(loadComposerAttachments("cache-conv-b"), []);
  clearComposerAttachments("cache-conv-a", true);
  assert.deepEqual(loadComposerAttachments("cache-conv-a", true), []);
});

test("image compression: dimensions scale down to the longest-edge limit", () => {
  assert.deepEqual(scaledImageDimensions(4000, 3000), { width: MAX_IMAGE_DIMENSION, height: 768 });
  assert.deepEqual(scaledImageDimensions(1000, 800), { width: 1000, height: 800 });
  assert.deepEqual(scaledImageDimensions(100, 4000), { width: 26, height: MAX_IMAGE_DIMENSION });
  assert.equal(imageAttachmentName("photo.png", "image/webp"), "photo.webp");
  assert.equal(imageAttachmentName("photo.jpeg", "image/jpeg"), "photo.jpg");
  assert.equal(imageAttachmentName("no-extension", "image/webp"), "no-extension.webp");
  assert.equal(imageAttachmentName("x".repeat(255) + ".png", "image/webp").length, 255);
});

test("image compression: encode lowers quality and scales until under the byte cap", async () => {
  const encodedSizes = [];
  const fakeCodec = {
    async decode() {
      return { width: 4000, height: 3000, source: {} };
    },
    async encode(_image, width, height, mimeType, quality) {
      assert.ok(Math.max(width, height) <= MAX_IMAGE_DIMENSION);
      encodedSizes.push(Math.round(width * height * quality * 3));
      const bytes = new Uint8Array(encodedSizes.at(-1));
      return { bytes, mimeType };
    },
  };
  const result = await compressImageWithCodec(
    new Uint8Array(3 * 1024 * 1024),
    "image/png",
    MAX_COMPRESSED_IMAGE_BYTES,
    fakeCodec,
  );
  assert.equal(result.mimeType, "image/webp");
  assert.ok(result.bytes.length <= MAX_COMPRESSED_IMAGE_BYTES);
  assert.ok(encodedSizes.length > 1);
});

test("composer: uploaded images are compressed before attachment validation", async () => {
  const previousDocument = globalThis.document;
  const previousCreateImageBitmap = globalThis.createImageBitmap;
  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return { fillStyle: "", fillRect() {}, drawImage() {} };
    },
    toBlob(callback, mimeType, quality) {
      const bytes = new Uint8Array(Math.round((this.width * this.height * quality) / 100));
      callback(new Blob([bytes], { type: mimeType }));
    },
  };
  globalThis.document = { createElement: () => canvas };
  globalThis.createImageBitmap = async () => ({ width: 4000, height: 3000, close() {} });
  try {
    const file = new File([new Uint8Array(3 * 1024 * 1024)], "photo.png", { type: "image/png" });
    const [attachment] = await addAttachments([], [file], { image: true });
    assert.equal(attachment.name, "photo.webp");
    assert.equal(attachment.mimeType, "image/webp");
    assert.ok(attachment.size > 0 && attachment.size <= MAX_COMPRESSED_IMAGE_BYTES);
    assert.equal(Buffer.from(attachment.data, "base64").length, attachment.size);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = previousCreateImageBitmap;
  }
});

test("composer: model refresh lives in the search row and only auto-runs on model errors", () => {
  const composer = readFileSync(
    new URL("../src/components/Composer.tsx", import.meta.url),
    "utf8",
  );
  const dropdown = readFileSync(
    new URL("../src/components/Dropdown.tsx", import.meta.url),
    "utf8",
  );
  assert.match(composer, /isModelUnsupportedError\(/);
  assert.match(composer, /searchAction=\{[\s\S]*?t\("Refresh model list"\)/);
  assert.match(composer, /autoRefreshErrorRef/);
  assert.doesNotMatch(composer, /onBeforeOpen/);
  assert.doesNotMatch(composer, /composer-refresh-models/);
  assert.match(dropdown, /searchAction\?:/);
  assert.match(dropdown, /className="icon-btn dropdown-search-action"/);
  assert.doesNotMatch(dropdown, /onBeforeOpen/);
});

test("composer: continue button is only shown for an empty draft", () => {
  const composer = readFileSync(
    new URL("../src/components/Composer.tsx", import.meta.url),
    "utf8",
  );
  assert.match(composer, /const hasInput = Boolean\(draft\.trim\(\) \|\| files\.length\);/);
  assert.match(composer, /const showContinue = canContinue && !hasInput;/);
  assert.doesNotMatch(composer, /const showContinue = canContinue && files\.length === 0;/);
  assert.match(
    composer,
    /if \(event\.key === "Enter" && !event\.shiftKey\) \{[\s\S]*?if \(showContinue\) void resume\(\);[\s\S]*?else void submit\(\);/,
  );
});
