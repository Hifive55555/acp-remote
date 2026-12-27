import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initialTutorialState,
  tutorialReducer,
} from "../src/features/tutorial/state.ts";
import {
  decideTutorialOffer,
  isTutorialSeen,
  markTutorialSeen,
} from "../src/features/tutorial/store.ts";

test("tutorial: the five-step path is linear before a decision is made", () => {
  let state = initialTutorialState;
  assert.equal(state.screen, "welcome");

  state = tutorialReducer(state, { type: "next" });
  assert.equal(state.screen, "welcome");

  state = tutorialReducer(state, { type: "start" });
  assert.deepEqual(state, {
    screen: "tour",
    step: 1,
    decision: null,
    previewOpen: false,
  });

  state = tutorialReducer(state, { type: "next" });
  assert.equal(state.step, 2);
  state = tutorialReducer(state, { type: "createConversation" });
  assert.equal(state.step, 3);
  state = tutorialReducer(state, { type: "sendPrompt" });
  assert.equal(state.step, 4);
  assert.equal(state.decision, null);
});

for (const decision of ["allow", "deny"]) {
  test(`tutorial: ${decision} is a valid ending and reaches completion only after preview`, () => {
    let state = tutorialReducer(initialTutorialState, { type: "start" });
    state = tutorialReducer(state, { type: "next" });
    state = tutorialReducer(state, { type: "createConversation" });
    state = tutorialReducer(state, { type: "sendPrompt" });
    state = tutorialReducer(state, { type: "decide", decision });
    assert.equal(state.step, 5);
    assert.equal(state.decision, decision);

    state = tutorialReducer(state, { type: "finish" });
    assert.equal(state.screen, "tour");

    state = tutorialReducer(state, { type: "openPreview" });
    assert.equal(state.previewOpen, true);
    state = tutorialReducer(state, { type: "finish" });
    assert.equal(state.screen, "complete");
  });
}

test("tutorial: invalid or out-of-order actions leave the lesson untouched", () => {
  const state = tutorialReducer(initialTutorialState, { type: "start" });
  assert.equal(tutorialReducer(state, { type: "openPreview" }), state);
  assert.equal(
    tutorialReducer(state, { type: "decide", decision: "allow" }),
    state,
  );
  assert.equal(tutorialReducer(state, { type: "finish" }), state);
});

test("tutorial: first-run offer is isolated to a fresh snapshot and stored locally", async () => {
  const values = new Map();
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
  const snapshot = {
    profiles: [{ id: "localhost", mode: "local" }],
    conversations: [],
    sharedConversations: [],
    peers: [],
  };
  globalThis.window = {
    localStorage,
    acpRemote: { getState: async () => snapshot },
  };

  assert.equal(await decideTutorialOffer(), "offer");
  markTutorialSeen();
  assert.equal(isTutorialSeen(), true);
  assert.equal(await decideTutorialOffer(), "skip");

  values.clear();
  window.acpRemote = {
    getState: async () => ({ ...snapshot, profiles: [{ id: "existing" }] }),
  };
  assert.equal(await decideTutorialOffer(), "existing");
  assert.equal(isTutorialSeen(), true);

  values.clear();
  window.acpRemote = undefined;
  assert.equal(await decideTutorialOffer(), "skip");

  window.acpRemote = { getState: async () => { throw new Error("not ready"); } };
  assert.equal(await decideTutorialOffer(), "skip");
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
