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

export type AppSnapshot = {
  profiles: ServerProfile[];
  activeProfileId: string | null;
  connection: Connection;
  conversations: Conversation[];
  sshAliases: SshAlias[];
  loadError: string | null;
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
};
