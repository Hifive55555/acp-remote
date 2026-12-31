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
