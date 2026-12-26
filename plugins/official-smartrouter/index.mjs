// Official plugin: SmartRouter.
//
// - Stores the SmartRouter cf2. Key in this plugin's secret store (encrypted by
//   the core when the OS keyring is available).
// - Writes the adapter configuration (0600) that the separate ACP adapter
//   process reads, copies the adapter files to ~/.acp-remote/smartrouter/, and
//   registers a "SmartRouter" custom harness in ~/.acp-remote/harnesses.json.
// - Renders a panel with the account summary, quota, projects, recent sessions
//   and forms to save the configuration or attach an existing SmartRouter
//   session to the next ACP Remote conversation.

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SmartRouterClient, parseTicket, insecureAllowed } from "./client.mjs";

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const PROVIDERS = [
  { value: "claude", label: "Claude" },
  { value: "codex", label: "Codex" },
  { value: "agy", label: "Antigravity" },
];
const PROVIDER_VALUES = new Set(PROVIDERS.map((item) => item.value));

function baseDir() {
  return process.env.ACP_SMARTROUTER_DIR || join(homedir(), ".acp-remote", "smartrouter");
}
function configPath() {
  return process.env.ACP_SMARTROUTER_CONFIG || join(baseDir(), "config.json");
}
function harnessesPath() {
  return process.env.ACP_SMARTROUTER_HARNESSES || join(homedir(), ".acp-remote", "harnesses.json");
}
function adapterEntryPath() {
  return join(baseDir(), "adapter.mjs");
}

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

function readConfigSafe() {
  const file = configPath();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeJsonAtomic(file, value, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode });
  renameSync(tmp, file);
  try {
    chmodSync(file, mode);
  } catch {
    /* best effort on filesystems without POSIX modes */
  }
}

function syncFiles() {
  const dir = baseDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore */
  }
  for (const name of ["client.mjs", "adapter.mjs"]) {
    const source = join(PLUGIN_DIR, name);
    const target = join(dir, name);
    copyFileSync(source, target);
    try {
      chmodSync(target, 0o600);
    } catch {
      /* ignore */
    }
  }
}

function syncHarness() {
  const file = harnessesPath();
  let parsed = null;
  if (existsSync(file)) {
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`无法解析 ${file}：${error.message}`);
    }
  }
  let list;
  if (Array.isArray(parsed)) list = parsed;
  else if (parsed && typeof parsed === "object" && Array.isArray(parsed.harnesses)) list = parsed.harnesses;
  else if (parsed === null) list = [];
  else if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) list = [];
  else throw new Error(`${file} 的内容不是有效的 Harness 配置`);

  const entry = {
    id: "smartrouter",
    kind: "smartrouter",
    name: "SmartRouter",
    command: process.execPath,
    args: [adapterEntryPath()],
    versionArgs: ["-e", ""],
    env: {
      ACP_SMARTROUTER_CONFIG: configPath(),
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    },
    supportsOnlyA: false,
  };
  const others = list.filter(
    (item) => !(item && typeof item === "object" && item.id === "smartrouter"),
  );
  const nextList = [...others, entry];
  const next = Array.isArray(parsed) ? nextList : { ...(parsed && typeof parsed === "object" ? parsed : {}), harnesses: nextList };
  writeJsonAtomic(file, next, 0o600);
}

async function syncConfigFromSecrets(ctx) {
  const [ticket, projectId, provider, folder] = await Promise.all([
    ctx.secrets.get("ticket"),
    ctx.secrets.get("projectId"),
    ctx.secrets.get("provider"),
    ctx.secrets.get("folder"),
  ]);
  if (typeof ticket !== "string" || !ticket.trim()) return;
  const current = readConfigSafe();
  const next = {
    ...current,
    ticket,
    projectId: typeof projectId === "string" ? projectId : "",
    provider: PROVIDER_VALUES.has(provider) ? provider : "claude",
    folder: typeof folder === "string" ? folder : "",
  };
  writeJsonAtomic(configPath(), next, 0o600);
}

function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", {
    hour12: false,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function providerLabel(value) {
  return PROVIDERS.find((item) => item.value === value)?.label || value || "—";
}

