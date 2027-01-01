import type { Connection, ServerProfile } from "./types";
import { SUPPORTED_LOCALES, t, translate } from "./i18n.ts";

const LOCAL_PROFILE_ID = "localhost";

type ProfileLike = Pick<ServerProfile, "id" | "mode" | "name" | "alias" | "host">;

export function isLocalProfile(profile: Partial<ProfileLike> | null | undefined): boolean {
  return Boolean(profile && (profile.mode === "local" || profile.id === LOCAL_PROFILE_ID));
}

/**
 * The localhost profile name is generated UI copy. Stored snapshots may still
 * carry either shipped default (or the raw "localhost" label), while any other
 * value is treated as a user customization.
 */
export function isDefaultLocalProfileName(name: unknown): boolean {
  if (typeof name !== "string") return true;
  const value = name.trim();
  if (!value) return true;
  if (value.toLowerCase() === "localhost") return true;
  return SUPPORTED_LOCALES.some(
    (locale) => translate(locale, "Local (localhost)") === value,
  );
}

export function profileDisplayName(
  profile: Partial<ProfileLike> | null | undefined,
  fallback = "",
): string {
  if (!profile) return fallback;
  if (isLocalProfile(profile)) {
    const name = typeof profile.name === "string" ? profile.name.trim() : "";
    if (name && !isDefaultLocalProfileName(name)) return name;
    return t("Local (localhost)");
  }
  const name = typeof profile.name === "string" ? profile.name.trim() : "";
  return name || profile.alias || profile.host || fallback;
}

export function connectionDisplayName(
  connection: Pick<Connection, "local" | "label" | "profileId"> | null | undefined,
  profile?: Partial<ProfileLike> | null,
  fallback = "",
): string {
  const local =
    Boolean(connection?.local) ||
    isLocalProfile(profile) ||
    connection?.profileId === LOCAL_PROFILE_ID;
  if (local) {
    const fromProfile = profile ? profileDisplayName(profile, "") : "";
    if (fromProfile) return fromProfile;
    const label = typeof connection?.label === "string" ? connection.label.trim() : "";
    if (label && !isDefaultLocalProfileName(label)) return label;
    return t("Local (localhost)");
  }
  return profileDisplayName(profile, "") || connection?.label || fallback;
}
