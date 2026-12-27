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

/** Normalize tags from a catalog entry, tolerating partial or older metadata. */
export function getPluginMarketTags(entry: Pick<PluginMarketEntry, "tags">): string[] {
  return Array.isArray(entry.tags)
    ? entry.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
}

function normalizedQuery(query: string | undefined): string {
  return (query ?? "").trim().toLowerCase();
}

function matchesQuery(
  entry: PluginMarketEntry,
  query: string,
  locale: Locale,
): boolean {
  if (!query) return true;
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
  return haystack.includes(query);
}

function matchesMarketFilter(
  entry: PluginMarketEntry,
  filter: PluginMarketFilter,
): boolean {
  const locale = filter.locale ?? getLocale();
  if (!matchesQuery(entry, normalizedQuery(filter.query), locale)) return false;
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

/**
 * Count entries per category after applying search and tag filters. The
 * category filter itself is intentionally ignored so each category button can
 * still show how many matching entries it would contain.
 */
export function countPluginMarketCategories(
  entries: PluginMarketEntry[],
  filter: PluginMarketFilter = {},
): PluginMarketCategoryCounts {
  const counts: PluginMarketCategoryCounts = {
    all: 0,
    harness: 0,
    integrations: 0,
    appearance: 0,
    productivity: 0,
    other: 0,
  };
  const countFilter: PluginMarketFilter = {
    query: filter.query,
    tag: filter.tag,
    locale: filter.locale,
  };
  for (const entry of entries) {
    if (!matchesMarketFilter(entry, countFilter)) continue;
    counts.all += 1;
    counts[getPluginCategory(entry)] += 1;
  }
  return counts;
}

/** Installed, compatible plugins that have a newer version in the market. */
export function availablePluginUpdates(entries: PluginMarketEntry[]): PluginMarketEntry[] {
  return entries.filter((entry) => entry.installed && entry.updateAvailable && entry.compatible);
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
