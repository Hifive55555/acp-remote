import { FolderOpen, Link, Type } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { copyTextToClipboard } from "../lib/clipboard";
import { t, useLocale } from "../lib/i18n";
import { ContextMenu } from "./ContextMenu";

type LinkContextTarget = {
  href: string;
  text: string;
  fileTarget: string | null;
  x: number;
  y: number;
};

/**
 * Global right-click menu for links. Uses the raw `href` attribute so relative
 * workspace links stay relative instead of turning into electron file URLs.
 */
export function LinkContextMenu({
  onToast,
  onRevealFile,
  revealDisabled = false,
  revealDisabledReason,
}: {
  onToast: (text: string, error?: boolean) => void;
  onRevealFile: (workspacePath: string) => void | Promise<void>;
  revealDisabled?: boolean;
  revealDisabledReason?: string;
}) {
  useLocale();
  const [target, setTarget] = useState<LinkContextTarget | null>(null);
  const dismiss = useCallback(() => setTarget(null), []);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const element =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (!element) return;
      const href = element.getAttribute("href");
      if (!href) return;
      event.preventDefault();
      setTarget({
        href,
        text: (element.textContent || "").trim(),
        fileTarget: element.getAttribute("data-workspace-file") || null,
        x: event.clientX,
        y: event.clientY,
      });
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  if (!target) return null;

  const copy = async (value: string, message: string) => {
    setTarget(null);
    const ok = await copyTextToClipboard(value);
    onToast(ok ? t(message) : t("Failed to copy"), !ok);
  };

  return (
    <ContextMenu
      x={target.x}
      y={target.y}
      label={t("Link actions")}
      onDismiss={dismiss}
    >
      <div className="context-menu-head" data-tooltip={target.href}>
        <span className="context-menu-url">{target.href}</span>
      </div>
      {target.fileTarget ? (
        <button
          type="button"
          role="menuitem"
          className="dropdown-option context-menu-item"
          disabled={revealDisabled}
          data-tooltip={revealDisabled ? revealDisabledReason : target.fileTarget}
          onClick={() => {
            const fileTarget = target.fileTarget;
            setTarget(null);
            if (fileTarget && !revealDisabled) void onRevealFile(fileTarget);
          }}
        >
          <FolderOpen size={12} aria-hidden="true" />
          {t("Open containing folder")}
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        className="dropdown-option context-menu-item"
        onClick={() => void copy(target.href, "Copied link address")}
      >
        <Link size={12} aria-hidden="true" />
        {t("Copy link address")}
      </button>
      {target.text ? (
        <button
          type="button"
          role="menuitem"
          className="dropdown-option context-menu-item"
          onClick={() => void copy(target.text, "Copied link text")}
        >
          <Type size={12} aria-hidden="true" />
          {t("Copy link text")}
        </button>
      ) : null}
    </ContextMenu>
  );
}
