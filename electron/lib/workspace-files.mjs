// Read-only file listing and preview helpers for a conversation workspace.
// Paths are confined to the workspace root (including symlink targets) so the
// renderer cannot browse or read arbitrary files on the machine.

import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { isPathInside, resolveWorkspacePath } from "./platform.mjs";
import { t } from "./i18n.mjs";

export const WORKSPACE_TEXT_PREVIEW_LIMIT = 4 * 1024 * 1024;
export const WORKSPACE_PDF_PREVIEW_LIMIT = 25 * 1024 * 1024;
export const WORKSPACE_IMAGE_PREVIEW_LIMIT = 25 * 1024 * 1024;

/** Previewable image extensions mapped to the MIME type sent to the renderer. */
export const WORKSPACE_IMAGE_MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

function toFriendlyError(error) {
  switch (error?.code) {
    case "ENOENT":
      return new Error(t("File or directory does not exist"));
    case "EACCES":
    case "EPERM":
      return new Error(t("No permission to read this file or directory"));
    case "ENOTDIR":
      return new Error(t("Path is not a valid directory"));
    default:
      return error instanceof Error ? error : new Error(errorMessage(error));
  }
}

function normalizeRelativePath(relativePath) {
  if (relativePath == null || relativePath === "") return "";
  if (typeof relativePath !== "string") throw new Error(t("Path must be a string"));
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
  if (!Number.isFinite(bytes) || bytes < 0) return t("Unknown size");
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
  if (typeof root !== "string" || !root.trim()) throw new Error(t("Invalid workspace directory"));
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
    throw new Error(t("Path leaves the workspace through a symbolic link"));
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
    if (!info.isDirectory()) throw new Error(t("Path is not a directory"));

    let dirents;
    try {
      dirents = await readdir(realTarget, { withFileTypes: true });
    } catch (error) {
      throw toFriendlyError(error);
    }
    const base = toPosixRelative(resolvedRoot, target);
    const entries = [];
    for (const dirent of dirents) {
      // Hide Git metadata from the workspace file tree only; other dotfiles
      // stay visible and explicit path reads remain supported.
      if (dirent.name === ".git") continue;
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
    if (!requested) throw new Error(t("Missing file path"));
    const { resolvedRoot, realTarget, target } = await resolveRealWorkspacePath(root, requested, {
      allowRoot: false,
    });
    let info;
    try {
      info = await stat(realTarget);
    } catch (error) {
      throw toFriendlyError(error);
    }
    if (info.isDirectory()) throw new Error(t("Path is a directory and cannot be previewed as a file"));
    if (!info.isFile()) throw new Error(t("Preview is not supported for this file type"));

    const name = basename(target);
    const path = toPosixRelative(resolvedRoot, target);
    const extension = extname(name).toLowerCase();
    if (extension === ".pdf") {
      if (info.size > WORKSPACE_PDF_PREVIEW_LIMIT) {
        throw new Error(
          t("PDF file too large ({size}); only files up to {limit} can be previewed", {
            size: formatSize(info.size),
            limit: formatSize(WORKSPACE_PDF_PREVIEW_LIMIT),
          }),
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
    const imageMimeType = WORKSPACE_IMAGE_MIME_TYPES[extension];
    if (imageMimeType) {
      if (info.size > WORKSPACE_IMAGE_PREVIEW_LIMIT) {
        throw new Error(
          t("Image file too large ({size}); only files up to {limit} can be previewed", {
            size: formatSize(info.size),
            limit: formatSize(WORKSPACE_IMAGE_PREVIEW_LIMIT),
          }),
        );
      }
      const buffer = await readFile(realTarget);
      return {
        kind: "image",
        name,
        path,
        size: buffer.length,
        mimeType: imageMimeType,
        base64: buffer.toString("base64"),
      };
    }
    if (info.size > WORKSPACE_TEXT_PREVIEW_LIMIT) {
      throw new Error(
        t("File too large ({size}); only text files up to {limit} can be previewed", {
          size: formatSize(info.size),
          limit: formatSize(WORKSPACE_TEXT_PREVIEW_LIMIT),
        }),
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

/**
 * Resolve one existing workspace file to its real absolute path so the main
 * process can reveal it in the local file manager. The path stays confined to
 * the workspace (including symlink targets).
 */
export async function resolveWorkspaceFilePath(root, relativePath) {
  try {
    const requested = normalizeRelativePath(relativePath);
    if (!requested) throw new Error(t("Missing file path"));
    const { realTarget } = await resolveRealWorkspacePath(root, requested, {
      allowRoot: false,
    });
    let info;
    try {
      info = await stat(realTarget);
    } catch (error) {
      throw toFriendlyError(error);
    }
    if (!info.isFile()) throw new Error(t("Path is not a file"));
    return realTarget;
  } catch (error) {
    throw toFriendlyError(error);
  }
}
