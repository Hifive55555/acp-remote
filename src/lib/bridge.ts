import type {
  ActionResult,
  AppSnapshot,
  ConversationMessageEvent,
  ConversationMessagesOptions,
  ConversationMessagesResult,
  CreateConversationOptions,
  DraftsResult,
  NetworkProxySettings,
  QuestionReplyAction,
  PeerSettings, PeerForm, PeerInput,
  PluginMarketEntry,
  PluginMarketUpdateProgress,
  PluginMarketUpdateResult,
  PluginConnectionView,
  PluginConversationFormView,
  PluginPanelView,
  PluginPetView,
  PluginSidebarContext,
  PluginSidebarView,
  PromptAttachment,
  DraftWorkspaceScope,
  HarnessInstallResult,
  ServerProfile,
  SystemFontsResult,
  UpdateState,
  WorkspaceEntry,
  WorkspaceListResult,
  WorkspaceReadResult,
  GitCommitResult,
  GitCommit,
  GitCommitDetail,
  GitDiffRequest,
  GitDiffResult,
  GitDiff,
  GitFreshOptions,
  GitLocation,
  GitLocationOptions,
  GitLocationTarget,
  GitLocationsResult,
  GitLogOptions,
  GitLogResult,
  GitRefOption,
  GitRefsResult,
  GitTurnDiff,
  GitTurnDiffResult,
  GitStatus,
  GitStatusResult,
} from "./types";
import { EMPTY_PEER_SETTINGS } from "./types";
import { t } from "./i18n";

export type WindowControlAction = "minimize" | "toggleMaximize" | "close";
export type WindowState = {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
};

export type AcpRemoteBridge = {
  platform: string;
  /** System display languages in preference order (from Electron). */
  systemLanguages?: string[];
  getState(): Promise<AppSnapshot>;
  /** Tell the main process which interface language is active. */
  setLocale(locale: string): Promise<ActionResult & { locale?: string }>;
  setNetworkProxy(settings: NetworkProxySettings): Promise<ActionResult & { networkProxy?: NetworkProxySettings }>;
  /** Minimize, toggle maximize/fullscreen restore, or close the desktop window. */
  windowControl(action: WindowControlAction): Promise<ActionResult & Partial<WindowState>>;
  getWindowState(): Promise<ActionResult & Partial<WindowState>>;
  onWindowState(callback: (state: WindowState) => void): () => void;
  getDrafts(): Promise<DraftsResult>;
  saveDraft(conversationId: string, scope: import("./drafts").DraftScope, text: string): Promise<ActionResult>;
  getSystemFonts(): Promise<SystemFontsResult>;
  getConversationMessages(
    conversationId: string,
    options?: ConversationMessagesOptions,
  ): Promise<ConversationMessagesResult>;
  pickDirectory(): Promise<string | null>;
  pickFile(): Promise<string | null>;
  openExternal(url: string): Promise<ActionResult>;
  /** Write text (for example a verification code) to the system clipboard. */
  writeClipboard(text: string): Promise<ActionResult>;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<ActionResult>;
  downloadUpdate(): Promise<ActionResult>;
  installUpdate(): Promise<ActionResult>;
  connect(profile: ServerProfile): Promise<ActionResult & { info?: unknown }>;
  disconnect(profileId?: string): Promise<ActionResult>;
  refreshHarnesses(profileId?: string): Promise<ActionResult>;
  rememberHostProfile(profileId: string): Promise<ActionResult>;
  createConversation(opts: CreateConversationOptions): Promise<ActionResult>;
  configureNewConversation(
    options: CreateConversationOptions,
    selections: import("./types").DraftOptionSelection[],
    change?: import("./types").DraftOptionSelection,
  ): Promise<import("./types").DraftOptionsResult>;
  switchConversationHost(conversationId: string, profileId: string): Promise<ActionResult>;
  connectSession(conversationId: string): Promise<ActionResult>;
  refreshConversationOptions(conversationId: string): Promise<ActionResult>;
  sendPrompt(conversationId: string, text: string, attachments?: PromptAttachment[]): Promise<ActionResult & { turnId?: string }>;
  cancelTurn(conversationId: string): Promise<ActionResult>;
  replyPermission(conversationId: string, requestId: string, optionId: string | null): Promise<ActionResult>;
  replyQuestion(
    conversationId: string,
    requestId: string,
    action: QuestionReplyAction,
    content?: Record<string, unknown>,
  ): Promise<ActionResult>;
  setOption(conversationId: string, configId: string, value: string): Promise<ActionResult>;
  /** Clear the green unread dot after the conversation is viewed. */
  markConversationRead(conversationId: string): Promise<ActionResult>;
  setConversationPinned(conversationId: string, pinned: boolean): Promise<ActionResult>;
  /** Reconnect/resume an interrupted conversation and continue it. */
  continueConversation(conversationId: string, text?: string): Promise<ActionResult>;
  deleteConversation(conversationId: string): Promise<ActionResult>;
  renameConversation(conversationId: string, title: string): Promise<ActionResult>;
  setConversationTags(conversationId: string, tagIds: string[]): Promise<ActionResult>;
  setConversationArchived(conversationId: string, archived: boolean): Promise<ActionResult>;
  createConversationTag(name: string, color?: string): Promise<ActionResult & { tag?: import("./types").ConversationTag }>;
  updateConversationTag(tagId: string, patch: { name?: string; color?: string }): Promise<ActionResult>;
  deleteConversationTag(tagId: string): Promise<ActionResult>;
  /** Copy a conversation up to and including the turn containing messageId. */
  forkConversation(conversationId: string, messageId: string): Promise<ActionResult & { id?: string }>;
  listWorkspaceFiles(conversationId: string, path: string): Promise<WorkspaceListResult>;
  /** List files for an @-mention in a draft conversation before it is created. */
  listDraftWorkspaceFiles(scope: DraftWorkspaceScope, path: string): Promise<WorkspaceListResult>;
  readWorkspaceFile(conversationId: string, path: string): Promise<WorkspaceReadResult>;
  /** Discover Git repositories/worktrees in the conversation workspace (Beta13 experiment). */
  getWorkspaceGitLocations(
    conversationId: string,
    options?: GitFreshOptions,
  ): Promise<GitLocationsResult>;
  /** Read-only Git status for the conversation workspace/location (Beta13 experiment). */
  getWorkspaceGitStatus(conversationId: string, options?: GitLocationOptions): Promise<GitStatusResult>;
  /** Read one page of structured commit history (Beta13 experiment). */
  getWorkspaceGitLog(conversationId: string, options?: GitLogOptions): Promise<GitLogResult>;
  /** List branches/remote branches/tags for history filtering (Beta13 experiment). */
  getWorkspaceGitRefs(conversationId: string, options?: GitLocationOptions): Promise<GitRefsResult>;
  /** Read one commit's metadata, changed files and patch (Beta13 experiment). */
  getWorkspaceGitCommit(
    conversationId: string,
    hash: string,
    options?: GitLocationTarget,
  ): Promise<GitCommitResult>;
  /** Read a working-tree, staged, untracked, conflict or commit diff (Beta13 experiment). */
  getWorkspaceGitDiff(
    conversationId: string,
    request: GitDiffRequest,
    options?: GitLocationTarget,
  ): Promise<GitDiffResult>;
  /** Read the recorded working-tree changes for a completed turn (Beta13 experiment). */
  getWorkspaceGitTurnDiff(conversationId: string, turnId: string): Promise<GitTurnDiffResult>;
  /** Read a stored attachment of a sent user message for preview. */
  readMessageAttachment(conversationId: string, attachmentId: string): Promise<WorkspaceReadResult>;
  /** Reveal a local workspace file in the operating system's file manager. */
  revealWorkspaceFile(conversationId: string, path: string): Promise<ActionResult>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<ActionResult>;
  reloadPlugins(): Promise<ActionResult>;
  preparePluginDevelopment(): Promise<ActionResult & {
    workspacePath?: string;
    kitPath?: string;
    prompt?: string;
  }>;
  importLocalPlugin(kind: "folder" | "archive"): Promise<ActionResult & { pluginId?: string; cancelled?: boolean }>;
  setPluginWatch(pluginId: string, enabled: boolean): Promise<ActionResult>;
  detachLocalPlugin(pluginId: string): Promise<ActionResult>;
  removePlugin(pluginId: string, confirmVersion?: string): Promise<ActionResult & { removed?: boolean; cancelled?: boolean }>;
  getPluginLogs(pluginId: string): Promise<ActionResult & {
    logs?: { at: string; level: string; message: string }[];
  }>;
  renderPluginPanel(
    pluginId: string,
    panelId: string,
    input?: Record<string, unknown>,
  ): Promise<ActionResult & { view?: PluginPanelView }>;
  pluginPanelAction(
    pluginId: string,
    panelId: string,
    action: Record<string, unknown>,
    input?: Record<string, unknown>,
  ): Promise<ActionResult>;
  renderPluginConversationForm(
    pluginId: string,
    sourceId: string,
    input?: Record<string, unknown>,
  ): Promise<ActionResult & { view?: PluginConversationFormView }>;
  pluginConversationFormAction(
    pluginId: string,
    sourceId: string,
    action: Record<string, unknown>,
    input?: Record<string, unknown>,
  ): Promise<ActionResult>;
  renderPluginSidebar(
    pluginId: string,
    sidebarId: string,
    input?: Record<string, unknown>,
  ): Promise<ActionResult & { view?: PluginSidebarView }>;
  pluginSidebarAction(
    pluginId: string,
    sidebarId: string,
    action: Record<string, unknown>,
    input?: Record<string, unknown>,
  ): Promise<ActionResult>;
  renderPluginPet(
    pluginId: string,
    petId: string,
    input?: Record<string, unknown>,
  ): Promise<ActionResult & { view?: PluginPetView }>;
  pluginPetAction(
    pluginId: string,
    petId: string,
    action: Record<string, unknown>,
    input?: Record<string, unknown>,
  ): Promise<ActionResult>;
  renderPluginConnections(
    pluginId: string,
    connectionId: string,
    input?: Record<string, unknown>,
  ): Promise<ActionResult & { view?: PluginConnectionView }>;
  pluginConnectionAction(
    pluginId: string,
    connectionId: string,
    action: Record<string, unknown>,
    input?: Record<string, unknown>,
  ): Promise<ActionResult>;
  renderPluginSettings(
    pluginId: string,
    settingsId: string,
    input?: Record<string, unknown>,
  ): Promise<ActionResult & { view?: PluginPanelView }>;
  pluginSettingsAction(
    pluginId: string,
    settingsId: string,
    action: Record<string, unknown>,
    input?: Record<string, unknown>,
  ): Promise<ActionResult>;
  listPluginMarket(): Promise<
    ActionResult & {
      plugins?: PluginMarketEntry[];
      marketUrl?: string;
      updatedAt?: string | null;
      warnings?: string[];
    }
  >;
  installPluginFromMarket(
    pluginId: string,
  ): Promise<
    ActionResult & {
      version?: string;
      updated?: boolean;
      message?: string;
      cancelled?: boolean;
      harnessInstalls?: HarnessInstallResult[];
      harnessInstallPending?: boolean;
    }
  >;
  updatePluginFromMarket(
    pluginId: string,
  ): Promise<ActionResult & { version?: string; updated?: boolean; message?: string; cancelled?: boolean }>;
  updatePluginsFromMarket(
    pluginIds: string[],
  ): Promise<ActionResult & { results?: PluginMarketUpdateResult[] }>;
  retryHarnessInstall(
    pluginId: string,
  ): Promise<ActionResult & { harnessInstalls?: HarnessInstallResult[] }>;
  dismissPluginOperation?(pluginId: string): Promise<ActionResult>;
  onPluginMarketUpdateProgress?(
    callback: (progress: PluginMarketUpdateProgress) => void,
  ): () => void;
  // Peer / LAN collaboration -------------------------------------------------
  peerGateway?(options?: {address:string}|null): Promise<{active:boolean;online?:boolean;address?:string;nodes:{id:string;name:string;enabled:boolean;platform:string}[];error?:string}>;
  scanPeers(): Promise<ActionResult>;
  beginPeerPair(input: { address: string; port: number }): Promise<
    ActionResult & { pairingId?: string; peerId?: string; deviceId?: string; peerName?: string }
  >;
  confirmPeerPair(input: {
    pairingId: string;
    code: string;
  }): Promise<
    ActionResult & { peerId?: string; peerName?: string; connected?: boolean; connectError?: string | null }
  >;
  approvePeerPairing(pairingId: string): Promise<ActionResult>;
  rejectPeerPairing(pairingId: string): Promise<ActionResult>;
  connectPeer(peerId: string): Promise<ActionResult>;
  disconnectPeer(peerId: string): Promise<ActionResult>;
  /** 只断开“对方访问我”的入站连接，并请对方暂停自动回连。 */
  disconnectIncomingPeer(peerId: string): Promise<ActionResult>;
  /** 重新建立对方到我方的入站连接：先确保我方能访问对方，再请对方连回本机。 */
  reconnectIncomingPeer(peerId: string): Promise<ActionResult & { connected?: boolean }>;
  unpairPeer(peerId: string): Promise<ActionResult>;
  setPeerApprove(peerId: string, approve: "owner" | "peer"): Promise<ActionResult>;
  setPeerSettings(patch: Partial<PeerSettings>): Promise<ActionResult>;
  sharedContribution(input: PeerInput): Promise<ActionResult & { form?: PeerForm; conversationId?: string }>;
  configureSharedConversation(input: {
    peerId: string;
    workspaceId: string;
    harnessId?: string;
    selections?: import("./types").DraftOptionSelection[];
    change?: import("./types").DraftOptionSelection;
  }): Promise<import("./types").DraftOptionsResult>;
  createSharedConversation(input: {
    peerId: string;
    workspaceId: string;
    harnessId?: string;
    title?: string;
    initialOptions?: import("./types").DraftOptionSelection[];
  }): Promise<ActionResult & { conversationId?: string }>;
  onPluginPreview?(callback: (id: string) => void): () => void;
  onState(callback: (snapshot: AppSnapshot) => void): () => void;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  /** Incremental message updates for the renderer's per-conversation cache. */
  onConversationMessage(callback: (event: ConversationMessageEvent) => void): () => void;
};

