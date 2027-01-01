import type { ErrorInfo } from "../../electron/lib/error-info.mjs";
import type { PluginCategory } from "./plugin-market.ts";

export type HarnessInstance = {
  id: string;
  kind: string;
  name: string;
  source: string;
  pluginId?: string | null;
  /** Plugin connection/scope this harness belongs to (for plugin-scoped sidebars). */
  pluginConnectionId?: string | null;
  command: string;
  /** Command resolution mode selected for this Host. */
  environment?: "auto" | "system" | "managed";
  /** Which source won command resolution on the Host. */
  environmentSource?: "system" | "managed" | "auto";
  args?: string[];
  versionArgs?: string[];
  available: boolean;
  version: string | null;
  error?: string | null;
  minNodeVersion?: string | null;
  runtime?: {
    source?: string | null;
    version?: string | null;
    available?: boolean;
    compatible?: boolean;
    requiredVersion?: string | null;
    error?: string | null;
  } | null;
  supportsOnlyA?: boolean;
  /** False for plugin-managed sessions that only its plugin may create. */
  creatable?: boolean;
  env?: Record<string, string>;
  onlyA?: { args?: string[]; env?: Record<string, string> };
  secrets?: Record<string, string>;
};

export type HostInfo = {
  hostname: string;
  platform: string;
  arch: string;
  node: string;
  nodeRuntime?: {
    environment?: "auto" | "system" | "managed";
    source?: "system" | "managed";
    available?: boolean;
    node?: string | null;
    npm?: string | null;
    version?: string | null;
    managedDir?: string | null;
    minimumVersion?: string | null;
    error?: string | null;
  } | null;
  managedProfiles?: { id: string; directory?: string }[];
  home: string;
  hostVersion: string;
  harnesses: HarnessInstance[];
  warnings: string[];
  /** Protocol version advertised by the controller; absent on legacy hosts. */
  protocol?: number | null;
  /** Capabilities advertised by the controller; null/undefined on legacy hosts. */
  capabilities?: {
    localExec?: { shell?: string } | null;
    clientBridge?: boolean;
    promptAttachments?: boolean;
    processTreeKill?: boolean;
    mount?: boolean;
    harnessInstall?: boolean;
    harnessAuth?: boolean;
    harnessCredentials?: boolean;
    sessionContinue?: boolean;
    workspaceGit?: boolean;
    workspaceGitRefs?: boolean;
    workspaceGitTurns?: boolean;
    workspaceGitLocations?: boolean;
  } | null;
};

export type ServerProfile = {
  id: string;
  name?: string;
  mode: "alias" | "manual" | "local";
  alias: string;
  host: string;
  port?: number;
  user: string;
  identityFile: string;
  knownHostsFile?: string;
};

export type SshAlias = {
  alias: string;
  hostname: string | null;
  user: string | null;
  port: number | null;
  identityFile: string | null;
};

export type ConnectionStatus = "offline" | "connecting" | "online" | "error";

export type Connection = {
  status: ConnectionStatus;
  profileId: string | null;
  label: string | null;
  /** True when the active server is the built-in localhost (this very app). */
  local?: boolean;
  error: string | null;
  /** ACP/Host error code (e.g. EACP_DISCONNECTED), when available. */
  errorCode?: string | null;
  /** Structured classification of `error` for the error card. */
  errorInfo?: ErrorInfo | null;
  /** Last plugin Harness sync failure for this Host, if any. */
  harnessSyncError?: string | null;
  info: HostInfo | null;
  probe: { nodeVersion: string | null; rsync: boolean; tar: boolean; uname: string | null } | null;
  /** Capabilities of this client machine; absent when the client has not reported them. */
  clientCapabilities?: {
    platform: string;
    localExec?: { shell?: string };
    mount: boolean;
    fileService?: boolean;
    /** Client can render ACP form elicitations (question cards). */
    elicitation?: { form?: boolean };
    /** Client can render ACP standard context-compaction updates. */
    session?: { compaction?: Record<string, never> };
  };
};

export type PermissionOption = {
  optionId: string;
  name: string;
  kind: string;
};

export type PendingPermission = {
  requestId: string;
  turnId: string;
  toolCall: {
    toolCallId?: string | null;
    title?: string;
    kind?: string;
    status?: string | null;
    rawInput?: string | null;
  };
  options: PermissionOption[];
};

export type QuestionReplyAction = "accept" | "decline" | "cancel";

/**
 * One ACP form-elicitation request surfaced as a question card. `requestedSchema`
 * is the raw ACP `ElicitationSchema` (JSON Schema subset); the UI normalizes it
 * into fields at render time.
 */
export type PendingQuestion = {
  requestId: string;
  turnId: string | null;
  mode: "form";
  message: string;
  requestedSchema: Record<string, unknown>;
  toolCallId?: string | null;
};

export type ToolBlock = {
  type: "tool";
  toolCallId: string;
  title: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  kind?: string | null;
  summary?: string | null;
  rawInput?: string | null;
};

