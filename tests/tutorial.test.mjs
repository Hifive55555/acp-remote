import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import {
  clearTutorialResumeRequest,
  closeTutorial,
  completeTutorial,
  getTutorialResumeRequest,
  getTutorialStartIndex,
  loadTutorialProgress,
  offerIntro,
  resumeTutorial,
  saveTutorialProgress,
  skipTutorial,
  startTutorial,
  useTutorialRun,
} from "../src/features/tutorial/store.ts";
import {
  nextTutorialPosition,
  resolveTutorialBlocker,
  TUTORIAL_CREDENTIAL_SELECTOR,
  TUTORIAL_PLUGIN_DETAIL_SELECTORS,
  tutorialCredentialActionMatches,
  tutorialFallbackSelector,
} from "../src/features/tutorial/logic.ts";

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

test("tutorial: final actionable steps complete instead of getting stuck", () => {
  assert.equal(nextTutorialPosition(4, 3), "complete");
  assert.equal(nextTutorialPosition(4, 2), 3);
  assert.equal(nextTutorialPosition(18, 17), "complete");
  assert.equal(nextTutorialPosition(0, 0), "complete");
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
