import { Search, X } from "lucide-react";
import { t, type Locale } from "../lib/i18n";
import {
  PLUGIN_CATEGORIES,
  pluginCategoryLabel,
  type PluginCategoryFilter,
  type PluginMarketCategoryCounts,
} from "../lib/plugin-market";

export function PluginFilterBar({
  locale,
  query,
  category,
  tag,
  counts,
  showCategories,
  searchPlaceholder,
  searchAriaLabel,
  categoryAriaLabel,
  onQueryChange,
  onCategoryChange,
  onTagChange,
  onClearFilters,
}: {
  locale: Locale;
  query: string;
  category: PluginCategoryFilter;
  tag: string | null;
  counts: PluginMarketCategoryCounts;
  showCategories: boolean;
  searchPlaceholder: string;
  searchAriaLabel: string;
  categoryAriaLabel: string;
  onQueryChange: (value: string) => void;
  onCategoryChange: (category: PluginCategoryFilter) => void;
  onTagChange: (tag: string | null) => void;
  onClearFilters: () => void;
}) {
  const hasFilters = query.trim() !== "" || category !== "all" || tag !== null;
  const hasFilterChips = category !== "all" || tag !== null;
  return (
    <div className="plugin-filters">
      <div className="plugin-market-search">
        <Search size={14} aria-hidden="true" />
        <input
          className="input"
          type="search"
          value={query}
          placeholder={searchPlaceholder}
          aria-label={searchAriaLabel}
          onChange={(event) => onQueryChange(event.target.value)}
        />
        {query ? (
          <button
            type="button"
            className="icon-btn"
            onClick={() => onQueryChange("")}
            aria-label={t("Clear search")}
            data-tooltip={t("Clear search")}
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {showCategories && (counts.all > 0 || category !== "all") ? (
        <div
          className="plugin-market-categories"
          role="group"
          aria-label={categoryAriaLabel}
        >
          <button
            type="button"
            className={`plugin-category-filter${category === "all" ? " active" : ""}`}
            aria-pressed={category === "all"}
            onClick={() => onCategoryChange("all")}
          >
            {t("All")} <span className="plugin-category-count">{counts.all}</span>
          </button>
          {PLUGIN_CATEGORIES.map((item) => {
            const count = counts[item];
            if (count === 0 && category !== item) return null;
            return (
              <button
                type="button"
                key={item}
                data-guide={item === "harness" ? "market-harness" : undefined}
                className={`plugin-category-filter${category === item ? " active" : ""}`}
                aria-pressed={category === item}
                onClick={() => onCategoryChange(item)}
              >
                {pluginCategoryLabel(item, locale)}{" "}
                <span className="plugin-category-count">{count}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {hasFilters && hasFilterChips ? (
        <div className="plugin-market-active-filters">
          {tag ? (
            <button
              type="button"
              className="plugin-market-tag-filter"
              onClick={() => onTagChange(null)}
              aria-label={t("Clear tag filter: {tag}", { tag })}
            >
              #{tag}
              <X size={11} aria-hidden="true" />
            </button>
          ) : null}
          <button type="button" className="plugin-filter-clear" onClick={onClearFilters}>
            {t("Clear filters")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
