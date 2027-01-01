import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginManager } from "../electron/lib/plugins.mjs";
import {
  batchPluginUpdateTargets,
  countInstalledPluginCategories,
  countPluginMarketCategories,
  filterInstalledPlugins,
  filterPluginMarketEntries,
  getPluginCategory,
  getPluginMarketTags,
  organizePluginMarket,
  pluginUpdateBatchSummary,
  PLUGIN_CATEGORIES,
  pluginCategoryLabel,
  pluginSourceBadge,
  resolveInstalledPlugins,
  searchInstalledPlugins,
  searchPluginMarketEntries,
} from "../src/lib/plugin-market.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

function marketEntry(overrides = {}) {
  return {
    id: "plugin",
    name: "Plugin",
    version: "1.0.0",
    description: "",
    category: "other",
    tags: [],
    apiVersion: 1,
    permissions: [],
    publisher: { id: "publisher", name: "Publisher", url: null },
    homepage: null,
    license: null,
    changelog: null,
    publishedAt: null,
    installed: false,
    installedVersion: null,
    enabled: false,
    installedStatus: null,
    updateAvailable: false,
    compatible: true,
    incompatibleReason: null,
    ...overrides,
  };
}

function installedPlugin(overrides = {}) {
  return {
    id: "plugin",
    name: "Plugin",
    version: "1.0.0",
    description: "",
    source: "user",
    dir: "/tmp/plugin",
    apiVersion: 1,
    permissions: [],
    enabled: true,
    panels: [],
    valid: true,
    status: "active",
    error: null,
    ...overrides,
  };
}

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

test("plugin market: batch update targets skip incompatible and non-update entries", () => {
  const entries = [
    marketEntry({ id: "one", installed: true, updateAvailable: true, compatible: true }),
    marketEntry({ id: "incompatible", installed: true, updateAvailable: true, compatible: false }),
    marketEntry({ id: "current", installed: true, updateAvailable: false, compatible: true }),
    marketEntry({ id: "new", installed: false, updateAvailable: false, compatible: true }),
  ];
  assert.deepEqual(
    batchPluginUpdateTargets(entries).map((entry) => entry.id),
    ["one"],
  );
  assert.deepEqual(pluginUpdateBatchSummary([]), {
    updated: 0,
    skipped: 0,
    failed: 0,
    total: 0,
  });
  assert.deepEqual(
    pluginUpdateBatchSummary([
      { status: "updated" },
      { status: "failed" },
      { status: "updated" },
      { status: "skipped" },
    ]),
    { updated: 2, skipped: 1, failed: 1, total: 4 },
  );
});

test("plugin market: category order is stable", () => {
  assert.deepEqual([...PLUGIN_CATEGORIES], [
    "harness",
    "integrations",
    "appearance",
    "productivity",
    "other",
  ]);
});

test("plugin market: category, tag, and search filters combine with AND", () => {
  const codex = marketEntry({
    id: "official.harness-codex",
    name: "Codex ACP",
    description: "OpenAI coding agent",
    category: "harness",
    tags: ["codex", "openai", "cli"],
    publisher: { name: "ACP Remote" },
  });
  const theme = marketEntry({
    id: "official.theme-new-year",
    name: "过年主题色",
    description: "春节配色",
    category: "appearance",
    tags: ["festival", "light"],
    publisher: { name: "ACP Remote" },
  });
  const router = marketEntry({
    id: "official.smartrouter",
    name: "SmartRouter",
    description: "Gateway for multiple models",
    category: "integrations",
    tags: ["gateway", "multi-model"],
    publisher: { name: "Quanta" },
  });
  const entries = [codex, theme, router];

  assert.deepEqual(
    filterPluginMarketEntries(entries, { category: "harness" }).map((entry) => entry.id),
    [codex.id],
  );
  assert.deepEqual(
    filterPluginMarketEntries(entries, { tag: "gateway" }).map((entry) => entry.id),
    [router.id],
  );
  assert.deepEqual(
    filterPluginMarketEntries(entries, {
      query: "OPENAI",
      category: "harness",
      tag: "codex",
    }).map((entry) => entry.id),
    [codex.id],
  );
  assert.deepEqual(
    filterPluginMarketEntries(entries, { query: "openai", category: "appearance" }),
    [],
  );
});

