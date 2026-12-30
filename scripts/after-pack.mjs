// electron-builder copies extraResources *after* assembling app.asar and
// automatically excludes any source file listed in extraResources from the
// asar (so it is not shipped twice). The extension host needs the shared
// i18n/locale/plugin-protocol/theme-protocol modules next to it as real files outside the
// asar, while the main process imports the same files from inside the asar.
// Copying them here instead of listing them in extraResources keeps them in
// both places.
import { cp, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const libDir = join(projectDir, "electron", "lib");

const FILES = [
  "plugin-host.mjs",
  "plugin-protocol.mjs",
  "theme-protocol.mjs",
  "i18n.mjs",
  "locale.mjs",
];
const DIRS = ["i18n"];

export default async function afterPack(context) {
  const packager = context.packager;
  const resourcesDir =
    typeof packager.getResourcesDir === "function"
      ? packager.getResourcesDir(context.appOutDir)
      : context.electronPlatformName === "darwin"
        ? join(context.appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Resources")
        : join(context.appOutDir, "resources");
  const targetDir = join(resourcesDir, "plugin-host");
  await mkdir(targetDir, { recursive: true });
  for (const file of FILES) {
    await cp(join(libDir, file), join(targetDir, file));
  }
  for (const dir of DIRS) {
    await cp(join(libDir, dir), join(targetDir, dir), { recursive: true });
  }
  // Dedicated binary transport worker (built-in gateway provider + bundled ws).
  // The relative layout matches the source tree so gateway-provider.mjs can
  // import ../../../gateway/vendor/ws/wrapper.mjs in both dev and packaged runs.
  const transportDir = join(targetDir, "electron", "lib", "node-network");
  await mkdir(transportDir, { recursive: true });
  for (const file of ["transport-host.mjs", "gateway-provider.mjs"]) {
    await cp(join(libDir, "node-network", file), join(transportDir, file));
  }
  await mkdir(join(targetDir, "gateway", "vendor"), { recursive: true });
  await cp(
    join(projectDir, "gateway", "vendor", "ws"),
    join(targetDir, "gateway", "vendor", "ws"),
    { recursive: true },
  );
}
