import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronRight,
  Laptop,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Smartphone,
  Sun,
  Tag,
  Tablet,
  Trash2,
  Unplug,
  Wifi,
  X,
} from "lucide-react";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { pendingWorkspaceGroupKey, type PendingConversation } from "../lib/new-conversation";
import type {
  AppSnapshot,
  Connection,
  Conversation,
  ConversationMarker,
  ConversationTag,
  PeerInfo,
  ServerProfile,
} from "../lib/types";
import {
  SIDEBAR_ARCHIVE_FILTER_ALIASES,
  WORKSPACE_SESSION_PAGE_SIZE,
  UNTAGGED_TAG_FILTER,
  filterConversationsByQuery,
  filterConversationsByTags,
  groupSharedConversations,
  groupConversationsForSidebar,
  parseSidebarArchiveFilter,
  readSidebarTagToken,
  readSidebarStatusToken,
  tagDisplayName,
  type SidebarArchiveScope,
  type ConversationGroupMode,
  statusLabel,
  workspaceSessionWatermark,
} from "../lib/format";
import { t, useLocale } from "../lib/i18n";
import { connectionDisplayName, profileDisplayName } from "../lib/profiles";
import { sidebarConversationTime } from "../lib/session-info";
import type { HarnessMarkerStyle } from "../lib/appearance";
import { HarnessMarker } from "./HarnessMarker";
import {
  loadSessionWatermarks,
  loadWorkspaceCollapsed,
  resetWorkspaceSessionWatermark,
  saveSessionWatermarks,
  saveWorkspaceCollapsed,
} from "../lib/sidebar-state";
import type { SettingsTab } from "./AppSettingsModal";
import { PluginConnectionEntries, type PluginConnectionScope } from "./PluginConnectionEntries";
import { FloatingConnectionMenu } from "./FloatingConnectionMenu";
import { ContextMenu } from "./ContextMenu";
import { SidebarPluginWidgets } from "./SidebarPluginWidgets";
import { BrandMark, Spinner } from "./ui";

const PeerConnectionMenu = lazy(() =>
  import("./PeerConnectionMenu").then((module) => ({ default: module.PeerConnectionMenu })),
);

const CONNECTION_TONES = 4;

function addSelectedTag(current: string[], tagId: string): string[] {
  if (tagId === UNTAGGED_TAG_FILTER) {
    return current.length === 1 && current[0] === UNTAGGED_TAG_FILTER
      ? current
      : [UNTAGGED_TAG_FILTER];
  }
  const next = current.filter((id) => id !== UNTAGGED_TAG_FILTER);
  return next.includes(tagId) ? next : [...next, tagId];
}