test("plugin market: search matches every metadata field case-insensitively", () => {
  const codex = marketEntry({
    id: "official.harness-codex",
    name: "Codex ACP",
    description: "OpenAI coding agent",
    category: "harness",
    tags: ["codex", "openai"],
    publisher: { name: "ACP Remote" },
  });
  const theme = marketEntry({
    id: "official.theme-new-year",
    name: "过年主题色",
    description: "春节配色",
    category: "appearance",
    tags: ["festival"],
    publisher: { name: "ACP Remote" },
  });
  const router = marketEntry({
    id: "official.smartrouter",
    name: "SmartRouter",
    description: "Gateway for multiple models",
    category: "integrations",
    tags: ["gateway"],
    publisher: { name: "Quanta" },
  });
  const entries = [codex, theme, router];
  const ids = (query) =>
    filterPluginMarketEntries(entries, { query, locale: "en" }).map((entry) => entry.id);

  assert.deepEqual(ids("CODEX"), [codex.id]);
  assert.deepEqual(ids("official.theme"), [theme.id]);
  assert.deepEqual(ids("配色"), [theme.id]);
  assert.deepEqual(ids("quanta"), [router.id]);
  assert.deepEqual(ids("festival"), [theme.id]);
  assert.deepEqual(ids("HARNESS"), [codex.id]);
});

test("plugin market: search uses the active locale's category label", () => {
  const theme = marketEntry({ category: "appearance", name: "Annual theme" });

  assert.equal(pluginCategoryLabel("appearance", "zh-CN"), "主题外观");
  assert.equal(pluginCategoryLabel("appearance", "en"), "Theme & appearance");
  assert.deepEqual(
    filterPluginMarketEntries([theme], { query: "主题外观", locale: "zh-CN" }),
    [theme],
  );
  assert.deepEqual(
    filterPluginMarketEntries([theme], { query: "APPEARANCE", locale: "en" }),
    [theme],
  );
});

test("plugin market: search is token-based and ranks name matches over descriptions", () => {
  const descriptor = marketEntry({
    id: "official.helper",
    name: "Helper",
    description: "Works with Codex ACP workflows",
    category: "productivity",
  });
  const codex = marketEntry({
    id: "official.harness-codex",
    name: "Codex ACP",
    description: "OpenAI coding agent",
    category: "harness",
    tags: ["cli", "openai"],
  });
  const entries = [descriptor, codex];

  // Terms may appear out of order and across different fields.
  assert.deepEqual(
    filterPluginMarketEntries(entries, { query: "acp codex", locale: "en" }).map((e) => e.id),
    [descriptor.id, codex.id],
  );
  assert.deepEqual(
    filterPluginMarketEntries(entries, { query: "cli openai", locale: "en" }).map((e) => e.id),
    [codex.id],
  );

  // Relevance ranking prefers the name match over a description mention.
  assert.deepEqual(
    searchPluginMarketEntries(entries, { query: "codex", locale: "en" }).map((e) => e.id),
    [codex.id, descriptor.id],
  );
  assert.deepEqual(
    searchPluginMarketEntries(entries, { query: "codex", locale: "en", category: "harness" }).map(
      (e) => e.id,
    ),
    [codex.id],
  );
});

test("plugin market: installed search uses the same token and relevance rules", () => {
  const codex = installedPlugin({
    id: "official.harness-codex",
    name: "Codex ACP",
    category: "harness",
    tags: ["openai"],
    description: "OpenAI coding agent",
  });
  const helper = installedPlugin({
    id: "user.helper",
    name: "Helper",
    description: "Codex ACP companion",
    category: "productivity",
  });
  const listings = resolveInstalledPlugins([helper, codex], []);
  assert.deepEqual(
    searchInstalledPlugins(listings, { query: "acp codex", locale: "en" }).map(
      (listing) => listing.plugin.id,
    ),
    [codex.id, helper.id],
  );
  assert.deepEqual(
    searchInstalledPlugins(listings, { query: "openai", locale: "en" }).map(
      (listing) => listing.plugin.id,
    ),
    [codex.id],
  );
});

test("plugin market: partial or unknown metadata falls back safely", () => {
  assert.equal(getPluginCategory({}), "other");
  assert.equal(getPluginCategory({ category: "mystery" }), "other");
  assert.equal(getPluginCategory({ category: "harness" }), "harness");
  assert.deepEqual(getPluginMarketTags({}), []);
  assert.deepEqual(getPluginMarketTags({ tags: ["cli", 3, null, "openai"] }), ["cli", "openai"]);

  const legacy = marketEntry({ id: "legacy", category: undefined, tags: undefined });
  assert.deepEqual(
    filterPluginMarketEntries([legacy], { category: "other" }).map((entry) => entry.id),
    ["legacy"],
  );
  assert.deepEqual(filterPluginMarketEntries([legacy], { tag: "cli" }), []);
});

