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
  WORKSPACE_SESSION_PAGE_SIZE,
  filterConversationsByQuery,
  groupSharedConversations,
  groupConversationsForSidebar,
  type ConversationGroupMode,
  statusLabel,
  workspaceSessionWatermark,
} from "../lib/format";
import { t, useLocale } from "../lib/i18n";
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
  deleteConversation: (id: string) => void;
  archiveConversation: (id: string, archived: boolean) => void;
  editConversationTags: (id: string) => void;
  renameConversation: (id: string) => void;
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
  const name = online
    ? connection.local
      ? connection.label || t("Local (localhost)")
      : info?.hostname || connection.label || t("Server")
    : connecting
      ? connection.label || profile?.name || t("Connecting to server…")
      : profile?.name || connection.label || t("No server connected");
  const harnessesAvailable = t("Harnesses available: {available}/{total}", {
    available,
    total: harnesses.length,
  });
  const statusText = online
    ? `${harnessesAvailable}${
        connection.label && connection.label !== name ? ` · ${connection.label}` : ""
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
  menu: { x: number; y: number } | null;
  shared: boolean;
  harnessName: string;
  harnessKind: string;
  marker?: ConversationMarker | null;
  tags?: ConversationTag[];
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
    harnessName,
    harnessKind,
    marker,
    tags = [],
    harnessMarker,
    time,
    actions,
  }: ConversationRowProps) {
    useLocale();
    return (
      <div className={`chat-item ${active ? "active" : ""} ${menu ? "menu-open" : ""}`}>
        <button
          type="button"
          className="chat-item-main"
          aria-current={active ? "true" : undefined}
          onClick={() => actions.select(id)}
        >
          <HarnessMarker kind={harnessKind} name={harnessName} style={harnessMarker} marker={marker} />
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
              <span className="chat-item-title-text" data-tooltip={title}>
                {title}
              </span>
            </span>
            {tags.length > 0 && (
              <span className="chat-item-tags" aria-label={t("Conversation tags")}>
                {tags.slice(0, 2).map((tag) => (
                  <span key={tag.id} className="chat-item-tag" style={{ borderColor: tag.color, color: tag.color }}>
                    {tag.name}
                  </span>
                ))}
                {tags.length > 2 && <span className="chat-item-tag-more">+{tags.length - 2}</span>}
              </span>
            )}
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
          >
            <button
              type="button"
              role="menuitem"
              className="dropdown-option context-menu-item"
              onClick={() => {
                actions.closeConversationMenu();
                actions.renameConversation(id);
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
                actions.editConversationTags(id);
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
                  actions.deleteConversation(id);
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
    previous.tags?.map((tag) => tag.id).join(",") === next.tags?.map((tag) => tag.id).join(",") &&
    previous.status === next.status &&
    previous.active === next.active &&
    previous.unread === next.unread &&
    previous.pinned === next.pinned &&
    previous.archived === next.archived &&
    previous.menu === next.menu &&
    previous.shared === next.shared &&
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
  pluginUpdateCount,
  shortcutHints,
}: {
  snapshot: AppSnapshot;
  selectedId: string | null;
  pendingConversation?: PendingConversation | null;
  onPrepareShared?: (draft: PendingConversation) => void;
  onSelect: (id: string) => void;
  onNew: (target?: NewConversationTarget) => void;
  onOpenSettings: (tab?: SettingsTab, pluginId?: string) => void;
  onDelete: (id: string) => void;
  onArchive: (id: string, archived: boolean) => void;
  onEditTags: (id: string) => void;
  onRename: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onReconnect: (profileId: string) => void;
  onDisconnect: (profileId: string) => void;
  onRefresh: (profileId: string) => void;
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
      deleteConversation: (id) => latestHandlers.current.onDelete(id),
      archiveConversation: (id, archived) => latestHandlers.current.onArchive(id, archived),
      editConversationTags: (id) => latestHandlers.current.onEditTags(id),
      renameConversation: (id) => latestHandlers.current.onRename(id),
      pinConversation: (id, pinned) => latestHandlers.current.onPin(id, pinned),
      toggleConversationMenu: (id, anchor) => {
        const rect = anchor.getBoundingClientRect();
        setOpenMenu(null);
        setRowMenu((current) =>
          current?.id === id ? null : { id, x: rect.left, y: rect.bottom + 4 },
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
  const [groupMode, setGroupMode] = useState<ConversationGroupMode>("workspace");
  const [showArchived, setShowArchived] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingSearchFocus = useRef(false);
  const lastSearchToken = useRef(searchFocusToken);
  const toggle = useCallback(
    (key: string) => setGroupCollapsed((prev) => ({ ...prev, [key]: !prev[key] })),
    [],
  );

  useEffect(() => {
    if (searchFocusToken === lastSearchToken.current) return;
    lastSearchToken.current = searchFocusToken;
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
    pendingSearchFocus.current = true;
    setSearchOpen(true);
    setSearchFocusRequest((token) => token + 1);
  }, []);

  const closeSearch = useCallback(() => {
    pendingSearchFocus.current = false;
    setSearchQuery("");
    setSearchOpen(false);
  }, []);

  const searching = searchQuery.trim().length > 0;
  const visibleScopedConversations = useMemo(
    () => scopedConversations.filter((conv) => showArchived ? Boolean(conv.archivedAt) : !conv.archivedAt),
    [scopedConversations, showArchived],
  );
  const filteredConversations = useMemo(
    () => filterConversationsByQuery(visibleScopedConversations, searchQuery, tags),
    [visibleScopedConversations, searchQuery, tags],
  );
  const localGroups = useMemo(
    () => groupConversationsForSidebar(filteredConversations, profiles, tags, groupMode),
    [filteredConversations, profiles, tags, groupMode, locale],
  );
  const sharedGroups = useMemo(
    () => pluginScope ? [] : groupSharedConversations(filterConversationsByQuery(sharedConversations, searchQuery, tags)),
    [pluginScope, sharedConversations, searchQuery, tags, locale],
  );
  const groups = [...localGroups, ...sharedGroups];
  const visiblePending = !searching ? pendingConversation : null;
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

  return (
    <aside
      className={`sidebar ${collapsed ? "collapsed" : "expanded"}`}
      style={{ width, minWidth: width }}
      aria-label={collapsed ? t("Sidebar collapsed") : t("Sidebar")}
    >
      <div className="sidebar-rail" aria-hidden={!collapsed} inert={!collapsed}>
        <div className="sidebar-rail-top">
          <div className="sidebar-rail-mark" aria-hidden="true">
            <BrandMark size={17} />
          </div>
          <button
            type="button"
            className="icon-btn sidebar-expand-btn"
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
            <button
              type="button"
              data-guide="search"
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
            <select
              className="sidebar-view-select"
              aria-label={t("Conversation organization")}
              value={groupMode}
              onChange={(event) => setGroupMode(event.target.value as ConversationGroupMode)}
              data-tooltip={t("Conversation organization")}
            >
              <option value="workspace">{t("Workspaces")}</option>
              <option value="workspace-tag">{t("Workspaces · tags")}</option>
              <option value="tag-workspace">{t("Tags · workspaces")}</option>
            </select>
            <button
              type="button"
              className="icon-btn sidebar-collapse-btn"
              data-tooltip={t("Collapse sidebar")}
              aria-label={t("Collapse sidebar")}
              aria-expanded={true}
              onClick={onToggle}
            >
              <PanelLeftClose size={15} />
            </button>
          </div>
        </div>

        {!android && (
          <div className="sidebar-section">
            <button
              data-guide="new"
              className="new-chat-btn"
              onClick={() => actions.newConversation()}
              disabled={onlineCount === 0 || busy}
            >
              <Plus size={15} />
              {t("New conversation")}
            </button>
          </div>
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

        <div className="sidebar-label">
          <span>{pluginScope ? pluginScope.label : android || sharedOnly ? t("Shared workspaces") : t("My workspaces")}</span>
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

        {searchOpen ? (
          <div className="sidebar-search">
            <Search size={13} aria-hidden="true" />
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
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (searchQuery) setSearchQuery("");
                else closeSearch();
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                className="icon-btn"
                data-tooltip={t("Clear search")}
                aria-label={t("Clear search")}
                onClick={() => {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <X size={13} />
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="sidebar-view-controls">
          <button
            type="button"
            className={`sidebar-filter-chip ${showArchived ? "active" : ""}`}
            onClick={() => setShowArchived((value) => !value)}
          >
            <Archive size={12} /> {showArchived ? t("Showing archived") : t("Show archived")}
          </button>
          {tags.slice(0, 6).map((tag) => (
            <button
              type="button"
              key={tag.id}
              className="sidebar-filter-chip"
              style={{ color: tag.color, borderColor: tag.color }}
              onClick={() => setSearchQuery(tag.name)}
            >
              {tag.name}
            </button>
          ))}
        </div>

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
            searching ? (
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
              const isCollapsed = !searching && Boolean(groupCollapsed[key]);
              const baseline = workspaceSessionWatermark(group.conversations, selectedId);
              const watermark = searching
                ? group.conversations.length
                : Math.max(baseline, sessionWatermarks[pageKey] ?? 0);
              const visibleConversations = group.conversations.slice(0, watermark);
              const hiddenCount = group.conversations.length - visibleConversations.length;
              const canCollapse = !searching && group.conversations.length > baseline;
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
                        if (!searching && !isCollapsed) {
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
                            harnessName={conv.harnessLabel.split(" · ")[0] || conv.harnessKind.toUpperCase()}
                            harnessKind={conv.harnessKind}
                            marker={conv.marker}
                            tags={(conv.tagIds || []).map((id) => tags.find((tag) => tag.id === id)).filter(Boolean) as ConversationTag[]}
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