export type PlanBlock = {
  type: "plan";
  entries: { content: string; priority: string; status: string }[];
};

/** A Harness context-compaction notice (not assistant prose). */
export type CompactionBlock = {
  type: "compaction";
  status: "running" | "done" | "failed" | "cancelled";
  trigger?: "manual" | "auto" | null;
  items?: number | null;
  tokens?: number | null;
  preTokens?: number | null;
  postTokens?: number | null;
  durationMs?: number | null;
  summary?: string | null;
  error?: string | null;
  id?: string | null;
};

export type TextBlock = { type: "text"; text: string };
export type ThoughtBlock = { type: "thought"; text: string };
/** An image the assistant included in its reply (inline base64). */
export type ImageBlock = {
  type: "image";
  mimeType: string;
  name?: string;
  /** Inline base64 for imported histories without a stored attachment. */
  data?: string;
  /** Stored attachment id for images received from a Harness reply. */
  attachmentId?: string;
  size?: number;
};

export type Block = TextBlock | ThoughtBlock | ImageBlock | ToolBlock | PlanBlock | CompactionBlock;

/** Lightweight metadata for a file attached to a sent user message. */
export type MessageAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
};

/** Token counters reported by the harness for one completed prompt turn. */
export type TurnUsage = {
  totalTokens?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  thoughtTokens?: number | null;
  cachedReadTokens?: number | null;
  cachedWriteTokens?: number | null;
};

/** Completion time and elapsed duration reported for one prompt turn. */
export type TurnTiming = {
  /** ISO timestamp when the turn finished. */
  completedAt?: string | null;
  /** Elapsed wall-clock time from prompt submission to completion. */
  durationMs?: number | null;
};

/** Terminal state of a prompt turn recorded on its assistant message. */
export type TurnStatus = "completed" | "cancelled" | "error" | "interrupted";

/** Compact summary of Git working-tree changes recorded for a turn. */
export type TurnChangesSummary = {
  turnId: string;
  fileCount: number;
  additions: number;
  deletions: number;
};

export type Message = {
  id: string;
  role: "user" | "assistant" | "system";
  text?: string;
  /** A slash command sent as a user prompt (e.g. /compact) rather than prose. */
  slashCommand?: boolean;
  blocks?: Block[];
  /** Files attached to a user prompt (bytes stay in the local attachment store). */
  attachments?: MessageAttachment[];
  /** Per-turn token usage reported by the harness on the assistant message. */
  turnUsage?: TurnUsage | null;
  /** Per-turn completion timestamp and elapsed duration on the assistant message. */
  turnTiming?: TurnTiming | null;
  /** Whether the turn completed normally; absent on legacy logs and while running. */
  turnStatus?: TurnStatus | null;
  /** Working-tree changes captured between this turn's start and completion. */
  turnChanges?: TurnChangesSummary | null;
  at: string;
};

/** High-frequency renderer update: one changed message, or a replaced history. */
export type MessageDelta = {
  messageId: string;
  baseRevision: number;
  index: number;
  type: "text" | "thought";
  offset: number;
  text: string;
};

export type ConversationMessageEvent =
  | { conversationId: string; revision: number; invalidate: true; messageCount?: number }
  | { conversationId: string; revision: number; delta: MessageDelta; messageCount?: number }
  | { conversationId: string; revision: number; message: Message; messageCount?: number }
  | { conversationId: string; revision: number; messages: Message[]; messageCount?: number };

/** Paging options for a conversation history request. */
export type ConversationMessagesOptions = {
  /** Maximum messages to return (1-1000). */
  limit?: number;
  /** Exclusive end index in the full message list (defaults to the total). */
  before?: number;
};

export type ConversationMessagesResult = {
  ok: boolean;
  messages?: Message[];
  revision?: number;
  /** Total message count in the full history. */
  totalCount?: number;
  /** Index of the first returned message in the full history. */
  startIndex?: number;
  /** True when older messages remain before startIndex. */
  hasMore?: boolean;
  /** Pass as `before` to fetch the next older page; null when nothing is older. */
  nextCursor?: number | null;
  error?: string;
};

export type ConfigOptionChoice = {
  value: string;
  name: string;
  description?: string | null;
  group?: { id: string; name: string };
  /** Adapter-provided input modalities for this choice (for example ["text","image"]). */
  inputModalities?: string[];
  /** Adapter-provided prompt capability overrides for this choice. */
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
};

export type ConfigOption = {
  id: string;
  name: string;
  type: string;
  category?: string;
  description?: string | null;
  recommendedValue?: string | null;
  inputModalities?: string[];
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  currentValue: string | null;
  choices: ConfigOptionChoice[];
};

/** A client-owned Harness provider/model configuration snapshot. */
export type HarnessProfile = {
  schemaVersion: number;
  id: string;
  hostId: string;
  pluginId: string;
  harnessId: string;
  name: string;
  route: string;
  provider: string | null;
  model: string;
  label: string;
  runtimeId: string | null;
  credentialRef: string | null;
  selections: DraftOptionSelection[];
  revision: string;
  createdAt: string;
  updatedAt: string;
};

