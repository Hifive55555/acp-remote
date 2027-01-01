import type { PluginInfo, PluginMarketEntry } from "./types";
import { getLocale, translate, type Locale } from "./i18n.ts";

/** Curated discovery categories, in the order shown by the market UI. */
export const PLUGIN_CATEGORIES = [
  "harness",
  "integrations",
  "appearance",
  "productivity",
  "other",
] as const;

export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];
export type PluginCategoryFilter = PluginCategory | "all";

/** English source strings used to localize each category. */
export const PLUGIN_CATEGORY_LABEL_KEYS: Record<PluginCategory, string> = {
  harness: "Harness",
  integrations: "Integrations",
  appearance: "Theme & appearance",
  productivity: "Productivity",
  other: "Other",
};

export type PluginMarketFilter = {
  /** Free-text search over name, id, description, publisher, tags, and category. */
  query?: string;
  /** Single category filter; "all" or missing means no category restriction. */
  category?: PluginCategoryFilter | null;
  /** Single tag filter; missing means no tag restriction. */
  tag?: string | null;
  /** Locale used for category-label matching; defaults to the active UI locale. */
  locale?: Locale;
};

export type PluginMarketCategoryCounts = { all: number } & Record<PluginCategory, number>;

/** Installed plugin plus the discovery metadata used for search and filters. */
export type InstalledPluginListing = {
  plugin: PluginInfo;
  market: PluginMarketEntry | null;
  category: PluginCategory;
  tags: string[];
};

export type InstalledPluginFilter = {
  /** Free-text search over the plugin and its discovery metadata. */
  query?: string;
  /** Single category filter; "all" or missing means no category restriction. */
  category?: PluginCategoryFilter | null;
  /** Single tag filter; missing means no tag restriction. */
  tag?: string | null;
  /** Locale used for category-label matching; defaults to the active UI locale. */
  locale?: Locale;
};

export function isPluginCategory(value: unknown): value is PluginCategory {
  return (
    typeof value === "string" &&
    (PLUGIN_CATEGORIES as readonly string[]).includes(value)
  );
}

/** Normalize a market entry's category, defaulting unknown/missing values to "other". */
export function getPluginCategory(
  entry: Pick<PluginMarketEntry, "category">,
): PluginCategory {
  return isPluginCategory(entry.category) ? entry.category : "other";
}

export function pluginCategoryLabel(
  category: PluginCategory,
  locale: Locale = getLocale(),
): string {
  return translate(locale, PLUGIN_CATEGORY_LABEL_KEYS[category]);
}

export type PluginSourceBadge = {
  kind: "development" | "official" | "market" | "local";
  label: string;
  publisher: string | null;
};

type PluginSourceInfo = {
  id?: string | null;
  source?: string | null;
  origin?: string | null;
  development?: unknown;
  publisher?: { name?: string | null } | null;
  market?: { official?: boolean } | null;
};

type PluginMarketSourceInfo = {
  publisher?: { name?: string | null } | null;
  official?: boolean;
} | null | undefined;

function publisherDisplayName(
  publisher: { name?: string | null } | null | undefined,
): string | null {
  const name = typeof publisher?.name === "string" ? publisher.name.trim() : "";
  return name || null;
}

/**
 * Resolve the source badge shown on an installed plugin card. Market installs
 * display their publisher instead of being mislabeled as local, while local
 * folders/archives keep the local label. Catalog metadata and the legacy
 * official.* namespace cover plugins installed before provenance was stored.
 */
