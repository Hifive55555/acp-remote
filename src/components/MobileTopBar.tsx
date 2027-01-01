import { Menu, PanelRight, Plus } from "lucide-react";
import type { SharedConversation } from "../lib/types";
import { t } from "../lib/i18n";

export function MobileTopBar({
  onShare,
  title,
  shared,
  hasConversation,
  canNewConversation,
  sidebarOpen,
  previewAvailable,
  previewOpen,
  onOpenSidebar,
  onNewConversation,
  onTogglePreview,
}: {
  onShare: () => void;
  title: string;
  shared?: SharedConversation["shared"];
  hasConversation: boolean;
  canNewConversation: boolean;
  sidebarOpen: boolean;
  previewAvailable: boolean;
  previewOpen: boolean;
  onOpenSidebar: () => void;
  onNewConversation: () => void;
  onTogglePreview: () => void;
}) {
  return (
    <header className="mobile-top-bar">
      <button
        type="button"
        className="icon-btn mobile-menu-btn"
        data-guide="sidebar-menu"
        onClick={onOpenSidebar}
        aria-label={t("Open conversations")}
        aria-expanded={sidebarOpen}
        title={t("Open conversations")}
      >
        <Menu size={21} />
      </button>
      <div className="mobile-top-title" title={title}>
        {title}
        {shared && <small>{shared.peerName} · {shared.workspaceName}</small>}
      </div>
      <div className="mobile-top-actions">
        <button type="button" className="icon-btn mobile-sharing" onClick={onShare} aria-label={t("Connect a computer")}>
          {shared && <span className={shared.online ? "online" : ""} />}
          {shared ? !shared.online ? t("Offline") : shared.readOnly ? t("Read-only") : t("Online") : t("Sharing")}
        </button>
        <button
          type="button"
          className="icon-btn mobile-new-btn"
          data-guide="new"
          data-blocked-reason={!canNewConversation ? "busy" : undefined}
          onClick={onNewConversation}
          disabled={!canNewConversation}
          aria-label={t("New conversation")}
          title={t("New conversation")}
        >
          <Plus size={21} />
        </button>
        {hasConversation ? (
          <button
            type="button"
            className="icon-btn mobile-preview-btn"
            onClick={onTogglePreview}
            disabled={!previewAvailable}
            aria-label={t("Open file preview")}
            aria-expanded={previewOpen}
            title={
              previewAvailable
                ? t("Open file preview")
                : t("Window is too narrow to open the file preview")
            }
          >
            <PanelRight size={19} />
          </button>
        ) : null}
      </div>
    </header>
  );
}
