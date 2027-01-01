import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { elementCenter, findTextElement } from "../scripts/sandbox-ctl.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeElement {
  constructor({ tag = "div", text = "", attrs = {}, rect = { left: 0, top: 0, width: 10, height: 10 }, style = {}, parent = null } = {}) {
    this.tagName = tag.toUpperCase();
    this.localName = tag.toLowerCase();
    this.innerText = text;
    this.attrs = attrs;
    this.rect = rect;
    this.style = style;
    this.parentElement = parent;
    this.scrollLeft = 0;
    this.scrollIntoViewCalls = [];
    this.onScroll = null;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  getBoundingClientRect() {
    const { left, top, width, height } = this.rect;
    return { left, top, right: left + width, bottom: top + height, width, height };
  }

  scrollIntoView(options) {
    this.scrollIntoViewCalls.push(options);
    this.onScroll?.(options);
  }
}

function makeWindow({ width = 390, height = 844 } = {}) {
  return {
    innerWidth: width,
    innerHeight: height,
    getComputedStyle(el) {
      return {
        visibility: el.style.visibility || "visible",
        display: el.style.display || "block",
        overflowX: el.style.overflowX || "visible",
        overflowY: el.style.overflowY || "visible",
      };
    },
  };
}

function makeFrame({ width = 390, height = 844 } = {}) {
  const root = new FakeElement({
    tag: "div",
    rect: { left: 0, top: 0, width, height },
    style: { overflowX: "hidden", overflowY: "hidden" },
  });
  const win = makeWindow({ width, height });
  const doc = {
    documentElement: { clientWidth: width, clientHeight: height },
    querySelectorAll: () => [],
  };
  return { root, win, doc };
}

// Run the exported browser helper through function serialization to make sure
// the version embedded into CDP evaluations has no module-scope closures.
function runSerialized(fn, ...args) {
  const call = new Function("fn", "args", `return (${fn.toString()})(...args);`);
  return call(fn, args);
}

test("sandbox-ctl click-text prefers the clickable element over an equal-text wrapper", () => {
  const win = makeWindow({ width: 1280, height: 800 });
  const row = new FakeElement({
    tag: "div",
    text: "打开下载页面",
    rect: { left: 215, top: 536, width: 672, height: 44 },
  });
  const button = new FakeElement({
    tag: "button",
    text: "打开下载页面",
    rect: { left: 215, top: 544, width: 111, height: 28 },
    parent: row,
  });
  const doc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    querySelectorAll: () => [row, button],
  };

  assert.equal(runSerialized(findTextElement, doc, win, "打开下载页面", true), button);
});

test("sandbox-ctl click-text keeps supporting non-button nodes and innermost matches", () => {
  const win = makeWindow({ width: 1280, height: 800 });
  const row = new FakeElement({
    tag: "div",
    text: "Only status text",
    rect: { left: 0, top: 0, width: 300, height: 40 },
  });
  const span = new FakeElement({
    tag: "span",
    text: "Only status text",
    rect: { left: 10, top: 5, width: 100, height: 20 },
    parent: row,
  });
  const doc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    querySelectorAll: () => [row, span],
  };
  assert.equal(runSerialized(findTextElement, doc, win, "Only status text", true), span);

  const card = new FakeElement({
    tag: "div",
    text: "Open downloads now",
    rect: { left: 0, top: 0, width: 400, height: 120 },
  });
  const action = new FakeElement({
    tag: "button",
    text: "Open downloads",
    rect: { left: 20, top: 20, width: 140, height: 32 },
    parent: card,
  });
  const cardDoc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    querySelectorAll: () => [card, action],
  };
  assert.equal(runSerialized(findTextElement, cardDoc, win, "Open downloads", false), action);

  const labeled = new FakeElement({
    tag: "button",
    text: "   ",
    attrs: { "aria-label": "Settings" },
    rect: { left: 0, top: 0, width: 32, height: 32 },
  });
  const labeledDoc = {
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    querySelectorAll: () => [labeled],
  };
  assert.equal(runSerialized(findTextElement, labeledDoc, win, "Settings", true), labeled);
});