export function pluginSourceBadge(
  plugin: PluginSourceInfo,
  market?: PluginMarketSourceInfo,
  locale: Locale = getLocale(),
): PluginSourceBadge {
  const publisher =
    publisherDisplayName(plugin.publisher) ?? publisherDisplayName(market?.publisher);
  if (plugin.development) {
    return { kind: "development", label: translate(locale, "Development"), publisher };
  }
  const origin = typeof plugin.origin === "string" ? plugin.origin : null;
  if (plugin.source === "official" || origin === "official") {
    return { kind: "official", label: translate(locale, "Official"), publisher };
  }
  if (origin === "development") {
    return { kind: "development", label: translate(locale, "Development"), publisher };
  }
  if (origin === "package") {
    return { kind: "local", label: translate(locale, "Local source"), publisher };
  }
  const marketInfo = plugin.market ?? null;
  // Older snapshots reported legacy market installs as origin:"local", so
  // only treat that as final when neither the catalog entry nor the official.*
  // namespace identifies the plugin as a market install.
  const legacyOfficialMarket =
    (origin === null || origin === "local") &&
    !market &&
    !marketInfo &&
    typeof plugin.id === "string" &&
    plugin.id.startsWith("official.");
  const catalogMarket = origin !== "package" && Boolean(market || marketInfo);
  if (origin === "market" || catalogMarket || legacyOfficialMarket) {
    const official =
      marketInfo && typeof marketInfo.official === "boolean"
        ? marketInfo.official
        : market?.official === true;
    if (official) {
      return {
        kind: "market",
        label: publisher
          ? translate(locale, "Official market · {publisher}", { publisher })
          : translate(locale, "Official market"),
        publisher,
      };
    }
    return {
      kind: "market",
      label: publisher
        ? translate(locale, "Plugin market · {publisher}", { publisher })
        : translate(locale, "Plugin market"),
      publisher,
    };
  }
  return { kind: "local", label: translate(locale, "Local source"), publisher };
}

/** Normalize tags from a catalog entry, tolerating partial or older metadata. */
export function getPluginMarketTags(entry: Pick<PluginMarketEntry, "tags">): string[] {
  return Array.isArray(entry.tags)
    ? entry.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
}

