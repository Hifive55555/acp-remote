import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const AGENT = fileURLToPath(new URL("../scripts/windows-node-agent.mjs", import.meta.url));

function readFirstLine(child) {
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      rl.close();
      reject(new Error("agent hello timed out"));
    }, 5000);
    rl.once("line", (line) => {
      clearTimeout(timer);
      rl.close();
      try {
        resolve(JSON.parse(line));
      } catch (error) {
        reject(error);
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      rl.close();
      reject(error);
    });
  });
}

function startAgent(statePath, workspace) {
  return spawn(process.execPath, [AGENT, "--state", statePath, "--workspace", workspace, "--allow-unsigned", "--hello"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("Windows node agent emits a stable node identity and capability manifest", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-windows-node-agent-"));
  const statePath = join(root, "identity.json");
  const workspace = join(root, "workspace");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const first = startAgent(statePath, workspace);
  const hello1 = await readFirstLine(first);
  first.kill();
  assert.equal(hello1.type, "node.hello");
  assert.equal(hello1.protocol, 1);
  assert.match(hello1.node.id, /^p_[0-9a-f]{16}$/);
  assert.equal(hello1.node.platform, "win32");
  assert.deepEqual(
    hello1.node.capabilities.map((entry) => entry.kind).sort(),
    ["document.render", "storage.workspace", "terminal.shell"],
  );

  const second = startAgent(statePath, workspace);
  const hello2 = await readFirstLine(second);
  second.kill();
  assert.equal(hello2.node.id, hello1.node.id);
  assert.equal(hello2.node.publicKey, hello1.node.publicKey);
  assert.ok(readFileSync(statePath, "utf8").includes(hello1.node.publicKey));
});