export type HarnessHealth = {
  key: string;
  hostId: string;
  pluginId: string;
  harnessId: string;
  status: "unknown" | "checking" | "healthy" | "degraded" | "unavailable";
  checkedAt: string | null;
  runtime: { source: string | null; version: string | null; available: boolean };
  cli: { available: boolean; version: string | null; command: string | null; error: string | null };
  acp: { initialized: boolean; models: number; providers: string[]; error: string | null };
  profileId: string | null;
  profileRevision: string | null;
  error: string | null;
};

export type DraftOptionSelection = { id: string; currentValue: string };

export type Usage = {
  contextUsed: number | null;
  contextSize: number | null;
  cost: unknown;
};

export type ConversationStatus =
  | "idle"
  | "starting"
  | "running"
  | "syncing"
  | "syncing-back"
  | "error"
  | "disconnected";

/** Where the single authoritative copy of the workspace files lives. */
export type FilesSide = "A" | "B";

/** Which machines the harness may execute commands/tools on. */
export type EnvAllow = "A" | "B" | "AB";

export type CreateConversationOptions = {
  harnessId: string;
  /** Host (server profile) to create the conversation on; defaults to the active one. */
  profileId?: string;
  localWorkspace?: string;
  remoteWorkspace?: string;
  filesSide?: FilesSide;
  envAllow?: EnvAllow;
  title?: string;
  initialOptions?: DraftOptionSelection[];
};

export type PromptAttachment = {
  name: string;
  mimeType: string;
  /** Base64 bytes from a user-selected file, never persisted in drafts or messages. */
  data: string;
};

export type PeerContribution = {
  key: string;
  title: string;
  placement: "create" | "conversation" | "message" | "toolbar" | "status";
};
export type PeerForm = {
  revision: string;
  description: string;
  fields: { name: string; label: string; type: "text" | "select"; required: boolean;
    options?: { value: string; label: string }[] }[];
};
export type PeerInput = {
  peerId: string; key: string; conversationId: string; workspaceId?: string; messageId?: string;
  revision?: string; values?: Record<string, string>;
};
/** Plugin-provided sidebar marker: upstream/base icon plus a corner badge. */
export type ConversationMarker = {
  icon?: string;
  badge?: string;
};

export type ConversationTag = {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  updatedAt?: string;
  /** System tags are owned by the core and cannot be renamed or removed. */
  system?: boolean;
};

export type Conversation = {
  capabilityVersion?: number;
  peerActions?: PeerContribution[];
  availableCommands?: { name: string; description: string; input?: { hint: string } }[];
  promptCapabilities?: { attachments?: boolean; image?: boolean; audio?: boolean; embeddedContext?: boolean };
  id: string;
  title: string;
  /** Who last set the title: default = workspace name, manual = user, plugin:<id> = plugin. */
  titleSource?: string;
  createdAt: string;
  updatedAt: string;
  /** Timestamp of the most recent user prompt, used for sidebar ordering. */
  lastUserMessageAt?: string;
  profileId: string;
  hostName: string;
  /** Localhost conversation: workspace and environment are the same machine. */
  local?: boolean;
  harnessId: string;
  harnessKind: string;
  harnessLabel: string;
  /** Client-owned provider/model profile used when the native session started. */
  harnessProfileId?: string | null;
  harnessProfileRevision?: string | null;
  /** Stable credential scope shared by route Profiles of the same Harness. */
  harnessCredentialRef?: string | null;
  harnessProvider?: string | null;
  harnessModel?: string | null;
  /** Undefined on conversations created before the files/env split (treated as A + AB). */
  filesSide?: FilesSide;
  envAllow?: EnvAllow;
  workspaceLocal: string;
  workspaceRemote: string;
  nativeSessionId: string | null;
  agentInfo: { name?: string; version?: string } | null;
  configOptions: ConfigOption[];
  /** A background turn finished and the user has not viewed this conversation yet. */
  unread?: boolean;
  /** Pinned conversations stay at the top of their workspace list. */
  pinned?: boolean;
  /** User and plugin-assigned tag definitions. */
  tagIds?: string[];
  /** ISO timestamp when the conversation was archived. */
  archivedAt?: string | null;
  /** The last turn was interrupted by an error or lost connection and can be continued. */
  interrupted?: boolean;
  /** Whether the hidden/visible continuation instruction was already sent in this interruption chain. */
  continuationInstructionSent?: boolean;
  /** The Harness cannot automatically continue this request; send a new message instead. */
  continuationUnavailable?: boolean;
  /** Optional plugin-provided sidebar marker override (e.g. provider icon + badge). */
  marker?: ConversationMarker | null;
  usage: Usage | null;
  /** The last compaction did not report new context usage; show "unknown" until a usage update arrives. */
  contextUsageUnknown?: boolean;
  currentModeId: string | null;
  pendingPermission: PendingPermission | null;
  /** Pending ACP elicitation questions (absent in conversations saved by older versions). */
  pendingQuestions?: PendingQuestion[];
  status: ConversationStatus;
  statusText: string | null;
  error: string | null;
  errorCode?: string | null;
  errorInfo?: ErrorInfo | null;
  lastSyncedAt: string | null;
  messages: Message[];
  /** Present in renderer snapshots: message count without the message bodies. */
  messageCount?: number;
  hostSessionActive?: boolean;
  running?: boolean;
  cancelling?: boolean;
  /** Non-null when the conversation cannot run on the currently selected server. */
  blockedReason?: string | null;
  /** Plugin-linked conversation scope (for plugins that sync external sessions). */
  pluginId?: string;
  pluginConnectionId?: string;
  /** True when the user picked the workspace in “新对话”; plugin syncs leave it alone. */
  pluginWorkspacePinned?: boolean;
};

