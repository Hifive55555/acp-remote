import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { classifyError, type ErrorInfo } from "../../electron/lib/error-info.mjs";
import { t, useLocale } from "../lib/i18n";

export function isHarnessCredentialError(error?: string | null): boolean {
  if (!error) return false;
  return (
    /plugin harness is missing secrets/i.test(error) ||
    /authentication required/i.test(error) ||
    /(?:[A-Z][A-Z0-9_]+_API_KEY|api key).*(?:not configured|missing|required)/i.test(error)
  );
}

/**
 * Structured error card: tells the user which layer failed (Harness config,
 * ACP process, model provider, connection, ...), what it means, and keeps the
 * raw technical detail available on demand.
 */
export function ErrorBanner({
  error,
  errorCode,
  info,
  compact,
  onConfigureCredentials,
  onOpenHarnessSettings,
}: {
  error?: string | null;
  errorCode?: string | null;
  info?: ErrorInfo | null;
  compact?: boolean;
  onConfigureCredentials?: () => void;
  onOpenHarnessSettings?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const locale = useLocale();
  const resolved = useMemo(() => {
    const detail = info?.detail || error;
    if (!detail) return info || null;
    return classifyError(detail, info?.code || errorCode || null, locale);
  }, [error, errorCode, info, locale]);
  if (!resolved) return null;
  return (
    <div className={`error-card ${compact ? "compact" : ""}`} role="alert">
      <div className="error-card-head">
        <span className="error-kind-badge">
          <AlertTriangle size={11} />
          {resolved.label}
        </span>
        <span className="error-card-title">{resolved.title}</span>
      </div>
      {!compact ? <div className="error-card-summary">{resolved.summary}</div> : null}
      {resolved.facts.length > 0 ? (
        <ul className="error-card-facts">
          {resolved.facts.map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      ) : null}
      {resolved.hint ? <div className="error-card-hint">{resolved.hint}</div> : null}
      {onConfigureCredentials ? (
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn sm" onClick={onConfigureCredentials}>
            {t("Configure Harness credentials")}
          </button>
        </div>
      ) : null}
      {resolved.kind === "harness-runtime" && onOpenHarnessSettings ? (
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn sm" onClick={onOpenHarnessSettings}>
            {t("Open Harness settings")}
          </button>
        </div>
      ) : null}
      {resolved.detail && resolved.detail !== resolved.title ? (
        <div className="error-card-detail">
          <button type="button" className="error-detail-toggle" onClick={() => setOpen((v) => !v)}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {t("Original error")}
            {resolved.code ? <span className="error-code-chip">{resolved.code}</span> : null}
          </button>
          {open ? <pre className="error-detail-pre">{resolved.detail}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}
