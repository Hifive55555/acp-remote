// Official plugin: Quota Commons (额度公社) member quota viewer.
//
// It logs in to the configured Quota Commons gateway with the member account
// saved in this plugin's secret storage and renders the read-only summary from
// GET /api/member/summary. Passwords and tokens never leave this plugin's
// process except for the gateway login/summary requests themselves.

const DEFAULT_BASE_URL = "https://gateway.hi55555.cn";
const RANGES = [
  { value: "today", label: "今日" },
  { value: "7d", label: "近 7 天" },
  { value: "30d", label: "近 30 天" },
];
const RANGE_LABELS = Object.fromEntries(RANGES.map((range) => [range.value, range.label]));

// Module-scoped session cache. The host process restarts on plugin reload.
let session = null;
let pendingTotp = "";
let needTotp = false;

function defaultBaseUrl() {
  return (process.env.ACP_QUOTA_COMMONS_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function isNum(value) {
  return value != null && value !== "" && Number.isFinite(Number(value));
}

function num(value) {
  return isNum(value) ? Number(value).toLocaleString("en-US") : "—";
}

function money(value, currency = "CNY") {
  if (!isNum(value)) return "—";
  const prefix = currency === "USD" ? "$" : currency === "CNY" || !currency ? "¥" : `${currency} `;
  return (
    prefix +
    Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })
  );
}

