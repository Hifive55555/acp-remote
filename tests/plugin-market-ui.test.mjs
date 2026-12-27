import test from "node:test";
import assert from "node:assert/strict";
import { organizePluginMarket } from "../src/lib/plugin-market.ts";

test("plugin market: installed plugins only appear in the installed list", () => {
  const available = { id: "available", installed: false };
  const stale = { id: "just-installed", installed: false };
  const alreadyInstalled = { id: "reported-installed", installed: true };
  const lists = organizePluginMarket([{ id: stale.id }], [available, stale, alreadyInstalled]);
  assert.deepEqual(lists.available, [available]);
  assert.equal(lists.updates.size, 0);
});

test("plugin market: pending updates belong to installed rows and keep compatibility details", () => {
  const plugins = [
    { id: "current", version: "1.0.0" },
    { id: "recently-updated", version: "2.0.0" },
    { id: "incompatible", version: "1.0.0" },
  ];
  const compatible = { id: "current", installedVersion: "1.0.0", updateAvailable: true, compatible: true };
  const stale = { ...compatible, id: "recently-updated" };
  const incompatible = { ...compatible, id: "incompatible", compatible: false };

  const lists = organizePluginMarket(plugins, [compatible, stale, incompatible]);
  assert.deepEqual(lists.available, []);
  assert.deepEqual([...lists.updates.values()], [compatible, incompatible]);
});
