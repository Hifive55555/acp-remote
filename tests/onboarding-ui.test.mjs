import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  harnessInstallElapsedSeconds,
  harnessInstallTitle,
} from "../src/lib/harness-install-progress.ts";
import { setLocale } from "../src/lib/i18n.ts";

const source = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

test("Harness install progress titles localize phase, label, host, and elapsed time", () => {
  setLocale("zh-CN");
  const base = {
    label: "DeepSeek Harness CLI",
    harnessId: "dsh",
    hostName: "本机 (localhost)",
  };
  assert.equal(
    harnessInstallTitle({ ...base, phase: "preparing" }),
    "正在 本机 (localhost) 上准备 Node.js 运行时…",
  );
  assert.equal(
    harnessInstallTitle({ ...base, phase: "installing" }),
    "正在 本机 (localhost) 上安装 DeepSeek Harness CLI…",
  );
  assert.equal(
    harnessInstallTitle({ ...base, phase: "verifying" }),
    "正在 本机 (localhost) 上验证 DeepSeek Harness CLI…",
  );
  assert.equal(
    harnessInstallElapsedSeconds("2026-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:01:05.000Z")),
    65,
  );
  assert.equal(harnessInstallElapsedSeconds(null), 0);
  setLocale("en");
});

test("New Conversation empty Harness state offers plugin market and refresh recovery", () => {
  const modal = source("src/components/NewConversationModal.tsx");
  assert.match(modal, /onOpenPluginMarket\?: \(\) => void/);
  assert.match(modal, /data-guide="open-plugin-market"/);
  assert.match(modal, /t\("Install Harness plugin"\)/);
  assert.match(modal, /api\.refreshHarnesses\(connection\.profileId\)/);
  assert.match(modal, /data-blocked-reason=\{createBlockedReason\}/);
  assert.match(modal, /data-guide="choose-directory"/);
  assert.match(modal, /data-guide="create"/);
  const empty = source("src/components/EmptyState.tsx");
  assert.match(empty, /onOpenPluginMarket\?: \(\) => void/);
  assert.match(empty, /t\("Open plugin market"\)/);
  const app = source("src/App.tsx");
  assert.match(app, /<EmptyState[\s\S]*?onOpenPluginMarket=\{\(\) => openSettings\("plugins"\)\}/);
  assert.match(app, /<NewConversationModal[\s\S]*?onOpenPluginMarket=\{\(\) => \{[\s\S]*?openSettings\("plugins"\)/);
});

test("Plugin market shows aria-busy progress and failure recovery while CLI dependencies install", () => {
  const page = source("src/components/PluginSettingsPage.tsx");
  assert.match(page, /aria-busy=\{harnessInstallActive \|\| undefined\}/);
  assert.match(page, /role="status" aria-live="polite"/);
  assert.match(page, /t\("Retry installation"\)/);
  assert.match(page, /t\("Installation log"\)/);
  assert.match(page, /api\.retryHarnessInstall\(entry\.pluginId\)/);
  assert.match(page, /data-plugin-market-state=/);
  assert.match(page, /data-installed-harnesses=/);
  const panel = source("src/components/PluginPanelView.tsx");
  assert.match(panel, /aria-busy=\{busyAction === action\.id \|\| undefined\}/);
  assert.match(panel, /data-guide-running=\{busyAction === action\.id \? "true" : undefined\}/);
});

test("Plugin settings decouple unrelated market actions from background Harness dependency installs", () => {
  const page = source("src/components/PluginSettingsPage.tsx");
  assert.doesNotMatch(page, /marketBusyId/);
  assert.doesNotMatch(page, /marketBusyId && !harnessInstallActive/);
  assert.match(page, /const pluginOperations = snapshot\.pluginOperations \?\? \[\]/);
  assert.match(page, /const isMarketBusy = \(pluginId: string\) =>/);
  assert.match(page, /data-plugin-operation=\{operation\.pluginId\}/);
  assert.match(page, /data-plugin-operation-status=\{operation\.status\}/);
  assert.match(page, /data-plugin-operation-phase=\{operation\.phase\}/);
  assert.match(page, /api\.dismissPluginOperation\?\.\(pluginId\)/);
  assert.match(page, /t\("Downloading plugin…"\)/);
  assert.doesNotMatch(page, /t\("Other plugin actions are temporarily paused until this installation finishes\."\)/);
  assert.match(
    page,
    /t\("npm is running in the background; other plugins can still be installed, updated, or removed\."\)/,
  );
  assert.match(page, /aria-busy=\{anyMarketOperationRunning \|\| batchUpdating \|\| undefined\}/);
  assert.doesNotMatch(page, /aria-busy=\{anyMarketOperationRunning \|\| batchUpdating \|\| harnessInstallActive/);
  assert.match(page, /disabled=\{!entry\.compatible \|\| batchUpdating \|\| busy \|\| marketLoading\}/);
  assert.match(page, /const sourceBadge = pluginSourceBadge\(plugin, market, locale\)/);
  assert.match(page, /data-source-kind=\{sourceBadge\.kind\}/);
});
