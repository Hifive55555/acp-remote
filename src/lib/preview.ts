import { t } from "./i18n.ts";

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  h: "c",
  hpp: "cpp",
  cs: "csharp",
  css: "css",
  diff: "diff",
  go: "go",
  gql: "graphql",
  graphql: "graphql",
  ini: "ini",
  java: "java",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  kt: "kotlin",
  kts: "kotlin",
  less: "less",
  lua: "lua",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  php: "php",
  pl: "perl",
  py: "python",
  pyw: "python",
  r: "r",
  rb: "ruby",
  rs: "rust",
  scss: "scss",
  sh: "bash",
  zsh: "bash",
  sql: "sql",
  swift: "swift",
  toml: "ini",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  vb: "vbnet",
  vue: "xml",
  html: "xml",
  htm: "xml",
  xhtml: "xml",
  svg: "xml",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  wasm: "wasm",
};

const LANGUAGE_LABELS: Record<string, string> = {
  bash: "Shell",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  css: "CSS",
  diff: "Diff",
  go: "Go",
  graphql: "GraphQL",
  ini: "INI / TOML",
  java: "Java",
  javascript: "JavaScript",
  json: "JSON",
  kotlin: "Kotlin",
  less: "Less",
  lua: "Lua",
  makefile: "Makefile",
  markdown: "Markdown",
  perl: "Perl",
  php: "PHP",
  python: "Python",
  r: "R",
  ruby: "Ruby",
  rust: "Rust",
  scss: "SCSS",
  sql: "SQL",
  swift: "Swift",
  typescript: "TypeScript",
  vbnet: "VB.NET",
  xml: "HTML / XML",
  yaml: "YAML",
};

const SPECIAL_FILENAMES: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  "cmakelists.txt": "cmake",
};

export function fileNameOf(path: string): string {
  const parts = String(path || "").split("/");
  return parts[parts.length - 1] || path || "";
}

export function extensionOf(path: string): string {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function languageForPath(path: string): string | null {
  const name = fileNameOf(path).toLowerCase();
  if (SPECIAL_FILENAMES[name]) {
    return SPECIAL_FILENAMES[name] === "makefile" ? "makefile" : null;
  }
  const extension = extensionOf(path);
  return extension ? LANGUAGE_BY_EXTENSION[extension] || null : null;
}

export function languageLabel(language: string | null): string {
  if (!language) return t("Text");
  return LANGUAGE_LABELS[language] || language;
}

export function isMarkdownPath(path: string): boolean {
  const extension = extensionOf(path);
  return extension === "md" || extension === "markdown" || extension === "mdx";
}

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "avif",
  "svg",
]);

/** Whether the file can be previewed as an image. */
export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(path));
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

type AbsolutePath = { drive: string | null; segments: string[] };

function normalizeAbsolutePath(path: string): AbsolutePath | null {
  const unified = path.replace(/\\/g, "/");
  let drive: string | null = null;
  let rest = unified;
  const driveMatch = /^([A-Za-z]):\/?(.*)$/.exec(unified);
  if (driveMatch) {
    drive = driveMatch[1].toLowerCase();
    rest = driveMatch[2];
  }
  if (!drive && !rest.startsWith("/")) return null;
  const segments: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(part);
  }
  return { drive, segments };
}

/**
 * Resolve a relative Markdown link against the file that contains it, or an
 * absolute link against the workspace root. Only files inside the workspace
 * are returned, as a workspace-relative path.
 */
export function resolveWorkspaceLink(
  fromPath: string,
  href: string,
  workspaceRoot = "",
): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const clean = trimmed.split("#")[0].split("?")[0];
  if (!clean) return null;
  if (/^\/\//.test(clean)) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    /* keep the raw link when it is not valid percent-encoding */
  }
  const windowsAbsolute = /^[A-Za-z]:[\\/]/.test(decoded);
  const absolute = decoded.startsWith("/") || decoded.startsWith("\\") || windowsAbsolute;
  if (!absolute && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(decoded)) return null;
  if (absolute) {
    if (!workspaceRoot) return null;
    const target = normalizeAbsolutePath(decoded);
    const root = normalizeAbsolutePath(workspaceRoot);
    if (!target || !root) return null;
    if ((target.drive ?? "") !== (root.drive ?? "")) return null;
    if (target.segments.length <= root.segments.length) return null;
    const caseInsensitive = Boolean(target.drive || root.drive);
    const targetSegments = caseInsensitive
      ? target.segments.map((part) => part.toLowerCase())
      : target.segments;
    const rootSegments = caseInsensitive
      ? root.segments.map((part) => part.toLowerCase())
      : root.segments;
    for (let index = 0; index < rootSegments.length; index += 1) {
      if (targetSegments[index] !== rootSegments[index]) return null;
    }
    return target.segments.slice(root.segments.length).join("/");
  }
  const segments = String(fromPath || "").split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.length ? segments.join("/") : null;
}