function credentialsForm({ hasTicket, projectId, folder }) {
  const fields = [
    {
      name: "ticket",
      label: "SmartRouter Key",
      type: "password",
      placeholder: hasTicket ? "已保存（留空保持不变）" : "cf2. 开头的 Key",
      required: !hasTicket,
      hint: "在 SmartRouter 管理端复制 Key。Key 保存在本机插件密钥存储与适配器配置文件中（0600）。",
    },
    {
      name: "project",
      label: "默认项目（可选）",
      type: "text",
      value: projectId || "",
      placeholder: "项目 ID 或名称；留空按工作区目录名自动新建/复用",
      hint: "SmartRouter 的对话属于项目；填写后新建对话会固定使用这个项目。",
    },
    {
      name: "folder",
      label: "本机文件夹（可选）",
      type: "text",
      value: folder || "",
      placeholder: "例如 C:\\Users\\me\\project",
      hint: "仅 SmartRouter 桌面端的本机远程控制使用，必须是 Windows 绝对路径；默认项目已存在时会立即绑定，留空不修改。",
    },
  ];
  return {
    type: "form",
    id: "config",
    title: "连接 SmartRouter",
    hint: "保存后会校验 Key，并注册名为 SmartRouter 的 Harness；在连接栏点「刷新 Harness」后即可新建对话。",
    submitLabel: "保存并连接",
    fields,
  };
}