declare global {
  interface Window {
    acpRemote?: AcpRemoteBridge;
  }
}

export function bridge(): AcpRemoteBridge {
  const b = window.acpRemote;
  if (!b) throw new Error(t("The desktop bridge is unavailable. Please open this in the Electron app."));
  return b;
}

/** A tiny generated gradient PNG for the browser preview's image demo. */
const DEMO_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAACgCAIAAADywSLLAAACGUlEQVR4nOzZywmEQBQF0XYwmInJiM3KLwhmYME5C0HobXEXb/4v6zQO2/Ud09ju7/v3eXB+vffe+4+8n+8/oEjAECZgCBMwhP0GkGWBIUzAECZgCBMwhAkYwgQMYQKGMHdgCLPAECZgCBMwhAkYwgQMYQKGMAFDmDswhFlgCBMwhAkYwgQMYQKGMAFDmIAhzB0YwiwwhAkYwgQMYQKGMAFDmIAhTMAQ5g4MYRYYwgQMYQKGMAFDmIAhTMAQJmAIcweGMAsMYQKGMAFDmIAhTMAQJmAIEzCEuQNDmAWGMAFDmIAhTMAQJmAIEzCECRjC3IEhzAJDmIAhTMAQJmAIEzCECRjCBAxh7sAQZoEhTMAQJmAIEzCECRjCBAxhAoYwd2AIs8AQJmAIEzCECRjCBAxhAoYwAUOYOzCEWWAIEzCECRjCBAxhAoYwAUOYgCHMHRjCLDCECRjCBAxhAoYwAUOYgCFMwBDmDgxhFhjCBAxhAoYwAUOYgCFMwBAmYAhzB4YwCwxhAoYwAUOYgCFMwBAmYAgTMIS5A0OYBYYwAUOYgCFMwBAmYAgTMIQJGMLcgSHMAkOYgCFMwBAmYAgTMIQJGMIEDGHuwBBmgSFMwBAmYAgTMIQJGMIEDGEChjB3YAizwBAmYAgTMIQJGMIEDGEChjABQ5g7MIRZYAgTMIQJGMIEDGEChjABQ5iAIcwdGMIsMIQJGMJ2AAAA//8UyfMsAAAABklEQVQDAJRUfGlYEXT3AAAAAElFTkSuQmCC";