export type PeerInfo = {
  id: string;
  /** Stable device identifier derived from the peer's identity key. */
  deviceId?: string;
  name: string;
  platform: string;
  /** 任一方向在线即为 true（侧边栏“x/y 台已连接”用）。 */
  online: boolean;
  lastSeenAt: string | null;
  /** 我访问对方（本机 PeerClient → 对方 PeerServer）：对方的共享目录、审批方式等。 */
  outgoing: PeerOutgoingInfo;
  /** 对方访问我（对方 PeerClient → 本机 PeerServer）：本机共享设置与审批方式。 */
  incoming: PeerIncomingInfo;
};

export type PeerOutgoingInfo = {
  online: boolean;
  /** 刚连上时正在拉取对方工作区与会话（连接后自动同步）。 */
  syncing: boolean;
  /** 最近一次连接或目录刷新失败的原因；正常时为 null。 */
  error: string | null;
  /** 手动断开或对方要求断开后，自动回连已暂停；点“重新连接”或重启后恢复。 */
  paused: boolean;
  address: string;
  port: number;
  /** 对方设置的、对我开放的审批权：owner=由对方确认，peer=本机可代对方审批工具。 */
  approve: "owner" | "peer";
  shareMode: "off" | "read" | "continue";
  /** 已连接时对方的 Host 主机名。 */
  hostName: string | null;
  harnesses: { id: string; kind: string; name: string; available: boolean; creatable?: boolean }[];
  /** 对方的共享工作区目录（连接后由 catalog 填充；未连接时为空数组）。 */
  workspaces: { id: string; name: string; path: string; conversationCount: number;
    harnesses?: PeerOutgoingInfo["harnesses"]; forms?: (PeerContribution & { conversationId: string })[] }[];
};

export type PeerIncomingInfo = {
  online: boolean;
  /** 对方连入本机时观察到的来源地址。 */
  address: string;
  /** 本机设置：对方访问我时是否允许对方代我审批工具。 */
  approve: "owner" | "peer";
};

export type DiscoveredPeer = {
  peerId: string;
  /** Alias exposed for UI labels and diagnostics. */
  deviceId?: string;
  name: string;
  hostname: string;
  platform: string;
  address: string;
  port: number;
  paired: boolean;
  expiresAt: number;
};

export type PendingPeerPairing = {
  pairingId: string;
  direction: "incoming" | "outgoing";
  /** Stable identity of the device requesting or receiving the pairing. */
  peerId?: string;
  deviceId?: string;
  peerName: string;
  address: string;
  port: number;
  /** incoming（C 侧）显示 6 位配对码；outgoing 为 null。 */
  code: string | null;
  /** incoming 是否已点“允许”。 */
  approved: boolean;
  expiresAt: string;
};

export type SharedConversation = Conversation & {
  shared: {
    peerId: string;
    peerName: string;
    workspaceId: string;
    workspaceName: string;
    workspacePath: string;
    mode: "read" | "continue";
    attached: boolean;
    readOnly: boolean;
    online: boolean;
    /** Older peer history was omitted from the transferred transcript. */
    historyTruncated?: boolean;
    /** A 侧：对方是否已把本机设为可审批工具（由 controller 的 peer.info.approve 计算）。 */
    canApprove?: boolean;
  };
};

export type PeerSettings = {
  /** C 侧：是否启动监听（允许被配对/连接）。 */
  enabled: boolean;
  /** C 侧：是否应答局域网发现。 */
  discoverable: boolean;
  /** 监听端口。 */
  port: number;
  /** 共享哪些工作区及权限。 */
  shareMode: "off" | "read" | "continue";
  /** 本机显示名。 */
  name: string;
};

export type NetworkProxyMode = "system" | "manual" | "direct";

export type NetworkProxySettings = {
  mode: NetworkProxyMode;
  url: string;
};

export const DEFAULT_NETWORK_PROXY: NetworkProxySettings = { mode: "system", url: "" };

export const EMPTY_PEER_SETTINGS: PeerSettings = {
  enabled: false,
  discoverable: false,
  port: 45872,
  shareMode: "off",
  name: "",
};

