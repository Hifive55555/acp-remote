// Tools that run on computer A (the desktop client), exposed to the remote
// harness through the Host's localhost MCP endpoint. Every path is confined to
// the conversation's local workspace on A.

import { spawn } from "node:child_process";
import { readdir, readFile, realpath, writeFile, mkdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { isPathInside, resolveWorkspacePath, shellInvocation, terminateProcessTree } from "./platform.mjs";

const MAX_OUTPUT = 60_000;
const MAX_READ_BYTES = 2 * 1024 * 1024;

function truncate(text) {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n…(输出已截断，共 ${text.length} 字符)`;
}

async function assertWithin(root, target, { allowRoot = false } = {}) {
  const platform = process.platform;
  const realRoot = await realpath(root);
  let probe = target;
  // Walk up to the first existing ancestor so writes to new files are checked too.
  const tail = [];
  for (;;) {
    try {
      const real = await realpath(probe);
      const full = tail.length ? resolve(real, ...tail) : real;
      // Compare resolved paths with the platform's own path rules so drive
      // letters and case differences on Windows are handled correctly.
      if (!isPathInside(realRoot, full, { platform })) {
        throw new Error("路径通过符号链接超出了工作区范围");
      }
      if (relative(realRoot, full) === "" && !allowRoot) throw new Error("路径不能是工作区根目录");
      return target;
    } catch (error) {
      if (error && error.code !== "ENOENT") throw error;
      const parent = dirname(probe);
      if (parent === probe) throw new Error("无法解析路径");
      tail.unshift(probe.slice(parent.length + 1) || ".");
      probe = parent;
    }
  }
}

export function runShellOnA({ workspace, command, timeoutMs, platform = process.platform }) {
  return new Promise((resolvePromise) => {
    const limit = Math.min(Math.max(Number(timeoutMs) || 60_000, 1_000), 600_000);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const shell = shellInvocation(command, { platform });
    const child = spawn(shell.file, shell.args, {
      cwd: workspace,
      env: { ...process.env, ACP_REMOTE_ON: "A" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // Kill the whole process tree (taskkill /T on Windows) before reporting.
      const reportTimeout = () =>
        resolvePromise({
          text: truncate(`命令超时（${limit} ms）\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`),
          isError: true,
        });
      void terminateProcessTree(child, { platform }).then(reportTimeout, reportTimeout);
    }, limit + 2_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => {
      if (stdout.length < MAX_OUTPUT) stdout += c;
    });
    child.stderr.on("data", (c) => {
      if (stderr.length < MAX_OUTPUT) stderr += c;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ text: `无法在电脑 A 上启动 ${shell.file}: ${error.message}`, isError: true });
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const parts = [];
      parts.push(`exit: ${code ?? "null"}${signal ? ` (signal ${signal})` : ""}`);
      if (stdout.trim()) parts.push(`--- stdout ---\n${stdout.trimEnd()}`);
      if (stderr.trim()) parts.push(`--- stderr ---\n${stderr.trimEnd()}`);
      resolvePromise({ text: truncate(parts.join("\n")), isError: false });
    });
  });
}

export async function readFileOnA({ workspace, path, offset, limit }) {
  const target = resolveWorkspacePath(workspace, path);
  await assertWithin(workspace, target);
  const buffer = await readFile(target);
  if (buffer.length > MAX_READ_BYTES) {
    throw new Error(`文件过大（${buffer.length} 字节），只支持读取小于 2 MB 的文本文件`);
  }
  let text = buffer.toString("utf8");
  const lines = text.split(/\r?\n/);
  let start = 1;
  if (Number.isFinite(Number(offset)) && Number(offset) > 0) start = Math.floor(Number(offset));
  let end = lines.length;
  if (Number.isFinite(Number(limit)) && Number(limit) > 0) end = Math.min(lines.length, start + Math.floor(Number(limit)) - 1);
  const slice = lines.slice(start - 1, end);
  const body = slice.map((line, index) => `${start + index}: ${line}`).join("\n");
  return { text: body || "(空文件)", isError: false };
}

export async function writeFileOnA({ workspace, path, content }) {
  if (typeof content !== "string") throw new Error("content 必须是字符串");
  const target = resolveWorkspacePath(workspace, path);
  await assertWithin(workspace, target);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  return { text: `已写入电脑 A 上的文件: ${path} (${content.length} 字符)`, isError: false };
}

export async function listDirOnA({ workspace, path }) {
  const target = resolveWorkspacePath(workspace, path ?? ".", { allowRoot: true });
  await assertWithin(workspace, target, { allowRoot: true });
  const entries = await readdir(target, { withFileTypes: true });
  const lines = entries
    .map((entry) => `${entry.isDirectory() ? "dir " : "file"} ${entry.name}`)
    .sort();
  return { text: lines.join("\n") || "(空目录)", isError: false };
}

/** Dispatch a Host -> client RPC for a bridged conversation workspace. */
export async function handleBridgeRpc(method, params, workspaceForBridge) {
  if (!method || typeof method !== "string") throw new Error("无效的桥接请求");
  const workspace = workspaceForBridge(params?.bridgeId);
  if (!workspace) throw new Error("桥接工作区未找到（会话可能已关闭）");
  switch (method) {
    case "bridge.shell":
      return runShellOnA({ workspace, command: params.command, timeoutMs: params.timeoutMs });
    case "bridge.readFile":
      return readFileOnA({ workspace, path: params.path, offset: params.offset, limit: params.limit });
    case "bridge.writeFile":
      return writeFileOnA({ workspace, path: params.path, content: params.content });
    case "bridge.listDir":
      return listDirOnA({ workspace, path: params.path });
    default:
      throw new Error(`未知的桥接方法: ${method}`);
  }
}
