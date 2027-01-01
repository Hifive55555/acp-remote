import { t } from "./i18n.ts";

export type HarnessInstallLike = {
  phase?: string | null;
  label?: string | null;
  harnessId?: string | null;
  hostName?: string | null;
  profileId?: string | null;
  startedAt?: string | null;
};

export function harnessInstallLabel(entry: HarnessInstallLike): string {
  return entry.label || entry.harnessId || "Harness";
}

export function harnessInstallTarget(entry: HarnessInstallLike): string {
  return entry.hostName || entry.profileId || t("Unknown");
}

export function harnessInstallTitle(entry: HarnessInstallLike): string {
  const label = harnessInstallLabel(entry);
  const host = harnessInstallTarget(entry);
  switch (entry.phase) {
    case "queued":
      return t("Preparing {label} on {host}…", { label, host });
    case "preparing":
      return t("Preparing the Node.js runtime on {host}…", { host });
    case "verifying":
      return t("Verifying {label} on {host}…", { label, host });
    case "installing":
    default:
      return t("Installing {label} on {host}…", { label, host });
  }
}

export function harnessInstallElapsedSeconds(
  startedAt: string | null | undefined,
  now = Date.now(),
): number {
  const started = Date.parse(String(startedAt || ""));
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.floor((now - started) / 1000));
}
