import type { PluginInfo, PluginMarketEntry } from "./types";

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