test("sandbox-ctl elementCenter skips scrolling when the element is already visible", () => {
  const { root, win, doc } = makeFrame({ width: 390, height: 844 });
  root.rect = { left: 0, top: 0, width: 780, height: 844 };
  root.scrollLeft = 0;
  const button = new FakeElement({
    tag: "button",
    rect: { left: 320, top: 8, width: 44, height: 44 },
    parent: root,
  });

  const point = runSerialized(elementCenter, button, win, doc);
  assert.deepEqual(point, { x: 342, y: 30 });
  assert.deepEqual(button.scrollIntoViewCalls, []);
  assert.equal(root.scrollLeft, 0);
});

test("sandbox-ctl elementCenter scrolls with nearest and preserves hidden overflow positions", () => {
  const { root, win, doc } = makeFrame({ width: 390, height: 844 });
  const sidebar = new FakeElement({
    tag: "div",
    rect: { left: 0, top: 0, width: 390, height: 844 },
    style: { overflowX: "hidden", overflowY: "hidden" },
    parent: root,
  });
  root.scrollLeft = 0;
  sidebar.scrollLeft = 0;
  const button = new FakeElement({
    tag: "button",
    rect: { left: 342, top: 900, width: 44, height: 44 },
    parent: sidebar,
  });
  button.onScroll = () => {
    root.scrollLeft = 169;
    sidebar.scrollLeft = 16.5;
    button.rect = { ...button.rect, top: 700 };
  };

  const point = runSerialized(elementCenter, button, win, doc);
  assert.deepEqual(button.scrollIntoViewCalls, [{ block: "nearest", inline: "nearest" }]);
  assert.equal(root.scrollLeft, 0);
  assert.equal(sidebar.scrollLeft, 0);
  assert.deepEqual(point, { x: 364, y: 722 });
});

test("sandbox-ctl elementCenter scrolls elements clipped by a scroll container", () => {
  const { root, win, doc } = makeFrame({ width: 390, height: 844 });
  const list = new FakeElement({
    tag: "div",
    rect: { left: 0, top: 100, width: 390, height: 200 },
    style: { overflowX: "visible", overflowY: "auto" },
    parent: root,
  });
  const item = new FakeElement({
    tag: "button",
    rect: { left: 10, top: 320, width: 100, height: 30 },
    parent: list,
  });
  item.onScroll = () => {
    item.rect = { ...item.rect, top: 200 };
  };

  const point = runSerialized(elementCenter, item, win, doc);
  assert.equal(item.scrollIntoViewCalls.length, 1);
  assert.deepEqual(point, { x: 60, y: 215 });
});

test("sandbox-ctl elementCenter rejects hidden offscreen elements without shifting hidden containers", () => {
  const { root, win, doc } = makeFrame({ width: 390, height: 844 });
  const sidebar = new FakeElement({
    tag: "div",
    rect: { left: -390, top: 0, width: 390, height: 844 },
    style: { overflowX: "hidden", overflowY: "hidden" },
    parent: root,
  });
  sidebar.scrollLeft = 0;
  root.scrollLeft = 0;
  const button = new FakeElement({
    tag: "button",
    rect: { left: -380, top: 10, width: 100, height: 30 },
    parent: sidebar,
  });
  button.onScroll = () => {
    root.scrollLeft = 169;
    sidebar.scrollLeft = 16.5;
  };

  const result = runSerialized(elementCenter, button, win, doc);
  assert.ok(result.error);
  assert.equal(result.x, undefined);
  assert.equal(root.scrollLeft, 0);
  assert.equal(sidebar.scrollLeft, 0);
});