function buildView({ provider, hasTicket, projectId, folder, attachSessionId, me, projects, providers, quota, ticket, warnings }) {
  const controls = [
    { id: "provider", options: PROVIDERS.map(({ value, label }) => ({ value, label })), value: provider },
  ];
  const sections = [];
  const base = {
    title: "SmartRouter",
    description: "配置 SmartRouter Key，查看项目、会话与额度，并把 SmartRouter 会话接入 ACP Remote。",
    controls,
    sections,
  };
  if (!hasTicket) {
    sections.push({
      type: "notice",
      tone: "info",
      text: "请先粘贴 SmartRouter 管理端签发的 cf2. Key，保存后即可查看项目和会话，并在新建对话时选择 SmartRouter Harness。",
    });
    sections.push(credentialsForm({ hasTicket: false, projectId, folder }));
    return base;
  }

  for (const warning of warnings || []) {
    sections.push({ type: "notice", tone: "warn", text: warning });
  }
  if (ticket) {
    const mine = me?.mine || {};
    const limits = me?.limits || {};
    const server = me?.server || {};
    sections.push({
      type: "metrics",
      title: "当前连接",
      items: [
        { label: "网关", value: ticket.origin },
        { label: "Key", value: `${ticket.name || "未命名"} · ${ticket.id}` },
        { label: "我的运行", value: `${mine.active ?? 0} / ${limits.perKey ?? "—"}` },
        { label: "我的排队", value: String(mine.queued ?? 0) },
        { label: "服务器运行", value: `${server.active ?? 0} / ${limits.total ?? "—"}` },
        { label: "服务器排队", value: String(server.queued ?? 0) },
      ],
    });
  }
  if (me && Array.isArray(me.providers)) {
    sections.push({
      type: "rows",
      title: "Key 开通的对话类型",
      items: me.providers.map((id) => ({ label: providerLabel(id), value: "已开通" })),
    });
  }
  if (Array.isArray(providers) && providers.length) {
    sections.push({
      type: "rows",
      title: "对话类型可用性",
      items: providers.map((p) => ({
        label: p.label || providerLabel(p.id),
        value: p.ready ? "可用" : "不可用",
        hint: p.reason || undefined,
      })),
    });
  }
  if (quota) {
    if (quota.state === "available") {
      const remaining = (used) => {
        const value = Number(used);
        if (!Number.isFinite(value)) return null;
        return Math.max(0, Math.min(1, (100 - value) / 100));
      };
      const items = [];
      const five = remaining(quota.fiveHourUsed);
      if (five !== null) {
        items.push({
          label: "5 小时额度剩余",
          ratio: five,
          caption: quota.fiveHourResetsAt ? `重置 ${formatTime(quota.fiveHourResetsAt)}` : undefined,
        });
      }
      const week = remaining(quota.sevenDayUsed);
      if (week !== null) {
        items.push({
          label: "本周额度剩余",
          ratio: week,
          caption: quota.sevenDayResetsAt ? `重置 ${formatTime(quota.sevenDayResetsAt)}` : undefined,
        });
      }
      if (items.length) sections.push({ type: "bars", title: "Claude 额度（服务器缓存）", items });
      if (quota.stale) {
        sections.push({ type: "notice", tone: "warn", text: `最近一次额度查询失败：${quota.reason || "原因未知"}，可点下方「刷新额度」重试。` });
      }
    } else if (quota.reason) {
      sections.push({ type: "notice", tone: "info", text: `额度：${quota.reason}` });
    }
  }

  const projectList = Array.isArray(projects) ? projects : [];
  sections.push({
    type: "table",
    title: "项目",
    columns: [
      { key: "name", label: "名称" },
      { key: "id", label: "项目 ID" },
      { key: "path", label: "服务器路径" },
      { key: "sessions", label: "会话数" },
      { key: "folder", label: "本机文件夹" },
    ],
    rows: projectList.slice(0, 50).map((p) => ({
      name: `${p.displayName || p.name || "—"}${projectId && p.projectId === projectId ? "（默认）" : ""}`,
      id: p.projectId || "—",
      path: p.path || "—",
      sessions: String(p.sessionMeta?.total ?? (Array.isArray(p.sessions) ? p.sessions.length : 0)),
      folder: p.localFolder || "—",
    })),
  });
  if (!projectList.length) {
    sections.push({ type: "notice", tone: "info", text: "这个 Key 还没有项目；新建对话时会按工作区目录名自动创建一个。" });
  }

  const sessions = [];
  for (const p of projectList) {
    for (const s of Array.isArray(p.sessions) ? p.sessions : []) {
      if (!s || typeof s !== "object") continue;
      const id = typeof s.id === "string" ? s.id : typeof s.sessionId === "string" ? s.sessionId : "";
      if (!id) continue;
      sessions.push({
        project: p.displayName || p.name || p.projectId || "—",
        id,
        title: s.summary || s.title || "—",
        provider: providerLabel(s.provider),
        activity: s.lastActivity || "",
      });
    }
  }
  sessions.sort((a, b) => (Date.parse(b.activity) || 0) - (Date.parse(a.activity) || 0));
  if (sessions.length) {
    sections.push({
      type: "table",
      title: "最近会话",
      columns: [
        { key: "project", label: "项目" },
        { key: "id", label: "会话 ID" },
        { key: "title", label: "标题" },
        { key: "provider", label: "类型" },
        { key: "activity", label: "最近活动" },
      ],
      rows: sessions.slice(0, 50).map((s) => ({
        project: s.project,
        id: s.id,
        title: s.title,
        provider: s.provider,
        activity: formatTime(s.activity),
      })),
    });
  }
  sections.push({
    type: "form",
    id: "attach",
    title: "接入已有会话",
    hint: "把上面「最近会话」的会话 ID（或在 SmartRouter 客户端复制的 ID）填进来，下一次用 SmartRouter Harness 新建对话时会直接接入该会话并继续对话。ACP Remote 只显示接入之后的新消息，完整历史仍可在 SmartRouter 客户端查看；留空提交可取消待接入。",
    submitLabel: "设入下一条新对话",
    fields: [
      {
        name: "sessionId",
        label: "会话 ID",
        type: "text",
        value: attachSessionId || "",
        placeholder: "粘贴 SmartRouter 会话 ID",
      },
    ],
  });

  sections.push({
    type: "form",
    id: "quota",
    title: "额度",
    hint: "在服务器上查询一次 Claude 额度（与 SmartRouter 客户端的查询相同，会启动一次 Claude Code）。",
    submitLabel: "刷新额度",
    fields: [],
  });
  sections.push({
    type: "notice",
    tone: "info",
    text: "使用方式：保存 Key 后，在连接栏点「刷新 Harness」，新建对话时选择 SmartRouter。SmartRouter 的 Claude/Codex 运行在服务器上、文件也在服务器项目目录中；ACP Remote 选择的工作区只用于命名或匹配项目。",
  });
  sections.push(credentialsForm({ hasTicket: true, projectId, folder }));
  return base;
}

