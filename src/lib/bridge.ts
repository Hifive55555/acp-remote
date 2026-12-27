import type {
  ActionResult,
  AppSnapshot,
  ConversationMessageEvent,
  ConversationMessagesOptions,
  ConversationMessagesResult,
  CreateConversationOptions,
  DraftsResult,
  QuestionReplyAction,
  PeerSettings,
  PluginMarketEntry,
  PluginPanelView,
  PluginSidebarView,
  ServerProfile,
  SystemFontsResult,
  UpdateState,
  WorkspaceEntry,
  WorkspaceListResult,
  WorkspaceReadResult,
} from "./types";
import { EMPTY_PEER_SETTINGS } from "./types";
import { t } from "./i18n";

export type AcpRemoteBridge = {
  platform: string;
  /** System display languages in preference order (from Electron). */
  getState(): Promise<AppSnapshot>;
  getDrafts(): Promise<DraftsResult>;
  saveDraft(conversationId: string, shared: boolean, text: string): Promise<ActionResult>;
  getSystemFonts(): Promise<SystemFontsResult>;
  getConversationMessages(
    conversationId: string,
    options?: ConversationMessagesOptions,
  ): Promise<ConversationMessagesResult>;
  pickDirectory(): Promise<string | null>;
  openExternal(url: string): Promise<ActionResult>;
  getUpdateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<ActionResult>;
  downloadUpdate(): Promise<ActionResult>;
  installUpdate(): Promise<ActionResult>;
  connect(profile: ServerProfile): Promise<ActionResult & { info?: unknown }>;
  disconnect(profileId?: string): Promise<ActionResult>;
  refreshHarnesses(profileId?: string): Promise<ActionResult>;
  createConversation(opts: CreateConversationOptions): Promise<ActionResult>;
  switchConversationHost(conversationId: string, profileId: string): Promise<ActionResult>;
  sendPrompt(conversationId: string, text: string): Promise<ActionResult & { turnId?: string }>;
  cancelTurn(conversationId: string): Promise<ActionResult>;
  replyPermission(conversationId: string, requestId: string, optionId: string | null): Promise<ActionResult>;
  replyQuestion(
    conversationId: string,
    requestId: string,
    action: QuestionReplyAction,
    content?: Record<string, unknown>,
  ): Promise<ActionResult>;
  setOption(conversationId: string, configId: string, value: string): Promise<ActionResult>;
  deleteConversation(conversationId: string): Promise<ActionResult>;
  renameConversation(conversationId: string, title: string): Promise<ActionResult>;
  listWorkspaceFiles(conversationId: string, path: string): Promise<WorkspaceListResult>;
  readWorkspaceFile(conversationId: string, path: string): Promise<WorkspaceReadResult>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<ActionResult>;
  reloadPlugins(): Promise<ActionResult>;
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
  ): Promise<ActionResult & { version?: string; updated?: boolean; message?: string }>;
  updatePluginFromMarket(
    pluginId: string,
  ): Promise<ActionResult & { version?: string; updated?: boolean; message?: string }>;
  // Peer / LAN collaboration -------------------------------------------------
  scanPeers(): Promise<ActionResult>;
  beginPeerPair(input: { address: string; port: number }): Promise<ActionResult & { pairingId?: string; peerName?: string }>;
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
  createSharedConversation(input: {
    peerId: string;
    workspaceId: string;
    harnessId?: string;
    title?: string;
  }): Promise<ActionResult & { conversationId?: string }>;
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

/** Demo snapshot for browser preview (vite dev in a plain browser). */
export function createDemoBridge(): AcpRemoteBridge {
  let snapshot: AppSnapshot;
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
        hostVersion: "0.1.0",
        warnings: [],
        harnesses: [
          {
            id: "dsh",
            kind: "dsh",
            name: "DeepSeek Harness",
            source: "builtin",
            command: "/usr/local/bin/dsh",
            args: ["--profile", "acp"],
            available: true,
            version: "0.3.0-rc.4",
          },
          {
            id: "codex",
            kind: "codex",
            name: "Codex ACP",
            source: "builtin",
            command: "codex-acp",
            args: [],
            available: false,
            version: null,
            error: t("Command not found: codex-acp"),
          },
          {
            id: "claude",
            kind: "claude",
            name: "Claude Agent ACP",
            source: "builtin",
            command: "claude-agent-acp",
            available: false,
            version: null,
            error: t("Command not found: claude-agent-acp"),
          },
        ],
      },
    },
    conversations: [
      {
        id: "demo-conv",
        title: "acp-remote",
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
        panels: [{ id: "quota", title: t("Quota overview"), description: t("View your account balance, personal limits, and usage overview") }],
        sidebar: [{ id: "quota", title: t("Quota Commons"), description: t("Today's usage and personal limits") }],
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
  let latestDemoVersion = "0.1.0-beta.2";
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
    openExternal: async () => ({ ok: true }),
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
      latestDemoVersion = "0.1.0-beta.3";
      return { ok: true };
    },
    connect: async () => {
      snapshot = { ...snapshot };
      emit();
      return { ok: true };
    },
    disconnect: reply,
    refreshHarnesses: reply,
    switchConversationHost: demoUnavailable,
    createConversation: async () => {
      return { ok: false, error: t("Demo mode: this is a static UI preview with no real server connection") };
    },
    sendPrompt: async () => ({ ok: false, error: t("Demo mode: not connected to a real server") }),
    cancelTurn: reply,
    replyPermission: reply,
    replyQuestion: reply,
    setOption: reply,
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
    listWorkspaceFiles: async (_conversationId, path = "") => {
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
      return { ok: true, file: { kind: "binary", name, path: normalized, size: file.size } };
    },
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
    renderPluginPanel: async (_pluginId, _panelId) => {
      const view: PluginPanelView = {
        title: t("Quota Commons"),
        description: t("Demo mode: shows sample quota data; no real gateway is queried."),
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
            type: "bars",
            title: t("Personal limits"),
            items: [
              {
                label: t("DeepSeek · Personal limit · Today"),
                ratio: 0.25,
                caption: t("Limit ¥10.00 · Used ¥2.50 · Remaining ¥7.50"),
              },
            ],
          },
          { type: "notice", tone: "info", text: t("Demo mode: sign in to Quota Commons in the real app to see live quota.") },
        ],
      };
      return { ok: true, view };
    },
    pluginPanelAction: async () => ({ ok: true }),
    renderPluginSidebar: async (pluginId, sidebarId) => {
      if (pluginId === "official.quota-commons" && sidebarId === "quota") {
        return {
          ok: true,
          view: {
            title: t("Quota Commons"),
            subtitle: t("Today · Demo data"),
            metrics: [
              { label: t("My cost"), value: "¥1.50" },
              { label: t("Requests"), value: "3" },
            ],
            bars: [
              {
                label: t("DeepSeek · Personal limit"),
                ratio: 0.25,
                caption: t("Remaining ¥7.50"),
              },
            ],
            action: { id: "details", label: t("Details"), openPanel: "quota" },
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
