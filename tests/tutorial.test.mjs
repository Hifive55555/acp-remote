import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeTutorial, offerIntro, startTutorial, useTutorialRun } from "../src/features/tutorial/store.ts";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

function Run() {
  return useTutorialRun();
}

const active = () => renderToString(createElement(Run));
const fresh = {
  profiles: [{ id: "localhost", mode: "local" }],
  conversations: [], sharedConversations: [], peers: [],
};

test("first launch opens the introduction once and the library stays replayable", () => {
  const values = new Map();
  globalThis.window = { localStorage: {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
  }};
  offerIntro(fresh);
  assert.equal(active(), "harness");
  closeTutorial();
  offerIntro(fresh);
  assert.equal(active(), "");
  startTutorial();
  assert.equal(active(), "library");
  for (const topic of ["intro", "servers", "conversation", "plugins"]) {
    startTutorial(topic);
    assert.equal(active(), topic);
  }
  closeTutorial();
  for (const field of Object.keys(fresh)) {
    values.clear();
    offerIntro({ ...fresh, [field]: [{ id: "saved" }] });
    assert.equal(active(), "");
    offerIntro(fresh);
    assert.equal(active(), "");
  }
  delete globalThis.window;
});

test("tutorial: feature stays off the real app runtime surface", () => {
  const featureDir = fileURLToPath(new URL("../src/features/tutorial/", import.meta.url));
  const repoRoot = resolve(featureDir, "../../..");
  const files = [];
  const collect = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
    }
  };
  collect(featureDir);

  const forbidden = [];
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    if (!file.endsWith("store.ts") && content.includes("acpRemote")) {
      forbidden.push(`${relative(repoRoot, file)} touches the desktop bridge`);
    }
    for (const match of content.matchAll(/(?:from\s+|import\s*\()\s*["']([^"']+)["']/g)) {
      const specifier = match[1];
      if (!specifier.startsWith(".")) continue;
      const target = relative(repoRoot, resolve(dirname(file), specifier))
        .replaceAll("\\", "/")
        .replace(/\.(ts|tsx|css)$/, "");
      if (
        target === "src/App" ||
        target === "src/Root" ||
        target === "src/lib/bridge" ||
        target.startsWith("electron/") ||
        (target.startsWith("src/components/") && target !== "src/components/ui")
      ) {
        forbidden.push(`${relative(repoRoot, file)} depends on ${target}`);
      }
    }
  }
  assert.deepEqual(forbidden, []);
});

test("Harness tutorial opens the market before installing and includes credential setup", () => {
  const source = readFileSync(fileURLToPath(new URL("../src/features/tutorial/guides.ts", import.meta.url)), "utf8");
  const harness = source.slice(source.indexOf("    harness:"), source.indexOf("    servers:"));
  const selectors = [
    '[data-guide=empty-workspace]',
    '[data-guide=settings]',
    '[data-guide=plugins]',
    '[data-guide=market-harness]',
    '[data-guide=harness-choice]',
    '[data-guide=harness-settings]',
    '[data-guide=credential-save], [data-guide=profile-save]',
  ];
  let previous = -1;
  for (const selector of selectors) {
    const next = harness.indexOf(selector);
    assert.ok(next > previous, `Harness tutorial keeps ${selector} in order`);
    previous = next;
  }
  assert.match(harness, /action: t\("Show Harness plugins"\)/);
  assert.match(harness, /actionKind: "waitForInstall"/);
  assert.match(harness, /selector: "\[data-guide=credential-save\], \[data-guide=profile-save\]"[\s\S]*?actionKind: "waitForCredential"[\s\S]*?optional: true/);
  assert.match(harness, /actionKind: "waitForHealth"/);
  assert.match(harness, /selector: "\[data-guide=profile-status\]"/);
});

import {
  completeTutorial,
  getTutorialStartIndex,
  loadTutorialProgress,
  resumeTutorial,
  saveTutorialProgress,
  skipTutorial,
} from "../src/features/tutorial/store.ts";
import {
  nextTutorialPosition,
  resolveTutorialBlocker,
  tutorialFallbackSelector,
} from "../src/features/tutorial/logic.ts";
import { zhCN } from "../src/lib/i18n/zh-CN/index.ts";
import { setLocale } from "../src/lib/i18n.ts";