async function render(input, ctx) {
  const [ticket, savedProjectId, savedProvider, savedFolder] = await Promise.all([
    ctx.secrets.get("ticket"),
    ctx.secrets.get("projectId"),
    ctx.secrets.get("provider"),
    ctx.secrets.get("folder"),
  ]);
  const hasTicket = typeof ticket === "string" && Boolean(ticket.trim());
  const provider = PROVIDER_VALUES.has(input?.provider)
    ? input.provider
    : PROVIDER_VALUES.has(savedProvider)
      ? savedProvider
      : "claude";
  const projectId = typeof savedProjectId === "string" ? savedProjectId : "";
  const folder = typeof savedFolder === "string" ? savedFolder : "";
  const attachSessionId = typeof readConfigSafe().attachSessionId === "string" ? readConfigSafe().attachSessionId : "";

  const initial = { provider, hasTicket, projectId, folder, attachSessionId, warnings: [] };
  if (!hasTicket) return buildView(initial);

  let parsed;
  try {
    parsed = parseTicket(ticket, { allowInsecure: insecureAllowed() });
  } catch (error) {
    return buildView({
      ...initial,
      warnings: [`已保存的 Key 无效：${errorMessage(error)}`],
    });
  }
  const client = new SmartRouterClient(parsed, { allowInsecure: insecureAllowed() });
  const [meResult, projectsResult, providersResult, quotaResult] = await Promise.allSettled([
    client.me(),
    client.projects(),
    client.providers(),
    client.quota(),
  ]);
  const warnings = [];
  if (meResult.status === "rejected") {
    warnings.push(`连接 SmartRouter 失败：${errorMessage(meResult.reason)}`);
  }
  if (projectsResult.status === "rejected") {
    warnings.push(`读取项目失败：${errorMessage(projectsResult.reason)}`);
  }
  if (providersResult.status === "rejected") {
    warnings.push(`读取对话类型失败：${errorMessage(providersResult.reason)}`);
  }
  if (quotaResult.status === "rejected") {
    warnings.push(`读取额度失败：${errorMessage(quotaResult.reason)}`);
  }
  return buildView({
    ...initial,
    ticket: parsed,
    me: meResult.status === "fulfilled" ? meResult.value : null,
    projects: projectsResult.status === "fulfilled" ? projectsResult.value : [],
    providers: providersResult.status === "fulfilled" ? providersResult.value : [],
    quota: quotaResult.status === "fulfilled" ? quotaResult.value : null,
    warnings,
  });
}