test("plugin market: category counts use search and tag but ignore the selected category", () => {
  const entries = [
    marketEntry({
      id: "codex",
      name: "Codex ACP",
      category: "harness",
      tags: ["codex", "openai"],
    }),
    marketEntry({ id: "another-harness", name: "Another CLI", category: "harness", tags: ["cli"] }),
    marketEntry({ id: "router", name: "SmartRouter", category: "integrations", tags: ["gateway"] }),
    marketEntry({ id: "theme", name: "Annual theme", category: "appearance", tags: ["festival"] }),
    marketEntry({ id: "title", name: "Auto title", category: "productivity" }),
    marketEntry({ id: "legacy", name: "Legacy", category: undefined, tags: undefined }),
  ];
  const counts = (filter) => countPluginMarketCategories(entries, { locale: "en", ...filter });
  const expectedAll = {
    all: 6,
    harness: 2,
    integrations: 1,
    appearance: 1,
    productivity: 1,
    other: 1,
  };

  assert.deepEqual(counts(), expectedAll);
  assert.deepEqual(counts({ query: "codex" }), {
    all: 1,
    harness: 1,
    integrations: 0,
    appearance: 0,
    productivity: 0,
    other: 0,
  });
  assert.deepEqual(counts({ tag: "gateway" }), {
    all: 1,
    harness: 0,
    integrations: 1,
    appearance: 0,
    productivity: 0,
    other: 0,
  });
  assert.deepEqual(counts({ query: "codex", category: "appearance" }), {
    all: 1,
    harness: 1,
    integrations: 0,
    appearance: 0,
    productivity: 0,
    other: 0,
  });
});

test("installed plugins: manifest metadata and market metadata combine for filtering", () => {
  const theme = installedPlugin({
    id: "official.theme-new-year",
    name: "过年主题色",
    description: "春节配色",
    category: "appearance",
    tags: ["festival", "light"],
  });
  const legacyHarness = installedPlugin({
    id: "official.harness-codex",
    name: "Codex ACP",
    description: "OpenAI coding agent",
  });
  const router = installedPlugin({
    id: "official.smartrouter",
    name: "SmartRouter",
    description: "Gateway for multiple models",
    category: "integrations",
    tags: ["gateway", "multi-model"],
  });
  const local = installedPlugin({
    id: "user.local-helper",
    name: "Local helper",
    description: "A local plugin",
  });
  const catalog = [
    marketEntry({
      id: legacyHarness.id,
      name: legacyHarness.name,
      category: "harness",
      tags: ["codex", "openai"],
      publisher: { name: "ACP Remote" },
    }),
  ];
  const listings = resolveInstalledPlugins([theme, legacyHarness, router, local], catalog);
  const byId = new Map(listings.map((listing) => [listing.plugin.id, listing]));

  assert.equal(byId.get(theme.id).category, "appearance");
  assert.deepEqual(byId.get(theme.id).tags, ["festival", "light"]);
  assert.equal(byId.get(legacyHarness.id).category, "harness");
  assert.deepEqual(byId.get(legacyHarness.id).tags, ["codex", "openai"]);
  assert.deepEqual(byId.get(legacyHarness.id).market, catalog[0]);
  assert.equal(byId.get(router.id).category, "integrations");
  assert.equal(byId.get(local.id).category, "other");
  assert.deepEqual(byId.get(local.id).tags, []);

  const ids = (filter) =>
    filterInstalledPlugins(listings, { locale: "en", ...filter }).map(
      (listing) => listing.plugin.id,
    );
  assert.deepEqual(ids({ category: "harness" }), [legacyHarness.id]);
  assert.deepEqual(ids({ tag: "gateway" }), [router.id]);
  assert.deepEqual(ids({ query: "OPENAI" }), [legacyHarness.id]);
  assert.deepEqual(ids({ query: "quanta" }), []);
  assert.deepEqual(ids({ query: "acp remote" }), [legacyHarness.id]);
  assert.deepEqual(ids({ query: "主题外观", locale: "zh-CN" }), [theme.id]);
  assert.deepEqual(ids({ query: "gateway", category: "appearance" }), []);
  assert.deepEqual(
    ids({ query: "gateway", category: "integrations", tag: "gateway" }),
    [router.id],
  );
});

