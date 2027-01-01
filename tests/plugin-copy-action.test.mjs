import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { translate } from "../src/lib/i18n.ts";

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8");

test("PluginPanelView handles copyText with the clipboard bridge before calling plugin APIs", () => {
  const source = read("src/components/PluginPanelView.tsx");
  const actionBody = source.slice(
    source.indexOf("const runPanelAction = useCallback"),
    source.indexOf("const runListAction = useCallback"),
  );
  assert.ok(actionBody.length > 0, "runPanelAction exists");
  assert.match(
    actionBody.slice(0, actionBody.indexOf(") => {")),
    /copyText\?: string/,
    "runPanelAction accepts an optional copyText argument",
  );

  const copyIndex = actionBody.indexOf("if (copyText !== undefined)");
  const settingsCallIndex = actionBody.indexOf("api.pluginSettingsAction");
  const panelCallIndex = actionBody.indexOf("api.pluginPanelAction");
  assert.ok(copyIndex >= 0, "runPanelAction handles copyText");
  assert.ok(settingsCallIndex >= 0 && panelCallIndex >= 0, "plugin API calls remain present");
  assert.ok(
    copyIndex < settingsCallIndex && copyIndex < panelCallIndex,
    "copyText is handled before calling the plugin settings or panel API",
  );

  const branchEnd = actionBody.indexOf("const actionInput = inputRef.current", copyIndex);
  assert.ok(branchEnd > copyIndex, "the copyText branch ends before the plugin API path");
  const copyBranch = actionBody.slice(copyIndex, branchEnd);
  assert.match(copyBranch, /api\.writeClipboard\(copyText\)/, "copyText writes via the bridge");
  assert.doesNotMatch(
    copyBranch,
    /pluginSettingsAction|pluginPanelAction/,
    "copyText never calls the plugin APIs",
  );
  assert.match(
    copyBranch,
    /setSuccessMessage\(t\("Copied"\)\)/,
    "copy success shows the localized Copied feedback",
  );
  assert.match(
    copyBranch,
    /setError\(result\.error \|\| t\("Copy failed"\)\)/,
    "copy failure shows the localized error",
  );
  assert.match(copyBranch, /catch \(err\)/, "clipboard exceptions are caught");
  assert.doesNotMatch(copyBranch, /setBusyAction/, "copying does not set busy action state");
});

test("PluginPanelView top-level and list actions forward copyText", () => {
  const source = read("src/components/PluginPanelView.tsx");
  const actionsStart = source.indexOf("view?.actions?.length");
  const controlsStart = source.indexOf("view?.controls?.length");
  assert.ok(actionsStart >= 0 && controlsStart > actionsStart);
  const actionsBlock = source.slice(actionsStart, controlsStart);
  assert.match(
    actionsBlock,
    /runPanelAction\(\s*action\.id,\s*action\.values \|\| \{\},\s*action\.openPanel,\s*action\.openUrl,\s*action\.copyText,\s*action\.openSettings,?\s*\)/,
    "top-level action passes action.copyText before action.openSettings",
  );
  assert.match(
    source,
    /runPanelAction\(action\.id, action\.values \|\| \{\}, undefined, undefined, action\.copyText\)/,
    "list actions forward copyText when they are not directory pickers",
  );
  assert.match(
    source,
    /runPanelAction\(\s*actionId,\s*itemAction\.values \|\| \{\},\s*undefined,\s*undefined,\s*itemAction\.copyText,?\s*\)/,
    "clickable list rows forward copyText",
  );
});

test("copyText types and clipboard IPC are wired through Electron and the bridge", () => {
  const types = read("src/lib/types.ts");
  const panelViewStart = types.indexOf("export type PluginPanelView =");
  const nextTypeStart = types.indexOf("export type PluginConversationFormOption");
  assert.ok(panelViewStart >= 0 && nextTypeStart > panelViewStart);
  const panelView = types.slice(panelViewStart, nextTypeStart);
  assert.match(
    panelView,
    /\/\*\* Copy this text to the system clipboard instead of calling the plugin\. \*\/\s*copyText\?: string;/,
    "PluginPanelView actions declare copyText",
  );

  const bridge = read("src/lib/bridge.ts");
  assert.match(
    bridge,
    /writeClipboard\(text: string\): Promise<ActionResult>;/,
    "AcpRemoteBridge declares writeClipboard",
  );
  assert.match(
    bridge,
    /writeClipboard: async \(\) => \(\{ ok: true \}\)/,
    "the demo bridge implements writeClipboard",
  );

  const preload = read("electron/preload.cjs");
  assert.match(
    preload,
    /writeClipboard: \(text\) => ipcRenderer\.invoke\("app:writeClipboard", text\)/,
    "preload exposes writeClipboard",
  );

  const main = read("electron/main.mjs");
  const openExternalIndex = main.indexOf('handle("app:openExternal"');
  const clipboardIndex = main.indexOf('handle("app:writeClipboard"');
  assert.ok(openExternalIndex >= 0 && clipboardIndex > openExternalIndex);
  const nextHandleIndex = main.indexOf("\n  handle(", clipboardIndex + 10);
  const handlerBlock = main.slice(clipboardIndex, nextHandleIndex > 0 ? nextHandleIndex : undefined);
  assert.match(handlerBlock, /typeof text !== "string"/, "main rejects non-string clipboard text");
  assert.match(handlerBlock, /text\.length > 4096/, "main rejects oversized clipboard text");
  assert.match(handlerBlock, /clipboard\.writeText\(text\)/, "main writes through Electron clipboard");
  assert.match(handlerBlock, /return \{ ok: true \}/, "main returns an ActionResult");
});

test("clipboard action feedback has zh-CN translations", () => {
  assert.equal(translate("zh-CN", "Copied"), "已复制");
  assert.equal(translate("zh-CN", "Copy failed"), "复制失败");
});
