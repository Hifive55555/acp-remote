// Read-only file listing and preview helpers for a conversation workspace.
// Paths are confined to the workspace root (including symlink targets) so the
// renderer cannot browse or read arbitrary files on the machine.

import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { isPathInside, resolveWorkspacePath } from "./platform.mjs";

export const WORKSPACE_TEXT_PREVIEW_LIMIT = 4 * 1024 * 1024;
export const WORKSPACE_PDF_PREVIEW_LIMIT = 25 * 1024 * 1024;

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

function toFriendlyError(error) {
  switch (error?.code) {
    case "ENOENT":
      return new Error("文件或目录不存在");
    case "EACCES":
    case "EPERM":
      return new Error("没有权限读取该文件或目录");
    case "ENOTDIR":
      return new Error("路径不是有效的目录");
    default:
      return error instanceof Error ? error : new Error(errorMessage(error));
  }
}

function normalizeRelativePath(relativePath) {
  if (relativePath == null || relativePath === "") return "";
  if (typeof relativePath !== "string") throw new Error("路径必须是字符串");
  const trimmed = relativePath.trim();
  if (!trimmed) return "";
  return trimmed;
}

function toPosixRelative(root, target) {
  const rel = relative(root, target);
  if (!rel) return "";
  return rel.split(sep).join("/");
}

function looksBinary(buffer) {
  const length = Math.min(buffer.length, 8192);
  for (let i = 0; i < length; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "未知大小";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

async function resolveRealWorkspacePath(root, relativePath, { allowRoot }) {
  if (typeof root !== "string" || !root.trim()) throw new Error("工作区目录无效");
  const resolvedRoot = resolve(root);
  const target = resolveWorkspacePath(resolvedRoot, relativePath || ".", { allowRoot });
  let realRoot;
  let realTarget;
  try {
    realRoot = await realpath(resolvedRoot);
    realTarget = await realpath(target);
  } catch (error) {
    throw toFriendlyError(error);
  }
  if (!isPathInside(realRoot, realTarget)) {
    throw new Error("路径通过符号链接超出了工作区范围");
  }
  return { resolvedRoot, realRoot, target, realTarget };
}

function sortEntries(entries) {
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

/** List one workspace directory (non-recursive). `path` is relative to root. */
export async function listWorkspaceDirectory(root, relativePath = "") {
  try {
    const requested = normalizeRelativePath(relativePath);
    const { resolvedRoot, realTarget, target } = await resolveRealWorkspacePath(root, requested, {
      allowRoot: true,
    });
    let info;
    try {
      info = await stat(realTarget);
    } catch (error) {
      throw toFriendlyError(error);
    }
    if (!info.isDirectory()) throw new Error("路径不是目录");

    let dirents;
    try {
      dirents = await readdir(realTarget, { withFileTypes: true });
    } catch (error) {
      throw toFriendlyError(error);
    }
    const base = toPosixRelative(resolvedRoot, target);
    const entries = [];
    for (const dirent of dirents) {
      let type = dirent.isDirectory() ? "directory" : "file";
      if (dirent.isSymbolicLink()) {
        try {
          const followed = await stat(join(realTarget, dirent.name));
          type = followed.isDirectory() ? "directory" : "file";
        } catch {
          // Broken or inaccessible symlinks stay listed as files so the user
          // can still see them; opening them reports a read error.
        }
      }
      entries.push({
        name: dirent.name,
        path: base ? `${base}/${dirent.name}` : dirent.name,
        type,
      });
    }
    return { path: base, entries: sortEntries(entries) };
  } catch (error) {
    throw toFriendlyError(error);
  }
}

/**
 * Read one workspace file for preview:
 * - PDF -> base64 bytes (limited size)
 * - text -> UTF-8 text
 * - binary -> metadata only
 */
export async function readWorkspaceEntry(root, relativePath) {
  try {
    const requested = normalizeRelativePath(relativePath);
    if (!requested) throw new Error("缺少文件路径");
    const { resolvedRoot, realTarget, target } = await resolveRealWorkspacePath(root, requested, {
      allowRoot: false,
    });
    let info;
    try {
      info = await stat(realTarget);
    } catch (error) {
      throw toFriendlyError(error);
    }
    if (info.isDirectory()) throw new Error("路径是目录，不能作为文件预览");
    if (!info.isFile()) throw new Error("不支持预览此类型的文件");

    const name = basename(target);
    const path = toPosixRelative(resolvedRoot, target);
    const extension = extname(name).toLowerCase();
    if (extension === ".pdf") {
      if (info.size > WORKSPACE_PDF_PREVIEW_LIMIT) {
        throw new Error(
          `PDF 文件过大（${formatSize(info.size)}），仅支持预览不超过 ${formatSize(WORKSPACE_PDF_PREVIEW_LIMIT)} 的文件`,
        );
      }
      const buffer = await readFile(realTarget);
      return {
        kind: "pdf",
        name,
        path,
        size: buffer.length,
        mimeType: "application/pdf",
        base64: buffer.toString("base64"),
      };
    }
    if (info.size > WORKSPACE_TEXT_PREVIEW_LIMIT) {
      throw new Error(
        `文件过大（${formatSize(info.size)}），仅支持预览不超过 ${formatSize(WORKSPACE_TEXT_PREVIEW_LIMIT)} 的文本文件`,
      );
    }
    const buffer = await readFile(realTarget);
    if (looksBinary(buffer)) {
      return { kind: "binary", name, path, size: buffer.length };
    }
    let text = buffer.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { kind: "text", name, path, size: buffer.length, text };
  } catch (error) {
    throw toFriendlyError(error);
  }
}