export type AppSnapshot = {
  profiles: ServerProfile[];
  activeProfileId: string | null;
  /** Last Host picked for a new conversation or Harness settings page. */
  lastHostProfileId?: string | null;
  connection: Connection;
  /** Connection state for every saved Host profile (profiles can stay connected simultaneously). */
  connections: Connection[];
  conversations: Conversation[];
  tags: ConversationTag[];
  sshAliases: SshAlias[];
  loadError: string | null;
  peers: PeerInfo[];
  discoveredPeers: DiscoveredPeer[];
  sharedConversations: SharedConversation[];
  pendingPeerPairings: PendingPeerPairing[];
  peerSettings: PeerSettings;
  networkProxy: NetworkProxySettings;
  /** Host-scoped managed Harness profiles. */
  harnessProfiles?: Record<string, { activeProfileId: string | null; profiles: HarnessProfile[] }>;
  /** Last explicit Harness health probes, keyed by Host/plugin/Harness. */
  harnessHealth?: Record<string, HarnessHealth>;
  /** Transient automatic Harness CLI dependency installs (running or failed). */
  harnessInstallProgress?: HarnessInstallProgress[];
  /** Persistent market install/update progress so it survives settings navigation. */
  pluginOperations?: PluginMarketOperation[];
  plugins?: PluginInfo[];
};

export type PluginMarketOperation = {
  pluginId: string;
  name?: string;
  kind?: "install" | "update" | string;
  status: "running" | "failed" | "succeeded" | string;
  phase: string;
  bytes?: number;
  totalBytes?: number | null;
  percent?: number | null;
  error?: string | null;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string | null;
};

export type HarnessInstallProgress = {
  id: string;
  pluginId: string;
  pluginName?: string;
  harnessId: string;
  componentId?: string;
  label?: string;
  packages: string[];
  command?: string | null;
  environment?: string | null;
  profileId: string;
  hostName?: string;
  phase: string;
  status: "installing" | "failed" | "succeeded";
  startedAt: string;
  phaseUpdatedAt?: string;
  finishedAt?: string | null;
  dir?: string | null;
  error?: string | null;
  log?: string | null;
  canRetry?: boolean;
};

export type HarnessInstallResult = {
  profileId: string;
  pluginId: string;
  harnessId: string;
  componentId?: string;
  ok: boolean;
  error?: string;
};

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "error"
  | "unsupported";

export type UpdateState = {
  currentVersion: string;
  platform: string;
  supported: boolean;
  disabled: boolean;
  reason: string | null;
  status: UpdateStatus;
  availableVersion: string | null;
  releaseDate: string | null;
  percent: number | null;
  transferred: number | null;
  total: number | null;
  bytesPerSecond: number | null;
  error: string | null;
  lastCheckedAt: string | null;
};

export type PluginThemeMode = "light" | "dark";

/** One concrete theme inside a theme pack (normally one light or dark variant). */
export type PluginThemeVariant = {
  id: string;
  name?: string;
  mode: PluginThemeMode;
  /** Map of ACP Remote semantic CSS tokens to CSS values. */
  colors: Record<string, string>;
};

/** A named group of themes contributed by a plugin through ctx.themes.register. */
export type PluginThemePack = {
  id: string;
  name: string;
  description?: string;
  themes: PluginThemeVariant[];
};

export type PluginInfo = {
  development?: { path: string; watch: boolean; error?: string | null; revision?: number };
  id: string;
  name: string;
  version: string;
  description: string;
  source: string;
  /** Where the installed plugin came from ("market", "package", "local", ...). */
  origin?: "market" | "package" | "official" | "development" | "local";
  /** Publisher declared by the market entry that installed the plugin. */
  publisher?: { id?: string | null; name?: string | null; url?: string | null } | null;
  /** Market origin details recorded at install/update time. */
  market?: { url?: string | null; official?: boolean } | null;
  dir: string;
  apiVersion: number | null;
  permissions: string[];
  /** Curated discovery category declared by the plugin manifest, if any. */
  category?: PluginCategory;
  /** Discovery tags declared by the plugin manifest. */
  tags?: string[];
  /** Platforms declared by the plugin manifest ("desktop", "android"). */
  platforms?: string[];
  enabled: boolean;
  panels: PluginPanelMeta[];
  sidebar?: PluginSidebarMeta[];
  pets?: PluginPetMeta[];
  connections?: PluginConnectionMeta[];
  settings?: PluginPanelMeta[];
  themes?: PluginThemePack[];
  harnesses?: {
    id: string;
    kind: string;
    name: string;
    supportsOnlyA?: boolean;
    creatable?: boolean;
    adapter?: boolean;
  }[];
  harnessErrors?: string[];
  valid: boolean;
  status: "active" | "disabled" | "loading" | "failed" | "invalid";
  error: string | null;
};

export type PluginPanelMeta = {
  id: string;
  title: string;
  description?: string;
  /** True when the panel is offered as a source in the New Conversation dialog. */
  newConversation?: boolean;
  /** True for form-mode New Conversation sources registered with registerForm. */
  form?: boolean;
};

export type PluginSidebarMeta = {
  id: string;
  title: string;
  description?: string;
};

