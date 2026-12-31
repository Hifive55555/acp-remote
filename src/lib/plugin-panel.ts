// Pure helpers for declarative plugin panel forms. Plugin views arrive from
// the trusted extension host without schema validation, so the renderer
// normalizes fields before rendering. Keeping this here lets select-field
// behavior (string values, required checks) be tested without mounting React.

import type {
  PluginConversationFormField,
  PluginFormField,
  PluginFormFieldType,
  PluginPanelField,
  PluginPanelFieldOption,
} from "./types";

export type PluginPanelFieldType = NonNullable<PluginPanelField["type"]>;

const FIELD_TYPES = new Set<PluginPanelFieldType>([
  "text",
  "password",
  "textarea",
  "env",
  "number",
  "checkbox",
  "select",
  "radio",
  "date",
  "time",
  "datetime",
  "directory",
  "file",
]);

/** Whether a plugin supplied one of the form field types the host renders. */
export function isPluginFormFieldType(value: unknown): value is PluginFormFieldType {
  return typeof value === "string" && FIELD_TYPES.has(value as PluginPanelFieldType);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Options for select/radio fields. Values and labels must be strings; optional
 * presentation metadata is kept so settings and conversation forms render the
 * same rich choices.
 */
export function normalizePluginPanelOptions(raw: unknown): PluginPanelFieldOption[] {
  if (!Array.isArray(raw)) return [];
  const options: PluginPanelFieldOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.value !== "string" || typeof item.label !== "string") continue;
    const option: PluginPanelFieldOption = { value: item.value, label: item.label };
    if (typeof item.description === "string") option.description = item.description;
    if (typeof item.meta === "string") option.meta = item.meta;
    if (typeof item.hint === "string") option.hint = item.hint;
    if (item.disabled === true) option.disabled = true;
    options.push(option);
  }
  return options;
}

/**
 * Normalize one plugin form field. Panels/settings allow unknown field types
 * to fall back to text so newer plugins remain renderable; form-mode
 * conversation sources opt into strict field types.
 */
export function normalizePluginFormField(
  raw: unknown,
  {
    fallbackType = "text",
    requireLabel = false,
    preserveReloadOnChange = false,
  }: {
    fallbackType?: PluginFormFieldType | null;
    requireLabel?: boolean;
    preserveReloadOnChange?: boolean;
  } = {},
): PluginConversationFormField | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== "string" || !raw.name) return null;
  const type = isPluginFormFieldType(raw.type)
    ? raw.type
    : fallbackType && isPluginFormFieldType(fallbackType)
      ? fallbackType
      : null;
  if (!type) return null;
  const label = typeof raw.label === "string" && raw.label ? raw.label : null;
  if (requireLabel && !label) return null;
  const field: PluginConversationFormField = {
    name: raw.name,
    label: label || raw.name,
    type,
  };
  if (type === "checkbox") {
    if (raw.value === true || raw.value === "true") field.value = "true";
    else if (raw.value === false || raw.value === "false") field.value = "false";
  } else if (typeof raw.value === "string") {
    field.value = raw.value;
  } else if (type === "number" && typeof raw.value === "number" && Number.isFinite(raw.value)) {
    field.value = String(raw.value);
  }
  if (typeof raw.placeholder === "string") field.placeholder = raw.placeholder;
  if (raw.required === true) field.required = true;
  if (typeof raw.hint === "string") field.hint = raw.hint;
  if (type === "textarea" && typeof raw.rows === "number" && Number.isFinite(raw.rows)) {
    field.rows = raw.rows;
  }
  for (const key of ["min", "max", "step"] as const) {
    const value = raw[key];
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
      field[key] = value;
    }
  }
  if (type === "select" || type === "radio") {
    field.options = normalizePluginPanelOptions(raw.options);
  }
  if (preserveReloadOnChange && raw.reloadOnChange === true) field.reloadOnChange = true;
  return field;
}

/**
 * Normalize the fields returned by a plugin for the generic `PanelForm`.
 * Unknown field types fall back to "text" so older/newer plugins stay
 * renderable; options keep their declared order and only string values/labels
 * are kept so submitted action values are always strings.
 */
export function normalizePluginPanelFields(fields: unknown): PluginPanelField[] {
  if (!Array.isArray(fields)) return [];
  const normalized: PluginPanelField[] = [];
  for (const raw of fields) {
    const field = normalizePluginFormField(raw);
    if (field) normalized.push(field);
  }
  return normalized;
}

/** Default controlled-form value for a field. Checkboxes start unchecked. */
export function initialPluginFormFieldValue(field: PluginFormField): string {
  if (typeof field.value === "string") return field.value;
  return field.type === "checkbox" ? "false" : "";
}

/** Whether a required field has no usable value. */
export function isPluginFormFieldMissing(
  field: PluginFormField,
  value: string | undefined,
): boolean {
  if (field.type === "checkbox") return value !== "true";
  return typeof value !== "string" || !value.trim();
}

/** Initial controlled-form values: every field gets a string ("" when unset). */
export function initialPluginPanelValues(
  fields: readonly PluginPanelField[],
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.name] = initialPluginFormFieldValue(field);
  }
  return values;
}

/** First required field without a usable value, or null. */
export function firstMissingRequiredPluginPanelField(
  fields: readonly PluginPanelField[],
  values: Record<string, string>,
): string | null {
  for (const field of fields) {
    if (!field.required) continue;
    if (isPluginFormFieldMissing(field, values[field.name])) return field.name;
  }
  return null;
}

/**
 * Values for a clickable plugin list action. When the action declares
 * `pickDirectory`, the renderer opens the native directory picker first and
 * passes the chosen path under that key. A cancelled picker (null) returns
 * null so the action is skipped.
 */
export function pluginPanelListActionValues(
  action: { values?: Record<string, string>; pickDirectory?: string },
  directory: string | null,
): Record<string, string> | null {
  if (action.pickDirectory && !directory) return null;
  const values = { ...(action.values || {}) };
  if (action.pickDirectory) values[action.pickDirectory] = directory as string;
  return values;
}
