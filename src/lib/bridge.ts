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
  PluginConnectionView,
  PluginPanelView,
  PluginSidebarContext,
  PluginSidebarView,
  PromptAttachment,
  ServerProfile,
  SystemFontsResult,
  UpdateState,
  WorkspaceEntry,
  WorkspaceListResult,
  WorkspaceReadResult,
} from "./types";
import { EMPTY_PEER_SETTINGS } from "./types";

export type AcpRemoteBridge = {
  platform: string;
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
  connectSession(conversationId: string): Promise<ActionResult>;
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
  if (!b) throw new Error("桌面桥接不可用，请在 Electron 应用中打开");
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
        name: "我的服务器",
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
      label: "我的服务器",
      error: null,
      probe: { nodeVersion: "v24.12.0", rsync: true, tar: true, uname: "Linux x86_64" },
      info: {
        hostname: "devbox",
        platform: "linux",
        arch: "x64",
        node: "v24.12.0",
        home: "/root",
        hostVersion: "0.5.0",
        protocol: 2,
        capabilities: {
          localExec: { shell: "bash" },
          clientBridge: true,
          processTreeKill: true,
          mount: true,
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
            error: "未找到命令 codex-acp",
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
            error: "未找到命令 claude-agent-acp",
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
            error: "未找到命令 agy",
            supportsOnlyA: false,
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
          { id: "m1", role: "user", text: "看看这个项目的结构，给我一个简要总结。", at: now },
          {
            id: "m2",
            role: "assistant",
            at: now,
            blocks: [
              {
                type: "tool",
                toolCallId: "t1",
                title: "读取文件 src/App.tsx",
                status: "completed",
                summary: "export function App() { ... }",
              },
              {
                type: "text",
                text: "这是一个极简的桌面客户端：**Sidebar** 管理对话，**ConversationView** 负责消息流与输入。\n\n- `electron/` 负责 SSH 与远程 Host 连接\n- `src/` 负责界面\n- 工作区通过 rsync 同步到服务器并在回合结束后写回",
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
        name: "小明的电脑",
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
        name: "客厅台式机",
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
        name: "小明的电脑",
        hostname: "WIN-DEVBOX",
        platform: "win32",
        address: "192.168.1.23",
        port: 45872,
        paired: true,
        expiresAt: Date.now() + 60000,
      },
      {
        peerId: "demo-peer-3",
        name: "书房 Mac",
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
          { id: "sm1", role: "user", text: "帮我看看这个目录里有什么。", at: now },
          {
            id: "sm2",
            role: "assistant",
            at: now,
            blocks: [
              {
                type: "text",
                text: "这是从小明的电脑共享过来的会话：**会话仍在对方电脑上执行**，文件不会复制，记录也归对方所有。",
              },
            ],
          },
        ],
        shared: {
          peerId: "demo-peer",
          peerName: "小明的电脑",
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
    peerSettings: { ...EMPTY_PEER_SETTINGS, enabled: true, discoverable: true, shareMode: "read", name: "我的电脑" },
    plugins: [
      {
        id: "official.session-title",
        name: "会话自动标题",
        version: "0.1.0",
        description: "根据第一条用户消息自动生成会话标题，不覆盖用户手动设置的标题。",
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
        name: "额度公社",
        version: "0.1.0",
        description: "连接额度公社（网关），查看当前账号的余额、个人限额与用量概览。",
        source: "official",
        dir: "/opt/acp-remote/plugins/official-quota-commons",
        apiVersion: 1,
        permissions: ["network"],
        enabled: true,
        panels: [
          { id: "quota", title: "额度总览", description: "查看当前账号的余额、个人限额与用量概览" },
          { id: "api-keys", title: "API 密钥", description: "管理当前账号的 API 密钥" },
        ],
        sidebar: [{ id: "quota", title: "额度公社", description: "今日用量与个人限额" }],
        settings: [{ id: "credentials", title: "登录凭据", description: "配置额度公社登录凭据" }],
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
        "# ACP Remote 预览示例",
        "",
        "这是右侧栏的 **Markdown 预览** 示例，支持 GFM 表格、任务列表、引用和代码块。",
        "",
        "- [x] 文件树",
        "- [x] 代码预览",
        "- [x] PDF 预览",
        "",
        "| 类型 | 支持 |",
        "| --- | --- |",
        "| Markdown | ✅ |",
        "| 代码 | ✅ |",
        "| PDF | ✅ |",
        "",
        "> 点击上方文件树里的文件即可切换预览内容。",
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
        "        {open ? \"关闭预览\" : \"打开预览\"}",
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
        "// 右侧栏支持代码、Markdown 与 PDF 预览",
        "export function PreviewSidebar({ kind, onKindChange }) {",
        "  const kinds = [\"code\", \"markdown\", \"pdf\"];",
        "  const title = `当前预览：${kind}`;",
        "",
        "  return (",
        "    <aside className=\"preview-sidebar\" aria-label=\"文件预览\">",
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
        "# 使用说明",
        "",
        "右侧栏会把当前会话工作区中的文件列出来，并按扩展名选择预览方式。",
        "",
        "1. 点击文件夹展开目录",
        "2. 点击文件打开预览",
        "3. 点击刷新重新读取当前目录",
        "",
        "返回项目首页：[README](../README.md)",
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
  const demoUnavailable = (): Promise<ActionResult> => Promise.resolve({ ok: false, error: "演示模式：未连接真实附近电脑" });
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
      if (!conv) return { ok: false, error: "会话不存在" };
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
      if (updateState.status === "downloading") return { ok: false, error: "更新正在下载中，请稍候。" };
      if (updateState.status === "downloaded") return { ok: false, error: "更新已下载，请重启应用完成安装。" };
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
      if (updateState.status !== "available") return { ok: false, error: "当前没有可下载的更新。" };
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
      if (updateState.status !== "downloaded") return { ok: false, error: "更新尚未下载完成，无法安装。" };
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
    connectSession: demoUnavailable,
    createConversation: async () => {
      return { ok: false, error: "演示模式：这是静态界面预览，未连接真实服务器" };
    },
    sendPrompt: async () => ({ ok: false, error: "演示模式：未连接真实服务器" }),
    cancelTurn: reply,
    replyPermission: reply,
    replyQuestion: reply,
    setOption: reply,
    deleteConversation: reply,
    renameConversation: async (conversationId, title) => {
      const next = title.trim();
      if (!next) return { ok: false, error: "会话标题不能为空" };
      if (!snapshot.conversations.some((conv) => conv.id === conversationId)) {
        return { ok: false, error: "共享会话由对方电脑管理，不能在这里重命名" };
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
      if (!file) return { ok: false, error: "文件不存在" };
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
    beginPeerPair: async () => ({ ok: false, error: "演示模式：无法配对附近电脑" }),
    confirmPeerPair: async () => ({ ok: false, error: "演示模式：无法配对附近电脑" }),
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
    renderPluginPanel: async (_pluginId, panelId) => {
      if (panelId === "api-keys") {
        const keysView: PluginPanelView = {
          title: "API 密钥",
          description: "演示模式：展示 API 密钥管理页，不会连接真实网关。",
          sections: [
            {
              type: "form",
              id: "create-key",
              title: "新建 API 密钥",
              hint: "密钥留空将自动生成；渠道和模型组 ID 用逗号分隔，留空表示不限。",
              submitLabel: "创建密钥",
              fields: [
                {
                  name: "api_key",
                  label: "密钥（可选）",
                  type: "text",
                  placeholder: "留空自动生成",
                },
                { name: "channels", label: "渠道 ID（可选）", type: "text", placeholder: "例如 1, 2" },
                {
                  name: "model_groups",
                  label: "模型组 ID（可选）",
                  type: "text",
                  placeholder: "例如 3, 4",
                },
              ],
            },
            {
              type: "list",
              title: "已有密钥（1）",
              hint: "演示数据；真实应用中点击密钥可查看、显示、编辑或删除。",
              items: [
                {
                  id: "101",
                  title: "sk-te…mnop",
                  subtitle: "#101 · 渠道 1, 2 · 模型组 3 · 创建 12/20 16:00",
                  meta: "管理",
                },
              ],
            },
            {
              type: "notice",
              tone: "info",
              text: "演示模式：请在真实应用中登录额度公社后管理 API 密钥。",
            },
          ],
        };
        return { ok: true, view: keysView };
      }
      const view: PluginPanelView = {
        title: "额度公社",
        description: "演示模式：展示示例额度数据，不会请求真实网关。",
        actions: [{ id: "api-keys", label: "管理 API 密钥", openPanel: "api-keys" }],
        controls: [
          {
            id: "range",
            value: "today",
            options: [
              { value: "today", label: "今日" },
              { value: "7d", label: "近 7 天" },
              { value: "30d", label: "近 30 天" },
            ],
          },
        ],
        sections: [
          {
            type: "metrics",
            title: "全局用量（本周期）",
            items: [
              { label: "总费用", value: "¥123.45" },
              { label: "请求数", value: "678" },
              { label: "总 Tokens", value: "9,000" },
              { label: "活跃成员", value: "2" },
            ],
          },
          {
            type: "metrics",
            title: "我的用量",
            items: [
              { label: "我的费用", value: "¥12.34" },
              { label: "我的请求数", value: "68" },
              { label: "我的 Tokens", value: "900" },
              { label: "我的额度当量", value: "¥10.00" },
              { label: "我的费用占比", value: "10%" },
              { label: "我的额度占比", value: "15%" },
            ],
          },
          {
            type: "donut",
            title: "我的额度当量占比",
            hint: "按统一额度当量估算，我占全站本周期用量的比例",
            center: { value: "15%", label: "我的额度当量" },
            items: [
              { label: "我", value: 10, display: "¥10.00", tone: "info" },
              { label: "其他成员", value: 56.67, display: "¥56.67", tone: "violet" },
            ],
          },
          {
            type: "gauges",
            title: "个人限额 · 剩余比例",
            hint: "彩色圆环为剩余额度比例，灰色部分为已用；说明文字给出金额与释放时间。",
            items: [
              {
                label: "DeepSeek · 5 小时滚动",
                ratio: 0.72,
                caption: "已用 ¥1.40（28%） · 剩余 ¥3.60 / 上限 ¥5.00 · 释放 12/26 22:00",
                tone: "ok",
              },
              {
                label: "DeepSeek · 24 小时滚动",
                ratio: 0.25,
                caption: "已用 ¥7.50（75%） · 剩余 ¥2.50 / 上限 ¥10.00 · 释放 12/27 09:00",
                tone: "warn",
              },
              {
                label: "Codex · 7 天滚动",
                ratio: 0.08,
                caption: "已用 ¥18.40（92%） · 剩余 ¥1.60 / 上限 ¥20.00",
                tone: "danger",
              },
            ],
          },
          {
            type: "gauges",
            title: "订阅额度 · 剩余比例",
            hint: "彩色圆环为账号平均剩余比例，灰色部分为已用；取最近一次快照。",
            items: [
              {
                label: "Kimi · 5 小时窗口",
                ratio: 0.64,
                caption: "3 个账号 · 重置 12/26 23:00",
                tone: "ok",
              },
            ],
          },
          {
            type: "bars",
            title: "渠道用量占比",
            items: [
              {
                label: "DeepSeek · 我的费用占比",
                ratio: 0.12,
                caption: "我 ¥8.20 / 渠道 ¥68.30",
              },
              {
                label: "Kimi · 我的费用占比",
                ratio: 0.35,
                caption: "我 ¥4.14 / 渠道 ¥11.83",
              },
            ],
          },
          {
            type: "rows",
            title: "API 余额",
            items: [
              { label: "DeepSeek · API 余额", value: "¥42.00" },
              { label: "Kimi · API 余额", value: "¥15.80", hint: "待更新" },
            ],
          },
          {
            type: "donut",
            title: "模型费用分布",
            hint: "统计周期内各模型的费用占比",
            center: { value: "58.6%", label: "最高模型占比" },
            items: [
              { label: "DeepSeek / deepseek-chat", value: 7.23, display: "¥7.23", tone: "info" },
              { label: "Anthropic / claude-sonnet", value: 3.11, display: "¥3.11", tone: "violet" },
              { label: "其他模型", value: 2.0, display: "¥2.00", tone: "neutral" },
            ],
          },
          {
            type: "table",
            title: "模型用量",
            columns: [
              { key: "name", label: "模型" },
              { key: "cost", label: "费用" },
              { key: "requests", label: "请求数" },
              { key: "tokens", label: "Tokens" },
            ],
            rows: [
              { name: "DeepSeek / deepseek-chat", cost: "¥7.23", requests: "31", tokens: "5,200" },
              { name: "Anthropic / claude-sonnet", cost: "¥3.11", requests: "12", tokens: "1,900" },
              { name: "其他模型", cost: "¥2.00", requests: "25", tokens: "1,900" },
            ],
          },
          { type: "notice", tone: "info", text: "演示模式：请在真实应用中登录额度公社查看实时额度。" },
        ],
      };
      return { ok: true, view };
    },
    pluginPanelAction: async () => ({ ok: true }),
    renderPluginSettings: async (pluginId, settingsId) => {
      if (pluginId === "official.quota-commons" && settingsId === "credentials") {
        const view: PluginPanelView = {
          title: "额度公社设置",
          description: "配置额度公社的登录凭据。演示模式不会连接真实网关。",
          sections: [
            {
              type: "form",
              id: "credentials",
              title: "登录凭据",
              hint: "密码保存在本机插件密钥存储中，不会写入会话、配置或日志。",
              submitLabel: "保存并登录",
              fields: [
                {
                  name: "baseUrl",
                  label: "服务地址",
                  type: "text",
                  value: "https://gateway.hi55555.cn",
                  required: true,
                },
                { name: "username", label: "登录名", type: "text", value: "", required: true },
                {
                  name: "password",
                  label: "密码",
                  type: "password",
                  placeholder: "已保存（留空保持不变）",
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
          title: "插件设置",
          sections: [{ type: "notice", tone: "info", text: "该插件没有可配置的设置。" }],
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
        const metrics = [{ label: "总费用", value: "¥12.34" }];
        if (/deepseek|dsh/.test(harnessText)) {
          metrics.push({ label: "API 余额", value: "¥42.00" });
        }
        const bars = /deepseek|dsh/.test(harnessText)
          ? [
              { label: "5 小时额度", ratio: 0.72 },
              { label: "周额度", ratio: 0.8 },
            ]
          : /codex/.test(harnessText)
            ? [
                { label: "5 小时额度", ratio: 0.22 },
                { label: "周额度", ratio: 0.34 },
              ]
            : /kimi/.test(harnessText)
              ? [
                  { label: "5 小时额度", ratio: 0.64 },
                  { label: "周额度", ratio: 0.83 },
                ]
              : [];
        return {
          ok: true,
          view: {
            title: "额度公社",
            metrics,
            bars,
            headerActions: [
              { id: "details", label: "详情", icon: "info", openPanel: "quota" },
            ],
          },
        };
      }
      return {
        ok: true,
        view: {
          title: "侧栏插件",
          subtitle: "演示模式",
          action: { id: "login", label: "请登录", openPanel: "quota" },
        },
      };
    },
    pluginSidebarAction: async () => ({ ok: true }),
    renderPluginConnections: async () => ({ ok: true, view: { items: [] } }),
    pluginConnectionAction: async () => ({ ok: true }),
    listPluginMarket: async () => {
      const plugins: PluginMarketEntry[] = [
        {
          id: "official.quota-commons",
          name: "额度公社",
          version: "0.1.0",
          description: "连接额度公社（网关），查看当前账号的余额、个人限额与用量概览。",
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
    installPluginFromMarket: async () => ({ ok: false, error: "演示模式：无法安装插件" }),
    updatePluginFromMarket: async () => ({ ok: false, error: "演示模式：无法更新插件" }),
    createSharedConversation: async () => ({ ok: false, error: "演示模式：无法创建共享会话" }),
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
