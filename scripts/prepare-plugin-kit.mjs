#!/usr/bin/env node
// Synchronize plugin-kit/acp-plugin-kit.tar.gz with acp-remote-extensions.
//
// With the extensions checkout available (ACP_REMOTE_EXTENSIONS_DIR or the
// sibling directory) the kit is regenerated from source so it cannot drift from
// the SDK, skill, CLI, docs or desktop runtime. CI and standalone package
// builds without that checkout keep the checked-in snapshot.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const kitTarget = join(root, "plugin-kit", "acp-plugin-kit.tar.gz");
const checkMode = process.argv.includes("--check");
const extensions = process.env.ACP_REMOTE_EXTENSIONS_DIR
  ? resolve(process.env.ACP_REMOTE_EXTENSIONS_DIR)
  : resolve(root, "..", "acp-remote-extensions");
const kitScript = join(extensions, "scripts", "kit.mjs");
const desktopEntry = join(root, "electron", "lib", "plugins.mjs");

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function main() {
  if (!existsSync(kitScript) || !existsSync(desktopEntry)) {
    if (!existsSync(kitTarget)) {
      throw new Error(
        `Missing bundled plugin kit ${kitTarget}; run with ACP_REMOTE_EXTENSIONS_DIR pointing to acp-remote-extensions`,
      );
    }
    if (checkMode) {
      console.log(`plugin kit snapshot present: ${kitTarget} (${digest(readFileSync(kitTarget)).slice(0, 12)})`);
    } else {
      console.log(`plugin kit snapshot kept: ${kitTarget}`);
    }
    return;
  }
  const { developerKit } = await import(pathToFileURL(kitScript).href);
  const bytes = developerKit(root);
  const existing = existsSync(kitTarget) ? readFileSync(kitTarget) : null;
  if (existing && existing.equals(bytes)) {
    console.log(`plugin kit is up to date: ${kitTarget}`);
    return;
  }
  if (checkMode) {
    throw new Error(`plugin kit is out of date: ${kitTarget}. Run node scripts/prepare-plugin-kit.mjs`);
  }
  mkdirSync(dirname(kitTarget), { recursive: true });
  const temporary = `${kitTarget}.tmp`;
  writeFileSync(temporary, bytes, { mode: 0o644 });
  renameSync(temporary, kitTarget);
  console.log(`plugin kit updated: ${kitTarget} (${bytes.length} bytes, sha256 ${digest(bytes)})`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