/** Split a search query into lowercase terms; all terms must match (AND). */
export function pluginSearchTerms(query: string | undefined): string[] {
  return (query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesQuery(
  entry: PluginMarketEntry,
  query: string,
  locale: Locale,
): boolean {
  const terms = pluginSearchTerms(query);
  if (terms.length === 0) return true;
  const category = getPluginCategory(entry);
  const haystack = [
    entry.name,
    entry.id,
    entry.description,
    entry.publisher?.name ?? "",
    ...getPluginMarketTags(entry),
    pluginCategoryLabel(category, locale),
  ]
    .join("\n")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function matchesMarketFilter(
  entry: PluginMarketEntry,
  filter: PluginMarketFilter,
): boolean {
  const locale = filter.locale ?? getLocale();
  if (!matchesQuery(entry, filter.query ?? "", locale)) return false;
  if (filter.tag && !getPluginMarketTags(entry).includes(filter.tag)) return false;
  if (
    filter.category &&
    filter.category !== "all" &&
    getPluginCategory(entry) !== filter.category
  ) {
    return false;
  }
  return true;
}

/** Filter installable market entries by search, category, and tag (AND). */
export function filterPluginMarketEntries(
  entries: PluginMarketEntry[],
  filter: PluginMarketFilter = {},
): PluginMarketEntry[] {
  return entries.filter((entry) => matchesMarketFilter(entry, filter));
}

const SEARCH_FIELD_WEIGHTS = {
  name: 100,
  id: 55,
  tag: 40,
  publisher: 30,
  category: 18,
  description: 12,
} as const;

function fieldMatchQuality(text: string, term: string): number {
  const value = text.trim().toLowerCase();
  if (!value) return 0;
  const index = value.indexOf(term);
  if (index < 0) return 0;
  if (value === term) return 4;
  if (index === 0) return 3;
  if (/[\s\-_./:#]/.test(value.charAt(index - 1))) return 2;
  return 1;
}

function searchScore(fields: ReadonlyArray<readonly [string, number]>, query: string): number {
  const terms = pluginSearchTerms(query);
  if (terms.length === 0) return 0;
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const [text, weight] of fields) {
      const quality = fieldMatchQuality(text, term);
      if (quality) best = Math.max(best, quality * weight);
    }
    if (!best) return -1;
    total += best;
  }
  // Prefer an exact or prefix match on the complete query (typically a name).
  const phrase = terms.join(" ");
  for (const [text, weight] of fields) {
    const value = text.trim().toLowerCase();
    if (!value) continue;
    if (value === phrase) total += weight * 4;
    else if (value.startsWith(phrase)) total += weight * 2;
  }
  return total;
}

function marketEntryFields(
  entry: PluginMarketEntry,
  locale: Locale,
): Array<[string, number]> {
  return [
    [entry.name, SEARCH_FIELD_WEIGHTS.name],
    [entry.id, SEARCH_FIELD_WEIGHTS.id],
    ...getPluginMarketTags(entry).map(
      (tag): [string, number] => [tag, SEARCH_FIELD_WEIGHTS.tag],
    ),
    [entry.publisher?.name ?? "", SEARCH_FIELD_WEIGHTS.publisher],
    [
      pluginCategoryLabel(getPluginCategory(entry), locale),
      SEARCH_FIELD_WEIGHTS.category,
    ],
    [entry.description ?? "", SEARCH_FIELD_WEIGHTS.description],
  ];
}

/**
 * Filter and relevance-rank market entries. Without a query the input order is
 * preserved; with one, name hits outrank tags/description hits and exact or
 * prefix name matches float to the top.
 */
export function searchPluginMarketEntries(
  entries: PluginMarketEntry[],
  filter: PluginMarketFilter = {},
): PluginMarketEntry[] {
  const matching = entries.filter((entry) => matchesMarketFilter(entry, filter));
  if (pluginSearchTerms(filter.query).length === 0) return matching;
  const locale = filter.locale ?? getLocale();
  return matching
    .map((entry, index) => ({
      entry,
      index,
      score: searchScore(marketEntryFields(entry, locale), filter.query ?? ""),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.name.length - b.entry.name.length ||
        a.index - b.index,
    )
    .map((item) => item.entry);
}

function matchesInstalledQuery(
  listing: InstalledPluginListing,
  query: string,
  locale: Locale,
): boolean {
  const terms = pluginSearchTerms(query);
  if (terms.length === 0) return true;
  const { plugin, market, category, tags } = listing;
  const haystack = [
    plugin.name,
    plugin.id,
    plugin.description,
    market?.publisher?.name ?? "",
    ...tags,
    pluginCategoryLabel(category, locale),
  ]
    .join("\n")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function matchesInstalledFilter(
  listing: InstalledPluginListing,
  filter: InstalledPluginFilter,
): boolean {
  const locale = filter.locale ?? getLocale();
  if (!matchesInstalledQuery(listing, filter.query ?? "", locale)) return false;
  if (filter.tag && !listing.tags.includes(filter.tag)) return false;
  if (
    filter.category &&
    filter.category !== "all" &&
    listing.category !== filter.category
  ) {
    return false;
  }
  return true;
}

/**
 * Resolve discovery metadata for installed plugins. The plugin manifest is
 * authoritative; plugins installed before metadata existed (or a local catalog
 * fallback) borrow the matching market entry. Unknown plugins stay in "other".
 */
export function resolveInstalledPlugins(
  plugins: PluginInfo[],
  entries: PluginMarketEntry[],
): InstalledPluginListing[] {
  const marketById = new Map(entries.map((entry) => [entry.id, entry]));
  return plugins.map((plugin) => {
    const market = marketById.get(plugin.id) ?? null;
    const category = plugin.category
      ? getPluginCategory(plugin)
      : market
        ? getPluginCategory(market)
        : "other";
    const declaredTags = getPluginMarketTags(plugin);
    const tags = declaredTags.length
      ? declaredTags
      : market
        ? getPluginMarketTags(market)
        : [];
    return { plugin, market, category, tags };
  });
}

/** Filter installed plugins by search, category, and tag (AND). */
export function filterInstalledPlugins(
  listings: InstalledPluginListing[],
  filter: InstalledPluginFilter = {},
): InstalledPluginListing[] {
  return listings.filter((listing) => matchesInstalledFilter(listing, filter));
}

function installedFields(
  listing: InstalledPluginListing,
  locale: Locale,
): Array<[string, number]> {
  const { plugin, market, category, tags } = listing;
  return [
    [plugin.name, SEARCH_FIELD_WEIGHTS.name],
    [market?.name ?? "", SEARCH_FIELD_WEIGHTS.name],
    [plugin.id, SEARCH_FIELD_WEIGHTS.id],
    ...tags.map((tag): [string, number] => [tag, SEARCH_FIELD_WEIGHTS.tag]),
    [
      plugin.publisher?.name ?? market?.publisher?.name ?? "",
      SEARCH_FIELD_WEIGHTS.publisher,
    ],
    [pluginCategoryLabel(category, locale), SEARCH_FIELD_WEIGHTS.category],
    [plugin.description ?? "", SEARCH_FIELD_WEIGHTS.description],
    [market?.description ?? "", SEARCH_FIELD_WEIGHTS.description],
  ];
}

/** Filter and relevance-rank installed plugins with the same scoring as the market. */
export function searchInstalledPlugins(
  listings: InstalledPluginListing[],
  filter: InstalledPluginFilter = {},
): InstalledPluginListing[] {
  const matching = listings.filter((listing) => matchesInstalledFilter(listing, filter));
  if (pluginSearchTerms(filter.query).length === 0) return matching;
  const locale = filter.locale ?? getLocale();
  return matching
    .map((listing, index) => ({
      listing,
      index,
      score: searchScore(installedFields(listing, locale), filter.query ?? ""),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.listing.plugin.name.length - b.listing.plugin.name.length ||
        a.index - b.index,
    )
    .map((item) => item.listing);
}

function countCategories<T>(
  entries: T[],
  matches: (entry: T) => boolean,
  categoryOf: (entry: T) => PluginCategory,
): PluginMarketCategoryCounts {
  const counts: PluginMarketCategoryCounts = {
    all: 0,
    harness: 0,
    integrations: 0,
    appearance: 0,
    productivity: 0,
    other: 0,
  };
  for (const entry of entries) {
    if (!matches(entry)) continue;
    counts.all += 1;
    counts[categoryOf(entry)] += 1;
  }
  return counts;
}

/**
 * Count entries per category after applying search and tag filters. The
 * category filter itself is intentionally ignored so each category button can
 * still show how many matching entries it would contain.
 */
export function countPluginMarketCategories(
  entries: PluginMarketEntry[],
  filter: PluginMarketFilter = {},
): PluginMarketCategoryCounts {
  const countFilter: PluginMarketFilter = {
    query: filter.query,
    tag: filter.tag,
    locale: filter.locale,
  };
  return countCategories(
    entries,
    (entry) => matchesMarketFilter(entry, countFilter),
    getPluginCategory,
  );
}

/** Count installed plugins per category using the same query/tag rules. */
export function countInstalledPluginCategories(
  listings: InstalledPluginListing[],
  filter: InstalledPluginFilter = {},
): PluginMarketCategoryCounts {
  const countFilter: InstalledPluginFilter = {
    query: filter.query,
    tag: filter.tag,
    locale: filter.locale,
  };
  return countCategories(
    listings,
    (listing) => matchesInstalledFilter(listing, countFilter),
    (listing) => listing.category,
  );
}

/** Installed, compatible plugins that have a newer version in the market. */
export function availablePluginUpdates(entries: PluginMarketEntry[]): PluginMarketEntry[] {
  return entries.filter((entry) => entry.installed && entry.updateAvailable && entry.compatible);
}

/** One-click update target: compatible installed entries from the resolved update map. */
export function batchPluginUpdateTargets(
  entries: Iterable<PluginMarketEntry>,
): PluginMarketEntry[] {
  return [...entries].filter(
    (entry) => entry.installed && entry.updateAvailable && entry.compatible,
  );
}

export type PluginUpdateOutcomeStatus = "updated" | "skipped" | "failed";

export function pluginUpdateBatchSummary(
  outcomes: readonly { status: PluginUpdateOutcomeStatus }[],
): { updated: number; skipped: number; failed: number; total: number } {
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  for (const outcome of outcomes) {
    if (outcome.status === "updated") updated += 1;
    else if (outcome.status === "skipped") skipped += 1;
    else failed += 1;
  }
  return { updated, skipped, failed, total: outcomes.length };
}

export function organizePluginMarket(plugins: PluginInfo[], entries: PluginMarketEntry[]) {
  const installed = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const updates = new Map<string, PluginMarketEntry>();
  const available: PluginMarketEntry[] = [];

  for (const entry of entries) {
    const plugin = installed.get(entry.id);
    if (plugin) {
      // Avoid offering a stale update while the installed snapshot is newer
      // than the catalog, including just after a successful upgrade.
      if (entry.updateAvailable && entry.installedVersion === plugin.version) {
        updates.set(entry.id, entry);
      }
    } else if (!entry.installed) {
      available.push(entry);
    }
  }

  return { updates, available };
}
