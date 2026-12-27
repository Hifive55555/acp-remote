// System-installed font enumeration for the appearance settings.
//
// Electron has no built-in font listing API, so each platform uses its native
// query tool: fontconfig's `fc-list` on Linux (and macOS when installed),
// PowerShell's InstalledFontCollection on Windows (registry as fallback), and
// `system_profiler` on macOS. Results are parsed, deduplicated, sorted and
// cached for the lifetime of the main process; failures degrade to an empty
// list so the renderer keeps showing the built-in preset families.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { t } from "./i18n.mjs";

const execFileAsync = promisify(execFile);

export const MAX_FONT_FAMILIES = 1500;
const MAX_FONT_NAME_LENGTH = 120;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function cleanFontFamily(value) {
  if (typeof value !== "string") return "";
  const trimmed = value
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  if (!trimmed || trimmed.length > MAX_FONT_NAME_LENGTH) return "";
  if (CONTROL_CHARACTERS.test(trimmed)) return "";
  return trimmed;
}

/** Deduplicate, sort and cap raw family names from any query tool. */
export function collectFontFamilies(names) {
  const seen = new Set();
  const unique = [];
  for (const raw of names) {
    const name = cleanFontFamily(raw);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
  }
  unique.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  return unique.slice(0, MAX_FONT_FAMILIES);
}

/** `fc-list --format=%{family}\n`: one line per face, aliases comma-separated. */
export function parseFcListFamilies(output) {
  const names = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    for (const part of line.split(",")) names.push(part);
  }
  return collectFontFamilies(names);
}

/** One family name per line (PowerShell InstalledFontCollection output). */
export function parseFontFamilyLines(output) {
  return collectFontFamilies(String(output ?? "").split(/\r?\n/));
}

/** `system_profiler SPFontsDataType -json` on macOS. */
export function parseMacFontsJson(output) {
  try {
    const parsed = JSON.parse(String(output ?? ""));
    const items = parsed?.SPFontsDataType;
    if (!Array.isArray(items)) return [];
    const names = [];
    for (const item of items) {
      const typefaces = item?.typefaces;
      if (!Array.isArray(typefaces)) continue;
      for (const face of typefaces) {
        if (face && typeof face.family === "string") names.push(face.family);
      }
    }
    return collectFontFamilies(names);
  } catch {
    return [];
  }
}

/**
 * `reg query "HKLM\...\CurrentVersion\Fonts"` fallback. Value names look like
 * "Arial (TrueType)"; strip the format suffix and split combined families.
 */
export function parseWindowsRegistryFonts(output) {
  const names = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const match = /^\s{4}(.+?)\s+REG_SZ\s+/i.exec(line);
    if (!match) continue;
    const label = match[1].replace(
      /\s*\((?:TrueType|OpenType|All res|Wow6432Node)\)\s*$/i,
      "",
    );
    names.push(...label.split(/\s*&\s*/));
  }
  return collectFontFamilies(names);
}

async function run(command, args, timeout = 6000) {
  const { stdout } = await execFileAsync(command, args, {
    timeout,
    maxBuffer: MAX_OUTPUT_BYTES,
    encoding: "utf8",
    windowsHide: true,
  });
  return stdout;
}

async function enumerateWithFcList() {
  const stdout = await run("fc-list", ["--format=%{family}\\n"]);
  const fonts = parseFcListFamilies(stdout);
  if (fonts.length === 0) throw new Error(t("No system fonts were found"));
  return fonts;
}

async function enumerateWindows() {
  const script =
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
    "Add-Type -AssemblyName System.Drawing; " +
    "(New-Object System.Drawing.Text.InstalledFontCollection).Families | " +
    "ForEach-Object { $_.Name }";
  for (const command of ["powershell.exe", "pwsh"]) {
    try {
      const stdout = await run(
        command,
        ["-NoProfile", "-NonInteractive", "-Command", script],
        15000,
      );
      const fonts = parseFontFamilyLines(stdout);
      if (fonts.length > 0) return fonts;
    } catch {
      // Try the next shell; the registry is the last resort.
    }
  }
  const stdout = await run(
    "reg",
    ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"],
    6000,
  );
  return parseWindowsRegistryFonts(stdout);
}

async function enumerateMac() {
  try {
    return await enumerateWithFcList();
  } catch {
    // macOS normally has no fontconfig; fall through to system_profiler.
  }
  const stdout = await run("system_profiler", ["SPFontsDataType", "-json"], 20000);
  return parseMacFontsJson(stdout);
}

async function enumerateSystemFonts() {
  if (process.platform === "win32") return enumerateWindows();
  if (process.platform === "darwin") return enumerateMac();
  return enumerateWithFcList();
}

function errorText(error) {
  if (error?.code === "ENOENT") return t("The system is missing the font query tool");
  if (error?.name === "TimeoutError" || error?.killed) return t("Timed out reading system fonts");
  return error?.message ? String(error.message) : String(error);
}

let fontsPromise = null;

/** Query (and cache) the operating system's installed font families. */
export function listSystemFonts() {
  if (!fontsPromise) {
    fontsPromise = enumerateSystemFonts().then(
      (fonts) => ({ ok: true, fonts }),
      (error) => ({ ok: false, error: errorText(error), fonts: [] }),
    );
  }
  return fontsPromise;
}

/** Test hook: make the next call query the host again. */
export function resetSystemFontCache() {
  fontsPromise = null;
}
