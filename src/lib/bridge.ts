import type { ActionResult, AppSnapshot, ServerProfile } from "./types";

export type AcpRemoteBridge = {
  platform: string;
  getState(): Promise<AppSnapshot>;
  pickDirectory(): Promise<string | null>;
  openExternal(url: string): Promise<ActionResult>;
  connect(profile: ServerProfile): Promise<ActionResult & { info?: unknown }>;
  disconnect(): Promise<ActionResult>;
  refreshHarnesses(): Promise<ActionResult>;
  createConversation(opts: {
    harnessId: string;
    localWorkspace: string;
    title?: string;
  }): Promise<ActionResult>;
  sendPrompt(conversationId: string, text: string): Promise<ActionResult & { turnId?: string }>;
  cancelTurn(conversationId: string): Promise<ActionResult>;
  replyPermission(conversationId: string, requestId: string, optionId: string | null): Promise<ActionResult>;
  setOption(conversationId: string, configId: string, value: string): Promise<ActionResult>;
  syncBack(conversationId: string): Promise<ActionResult>;
  deleteConversation(conversationId: string): Promise<ActionResult>;
  onState(callback: (snapshot: AppSnapshot) => void): () => void;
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
  snapshot = {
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
            error: "未找到命令 codex-acp",
          },
          {
            id: "claude",
            kind: "claude",
            name: "Claude Agent ACP",
            source: "builtin",
            command: "claude-agent-acp",
            available: false,
            version: null,
            error: "未找到命令 claude-agent-acp",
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
  };
  const reply = (): Promise<ActionResult> => Promise.resolve({ ok: true });
  return {
    platform: "linux",
    getState: async () => snapshot,
    pickDirectory: async () => "/home/user/Projects/acp-remote",
    openExternal: async () => ({ ok: true }),
    connect: async () => {
      snapshot = { ...snapshot };
      emit();
      return { ok: true };
    },
    disconnect: reply,
    refreshHarnesses: reply,
    createConversation: async () => {
      return { ok: false, error: "演示模式：这是静态界面预览，未连接真实服务器" };
    },
    sendPrompt: async () => ({ ok: false, error: "演示模式：未连接真实服务器" }),
    cancelTurn: reply,
    replyPermission: reply,
    setOption: reply,
    syncBack: reply,
    deleteConversation: reply,
    onState: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
}