test("test-sandbox forwards stop signals and cleans up only after the child exits", { skip: process.platform === "win32" }, async (t) => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "acp-sandbox-tooling-test-"));
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  const marketDir = join(fixtureRoot, "market");
  await mkdir(join(marketDir, "packages"), { recursive: true });
  await writeFile(join(marketDir, "index.json"), JSON.stringify({
    updatedAt: "2027-01-01",
    plugins: [{ id: "official.test", download: { url: "packages/test.tgz" } }],
  }));
  await writeFile(join(marketDir, "packages", "test.tgz"), "archive");
  const eventFile = join(fixtureRoot, "events.json");
  const artifact = join(fixtureRoot, "fake-electron.mjs");
  await writeFile(artifact, String.raw`#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const home = process.env.HOME;
const sandboxRoot = dirname(home);
const configDir = join(home, ".config");
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, "startup.txt"), "started\n");

const timer = setInterval(() => {
  try {
    mkdirSync(configDir, { recursive: true });
    appendFileSync(join(configDir, "live.txt"), "tick\n");
  } catch {
    /* sandbox may already be gone */
  }
}, 5);

async function stop() {
  clearInterval(timer);
  for (let index = 0; index < 15; index += 1) {
    try {
      mkdirSync(configDir, { recursive: true });
      appendFileSync(join(configDir, "shutdown.txt"), "line " + index + "\n");
    } catch {
      /* keep simulating shutdown writes */
    }
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  const shutdownPath = join(configDir, "shutdown.txt");
  writeFileSync(process.env.FAKE_APP_EVENT_FILE, JSON.stringify({
    sandboxExistedBeforeExit: existsSync(sandboxRoot),
    shutdownWrites: existsSync(shutdownPath)
      ? readFileSync(shutdownPath, "utf8").split("\n").filter(Boolean).length
      : 0,
  }));
  process.exit(0);
}

process.on("SIGTERM", () => { void stop(); });
process.on("SIGINT", () => { void stop(); });
`);
  await chmod(artifact, 0o755);

  const child = spawn(process.execPath, [
    join(repoRoot, "scripts", "test-sandbox.mjs"),
    "--artifact", artifact,
    "--market", marketDir,
  ], {
    cwd: repoRoot,
    env: { ...process.env, FAKE_APP_EVENT_FILE: eventFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  let sandboxRoot = null;
  const readyDeadline = Date.now() + 10000;
  while (Date.now() < readyDeadline && !sandboxRoot) {
    const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith("SANDBOX_READY "));
    if (line) {
      sandboxRoot = JSON.parse(line.slice("SANDBOX_READY ".length)).sandboxRoot;
      break;
    }
    if (child.exitCode !== null) break;
    await sleep(20);
  }
  assert.ok(sandboxRoot, `sandbox did not become ready.\nstdout=${stdout}\nstderr=${stderr}`);
  assert.equal(existsSync(sandboxRoot), true);

  const startupFile = join(sandboxRoot, "home", ".config", "startup.txt");
  const startupDeadline = Date.now() + 5000;
  while (Date.now() < startupDeadline && !existsSync(startupFile)) await sleep(20);
  assert.equal(existsSync(startupFile), true);

  const exited = new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      rejectExit(new Error(`test-sandbox did not exit.\nstdout=${stdout}\nstderr=${stderr}`));
    }, 8000);
    const onExit = (code, signal) => {
      clearTimeout(timer);
      resolveExit({ code, signal });
    };
    child.once("exit", onExit);
  });
  child.kill("SIGTERM");
  const result = await exited;
  assert.equal(result.code, 0, `stderr=${stderr}`);
  assert.doesNotMatch(stderr, /ENOTEMPTY|Unhandled|Uncaught/i);
  const event = JSON.parse(await readFile(eventFile, "utf8"));
  assert.equal(event.sandboxExistedBeforeExit, true);
  assert.equal(event.shutdownWrites, 15);
  assert.equal(existsSync(sandboxRoot), false, "sandbox directory should be removed after child exit");
});