function connectionTone(profileId: string): number {
  let hash = 0;
  for (const ch of String(profileId)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % CONNECTION_TONES;
}

function peerStatusText(peer: PeerInfo): string {
  const out = peer.outgoing.online;
  const inc = peer.incoming.online;
  if (out && inc) return t("Connected both ways");
  if (out) return t("I access the other computer · Connected");
  if (inc) return t("The other computer accesses me · Connected");
  if (peer.outgoing.syncing) return t("Syncing…");
  if (peer.outgoing.paused) return t("Disconnected · Auto-reconnect paused");
  return t("Not connected");
}

function PeerDeviceIcon({ platform }: { platform: string }) {
  const value = String(platform || "").toLowerCase();
  if (value === "android" || value === "ios" || value === "iphone" || value === "phone") {
    return <Smartphone size={15} />;
  }
  if (value === "ipad" || value === "tablet") return <Tablet size={15} />;
  return <Monitor size={15} />;
}

type MenuKind = "server" | "peer";

export type NewConversationTarget = {
  /** Host that owns the workspace; the new-conversation dialog preselects it. */
  profileId?: string | null;
  /** Workspace directory to preselect in the dialog. */
  workspacePath?: string;
  /** Which machine holds the workspace files. */
  filesSide?: "A" | "B";
};

type SidebarActions = {
  select: (id: string) => void;
  newConversation: (target?: NewConversationTarget) => void;
  openSettings: (tab?: SettingsTab, pluginId?: string) => void;
  deleteConversation: (id: string, returnFocusTo?: HTMLElement | null) => void;
  archiveConversation: (id: string, archived: boolean) => void;
  editConversationTags: (id: string, returnFocusTo?: HTMLElement | null) => void;
  renameConversation: (id: string, returnFocusTo?: HTMLElement | null) => void;
  pinConversation: (id: string, pinned: boolean) => void;
  toggleConversationMenu: (id: string, anchor: HTMLElement) => void;
  closeConversationMenu: () => void;
  reconnect: (profileId: string) => void;
  disconnect: (profileId: string) => void;
  refresh: (profileId: string) => void;
  toggleTheme: () => void;
  toggleMenu: (kind: MenuKind, id: string, anchor: HTMLElement) => void;
  closeMenu: () => void;
  openPeerSharing: () => void;
  toast: (text: string, error?: boolean) => void;
};

type ConnectionButtonProps = {
  profileId: string;
  status: Connection["status"];
  local: boolean;
  name: string;
  statusText: string;
  hasError: boolean;
  menuOpen: boolean;
  /** The trigger the menu is anchored to; null unless this menu is open. */
  menuAnchor: HTMLElement | null;
  busy: boolean;
  actions: SidebarActions;
};

/**
 * One host icon in the connection bar, plus its dropdown when open. Memoized
 * on primitives so streamed snapshots (which rebuild every object) only
 * rerender the connection that actually changed.
 */
const ConnectionButton = memo(
  function ConnectionButton({
    profileId,
    status,
    local,
    name,
    statusText,
    hasError,
    menuOpen,
    menuAnchor,
    busy,
    actions,
  }: ConnectionButtonProps) {
    useLocale();
    const online = status === "online";
    const connecting = status === "connecting";
    const HostIcon = local ? Laptop : Server;
    return (
      <div className="conn-icon-wrap">
        <button
          type="button"
          className={`conn-icon-btn ${status} ${menuOpen ? "open" : ""}`}
          data-tone={connectionTone(profileId)}
          data-tooltip={`${name} · ${statusText}`}
          aria-label={`${name} · ${statusText}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => actions.toggleMenu("server", profileId, event.currentTarget)}
        >
          <HostIcon size={15} />
          <span className={`conn-status-dot ${status}`} />
        </button>
        {menuOpen && menuAnchor ? (
          <FloatingConnectionMenu
            anchor={menuAnchor}
            className="conn-menu"
            label={t("{name} connection actions", { name })}
          >
            <div className="conn-menu-head">
              <div className="conn-menu-name" data-tooltip={name}>
                {name}
              </div>
              <div className="conn-menu-meta" data-tooltip={statusText}>
                {statusText}
              </div>
            </div>
            {online ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="conn-menu-item"
                  disabled={busy}
                  onClick={() => {
                    actions.closeMenu();
                    actions.refresh(profileId);
                  }}
                >
                  <RefreshCw size={12} />
                  {t("Refresh Harness")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="conn-menu-item danger"
                  disabled={busy}
                  onClick={() => {
                    actions.closeMenu();
                    actions.disconnect(profileId);
                  }}
                >
                  <Unplug size={12} />
                  {t("Disconnect")}
                </button>
              </>
            ) : connecting ? (
              <div className="conn-menu-note">
                <Spinner size={12} />
                {local ? t("Starting local Host…") : t("Connecting to server…")}
              </div>
            ) : (
              <button
                type="button"
                role="menuitem"
                className="conn-menu-item"
                disabled={busy}
                onClick={() => {
                  actions.closeMenu();
                  actions.reconnect(profileId);
                }}
              >
                {hasError ? <AlertTriangle size={12} /> : <Wifi size={12} />}
                {hasError ? t("Retry connection") : t("Connect")}
              </button>
            )}
          </FloatingConnectionMenu>
        ) : null}
      </div>
    );
  },
  (previous, next) =>
    previous.profileId === next.profileId &&
    previous.status === next.status &&
    previous.local === next.local &&
    previous.name === next.name &&
    previous.statusText === next.statusText &&
    previous.hasError === next.hasError &&
    previous.menuOpen === next.menuOpen &&
    previous.menuAnchor === next.menuAnchor &&
    previous.busy === next.busy &&
    previous.actions === next.actions,
);

function connectionButtonView(
  connection: Connection,
  profile: ServerProfile | undefined,
): Omit<ConnectionButtonProps, "menuOpen" | "menuAnchor" | "busy" | "actions"> {
  const profileId = connection.profileId as string;
  const online = connection.status === "online";
  const connecting = connection.status === "connecting";
  const info = connection.info;
  const harnesses = info?.harnesses || [];
  const available = harnesses.filter((h) => h.available).length;
  const local = Boolean(connection.local) || profile?.mode === "local";
  const localName = connectionDisplayName(connection, profile, t("Local (localhost)"));
  const secondaryLabel = local ? "" : connection.label;
  const name = online
    ? local
      ? localName
      : info?.hostname || connection.label || t("Server")
    : connecting
      ? local
        ? localName
        : connection.label || profileDisplayName(profile) || t("Connecting to server…")
      : local
        ? localName
        : profileDisplayName(profile) || connection.label || t("No server connected");
  const harnessesAvailable = t("Harnesses available: {available}/{total}", {
    available,
    total: harnesses.length,
  });
  const statusText = online
    ? `${harnessesAvailable}${
        secondaryLabel && secondaryLabel !== name ? ` · ${secondaryLabel}` : ""
      }${info?.node ? ` · node ${info.node}` : ""}`
    : connecting
      ? connection.local
        ? t("Starting local Host…")
        : t("Connecting over SSH and starting Host…")
      : connection.error
        ? connection.error
        : t("Not connected");
  return {
    profileId,
    status: connection.status,
    local: Boolean(connection.local),
    name,
    statusText,
    hasError: Boolean(connection.error),
  };
}

type ConversationRowProps = {
  id: string;
  title: string;
  status: Conversation["status"];
  active: boolean;
  unread: boolean;
  pinned: boolean;
  archived: boolean;
  menu: { x: number; y: number; anchor: HTMLElement } | null;
  shared: boolean;
  tags: ConversationTag[];
  harnessName: string;
  harnessKind: string;
  marker?: ConversationMarker | null;
  harnessMarker: HarnessMarkerStyle;
  time: ReturnType<typeof sidebarConversationTime>;
  actions: SidebarActions;
};

const ConversationRow = memo(
  function ConversationRow({
    id,
    title,
    status,
    active,
    unread,
    pinned,
    archived,
    menu,
    shared,
    tags,
    harnessName,
    harnessKind,
    marker,
    harnessMarker,
    time,
    actions,
  }: ConversationRowProps) {
    useLocale();
    const tagLabels = tags.map(tagDisplayName);
    const titleTooltip = tagLabels.length
      ? `${title}\n${t("Tags: {tags}", { tags: tagLabels.join(", ") })}`
      : title;
    return (
      <div className={`chat-item ${active ? "active" : ""} ${menu ? "menu-open" : ""}`}>
        <button
          type="button"
          className="chat-item-main"
          aria-current={active ? "true" : undefined}
          onClick={() => actions.select(id)}
        >
          <HarnessMarker kind={harnessKind} name={harnessName} style={harnessMarker} marker={marker} />
          <span className="chat-item-body">
            <span className="chat-item-title">
              {status !== "idle" ? (
                <span
                  className={`mini-dot ${status}`}
                  role="img"
                  aria-label={statusLabel(status)}
                  data-tooltip={statusLabel(status)}
                />
              ) : unread && !active ? (
                <span
                  className="mini-dot idle"
                  role="img"
                  aria-label={t("New reply")}
                  data-tooltip={t("New reply")}
                />
              ) : null}
              <span className="chat-item-title-text" data-tooltip={titleTooltip}>
                {title}
              </span>
            </span>
            {tags.length > 0 ? (
              <span className="chat-item-tags">
                {tags.slice(0, 3).map((tag) => {
                  const label = tagDisplayName(tag);
                  return (
                    <span
                      key={tag.id}
                      className="chat-item-tag"
                      style={{ color: tag.color, borderColor: tag.color }}
                      data-tooltip={label}
                    >
                      {label}
                    </span>
                  );
                })}
                {tags.length > 3 ? (
                  <span
                    className="chat-item-tag-more"
                    data-tooltip={tags.slice(3).map(tagDisplayName).join(", ")}
                  >
                    +{tags.length - 3}
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        </button>
        <div className="chat-item-end">
          {time.relative && (
            <time className="chat-item-time" dateTime={time.dateTime} data-tooltip={time.detail}>
              {time.relative}
            </time>
          )}
          <div className="chat-item-actions">
        <button
          type="button"
          className={`chat-action chat-pin ${pinned ? "pinned" : ""}`}
          data-tooltip={pinned ? t("Unpin conversation") : t("Pin conversation")}
          aria-label={pinned ? t("Unpin conversation") : t("Pin conversation")}
          aria-pressed={pinned}
          onClick={(event) => {
            event.stopPropagation();
            actions.pinConversation(id, !pinned);
          }}
        >
          <Pin size={12} fill={pinned ? "currentColor" : "none"} />
        </button>
        {!shared && (
          <button
            type="button"
            className={`chat-action chat-more ${menu ? "open" : ""}`}
            data-tooltip={t("More actions")}
            aria-label={t("More actions")}
            aria-haspopup="menu"
            aria-expanded={Boolean(menu)}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              actions.toggleConversationMenu(id, event.currentTarget);
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        )}
          </div>
        </div>
        {menu ? (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            label={t("Conversation actions")}
            onDismiss={actions.closeConversationMenu}
            returnFocusTo={menu.anchor}
          >
            <button
              type="button"
              role="menuitem"
              className="dropdown-option context-menu-item"
              onClick={() => {
                actions.closeConversationMenu();
                actions.renameConversation(id, menu.anchor);
              }}
            >
              <Pencil size={12} aria-hidden="true" />
              {t("Rename conversation")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="dropdown-option context-menu-item"
              onClick={() => {
                actions.closeConversationMenu();
                actions.editConversationTags(id, menu.anchor);
              }}
            >
              <MessageSquare size={12} aria-hidden="true" />
              {t("Edit tags")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="dropdown-option context-menu-item"
              onClick={() => {
                actions.closeConversationMenu();
                actions.archiveConversation(id, !archived);
              }}
            >
              <Archive size={12} aria-hidden="true" />
              {archived ? t("Restore conversation") : t("Archive conversation")}
            </button>
            {archived && (
              <button
                type="button"
                role="menuitem"
                className="dropdown-option context-menu-item danger"
                onClick={() => {
                  actions.closeConversationMenu();
                  actions.deleteConversation(id, menu.anchor);
                }}
              >
                <Trash2 size={12} aria-hidden="true" />
                {t("Delete conversation permanently")}
              </button>
            )}
          </ContextMenu>
        ) : null}
      </div>
    );
  },
  (previous, next) =>
    previous.id === next.id &&
    previous.title === next.title &&
    previous.status === next.status &&
    previous.active === next.active &&
    previous.unread === next.unread &&
    previous.pinned === next.pinned &&
    previous.archived === next.archived &&
    previous.menu === next.menu &&
    previous.shared === next.shared &&
    (previous.tags === next.tags ||
      (previous.tags.length === next.tags.length &&
        previous.tags.every((tag, index) => {
          const other = next.tags[index];
          return (
            tag.id === other.id &&
            tag.name === other.name &&
            tag.color === other.color &&
            Boolean(tag.system) === Boolean(other.system)
          );
        }))) &&
    previous.harnessName === next.harnessName &&
    previous.harnessKind === next.harnessKind &&
    previous.marker?.icon === next.marker?.icon &&
    previous.marker?.badge === next.marker?.badge &&
    previous.harnessMarker === next.harnessMarker &&
    previous.time.relative === next.time.relative &&
    previous.time.dateTime === next.time.dateTime &&
    previous.actions === next.actions,
);

export function Sidebar({
  snapshot,
  selectedId,
  pendingConversation,
  windowChrome = false,
  onPrepareShared,
  onSelect,
  onNew,
  onOpenSettings,
  onDelete,
  onArchive,
  onEditTags,
  onRename,
  onPin,
  onReconnect,
  onDisconnect,
  onRefresh,
  conversationGroupMode,
  showConversationTags = false,
  theme,
  harnessMarker,
  onToggleTheme,
  busy,
  api,
  onToast,
  width,
  panelWidth,
  collapsed,
  autoCollapsed,
  expandable,
  onToggle,
  onSearch,
  searchFocusToken,
  showArchived,
  onShowArchivedChange,
  pluginUpdateCount,
  shortcutHints,
}: {
  snapshot: AppSnapshot;
  selectedId: string | null;
  pendingConversation?: PendingConversation | null;
  /** The desktop window titlebar owns the brand; keep the sidebar toolbar compact. */
  windowChrome?: boolean;
  onPrepareShared?: (draft: PendingConversation) => void;
  onSelect: (id: string) => void;
  onNew: (target?: NewConversationTarget) => void;
  onOpenSettings: (tab?: SettingsTab, pluginId?: string) => void;
  onDelete: (id: string, returnFocusTo?: HTMLElement | null) => void;
  onArchive: (id: string, archived: boolean) => void;
  onEditTags: (id: string, returnFocusTo?: HTMLElement | null) => void;
  onRename: (id: string, returnFocusTo?: HTMLElement | null) => void;
  onPin: (id: string, pinned: boolean) => void;
  onReconnect: (profileId: string) => void;
  onDisconnect: (profileId: string) => void;
  onRefresh: (profileId: string) => void;
  conversationGroupMode: ConversationGroupMode;
  /** Show tag chips below each conversation row (off by default). */
  showConversationTags?: boolean;
  theme: "light" | "dark";
  harnessMarker: HarnessMarkerStyle;
  onToggleTheme: () => void;
  busy: boolean;
  api: AcpRemoteBridge;
  onToast: (text: string, error?: boolean) => void;
  /** Current width of the left sidebar (expanded or collapsed rail). */
  width: number;
  /** Width of the expanded panel, including full-width narrow mode. */
  panelWidth: number;
  /** Whether the left sidebar is collapsed (manually or to preserve the center). */
  collapsed: boolean;
  /** Collapsed automatically because the window does not fit both sidebars. */
  autoCollapsed: boolean;
  /** Whether expanding the sidebar can still preserve the center width. */
  expandable: boolean;
  onToggle: () => void;
  /** Open the sidebar and place focus in the conversation search field. */
  onSearch: () => void;
  /** Incremented by the parent when the collapsed rail's search button is used. */
  searchFocusToken: number;
  /** Controlled archive view filter shared with the main pane selection logic. */
  showArchived: boolean;
  onShowArchivedChange: (showArchived: boolean) => void;
  pluginUpdateCount: number;
  shortcutHints?: {
    newConversation?: string;
    search?: string;
    settings?: string;
  };
}) {
  const android = api.platform === "android";
  const { connections, conversations, profiles, sharedConversations, peers, peerSettings, tags } = snapshot;
  const [pluginScope, setPluginScope] = useState<PluginConnectionScope>(null);
  const [sidebarRefreshToken, setSidebarRefreshToken] = useState(0);
  const [openMenu, setOpenMenu] = useState<{
    kind: MenuKind;
    id: string;
    anchor: HTMLElement;
  } | null>(null);
  const [rowMenu, setRowMenu] = useState<{
    id: string;
    x: number;
    y: number;
    anchor: HTMLElement;
  } | null>(null);
  // Refresh relative timestamps in the session list once a minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const connectionBarRef = useRef<HTMLDivElement>(null);
  // The App hands us fresh inline callbacks every render; rows compare
  // content only, so they call through this stable dispatcher that always
  // forwards to the latest props.
  const latestHandlers = useRef({
    onSelect,
    onNew,
    onOpenSettings,
    onDelete,
    onArchive,
    onEditTags,
    onRename,
    onPin,
    onReconnect,
    onDisconnect,
    onRefresh,
    onToggleTheme,
    onToast,
  });
  latestHandlers.current = {
    onSelect,
    onNew,
    onOpenSettings,
    onDelete,
    onArchive,
    onEditTags,
    onRename,
    onPin,
    onReconnect,
    onDisconnect,
    onRefresh,
    onToggleTheme,
    onToast,
  };
  const actions = useMemo<SidebarActions>(
    () => ({
      select: (id) => latestHandlers.current.onSelect(id),
      newConversation: (target) => latestHandlers.current.onNew(target),
      openSettings: (tab, pluginId) => latestHandlers.current.onOpenSettings(tab, pluginId),
      deleteConversation: (id, returnFocusTo) =>
        latestHandlers.current.onDelete(id, returnFocusTo),
      archiveConversation: (id, archived) => latestHandlers.current.onArchive(id, archived),
      editConversationTags: (id, returnFocusTo) =>
        latestHandlers.current.onEditTags(id, returnFocusTo),
      renameConversation: (id, returnFocusTo) =>
        latestHandlers.current.onRename(id, returnFocusTo),
      pinConversation: (id, pinned) => latestHandlers.current.onPin(id, pinned),
      toggleConversationMenu: (id, anchor) => {
        const rect = anchor.getBoundingClientRect();
        setOpenMenu(null);
        setRowMenu((current) =>
          current?.id === id ? null : { id, x: rect.left, y: rect.bottom + 4, anchor },
        );
      },
      closeConversationMenu: () => setRowMenu(null),
      reconnect: (profileId) => latestHandlers.current.onReconnect(profileId),
      disconnect: (profileId) => latestHandlers.current.onDisconnect(profileId),
      refresh: (profileId) => latestHandlers.current.onRefresh(profileId),
      toggleTheme: () => latestHandlers.current.onToggleTheme(),
      toggleMenu: (kind, id, anchor) => {
        setPluginScope(null);
        setSidebarRefreshToken((token) => token + 1);
        setRowMenu(null);
        setOpenMenu((current) =>
          current && current.kind === kind && current.id === id
            ? null
            : { kind, id, anchor },
        );
      },
      closeMenu: () => setOpenMenu(null),
      openPeerSharing: () => latestHandlers.current.onOpenSettings("peers"),
      toast: (text, error) => latestHandlers.current.onToast(text, error),
    }),
    [],
  );

  useEffect(() => {
    if (collapsed) setOpenMenu(null);
  }, [collapsed]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (connectionBarRef.current?.contains(target)) return;
      // Connection menus and their dropdowns are portaled to <body>, but
      // interacting with them still belongs to the open connection menu.
      if (target?.closest?.(".conn-menu, .dropdown-menu")) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector(".dropdown-menu")) setOpenMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const locale = useLocale();
  const scopedConversations = useMemo(
    () =>
      pluginScope
        ? conversations.filter(
            (conv) =>
              conv.pluginId === pluginScope.pluginId &&
              conv.pluginConnectionId === pluginScope.itemId,
          )
        : conversations,
    [conversations, pluginScope],
  );
  const profilesById = useMemo(() => {
    const map = new Map<string, ServerProfile>();
    for (const profile of profiles) map.set(profile.id, profile);
    return map;
  }, [profiles]);
  const onlineCount = useMemo(
    () => connections.filter((item) => item.status === "online").length,
    [connections],
  );
  const [groupCollapsed, setGroupCollapsed] = useState<Record<string, boolean>>(() =>
    loadWorkspaceCollapsed(),
  );
  // User-raised visible-session counts per workspace. An absent key means the
  // default page; the selected/active conversations are revealed on top of it.
  const [sessionWatermarks, setSessionWatermarks] = useState<Record<string, number>>(() =>
    loadSessionWatermarks(),
  );
  useEffect(() => {
    saveWorkspaceCollapsed(groupCollapsed);
  }, [groupCollapsed]);
  useEffect(() => {
    saveSessionWatermarks(sessionWatermarks);
  }, [sessionWatermarks]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [searchSuggestionsFocused, setSearchSuggestionsFocused] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const tagSuggestionsRef = useRef<HTMLDivElement>(null);
  const searchOpenerRef = useRef<HTMLElement | null>(null);
  const restoreSearchFocusRef = useRef(false);
  const pendingSearchFocus = useRef(false);
  const lastSearchToken = useRef(searchFocusToken);
  const toggle = useCallback(
    (key: string) => setGroupCollapsed((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );

  useEffect(() => {
    if (searchFocusToken === lastSearchToken.current) return;
    lastSearchToken.current = searchFocusToken;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      searchOpenerRef.current = active;
    }
    pendingSearchFocus.current = true;
    setSearchOpen(true);
    setSearchFocusRequest((token) => token + 1);
  }, [searchFocusToken]);

  useEffect(() => {
    if (!pendingSearchFocus.current || collapsed || !searchOpen) return;
    pendingSearchFocus.current = false;
    const input = searchInputRef.current;
    input?.focus();
    input?.select();
  }, [collapsed, searchOpen, searchFocusRequest]);

  const requestSearchFocus = useCallback(() => {
    const active = document.activeElement;
    searchOpenerRef.current =
      active instanceof HTMLElement && active !== document.body
        ? active
        : searchToggleRef.current;
    pendingSearchFocus.current = true;
    setSearchOpen(true);
    setSearchFocusRequest((token) => token + 1);
  }, []);

  const closeSearch = useCallback(() => {
    pendingSearchFocus.current = false;
    restoreSearchFocusRef.current = true;
    setSearchQuery("");
    setSelectedTagIds([]);
    setSearchSuggestionsFocused(false);
    setActiveSuggestionIndex(0);
    if (showArchived) onShowArchivedChange(false);
    setSearchOpen(false);
  }, [onShowArchivedChange, showArchived]);

  useEffect(() => {
    if (searchOpen || !restoreSearchFocusRef.current) return;
    restoreSearchFocusRef.current = false;
    const opener = searchOpenerRef.current;
    searchOpenerRef.current = null;
    const usableOpener =
      opener &&
      opener.isConnected &&
      !opener.closest("[inert]") &&
      opener.getClientRects().length > 0
        ? opener
        : null;
    (usableOpener ?? searchToggleRef.current)?.focus({ preventScroll: true });
  }, [searchOpen]);

  const filterableTags = useMemo(() => {
    const used = new Set<string>();
    for (const conv of [...conversations, ...sharedConversations]) {
      for (const id of conv.tagIds || []) used.add(id);
    }
    return tags.filter(
      (tag) => !tag.system && tag.id !== "system:archived" && used.has(tag.id),
    );
  }, [conversations, sharedConversations, tags]);
  useEffect(() => {
    setSelectedTagIds((current) => {
      const next = current.filter(
        (id) => id === UNTAGGED_TAG_FILTER || filterableTags.some((tag) => tag.id === id),
      );
      return next.length === current.length ? current : next;
    });
  }, [filterableTags]);
  const tagFilterOptions = useMemo(
    () => [
      ...filterableTags.map((tag) => ({
        id: tag.id,
        name: tagDisplayName(tag),
        color: tag.color || "",
      })),
      { id: UNTAGGED_TAG_FILTER, name: t("Untagged"), color: "" },
    ],
    [filterableTags, locale],
  );
  const archiveFilterOptions = useMemo(
    () => [
      {
        value: "open" as const,
        name: t("Unarchived"),
        hint: "is:open",
        aliases: SIDEBAR_ARCHIVE_FILTER_ALIASES.open,
      },
      {
        value: "archived" as const,
        name: t("Archived"),
        hint: "is:archived",
        aliases: SIDEBAR_ARCHIVE_FILTER_ALIASES.archived,
      },
    ],
    [locale],
  );
  const selectedTags = useMemo(
    () =>
      selectedTagIds.map((id) => {
        if (id === UNTAGGED_TAG_FILTER) {
          return { id, name: t("Untagged"), color: "" };
        }
        const tag = tags.find((item) => item.id === id);
        return {
          id,
          name: tag ? tagDisplayName(tag) : id,
          color: tag?.color || "",
        };
      }),
    [selectedTagIds, tags, locale],
  );
  const tagToken = useMemo(() => readSidebarTagToken(searchQuery), [searchQuery]);
  const statusToken = useMemo(() => readSidebarStatusToken(searchQuery), [searchQuery]);
  const activeToken = statusToken ?? tagToken;
  const freeTextQuery = activeToken ? activeToken.before : searchQuery;
  const searching = freeTextQuery.trim().length > 0;
  const filtering = searching || selectedTagIds.length > 0 || showArchived;
  const tagSuggestionsOpen =
    searchOpen && searchSuggestionsFocused && tagToken !== null && statusToken === null;
  const statusSuggestionsOpen =
    searchOpen && searchSuggestionsFocused && statusToken !== null;
  const suggestionsOpen = tagSuggestionsOpen || statusSuggestionsOpen;
  const tagSuggestions = useMemo(() => {
    if (!tagSuggestionsOpen || !tagToken) return [];
    const terms = tagToken.term
      .toLocaleLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return tagFilterOptions.filter((option) => {
      if (selectedTagIds.includes(option.id)) return false;
      const haystack = `${option.name}\n${option.id}`.toLocaleLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [tagFilterOptions, tagSuggestionsOpen, tagToken, selectedTagIds]);
  const statusSuggestions = useMemo(() => {
    if (!statusSuggestionsOpen || !statusToken) return [];
    const terms = statusToken.term
      .toLocaleLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return archiveFilterOptions.filter((option) => {
      const haystack = `${option.value}\n${option.name}\n${option.aliases.join("\n")}`.toLocaleLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [archiveFilterOptions, statusSuggestionsOpen, statusToken]);
  const suggestionCount = statusSuggestionsOpen
    ? statusSuggestions.length
    : tagSuggestions.length;
  const activeSuggestion = suggestionCount
    ? Math.min(activeSuggestionIndex, suggestionCount - 1)
    : 0;
  useEffect(() => {
    if (statusSuggestionsOpen && statusToken && !statusToken.term.trim()) {
      const current = archiveFilterOptions.findIndex(
        (option) => option.value === (showArchived ? "archived" : "open"),
      );
      setActiveSuggestionIndex(current >= 0 ? current : 0);
      return;
    }
    setActiveSuggestionIndex(0);
  }, [
    archiveFilterOptions,
    selectedTagIds.length,
    showArchived,
    statusSuggestionsOpen,
    statusToken,
    suggestionsOpen,
    tagToken?.term,
  ]);
  useEffect(() => {
    if (!suggestionsOpen) return;
    const node = tagSuggestionsRef.current?.querySelector<HTMLElement>(
      `[data-suggestion-index="${activeSuggestion}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [activeSuggestion, suggestionsOpen, suggestionCount]);
  useEffect(() => {
    if (!suggestionsOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && searchContainerRef.current?.contains(target)) return;
      setSearchSuggestionsFocused(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [suggestionsOpen]);

  const addTagFilter = useCallback((tagId: string) => {
    setSelectedTagIds((current) => addSelectedTag(current, tagId));
    setSearchQuery((current) => {
      const token = readSidebarTagToken(current);
      return token ? token.before.trimEnd() : current;
    });
    setActiveSuggestionIndex(0);
    searchInputRef.current?.focus();
  }, []);
  const removeTagFilter = useCallback((tagId: string) => {
    setSelectedTagIds((current) => current.filter((id) => id !== tagId));
    searchInputRef.current?.focus();
  }, []);
  const chooseArchiveFilter = useCallback(
    (scope: SidebarArchiveScope) => {
      onShowArchivedChange(scope === "archived");
      setSearchQuery((current) => {
        const token = readSidebarStatusToken(current);
        return token ? token.before.trimEnd() : current;
      });
      setActiveSuggestionIndex(0);
      searchInputRef.current?.focus();
    },
    [onShowArchivedChange],
  );
  const clearArchiveFilter = useCallback(() => {
    onShowArchivedChange(false);
    searchInputRef.current?.focus();
  }, [onShowArchivedChange]);
  const clearSearchFilters = useCallback(() => {
    setSearchQuery("");
    setSelectedTagIds([]);
    setActiveSuggestionIndex(0);
    if (showArchived) onShowArchivedChange(false);
  }, [onShowArchivedChange, showArchived]);
  const handleSearchChange = useCallback(
    (next: string, composing = false) => {
      if (!composing && /\s$/.test(next)) {
        const trimmed = next.replace(/\s+$/, "");
        const statusToken = readSidebarStatusToken(trimmed);
        if (statusToken) {
          const term = statusToken.term.trim().toLocaleLowerCase();
          if (!term) {
            setSearchQuery(statusToken.before.trimEnd());
            return;
          }
          const scope = parseSidebarArchiveFilter(term);
          if (scope) {
            onShowArchivedChange(scope === "archived");
            setSearchQuery(statusToken.before.trimEnd());
            setActiveSuggestionIndex(0);
            return;
          }
          // Keep an unmatched `is:` token active while the user narrows the
          // archive filter suggestions.
          setSearchQuery(statusToken.before + statusToken.prefix + statusToken.term);
          return;
        }
        const token = readSidebarTagToken(trimmed);
        if (token) {
          const term = token.term.toLocaleLowerCase();
          if (!term) {
            setSearchQuery(token.before.trimEnd());
            return;
          }
          const matches = tagFilterOptions.filter((option) => {
            if (selectedTagIds.includes(option.id)) return false;
            const name = option.name.toLocaleLowerCase();
            const id = option.id.toLocaleLowerCase();
            return name === term || id === term || name.startsWith(term);
          });
          const exact = matches.filter(
            (option) =>
              option.name.toLocaleLowerCase() === term ||
              option.id.toLocaleLowerCase() === term,
          );
          const picked =
            exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null;
          if (picked) {
            setSelectedTagIds((current) => addSelectedTag(current, picked.id));
            setSearchQuery(token.before.trimEnd());
            setActiveSuggestionIndex(0);
            return;
          }
          // Keep the trailing tag token active while the user is still
          // narrowing the suggestion list (e.g. a partial or shared prefix).
          setSearchQuery(token.before + token.prefix + token.term);
          return;
        }
      }
      setSearchQuery(next);
    },
    [onShowArchivedChange, tagFilterOptions, selectedTagIds],
  );
  const openTagPicker = useCallback(() => {
    if (readSidebarTagToken(searchQuery)) {
      searchInputRef.current?.focus();
      return;
    }
    const status = readSidebarStatusToken(searchQuery);
    const base = status ? status.before : searchQuery;
    const needsSpace = base.length > 0 && !/\s$/.test(base);
    const next = `${base}${needsSpace ? " " : ""}#`;
    setSearchQuery(next);
    window.requestAnimationFrame(() => {
      const input = searchInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(next.length, next.length);
    });
  }, [searchQuery]);
  const openStatusPicker = useCallback(() => {
    if (readSidebarStatusToken(searchQuery)) {
      searchInputRef.current?.focus();
      return;
    }
    const tag = readSidebarTagToken(searchQuery);
    const base = tag ? tag.before : searchQuery;
    const needsSpace = base.length > 0 && !/\s$/.test(base);
    const next = `${base}${needsSpace ? " " : ""}is:`;
    setSearchQuery(next);
    window.requestAnimationFrame(() => {
      const input = searchInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(next.length, next.length);
    });
  }, [searchQuery]);

  const visibleScopedConversations = useMemo(
    () => scopedConversations.filter((conv) => showArchived ? Boolean(conv.archivedAt) : !conv.archivedAt),
    [scopedConversations, showArchived],
  );
  const filteredConversations = useMemo(
    () =>
      filterConversationsByTags(
        filterConversationsByQuery(visibleScopedConversations, freeTextQuery, tags),
        selectedTagIds,
        tags,
      ),
    [visibleScopedConversations, freeTextQuery, tags, selectedTagIds],
  );
  const localGroups = useMemo(
    () => groupConversationsForSidebar(filteredConversations, profiles, tags, conversationGroupMode),
    [filteredConversations, profiles, tags, conversationGroupMode, locale],
  );
  const sharedGroups = useMemo(
    () =>
      pluginScope
        ? []
        : groupSharedConversations(
            filterConversationsByTags(
              filterConversationsByQuery(sharedConversations, freeTextQuery, tags),
              selectedTagIds,
              tags,
            ),
          ),
    [pluginScope, sharedConversations, freeTextQuery, tags, selectedTagIds, locale],
  );
  const groups = [...localGroups, ...sharedGroups];
  const visiblePending = !filtering ? pendingConversation : null;
  const pendingGroupKey = visiblePending ? pendingWorkspaceGroupKey(visiblePending) : null;
  const standaloneDraft = visiblePending && !groups.some((group) =>
    pendingGroupKey === `${"peerId" in group ? "peer" : "local"}:${group.key}`,
  ) ? visiblePending : null;
  const sharedOnly = localGroups.length === 0 && (!visiblePending || Boolean(visiblePending.peerId)) &&
    (sharedGroups.length > 0 || Boolean(visiblePending?.peerId));
  const pendingRow = visiblePending && (
    <div className="chat-item active">
      <div className="chat-item-main" aria-current="true">
        <HarnessMarker
          kind={visiblePending.harnessKind}
          name={visiblePending.harnessName}
          style={harnessMarker}
        />
        <span className="chat-item-text">
          <span className="chat-item-title"><span className="chat-item-title-text">{visiblePending.title}</span></span>
        </span>
      </div>
    </div>
  );
  const withShortcut = (label: string, shortcut?: string) =>
    shortcut ? `${label} · ${shortcut}` : label;

  const newConversationButton = !android ? (
    <button
      data-guide="new"
      className="new-chat-btn"
      data-blocked-reason={onlineCount === 0 ? "host" : busy ? "busy" : undefined}
      onClick={() => actions.newConversation()}
      disabled={onlineCount === 0 || busy}
    >
      <Plus size={15} />
      {t("New conversation")}
    </button>
  ) : null;
  const searchButton = (
    <button
      type="button"
      data-guide="search"
      ref={searchToggleRef}
      className="icon-btn sidebar-search-btn"
      data-tooltip={withShortcut(t("Search conversations"), shortcutHints?.search)}
      aria-label={t("Search conversations")}
      aria-expanded={searchOpen}
      aria-controls="sidebar-search-input"
      onClick={() => {
        if (searchOpen) closeSearch();
        else requestSearchFocus();
      }}
    >
      <Search size={15} />
    </button>
  );
  const collapseButton = (
    <button
      type="button"
      className="icon-btn sidebar-collapse-btn"
      data-guide="sidebar-close"
      data-tooltip={t("Collapse sidebar")}
      aria-label={t("Collapse sidebar")}
      aria-expanded={true}
      onClick={onToggle}
    >
      <PanelLeftClose size={15} />
    </button>
  );

  return (
    <aside
      className={`sidebar ${collapsed ? "collapsed" : "expanded"}`}
      style={{ width, minWidth: width }}
      aria-label={collapsed ? t("Sidebar collapsed") : t("Sidebar")}
    >
      <div className="sidebar-rail" aria-hidden={!collapsed} inert={!collapsed}>
        <div className="sidebar-rail-top">
          {!windowChrome && (
            <div className="sidebar-rail-mark" aria-hidden="true">
              <BrandMark size={17} />
            </div>
          )}
          <button
            type="button"
            className="icon-btn sidebar-expand-btn"
            data-guide="sidebar-toggle"
            data-tooltip={
              !expandable
                ? t("Window is too narrow to expand the sidebar")
                : autoCollapsed
                  ? t("Expand sidebar (the preview will collapse automatically)")
                  : t("Expand sidebar")
            }
            aria-label={t("Expand sidebar")}
            aria-expanded={false}
            disabled={!expandable}
            onClick={onToggle}
          >
            <PanelLeftOpen size={16} />
          </button>
          {!android && (
            <button
              type="button"
              data-guide="new"
              className="icon-btn sidebar-rail-new"
              data-blocked-reason={onlineCount === 0 ? "host" : busy ? "busy" : undefined}
              data-tooltip={withShortcut(t("New conversation"), shortcutHints?.newConversation)}
              aria-label={t("New conversation")}
              disabled={onlineCount === 0 || busy}
              onClick={() => actions.newConversation()}
            >
              <Plus size={16} />
            </button>
          )}
          <button
            type="button"
            data-guide="search"
            className="icon-btn sidebar-rail-search"
            data-tooltip={withShortcut(t("Search conversations"), shortcutHints?.search)}
            aria-label={t("Search conversations")}
            onClick={onSearch}
          >
            <Search size={16} />
          </button>
        </div>
        <div className="sidebar-rail-bottom">
          <button
            type="button"
            data-guide="settings"
            className="icon-btn sidebar-rail-settings"
            data-tooltip={withShortcut(
              pluginUpdateCount > 0
                ? pluginUpdateCount === 1
                  ? t("Settings (1 plugin update available)")
                  : t("Settings ({count} plugin updates available)", {
                      count: pluginUpdateCount,
                    })
                : t("Settings"),
              shortcutHints?.settings,
            )}
            aria-label={t("Settings")}
            onClick={() => actions.openSettings()}
          >
            <Settings size={16} />
            {pluginUpdateCount > 0 ? (
              <span className="sidebar-rail-badge" aria-hidden="true">
                {pluginUpdateCount > 9 ? "9+" : pluginUpdateCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className="icon-btn sidebar-rail-theme"
            onClick={actions.toggleTheme}
            data-tooltip={theme === "dark" ? t("Switch to light mode") : t("Switch to dark mode")}
            aria-label={theme === "dark" ? t("Switch to light mode") : t("Switch to dark mode")}
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </div>
      <div
        className="sidebar-panel"
        style={{ width: panelWidth, minWidth: panelWidth }}
        aria-hidden={collapsed}
        inert={collapsed}
      >
        {windowChrome ? (
          <div className="sidebar-toolbar">
            {newConversationButton}
            {searchButton}
            {collapseButton}
          </div>
        ) : (
          <>
            <div className="sidebar-head">
              <div className="brand">
                <div className="brand-mark">
                  <BrandMark size={17} />
                </div>
                <div className="brand-text">
                  <div className="brand-name">ACP Remote</div>
                  <div className="brand-sub">{t("Remote Harness workspace")}</div>
                </div>
              </div>
              <div className="sidebar-head-actions">
                {searchButton}
                {collapseButton}
              </div>
            </div>
            {newConversationButton ? (
              <div className="sidebar-section">{newConversationButton}</div>
            ) : null}
          </>
        )}

        <div className="conn-bar" ref={connectionBarRef}>
          <div className="conn-bar-icons">
            {!android && connections.map((connection) => {
              const profileId = connection.profileId;
              if (!profileId) return null;
              return (
                <ConnectionButton
                  key={profileId}
                  {...connectionButtonView(connection, profilesById.get(profileId))}
                  menuOpen={openMenu?.kind === "server" && openMenu.id === profileId}
                  menuAnchor={
                    openMenu?.kind === "server" && openMenu.id === profileId
                      ? openMenu.anchor
                      : null
                  }
                  busy={busy}
                  actions={actions}
                />
              );
            })}

            <PluginConnectionEntries
              snapshot={snapshot}
              api={api}
              scope={pluginScope}
              onSelectScope={(next) => {
                setPluginScope(next);
                setSidebarRefreshToken((token) => token + 1);
              }}
              onRefreshSidebar={() => setSidebarRefreshToken((token) => token + 1)}
              onToast={actions.toast}
              refreshToken={sidebarRefreshToken}
            />

            {peers.map((peer) => {
              const menuOpen = openMenu?.kind === "peer" && openMenu.id === peer.id;
              const statusText = peerStatusText(peer);
              return (
                <div className="conn-icon-wrap" key={`peer-${peer.id}`}>
                  <button
                    type="button"
                    className={`conn-icon-btn peer ${peer.online ? "online" : "offline"} ${menuOpen ? "open" : ""}`}
                    data-tone={connectionTone(peer.id)}
                    data-tooltip={`${peer.name} · ${statusText} · ID ${peer.deviceId || peer.id}`}
                    aria-label={`${peer.name} · ${statusText} · ID ${peer.deviceId || peer.id}`}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={(event) => actions.toggleMenu("peer", peer.id, event.currentTarget)}
                  >
                    <PeerDeviceIcon platform={peer.platform} />
                    <span className={`conn-status-dot ${peer.online ? "online" : "offline"}`} />
                  </button>
                  {menuOpen ? (
                    <Suspense fallback={null}>
                      <PeerConnectionMenu
                        anchor={openMenu.anchor}
                        peer={peer}
                        peerSettings={peerSettings}
                        sharedConversations={sharedConversations}
                        api={api}
                        onClose={actions.closeMenu}
                        onSelect={actions.select}
                        onPrepare={onPrepareShared}
                        onToast={actions.toast}
                        onOpenSharingSettings={actions.openPeerSharing}
                      />
                    </Suspense>
                  ) : null}
                </div>
              );
            })}
          </div>
          <button
            className="icon-btn conn-settings-btn"
            onClick={() => {
              actions.closeMenu();
              actions.openSettings(android ? "peers" : "servers");
            }}
            disabled={busy}
            data-tooltip={t(android ? "Connect a computer" : "Server settings")}
            aria-label={t(android ? "Connect a computer" : "Server settings")}
          >
            <Settings size={16} />
          </button>
        </div>

        {pluginScope || android || sharedOnly ? (
          <div className="sidebar-label">
            <span>{pluginScope ? pluginScope.label : t("Shared workspaces")}</span>
            {pluginScope ? (
              <button
                type="button"
                className="sidebar-label-clear"
                data-tooltip={t("Show all workspaces")}
                onClick={() => {
                  setPluginScope(null);
                  setSidebarRefreshToken((token) => token + 1);
                }}
              >
                {t("All")}
              </button>
            ) : null}
          </div>
        ) : null}

        {searchOpen ? (
          <div className="sidebar-search" ref={searchContainerRef}>
            <div className="sidebar-search-box">
              <Search size={13} className="sidebar-search-icon" aria-hidden="true" />
              <div className="sidebar-search-entry">
                {showArchived ? (
                  <span className="sidebar-search-tag sidebar-search-status-chip">
                    <Archive size={11} aria-hidden="true" />
                    <span className="sidebar-search-tag-name">{t("Archived")}</span>
                    <button
                      type="button"
                      className="sidebar-search-tag-remove"
                      aria-label={t("Remove archive filter")}
                      data-tooltip={t("Remove archive filter")}
                      onClick={clearArchiveFilter}
                    >
                      <X size={10} aria-hidden="true" />
                    </button>
                  </span>
                ) : null}
                {selectedTags.map((tag) => (
                  <span
                    key={tag.id}
                    className="sidebar-search-tag"
                    style={
                      tag.color
                        ? {
                            borderColor: `color-mix(in oklab, ${tag.color} 45%, var(--border))`,
                            background: `color-mix(in oklab, ${tag.color} 12%, transparent)`,
                          }
                        : undefined
                    }
                  >
                    <span
                      className="sidebar-search-tag-dot"
                      style={{ background: tag.color || "var(--muted-foreground)" }}
                      aria-hidden="true"
                    />
                    <span className="sidebar-search-tag-name">{tag.name}</span>
                    <button
                      type="button"
                      className="sidebar-search-tag-remove"
                      aria-label={t("Remove tag filter “{name}”", { name: tag.name })}
                      data-tooltip={t("Remove tag filter “{name}”", { name: tag.name })}
                      onClick={() => removeTagFilter(tag.id)}
                    >
                      <X size={10} aria-hidden="true" />
                    </button>
                  </span>
                ))}
                <input
                  id="sidebar-search-input"
                  ref={searchInputRef}
                  type="search"
                  className="sidebar-search-input"
                  placeholder={t("Search conversations…")}
                  aria-label={t("Search conversations")}
                  value={searchQuery}
                  autoComplete="off"
                  spellCheck={false}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={suggestionsOpen}
                  aria-controls={suggestionsOpen ? "sidebar-tag-suggestions" : undefined}
                  aria-activedescendant={
                    suggestionsOpen && suggestionCount
                      ? `sidebar-search-option-${activeSuggestion}`
                      : undefined
                  }
                  onFocus={() => setSearchSuggestionsFocused(true)}
                  onBlur={(event) => {
                    const next = event.relatedTarget as Node | null;
                    if (next && searchContainerRef.current?.contains(next)) return;
                    if (next) setSearchSuggestionsFocused(false);
                  }}
                  onChange={(event) => {
                    const native = event.nativeEvent as InputEvent;
                    handleSearchChange(event.target.value, native.isComposing === true);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (
                      suggestionsOpen &&
                      (event.key === "ArrowDown" || event.key === "ArrowUp")
                    ) {
                      event.preventDefault();
                      if (suggestionCount) {
                        setActiveSuggestionIndex((current) => {
                          const index = Math.min(current, suggestionCount - 1);
                          return event.key === "ArrowDown"
                            ? (index + 1) % suggestionCount
                            : (index - 1 + suggestionCount) % suggestionCount;
                        });
                      }
                      return;
                    }
                    if (suggestionsOpen && event.key === "Enter" && suggestionCount) {
                      event.preventDefault();
                      if (statusSuggestionsOpen) {
                        const picked = statusSuggestions[activeSuggestion];
                        if (picked) chooseArchiveFilter(picked.value);
                      } else {
                        const picked = tagSuggestions[activeSuggestion];
                        if (picked) addTagFilter(picked.id);
                      }
                      return;
                    }
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (searchQuery) setSearchQuery("");
                    else if (selectedTagIds.length) setSelectedTagIds([]);
                    else if (showArchived) onShowArchivedChange(false);
                    else closeSearch();
                  }}
                />
              </div>
              <button
                type="button"
                className="icon-btn sidebar-search-tag-btn"
                data-tooltip={t("Add tag filter")}
                aria-label={t("Add tag filter")}
                aria-haspopup="listbox"
                aria-expanded={tagSuggestionsOpen}
                onClick={openTagPicker}
              >
                <Tag size={13} />
              </button>
              <button
                type="button"
                className={`icon-btn sidebar-search-status-btn ${showArchived ? "active" : ""}`}
                data-tooltip={t("Filter by archive status")}
                aria-label={t("Filter by archive status")}
                aria-haspopup="listbox"
                aria-expanded={statusSuggestionsOpen}
                onClick={openStatusPicker}
              >
                <Archive size={13} />
              </button>
              {searchQuery || selectedTagIds.length > 0 || showArchived ? (
                <button
                  type="button"
                  className="icon-btn"
                  data-tooltip={t("Clear search")}
                  aria-label={t("Clear search")}
                  onClick={() => {
                    clearSearchFilters();
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>
            {suggestionsOpen ? (
              <div
                id="sidebar-tag-suggestions"
                ref={tagSuggestionsRef}
                className="sidebar-tag-suggestions"
                role="listbox"
                aria-label={
                  statusSuggestionsOpen
                    ? t("Filter by archive status")
                    : t("Filter by tag")
                }
              >
                <div className="sidebar-tag-suggestions-head">
                  {statusSuggestionsOpen
                    ? t("Filter by archive status")
                    : t("Filter by tag")}
                </div>
                {statusSuggestionsOpen ? (
                  statusSuggestions.length ? (
                    statusSuggestions.map((option, index) => (
                      <button
                        key={option.value}
                        id={`sidebar-search-option-${index}`}
                        type="button"
                        role="option"
                        aria-selected={index === activeSuggestion}
                        className={`sidebar-tag-option ${index === activeSuggestion ? "active" : ""}`}
                        data-suggestion-index={index}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActiveSuggestionIndex(index)}
                        onClick={() => chooseArchiveFilter(option.value)}
                      >
                        <span className="sidebar-tag-option-icon" aria-hidden="true">
                          {option.value === "archived" ? (
                            <Archive size={12} />
                          ) : (
                            <MessageSquare size={12} />
                          )}
                        </span>
                        <span className="sidebar-tag-option-name">{option.name}</span>
                        <span className="sidebar-tag-option-hint">{option.hint}</span>
                      </button>
                    ))
                  ) : (
                    <div className="sidebar-tag-suggestions-empty">
                      {t("No matching archive filters")}
                    </div>
                  )
                ) : tagSuggestions.length ? (
                  tagSuggestions.map((option, index) => (
                    <button
                      key={option.id}
                      id={`sidebar-search-option-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === activeSuggestion}
                      className={`sidebar-tag-option ${index === activeSuggestion ? "active" : ""}`}
                      data-suggestion-index={index}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveSuggestionIndex(index)}
                      onClick={() => addTagFilter(option.id)}
                    >
                      <span
                        className="sidebar-tag-option-dot"
                        style={{ background: option.color || "var(--muted-foreground)" }}
                        aria-hidden="true"
                      />
                      <span className="sidebar-tag-option-name">{option.name}</span>
                    </button>
                  ))
                ) : (
                  <div className="sidebar-tag-suggestions-empty">{t("No matching tags")}</div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="chat-list">
          {standaloneDraft && (
            <div className="ws-group">
              <div className="ws-group-head" data-tooltip={standaloneDraft.workspacePath}>
                <span className="ws-group-toggle">
                  <span className="ws-group-name">{standaloneDraft.workspaceName}</span>
                </span>
              </div>
              {pendingRow}
            </div>
          )}
          {groups.length === 0 && !visiblePending ? (
            showArchived && !searching && selectedTagIds.length === 0 ? (
              <div style={{ padding: "18px 10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: "calc(12px * var(--ui-font-scale, 1))" }}>
                <Archive size={18} style={{ opacity: 0.5, marginBottom: 6 }} />
                <div>{t("No archived conversations")}</div>
                <div style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => onShowArchivedChange(false)}
                  >
                    {t("View active conversations")}
                  </button>
                </div>
              </div>
            ) : filtering ? (
              <div style={{ padding: "18px 10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: "calc(12px * var(--ui-font-scale, 1))" }}>
                <Search size={18} style={{ opacity: 0.5, marginBottom: 6 }} />
                <div>{t("No matching conversations")}</div>
              </div>
            ) : (
              <div style={{ padding: "18px 10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: "calc(12px * var(--ui-font-scale, 1))" }}>
                <MessageSquare size={18} style={{ opacity: 0.5, marginBottom: 6 }} />
                <div>{t("No conversations yet")}</div>
                <div style={{ marginTop: 2 }}>
                  {android ? <button className="btn" onClick={actions.openPeerSharing}>{t("Connect a computer")}</button> : t("Connect to Local or a server, then click “New conversation”")}
                </div>
              </div>
            )
          ) : (
            groups.map((group, index) => {
              const shared = "peerId" in group;
              const name = shared ? group.workspaceName : group.name;
              const key = shared ? `peer:${group.key}` : `local:${group.key}`;
              const pageKey = shared ? key : group.key;
              const isCollapsed = !filtering && Boolean(groupCollapsed[key]);
              const baseline = workspaceSessionWatermark(group.conversations, selectedId);
              const watermark = filtering
                ? group.conversations.length
                : Math.max(baseline, sessionWatermarks[pageKey] ?? 0);
              const visibleConversations = group.conversations.slice(0, watermark);
              const hiddenCount = group.conversations.length - visibleConversations.length;
              const canCollapse = !filtering && group.conversations.length > baseline;
              const targetOnline = shared ? group.online : group.profileId
                ? connections.some(
                    (item) => item.profileId === group.profileId && item.status === "online",
                  )
                : onlineCount > 0;
              const addDisabled = !targetOnline || busy;
              return (
                <div key={key} className={shared && !group.online ? "ws-group offline" : "ws-group"}>
                  {shared && index === localGroups.length && index > 0 && (
                    <div className="sidebar-label shared-label">{t("Shared workspaces")}</div>
                  )}
                  <div className="ws-group-head" data-tooltip={group.workspacePath}>
                    <button
                      type="button"
                      className="ws-group-toggle"
                      onClick={() => {
                        if (!filtering && !isCollapsed) {
                          setSessionWatermarks((prev) =>
                            resetWorkspaceSessionWatermark(prev, pageKey),
                          );
                        }
                        toggle(key);
                      }}
                      aria-expanded={!isCollapsed}
                    >
                      {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      <span className="ws-group-name">{name}</span>
                      {shared && <Monitor size={12} aria-hidden="true" />}
                      <span className="ws-group-meta">{shared ? group.peerName : group.machine}</span>
                    </button>
                    {shared ? (
                      <span className={`ws-badge ${!group.online ? "offline" : group.readOnly ? "readonly" : "continue"}`}>
                        {!group.online ? t("Offline") : group.readOnly ? t("Read-only") : t("Continue")}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="ws-group-add"
                        data-tooltip={
                          targetOnline
                            ? t("New conversation in “{name}”", { name: group.name })
                            : t("Cannot start a new conversation: {machine} is not connected", {
                                machine: group.machine,
                              })
                        }
                        aria-label={t("New conversation in “{name}”", { name: group.name })}
                        disabled={addDisabled}
                        onClick={() =>
                          actions.newConversation({
                            profileId: group.profileId,
                            workspacePath: group.workspacePath,
                            filesSide: group.filesSide,
                          })
                        }
                      >
                        <Plus size={13} />
                      </button>
                    )}
                  </div>
                  {pendingGroupKey === key ? pendingRow : null}
                  {isCollapsed
                    ? null
                    : visibleConversations.map((conv) => {
                        return (
                          <ConversationRow
                            key={conv.id}
                            id={conv.id}
                            title={conv.title}
                            status={conv.status}
                            active={conv.id === selectedId}
                            unread={Boolean(conv.unread)}
                            pinned={Boolean(conv.pinned)}
                            archived={Boolean(conv.archivedAt)}
                            menu={rowMenu?.id === conv.id ? rowMenu : null}
                            shared={shared}
                            tags={
                              showConversationTags
                                ? (conv.tagIds || [])
                                    .map((tagId) => tags.find((tag) => tag.id === tagId))
                                    .filter((tag): tag is ConversationTag => Boolean(tag))
                                : []
                            }
                            harnessName={conv.harnessLabel.split(" · ")[0] || conv.harnessKind.toUpperCase()}
                            harnessKind={conv.harnessKind}
                            marker={conv.marker}
                            harnessMarker={harnessMarker}
                            time={sidebarConversationTime(conv, now)}
                            actions={actions}
                          />
                        );
                      })}
                  {isCollapsed ? null : canCollapse ? (
                    <button
                      type="button"
                      className="ws-group-more"
                      aria-expanded={hiddenCount === 0}
                      onClick={() => {
                        if (hiddenCount === 0) {
                          setSessionWatermarks((prev) => {
                            const next = { ...prev };
                            delete next[pageKey];
                            return next;
                          });
                          return;
                        }
                        setSessionWatermarks((prev) => ({
                          ...prev,
                          [pageKey]:
                            hiddenCount <= WORKSPACE_SESSION_PAGE_SIZE
                              ? Number.POSITIVE_INFINITY
                              : watermark + WORKSPACE_SESSION_PAGE_SIZE,
                        }));
                      }}
                    >
                      {hiddenCount === 0
                        ? t("Collapse")
                        : hiddenCount === 1
                          ? t("Show 1 more conversation")
                          : t("Show {count} more conversations", { count: hiddenCount })}
                    </button>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        <SidebarPluginWidgets
          snapshot={snapshot}
          selectedId={selectedId}
          api={api}
          onSelect={onSelect}
          refreshToken={sidebarRefreshToken}
          onDataChanged={() => setSidebarRefreshToken((token) => token + 25)}
          onOpenPluginSettings={(pluginId) => actions.openSettings("plugins", pluginId)}
        />

        <div className="sidebar-foot">
          <button
            type="button"
            data-guide="settings"
            className="sidebar-settings-btn"
            onClick={() => actions.openSettings()}
            data-tooltip={
              pluginUpdateCount > 0
                ? pluginUpdateCount === 1
                  ? t("Settings (1 plugin update available)")
                  : t("Settings ({count} plugin updates available)", {
                      count: pluginUpdateCount,
                    })
                : t("Settings")
            }
          >
            <Settings size={14} />
            {t("Settings")}
            {pluginUpdateCount > 0 ? (
              <span className="sidebar-settings-badge">{pluginUpdateCount}</span>
            ) : null}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={actions.toggleTheme}
            data-tooltip={theme === "dark" ? t("Switch to light mode") : t("Switch to dark mode")}
            aria-label={theme === "dark" ? t("Switch to light mode") : t("Switch to dark mode")}
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </div>
    </aside>
  );
}
