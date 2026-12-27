// Pure helpers for declarative plugin panel forms. Plugin views arrive from
// the trusted extension host without schema validation, so the renderer
// normalizes fields before rendering. Keeping this here lets select-field
// behavior (string values, required checks) be tested without mounting React.

import type { PluginPanelField, PluginPanelFieldOption } from "./types";

export type PluginPanelFieldType = NonNullable<PluginPanelField["type"]>;

const FIELD_TYPES = new Set<PluginPanelFieldType>(["text", "password", "textarea", "select"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Options for a select field: only string `{ value, label }` pairs survive. */
export function normalizePluginPanelOptions(raw: unknown): PluginPanelFieldOption[] {
  if (!Array.isArray(raw)) return [];
  const options: PluginPanelFieldOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.value !== "string" || typeof item.label !== "string") continue;
    options.push({ value: item.value, label: item.label });
  }
  return options;
}

/**
 * Normalize the fields returned by a plugin for the generic `PanelForm`.
 * Unknown field types fall back to "text" so older/newer plugins stay
 * renderable; select options keep their declared order and only string
 * values/labels are kept so submitted action values are always strings.
 */
export function normalizePluginPanelFields(fields: unknown): PluginPanelField[] {
  if (!Array.isArray(fields)) return [];
  const normalized: PluginPanelField[] = [];
  for (const raw of fields) {
    if (!isRecord(raw)) continue;
    if (typeof raw.name !== "string" || !raw.name) continue;
    const type: PluginPanelFieldType =
      typeof raw.type === "string" && FIELD_TYPES.has(raw.type as PluginPanelFieldType)
        ? (raw.type as PluginPanelFieldType)
        : "text";
    const field: PluginPanelField = {
      name: raw.name,
      label: typeof raw.label === "string" && raw.label ? raw.label : raw.name,
      type,
    };
    if (typeof raw.value === "string") field.value = raw.value;
    if (typeof raw.placeholder === "string") field.placeholder = raw.placeholder;
    if (raw.required === true) field.required = true;
    if (typeof raw.hint === "string") field.hint = raw.hint;
    if (type === "textarea" && typeof raw.rows === "number" && Number.isFinite(raw.rows)) {
      field.rows = raw.rows;
    }
    if (type === "select") field.options = normalizePluginPanelOptions(raw.options);
    normalized.push(field);
  }
  return normalized;
}

/** Initial controlled-form values: every field gets a string ("" when unset). */
export function initialPluginPanelValues(
  fields: readonly PluginPanelField[],
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.name] = typeof field.value === "string" ? field.value : "";
  }
  return values;
}

/** First required field without a non-whitespace string value, or null. */
export function firstMissingRequiredPluginPanelField(
  fields: readonly PluginPanelField[],
  values: Record<string, string>,
): string | null {
  for (const field of fields) {
    if (!field.required) continue;
    const value = values[field.name];
    if (typeof value !== "string" || !value.trim()) return field.name;
  }
  return null;
}
