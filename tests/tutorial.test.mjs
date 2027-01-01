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
  const credentialSelector =
    '[data-guide^="auth-save:"], [data-guide=credential-save], [data-guide=profile-save], [data-guide=auth-status]';
  const selectors = [
    '[data-guide=empty-workspace]',
    '[data-guide=settings]',
    '[data-guide=plugins]',
    '[data-guide=market-harness]',
    '[data-guide=harness-choice]',
    '[data-guide=harness-settings]',
    credentialSelector,
  ];
  let previous = -1;
  for (const selector of selectors) {
    const next = harness.indexOf(selector);
    assert.ok(next > previous, `Harness tutorial keeps ${selector} in order`);
    previous = next;
  }
  assert.match(harness, /action: t\("Show Harness plugins"\)/);
  assert.match(harness, /actionKind: "waitForInstall"/);
  assert.match(
    harness,
    /selector: '\[data-guide\^="auth-save:"\], \[data-guide=credential-save\], \[data-guide=profile-save\], \[data-guide=auth-status\]'[\s\S]*?actionKind: "waitForCredential"[\s\S]*?optional: true/,
  );
  assert.match(harness, /actionKind: "waitForHealth"/);
  assert.match(harness, /selector: "\[data-guide=profile-status\]"/);
});

import {
  clearTutorialResumeRequest,
  completeTutorial,
  getTutorialResumeRequest,
  getTutorialStartIndex,
  loadTutorialProgress,
  resumeTutorial,
  saveTutorialProgress,
  skipTutorial,
} from "../src/features/tutorial/store.ts";
import {
  nextTutorialPosition,
  resolveTutorialBlocker,
  TUTORIAL_CREDENTIAL_SELECTOR,
  TUTORIAL_PLUGIN_DETAIL_SELECTORS,
  tutorialCredentialActionMatches,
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
  assert.equal(
    tutorialFallbackSelector(TUTORIAL_CREDENTIAL_SELECTOR),
    "[data-guide=harness-settings]",
  );
  assert.equal(tutorialFallbackSelector("[data-guide=empty-workspace]"), null);
  assert.equal(tutorialFallbackSelector("[data-guide=close-settings]"), null);
});

