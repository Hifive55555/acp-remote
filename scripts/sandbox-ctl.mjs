#!/usr/bin/env node

// Command-line and scriptable client for the disposable ACP Remote QA sandbox.
// It drives the running app through the automation bridge and CDP, executes
// local shell commands inside the sandbox environment, and handles native
// dialogs without requiring screenshots or OS-level clicking.

import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const stateDir = process.env.ACP_REMOTE_QA_DIR || join(tmpdir(), "acp-remote-qa-sessions");

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const RETRYABLE_REMOVE_CODES = new Set(["ENOTEMPTY", "EBUSY", "EPERM", "EACCES", "EMFILE", "ENFILE"]);

async function removeSandboxDirectory(target) {
  let lastError = null;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return true;
    } catch (error) {
      lastError = error;
      if (error?.code === "ENOENT") return true;
      if (!RETRYABLE_REMOVE_CODES.has(error?.code)) break;
      await sleep(100 * attempt);
    }
  }
  console.error(`无法删除沙箱目录 ${target}：${lastError?.message || lastError}`);
  return false;
}

function sanitizeName(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9._-]{1,48}$/.test(name)) {
    throw new Error("会话名称只能包含字母、数字、点、下划线和连字符（最多 48 个字符）");
  }
  return name;
}

function sessionPaths(name) {
  return {
    stateFile: join(stateDir, `${name}.json`),
    logFile: join(stateDir, `${name}.log`),
  };
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readState(name = "default") {
  const { stateFile } = sessionPaths(sanitizeName(name));
  if (!existsSync(stateFile)) return null;
  return JSON.parse(readFileSync(stateFile, "utf8"));
}

export function listSessions() {
  mkdirSync(stateDir, { recursive: true });
  return readdirSync(stateDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readState(name.slice(0, -5)))
    .filter(Boolean);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(options.timeoutMs || 30000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) {
    throw new Error(body?.error || `请求失败：HTTP ${response.status} ${url}`);
  }
  return body.result;
}

export async function startSession({
  name = process.env.ACP_QA_SESSION || "default",
  artifact,
  market,
  locale,
  keep = false,
  timeoutMs = 45000,
} = {}) {
  sanitizeName(name);
  mkdirSync(stateDir, { recursive: true });
  const { stateFile, logFile } = sessionPaths(name);
  const existing = readState(name);
  if (existing && isAlive(existing.pid)) {
    throw new Error(`沙箱会话 ${name} 已在运行（pid ${existing.pid}）`);
  }
  rmSync(stateFile, { force: true });
  const args = [join(scriptDir, "test-sandbox.mjs")];
  if (artifact) args.push("--artifact", resolve(artifact));
  if (market) args.push("--market", resolve(market));
  if (keep) args.push("--keep");
  const logFd = openSync(logFile, "w");
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: {
      ...process.env,
      ACP_REMOTE_LOCALE: locale || "zh-CN",
      ACP_REMOTE_QA_SESSION: name,
    },
  });
  closeSync(logFd);
  child.unref();

  const deadline = Date.now() + timeoutMs;
  let ready = null;
  while (Date.now() < deadline) {
    await sleep(120);
    const log = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
    const line = log.split(/\r?\n/).find((entry) => entry.startsWith("SANDBOX_READY "));
    if (line) {
      ready = JSON.parse(line.slice("SANDBOX_READY ".length));
      break;
    }
    if (!isAlive(child.pid)) break;
  }
  if (!ready) {
    if (isAlive(child.pid)) {
      try {
        process.kill(child.pid, "SIGTERM");
      } catch {
        /* ignore */
      }
    }
    const tail = existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-4000) : "";
    throw new Error(`沙箱未就绪，日志：${logFile}\n${tail}`);
  }

  let healthy = false;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${ready.automationUrl}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) {
        await response.json();
        healthy = true;
        break;
      }
    } catch {
      /* app is still starting */
    }
    if (!isAlive(child.pid)) break;
    await sleep(200);
  }
  if (!healthy) {
    try {
      process.kill(child.pid, "SIGTERM");
    } catch {
      /* ignore */
    }
    const tail = existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-4000) : "";
    throw new Error(`自动化桥未就绪，日志：${logFile}\n${tail}`);
  }
  let domReady = false;
  while (Date.now() < deadline) {
    try {
      const readyValue = await requestJson(`${ready.automationUrl}/command`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "eval",
          code: "document.readyState === 'complete' && Boolean(document.body && document.body.innerText.trim())",
        }),
        timeoutMs: 2500,
      });
      if (readyValue) {
        domReady = true;
        break;
      }
    } catch {
      /* renderer still booting */
    }
    if (!isAlive(child.pid)) break;
    await sleep(200);
  }
  if (!domReady) {
    try {
      process.kill(child.pid, "SIGTERM");
    } catch {
      /* ignore */
    }
    const tail = existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-4000) : "";
    throw new Error(`应用界面未就绪，日志：${logFile}\n${tail}`);
  }
  const state = {
    name,
    pid: child.pid,
    logFile,
    startedAt: new Date().toISOString(),
    ...ready,
    artifact: artifact ? resolve(artifact) : ready.artifact,
    market: market ? resolve(market) : ready.market,
    keep,
  };
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  return state;
}

