import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { translate } from "../src/lib/i18n.ts";

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8");

test("plugin developer tab offers the AI workspace workflow and wires it to a prefilled draft", () => {
  const page = read("src/components/PluginSettingsPage.tsx");
  assert.match(page, /onStartPluginDevelopment\?: \(\) => Promise<ActionResult \| void>/);
  assert.match(page, /data-guide="plugin-dev-ai"/);
  assert.match(page, /t\("Let AI build a plugin"\)/);
  assert.match(page, /t\("Preparing plugin development workspace…"\)/);
  assert.match(page, /onClick=\{\(\) => void startPluginDevelopment\(\)\}/);

  const settings = read("src/components/AppSettingsModal.tsx");
  assert.match(settings, /onStartPluginDevelopment=\{onStartPluginDevelopment\}/);

  const app = read("src/App.tsx");
  assert.match(app, /api\.preparePluginDevelopment\(\)/);
  assert.match(app, /setSettingsOpen\(false\)/);
  assert.match(app, /result\.prompt \?\? null/);
  assert.match(app, /onStartPluginDevelopment=\{startPluginDevelopment\}/);
  assert.match(app, /preselectPrompt=\{preselectPrompt\}/);
  assert.match(app, /if \(initialDraft\) saveDraft\(key, initialDraft, "workspace"\)/);

  const modal = read("src/components/NewConversationModal.tsx");
  assert.match(modal, /preselectPrompt\?: string \| null/);
  assert.match(modal, /onPrepare: \(opts: CreateConversationOptions, initialDraft\?: string\) => void/);
  assert.match(modal, /preselectPrompt\?\.trim\(\) \? preselectPrompt : undefined/);
});

test("plugin development IPC is exposed through preload, bridge and main", () => {
  const preload = read("electron/preload.cjs");
  assert.match(preload, /preparePluginDevelopment: \(\) => ipcRenderer\.invoke\("plugin:prepareDevelopment"\)/);
  const bridge = read("src/lib/bridge.ts");
  assert.match(bridge, /preparePluginDevelopment\(\): Promise<ActionResult & \{/);
  assert.match(bridge, /preparePluginDevelopment: async \(\) => \(\{/);
  const main = read("electron/main.mjs");
  assert.match(main, /handle\("plugin:prepareDevelopment", \(\) => preparePluginDevWorkspace\(\{/);
  assert.match(main, /process\.resourcesPath, "plugin-kit", "acp-plugin-kit\.tar\.gz"/);
  assert.match(main, /plugin-kit", "acp-plugin-kit\.tar\.gz"/);
  assert.match(main, /process\.env\.APPIMAGE \|\| process\.execPath/);
  const builder = read("electron-builder.yml");
  assert.match(builder, /- from: plugin-kit\s+to: plugin-kit/);
  const checker = read("scripts/check-asar-imports.mjs");
  assert.match(checker, /plugin-kit\/acp-plugin-kit\.tar\.gz/);
});

test("plugin development UI strings have zh-CN translations", () => {
  assert.equal(translate("zh-CN", "Let AI build a plugin"), "让 AI 帮我做插件");
  assert.equal(
    translate("zh-CN", "Preparing plugin development workspace…"),
    "正在准备插件开发工作区…",
  );
  assert.equal(
    translate("zh-CN", "Demo mode: plugin development is unavailable"),
    "演示模式：无法准备插件开发工作区",
  );
  assert.match(
    translate("zh-CN", "Prepare a local workspace with the plugin kit, skill and CLI wrapper, then open a new conversation draft with a prompt you can edit before sending."),
    /插件工具包/,
  );
});
