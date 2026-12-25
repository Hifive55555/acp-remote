export type HarnessInstance = {
  id: string;
  kind: string;
  name: string;
  source: string;
  command: string;
  args?: string[];
  available: boolean;
  version: string | null;
  error?: string | null;
  supportsOnlyA?: boolean;
};

export type HostInfo = {
  hostname: string;
  platform: string;
  arch: string;
  node: string;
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
    processTreeKill?: boolean;
    mount?: boolean;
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
  info: HostInfo | null;
  probe: { nodeVersion: string | null; rsync: boolean; tar: boolean; uname: string | null } | null;
  /** Capabilities of this client machine; absent when the client has not reported them. */
  clientCapabilities?: {
    platform: string;
    localExec?: { shell?: string };
    mount: boolean;
    fileService?: boolean;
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

export type TextBlock = { type: "text"; text: string };
export type ThoughtBlock = { type: "thought"; text: string };

export type Block = TextBlock | ThoughtBlock | ToolBlock | PlanBlock;

export type Message = {
  id: string;
  role: "user" | "assistant" | "system";
  text?: string;
  blocks?: Block[];
  at: string;
};

export type ConfigOptionChoice = {
  value: string;
  name: string;
  description?: string | null;
};

export type ConfigOption = {
  id: string;
  name: string;
  type: string;
  currentValue: string | null;
  choices: ConfigOptionChoice[];
};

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
  localWorkspace?: string;
  remoteWorkspace?: string;
  filesSide?: FilesSide;
  envAllow?: EnvAllow;
  title?: string;
};

export type Conversation = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  profileId: string;
  hostName: string;
  /** Localhost conversation: workspace and environment are the same machine. */
  local?: boolean;
  harnessId: string;
  harnessKind: string;
  harnessLabel: string;
  /** Undefined on conversations created before the files/env split (treated as A + AB). */
  filesSide?: FilesSide;
  envAllow?: EnvAllow;
  workspaceLocal: string;
  workspaceRemote: string;
  nativeSessionId: string | null;
  agentInfo: { name?: string; version?: string } | null;
  configOptions: ConfigOption[];
  usage: Usage | null;
  currentModeId: string | null;
  pendingPermission: PendingPermission | null;
  status: ConversationStatus;
  statusText: string | null;
  error: string | null;
  lastSyncedAt: string | null;
  messages: Message[];
  hostSessionActive?: boolean;
  running?: boolean;
  cancelling?: boolean;
  /** Non-null when the conversation cannot run on the currently selected server. */
  blockedReason?: string | null;
};

export type PeerInfo = {
  id: string;
  name: string;
  platform: string;
  address: string;
  port: number;
  online: boolean;
  /** A 侧：刚连上时正在拉取对方工作区与会话（连接后自动同步）。 */
  syncing?: boolean;
  lastSeenAt: string | null;
  /** C 侧：该 peer 的审批权；默认 "owner" = 由我确认， "peer" = 由对方确认。 */
  approve: "owner" | "peer";
  /** 本机在这段配对关系中的角色：owner=本机是共享方（可设置审批权），guest=本机是附着方。 */
  role?: "owner" | "guest";
  /** 已连接时 C 的 Host 主机名。 */
  hostName: string | null;
  harnesses: { id: string; kind: string; name: string; available: boolean }[];
  /** C 侧共享工作区目录（连接 peer 后由 catalog 填充；未连接时为空数组）。 */
  workspaces?: { id: string; name: string; path: string; conversationCount: number }[];
};

export type DiscoveredPeer = {
  peerId: string;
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
  connection: Connection;
  conversations: Conversation[];
  sshAliases: SshAlias[];
  loadError: string | null;
  peers: PeerInfo[];
  discoveredPeers: DiscoveredPeer[];
  sharedConversations: SharedConversation[];
  pendingPeerPairings: PendingPeerPairing[];
  peerSettings: PeerSettings;
};

export type ActionResult = { ok: boolean; error?: string; id?: string };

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
  connection: EMPTY_CONNECTION,
  conversations: [],
  sshAliases: [],
  loadError: null,
  peers: [],
  discoveredPeers: [],
  sharedConversations: [],
  pendingPeerPairings: [],
  peerSettings: EMPTY_PEER_SETTINGS,
};
