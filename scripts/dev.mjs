// Start the Vite dev server and an Electron window pointed at it.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const viteBin = join(root, "node_modules", "vite", "bin", "vite.js");
const port = 5199;
const url = `http://localhost:${port}`;

const vite = spawn(process.execPath, [viteBin, "--port", String(port), "--strictPort"], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});

async function waitForServer() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* not ready yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Vite dev server did not start in time");
}

let electron;
try {
  await waitForServer();
  electron = spawn(electronPath, [".", ...(process.platform === "linux" ? ["--no-sandbox"] : [])], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  electron.on("close", (code) => {
    vite.kill();
    process.exit(code ?? 0);
  });
} catch (error) {
  console.error(error);
  vite.kill();
  electron?.kill();
  process.exit(1);
}

process.on("SIGINT", () => {
  electron?.kill();
  vite.kill();
  process.exit(0);
});
