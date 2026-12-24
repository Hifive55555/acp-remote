// Launch the built Electron app. On Linux the sandbox helper that ships with
// the npm electron package is not setuid-root, so pass --no-sandbox.
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const extraArgs = process.argv.slice(2);
const child = spawn(
  electronPath,
  [".", ...(process.platform === "linux" ? ["--no-sandbox"] : []), ...extraArgs],
  {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  },
);
child.on("close", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => {
  child.kill();
  process.exit(0);
});