export async function stopSession(name = process.env.ACP_QA_SESSION || "default", { timeoutMs = 8000 } = {}) {
  sanitizeName(name);
  const { stateFile } = sessionPaths(name);
  const state = readState(name);
  if (!state) return { stopped: false, reason: "no-session" };
  try {
    process.kill(state.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isAlive(state.pid)) await sleep(100);
  if (isAlive(state.pid)) {
    try {
      process.kill(state.pid, "SIGKILL");
    } catch {
      /* ignore */
    }
  }
  if (state.appPid && isAlive(state.appPid)) {
    try {
      process.kill(state.appPid, "SIGTERM");
    } catch {
      /* ignore */
    }
    const appDeadline = Date.now() + Math.min(timeoutMs, 3000);
    while (Date.now() < appDeadline && isAlive(state.appPid)) await sleep(100);
    if (isAlive(state.appPid)) {
      try {
        process.kill(state.appPid, "SIGKILL");
      } catch {
        /* ignore */
      }
      const killDeadline = Date.now() + 1000;
      while (Date.now() < killDeadline && isAlive(state.appPid)) await sleep(50);
    }
  }
  rmSync(stateFile, { force: true });
  let removedSandbox = false;
  const sandboxBase = state.sandboxRoot ? basename(resolve(state.sandboxRoot)) : "";
  if (
    !state.keep &&
    state.sandboxRoot &&
    dirname(resolve(state.sandboxRoot)) === tmpdir() &&
    sandboxBase.startsWith("acp-remote-") &&
    sandboxBase.includes("-sandbox-")
  ) {
    removedSandbox = await removeSandboxDirectory(resolve(state.sandboxRoot));
  }
  return { stopped: true, removedSandbox, sandboxRoot: state.keep ? state.sandboxRoot : undefined };
}

const MODIFIER_BITS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const NAMED_KEYS = {
  enter: ["Enter", "Enter", 13, "\r"],
  return: ["Enter", "Enter", 13, "\r"],
  escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27],
  tab: ["Tab", "Tab", 9],
  space: [" ", "Space", 32, " "],
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  arrowup: ["ArrowUp", "ArrowUp", 38],
  arrowdown: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  minus: ["-", "Minus", 189, "-"],
  equal: ["=", "Equal", 187, "="],
  slash: ["/", "Slash", 191, "/"],
  plus: ["+", "Equal", 187, "+"],
};