/** Metadata for a desktop pet contributed through ctx.pets.register. */
export type PluginPetMeta = {
  id: string;
  title: string;
  description?: string;
};

/** A button shown in a desktop pet's speech bubble. */
export type PluginPetAction = {
  id: string;
  label: string;
};

/**
 * Declarative view returned by a desktop pet's `render(input)`. The renderer
 * is deliberately tolerant: unknown fields are ignored and invalid images,
 * actions, or styling values are dropped before rendering.
 */
export type PluginPetView = {
  title?: string;
  emoji?: string;
  /** Base64 data URL (`data:image/(png|jpeg|webp|gif|svg+xml);base64,...`). */
  image?: string;
  speech?: string;
  accent?: string;
  actions?: PluginPetAction[];
  hidden?: boolean;
};

export type PluginConnectionMeta = {
  id: string;
  title: string;
  description?: string;
};

export type PluginConnectionItem = {
  id: string;
  label: string;
  sublabel?: string;
  status?: "online" | "offline" | "connecting" | "error";
  active?: boolean;
  icon?: string;
  accent?: string;
};

export type PluginConnectionView = {
  accent?: string;
  items: PluginConnectionItem[];
};

export type PluginVisualTone = "neutral" | "ok" | "warn" | "danger" | "info" | "violet";

/** A ratio shown as a ring gauge. Plugins decide what the highlighted ratio means. */
export type PluginGaugeItem = {
  label: string;
  ratio: number | null;
  caption?: string;
  tone?: PluginVisualTone;
};

/** One slice of a composition chart. Values are raw non-negative numbers. */
export type PluginDonutItem = {
  label: string;
  value: number;
  display?: string;
  tone?: PluginVisualTone;
};

/** A small icon button shown in the header of a plugin sidebar card. */
export type PluginSidebarIcon = "info" | "settings";

export type PluginSidebarAction = {
  id: string;
  label: string;
  openPanel?: string;
  openSettings?: boolean;
};

export type PluginSidebarHeaderAction = PluginSidebarAction & {
  icon: PluginSidebarIcon;
};

export type PluginSidebarHarness = {
  id: string;
  kind: string;
  label: string;
};

export type PluginSidebarContext = {
  selectedHarness: PluginSidebarHarness | null;
};

export type PluginSidebarView = {
  title?: string;
  subtitle?: string;
  accent?: string;
  metrics?: { label: string; value: string }[];
  gauges?: PluginGaugeItem[];
  bars?: { label: string; ratio: number | null; caption?: string }[];
  notice?: { tone?: "info" | "warn" | "error"; text: string };
  action?: PluginSidebarAction;
  actions?: PluginSidebarAction[];
  headerActions?: PluginSidebarHeaderAction[];
};

export type PluginMarketEntry = {
  usage?: string;
  id: string;
  name: string;
  version: string;
  description: string;
  /** Curated discovery category; older or partial catalogs may omit it. */
  category?: PluginCategory;
  /** Free-form discovery tags; older or partial catalogs may omit them. */
  tags?: string[];
  /** Platforms the plugin supports; absent means desktop only. */
  platforms?: string[];
  apiVersion: number;
  permissions: string[];
  publisher: { id?: string | null; name?: string | null; url?: string | null } | null;
  /** True when this entry came from the built-in official market catalog. */
  official?: boolean;
  homepage: string | null;
  license: string | null;
  changelog: string | null;
  publishedAt: string | null;
  installed: boolean;
  installedVersion: string | null;
  enabled: boolean;
  installedStatus: string | null;
  updateAvailable: boolean;
  compatible: boolean;
  incompatibleReason: string | null;
};

export type PluginMarketUpdateResult = {
  id: string;
  ok: boolean;
  installed?: boolean;
  updated?: boolean;
  version?: string;
  sha256?: string;
  message?: string;
  cancelled?: boolean;
  error?: string;
};

export type PluginMarketUpdateProgress = {
  current: number;
  total: number;
  pluginId: string;
  name: string;
};

export type PluginFormFieldOption = {
  value: string;
  label: string;
  description?: string;
  meta?: string;
  hint?: string;
  disabled?: boolean;
};

/** Conditionally show a form field based on another field in the same form. */
export type PluginFormFieldVisibility = {
  field: string;
  equals?: string;
  notEquals?: string;
  in?: string[];
};

export type PluginFormFieldType =
  | "text"
  | "password"
  | "textarea"
  | "env"
  | "number"
  | "checkbox"
  | "select"
  | "radio"
  | "date"
  | "time"
  | "datetime"
  | "directory"
  | "file";

/** Shared field vocabulary for plugin panels and form-mode conversation sources. */
export type PluginFormField = {
  name: string;
  label: string;
  type?: PluginFormFieldType;
  placeholder?: string;
  value?: string;
  required?: boolean;
  hint?: string;
  rows?: number;
  /** Input constraints for number/date/time fields. */
  min?: string | number;
  max?: string | number;
  step?: string | number;
  /** Choices for `select` and `radio`; values are plain strings. */
  options?: PluginFormFieldOption[];
  /** Render this field only while another field's current value matches. */
  visibleWhen?: PluginFormFieldVisibility;
};

