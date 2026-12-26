import assert from "node:assert/strict";
import test from "node:test";
import {
  addAttachments,
  attachmentIssue,
  commandsForHarness,
  commandSuggestions,
  completionAt,
  expandTemplate,
  pathSuggestions,
} from "../src/lib/composer.ts";

const atEnd = (text) => completionAt(text, text.length);

test("composer: slash completion preserves agent names, hints and native precedence", () => {
  const commands = [
    { name: "help", description: "Agent help" },
    { name: "$repo:review", description: "Review", input: { hint: "[path]" } },
  ];
  assert.deepEqual(atEnd(" /$repo:"), { kind: "command", start: 1, query: "$repo:" });
  assert.deepEqual(commandSuggestions(commands, "$rep", true), [
    { kind: "harness", name: "$repo:review", detail: "[path] · Review" },
  ]);
  assert.deepEqual(commandSuggestions(commands, "help", false).map((item) => item.kind),
    ["harness", "local"]);
  assert.deepEqual(commandSuggestions([], "", false).map((item) => item.name), ["help"]);
  assert.deepEqual(commandSuggestions([], "", true).map((item) => item.name), ["help", "attach"]);
  assert.deepEqual(commandSuggestions(commands, "tmp/test", true), []);
  assert.equal(atEnd("text /review"), null);
  assert.equal(atEnd("/review arg"), null);
});

test("composer: plugin commands are scoped to the harness and shown with their source", () => {
  const plugins = [
    {
      name: "Plugin One", enabled: true, status: "active",
      commands: [
        { name: "exact", description: "Exact", harnessId: "agent-1", harnessKind: "claude", prompt: "Exact {{args}}" },
        { name: "kind-only", description: "Kind", harnessKind: "claude" },
        { name: "global", description: "Global", prompt: "Global {{args}}" },
        { name: "claude-only", description: "Claude", harnessKind: "claude", hint: "[file]" },
      ],
    },
    {
      name: "Other Harness", enabled: true, status: "active",
      commands: [{ name: "codex-only", description: "Codex", harnessKind: "codex" }],
    },
    {
      name: "Disabled", enabled: false, status: "active",
      commands: [{ name: "disabled", description: "Disabled", prompt: "Disabled" }],
    },
    {
      name: "Failed", enabled: true, status: "failed",
      commands: [{ name: "failed", description: "Failed", prompt: "Failed" }],
    },
  ];
  const commands = commandsForHarness(plugins, { harnessId: "agent-1", harnessKind: "claude" });
  assert.deepEqual(commands.map(({ name, source }) => [name, source]), [
    ["exact", "Plugin One"],
    ["kind-only", "Plugin One"],
    ["claude-only", "Plugin One"],
    ["global", "Plugin One"],
  ]);
  assert.deepEqual(
    commandsForHarness(plugins, { harnessId: "agent-1", harnessKind: "codex" })
      .map(({ name }) => name),
    ["codex-only", "global"],
    "both harnessId and harnessKind must match when both are declared",
  );
  assert.equal(commands[0].prompt, "Exact {{args}}");

  const context = { plugins: commands, options: [], canConnect: false, canRename: false, canPreview: false };
  const suggestions = commandSuggestions([], "", true, context);
  assert.equal(suggestions.find((item) => item.name === "kind-only").kind, "harness");
  assert.equal(suggestions.find((item) => item.name === "kind-only").source, "Plugin One");
  assert.equal(suggestions.find((item) => item.name === "global").kind, "template");
  assert.equal(suggestions.find((item) => item.name === "global").insert, "Global {{args}}");

  const native = commandSuggestions([{ name: "exact", description: "Native" }], "exact", true, context);
  assert.deepEqual(native, [{ kind: "harness", name: "exact", detail: "Native" }]);
});

test("composer: local actions and config option aliases follow the session", () => {
  const option = (id, name, choices = [{ value: "x", name: "X" }]) => ({
    id, name, type: "select", currentValue: "x", choices,
  });
  const context = {
    plugins: [],
    options: [
      option("model", "Model"),
      option("reasoning_effort", "Reasoning effort"),
      option("permission_mode", "Permissions"),
      option("temperature", "Temperature"),
      option("empty", "Empty", []),
      option("effort", "Duplicate effort"),
    ],
    canConnect: true,
    canRename: true,
    canPreview: true,
  };
  const items = commandSuggestions([], "", true, context);
  const byName = Object.fromEntries(items.map((item) => [item.name, item]));
  assert.deepEqual(items.slice(0, 2).map((item) => item.name), ["connect", "help"]);
  assert.equal(byName.attach.kind, "local");
  assert.deepEqual(
    items.filter((item) => item.configIndex !== undefined).map(({ name, configIndex }) => [name, configIndex]),
    [["model", 0], ["effort", 1], ["permissions", 2], ["config:temperature", 3]],
  );
  assert.equal(byName.files.kind, "local");
  assert.equal(byName.rename.kind, "local");
  assert.equal(byName.plugins.kind, "local");
  assert.equal(byName.empty, undefined);

  const disconnected = commandSuggestions([], "", false, { ...context, canConnect: false, options: [] });
  assert.equal(disconnected.some((item) => item.name === "connect"), false);
  assert.equal(disconnected.some((item) => item.name === "model"), false);
});

test("composer: built-in templates expand into editable prompt text", () => {
  const context = { plugins: [], options: [], canConnect: false, canRename: false, canPreview: false };
  const suggestions = commandSuggestions([], "", true, context);
  const review = suggestions.find((item) => item.name === "review");
  assert.equal(review.kind, "template");
  assert.equal(review.source, "ACP Remote");
  assert.match(review.insert, /\{\{args\}\}/);

  assert.deepEqual(expandTemplate("请审查 {{args}}。", "src/a.ts"), {
    text: "请审查 src/a.ts。",
    caret: "请审查 src/a.ts".length,
  });
  assert.deepEqual(expandTemplate("请审查 {{args}}。", ""), {
    text: "请审查 。",
    caret: "请审查 ".length,
  });
  assert.deepEqual(expandTemplate("请总结本次会话。", "重点看测试"), {
    text: "请总结本次会话。\n重点看测试",
    caret: "请总结本次会话。\n重点看测试".length,
  });
  assert.deepEqual(expandTemplate("请总结本次会话。", ""), {
    text: "请总结本次会话。",
    caret: "请总结本次会话。".length,
  });
  // Replacement text must not be interpreted as a replacement pattern.
  assert.equal(expandTemplate("前缀 {{args}} 后缀", "$&").text, "前缀 $& 后缀");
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
