import { AlertTriangle, ArrowLeft, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import type { PluginPanelSection, PluginPanelView as PluginPanelViewModel } from "../lib/types";
import { PluginDonutChart, PluginGaugeCard } from "./PluginVisuals";
import { Spinner } from "./ui";

type FormSection = Extract<PluginPanelSection, { type: "form" }>;

function PanelForm({
  section,
  onSubmit,
}: {
  section: FormSection;
  onSubmit: (values: Record<string, string>) => Promise<string | null>;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(section.fields.map((field) => [field.name, field.value ?? ""])),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const message = await onSubmit(values);
      if (message) setError(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="plugin-form" onSubmit={(event) => void submit(event)}>
      {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
      {section.hint ? <div className="field-hint">{section.hint}</div> : null}
      {section.fields.map((field) => {
        const id = `plugin-${section.id}-${field.name}`;
        return (
          <div className="field" key={field.name}>
            <label className="field-label" htmlFor={id}>
              {field.label}
            </label>
            <input
              id={id}
              className="input"
              type={field.type === "password" ? "password" : "text"}
              value={values[field.name] ?? ""}
              placeholder={field.placeholder}
              required={field.required}
              disabled={submitting}
              autoComplete={field.type === "password" ? "off" : "on"}
              onChange={(event) =>
                setValues((current) => ({ ...current, [field.name]: event.target.value }))
              }
            />
            {field.hint ? <div className="field-hint">{field.hint}</div> : null}
          </div>
        );
      })}
      {error ? (
        <div className="plugin-notice error" role="alert">
          <AlertTriangle size={13} />
          <span>{error}</span>
        </div>
      ) : null}
      <div>
        <button type="submit" className="btn primary sm" disabled={submitting}>
          {submitting ? <Spinner size={12} /> : null}
          {section.submitLabel || t("Submit")}
        </button>
      </div>
    </form>
  );
}

export function PluginPanelView({
  pluginId,
  panelId,
  title,
  api,
  onBack,
  backLabel = t("Back to plugins"),
  onActionComplete,
  onConversationOpen,
  onOpenPanel,
  kind = "panel",
  embedded = false,
}: {
  pluginId: string;
  panelId: string;
  title: string;
  api: AcpRemoteBridge;
  onBack?: () => void;
  backLabel?: string;
  onActionComplete?: () => void;
  onConversationOpen?: (conversationId: string) => void;
  onOpenPanel?: (panelId: string) => void;
  kind?: "panel" | "settings";
  /** Render only the contribution body, for embedding inside another dialog. */
  embedded?: boolean;
}) {
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [view, setView] = useState<PluginPanelViewModel | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formResetKey, setFormResetKey] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const load = useCallback(
    async (nextInput: Record<string, unknown>) => {
      setLoading(true);
      setError(null);
      try {
        const result =
          kind === "settings"
            ? await api.renderPluginSettings(pluginId, panelId, nextInput)
            : await api.renderPluginPanel(pluginId, panelId, nextInput);
        if (result.ok && result.view) {
          setView(result.view);
          const controls = result.view.controls || [];
          if (controls.length) {
            setInput((current) => {
              const next = { ...current };
              for (const control of controls) {
                if (next[control.id] === undefined) next[control.id] = control.value;
              }
              return next;
            });
          }
        } else {
          setError(result.error || t("Failed to load the plugin page"));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [api, pluginId, panelId, kind],
  );

  useEffect(() => {
    void load({});
    // Only load once per opened panel; input changes trigger their own reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pluginId, panelId, kind]);

  const submitForm = useCallback(
    async (section: FormSection, values: Record<string, string>): Promise<string | null> => {
      try {
        const action = { type: "submit", id: section.id, values };
        const result =
          kind === "settings"
            ? await api.pluginSettingsAction(pluginId, panelId, action, input)
            : await api.pluginPanelAction(pluginId, panelId, action, input);
        if (!result.ok) return result.error || t("Failed to save");
        if (result.conversationId && onConversationOpen) {
          onConversationOpen(result.conversationId);
          return null;
        }
        setFormResetKey((key) => key + 1);
        await load(input);
        onActionComplete?.();
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    [api, pluginId, panelId, input, load, onActionComplete, onConversationOpen, kind],
  );

  const runPanelAction = useCallback(
    async (actionId: string, values: Record<string, string> = {}, openPanel?: string) => {
      if (busyAction) return;
      if (openPanel) {
        onOpenPanel?.(openPanel);
        return;
      }
      setBusyAction(actionId);
      setError(null);
      try {
        const action = { type: "submit", id: actionId, values };
        const result =
          kind === "settings"
            ? await api.pluginSettingsAction(pluginId, panelId, action, input)
            : await api.pluginPanelAction(pluginId, panelId, action, input);
        if (!result.ok) {
          setError(result.error || t("Plugin action failed"));
          return;
        }
        if (result.conversationId) {
          onConversationOpen?.(result.conversationId);
          return;
        }
        setFormResetKey((key) => key + 1);
        await load(input);
        onActionComplete?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [
      api,
      pluginId,
      panelId,
      input,
      load,
      onActionComplete,
      onConversationOpen,
      onOpenPanel,
      busyAction,
      kind,
    ],
  );

  const renderSection = (section: PluginPanelSection, index: number) => {
    switch (section.type) {
      case "metrics":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-metrics">
              {section.items.map((item, itemIndex) => (
                <div className="plugin-metric" key={`${item.label}-${itemIndex}`}>
                  <div className="plugin-metric-label">{item.label}</div>
                  <div className="plugin-metric-value">{item.value}</div>
                  {item.hint ? <div className="plugin-metric-hint">{item.hint}</div> : null}
                </div>
              ))}
            </div>
          </div>
        );
      case "rows":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-rows">
              {section.items.map((item, itemIndex) => (
                <div className="plugin-row" key={`${item.label}-${itemIndex}`}>
                  <div className="plugin-row-main">
                    <div className="plugin-row-label">{item.label}</div>
                    {item.hint ? <div className="plugin-row-hint">{item.hint}</div> : null}
                  </div>
                  <div className="plugin-row-value">{item.value}</div>
                </div>
              ))}
            </div>
          </div>
        );
      case "bars":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-bars">
              {section.items.map((item, itemIndex) => {
                const ratio =
                  typeof item.ratio === "number" && Number.isFinite(item.ratio)
                    ? Math.max(0, Math.min(1, item.ratio))
                    : null;
                return (
                  <div className="plugin-bar" key={`${item.label}-${itemIndex}`}>
                    <div className="plugin-bar-head">
                      <span className="plugin-bar-label">{item.label}</span>
                      <span className="plugin-bar-value">
                        {ratio == null ? "—" : `${Math.round(ratio * 100)}%`}
                      </span>
                    </div>
                    <div className="plugin-bar-track" aria-hidden="true">
                      <div className="plugin-bar-fill" style={{ width: `${(ratio ?? 0) * 100}%` }} />
                    </div>
                    {item.caption ? <div className="plugin-bar-caption">{item.caption}</div> : null}
                  </div>
                );
              })}
            </div>
          </div>
        );
      case "gauges":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            {section.hint ? <div className="field-hint">{section.hint}</div> : null}
            <div className="plugin-gauges">
              {(section.items ?? []).map((item, itemIndex) => (
                <PluginGaugeCard key={`${item.label}-${itemIndex}`} item={item} />
              ))}
            </div>
          </div>
        );
      case "donut":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            {section.hint ? <div className="field-hint">{section.hint}</div> : null}
            <PluginDonutChart items={section.items ?? []} center={section.center} />
          </div>
        );
      case "table":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            <div className="plugin-table-wrap">
              <table className="plugin-table">
                <thead>
                  <tr>
                    {section.columns.map((column) => (
                      <th key={column.key}>{column.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {section.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {section.columns.map((column) => (
                        <td key={column.key}>{row[column.key] ?? "—"}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      case "notice":
        return (
          <div className={`plugin-notice ${section.tone || "info"}`} key={index}>
            {section.tone === "error" || section.tone === "warn" ? <AlertTriangle size={13} /> : null}
            <span>{section.text}</span>
          </div>
        );
      case "form":
        return (
          <PanelForm
            key={`${section.id}:${formResetKey}`}
            section={section}
            onSubmit={(values) => submitForm(section, values)}
          />
        );
      case "list":
        return (
          <div className="plugin-section" key={index}>
            {section.title ? <div className="plugin-section-title">{section.title}</div> : null}
            {section.hint ? <div className="field-hint">{section.hint}</div> : null}
            <div className="plugin-list">
              {section.items.map((item, itemIndex) => {
                const content = (
                  <div className="plugin-list-main">
                    <div className="plugin-list-title">{item.title}</div>
                    {item.subtitle ? <div className="plugin-list-sub">{item.subtitle}</div> : null}
                  </div>
                );
                const meta = item.meta ? <span className="plugin-list-meta">{item.meta}</span> : null;
                if (!item.action) {
                  return (
                    <div className="plugin-list-item" key={item.id ?? `${item.title}-${itemIndex}`}>
                      {content}
                      {meta}
                    </div>
                  );
                }
                const actionId = item.action.id;
                return (
                  <button
                    type="button"
                    className="plugin-list-item clickable"
                    key={item.id ?? `${item.title}-${itemIndex}`}
                    disabled={Boolean(busyAction)}
                    onClick={() => void runPanelAction(actionId, item.action?.values || {})}
                  >
                    {content}
                    {meta}
                  </button>
                );
              })}
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  const sections = view?.sections ?? [];

  return (
    <div
      className={`plugin-panel${embedded ? " embedded" : ""}`}
      style={view?.accent ? ({ "--plugin-accent": view.accent } as CSSProperties) : undefined}
    >
      {embedded ? null : (
        <div className="plugin-panel-head">
          <button type="button" className="btn ghost sm" onClick={onBack}>
            <ArrowLeft size={13} />
            {backLabel}
          </button>
          <div className="plugin-panel-title">{view?.title || title}</div>
          <button
            type="button"
            className="btn sm"
            onClick={() => void load(input)}
            disabled={loading}
          >
            {loading ? <Spinner size={12} /> : <RefreshCw size={12} />}
            {t("Refresh")}
          </button>
        </div>
      )}
      {view?.description ? <div className="field-hint">{view.description}</div> : null}
      {view?.actions?.length ? (
        <div className="plugin-panel-actions">
          {view.actions.map((action) => (
            <button
              type="button"
              className={`btn sm ${action.primary ? "primary" : ""}`}
              key={action.id}
              disabled={Boolean(busyAction) || loading}
              onClick={() =>
                void runPanelAction(action.id, action.values || {}, action.openPanel)
              }
            >
              {busyAction === action.id ? <Spinner size={12} /> : null}
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
      {view?.controls?.length ? (
        <div className="plugin-panel-controls">
          {view.controls.map((control) => (
            <div
              className="segmented"
              key={control.id}
              style={{ gridTemplateColumns: `repeat(${control.options.length || 1}, 1fr)` }}
              role="group"
              aria-label={control.id}
            >
              {control.options.map((option) => (
                <button
                  type="button"
                  key={option.value}
                  className={
                    (input[control.id] ?? control.value) === option.value ? "active" : ""
                  }
                  disabled={loading}
                  onClick={() => {
                    const next = { ...input, [control.id]: option.value };
                    setInput(next);
                    void load(next);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}
      {error ? (
        <div className="plugin-notice error" role="alert">
          <AlertTriangle size={13} />
          <span>{error}</span>
        </div>
      ) : null}
      {loading && !view ? (
        <div className="settings-loading">
          <Spinner size={16} />
          {t("Loading the plugin page…")}
        </div>
      ) : null}
      <div className="plugin-panel-body">{sections.map(renderSection)}</div>
    </div>
  );
}
