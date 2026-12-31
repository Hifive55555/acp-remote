import { File as FileIcon, FolderOpen } from "lucide-react";
import { useState } from "react";
import { baseName } from "../lib/format";
import { t } from "../lib/i18n";
import type { PluginFormField } from "../lib/types";
import { Dropdown } from "./Dropdown";
import { Spinner } from "./ui";

function environmentFieldError(value: string): string | null {
  const lines = value.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    if (!/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.test(line)) {
      return t("Line {line} must use KEY=value or start with #", { line: index + 1 });
    }
  }
  return null;
}

function PathField({
  kind,
  value,
  disabled,
  onPick,
  onChange,
}: {
  kind: "directory" | "file";
  value: string;
  disabled: boolean;
  onPick: () => Promise<string | null>;
  onChange: (value: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async () => {
    setPicking(true);
    setError(null);
    try {
      const path = await onPick();
      if (path) onChange(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPicking(false);
    }
  };
  const isDirectory = kind === "directory";
  const Icon = isDirectory ? FolderOpen : FileIcon;
  const emptyLabel = isDirectory ? t("No local folder selected") : t("No local file selected");
  const chooseLabel = isDirectory ? t("Choose Directory") : t("Choose File");
  const title = value ? baseName(value.replace(/\\/g, "/")) : emptyLabel;
  return (
    <>
      <div className={`workspace-box ${value ? "filled" : ""}`}>
        <span className="workspace-icon">
          <Icon size={15} />
        </span>
        <div className="workspace-info">
          <div
            className="workspace-title"
            style={value ? undefined : { color: "var(--muted-foreground)", fontWeight: 500 }}
          >
            {title}
          </div>
          {value ? (
            <div className="workspace-path" data-tooltip={value}>
              {value}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className="btn sm"
          onClick={() => void pick()}
          disabled={disabled || picking}
        >
          {picking ? <Spinner size={12} /> : null}
          {value ? t("Change") : chooseLabel}
        </button>
        {value ? (
          <button
            type="button"
            className="btn sm"
            onClick={() => onChange("")}
            disabled={disabled || picking}
          >
            {t("Clear")}
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="field-hint" role="alert" style={{ color: "var(--destructive)" }}>
          {error}
        </div>
      ) : null}
    </>
  );
}

/**
 * One declarative plugin form field. Panel/settings forms and form-mode
 * conversation sources share the same component so a field type never works
 * in one place but silently degrades in the other.
 */
export function PluginFormFieldControl({
  field,
  value,
  disabled,
  inputId,
  onChange,
  onPickDirectory,
  onPickFile,
}: {
  field: PluginFormField;
  value: string;
  disabled: boolean;
  inputId: string;
  onChange: (value: string) => void;
  onPickDirectory: () => Promise<string | null>;
  onPickFile: () => Promise<string | null>;
}) {
  const labelId = `${inputId}-label`;
  const type = field.type ?? "text";
  if (type === "checkbox") {
    return (
      <div className="field">
        <label className="plugin-checkbox" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={value === "true"}
            required={field.required}
            disabled={disabled}
            onChange={(event) => onChange(event.target.checked ? "true" : "false")}
          />
          <span>{field.label}</span>
        </label>
        {field.hint ? <div className="field-hint">{field.hint}</div> : null}
      </div>
    );
  }
  const label =
    type === "text" ||
    type === "password" ||
    type === "textarea" ||
    type === "number" ||
    type === "date" ||
    type === "time" ||
    type === "datetime" ? (
      <label className="field-label" htmlFor={inputId}>
        {field.label}
      </label>
    ) : (
      <div className="field-label" id={labelId}>
        {field.label}
      </div>
    );

  return (
    <div className="field">
      {label}
      {type === "select" ? (
        <Dropdown
          id={inputId}
          className="select"
          value={value}
          options={(field.options || []).map((option) => ({
            value: option.value,
            label: option.label,
            disabled: option.disabled,
          }))}
          ariaLabel={field.label}
          placeholder={field.placeholder}
          disabled={disabled}
          onChange={onChange}
        />
      ) : type === "radio" ? (
        <div className="harness-pick" role="group" aria-labelledby={labelId}>
          {(field.options || []).map((option) => {
            const selected = value === option.value;
            return (
              <button
                key={option.value}
                type="button"
                className={`harness-option plugin-choice-option ${selected ? "selected" : ""}`}
                aria-pressed={selected}
                disabled={disabled || option.disabled}
                onClick={() => onChange(option.value)}
              >
                <span className="harness-info plugin-choice-info">
                  <span className="harness-name">{option.label}</span>
                  {option.description ? (
                    <span className="plugin-choice-description">{option.description}</span>
                  ) : null}
                  {option.meta ? <span className="plugin-choice-meta">{option.meta}</span> : null}
                  {option.hint ? <span className="plugin-choice-hint">{option.hint}</span> : null}
                </span>
                <span className="harness-side">
                  <span className="radio-dot" />
                </span>
              </button>
            );
          })}
        </div>
      ) : type === "directory" || type === "file" ? (
        <div role="group" aria-labelledby={labelId}>
          <PathField
            kind={type}
            value={value}
            disabled={disabled}
            onPick={type === "directory" ? onPickDirectory : onPickFile}
            onChange={onChange}
          />
        </div>
      ) : type === "textarea" ? (
        <>
          <textarea
            id={inputId}
            className="input"
            rows={field.rows ?? 3}
            value={value}
            placeholder={field.placeholder}
            required={field.required}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
          {field.name === "env" && !value.trim() && field.placeholder ? (
            <button
              type="button"
              className="btn sm"
              style={{ marginTop: 6 }}
              disabled={disabled}
              onClick={() => onChange(field.placeholder || "")}
            >
              {t("Insert template")}
            </button>
          ) : null}
        </>
      ) : type === "number" ||
        type === "date" ||
        type === "time" ||
        type === "datetime" ? (
        <input
          id={inputId}
          className="input"
          type={type === "datetime" ? "datetime-local" : type}
          value={value}
          min={field.min}
          max={field.max}
          step={field.step ?? (type === "number" ? "any" : undefined)}
          required={field.required}
          disabled={disabled}
          autoComplete="on"
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          id={inputId}
          className="input"
          type={type === "password" ? "password" : "text"}
          value={value}
          placeholder={field.placeholder}
          required={field.required}
          disabled={disabled}
          autoComplete={type === "password" ? "off" : "on"}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.name === "env" && value && environmentFieldError(value) ? (
        <div className="field-hint" role="alert" style={{ color: "var(--destructive)" }}>
          {environmentFieldError(value)}
        </div>
      ) : null}
      {field.hint ? <div className="field-hint">{field.hint}</div> : null}
    </div>
  );
}
