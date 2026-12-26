import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { addPluginCommand, MAX_PLUGIN_COMMANDS } from "../electron/lib/plugin-protocol.mjs";
import { PluginManager } from "../electron/lib/plugins.mjs";

function setup(t, source) {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-commands-"));
  const officialPluginsDir = join(stateDir, "official");
  const dir = join(officialPluginsDir, "example");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({
    id: "example", apiVersion: 1, main: "index.mjs",
  }));
  const main = join(dir, "index.mjs");
  writeFileSync(main, source);
  const manager = new PluginManager({ stateDir, officialPluginsDir });
  t.after(() => {
    manager.dispose();
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 5 });
  });
  manager.load();
  return { manager, main };
}

function nextChange(manager) {
  return new Promise((resolve) => {
    const stop = manager.onChange(() => {
      stop();
      resolve(manager.list()[0]);
    });
  });
}

test("the host publishes scoped hints and templates and updates them at runtime", { timeout: 30000 }, async (t) => {
  const { manager } = setup(t, `
    export default function activate(ctx) {
      const spec = { name: "compact", description: "Summarize", harnessKind: "claude" };
      const remove = ctx.commands.register(spec);
      spec.description = "mutated after registration";
      ctx.commands.register({ name: "compact", description: "Trim", harnessId: "codex" });
      ctx.commands.register({ name: "team:test", hint: "[file]", description: "Tests",
        prompt: "Write tests for {{args}}", extra: "never published" });
      let removeNew;
      ctx.on("conversation.created", () => {
        remove();
        removeNew = ctx.commands.register({ ...spec, description: "New" });
        remove();
      });
      ctx.on("conversation.deleted", () => removeNew());
    }
  `);
  await manager.waitReady();
  const original = [
    { name: "compact", description: "Summarize", harnessKind: "claude" },
    { name: "compact", description: "Trim", harnessId: "codex" },
    { name: "team:test", hint: "[file]", description: "Tests", prompt: "Write tests for {{args}}" },
  ];
  assert.deepEqual(manager.list()[0].commands, original);
  manager.list()[0].commands[0].name = "modified";
  assert.deepEqual(manager.list()[0].commands, original);

  const replaced = nextChange(manager);
  manager.emitEvent("conversation.created", {});
  assert.deepEqual((await replaced).commands, [...original.slice(1), { ...original[0], description: "New" }]);
  const removed = nextChange(manager);
  manager.emitEvent("conversation.deleted", {});
  assert.deepEqual((await removed).commands, original.slice(1));

  await manager.setEnabled("example", false);
  assert.deepEqual(manager.list()[0].commands, []);
  await manager.setEnabled("example", true);
  assert.deepEqual(manager.list()[0].commands, original);
  const crashed = nextChange(manager);
  manager.child.kill();
  assert.deepEqual((await crashed).commands, []);
});

test("failed activation and reload never leak stale or partially registered commands", async (t) => {
  const source = `export default (ctx) => {
    ctx.commands.register({ name: "test", description: "Run tests", prompt: "Run tests" });
  }`;
  const { manager, main } = setup(t, source);
  await manager.waitReady();
  assert.equal(manager.list()[0].commands.length, 1);
  writeFileSync(main, `export default (ctx) => {
    ctx.commands.register({ name: "review", description: "Review", prompt: "Review changes" });
    ctx.commands.register({ name: "clear", description: "Missing scope" });
  }`);
  await manager.reload();
  const [plugin] = manager.list();
  assert.equal(plugin.status, "failed");
  assert.match(plugin.error, /harnessId/);
  assert.deepEqual(plugin.commands, []);
});

test("command validation bounds metadata, scope, templates and count", () => {
  const commands = new Map();
  const spec = { name: "test", description: "Run tests", harnessId: "example" };
  for (const invalid of [
    { name: "/test" }, { name: "a b" }, { name: "x".repeat(129) },
    { description: " " }, { description: "x".repeat(513) }, { hint: "x".repeat(257) },
    { harnessId: "" }, { harnessKind: "invalid scope" }, { harnessId: undefined },
    { prompt: " " }, { prompt: "  /test" }, { prompt: "x".repeat(4097) },
    { prompt: " {{args}} test" }, { prompt: "test {{args}} {{args}}" },
  ]) {
    assert.throws(() => addPluginCommand(commands, { ...spec, ...invalid }));
  }
  assert.equal(commands.size, 0);
  addPluginCommand(commands, spec);
  assert.throws(() => addPluginCommand(commands, spec), /重复/);
  for (let i = 1; i < MAX_PLUGIN_COMMANDS; i++) {
    addPluginCommand(commands, { ...spec, name: "test-" + i });
  }
  assert.throws(() => addPluginCommand(commands, { ...spec, name: "overflow" }), /上限/);
});