async function saveConfig(ctx, values, providerFromInput) {
  const [oldTicket, oldProjectId, oldProvider, oldFolder] = await Promise.all([
    ctx.secrets.get("ticket"),
    ctx.secrets.get("projectId"),
    ctx.secrets.get("provider"),
    ctx.secrets.get("folder"),
  ]);
  const ticket = typeof values.ticket === "string" && values.ticket.trim() ? values.ticket.trim() : typeof oldTicket === "string" ? oldTicket : "";
  if (!ticket) return { ok: false, error: "请填写 SmartRouter Key" };
  let parsed;
  try {
    parsed = parseTicket(ticket, { allowInsecure: insecureAllowed() });
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  const provider = PROVIDER_VALUES.has(providerFromInput)
    ? providerFromInput
    : PROVIDER_VALUES.has(oldProvider)
      ? oldProvider
      : "claude";
  const client = new SmartRouterClient(parsed, { allowInsecure: insecureAllowed() });
  let me;
  try {
    me = await client.me();
  } catch (error) {
    return { ok: false, error: `连接 SmartRouter 失败：${errorMessage(error)}` };
  }
  if (Array.isArray(me?.providers) && !me.providers.includes(provider)) {
    return { ok: false, error: `这把 SmartRouter Key 没有开通 ${providerLabel(provider)}` };
  }
  const projectRaw = typeof values.project === "string" ? values.project.trim() : "";
  let projectId = "";
  if (projectRaw) {
    let projects;
    try {
      projects = await client.projects();
    } catch (error) {
      return { ok: false, error: `读取项目失败：${errorMessage(error)}` };
    }
    let matched = projects.find((p) => p && p.projectId === projectRaw);
    if (!matched) {
      const byName = projects.filter((p) => p && (p.displayName === projectRaw || p.name === projectRaw));
      if (byName.length > 1) {
        return { ok: false, error: `有多个名为「${projectRaw}」的项目，请填写项目 ID` };
      }
      matched = byName[0];
    }
    if (!matched) {
      return { ok: false, error: `找不到 SmartRouter 项目「${projectRaw}」；请先在 SmartRouter 中创建，或留空让适配器按工作区自动创建` };
    }
    projectId = matched.projectId;
  }
  const folder = typeof values.folder === "string" ? values.folder.trim() : "";
  if (projectId && folder) {
    try {
      await client.setFolder(projectId, folder);
    } catch (error) {
      return { ok: false, error: `设置本机文件夹失败：${errorMessage(error)}` };
    }
  }
  await ctx.secrets.set("ticket", ticket);
  await ctx.secrets.set("projectId", projectId);
  await ctx.secrets.set("provider", provider);
  await ctx.secrets.set("folder", folder);
  const current = readConfigSafe();
  writeJsonAtomic(configPath(), { ...current, ticket, projectId, provider, folder }, 0o600);
  try {
    syncFiles();
    syncHarness();
  } catch (error) {
    return { ok: false, error: `保存 Key 成功，但注册 SmartRouter Harness 失败：${errorMessage(error)}` };
  }
  return { ok: true };
}

async function setAttach(ctx, values) {
  const sessionId = typeof values.sessionId === "string" ? values.sessionId.trim() : "";
  const file = configPath();
  if (!sessionId) {
    const current = readConfigSafe();
    delete current.attachSessionId;
    writeJsonAtomic(file, current, 0o600);
    return { ok: true };
  }
  const ticket = await ctx.secrets.get("ticket");
  if (typeof ticket !== "string" || !ticket.trim()) {
    return { ok: false, error: "请先保存 SmartRouter Key" };
  }
  let parsed;
  try {
    parsed = parseTicket(ticket, { allowInsecure: insecureAllowed() });
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  const client = new SmartRouterClient(parsed, { allowInsecure: insecureAllowed() });
  try {
    await client.session(sessionId);
  } catch (error) {
    return { ok: false, error: `无法接入会话「${sessionId}」：${errorMessage(error)}` };
  }
  try {
    await syncConfigFromSecrets(ctx);
  } catch (error) {
    return { ok: false, error: `写入适配器配置失败：${errorMessage(error)}` };
  }
  const current = readConfigSafe();
  writeJsonAtomic(file, { ...current, attachSessionId: sessionId }, 0o600);
  return { ok: true };
}

async function refreshQuota(ctx) {
  const ticket = await ctx.secrets.get("ticket");
  if (typeof ticket !== "string" || !ticket.trim()) return { ok: false, error: "请先保存 SmartRouter Key" };
  let parsed;
  try {
    parsed = parseTicket(ticket, { allowInsecure: insecureAllowed() });
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  const client = new SmartRouterClient(parsed, { allowInsecure: insecureAllowed() });
  try {
    await client.refreshQuota();
  } catch (error) {
    return { ok: false, error: `刷新额度失败：${errorMessage(error)}` };
  }
  return { ok: true };
}

export default async function activate(ctx) {
  try {
    syncFiles();
  } catch (error) {
    ctx.logger.warn(`SmartRouter 适配器安装失败：${errorMessage(error)}`);
  }
  try {
    await syncConfigFromSecrets(ctx);
  } catch (error) {
    ctx.logger.warn(`SmartRouter 配置同步失败：${errorMessage(error)}`);
  }
  try {
    // Re-write the harness entry on every app start: the packaged app's
    // executable path can change between launches (for example AppImage).
    if (readConfigSafe().ticket) syncHarness();
  } catch (error) {
    ctx.logger.warn(`SmartRouter Harness 注册失败：${errorMessage(error)}`);
  }
  ctx.panels.register({
    id: "smartrouter",
    title: "SmartRouter",
    description: "配置 SmartRouter Key，查看项目、会话与额度，并接入 SmartRouter 会话",
    render: (input) => render(input || {}, ctx),
    action: async (action, input) => {
      if (!action || action.type !== "submit") {
        return { ok: false, error: `未知操作：${String(action?.id || action?.type || "")}` };
      }
      const values = action.values && typeof action.values === "object" ? action.values : {};
      const providerFromInput = PROVIDER_VALUES.has(input?.provider) ? input.provider : undefined;
      if (action.id === "config") return saveConfig(ctx, values, providerFromInput);
      if (action.id === "attach") return setAttach(ctx, values);
      if (action.id === "quota") return refreshQuota(ctx);
      return { ok: false, error: `未知操作：${String(action.id || "")}` };
    },
  });
}