test("installed plugins: category counts use search and tag but ignore the selected category", () => {
  const listings = resolveInstalledPlugins(
    [
      installedPlugin({ id: "codex", name: "Codex ACP", category: "harness", tags: ["openai"] }),
      installedPlugin({ id: "router", name: "SmartRouter", category: "integrations", tags: ["gateway"] }),
      installedPlugin({ id: "theme", name: "Theme", category: "appearance" }),
      installedPlugin({ id: "legacy", name: "Legacy", description: "codex helper" }),
    ],
    [],
  );
  const counts = (filter) =>
    countInstalledPluginCategories(listings, { locale: "en", ...filter });

  assert.deepEqual(counts(), {
    all: 4,
    harness: 1,
    integrations: 1,
    appearance: 1,
    productivity: 0,
    other: 1,
  });
  assert.deepEqual(counts({ query: "codex" }), {
    all: 2,
    harness: 1,
    integrations: 0,
    appearance: 0,
    productivity: 0,
    other: 1,
  });
  assert.deepEqual(counts({ tag: "gateway", category: "harness" }), {
    all: 1,
    harness: 0,
    integrations: 1,
    appearance: 0,
    productivity: 0,
    other: 0,
  });
});

test("installed plugins: source badge shows market publisher instead of local", () => {
  const officialMarket = {
    id: "official.harness-dsh",
    source: "user",
    origin: "market",
    publisher: { id: "acp-remote", name: "ACP Remote", url: null },
    market: { url: "https://extension.hi55555.cn/index.json", official: true },
  };
  assert.deepEqual(pluginSourceBadge(officialMarket, null, "zh-CN"), {
    kind: "market",
    label: "官方市场 · ACP Remote",
    publisher: "ACP Remote",
  });
  assert.equal(pluginSourceBadge(officialMarket, null, "en").label, "Official market · ACP Remote");

  const customMarket = {
    id: "third.party",
    source: "user",
    origin: "market",
    publisher: { id: "quanta", name: "Quanta", url: null },
    market: { url: "https://example.test/index.json", official: false },
  };
  assert.deepEqual(pluginSourceBadge(customMarket, null, "zh-CN"), {
    kind: "market",
    label: "插件市场 · Quanta",
    publisher: "Quanta",
  });
  assert.equal(pluginSourceBadge(customMarket, null, "en").label, "Plugin market · Quanta");

  assert.equal(
    pluginSourceBadge({ ...officialMarket, publisher: null }, null, "zh-CN").label,
    "官方市场",
  );
  assert.equal(
    pluginSourceBadge({ ...officialMarket, publisher: null }, null, "en").label,
    "Official market",
  );
  assert.equal(
    pluginSourceBadge({ ...customMarket, publisher: null }, null, "zh-CN").label,
    "插件市场",
  );
  assert.equal(
    pluginSourceBadge({ ...customMarket, publisher: null }, null, "en").label,
    "Plugin market",
  );

  // Legacy market installs predate persisted provenance: fall back to the
  // matched catalog entry, or at least the official.* market namespace.
  const legacy = { id: "official.theme-dsh", source: "user" };
  const catalogEntry = marketEntry({
    id: legacy.id,
    publisher: { id: "acp-remote", name: "ACP Remote", url: null },
    official: true,
  });
  assert.equal(
    pluginSourceBadge(legacy, catalogEntry, "zh-CN").label,
    "官方市场 · ACP Remote",
  );
  assert.equal(pluginSourceBadge(legacy, null, "zh-CN").label, "插件市场");
  assert.equal(
    pluginSourceBadge({ ...legacy, origin: "local" }, null, "zh-CN").label,
    "插件市场",
  );
  assert.equal(
    pluginSourceBadge({ ...legacy, origin: "local" }, catalogEntry, "zh-CN").label,
    "官方市场 · ACP Remote",
  );

  // Local folders/archives, bundled official plugins, and development folders
  // keep their distinct labels.
  assert.equal(
    pluginSourceBadge({ id: "test.local", source: "user", origin: "local" }, null, "zh-CN").label,
    "本地",
  );
  assert.equal(
    pluginSourceBadge({ id: "test.package", source: "user", origin: "package" }, null, "en").label,
    "Local source",
  );
  assert.equal(
    pluginSourceBadge({ id: "test.official", source: "official" }, null, "zh-CN").label,
    "官方",
  );
  assert.equal(
    pluginSourceBadge(
      { id: "test.dev", source: "user", origin: "development", development: { path: "/tmp/dev" } },
      null,
      "en",
    ).label,
    "Development",
  );
});