function keyDescriptor(token) {
  const lower = token.toLowerCase();
  if (NAMED_KEYS[lower]) {
    const [key, code, vk, text] = NAMED_KEYS[lower];
    return { key, code, vk, text };
  }
  if (/^[a-z]$/i.test(token)) {
    const upper = token.toUpperCase();
    return { key: token, code: `Key${upper}`, vk: upper.charCodeAt(0), text: token };
  }
  if (/^[0-9]$/.test(token)) {
    return { key: token, code: `Digit${token}`, vk: token.charCodeAt(0), text: token };
  }
  if ([...token].length === 1) {
    return { key: token, code: "", vk: token.toUpperCase().charCodeAt(0), text: token };
  }
  throw new Error(`不支持的按键：${token}`);
}

async function connectCdp(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5000),
  })).json();
  const pages = targets.filter((target) => target.type === "page" && target.webSocketDebuggerUrl);
  const target = pages.find((item) => /^file:|^https?:\/\/(localhost|127\.0\.0\.1)/.test(item.url)) || pages[0];
  if (!target) throw new Error("未找到可控制的页面目标");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => rejectOpen(new Error("CDP 连接超时")), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolveOpen();
    }, { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rejectOpen(new Error("CDP 连接失败"));
    }, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const text = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!message.id || !pending.has(message.id)) return;
    const { resolveCall, rejectCall, timer } = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(timer);
    if (message.error) rejectCall(new Error(message.error.message || JSON.stringify(message.error)));
    else resolveCall(message.result);
  });
  const send = (method, params = {}) => new Promise((resolveCall, rejectCall) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      if (pending.delete(id)) rejectCall(new Error(`CDP 超时：${method}`));
    }, 15000);
    pending.set(id, { resolveCall, rejectCall, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "页面脚本执行失败");
    }
    return result.result?.value;
  };
  return {
    send,
    evaluate,
    close() {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
}

function sandboxEnvironment(state) {
  return {
    ...process.env,
    HOME: state.home,
    USERPROFILE: state.home,
    XDG_CONFIG_HOME: state.config,
    XDG_DATA_HOME: state.data,
    XDG_CACHE_HOME: state.cache,
    ACP_REMOTE_LOCALE: state.locale || process.env.ACP_REMOTE_LOCALE || "zh-CN",
    ACP_REMOTE_QA_SESSION: state.name,
    ACP_REMOTE_AUTOMATION_URL: state.automationUrl,
    ACP_REMOTE_CDP_PORT: String(state.cdpPort),
    ACP_REMOTE_SANDBOX_ROOT: state.sandboxRoot,
  };
}

// Browser-side helpers below are serialized with Function.prototype.toString()
// into CDP evaluations, so they must remain self-contained (no outer closures).
export function findTextElement(doc, win, wanted, exact) {
  const selector = "button, a, [role=button], label, input, [data-guide], li, div, span";
  const elements = [...doc.querySelectorAll(selector)];
  const scored = [];
  for (let index = 0; index < elements.length; index += 1) {
    const el = elements[index];
    const inner = (el.innerText || "").trim();
    const value = inner || (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
    if (!(exact ? value === wanted : value.includes(wanted))) continue;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) continue;
    const style = win.getComputedStyle(el);
    if (style && (style.visibility === "hidden" || style.display === "none")) continue;
    const tag = (el.tagName || el.localName || "").toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    const interactive =
      tag === "button" ||
      tag === "a" ||
      tag === "input" ||
      tag === "select" ||
      tag === "textarea" ||
      tag === "label" ||
      tag === "summary" ||
      role === "button" ||
      role === "link" ||
      el.getAttribute("data-guide") !== null;
    let depth = 0;
    for (let node = el.parentElement; node; node = node.parentElement) depth += 1;
    scored.push({
      el,
      textLength: value.length,
      interactive: interactive ? 1 : 0,
      depth,
      area: rect.width * rect.height,
      index,
    });
  }
  scored.sort((a, b) =>
    a.textLength - b.textLength ||
    b.interactive - a.interactive ||
    b.depth - a.depth ||
    a.area - b.area ||
    a.index - b.index
  );
  return scored.length ? scored[0].el : null;
}

export function elementCenter(el, win, doc) {
  const viewportSize = () => ({
    width: win.innerWidth || (doc.documentElement && doc.documentElement.clientWidth) || 0,
    height: win.innerHeight || (doc.documentElement && doc.documentElement.clientHeight) || 0,
  });
  const visiblePoint = () => {
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const { width, height } = viewportSize();
    if (x < 0 || y < 0 || x > width || y > height) return null;
    for (let node = el.parentElement; node; node = node.parentElement) {
      const style = win.getComputedStyle(node);
      const overflowX = style ? style.overflowX : "visible";
      const overflowY = style ? style.overflowY : "visible";
      const clipsX = Boolean(overflowX) && overflowX !== "visible";
      const clipsY = Boolean(overflowY) && overflowY !== "visible";
      if (!clipsX && !clipsY) continue;
      const nodeRect = node.getBoundingClientRect();
      if (clipsX && (x < nodeRect.left || x > nodeRect.right)) return null;
      if (clipsY && (y < nodeRect.top || y > nodeRect.bottom)) return null;
    }
    return { x, y };
  };
  const initial = visiblePoint();
  if (initial) return initial;
  const savedScrollLeft = [];
  for (let node = el.parentElement; node; node = node.parentElement) {
    const style = win.getComputedStyle(node);
    if (style && (style.overflowX === "hidden" || style.overflowX === "clip")) {
      savedScrollLeft.push({ node, left: node.scrollLeft });
    }
  }
  if (typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  for (const entry of savedScrollLeft) {
    if (entry.node.scrollLeft !== entry.left) entry.node.scrollLeft = entry.left;
  }
  const after = visiblePoint();
  return after || { error: "元素不可见或在视口外" };
}

export function createClient(state) {
  let cdpPromise = null;
  const getCdp = () => {
    if (!state.cdpPort) throw new Error("该会话没有 CDP 端口");
    if (!cdpPromise) {
      cdpPromise = connectCdp(state.cdpPort).catch((error) => {
        cdpPromise = null;
        throw error;
      });
    }
    return cdpPromise;
  };
  const command = (action, payload = {}) =>
    requestJson(`${state.automationUrl}/command`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
    });
  const evalInPage = (code) => command("eval", { code });
  const rectForSelector = async (selector) => {
    const cdp = await getCdp();
    const rect = await cdp.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { error: "找不到元素：" + ${JSON.stringify(selector)} };
      const center = ${elementCenter.toString()};
      const result = center(el, window, document);
      if (result.error) return { error: result.error + "：" + ${JSON.stringify(selector)} };
      return result;
    })()`);
    if (!rect || rect.error) throw new Error(rect?.error || "找不到元素");
    return rect;
  };
  const clickAt = async ({ x, y }) => {
    const cdp = await getCdp();
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    return { ok: true, x, y };
  };
  const rectForText = async (text, { exact = false } = {}) => {
    const cdp = await getCdp();
    const rect = await cdp.evaluate(`(() => {
      const wanted = ${JSON.stringify(text)};
      const exact = ${exact ? "true" : "false"};
      const find = ${findTextElement.toString()};
      const el = find(document, window, wanted, exact);
      if (!el) return { error: "找不到文本：" + wanted };
      const center = ${elementCenter.toString()};
      const result = center(el, window, document);
      if (result.error) return { error: result.error + "：" + wanted };
      return result;
    })()`);
    if (!rect || rect.error) throw new Error(rect?.error || "找不到文本元素");
    return rect;
  };
  const waitUntil = async (check, { timeoutMs = 15000, intervalMs = 120, label = "条件" } = {}) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const value = await check();
        if (value) return value;
      } catch {
        /* keep waiting */
      }
      await sleep(intervalMs);
    }
    throw new Error(`等待超时：${label}`);
  };
  const client = {
    state,
    command,
    eval: evalInPage,
    waitFor: waitUntil,
    async stateSnapshot() {
      return command("state");
    },
    async info() {
      const response = await fetch(`${state.automationUrl}/health`, { signal: AbortSignal.timeout(5000) });
      return response.json();
    },
    async text(selector) {
      return evalInPage(selector
        ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? (el.innerText ?? el.textContent ?? "") : null; })()`
        : "(document.body.innerText || '')");
    },
    async waitForSelector(selector, timeoutMs = 15000) {
      return waitUntil(() => evalInPage(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), {
        timeoutMs,
        label: `选择器 ${selector}`,
      });
    },
    async waitForText(text, timeoutMs = 15000) {
      return waitUntil(() => evalInPage(`(document.body.innerText || "").includes(${JSON.stringify(text)})`), {
        timeoutMs,
        label: `文本 ${text}`,
      });
    },
    async click(selector) {
      return clickAt(await rectForSelector(selector));
    },
    async clickText(text, options = {}) {
      return clickAt(await rectForText(text, options));
    },
    async fill(selector, value) {
      const text = String(value ?? "");
      const result = await evalInPage(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return { error: "找不到元素：" + ${JSON.stringify(selector)} };
        el.focus();
        const text = ${JSON.stringify(text)};
        if (el instanceof HTMLSelectElement) {
          el.value = text;
        } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(el, text); else el.value = text;
        } else if (el.isContentEditable) {
          el.textContent = text;
        } else {
          el.value = text;
        }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, value: el.value ?? el.textContent ?? "" };
      })()`);
      if (!result || result.error) throw new Error(result?.error || "填入失败");
      return result;
    },
    async type(text) {
      const cdp = await getCdp();
      await cdp.send("Input.insertText", { text: String(text ?? "") });
      return { ok: true };
    },
    async key(combo) {
      const parts = String(combo).split("+").map((part) => part.trim()).filter(Boolean);
      if (!parts.length) throw new Error("缺少按键");
      let modifiers = 0;
      while (parts.length > 1) {
        const bit = MODIFIER_BITS[parts[0].toLowerCase()];
        if (!bit) break;
        modifiers |= bit;
        parts.shift();
      }
      const descriptor = keyDescriptor(parts.join("+") || parts[0]);
      const cdp = await getCdp();
      const base = {
        key: descriptor.key,
        code: descriptor.code,
        windowsVirtualKeyCode: descriptor.vk,
        nativeVirtualKeyCode: descriptor.vk,
        modifiers,
      };
      const down = { ...base, type: "keyDown" };
      if (descriptor.text && !(modifiers & (1 | 2 | 4))) down.text = descriptor.text;
      await cdp.send("Input.dispatchKeyEvent", down);
      await cdp.send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
      return { ok: true, combo };
    },
    async screenshot(path) {
      const shot = await command("screenshot");
      const target = path || join(tmpdir(), `acp-remote-qa-${state.name}-${Date.now()}.png`);
      await writeFile(target, Buffer.from(shot.base64, "base64"));
      return { path: target, width: shot.width, height: shot.height };
    },
    async dialogs() {
      return (await command("dialogs")).dialogs;
    },
    async respond(params) {
      return command("respond", params);
    },
    async events({ clear = false } = {}) {
      return command("events", { clear });
    },
    async clipboardRead() {
      return (await command("clipboard", { operation: "read" })).text;
    },
    async clipboardWrite(text) {
      return command("clipboard", { operation: "write", text });
    },
    async clipboardClear() {
      return command("clipboard", { operation: "clear" });
    },
    async window(operation, params = {}) {
      return command("window", { operation, ...params });
    },
    async quit() {
      return command("quit");
    },
    shell(commandText, options = {}) {
      const shell = process.platform === "win32" ? "cmd" : "/bin/sh";
      const args = process.platform === "win32" ? ["/d", "/s", "/c", commandText] : ["-lc", commandText];
      const result = spawnSync(shell, args, {
        cwd: options.cwd || repoRoot,
        env: { ...sandboxEnvironment(state), ...options.env },
        encoding: "utf8",
        timeout: options.timeoutMs || 120000,
        maxBuffer: 8 * 1024 * 1024,
      });
      if (result.error) throw result.error;
      return { status: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
    },
    async close() {
      if (cdpPromise) {
        try {
          (await cdpPromise).close();
        } catch {
          /* ignore */
        }
      }
    },
  };
  return client;
}

export async function connectSession({ name = process.env.ACP_QA_SESSION || "default" } = {}) {
  sanitizeName(name);
  const state = readState(name);
  if (!state) throw new Error(`沙箱会话 ${name} 不存在；先运行 sandbox-ctl.mjs start --session ${name}`);
  if (!isAlive(state.pid)) {
    throw new Error(`沙箱会话 ${name} 已退出；日志：${state.logFile}`);
  }
  return createClient(state);
}

function takeOption(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined) throw new Error(`${name} 缺少参数`);
  args.splice(index, 2);
  return value;
}

function takeFlag(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return false;
  args.splice(index, 1);
  return true;
}

const HELP = `Usage: node scripts/sandbox-ctl.mjs [--session NAME] <command> [...args]