test("tutorial: credential step recognizes guided auth forms and legacy credential pages", () => {
  const guides = readFileSync(
    fileURLToPath(new URL("../src/features/tutorial/guides.ts", import.meta.url)),
    "utf8",
  );
  assert.ok(guides.includes(TUTORIAL_CREDENTIAL_SELECTOR));
  assert.ok(TUTORIAL_PLUGIN_DETAIL_SELECTORS.has(TUTORIAL_CREDENTIAL_SELECTOR));
  assert.ok(TUTORIAL_PLUGIN_DETAIL_SELECTORS.has('[data-guide^="auth-save:"]'));
  assert.ok(TUTORIAL_PLUGIN_DETAIL_SELECTORS.has("[data-guide=auth-status]"));
  assert.ok(TUTORIAL_PLUGIN_DETAIL_SELECTORS.has("[data-guide=credential-save]"));
  assert.ok(TUTORIAL_PLUGIN_DETAIL_SELECTORS.has("[data-guide=profile-save]"));
  // The new auth form is preferred before the fallback status row.
  assert.ok(TUTORIAL_CREDENTIAL_SELECTOR.indexOf("auth-save") < TUTORIAL_CREDENTIAL_SELECTOR.indexOf("auth-status"));

  assert.equal(tutorialCredentialActionMatches(TUTORIAL_CREDENTIAL_SELECTOR, "auth-save:api-key"), true);
  assert.equal(tutorialCredentialActionMatches(TUTORIAL_CREDENTIAL_SELECTOR, "credential-save"), true);
  assert.equal(tutorialCredentialActionMatches(TUTORIAL_CREDENTIAL_SELECTOR, "profile-save"), true);
  assert.equal(tutorialCredentialActionMatches(TUTORIAL_CREDENTIAL_SELECTOR, "health"), false);
  assert.equal(tutorialCredentialActionMatches(TUTORIAL_CREDENTIAL_SELECTOR, "auth-clear:api-key"), false);
  assert.equal(tutorialCredentialActionMatches(TUTORIAL_CREDENTIAL_SELECTOR, "auth-login:login"), false);
  assert.equal(tutorialCredentialActionMatches("[data-guide=profile-save]", "profile-save"), true);
  assert.equal(tutorialCredentialActionMatches("[data-guide=profile-save]", "credential-save"), false);

  const controller = readFileSync(
    fileURLToPath(new URL("../electron/lib/controller.mjs", import.meta.url)),
    "utf8",
  );
  assert.match(controller, /id: `auth-save:\$\{method\.id\}`/);
  assert.match(controller, /guide: "auth-status"/);
  const experience = readFileSync(
    fileURLToPath(new URL("../src/features/tutorial/TutorialExperience.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(experience, /tutorialCredentialActionMatches\(stepSelector/);
  assert.match(experience, /for \(const candidate of selector\.split\(","\)\)/);
});

test("tutorial: library closes on Escape and returns focus to its opener", () => {
  const experience = readFileSync(
    fileURLToPath(new URL("../src/features/tutorial/TutorialExperience.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(experience, /if \(run !== "library"\) return;\s*\n\s*const active = document\.activeElement;/);
  assert.match(
    experience,
    /event\.key !== "Escape"[\s\S]*?event\.defaultPrevented[\s\S]*?closeLibraryWithFocus\(\)/,
  );
  // The fallback candidates keep controls whose only inert ancestor is the
  // temporarily-inert modal background (.app-shell/#root).
  assert.match(experience, /const MODAL_INERT_SELECTOR = "\.app-shell, #root"/);
  assert.match(
    experience,
    /Array\.from\(root\.querySelectorAll<HTMLElement>\("\[data-guide=settings\]"\)\)[\s\S]*?root\.querySelectorAll<HTMLElement>\(MOBILE_MENU_SELECTOR\)[\s\S]*?inertAncestor\.matches\(MODAL_INERT_SELECTOR\)/,
  );
  assert.match(
    experience,
    /returnFocusRef\.current =\s*\n\s*opener \?\?\s*\n\s*libraryReturnFocusCandidates\(\)\[0\]/,
  );
  // Closing retries after the Settings modal's passive cleanup has removed
  // inert and focused its opener, then falls back to the visible settings/menu anchor.
  assert.match(experience, /const closeLibraryWithFocus = useCallback\(\(\) => \{/);
  assert.match(
    experience,
    /const candidates = \[\s*\n\s*\.\.\.\(remembered \? \[remembered\] : \[\]\),\s*\n\s*\.\.\.libraryReturnFocusCandidates\(\),[\s\S]*?candidates\.find\(isUsableFocusTarget\)/,
  );
  assert.match(experience, /if \(attempts >= 30\) return;[\s\S]*?attempts < 4 \? 0 : 16/);
  assert.match(experience, /if \(focusNode && focusNode\.isConnected && !focusNode\.closest\("\[inert\]"\)\)/);
  assert.match(experience, /onClick=\{closeLibraryWithFocus\}/);
  // The initial row focus is re-asserted after the modal cleanup clears inert.
  assert.match(experience, /document\.querySelector\("\.app-shell\[inert\], #root\[inert\]"\)/);
  assert.match(experience, /if \(!\(active instanceof HTMLElement\) \|\| !card\.contains\(active\)\)/);
  assert.match(experience, /card\.querySelector<HTMLElement>\("\.guide-row"\)\?\.focus\(\{ preventScroll: true \}\);/);
  // Step mode keeps its own Escape handler.
  assert.match(experience, /closeWithFocus\(activeTarget\.node\)/);
});

test("tutorial: resuming from the library restores page context and reveal fallbacks", () => {
  const experience = readFileSync(
    fileURLToPath(new URL("../src/features/tutorial/TutorialExperience.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(experience, /getTutorialResumeRequest\(\)/);
  assert.match(experience, /clearTutorialResumeRequest\(\)/);
  assert.match(experience, /if \(!restorePending \|\| run === "library" \|\| !guide\) return;/);
  assert.match(experience, /autoClickedRef\.current\.add\(node\);[\s\S]*?node\.click\(\);/);
  // Fallbacks keep the step selector (so activeTarget matches) and are marked
  // as reveal anchors so the card offers the primary open action.
  assert.match(experience, /origin: string = selector/);
  assert.match(experience, /revealFallback = false/);
  assert.match(experience, /resolved\(origin, direct, revealFallback\)/);
  assert.match(experience, /const fallbackTo = \(next: string\) =>[\s\S]*?origin, true\)/);
  assert.match(experience, /resolved\(origin, pluginsNav, true\)/);
  assert.match(experience, /resolved\(origin, marketTab, true\)/);
  assert.match(experience, /resolved\(origin, harnessCategory, true\)/);
  assert.match(experience, /specialAction && !activeTarget\.reveal/);
  assert.match(experience, /if \(node\.matches\("\[data-guide=settings\]"\)\) return t\("Open settings"\)/);
  assert.match(experience, /if \(node\.matches\("\[data-guide=plugins\]"\)\) return t\("Open plugin market"\)/);
  assert.match(experience, /if \(node\.matches\("\[data-guide=market-harness\]"\)\) return t\("Show Harness plugins"\)/);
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
    assert.equal(getTutorialResumeRequest(), null);
    assert.equal(resumeTutorial(), true);
    assert.equal(active(), "harness");
    assert.equal(getTutorialStartIndex("harness"), 5);
    assert.deepEqual(getTutorialResumeRequest(), { run: "harness", index: 5 });
    clearTutorialResumeRequest();
    assert.equal(getTutorialResumeRequest(), null);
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