test("installed plugins: legacy plugin snapshot without installInfo resolves to market source", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-legacy-market-ui-"));
  const pluginDir = join(stateDir, "plugins", "official.theme-dsh");
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      id: "official.theme-dsh",
      name: "DSH Default Theme",
      version: "0.1.2",
      description: "Legacy installed theme",
      apiVersion: 1,
      main: "index.mjs",
    }),
  );
  writeFileSync(join(pluginDir, "index.mjs"), "export default function activate() {}\n");
  // Old version state: enabled only, without installInfo provenance.
  writeFileSync(
    join(stateDir, "plugins.json"),
    JSON.stringify({ version: 1, enabled: { "official.theme-dsh": true } }),
  );
  const marketUrl = "http://127.0.0.1:45527/index.json";
  const marketDocument = {
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    plugins: [
      {
        id: "official.theme-dsh",
        name: "DeepSeek Themes",
        version: "0.1.2",
        description: "DeepSeek theme",
        apiVersion: 1,
        permissions: [],
        publisher: {
          id: "acp-remote",
          name: "ACP Remote",
          url: "https://github.com/Hifive55555/acp-remote",
        },
        download: {
          url: "packages/official.theme-dsh-0.1.2.tar.gz",
          sha256: "a".repeat(64),
          size: 1,
        },
      },
    ],
  };
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0-beta.13",
    marketUrl,
    locale: "zh-CN",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => marketDocument,
      headers: { get: () => null },
    }),
  });
  t.after(() => manager.dispose());
  manager.load();
  await manager.waitReady();

  // Even before the catalog is fetched, the legacy official.* plugin is a
  // market install (not a local plugin).
  let plugin = manager.list().find((item) => item.id === "official.theme-dsh");
  assert.equal(plugin.origin, "market");
  assert.equal(plugin.publisher, null);
  assert.deepEqual(plugin.market, { url: marketUrl, official: false });
  assert.equal(
    pluginSourceBadge(plugin, null, "zh-CN").label,
    "插件市场",
  );

  // The settings page fetches the catalog; the same real PluginManager.list()
  // snapshot must then resolve publisher metadata from the matching entry.
  const market = await manager.listPluginMarket();
  assert.equal(market.ok, true, market.error);
  plugin = manager.list().find((item) => item.id === "official.theme-dsh");
  assert.equal(plugin.origin, "market");
  assert.deepEqual(plugin.publisher, {
    id: "acp-remote",
    name: "ACP Remote",
    url: "https://github.com/Hifive55555/acp-remote",
  });
  assert.deepEqual(plugin.market, { url: marketUrl, official: false });

  const [listing] = resolveInstalledPlugins(manager.list(), market.plugins);
  assert.equal(
    pluginSourceBadge(listing.plugin, listing.market, "zh-CN").label,
    "插件市场 · ACP Remote",
  );
  assert.equal(
    pluginSourceBadge(listing.plugin, listing.market, "en").label,
    "Plugin market · ACP Remote",
  );
  // A stale snapshot that still reports origin:"local" must also prefer the
  // matching catalog entry over the local fallback.
  assert.equal(
    pluginSourceBadge(
      { ...plugin, origin: "local", publisher: null, market: null },
      listing.market,
      "zh-CN",
    ).label,
    "插件市场 · ACP Remote",
  );
});

test("plugin market UI keeps one shared search filter across Discover and Installed", () => {
  const page = readFileSync(
    new URL("../src/components/PluginSettingsPage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /const \[filterQuery, setFilterQuery\] = useState\(""\)/);
  assert.match(page, /const \[filterCategory, setFilterCategory\] = useState<PluginCategoryFilter>\("all"\)/);
  assert.match(page, /const \[filterTag, setFilterTag\] = useState<string \| null>\(null\)/);
  // One filter bar serves both tabs, so switching tabs does not unmount it or reset the query.
  assert.match(page, /tab === "market" \|\| \(tab === "installed" && plugins\.length > 0\)/);
  assert.doesNotMatch(page, /clearMarketFilters|clearInstalledFilters/);
  // Installing from the market must not wipe the active search/filter state.
  assert.doesNotMatch(page, /setFilterQuery\(""\)[\s\S]{0,120}runMarketAction/);
});