Lifecycle
  start [--artifact PATH] [--market PATH] [--locale LANG] [--keep]
  status
  stop
  logs [lines]

Page and native automation
  eval <js> | eval --file <path>
  state
  text [selector]
  wait <ms>
  wait-for <selector> [timeoutMs]
  wait-for-text <text> [timeoutMs]
  click <selector>
  click-text <text> [--exact]
  fill <selector> <text>
  type <text>
  key <combo>                 e.g. Enter, Escape, Control+K
  screenshot [path]
  dialogs
  respond <id> [--cancel] [--path PATH]... [--response N|--button N]
  events [--clear]
  clipboard-read | clipboard-write <text> | clipboard-clear
  window <show|hide|focus|minimize|maximize|restore|reload|close|setSize W H|setBounds X Y W H>
  shell -- <command...>
  quit

Session name defaults to ACP_QA_SESSION or "default".
`;

function printResult(value) {
  if (value === null || value === undefined) console.log(String(value));
  else if (typeof value === "string") console.log(value);
  else console.log(JSON.stringify(value, null, 2));
}

async function runCli() {
  const argv = process.argv.slice(2);
  let session = takeOption(argv, "--session") || process.env.ACP_QA_SESSION || "default";
  const commandName = argv.shift();
  if (!commandName || commandName === "help" || commandName === "--help" || commandName === "-h") {
    console.log(HELP);
    return;
  }
  if (commandName === "start") {
    const artifact = takeOption(argv, "--artifact");
    const market = takeOption(argv, "--market");
    const locale = takeOption(argv, "--locale");
    const keep = takeFlag(argv, "--keep");
    const timeout = takeOption(argv, "--timeout");
    const state = await startSession({
      name: session,
      artifact,
      market,
      locale,
      keep,
      timeoutMs: timeout ? Number(timeout) : undefined,
    });
    printResult({ ...state, logTail: undefined });
    return;
  }
  if (commandName === "stop") {
    printResult(await stopSession(session));
    return;
  }
  const client = await connectSession({ name: session });
  try {
    switch (commandName) {
      case "status": {
        printResult({ session: session, state: client.state, health: await client.info() });
        break;
      }
      case "logs": {
        const lines = Number(argv[0] || 80);
        const log = existsSync(client.state.logFile) ? readFileSync(client.state.logFile, "utf8") : "";
        console.log(log.split(/\r?\n/).slice(-lines).join("\n"));
        break;
      }
      case "eval": {
        let code;
        if (argv[0] === "--file") {
          code = await readFile(resolve(argv[1]), "utf8");
        } else {
          code = argv.join(" ");
        }
        printResult(await client.eval(code));
        break;
      }
      case "state": {
        printResult(await client.stateSnapshot());
        break;
      }
      case "text": {
        printResult(await client.text(argv[0]));
        break;
      }
      case "wait": {
        await sleep(Number(argv[0] || 0));
        printResult({ ok: true });
        break;
      }
      case "wait-for": {
        await client.waitForSelector(argv[0], Number(argv[1] || 15000));
        printResult({ ok: true, selector: argv[0] });
        break;
      }
      case "wait-for-text": {
        await client.waitForText(argv[0], Number(argv[1] || 15000));
        printResult({ ok: true, text: argv[0] });
        break;
      }
      case "click": {
        printResult(await client.click(argv[0]));
        break;
      }
      case "click-text": {
        const exact = takeFlag(argv, "--exact");
        printResult(await client.clickText(argv.join(" "), { exact }));
        break;
      }
      case "fill": {
        const selector = argv.shift();
        if (!selector) throw new Error("fill 需要 selector");
        printResult(await client.fill(selector, argv.join(" ")));
        break;
      }
      case "type": {
        printResult(await client.type(argv.join(" ")));
        break;
      }
      case "key": {
        printResult(await client.key(argv.join(" ")));
        break;
      }
      case "screenshot": {
        printResult(await client.screenshot(argv[0] ? resolve(argv[0]) : undefined));
        break;
      }
      case "dialogs": {
        printResult(await client.dialogs());
        break;
      }
      case "respond": {
        const params = {};
        const id = argv.shift();
        if (id && !id.startsWith("--")) params.id = id;
        else if (id) argv.unshift(id);
        if (takeFlag(argv, "--cancel")) params.canceled = true;
        if (takeFlag(argv, "--checkbox")) params.checkboxChecked = true;
        const response = takeOption(argv, "--response") ?? takeOption(argv, "--button");
        if (response !== undefined) params.response = Number(response);
        const paths = [];
        while (argv.includes("--path")) paths.push(takeOption(argv, "--path"));
        if (paths.length) params.filePaths = paths;
        if (argv.includes("--file")) params.filePaths = [takeOption(argv, "--file")];
        printResult(await client.respond(params));
        break;
      }
      case "events": {
        const clear = takeFlag(argv, "--clear");
        printResult(await client.events({ clear }));
        break;
      }
      case "clipboard-read": {
        printResult(await client.clipboardRead());
        break;
      }
      case "clipboard-write": {
        printResult(await client.clipboardWrite(argv.join(" ")));
        break;
      }
      case "clipboard-clear": {
        printResult(await client.clipboardClear());
        break;
      }
      case "window": {
        const operation = argv.shift();
        const params = {};
        if (operation === "setSize") {
          params.width = Number(argv.shift());
          params.height = Number(argv.shift());
        } else if (operation === "setBounds") {
          params.x = Number(argv.shift());
          params.y = Number(argv.shift());
          params.width = Number(argv.shift());
          params.height = Number(argv.shift());
        }
        printResult(await client.window(operation, params));
        break;
      }
      case "shell": {
        if (argv[0] === "--") argv.shift();
        const commandText = argv.join(" ");
        if (!commandText) throw new Error("shell 需要命令");
        const result = client.shell(commandText);
        if (result.stdout) process.stdout.write(result.stdout);
        if (result.stderr) process.stderr.write(result.stderr);
        if (result.status !== 0) process.exitCode = result.status;
        break;
      }
      case "quit": {
        printResult(await client.quit());
        break;
      }
      default:
        throw new Error(`未知命令：${commandName}\n\n${HELP}`);
    }
  } finally {
    await client.close();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  runCli().catch((error) => {
    console.error(error?.stack || error?.message || String(error));
    process.exit(1);
  });
}