export type PluginPanelFieldOption = PluginFormFieldOption;
export type PluginPanelField = PluginFormField;

export type PluginPanelControl = {
  id: string;
  options: { value: string; label: string }[];
  value: string;
};

export type PluginPanelSection =
  | { type: "metrics"; title?: string; items: { label: string; value: string; hint?: string }[] }
  | { type: "rows"; title?: string; items: { label: string; value: string; hint?: string; guide?: string }[] }
  | { type: "bars"; title?: string; items: { label: string; ratio: number | null; caption?: string }[] }
  | { type: "gauges"; title?: string; hint?: string; items: PluginGaugeItem[] }
  | {
      type: "donut";
      title?: string;
      hint?: string;
      items: PluginDonutItem[];
      center?: { value: string; label?: string };
    }
  | {
      type: "table";
      title?: string;
      columns: { key: string; label: string }[];
      rows: Record<string, string>[];
    }
  | { type: "notice"; tone?: "info" | "warn" | "error"; text: string }
  | {
      type: "form";
      id: string;
      title?: string;
      hint?: string;
      submitLabel?: string;
      fields: PluginPanelField[];
    }
  | {
      type: "list";
      title?: string;
      hint?: string;
      items: {
        id?: string;
        title: string;
        subtitle?: string;
        meta?: string;
        action?: {
          id: string;
          label?: string;
          values?: Record<string, string>;
          /** Copy this text to the system clipboard instead of calling the plugin. */
          copyText?: string;
          /**
           * Open the system directory picker before invoking the action and
           * store the selected path under this value key. Cancelling the
           * picker skips the action.
           */
          pickDirectory?: string;
        };
      }[];
    };

export type PluginPanelView = {
  title?: string;
  description?: string;
  accent?: string;
  controls?: PluginPanelControl[];
  actions?: {
    id: string;
    label: string;
    values?: Record<string, string>;
    primary?: boolean;
    openPanel?: string;
    /** Open an external http(s) URL in the system browser instead of calling the plugin. */
    openUrl?: string;
    /** Copy this text to the system clipboard instead of calling the plugin. */
    copyText?: string;
    /** Open this plugin's settings page instead of calling the plugin. */
    openSettings?: boolean;
    /** Render the action disabled (for example when a prerequisite is missing). */
    disabled?: boolean;
    disabledReason?: string;
  }[];
  sections?: PluginPanelSection[];
  /** While set, the panel silently reloads its view on this interval (ms). */
  autoRefreshMs?: number;
};

export type PluginConversationFormOption = PluginFormFieldOption;

export type PluginConversationFormField = PluginFormField & {
  type: PluginFormFieldType;
  /** Re-ask the plugin for the form whenever this field changes. */
  reloadOnChange?: boolean;
};

export type PluginConversationFormNotice = {
  tone?: "info" | "warn" | "error";
  text: string;
};

export type PluginConversationFormView = {
  description?: string;
  notices?: PluginConversationFormNotice[];
  fields?: PluginConversationFormField[];
  submit?: {
    id: string;
    label?: string;
    disabled?: boolean;
    reason?: string;
  };
};

export type ActionResult = {
  ok: boolean;
  error?: string;
  errorInfo?: ErrorInfo;
  id?: string;
  conversationId?: string;
  message?: string;
};

export type DraftOptionsResult = ActionResult & {
  configOptions?: ConfigOption[];
  /** Commands discovered by the draft probe, so new conversations can autocomplete them. */
  availableCommands?: Conversation["availableCommands"];
  promptCapabilities?: Conversation["promptCapabilities"];
  agentInfo?: Conversation["agentInfo"];
};

/** Workspace location for listing @-mention files before a conversation exists. */
export type DraftWorkspaceScope =
  | { peerId: string; workspaceId: string }
  | {
      profileId?: string;
      workspacePath?: string;
      filesSide?: FilesSide;
      local?: boolean;
    };

/** Per-conversation composer drafts loaded from the main process. */
export type DraftsResult = ActionResult & { drafts?: Record<string, string> };

/** Installed system font families for the appearance settings. */
export type SystemFontsResult = ActionResult & { fonts?: string[] };

export type WorkspaceEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
};

export type WorkspaceFilePreview =
  | { kind: "text"; name: string; path: string; size: number; text: string }
  | {
      kind: "pdf";
      name: string;
      path: string;
      size: number;
      mimeType: string;
      base64: string;
    }
  | {
      kind: "image";
      name: string;
      path: string;
      size: number;
      mimeType: string;
      base64: string;
    }
  | {
      kind: "audio";
      name: string;
      path: string;
      size: number;
      mimeType: string;
      base64: string;
    }
  | { kind: "binary"; name: string; path: string; size: number };

export type WorkspaceListResult = ActionResult & {
  path?: string;
  entries?: WorkspaceEntry[];
};