test("tutorial: final actionable steps complete instead of getting stuck", () => {
  setLocale("zh-CN");
  assert.equal(nextTutorialPosition(4, 3), "complete");
  assert.equal(nextTutorialPosition(4, 2), 3);
  assert.equal(nextTutorialPosition(18, 17), "complete");
  assert.equal(nextTutorialPosition(0, 0), "complete");
  const source = readFileSync(
    fileURLToPath(new URL("../src/features/tutorial/guides.ts", import.meta.url)),
    "utf8",
  );
  const intro = source.slice(source.indexOf("intro:"), source.indexOf("harness:"));
  const harness = source.slice(source.indexOf("harness:"), source.indexOf("servers:"));
  assert.match(intro, /selector: "\[data-guide=settings\]"[\s\S]*?action: t\("Open settings"\),\s*\},\s*\],\s*\},/);
  assert.match(harness, /selector: "\[data-guide=send\]"[\s\S]*?action: t\("Send Hello"\)/);
});

test("tutorial: blockers report the real reason and progress states", () => {
  assert.equal(
    resolveTutorialBlocker({
      selector: "[data-guide=create]",
      disabled: true,
      blockedReason: "workspace",
    }),
    "workspace",
  );
  assert.equal(
    resolveTutorialBlocker({
      selector: "[data-guide=create]",
      disabled: true,
      blockedReason: "harness",
    }),
    "harness",
  );
  assert.equal(
    resolveTutorialBlocker({
      selector: "[data-guide=health]",
      actionKind: "waitForHealth",
      disabled: true,
      ariaBusy: true,
    }),
    "health",
  );
  assert.equal(
    resolveTutorialBlocker({
      selector: "[data-guide=health]",
      actionKind: "waitForHealth",
      disabled: true,
      spinning: true,
    }),
    "health",
  );
  assert.equal(
    resolveTutorialBlocker({
      selector: "[data-guide=create]",
      disabled: false,
      blockedReason: "workspace",
    }),
    null,
  );
  assert.equal(
    resolveTutorialBlocker({
      selector: "[data-guide=send]",
      disabled: true,
    }),
    "busy",
  );
});

test("tutorial: fallback anchors recover closed dialogs, tabs, and narrow sidebars", () => {
  assert.equal(tutorialFallbackSelector("[data-guide=create]"), "[data-guide=new]");
  assert.equal(tutorialFallbackSelector("[data-guide=plugins]"), "[data-guide=settings]");
  assert.equal(tutorialFallbackSelector("[data-guide=market-harness]"), "[data-guide=market]");
  assert.equal(tutorialFallbackSelector("[data-guide=harness-settings]"), "[data-guide=installed]");
  assert.equal(tutorialFallbackSelector("[data-guide=health]"), "[data-guide=harness-settings]");
  assert.equal(tutorialFallbackSelector("[data-guide=empty-workspace]"), null);
  assert.equal(tutorialFallbackSelector("[data-guide=close-settings]"), null);
});

test("tutorial: paused guides can be resumed from saved progress and cleared on completion", () => {
  const values = new Map();
  globalThis.window = {
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  };
  try {
    startTutorial("harness");
    assert.equal(getTutorialStartIndex("harness"), 0);
    saveTutorialProgress("harness", 5);
    assert.deepEqual(loadTutorialProgress(), { run: "harness", index: 5 });
    closeTutorial();
    assert.deepEqual(loadTutorialProgress(), { run: "harness", index: 5 });
    startTutorial("library");
    assert.equal(resumeTutorial(), true);
    assert.equal(active(), "harness");
    assert.equal(getTutorialStartIndex("harness"), 5);
    skipTutorial();
    assert.equal(loadTutorialProgress(), null);
    assert.equal(active(), "");

    startTutorial("intro");
    saveTutorialProgress("intro", 3);
    completeTutorial();
    assert.equal(loadTutorialProgress(), null);
    assert.equal(active(), "");
  } finally {
    delete globalThis.window;
    closeTutorial();
  }
});

test("zh-CN covers every tutorial guide key", () => {
  setLocale("zh-CN");
  const files = ["guides.ts", "TutorialExperience.tsx"];
  const missing = [];
  for (const name of files) {
    const source = readFileSync(fileURLToPath(new URL(`../src/features/tutorial/${name}`, import.meta.url)), "utf8");
    for (const match of source.matchAll(/\bt\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g)) {
      const literal = match[1] !== undefined ? `"${match[1]}"` : `'${match[2]}'`;
      let key;
      try {
        key = Function(`return ${literal}`)();
      } catch {
        continue;
      }
      if (key && !(key in zhCN)) missing.push(key);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});