function percent(value) {
  if (!isNum(value)) return "—";
  const ratio = Number(value);
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    hour12: false,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function tokenValue(tokens) {
  if (tokens == null) return null;
  if (typeof tokens === "object") return tokens.total;
  return tokens;
}

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

async function requestJson(url, { method = "GET", token, body } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (error) {
    throw new Error(`无法连接 ${new URL(url).host}：${errorMessage(error)}`);
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error page */
  }
  if (!response.ok) {
    const code = data && typeof data.error === "string" ? data.error : "";
    const message = (data && (data.message || data.error)) || `HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.code = code;
    throw error;
  }
  return data;
}

async function readCredentials(ctx) {
  const [username, password, baseUrl] = await Promise.all([
    ctx.secrets.get("username"),
    ctx.secrets.get("password"),
    ctx.secrets.get("baseUrl"),
  ]);
  return {
    username: typeof username === "string" ? username : "",
    password: typeof password === "string" ? password : "",
    baseUrl: typeof baseUrl === "string" && baseUrl ? baseUrl.replace(/\/+$/, "") : defaultBaseUrl(),
  };
}

async function login(creds, totpCode) {
  const path = totpCode ? "/user/login/totp" : "/user/login";
  const body = { username: creds.username, password: creds.password };
  if (totpCode) body.totp_code = totpCode;
  const data = await requestJson(`${creds.baseUrl}${path}`, { method: "POST", body });
  const payload = data && data.session ? data.session : data || {};
  const token = payload.token || data?.token || "";
  if (!token) throw new Error("登录响应缺少 token");
  const expiresAt = payload.expires_at || payload.expiresAt || data?.expires_at || data?.expiresAt || null;
  return { token, expiresAt, baseUrl: creds.baseUrl, username: creds.username };
}

async function ensureToken(creds, { force = false } = {}) {
  const current = session;
  if (
    !force &&
    current &&
    current.baseUrl === creds.baseUrl &&
    current.username === creds.username &&
    (!current.expiresAt || Date.parse(current.expiresAt) > Date.now() + 30000)
  ) {
    return current.token;
  }
  const totpCode = pendingTotp;
  pendingTotp = "";
  try {
    session = await login(creds, totpCode);
    needTotp = false;
    return session.token;
  } catch (error) {
    if (error?.code === "totp_required") {
      needTotp = true;
    } else if (error?.code === "invalid_totp") {
      needTotp = true;
    }
    throw error;
  }
}

async function fetchSummary(creds, range) {
  const allowed = RANGE_LABELS[range] ? range : "today";
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await ensureToken(creds, { force: attempt > 0 });
    try {
      return await requestJson(
        `${creds.baseUrl}/api/member/summary?range=${encodeURIComponent(allowed)}`,
        { token },
      );
    } catch (error) {
      if (error?.status === 401 && attempt === 0) {
        session = null;
        continue;
      }
      throw error;
    }
  }
  throw new Error("无法获取额度信息");
}

function credentialsSection(creds) {
  const hasSavedPassword = Boolean(creds.hasSavedPassword);
  const fields = [
    {
      name: "baseUrl",
      label: "服务地址",
      type: "text",
      value: creds.baseUrl,
      placeholder: DEFAULT_BASE_URL,
      required: true,
    },
    {
      name: "username",
      label: "登录名",
      type: "text",
      value: creds.username,
      required: true,
    },
    {
      name: "password",
      label: "密码",
      type: "password",
      placeholder: hasSavedPassword ? "已保存（留空保持不变）" : "",
      required: !hasSavedPassword,
    },
  ];
  if (needTotp) {
    fields.push({
      name: "totp",
      label: "两步验证码",
      type: "text",
      placeholder: "6 位验证码",
      required: true,
      hint: "TOTP 验证码不会保存；下次需要重新登录时再填写。",
    });
  }
  return {
    type: "form",
    id: "credentials",
    title: "登录凭据",
    hint: "用于登录额度公社获取只读用量信息。密码保存在本机插件密钥存储中，不会写入会话、配置或日志。",
    submitLabel: "保存并登录",
    fields,
  };
}

function buildSummaryView(summary, { range, username, baseUrl }) {
  const data = summary && typeof summary === "object" ? summary : {};
  const sections = [];
  const g = data.global || {};
  const own = data.own || {};

  sections.push({
    type: "metrics",
    title: "全局用量（本周期）",
    items: [
      { label: "总费用", value: money(g.cost) },
      { label: "请求数", value: num(g.requests) },
      { label: "总 Tokens", value: num(tokenValue(g.tokens)) },
      { label: "活跃成员", value: num(g.active_users) },
    ],
  });

  const ownItems = [];
  if (isNum(own.cost)) ownItems.push({ label: "我的费用", value: money(own.cost) });
  if (isNum(own.requests)) ownItems.push({ label: "我的请求数", value: num(own.requests) });
  const ownTokens = tokenValue(own.tokens);
  if (isNum(ownTokens)) ownItems.push({ label: "我的 Tokens", value: num(ownTokens) });
  if (isNum(own.quota)) ownItems.push({ label: "我的额度当量", value: money(own.quota) });
  if (isNum(own.cost) && isNum(g.cost) && Number(g.cost) > 0) {
    ownItems.push({ label: "我的费用占比", value: percent(Number(own.cost) / Number(g.cost)) });
  }
  if (ownItems.length) {
    sections.push({ type: "metrics", title: "我的用量", items: ownItems });
  }

  const bars = [];
  const rows = [];
  const notices = [];
  for (const channel of Array.isArray(data.channels) ? data.channels : []) {
    if (!channel || typeof channel !== "object") continue;
    const label = channel.label || channel.key || "渠道";
    if (channel.usage_unavailable) {
      notices.push({ type: "notice", tone: "info", text: `${label}：渠道用量暂不可用。` });
    }
    if (channel.limits && channel.limits.blocked) {
      notices.push({ type: "notice", tone: "warn", text: `${label}：该渠道已被管理员禁止调用。` });
    }
    for (const window of Array.isArray(channel.limits?.windows) ? channel.limits.windows : []) {
      const limit = Number(window.limit_cny);
      const used = Number(window.used_cny);
      const remaining = Number(window.remaining_cny);
      if (!Number.isFinite(limit) || !Number.isFinite(used) || !Number.isFinite(remaining)) continue;
      let ratio = isNum(window.used_ratio) ? Number(window.used_ratio) : limit > 0 ? used / limit : 0;
      ratio = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
      const reset = formatTime(window.reset_at);
      bars.push({
        label: `${label} · 个人限额 · ${window.label || "窗口"}`,
        ratio,
        caption:
          `上限 ${money(limit)} · 已用 ${money(used)} · 剩余 ${money(remaining)}` +
          (reset ? ` · 释放 ${reset}` : "") +
          (remaining <= 0 ? " · 已用完" : ""),
      });
    }
    for (const balance of Array.isArray(channel.balances) ? channel.balances : []) {
      rows.push({
        label: `${label} · API 余额${balance.group ? ` (${balance.group})` : ""}`,
        value: money(balance.balance, balance.currency),
        hint: balance.stale ? "待更新" : undefined,
      });
    }
    for (const subscription of Array.isArray(channel.subscription) ? channel.subscription : []) {
      for (const window of Array.isArray(subscription.windows) ? subscription.windows : []) {
        let ratio = null;
        if (isNum(window.remaining_ratio_avg)) ratio = Number(window.remaining_ratio_avg);
        else if (isNum(window.limit) && Number(window.limit) > 0 && isNum(window.remaining)) {
          ratio = Number(window.remaining) / Number(window.limit);
        }
        if (ratio == null) continue;
        const reset = formatTime(window.reset_at);
        const stale = subscription.stale || subscription.errors;
        rows.push({
          label: `${label} · ${window.label || window.id || "订阅额度"}`,
          value: `剩余 ${percent(ratio)}`,
          hint: [window.accounts ? `${window.accounts} 个账号` : "", reset ? `重置 ${reset}` : "", stale ? "待更新" : ""]
            .filter(Boolean)
            .join(" · ") || undefined,
        });
      }
    }
    if (isNum(channel.own?.cost) && isNum(channel.global?.cost) && Number(channel.global.cost) > 0) {
      rows.unshift({
        label: `${label} · 我的费用占比`,
        value: percent(Number(channel.own.cost) / Number(channel.global.cost)),
      });
    }
  }

  if (bars.length) sections.push({ type: "bars", title: "个人限额", items: bars });
  if (rows.length) sections.push({ type: "rows", title: "余额与订阅额度", items: rows });

  const models = (Array.isArray(data.models) ? data.models : [])
    .filter((model) => model && typeof model === "object")
    .filter((model) => isNum(model.cost) || isNum(model.requests) || isNum(tokenValue(model.tokens)))
    .slice()
    .sort((a, b) => (Number(b.cost) || 0) - (Number(a.cost) || 0))
    .slice(0, 30);
  if (models.length) {
    sections.push({
      type: "table",
      title: "模型用量",
      columns: [
        { key: "name", label: "模型" },
        { key: "cost", label: "费用" },
        { key: "requests", label: "请求数" },
        { key: "tokens", label: "Tokens" },
      ],
      rows: models.map((model) => ({
        name: `${model.provider ? `${model.provider} / ` : ""}${model.name || model.model || "—"}`,
        cost: money(model.cost),
        requests: num(model.requests),
        tokens: num(tokenValue(model.tokens)),
      })),
    });
  }

  for (const error of Array.isArray(data.balances?.errors) ? data.balances.errors : []) {
    notices.push({
      type: "notice",
      tone: "warn",
      text: `${error.provider || "渠道"}：${error.error || "余额读取失败"}`,
    });
  }

  const generatedAt = formatTime(data.generated_at);
  notices.push({
    type: "notice",
    tone: "info",
    text:
      `账号 ${username} · ${baseUrl} · 统计周期 ${RANGE_LABELS[range] || range}` +
      (generatedAt ? ` · 数据更新于 ${generatedAt}` : "") +
      "。以上为额度公社本地估算，非上游真实分账。",
  });
  sections.push(...notices);
  sections.push(credentialsSection({ baseUrl, username, hasSavedPassword: true }));

  return {
    title: "额度公社",
    description: "查看当前账号的余额、个人限额与用量概览。",
    controls: [{ id: "range", options: RANGES, value: range }],
    sections,
  };
}

async function render(input, ctx) {
  const range = RANGE_LABELS[input?.range] ? input.range : "today";
  const creds = await readCredentials(ctx);
  if (!creds.username || !creds.password) {
    return {
      title: "额度公社",
      description: "连接额度公社，查看当前账号的余额、个人限额与用量概览。",
      controls: [{ id: "range", options: RANGES, value: range }],
      sections: [
        {
          type: "notice",
          tone: "info",
          text: "请先填写额度公社的登录凭据，保存后即可查看额度信息。",
        },
        credentialsSection({ baseUrl: creds.baseUrl, username: creds.username, hasSavedPassword: false }),
      ],
    };
  }
  try {
    const summary = await fetchSummary(creds, range);
    return buildSummaryView(summary, { range, username: creds.username, baseUrl: creds.baseUrl });
  } catch (error) {
    const sections = [];
    if (error?.code === "totp_required") {
      needTotp = true;
      sections.push({
        type: "notice",
        tone: "warn",
        text: "该账号已开启两步验证（TOTP），请在「登录凭据」中填写当前验证码后保存。",
      });
    } else if (error?.code === "invalid_totp") {
      needTotp = true;
      sections.push({
        type: "notice",
        tone: "error",
        text: "TOTP 验证码不正确，请重新填写。",
      });
    } else {
      sections.push({
        type: "notice",
        tone: "error",
        text: `获取额度失败：${errorMessage(error)}`,
      });
    }
    sections.push(
      credentialsSection({
        baseUrl: creds.baseUrl,
        username: creds.username,
        hasSavedPassword: Boolean(creds.password),
      }),
    );
    return {
      title: "额度公社",
      description: "连接额度公社，查看当前账号的余额、个人限额与用量概览。",
      controls: [{ id: "range", options: RANGES, value: range }],
      sections,
    };
  }
}

async function submitCredentials(ctx, values) {
  const baseUrl = String(values.baseUrl || "").trim().replace(/\/+$/, "") || defaultBaseUrl();
  if (!/^https?:\/\//i.test(baseUrl)) {
    return { ok: false, error: "服务地址必须以 http:// 或 https:// 开头" };
  }
  const username = String(values.username || "").trim();
  if (!username) return { ok: false, error: "请填写登录名" };
  const oldPassword = await ctx.secrets.get("password");
  const password =
    typeof values.password === "string" && values.password ? values.password : typeof oldPassword === "string" ? oldPassword : "";
  if (!password) return { ok: false, error: "请填写密码" };

  await ctx.secrets.set("baseUrl", baseUrl);
  await ctx.secrets.set("username", username);
  if (values.password) await ctx.secrets.set("password", password);
  const totp = String(values.totp || "").trim();
  pendingTotp = totp;
  session = null;

  try {
    await ensureToken({ baseUrl, username, password });
    return { ok: true };
  } catch (error) {
    if (error?.code === "totp_required") {
      needTotp = true;
      return { ok: true };
    }
    if (error?.code === "invalid_totp") {
      return { ok: false, error: "TOTP 验证码不正确，请重新输入" };
    }
    return { ok: false, error: `登录失败：${errorMessage(error)}` };
  }
}

export default async function activate(ctx) {
  ctx.panels.register({
    id: "quota",
    title: "额度总览",
    description: "查看当前账号的余额、个人限额与用量概览",
    render: (input) => render(input || {}, ctx),
    action: async (action, _input) => {
      if (action?.type === "submit" && action.id === "credentials") {
        return submitCredentials(ctx, action.values && typeof action.values === "object" ? action.values : {});
      }
      return { ok: false, error: `未知操作：${String(action?.id || action?.type || "")}` };
    },
  });
}