export type WorkspaceReadResult = ActionResult & {
  file?: WorkspaceFilePreview;
};

/** Read-only Git view data (Beta13 experiment). */
export type GitLocationKind = "repo" | "worktree";

/**
 * One Git repository/worktree discoverable from a conversation workspace.
 * A workspace that is itself inside a repository has a single location with
 * id `"."`; a workspace directory containing several repositories discovers one
 * location per repository (bounded scan).
 */
export type GitLocation = {
  /** Stable id: `"."` for the workspace root, otherwise the POSIX relative path. */
  id: string;
  /** Display name (repository directory or worktree basename). */
  name: string;
  /** POSIX path relative to the conversation workspace (`""` for the root). */
  relativePath: string;
  /** Absolute directory passed as the Git query root. */
  root: string;
  kind: GitLocationKind;
  /** Main repository working tree for a linked worktree, when resolvable. */
  mainRepoRoot?: string;
  /** Git top-level directory (differs from root for a subdirectory workspace). */
  repoRoot?: string;
};

export type GitLocationTarget = {
  locationId?: string;
};

export type GitLocationOptions = GitFreshOptions & GitLocationTarget;

export type GitLocationsResult = ActionResult & {
  locations?: GitLocation[];
  /** True when the bounded discovery scan hit its depth/count/time budget. */
  truncated?: boolean;
};

export type GitRef = {
  name: string;
  type: "head" | "branch" | "tag" | "remote" | "other";
  current?: boolean;
};

export type GitRefOption = {
  name: string;
  fullName: string;
  type: "branch" | "tag" | "remote";
  current?: boolean;
};

export type GitCommit = {
  hash: string;
  shortHash: string;
  parents: string[];
  author: { name: string; email: string };
  date: string;
  refs: GitRef[];
  subject: string;
  body: string;
};

export type GitChangedFile = {
  path: string;
  oldPath?: string;
  status: string;
  similarity?: number;
};

export type GitCommitDetail = GitCommit & {
  files: GitChangedFile[];
  fileCount: number;
  filesTruncated: boolean;
  patch: string;
  patchTruncated: boolean;
};

export type GitChange = {
  path: string;
  oldPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
  conflicted: boolean;
};

export type GitStatus = {
  branch: string | null;
  detached: boolean;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  shallow: boolean;
  changes: GitChange[];
};

export type GitDiffScope = "working" | "staged" | "untracked" | "conflict" | "commit";

export type GitDiffRequest = {
  scope: GitDiffScope;
  path: string;
  oldPath?: string;
  hash?: string;
};

export type GitDiff = {
  scope: GitDiffScope;
  path: string;
  oldPath?: string;
  hash?: string;
  text: string;
  truncated: boolean;
  binary: boolean;
};

export type GitStatusResult = ActionResult & {
  status?: GitStatus;
};

export type GitLogOptions = {
  skip?: number;
  limit?: number;
  ref?: string;
  fresh?: boolean;
  locationId?: string;
};

export type GitFreshOptions = {
  fresh?: boolean;
};

export type GitLogResult = ActionResult & {
  commits?: GitCommit[];
  hasMore?: boolean;
  nextSkip?: number;
};

export type GitCommitResult = ActionResult & {
  commit?: GitCommitDetail;
};

export type GitDiffResult = ActionResult & {
  diff?: GitDiff;
};

export type GitRefsResult = ActionResult & {
  refs?: GitRefOption[];
};

export type GitTurnDiff = {
  turnId: string;
  files: GitChangedFile[];
  fileCount: number;
  filesTruncated: boolean;
  additions: number;
  deletions: number;
  patch: string;
  patchTruncated: boolean;
  /**
   * Per-repository breakdown for a turn in a multi-repository workspace.
   * Absent on single-repository turns and legacy persisted records.
   */
  locations?: GitTurnDiffLocation[];
};

export type GitTurnDiffLocation = {
  locationId: string;
  name: string;
  relativePath: string;
  kind?: GitLocationKind;
  files: GitChangedFile[];
  fileCount: number;
  filesTruncated: boolean;
  additions: number;
  deletions: number;
  patch: string;
  patchTruncated: boolean;
};

export type GitTurnDiffResult = ActionResult & {
  diff?: GitTurnDiff;
};

export const EMPTY_CONNECTION: Connection = {
  status: "offline",
  profileId: null,
  label: null,
  local: false,
  error: null,
  info: null,
  probe: null,
};

export const EMPTY_SNAPSHOT: AppSnapshot = {
  profiles: [],
  activeProfileId: null,
  lastHostProfileId: null,
  connection: EMPTY_CONNECTION,
  connections: [],
  conversations: [],
  tags: [],
  sshAliases: [],
  loadError: null,
  peers: [],
  discoveredPeers: [],
  sharedConversations: [],
  pendingPeerPairings: [],
  peerSettings: EMPTY_PEER_SETTINGS,
  networkProxy: DEFAULT_NETWORK_PROXY,
  harnessInstallProgress: [],
  pluginOperations: [],
  plugins: [],
};
