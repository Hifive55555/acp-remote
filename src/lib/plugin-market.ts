import type { PluginMarketEntry } from "./types";

/** Installed, compatible plugins that have a newer version in the market. */
export function availablePluginUpdates(entries: PluginMarketEntry[]): PluginMarketEntry[] {
  return entries.filter((entry) => entry.installed && entry.updateAvailable && entry.compatible);
}