/** Demo snapshot for browser preview (vite dev in a plain browser). */
export function createDemoBridge(): AcpRemoteBridge {
  let snapshot: AppSnapshot;
  let demoPetPats = 0;
  const listeners = new Set<(s: AppSnapshot) => void>();
  const emit = () => listeners.forEach((listener) => listener(snapshot));
  const now = new Date().toISOString();
  const base: Omit<AppSnapshot, "connections"> = {
    profiles: [
      {
        id: "demo",
        name: t("My server"),
        mode: "manual",
        alias: "",
        host: "125.40.95.125",
        port: 22,
        user: "root",
        identityFile: "",
      },
    ],
    activeProfileId: "demo",
    connection: {
      status: "online",
      profileId: "demo",
      label: t("My server"),
      error: null,
      probe: { nodeVersion: "v24.12.0", rsync: true, tar: true, uname: "Linux x86_64" },
      info: {
        hostname: "devbox",
        platform: "linux",
        arch: "x64",
        node: "v24.12.0",
        home: "/root",
        hostVersion: "0.8.0",
        protocol: 2,
        capabilities: {
          localExec: { shell: "bash" },
          clientBridge: true,
          promptAttachments: true,
          processTreeKill: true,
          mount: true,
          harnessInstall: true,
          harnessAuth: true,
          sessionContinue: true,
          workspaceGit: true,
          workspaceGitRefs: true,
          workspaceGitTurns: true,
          workspaceGitLocations: true,
        },
        warnings: [],
        harnesses: [
          {
            id: "dsh",
            kind: "dsh",
            name: "DeepSeek Harness",
            source: "plugin",
            pluginId: "official.harness-dsh",
            command: "/usr/local/bin/dsh",
            args: ["--profile", "acp"],
            available: true,
            version: "0.3.0-rc.4",
            supportsOnlyA: true,
            onlyA: { args: ["--patch", "$HOME/.acp-remote/patches/only-a.yml"] },
          },
          {
            id: "codex",
            kind: "codex",
            name: "Codex ACP",
            source: "plugin",
            pluginId: "official.harness-codex",
            command: "codex-acp",
            args: [],
            available: false,
            version: null,
            error: t("Command not found: codex-acp"),
            supportsOnlyA: false,
          },
          {
            id: "claude",
            kind: "claude",
            name: "Claude Agent ACP",
            source: "plugin",
            pluginId: "official.harness-claude",
            command: "claude-agent-acp",
            available: false,
            version: null,
            error: t("Command not found: claude-agent-acp"),
            supportsOnlyA: false,
          },
          {
            id: "antigravity",
            kind: "antigravity",
            name: "Antigravity CLI",
            source: "plugin",
            pluginId: "official.harness-antigravity",
            command: "agy",
            args: ["acp", "--app-data-dir", "appdata", "--disable-telemetry"],
            available: false,
            version: null,
            error: t("Command not found: agy"),
            supportsOnlyA: false,
          },
        ],
      },
    },
    tags: [
      { id: "demo-tag-ui", name: t("UI"), color: "#3ba7ff", createdAt: now },
      { id: "demo-tag-design", name: t("Design"), color: "#28b889", createdAt: now },
    ],
    conversations: [
      {
        id: "demo-conv",
        title: "acp-remote",
        tagIds: ["demo-tag-ui"],
        createdAt: now,
        updatedAt: now,
        profileId: "demo",
        hostName: "devbox",
        harnessId: "dsh",
        harnessKind: "dsh",
        harnessLabel: "DeepSeek Harness · 0.3.0-rc.4",
        workspaceLocal: "/home/user/Projects/acp-remote",
        workspaceRemote: "/root/.acp-remote/workspaces/demo-conv",
        nativeSessionId: "5f349403-2abc-466b-89e7-88f65741837c",
        agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" },
        configOptions: [
          {
            id: "model",
            name: "Model",
            type: "select",
            currentValue: "deepseek-v4-flash",
            choices: [{ value: "deepseek-v4-flash", name: "DeepSeek API · deepseek-v4-flash" }],
          },
          {
            id: "reasoning_effort",
            name: "Reasoning effort",
            type: "select",
            currentValue: "high",
            choices: [
              { value: "off", name: "Off" },
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
              { value: "max", name: "Max" },
            ],
          },
        ],
        usage: null,
        currentModeId: null,
        pendingPermission: null,
        status: "idle",
        statusText: null,
        error: null,
        lastSyncedAt: now,
        messages: [
          { id: "m1", role: "user", text: t("Take a look at this project's structure and give me a brief summary."), at: now },
          {
            id: "m2",
            role: "assistant",
            at: now,
            turnStatus: "completed",
            turnTiming: { completedAt: now, durationMs: 12400 },
            turnChanges: { turnId: "demo-turn-1", fileCount: 4, additions: 2, deletions: 1 },
            turnUsage: {
              totalTokens: 12840,
              inputTokens: 2140,
              outputTokens: 860,
              thoughtTokens: 1800,
              cachedReadTokens: 9840,
            },
            blocks: [
              {
                type: "tool",
                toolCallId: "t1",
                title: t("Read file src/App.tsx"),
                status: "completed",
                summary: "export function App() { ... }",
              },
              {
                type: "text",
                text: t("This is a minimalist desktop client: **Sidebar** manages conversations, and **ConversationView** handles the message stream and input.\n\n- `electron/` handles SSH and remote host connections\n- `src/` contains the UI\n- The workspace is synced to the server with rsync and written back after each turn"),
              },
            ],
          },
        ],
      },
    ],
    sshAliases: [{ alias: "buildbox", hostname: "10.0.0.5", user: "root", port: 22, identityFile: null }],
    loadError: null,
    peers: [
      {
        id: "demo-peer",
        name: t("Xiaoming's computer"),
        platform: "win32",
        online: true,
        lastSeenAt: now,
        outgoing: {
          online: true,
          syncing: false,
          error: null,
          paused: false,
          address: "192.168.1.23",
          port: 45872,
          approve: "peer",
          shareMode: "continue",
          hostName: "WIN-DEVBOX",
          harnesses: [{ id: "dsh", kind: "dsh", name: "DeepSeek Harness", available: true }],
          workspaces: [
            { id: "ws-acp-remote", name: "acp-remote", path: "/home/user/Projects/acp-remote", conversationCount: 1 },
          ],
        },
        incoming: { online: true, address: "192.168.1.23", approve: "owner" },
      },
      {
        id: "demo-peer-2",
        name: t("Living room desktop"),
        platform: "linux",
        online: false,
        lastSeenAt: now,
        outgoing: {
          online: false,
          syncing: false,
          error: null,
          paused: false,
          address: "192.168.1.42",
          port: 45872,
          approve: "owner",
          shareMode: "off",
          hostName: null,
          harnesses: [],
          workspaces: [],
        },
        incoming: { online: false, address: "", approve: "owner" },
      },
    ],
    discoveredPeers: [
      {
        peerId: "demo-peer",
        name: t("Xiaoming's computer"),
        hostname: "WIN-DEVBOX",
        platform: "win32",
        address: "192.168.1.23",
        port: 45872,
        paired: true,
        expiresAt: Date.now() + 60000,
      },
      {
        peerId: "demo-peer-3",
        name: t("Study Mac"),
        hostname: "mac-studio",
        platform: "darwin",
        address: "192.168.1.66",
        port: 45872,
        paired: false,
        expiresAt: Date.now() + 60000,
      },
    ],
    sharedConversations: [
      {
        id: "peer:demo-peer:demo-conv",
        title: "acp-remote",
        createdAt: now,
        updatedAt: now,
        profileId: "demo",
        hostName: "WIN-DEVBOX",
        harnessId: "dsh",
        harnessKind: "dsh",
        harnessLabel: "DeepSeek Harness · 0.3.0-rc.4",
        workspaceLocal: "/home/user/Projects/acp-remote",
        workspaceRemote: "",
        nativeSessionId: null,
        agentInfo: { name: "deepseek-harness-acp", version: "0.0.1" },
        configOptions: [],
        usage: null,
        currentModeId: null,
        pendingPermission: null,
        status: "idle",
        statusText: null,
        error: null,
        lastSyncedAt: now,
        messages: [
          { id: "sm1", role: "user", text: t("Show me what's in this directory."), at: now },
          {
            id: "sm2",
            role: "assistant",
            at: now,
            turnStatus: "completed",
            turnTiming: { completedAt: now, durationMs: 6800 },
            turnUsage: {
              totalTokens: 5320,
              inputTokens: 1280,
              outputTokens: 440,
              cachedReadTokens: 3600,
            },
            blocks: [
              {
                type: "text",
                text: t("This is a conversation shared from Xiaoming's computer: **the conversation still runs on the other computer**; files are not copied, and the history belongs to the other computer."),
              },
            ],
          },
        ],
        shared: {
          peerId: "demo-peer",
          peerName: t("Xiaoming's computer"),
          workspaceId: "ws-acp-remote",
          workspaceName: "acp-remote",
          workspacePath: "/home/user/Projects/acp-remote",
          mode: "continue",
          attached: true,
          readOnly: false,
          online: true,
        },
      },
    ],
    pendingPeerPairings: [],
    peerSettings: { ...EMPTY_PEER_SETTINGS, enabled: true, discoverable: true, shareMode: "read", name: t("My computer") },
    networkProxy: { mode: "system", url: "" },
    plugins: [
      {
        id: "official.session-title",
        name: t("Automatic conversation titles"),
        version: "0.1.0",
        description: t("Automatically generates a conversation title from the first user message, without overwriting titles set manually."),
        source: "official",
        dir: "/opt/acp-remote/plugins/official-session-title",
        apiVersion: 1,
        permissions: [],
        enabled: true,
        panels: [],
        sidebar: [],
        settings: [],
        valid: true,
        status: "active",
        error: null,
      },
      {
        id: "official.quota-commons",
        name: t("Quota Commons"),
        version: "0.1.0",
        description: t("Connect to Quota Commons (the gateway) to view your account balance, personal limits, and usage overview."),
        source: "official",
        dir: "/opt/acp-remote/plugins/official-quota-commons",
        apiVersion: 1,
        permissions: ["network"],
        enabled: true,
        panels: [
          { id: "quota", title: t("Quota overview"), description: t("View your account balance, personal limits, and usage overview") },
          { id: "api-keys", title: t("API keys"), description: t("Manage the API keys for your account") },
        ],
        sidebar: [{ id: "quota", title: t("Quota Commons"), description: t("Today's usage and personal limits") }],
        settings: [{ id: "credentials", title: t("Sign-in credentials"), description: t("Configure your Quota Commons sign-in credentials") }],
        valid: true,
        status: "active",
        error: null,
      },
      {
        id: "official.desktop-pet",
        name: t("Desktop pet"),
        version: "0.1.0",
        description: t("A small floating desktop pet contributed by a plugin."),
        source: "official",
        dir: "/opt/acp-remote/plugins/official-desktop-pet",
        apiVersion: 1,
        permissions: [],
        enabled: true,
        panels: [],
        sidebar: [],
        pets: [{ id: "mochi", title: t("Mochi"), description: t("A demo desktop pet") }],
        settings: [],
        valid: true,
        status: "active",
        error: null,
      },
    ],
  };
  snapshot = { ...base, connections: [base.connection] };
  type DemoWorkspaceFile =
    | { kind: "text"; text: string }
    | { kind: "pdf"; base64: string }
    | { kind: "image"; base64: string; mimeType: string }
    | { kind: "binary"; size: number };
  const demoWorkspaceFiles: Record<string, DemoWorkspaceFile> = {
    "README.md": {
      kind: "text",
      text: [
        t("# ACP Remote preview demo"),
        "",
        t("This is an example of the **Markdown preview** in the right sidebar, with GFM tables, task lists, quotes, and code blocks."),
        "",
        t("- [x] File tree"),
        t("- [x] Code preview"),
        t("- [x] PDF preview"),
        "",
        t("| Type | Supported |"),
        "| --- | --- |",
        "| Markdown | ✅ |",
        t("| Code | ✅ |"),
        "| PDF | ✅ |",
        "",
        t("> Click a file in the file tree above to switch the preview content."),
        "",
        "```ts",
        "const answer = 42;",
        "```",
        "",
      ].join("\n"),
    },
    "package.json": {
      kind: "text",
      text: JSON.stringify(
        {
          name: "acp-remote",
          version: "0.1.0-beta.1",
          description: "Run ACP harnesses on a remote server over SSH.",
          scripts: { dev: "node scripts/dev.mjs", build: "vite build", test: "node --test" },
        },
        null,
        2,
      ),
    },
    "src/App.tsx": {
      kind: "text",
      text: [
        "import { useState } from \"react\";",
        "",
        "type PreviewKind = \"code\" | \"markdown\" | \"pdf\";",
        "",
        "export function App() {",
        "  const [open, setOpen] = useState(true);",
        "  const [kind, setKind] = useState<PreviewKind>(\"code\");",
        "",
        "  return (",
        "    <main className=\"app-shell\">",
        "      <button type=\"button\" onClick={() => setOpen((value) => !value)}>",
        t("        {open ? \"Close preview\" : \"Open preview\"}"),
        "      </button>",
        "      {open ? <PreviewSidebar kind={kind} onKindChange={setKind} /> : null}",
        "    </main>",
        "  );",
        "}",
        "",
      ].join("\n"),
    },
    "src/components/PreviewSidebar.tsx": {
      kind: "text",
      text: [
        t("// The right sidebar supports code, Markdown, and PDF previews"),
        "export function PreviewSidebar({ kind, onKindChange }) {",
        "  const kinds = [\"code\", \"markdown\", \"pdf\"];",
        t("  const title = `Current preview: ${kind}`;"),
        "",
        "  return (",
        t("    <aside className=\"preview-sidebar\" aria-label=\"File preview\">"),
        "      <h2>{title}</h2>",
        "      {kinds.map((item) => (",
        "        <button key={item} onClick={() => onKindChange(item)}>",
        "          {item.toUpperCase()}",
        "        </button>",
        "      ))}",
        "    </aside>",
        "  );",
        "}",
        "",
      ].join("\n"),
    },
    "docs/guide.md": {
      kind: "text",
      text: [
        t("# Usage guide"),
        "",
        t("The right sidebar lists the files in the current conversation workspace and chooses a preview mode by extension."),
        "",
        t("1. Click a folder to expand it"),
        t("2. Click a file to open its preview"),
        t("3. Click Refresh to reload the current directory"),
        "",
        t("Back to the project home: [README](../README.md)"),
        "",
      ].join("\n"),
    },
    "docs/preview-demo.pdf": {
      kind: "pdf",
      base64:
        "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFs1IDAgUiA3IDAgUl0gL0NvdW50IDIgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggMTI1ID4+CnN0cmVhbQpCVCAvRjEgMjQgVGYgNzIgNzIwIFRkIChBQ1AgUmVtb3RlIFByZXZpZXcgRGVtbykgVGogRVQKQlQgL0YxIDEyIFRmIDcyIDY4MCBUZCAoR2VuZXJhdGVkIGZvciBBQ1AgUmVtb3RlIHByZXZpZXcgZGVtby4pIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNSAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDYxMiA3OTJdIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMgMCBSID4+ID4+IC9Db250ZW50cyA0IDAgUiA+PgplbmRvYmoKNiAwIG9iago8PCAvTGVuZ3RoIDEzMCA+PgpzdHJlYW0KQlQgL0YxIDI0IFRmIDcyIDcyMCBUZCAoUGFnZSBUd28gLSBNYXJrZG93biBBbmQgQ29kZSkgVGogRVQKQlQgL0YxIDEyIFRmIDcyIDY4MCBUZCAoR2VuZXJhdGVkIGZvciBBQ1AgUmVtb3RlIHByZXZpZXcgZGVtby4pIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKNyAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDYxMiA3OTJdIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDMgMCBSID4+ID4+IC9Db250ZW50cyA2IDAgUiA+PgplbmRvYmoKeHJlZgowIDgKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDEyMSAwMDAwMCBuIAowMDAwMDAwMTkxIDAwMDAwIG4gCjAwMDAwMDAzNjYgMDAwMDAgbiAKMDAwMDAwMDQ5MiAwMDAwMCBuIAowMDAwMDAwNjcyIDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgOCAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKNzk4CiUlRU9GCg==",
    },
    "assets/preview-demo.png": {
      kind: "image",
      mimeType: "image/png",
      base64: DEMO_IMAGE_BASE64,
    },
    "assets/logo.bin": { kind: "binary", size: 4096 },
  };
  const demoWorkspaceEntries = (path: string): WorkspaceEntry[] => {
    const prefix = path ? `${path}/` : "";
    const names = new Set<string>();
    const entries: WorkspaceEntry[] = [];
    for (const filePath of Object.keys(demoWorkspaceFiles)) {
      if (!filePath.startsWith(prefix)) continue;
      const rest = filePath.slice(prefix.length);
      const segments = rest.split("/");
      const name = segments[0];
      if (!name || names.has(name)) continue;
      names.add(name);
      entries.push({
        name,
        path: `${prefix}${name}`,
        type: segments.length > 1 ? "directory" : "file",
      });
    }
    return entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
  };
  // Demo Git graph data so the browser preview also exposes the Beta13
  // experimental read-only Git view.
  const demoGitCommits: GitCommit[] = [
    {
      hash: "6666666666666666666666666666666666666666",
      shortHash: "6666666",
      parents: [
        "3333333333333333333333333333333333333333",
        "4444444444444444444444444444444444444444",
      ],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2027-01-01T10:00:00+08:00",
      refs: [{ name: "main", type: "branch", current: true }],
      subject: "Merge branch 'feature/git-graph'",
      body: "Adds the Beta13 experimental read-only Git graph view.",
    },
    {
      hash: "4444444444444444444444444444444444444444",
      shortHash: "4444444",
      parents: ["2222222222222222222222222222222222222222"],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2026-12-31T18:20:00+08:00",
      refs: [{ name: "feature/git-graph", type: "branch" }],
      subject: "Lay out commit lanes from structured parents",
      body: "",
    },
    {
      hash: "3333333333333333333333333333333333333333",
      shortHash: "3333333",
      parents: ["2222222222222222222222222222222222222222"],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2026-12-31T16:05:00+08:00",
      refs: [{ name: "origin/main", type: "remote" }],
      subject: "Document workspace preview",
      body: "",
    },
    {
      hash: "2222222222222222222222222222222222222222",
      shortHash: "2222222",
      parents: ["1111111111111111111111111111111111111111"],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2026-12-30T11:30:00+08:00",
      refs: [{ name: "v0.1.0-beta.12", type: "tag" }],
      subject: "Add read-only Git helpers",
      body: "",
    },
    {
      hash: "1111111111111111111111111111111111111111",
      shortHash: "1111111",
      parents: [],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2026-12-29T09:00:00+08:00",
      refs: [],
      subject: "Initial commit",
      body: "",
    },
  ];
  const demoGitStatus: GitStatus = {
    branch: "main",
    detached: false,
    head: demoGitCommits[0].hash,
    upstream: "origin/main",
    ahead: 1,
    behind: 0,
    dirty: true,
    shallow: false,
    changes: [
      {
        path: "src/git.ts",
        indexStatus: "M",
        worktreeStatus: ".",
        untracked: false,
        conflicted: false,
      },
      {
        path: "README.md",
        indexStatus: ".",
        worktreeStatus: "M",
        untracked: false,
        conflicted: false,
      },
      {
        path: "src/conflict.ts",
        indexStatus: "U",
        worktreeStatus: "U",
        untracked: false,
        conflicted: true,
      },
      {
        path: "notes.md",
        indexStatus: "?",
        worktreeStatus: "?",
        untracked: true,
        conflicted: false,
      },
    ],
  };
  const demoGitPatch = [
    "diff --git a/src/git.ts b/src/git.ts",
    "index 1111111..2222222 100644",
    "--- a/src/git.ts",
    "+++ b/src/git.ts",
    "@@ -1,3 +1,4 @@",
    " export const GIT_DEMO = true;",
    "+export const READ_ONLY = true;",
    " export const BETA13_EXPERIMENT = true;",
    "",
  ].join("\n");
  const demoGitCommitDetails: Record<string, Omit<GitCommitDetail, keyof GitCommit>> = {
    "6666666666666666666666666666666666666666": {
      files: [
        { path: "src/git.ts", status: "A" },
        { path: "src/components/GitPanel.tsx", status: "A" },
      ],
      fileCount: 2,
      filesTruncated: false,
      patch: demoGitPatch,
      patchTruncated: false,
    },
    "4444444444444444444444444444444444444444": {
      files: [{ path: "src/lib/git-graph.ts", status: "A" }],
      fileCount: 1,
      filesTruncated: false,
      patch: demoGitPatch,
      patchTruncated: false,
    },
    "3333333333333333333333333333333333333333": {
      files: [{ path: "docs/sessions.md", status: "M" }],
      fileCount: 1,
      filesTruncated: false,
      patch: demoGitPatch,
      patchTruncated: false,
    },
    "2222222222222222222222222222222222222222": {
      files: [{ path: "electron/lib/git.mjs", status: "A" }],
      fileCount: 1,
      filesTruncated: false,
      patch: demoGitPatch,
      patchTruncated: false,
    },
    "1111111111111111111111111111111111111111": {
      files: [{ path: "README.md", status: "A" }],
      fileCount: 1,
      filesTruncated: false,
      patch: demoGitPatch,
      patchTruncated: false,
    },
  };
  const demoGitRefs: GitRefOption[] = [
    { name: "main", fullName: "refs/heads/main", type: "branch", current: true },
    { name: "feature/git-graph", fullName: "refs/heads/feature/git-graph", type: "branch" },
    { name: "origin/main", fullName: "refs/remotes/origin/main", type: "remote" },
    { name: "v0.1.0-beta.12", fullName: "refs/tags/v0.1.0-beta.12", type: "tag" },
  ];
  const demoGitLocations: GitLocation[] = [
    {
      id: ".",
      name: "acp-remote",
      relativePath: "",
      root: "/home/user/Projects/acp-remote",
      kind: "repo",
      repoRoot: "/home/user/Projects/acp-remote",
    },
    {
      id: "acp-remote-extensions",
      name: "acp-remote-extensions",
      relativePath: "acp-remote-extensions",
      root: "/home/user/Projects/acp-remote-extensions",
      kind: "repo",
      repoRoot: "/home/user/Projects/acp-remote-extensions",
    },
    {
      id: "acp-remote-beta13-git-preview",
      name: "acp-remote-beta13-git-preview",
      relativePath: "acp-remote-beta13-git-preview",
      root: "/home/user/Projects/acp-remote-beta13-git-preview",
      kind: "worktree",
      repoRoot: "/home/user/Projects/acp-remote-beta13-git-preview",
      mainRepoRoot: "/home/user/Projects/acp-remote",
    },
  ];
  const demoExtensionPatch = [
    "diff --git a/src/market.ts b/src/market.ts",
    "index 3a1b2c3..4d5e6f7 100644",
    "--- a/src/market.ts",
    "+++ b/src/market.ts",
    "@@ -1,3 +1,4 @@",
    ' export const MARKET_SOURCE = "community";',
    "+export const MARKET_BADGE = true;",
    ' export const MARKET_CACHE = "local";',
    "diff --git a/README.md b/README.md",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1,2 +1,2 @@",
    " # acp-remote-extensions",
    "-Old badge docs",
    "+Source badges are shown in the market list",
    "",
  ].join("\n");
  const demoWorkspacePatch = [
    "diff --git a/src/components/PreviewSidebar.tsx b/src/components/PreviewSidebar.tsx",
    "index 5a6b7c8..9d0e1f2 100644",
    "--- a/src/components/PreviewSidebar.tsx",
    "+++ b/src/components/PreviewSidebar.tsx",
    "@@ -72,3 +72,4 @@",
    ' const GIT_PAGE_SIZE = 50;',
    "+const GIT_LOCATIONS_PAGE = 32;",
    ' type GitTabTarget =',
    "",
  ].join("\n");
  const demoExtensionCommits: GitCommit[] = [
    {
      hash: "eeeeeee111111111111111111111111111111111",
      shortHash: "eee1111",
      parents: ["eeeeeee000000000000000000000000000000000"],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2027-01-02T09:15:00+08:00",
      refs: [{ name: "feature/market-badge", type: "branch", current: true }],
      subject: "Show plugin market source badges",
      body: "Marks official and community entries in the extension market.",
    },
    {
      hash: "eeeeeee000000000000000000000000000000000",
      shortHash: "eee0000",
      parents: [],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2027-01-01T14:40:00+08:00",
      refs: [{ name: "origin/feature/market-badge", type: "remote" }],
      subject: "Unblock market during Harness installs",
      body: "",
    },
  ];
  const demoExtensionStatus: GitStatus = {
    branch: "feature/market-badge",
    detached: false,
    head: demoExtensionCommits[0].hash,
    upstream: "origin/feature/market-badge",
    ahead: 1,
    behind: 0,
    dirty: true,
    shallow: false,
    changes: [
      { path: "src/market.ts", indexStatus: "M", worktreeStatus: ".", untracked: false, conflicted: false },
      { path: "README.md", indexStatus: ".", worktreeStatus: "M", untracked: false, conflicted: false },
    ],
  };
  const demoExtensionRefs: GitRefOption[] = [
    { name: "feature/market-badge", fullName: "refs/heads/feature/market-badge", type: "branch", current: true },
    { name: "origin/feature/market-badge", fullName: "refs/remotes/origin/feature/market-badge", type: "remote" },
  ];
  const demoWorktreeCommits: GitCommit[] = [
    {
      hash: "fffffff333333333333333333333333333333333",
      shortHash: "fff3333",
      parents: ["fffffff222222222222222222222222222222222"],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2027-01-03T11:20:00+08:00",
      refs: [{ name: "feat/beta13-git-workspace-preview", type: "branch", current: true }],
      subject: "Add multi-repository Git workspace preview",
      body: "",
    },
    {
      hash: "fffffff222222222222222222222222222222222",
      shortHash: "fff2222",
      parents: [],
      author: { name: "Demo Author", email: "demo@example.com" },
      date: "2027-01-02T10:00:00+08:00",
      refs: [{ name: "origin/master", type: "remote" }],
      subject: "Refresh preview surfaces and breadcrumb",
      body: "",
    },
  ];
  const demoWorktreeStatus: GitStatus = {
    branch: "feat/beta13-git-workspace-preview",
    detached: false,
    head: demoWorktreeCommits[0].hash,
    upstream: "origin/master",
    ahead: 1,
    behind: 0,
    dirty: false,
    shallow: false,
    changes: [],
  };
  const demoWorktreeRefs: GitRefOption[] = [
    { name: "feat/beta13-git-workspace-preview", fullName: "refs/heads/feat/beta13-git-workspace-preview", type: "branch", current: true },
    { name: "origin/master", fullName: "refs/remotes/origin/master", type: "remote" },
  ];
  const demoCommitDetailsFor = (
    commits: GitCommit[],
    filesByHash: Record<string, { path: string; status: string }[]>,
    patch: string,
  ): Record<string, Omit<GitCommitDetail, keyof GitCommit>> =>
    Object.fromEntries(
      commits.map((commit) => {
        const files = filesByHash[commit.hash] || [];
        return [
          commit.hash,
          {
            files,
            fileCount: files.length,
            filesTruncated: false,
            patch,
            patchTruncated: false,
          },
        ];
      }),
    );
  const demoExtensionDetails = demoCommitDetailsFor(
    demoExtensionCommits,
    {
      "eeeeeee111111111111111111111111111111111": [
        { path: "src/market.ts", status: "M" },
        { path: "README.md", status: "M" },
      ],
    },
    demoExtensionPatch,
  );
  const demoWorktreeDetails = demoCommitDetailsFor(
    demoWorktreeCommits,
    {
      "fffffff333333333333333333333333333333333": [
        { path: "src/components/PreviewSidebar.tsx", status: "M" },
      ],
    },
    demoWorkspacePatch,
  );
  const demoGitDiffFor = (request: GitDiffRequest, text: string): GitDiff => ({
    scope: request.scope,
    path: request.path,
    ...(request.oldPath ? { oldPath: request.oldPath } : {}),
    ...(request.hash ? { hash: request.hash } : {}),
    text,
    truncated: false,
    binary: false,
  });
  const demoGitLocationData: Record<
    string,
    {
      status: GitStatus;
      refs: GitRefOption[];
      commits: GitCommit[];
      commitDetails: Record<string, Omit<GitCommitDetail, keyof GitCommit>>;
      refHashes: Record<string, string[]>;
      patch: string;
    }
  > = {
    ".": {
      status: demoGitStatus,
      refs: demoGitRefs,
      commits: demoGitCommits,
      commitDetails: demoGitCommitDetails,
      refHashes: {
        "refs/heads/feature/git-graph": [
          "4444444444444444444444444444444444444444",
          "2222222222222222222222222222222222222222",
          "1111111111111111111111111111111111111111",
        ],
        "refs/tags/v0.1.0-beta.12": [
          "2222222222222222222222222222222222222222",
          "1111111111111111111111111111111111111111",
        ],
      },
      patch: demoGitPatch,
    },
    "acp-remote-extensions": {
      status: demoExtensionStatus,
      refs: demoExtensionRefs,
      commits: demoExtensionCommits,
      commitDetails: demoExtensionDetails,
      refHashes: {},
      patch: demoExtensionPatch,
    },
    "acp-remote-beta13-git-preview": {
      status: demoWorktreeStatus,
      refs: demoWorktreeRefs,
      commits: demoWorktreeCommits,
      commitDetails: demoWorktreeDetails,
      refHashes: {
        "refs/remotes/origin/master": ["fffffff222222222222222222222222222222222"],
      },
      patch: demoWorkspacePatch,
    },
  };
  const resolveDemoGitLocation = (locationId?: string) =>
    (locationId && demoGitLocationData[locationId]) || demoGitLocationData["."];
  const demoGitTurnDiffs: Record<string, GitTurnDiff> = {
    "demo-turn-1": {
      turnId: "demo-turn-1",
      files: [
        { path: "src/git.ts", status: "M" },
        { path: "src/components/GitPanel.tsx", status: "A" },
        { path: "src/market.ts", status: "M" },
        { path: "README.md", status: "M" },
      ],
      fileCount: 4,
      filesTruncated: false,
      additions: 2,
      deletions: 1,
      patch: `${demoGitPatch}${demoExtensionPatch}`,
      patchTruncated: false,
      locations: [
        {
          locationId: ".",
          name: "acp-remote",
          relativePath: "",
          kind: "repo",
          files: [
            { path: "src/git.ts", status: "M" },
            { path: "src/components/GitPanel.tsx", status: "A" },
          ],
          fileCount: 2,
          filesTruncated: false,
          additions: 1,
          deletions: 0,
          patch: demoGitPatch,
          patchTruncated: false,
        },
        {
          locationId: "acp-remote-extensions",
          name: "acp-remote-extensions",
          relativePath: "acp-remote-extensions",
          kind: "repo",
          files: [
            { path: "src/market.ts", status: "M" },
            { path: "README.md", status: "M" },
          ],
          fileCount: 2,
          filesTruncated: false,
          additions: 1,
          deletions: 1,
          patch: demoExtensionPatch,
          patchTruncated: false,
        },
      ],
    },
  };
  const demoCommitsForRef = (locationId?: string, ref?: string) => {
    const data = resolveDemoGitLocation(locationId);
    if (!ref) return data.commits;
    const hashes = data.refHashes[ref];
    if (!hashes) return data.commits;
    const allowed = new Set(hashes);
    return data.commits.filter((commit) => allowed.has(commit.hash));
  };
  let latestDemoVersion = "0.1.0-beta.5";
  let updateState: UpdateState = {
    currentVersion: "0.1.0-beta.1",
    platform: "linux",
    supported: true,
    disabled: false,
    reason: null,
    status: "idle",
    availableVersion: null,
    releaseDate: null,
    percent: null,
    transferred: null,
    total: null,
    bytesPerSecond: null,
    error: null,
    lastCheckedAt: null,
  };
  const updateListeners = new Set<(state: UpdateState) => void>();
  const emitUpdate = () => {
    for (const listener of updateListeners) listener({ ...updateState });
  };
  const patchUpdate = (changes: Partial<UpdateState>) => {
    updateState = { ...updateState, ...changes };
    emitUpdate();
  };
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const reply = (): Promise<ActionResult> => Promise.resolve({ ok: true });
  const demoUnavailable = (): Promise<ActionResult> =>
    Promise.resolve({ ok: false, error: t("Demo mode: no real nearby computer is connected") });
  return {
    platform: "linux",
    getState: async () => snapshot,
    setLocale: async (locale) => ({ ok: true, locale }),
    windowControl: async () => ({ ok: true }),
    getWindowState: async () => ({
      ok: true,
      maximized: false,
      fullscreen: false,
      focused: true,
    }),
    onWindowState: () => () => {},
    getDrafts: async () => {
      try {
        const raw = localStorage.getItem("acp-remote-drafts");
        const parsed: unknown = raw ? JSON.parse(raw) : {};
        const drafts: Record<string, string> = {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value === "string" && value.length > 0) drafts[key] = value;
          }
        }
        return { ok: true, drafts };
      } catch {
        return { ok: true, drafts: {} };
      }
    },
    saveDraft: reply,
    getSystemFonts: async () => ({
      ok: true,
      fonts: [
        "Arial",
        "DejaVu Sans",
        "Georgia",
        "Microsoft YaHei",
        "Noto Sans CJK SC",
        "Noto Serif CJK SC",
        "PingFang SC",
        "Source Han Sans SC",
      ],
    }),
    getConversationMessages: async (conversationId, options) => {
      const conv =
        snapshot.conversations.find((item) => item.id === conversationId) ||
        snapshot.sharedConversations.find((item) => item.id === conversationId);
      if (!conv) return { ok: false, error: t("Conversation not found") };
      const all = conv.messages;
      const limit = options?.limit;
      const end = limit === undefined ? all.length : Math.min(options?.before ?? all.length, all.length);
      const start = limit === undefined ? 0 : Math.max(0, end - limit);
      const messages = all.slice(start, end);
      const hasMore = start > 0;
      return {
        ok: true,
        messages,
        revision: 0,
        totalCount: all.length,
        startIndex: start,
        hasMore,
        nextCursor: hasMore ? start : null,
      };
    },
    pickDirectory: async () => "/home/user/Projects/acp-remote",
    pickFile: async () => "/home/user/Projects/acp-remote/README.md",
    openExternal: async () => ({ ok: true }),
    writeClipboard: async () => ({ ok: true }),
    getUpdateState: async () => ({ ...updateState }),
    checkForUpdates: async () => {
      if (updateState.status === "downloading") return { ok: false, error: t("An update is downloading. Please wait.") };
      if (updateState.status === "downloaded") {
        return { ok: false, error: t("The update has been downloaded. Restart the app to finish installing.") };
      }
      patchUpdate({
        status: "checking",
        availableVersion: null,
        percent: null,
        transferred: null,
        total: null,
        bytesPerSecond: null,
        error: null,
      });
      await wait(450);
      patchUpdate({
        status: "available",
        availableVersion: latestDemoVersion,
        releaseDate: new Date().toISOString(),
        lastCheckedAt: new Date().toISOString(),
      });
      return { ok: true };
    },
    downloadUpdate: async () => {
      if (updateState.status !== "available") return { ok: false, error: t("There is no update available to download.") };
      const total = 127065991;
      patchUpdate({ status: "downloading", error: null, percent: 0, transferred: 0, total, bytesPerSecond: null });
      for (const percent of [8, 27, 54, 78, 100]) {
        await wait(280);
        patchUpdate({
          percent,
          transferred: Math.round((total * percent) / 100),
          bytesPerSecond: 2_400_000,
        });
      }
      patchUpdate({ status: "downloaded", percent: 100, transferred: total, bytesPerSecond: null });
      return { ok: true };
    },
    installUpdate: async () => {
      if (updateState.status !== "downloaded") {
        return { ok: false, error: t("The update has not finished downloading and cannot be installed.") };
      }
      const nextVersion = updateState.availableVersion;
      patchUpdate({ status: "installing", error: null });
      await wait(600);
      patchUpdate({
        currentVersion: nextVersion ?? updateState.currentVersion,
        status: "not-available",
        availableVersion: null,
        releaseDate: null,
        percent: null,
        transferred: null,
        total: null,
        bytesPerSecond: null,
      });
      latestDemoVersion = "0.1.0-beta.5";
      return { ok: true };
    },
    connect: async () => {
      snapshot = { ...snapshot };
      emit();
      return { ok: true };
    },
    disconnect: reply,
    refreshHarnesses: reply,
    rememberHostProfile: async (profileId) => {
      snapshot = { ...snapshot, lastHostProfileId: profileId };
      emit();
      return { ok: true };
    },
    switchConversationHost: demoUnavailable,
    connectSession: demoUnavailable,
    refreshConversationOptions: demoUnavailable,
    createConversation: async () => {
      return { ok: false, error: t("Demo mode: this is a static UI preview with no real server connection") };
    },
    configureNewConversation: async (options, selections, change) => {
      const sample = snapshot.conversations.find((conv) => conv.harnessId === options.harnessId);
      const selected = new Map([...selections, ...(change ? [change] : [])].map(({ id, currentValue }) => [id, currentValue]));
      return {
        ok: true,
        configOptions: (sample?.configOptions ?? []).map((option) =>
          selected.has(option.id) ? { ...option, currentValue: selected.get(option.id)! } : option),
      };
    },
    sendPrompt: async () => ({ ok: false, error: t("Demo mode: not connected to a real server") }),
    cancelTurn: reply,
    replyPermission: reply,
    replyQuestion: reply,
    setOption: reply,
    markConversationRead: async (conversationId) => {
      snapshot = {
        ...snapshot,
        conversations: snapshot.conversations.map((conv) =>
          conv.id === conversationId ? { ...conv, unread: false } : conv,
        ),
        sharedConversations: snapshot.sharedConversations.map((conv) =>
          conv.id === conversationId ? { ...conv, unread: false } : conv,
        ),
      };
      emit();
      return { ok: true };
    },
    setConversationPinned: async (conversationId, pinned) => {
      snapshot = {
        ...snapshot,
        conversations: snapshot.conversations.map((conv) =>
          conv.id === conversationId ? { ...conv, pinned } : conv,
        ),
        sharedConversations: snapshot.sharedConversations.map((conv) =>
          conv.id === conversationId ? { ...conv, pinned } : conv,
        ),
      };
      emit();
      return { ok: true };
    },
    setConversationTags: async (conversationId, tagIds) => {
      if (!snapshot.conversations.some((conv) => conv.id === conversationId)) {
        return { ok: false, error: t("Conversation not found") };
      }
      snapshot = {
        ...snapshot,
        conversations: snapshot.conversations.map((conv) =>
          conv.id === conversationId ? { ...conv, tagIds: [...new Set(tagIds)] } : conv,
        ),
      };
      emit();
      return { ok: true };
    },
    setConversationArchived: async (conversationId, archived) => {
      if (!snapshot.conversations.some((conv) => conv.id === conversationId)) {
        return { ok: false, error: t("Conversation not found") };
      }
      snapshot = {
        ...snapshot,
        conversations: snapshot.conversations.map((conv) =>
          conv.id === conversationId ? { ...conv, archivedAt: archived ? new Date().toISOString() : null, pinned: archived ? false : conv.pinned } : conv,
        ),
      };
      emit();
      return { ok: true };
    },
    createConversationTag: async (name, color) => {
      const normalized = name.trim();
      if (!normalized) return { ok: false, error: t("Tag name cannot be empty") };
      const tag = { id: `demo-tag-${Date.now().toString(36)}`, name: normalized, color: color || "#7c8cf8", createdAt: new Date().toISOString() };
      snapshot = { ...snapshot, tags: [...snapshot.tags, tag] };
      emit();
      return { ok: true, tag };
    },
    updateConversationTag: async (tagId, patch) => {
      snapshot = { ...snapshot, tags: snapshot.tags.map((tag) => tag.id === tagId ? { ...tag, ...patch } : tag) };
      emit();
      return { ok: true };
    },
    deleteConversationTag: async (tagId) => {
      snapshot = {
        ...snapshot,
        tags: snapshot.tags.filter((tag) => tag.id !== tagId),
        conversations: snapshot.conversations.map((conv) => ({ ...conv, tagIds: (conv.tagIds || []).filter((id) => id !== tagId) })),
      };
      emit();
      return { ok: true };
    },
    continueConversation: async (conversationId, _text) => {
      const conv =
        snapshot.conversations.find((item) => item.id === conversationId) ||
        snapshot.sharedConversations.find((item) => item.id === conversationId);
      if (!conv) return { ok: false, error: t("Conversation not found") };
      snapshot = {
        ...snapshot,
        conversations: snapshot.conversations.map((item) =>
          item.id === conversationId
            ? { ...item, status: "idle", statusText: null, error: null, interrupted: false }
            : item,
        ),
        sharedConversations: snapshot.sharedConversations.map((item) =>
          item.id === conversationId
            ? { ...item, status: "idle", statusText: null, error: null, interrupted: false }
            : item,
        ),
      };
      emit();
      return { ok: true };
    },
    deleteConversation: reply,
    renameConversation: async (conversationId, title) => {
      const next = title.trim();
      if (!next) return { ok: false, error: t("Conversation title cannot be empty") };
      if (!snapshot.conversations.some((conv) => conv.id === conversationId)) {
        return { ok: false, error: t("Shared conversations are managed by the other computer and cannot be renamed here") };
      }
      snapshot = {
        ...snapshot,
        conversations: snapshot.conversations.map((conv) =>
          conv.id === conversationId ? { ...conv, title: next } : conv,
        ),
      };
      emit();
      return { ok: true };
    },
    forkConversation: async (conversationId, messageId) => {
      const source = snapshot.conversations.find((conv) => conv.id === conversationId);
      if (!source) return { ok: false, error: t("Conversation not found") };
      const messages = Array.isArray(source.messages) ? source.messages : [];
      const anchor = messages.findIndex((message) => message.id === messageId);
      if (anchor < 0) return { ok: false, error: t("The selected turn was not found") };
      let end = messages.length;
      for (let index = anchor + 1; index < messages.length; index += 1) {
        if (messages[index].role === "user") {
          end = index;
          break;
        }
      }
      const id = `demo-fork-${Date.now().toString(36)}`;
      const at = new Date().toISOString();
      const fork = {
        ...source,
        id,
        title: t("{title} (fork)", { title: source.title }).slice(0, 120),
        createdAt: at,
        updatedAt: at,
        nativeSessionId: null,
        nativeSessions: {},
        usage: null,
        interrupted: false,
        error: null,
        status: "idle" as const,
        statusText: null,
        messages: JSON.parse(JSON.stringify(messages.slice(0, end))),
      };
      snapshot = { ...snapshot, conversations: [fork, ...snapshot.conversations] };
      emit();
      return { ok: true, id };
    },
    listWorkspaceFiles: async (_conversationId, path = "") => {
      const normalized = String(path || "")
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");
      return { ok: true, path: normalized, entries: demoWorkspaceEntries(normalized) };
    },
    listDraftWorkspaceFiles: async (_scope, path = "") => {
      const normalized = String(path || "")
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");
      return { ok: true, path: normalized, entries: demoWorkspaceEntries(normalized) };
    },
    readWorkspaceFile: async (_conversationId, path) => {
      const normalized = String(path || "").replace(/\\/g, "/");
      const file = demoWorkspaceFiles[normalized];
      if (!file) return { ok: false, error: t("File not found") };
      const name = normalized.split("/").pop() || normalized;
      if (file.kind === "text") {
        return {
          ok: true,
          file: {
            kind: "text",
            name,
            path: normalized,
            size: new TextEncoder().encode(file.text).length,
            text: file.text,
          },
        };
      }
      if (file.kind === "pdf") {
        return {
          ok: true,
          file: {
            kind: "pdf",
            name,
            path: normalized,
            size: Math.floor((file.base64.length * 3) / 4),
            mimeType: "application/pdf",
            base64: file.base64,
          },
        };
      }
      if (file.kind === "image") {
        return {
          ok: true,
          file: {
            kind: "image",
            name,
            path: normalized,
            size: Math.floor((file.base64.length * 3) / 4),
            mimeType: file.mimeType,
            base64: file.base64,
          },
        };
      }
      return { ok: true, file: { kind: "binary", name, path: normalized, size: file.size } };
    },
    revealWorkspaceFile: async () => ({ ok: true }),
    getWorkspaceGitLocations: async () => ({
      ok: true,
      locations: demoGitLocations,
      truncated: false,
    }),
    getWorkspaceGitStatus: async (_conversationId, options = {}) => ({
      ok: true,
      status: resolveDemoGitLocation(options?.locationId).status,
    }),
    getWorkspaceGitLog: async (_conversationId, options = {}) => {
      const rawSkip = options?.skip;
      const skip =
        typeof rawSkip === "number" && Number.isInteger(rawSkip) ? Math.max(0, rawSkip) : 0;
      const rawLimit = options?.limit;
      const limitValue =
        typeof rawLimit === "number" && Number.isInteger(rawLimit) ? rawLimit : 50;
      const limit = Math.min(100, Math.max(1, limitValue));
      const source = demoCommitsForRef(options?.locationId, options?.ref);
      const commits = source.slice(skip, skip + limit);
      const nextSkip = skip + commits.length;
      return {
        ok: true,
        commits,
        hasMore: nextSkip < source.length,
        nextSkip,
      };
    },
    getWorkspaceGitRefs: async (_conversationId, options = {}) => ({
      ok: true,
      refs: resolveDemoGitLocation(options?.locationId).refs,
    }),
    getWorkspaceGitCommit: async (_conversationId, hash, options = {}) => {
      const data = resolveDemoGitLocation(options?.locationId);
      const commit = data.commits.find((item) => item.hash === hash || item.shortHash === hash);
      if (!commit) return { ok: false, error: t("Commit not found") };
      return {
        ok: true,
        commit: { ...commit, ...data.commitDetails[commit.hash] },
      };
    },
    getWorkspaceGitDiff: async (_conversationId, request, options = {}) => ({
      ok: true,
      diff: demoGitDiffFor(request, resolveDemoGitLocation(options?.locationId).patch),
    }),
    getWorkspaceGitTurnDiff: async (_conversationId, turnId) => {
      const diff = demoGitTurnDiffs[turnId];
      if (!diff) return { ok: false, error: t("This turn's changes are no longer available") };
      return { ok: true, diff };
    },
    readMessageAttachment: async () => ({ ok: false, error: t("Attachment not found") }),
    scanPeers: async () => {
      emit();
      return { ok: true };
    },
    beginPeerPair: async () => ({ ok: false, error: t("Demo mode: pairing nearby computers is unavailable") }),
    confirmPeerPair: async () => ({ ok: false, error: t("Demo mode: pairing nearby computers is unavailable") }),
    approvePeerPairing: demoUnavailable,
    rejectPeerPairing: demoUnavailable,
    connectPeer: demoUnavailable,
    disconnectPeer: demoUnavailable,
    disconnectIncomingPeer: demoUnavailable,
    reconnectIncomingPeer: demoUnavailable,
    unpairPeer: demoUnavailable,
    setPeerApprove: async (peerId, approve) => {
      snapshot = {
        ...snapshot,
        peers: snapshot.peers.map((peer) =>
          peer.id === peerId
            ? {
                ...peer,
                incoming: { ...peer.incoming, approve },
                ...(peer.incoming.online
                  ? { outgoing: { ...peer.outgoing, approve } }
                  : {}),
              }
            : peer,
        ),
      };
      emit();
      return { ok: true };
    },
    setPeerSettings: async (patch) => {
      snapshot = { ...snapshot, peerSettings: { ...snapshot.peerSettings, ...patch } };
      emit();
      return { ok: true };
    },
    setNetworkProxy: async (settings) => {
      snapshot = { ...snapshot, networkProxy: { ...settings } };
      emit();
      return { ok: true, networkProxy: { ...settings } };
    },
    setPluginEnabled: async (pluginId, enabled) => {
      snapshot = {
        ...snapshot,
        plugins: (snapshot.plugins || []).map((plugin) =>
          plugin.id === pluginId
            ? { ...plugin, enabled, status: enabled ? "active" : "disabled", error: null }
            : plugin,
        ),
      };
      emit();
      return { ok: true };
    },
    reloadPlugins: async () => ({ ok: true }),
    preparePluginDevelopment: async () => ({
      ok: false,
      error: t("Demo mode: plugin development is unavailable"),
    }),
    importLocalPlugin: async () => ({ ok: false, error: t("Demo mode: plugin installation is unavailable") }),
    setPluginWatch: async () => ({ ok: false }),
    detachLocalPlugin: async () => ({ ok: false }),
    removePlugin: async () => ({ ok: false, error: t("Demo mode: plugin removal is unavailable") }),
    getPluginLogs: async () => ({ ok: true, logs: [] }),
    renderPluginPanel: async (_pluginId, panelId) => {
      if (panelId === "api-keys") {
        const keysView: PluginPanelView = {
          title: t("API keys"),
          description: t("Demo mode: this is the API key management page; no real gateway is contacted."),
          sections: [
            {
              type: "form",
              id: "create-key",
              title: t("Create API key"),
              hint: t("Leave the key blank to generate one automatically. Separate channel and model group IDs with commas; leave them blank for no limit."),
              submitLabel: t("Create key"),
              fields: [
                {
                  name: "api_key",
                  label: t("API key (optional)"),
                  type: "text",
                  placeholder: t("Leave blank to generate"),
                },
                { name: "channels", label: t("Channel IDs (optional)"), type: "text", placeholder: t("e.g. 1, 2") },
                {
                  name: "model_groups",
                  label: t("Model group IDs (optional)"),
                  type: "text",
                  placeholder: t("e.g. 3, 4"),
                },
              ],
            },
            {
              type: "list",
              title: t("Existing keys (1)"),
              hint: t("Demo data; in the real app, click a key to view, reveal, edit, or delete it."),
              items: [
                {
                  id: "101",
                  title: "sk-te…mnop",
                  subtitle: t("#101 · Channels 1, 2 · Model group 3 · Created 12/20 16:00"),
                  meta: t("Manage"),
                },
              ],
            },
            {
              type: "notice",
              tone: "info",
              text: t("Demo mode: sign in to Quota Commons in the real app to manage API keys."),
            },
          ],
        };
        return { ok: true, view: keysView };
      }
      const view: PluginPanelView = {
        title: t("Quota Commons"),
        description: t("Demo mode: shows sample quota data; no real gateway is queried."),
        actions: [{ id: "api-keys", label: t("Manage API keys"), openPanel: "api-keys" }],
        controls: [
          {
            id: "range",
            value: "today",
            options: [
              { value: "today", label: t("Today") },
              { value: "7d", label: t("Last 7 days") },
              { value: "30d", label: t("Last 30 days") },
            ],
          },
        ],
        sections: [
          {
            type: "metrics",
            title: t("Global usage (this period)"),
            items: [
              { label: t("Total cost"), value: "¥123.45" },
              { label: t("Requests"), value: "678" },
              { label: t("Total Tokens"), value: "9,000" },
              { label: t("Active members"), value: "2" },
            ],
          },
          {
            type: "metrics",
            title: t("My usage"),
            items: [
              { label: t("My cost"), value: "¥12.34" },
              { label: t("My requests"), value: "68" },
              { label: t("My Tokens"), value: "900" },
              { label: t("My quota equivalent"), value: "¥10.00" },
              { label: t("My share of cost"), value: "10%" },
              { label: t("My share of quota"), value: "15%" },
            ],
          },
          {
            type: "donut",
            title: t("My share of quota equivalent"),
            hint: t("Estimated from the unified quota equivalent: my share of site-wide usage this period"),
            center: { value: "15%", label: t("My quota equivalent") },
            items: [
              { label: t("Me"), value: 10, display: "¥10.00", tone: "info" },
              { label: t("Other members"), value: 56.67, display: "¥56.67", tone: "violet" },
            ],
          },
          {
            type: "gauges",
            title: t("Personal limits · remaining"),
            hint: t("The colored ring shows the remaining quota; the gray part is used. The caption gives the amount and release time."),
            items: [
              {
                label: t("DeepSeek · 5-hour rolling"),
                ratio: 0.72,
                caption: t("Used ¥1.40 (28%) · Remaining ¥3.60 / Limit ¥5.00 · Releases 12/26 22:00"),
                tone: "ok",
              },
              {
                label: t("DeepSeek · 24-hour rolling"),
                ratio: 0.25,
                caption: t("Used ¥7.50 (75%) · Remaining ¥2.50 / Limit ¥10.00 · Releases 12/27 09:00"),
                tone: "warn",
              },
              {
                label: t("Codex · 7-day rolling"),
                ratio: 0.08,
                caption: t("Used ¥18.40 (92%) · Remaining ¥1.60 / Limit ¥20.00"),
                tone: "danger",
              },
            ],
          },
          {
            type: "gauges",
            title: t("Subscription quota · remaining"),
            hint: t("The colored ring shows the average remaining quota across accounts; the gray part is used. Uses the most recent snapshot."),
            items: [
              {
                label: t("Kimi · 5-hour window"),
                ratio: 0.64,
                caption: t("3 accounts · Resets 12/26 23:00"),
                tone: "ok",
              },
            ],
          },
          {
            type: "bars",
            title: t("Usage share by channel"),
            items: [
              {
                label: t("DeepSeek · My share of cost"),
                ratio: 0.12,
                caption: t("Me ¥8.20 / Channel ¥68.30"),
              },
              {
                label: t("Kimi · My share of cost"),
                ratio: 0.35,
                caption: t("Me ¥4.14 / Channel ¥11.83"),
              },
            ],
          },
          {
            type: "rows",
            title: t("API balance"),
            items: [
              { label: t("DeepSeek · API balance"), value: "¥42.00" },
              { label: t("Kimi · API balance"), value: "¥15.80", hint: t("Pending update") },
            ],
          },
          {
            type: "donut",
            title: t("Cost by model"),
            hint: t("Share of cost by model in the reporting period"),
            center: { value: "58.6%", label: t("Top model share") },
            items: [
              { label: "DeepSeek / deepseek-chat", value: 7.23, display: "¥7.23", tone: "info" },
              { label: "Anthropic / claude-sonnet", value: 3.11, display: "¥3.11", tone: "violet" },
              { label: t("Other models"), value: 2.0, display: "¥2.00", tone: "neutral" },
            ],
          },
          {
            type: "table",
            title: t("Model usage"),
            columns: [
              { key: "name", label: t("Model") },
              { key: "cost", label: t("Cost") },
              { key: "requests", label: t("Requests") },
              { key: "tokens", label: "Tokens" },
            ],
            rows: [
              { name: "DeepSeek / deepseek-chat", cost: "¥7.23", requests: "31", tokens: "5,200" },
              { name: "Anthropic / claude-sonnet", cost: "¥3.11", requests: "12", tokens: "1,900" },
              { name: t("Other models"), cost: "¥2.00", requests: "25", tokens: "1,900" },
            ],
          },
          { type: "notice", tone: "info", text: t("Demo mode: sign in to Quota Commons in the real app to see live quota.") },
        ],
      };
      return { ok: true, view };
    },
    pluginPanelAction: async () => ({ ok: true }),
    renderPluginConversationForm: async () => ({
      ok: true,
      view: {
        notices: [{ tone: "info", text: t("Demo mode: New Conversation forms are unavailable.") }],
      },
    }),
    pluginConversationFormAction: async () => ({
      ok: false,
      error: t("Demo mode: New Conversation forms are unavailable"),
    }),
    renderPluginSettings: async (pluginId, settingsId) => {
      if (pluginId === "official.quota-commons" && settingsId === "credentials") {
        const view: PluginPanelView = {
          title: t("Quota Commons settings"),
          description: t("Configure your Quota Commons sign-in credentials. Demo mode does not contact a real gateway."),
          sections: [
            {
              type: "form",
              id: "credentials",
              title: t("Sign-in credentials"),
              hint: t("The password is stored in the local plugin secret store and is never written to conversations, config, or logs."),
              submitLabel: t("Save and sign in"),
              fields: [
                {
                  name: "baseUrl",
                  label: t("Service URL"),
                  type: "text",
                  value: "https://gateway.hi55555.cn",
                  required: true,
                },
                { name: "username", label: t("Login name"), type: "text", value: "", required: true },
                {
                  name: "password",
                  label: t("Password"),
                  type: "password",
                  placeholder: t("Saved (leave blank to keep)"),
                },
              ],
            },
          ],
        };
        return { ok: true, view };
      }
      return {
        ok: true,
        view: {
          title: t("Plugin settings"),
          sections: [{ type: "notice", tone: "info", text: t("This plugin has no configurable settings.") }],
        },
      };
    },
    pluginSettingsAction: async () => ({ ok: true }),
    renderPluginSidebar: async (pluginId, sidebarId, input) => {
      if (pluginId === "official.quota-commons" && sidebarId === "quota") {
        const context = input?.context as PluginSidebarContext | undefined;
        const harness = context?.selectedHarness;
        const harnessText = harness
          ? [harness.id, harness.kind, harness.label].join(" ").toLowerCase()
          : "";
        const metrics = [{ label: t("Total cost"), value: "¥12.34" }];
        if (/deepseek|dsh/.test(harnessText)) {
          metrics.push({ label: t("API balance"), value: "¥42.00" });
        }
        const bars = /deepseek|dsh/.test(harnessText)
          ? [
              { label: t("5-hour quota"), ratio: 0.72 },
              { label: t("Weekly quota"), ratio: 0.8 },
            ]
          : /codex/.test(harnessText)
            ? [
                { label: t("5-hour quota"), ratio: 0.22 },
                { label: t("Weekly quota"), ratio: 0.34 },
              ]
            : /kimi/.test(harnessText)
              ? [
                  { label: t("5-hour quota"), ratio: 0.64 },
                  { label: t("Weekly quota"), ratio: 0.83 },
                ]
              : [];
        return {
          ok: true,
          view: {
            title: t("Quota Commons"),
            metrics,
            bars,
            headerActions: [
              { id: "details", label: t("Details"), icon: "info", openPanel: "quota" },
            ],
          },
        };
      }
      return {
        ok: true,
        view: {
          title: t("Sidebar plugin"),
          subtitle: t("Demo mode"),
          action: { id: "login", label: t("Please sign in"), openPanel: "quota" },
        },
      };
    },
    pluginSidebarAction: async () => ({ ok: true }),
    renderPluginPet: async (pluginId, petId) => {
      if (pluginId === "official.desktop-pet" && petId === "mochi") {
        return {
          ok: true,
          view: {
            title: t("Mochi"),
            emoji: "🐱",
            speech:
              demoPetPats > 0
                ? t("Purr… {count} pats so far. Drag me anywhere!", { count: demoPetPats })
                : t("Hi! I'm a demo desktop pet. Pat me or drag me around."),
            accent: "#e7935b",
            actions: [{ id: "pat", label: t("Pat") }],
          },
        };
      }
      return { ok: true, view: { title: t("Desktop pet"), emoji: "🐾" } };
    },
    pluginPetAction: async (pluginId, petId) => {
      if (pluginId === "official.desktop-pet" && petId === "mochi") demoPetPats += 1;
      return { ok: true };
    },
    renderPluginConnections: async () => ({ ok: true, view: { items: [] } }),
    pluginConnectionAction: async () => ({ ok: true }),
    listPluginMarket: async () => {
      const plugins: PluginMarketEntry[] = [
        {
          id: "official.quota-commons",
          name: t("Quota Commons"),
          version: "0.1.0",
          description: t("Connect to Quota Commons (the gateway) to view your account balance, personal limits, and usage overview."),
          apiVersion: 1,
          permissions: ["network"],
          publisher: { id: "acp-remote", name: "ACP Remote", url: null },
          homepage: null,
          license: "MIT",
          changelog: null,
          publishedAt: null,
          installed: true,
          installedVersion: "0.1.0",
          enabled: true,
          installedStatus: "active",
          updateAvailable: false,
          compatible: true,
          incompatibleReason: null,
        },
      ];
      return {
        ok: true,
        marketUrl: "https://extension.hi55555.cn/index.json",
        updatedAt: null,
        warnings: [],
        plugins,
      };
    },
    installPluginFromMarket: async () => ({ ok: false, error: t("Demo mode: plugin installation is unavailable") }),
    updatePluginFromMarket: async () => ({ ok: false, error: t("Demo mode: plugin updates are unavailable") }),
    updatePluginsFromMarket: async () => ({ ok: false, error: t("Demo mode: plugin updates are unavailable") }),
    retryHarnessInstall: async () => ({ ok: false, error: t("Demo mode: plugin installation is unavailable") }),
    dismissPluginOperation: async () => ({ ok: true }),
    sharedContribution: async () => ({ ok: false, error: t("Operation failed") }),
    configureSharedConversation: async () => ({ ok: true, configOptions: [] }),
    createSharedConversation: async () => ({ ok: false, error: t("Demo mode: shared conversations cannot be created") }),
    onState: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    onUpdateState: (callback) => {
      updateListeners.add(callback);
      return () => updateListeners.delete(callback);
    },
    onConversationMessage: () => () => {},
  };
}
