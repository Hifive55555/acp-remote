#!/usr/bin/env node
// Extension host process: loads trusted plugins outside the Electron main and
// renderer processes. Communication with the core uses newline-delimited JSON
// objects on stdin/stdout. Plugins run with this process's full OS permissions.

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import {
  HARNESS_ID_RE,
  MAX_PLUGIN_PETS,
  PLUGIN_EVENTS,
  isJsonValue,
  isValidPluginStorageKey,
  pluginCoreCallTimeout,
} from "./plugin-protocol.mjs";
import {
  MAX_PLUGIN_THEME_PACKS,
  normalizeThemeContribution,
} from "./theme-protocol.mjs";
import { setLocale as setHostI18nLocale, t } from "./i18n.mjs";
import {
  SUPPORTED_LOCALES,
  formatLocalizedText,
  localizedText,
  matchLocale,
} from "./locale.mjs";

const protocolWrite = process.stdout.write.bind(process.stdout);

// The parent restarts this process when the interface locale changes. The
// locale is also accepted in the init message so plugins get the same value
// through ctx.locale even if they were started outside Electron.
let hostLocale = matchLocale(process.env.ACP_REMOTE_LOCALE) || "en";

function send(message) {
  try {
    protocolWrite(`${JSON.stringify(message)}\n`);
  } catch {
    /* parent is gone */
  }
}

function sendStream(message) {
  send({ op: "stream", ...message });
}

// ---------------------------------------------------------------------------
// Node-network service channels. Plugins create transport channels; the core
// exposes them as Duplex streams. The prototype carries channel bytes over the
// JSON-line protocol as base64 frames; a production worker should use a binary
// multiplexed channel instead.
// ---------------------------------------------------------------------------

const channels = new Map();
let hostChannelSeq = 0;

function createHostChannel({ pluginId, transportId, channelId, remoteNodeId, incoming }) {
  const dataHandlers = new Set();
  const closeHandlers = new Set();
  let closed = false;
  const entry = {
    channelId,
    pluginId,
    transportId,
    remoteNodeId,
    emitData(data) {
      if (closed) return;
      for (const handler of [...dataHandlers]) {
        try {
          handler(data);
        } catch (error) {
          emitLog(pluginId, "error", [`channel data handler failed: ${formatArg(error)}`]);
        }
      }
    },
    emitClose(reason) {
      if (closed) return;
      closed = true;
      channels.delete(channelId);
      for (const handler of [...closeHandlers]) {
        try {
          handler(reason);
        } catch (error) {
          emitLog(pluginId, "error", [`channel close handler failed: ${formatArg(error)}`]);
        }
      }
    },
  };
  const channel = {
    id: channelId,
    remoteNodeId,
    get closed() {
      return closed;
    },
    onData(handler) {
      if (typeof handler !== "function") return () => {};
      dataHandlers.add(handler);
      return () => dataHandlers.delete(handler);
    },
    onClose(handler) {
      if (typeof handler !== "function") return () => {};
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    write(data) {
      if (closed) return false;
      let buffer;
      if (typeof data === "string") buffer = Buffer.from(data, "utf8");
      else if (Buffer.isBuffer(data)) buffer = data;
      else if (data instanceof Uint8Array) buffer = Buffer.from(data);
      else throw new Error("Channel data must be a string, Buffer, or Uint8Array");
      sendStream({ event: "data", channelId, data: buffer.toString("base64") });
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      channels.delete(channelId);
      sendStream({ event: "close", channelId });
    },
  };
  channels.set(channelId, entry);
  if (incoming) {
    sendStream({ event: "open", pluginId, transportId, channelId, remoteNodeId });
  }
  return channel;
}

function closeChannelsFor(pluginId, transportId, reason) {
  for (const [channelId, entry] of [...channels]) {
    if (entry.pluginId !== pluginId) continue;
    if (transportId && entry.transportId !== transportId) continue;
    entry.emitClose(reason);
    sendStream({ event: "close", channelId });
  }
}

function handleCoreStream(message) {
  const entry = channels.get(message.channelId);
  if (!entry) return;
  if (message.event === "data" && typeof message.data === "string") {
    entry.emitData(Buffer.from(message.data, "base64"));
  } else if (message.event === "close") {
    entry.emitClose("core");
  }
}

function formatArg(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function emitLog(pluginId, level, args) {
  const message = args.map(formatArg).join(" ").slice(0, 4000);
  send({ op: "log", pluginId: pluginId || null, level, message });
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assignOwn(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function formatStorageKey(key) {
  let text;
  if (typeof key === "string") text = JSON.stringify(key);
  else {
    try {
      text = String(key);
    } catch {
      text = "<unprintable>";
    }
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

function storageKeyError(key) {
  if (isValidPluginStorageKey(key)) return null;
  return t(
    "Invalid plugin storage key: {key} (must be 1-120 characters without control characters)",
    { key: formatStorageKey(key) },
  );
}

/**
 * Copy a value into a JSON-transferable shape without validating it. Invalid
 * field shapes are preserved as best as possible so the plugin manager
 * (electron/lib/plugins.mjs) can report them per harness in
 * plugin.harnessErrors (the plugin stays active).
 */
function cloneTransferable(value, depth = 0) {
  if (value === null || value === undefined) return value;
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean") return value;
  if (type === "bigint" || type === "function" || type === "symbol") return null;
  if (depth > 16) return null;
  if (Array.isArray(value)) return value.map((item) => cloneTransferable(item, depth + 1));
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      assignOwn(out, key, cloneTransferable(entry, depth + 1));
    }
    return out;
  }
  return null;
}

/**
 * Validate and normalize a harness contribution registered through
 * ctx.harnesses.register. Only structural problems throw synchronously so the
 * plugin author gets an actionable error: plain object, id/kind shape, required
 * name, duplicate id, adapter-vs-command exclusivity, and supportsOnlyA needing
 * a non-empty onlyA strategy. Field-level validation (limits, env/args/secrets
 * shapes, adapter path/realpath/size checks) and conflict checks happen in the
 * plugin manager so a bad single harness does not take the whole plugin down.
 */
function normalizeHarnessContribution(contribution) {
  if (!isPlainObject(contribution)) {
    throw new Error(t("ctx.harnesses.register requires a plain object"));
  }
  const id = contribution.id;
  if (typeof id !== "string" || !HARNESS_ID_RE.test(id)) {
    throw new Error(
      t("Invalid harness id: {id} (must match {pattern})", {
        id: JSON.stringify(id),
        pattern: HARNESS_ID_RE,
      }),
    );
  }
  const kind = contribution.kind;
  if (typeof kind !== "string" || !HARNESS_ID_RE.test(kind)) {
    throw new Error(
      t('Invalid kind for harness "{id}": {kind} (must match {pattern})', {
        id,
        kind: JSON.stringify(kind),
        pattern: HARNESS_ID_RE,
      }),
    );
  }
  if (typeof contribution.name !== "string" || !contribution.name.trim()) {
    throw new Error(t('Harness "{id}" must provide a non-empty name', { id }));
  }
  const environment = contribution.environment === undefined ? null : contribution.environment;
  if (environment !== null && environment !== "auto" && environment !== "system" && environment !== "managed") {
    throw new Error(t('Harness "{id}" has an invalid environment', { id }));
  }
  const hasAdapter = contribution.adapter !== undefined && contribution.adapter !== null;
  let command;
  if (hasAdapter) {
    if (contribution.command !== undefined && contribution.command !== null) {
      throw new Error(t('Harness "{id}" cannot provide command when using adapter', { id }));
    }
  } else if (typeof contribution.command !== "string" || !contribution.command.trim()) {
    throw new Error(t('Harness "{id}" must provide adapter or a non-empty command', { id }));
  } else {
    command = contribution.command;
  }
  if (contribution.supportsOnlyA === true) {
    const onlyA = contribution.onlyA;
    const hasStrategy =
      isPlainObject(onlyA) &&
      ((Array.isArray(onlyA.args) && onlyA.args.length > 0) ||
        (isPlainObject(onlyA.env) && Object.keys(onlyA.env).length > 0));
    if (!hasStrategy) {
      throw new Error(
        t('Harness "{id}" must provide non-empty onlyA.args or onlyA.env when supportsOnlyA is true', {
          id,
        }),
      );
    }
  }
  const normalized = { id, kind, name: contribution.name.trim() };
  if (contribution.description !== undefined && contribution.description !== null) {
    normalized.description = cloneTransferable(contribution.description);
  }
  if (command !== undefined) normalized.command = command;
  normalized.args =
    contribution.args === undefined || contribution.args === null
      ? []
      : cloneTransferable(contribution.args);
  if (contribution.versionArgs !== undefined && contribution.versionArgs !== null) {
    normalized.versionArgs = cloneTransferable(contribution.versionArgs);
  }
  if (environment !== null) normalized.environment = environment;
  if (contribution.version !== undefined && contribution.version !== null) {
    normalized.version = cloneTransferable(contribution.version);
  }
  if (contribution.minNodeVersion !== undefined && contribution.minNodeVersion !== null) {
    normalized.minNodeVersion = cloneTransferable(contribution.minNodeVersion);
  }
  if (contribution.pluginConnectionId !== undefined && contribution.pluginConnectionId !== null) {
    normalized.pluginConnectionId = cloneTransferable(contribution.pluginConnectionId);
  }
  if (contribution.env !== undefined && contribution.env !== null) {
    normalized.env = cloneTransferable(contribution.env);
  }
  normalized.supportsOnlyA =
    contribution.supportsOnlyA === undefined || contribution.supportsOnlyA === null
      ? false
      : cloneTransferable(contribution.supportsOnlyA);
  if (contribution.creatable !== undefined && contribution.creatable !== null) {
    normalized.creatable = cloneTransferable(contribution.creatable);
  }
  if (contribution.onlyA !== undefined && contribution.onlyA !== null) {
    normalized.onlyA = cloneTransferable(contribution.onlyA);
  }
  if (contribution.secrets !== undefined && contribution.secrets !== null) {
    normalized.secrets = cloneTransferable(contribution.secrets);
  }
  // Optional setup/installation metadata is consumed by the core settings UI;
  // it is validated there (not sent to the Host) so malformed metadata can be
  // reported per harness without taking the plugin down.
  if (contribution.setup !== undefined && contribution.setup !== null) {
    normalized.setup = cloneTransferable(contribution.setup);
  }
  if (hasAdapter) {
    const adapter = cloneTransferable(contribution.adapter);
    if (isPlainObject(adapter) && typeof adapter.entry === "string" && adapter.entry) {
      if (adapter.files === undefined || adapter.files === null) {
        adapter.files = [adapter.entry];
      } else if (Array.isArray(adapter.files)) {
        if (!adapter.files.includes(adapter.entry)) adapter.files.push(adapter.entry);
      }
      // A non-array files value is preserved as-is so the manager rejects it.
    }
    normalized.adapter = adapter;
  }
  return normalized;
}

function registerHarness(state, contribution) {
  const normalized = normalizeHarnessContribution(contribution);
  if (state.harnesses.has(normalized.id)) {
    throw new Error(t("Duplicate harness id: {id}", { id: normalized.id }));
  }
  state.harnesses.set(normalized.id, normalized);
  notifyHarnesses(state);
  return () => {
    if (state.harnesses.get(normalized.id) === normalized) {
      state.harnesses.delete(normalized.id);
      notifyHarnesses(state);
    }
  };
}

function notifyHarnesses(state) {
  if (!state.active || !readySent) return;
  send({
    op: "harnesses",
    pluginId: state.entry.id,
    harnesses: [...state.harnesses.values()],
  });
}

function notifyThemes(state) {
  if (!state.active || !readySent) return;
  send({
    op: "themes",
    pluginId: state.entry.id,
    themes: [...state.themes.values()],
  });
}

function registerTheme(state, contribution) {
  const normalized = normalizeThemeContribution(contribution);
  if (!normalized.ok) {
    throw new Error(t(normalized.error.key, normalized.error.vars));
  }
  const theme = normalized.theme;
  if (state.themes.has(theme.id)) {
    throw new Error(t("Duplicate theme pack id: {id}", { id: theme.id }));
  }
  if (state.themes.size >= MAX_PLUGIN_THEME_PACKS) {
    throw new Error(
      t("Too many theme packs in one plugin (max {max})", {
        max: MAX_PLUGIN_THEME_PACKS,
      }),
    );
  }
  state.themes.set(theme.id, theme);
  notifyThemes(state);
  return () => {
    if (state.themes.get(theme.id) === theme) {
      state.themes.delete(theme.id);
      notifyThemes(state);
    }
  };
}

const CONTRIBUTION_KINDS = Object.freeze({
  panels: "Panel",
  sidebar: "Sidebar component",
  settings: "Settings page",
  connections: "Connection bar component",
  pets: "Desktop pet",
});

function contributionKindLabel(kind) {
  return t(CONTRIBUTION_KINDS[kind] || "Contribution");
}

// Plugins commonly call console.log(); route whatever they write to stdout
// into protocol log messages so it cannot corrupt the JSON channel.
process.stdout.write = function (chunk, encoding, callback) {
  const text = typeof chunk === "string"
    ? chunk
    : Buffer.isBuffer(chunk)
      ? chunk.toString("utf8")
      : String(chunk);
  emitLog(null, "info", [text.replace(/\n$/, "")]);
  if (typeof encoding === "function") encoding();
  else if (typeof callback === "function") callback();
  return true;
};

const plugins = new Map();
const pendingCalls = new Map();
let callSeq = 0;
let shuttingDown = false;
let queue = Promise.resolve();
let readySent = false;

function enqueue(task) {
  queue = queue
    .then(task)
    .catch((error) => emitLog(null, "error", [`host task failed: ${formatArg(error)}`]));
}

function callCore(pluginId, method, params) {
  return new Promise((resolve, reject) => {
    const id = `call-${++callSeq}`;
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error(t("Core call timed out: {method}", { method })));
    }, pluginCoreCallTimeout(method));
    pendingCalls.set(id, { resolve, reject, timer });
    send({ op: "call", id, pluginId, method, params });
  });
}

function handleResult(msg) {
  const entry = pendingCalls.get(msg.id);
  if (!entry) return;
  pendingCalls.delete(msg.id);
  clearTimeout(entry.timer);
  if (msg.ok) entry.resolve(msg.result ?? null);
  else entry.reject(new Error(msg.error || t("Core call failed")));
}

function makeContext(state) {
  const { id } = state.entry;
  const meta = Object.freeze({
    id,
    name: state.entry.name || id,
    version: state.entry.version || "0.0.0",
    dir: state.entry.dir || "",
  });
  const logger = Object.freeze({
    info: (...args) => emitLog(id, "info", args),
    warn: (...args) => emitLog(id, "warn", args),
    error: (...args) => emitLog(id, "error", args),
  });
  const registerContribution = (kind, contribution, options = {}) => {
    const label = contributionKindLabel(kind);
    if (!contribution || typeof contribution !== "object") {
      throw new Error(t("ctx.{kind}.register requires a {label} object", { kind, label }));
    }
    const contributionId =
      typeof contribution.id === "string" && contribution.id ? contribution.id : "default";
    const store = state[kind];
    if (store.has(contributionId)) {
      throw new Error(t("Duplicate {label} id: {id}", { label, id: contributionId }));
    }
    if (typeof contribution.render !== "function") {
      throw new Error(t("{label} must provide a render function", { label }));
    }
    const record = {
      id: contributionId,
      title:
        typeof contribution.title === "string" && contribution.title
          ? contribution.title
          : contributionId,
      description:
        typeof contribution.description === "string" ? contribution.description : "",
      newConversation: kind === "panels" && contribution.newConversation === true,
      placement: kind === "peer" ? contribution.placement : undefined,
      form: kind === "panels" && options.form === true,
      render: contribution.render.bind(contribution),
      action:
        typeof contribution.action === "function" ? contribution.action.bind(contribution) : null,
    };
    store.set(contributionId, record);
    return () => {
      store.delete(contributionId);
    };
  };
  const registerService = (kind, store, requiredMethods = []) => (contribution) => {
    if (!contribution || typeof contribution !== "object" || Array.isArray(contribution)) {
      throw new Error(t("ctx.{kind}.register requires an object", { kind }));
    }
    const contributionId =
      typeof contribution.id === "string" && contribution.id ? contribution.id : "default";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(contributionId)) {
      throw new Error(t("Invalid {kind} id: {id}", { kind, id: contributionId }));
    }
    if (store.has(contributionId)) {
      throw new Error(t("Duplicate {kind} id: {id}", { kind, id: contributionId }));
    }
    for (const method of requiredMethods) {
      if (typeof contribution[method] !== "function") {
        throw new Error(t("ctx.{kind}.register requires a {method} function", { kind, method }));
      }
    }
    const record = {
      id: contributionId,
      title:
        typeof contribution.title === "string" && contribution.title
          ? contribution.title
          : typeof contribution.name === "string" && contribution.name
            ? contribution.name
            : contributionId,
      description:
        typeof contribution.description === "string" ? contribution.description : "",
      ...(typeof contribution.kind === "string" && contribution.kind
        ? { kind: contribution.kind }
        : {}),
      start: typeof contribution.start === "function" ? contribution.start.bind(contribution) : null,
      stop: typeof contribution.stop === "function" ? contribution.stop.bind(contribution) : null,
      listNodes:
        typeof contribution.listNodes === "function"
          ? contribution.listNodes.bind(contribution)
          : null,
      dial: typeof contribution.dial === "function" ? contribution.dial.bind(contribution) : null,
      invoke:
        typeof contribution.invoke === "function"
          ? contribution.invoke.bind(contribution)
          : null,
      plan: typeof contribution.plan === "function" ? contribution.plan.bind(contribution) : null,
    };
    store.set(contributionId, record);
    return () => {
      store.delete(contributionId);
    };
  };
  const locale = Object.freeze({
    get current() {
      return hostLocale;
    },
    supported: SUPPORTED_LOCALES,
    /**
     * Resolve plugin-authored text for the active interface language.
     * Accepts a plain string or a map such as `{ en: "Details", "zh-CN": "详情" }`,
     * optionally with `{name}` placeholders and a variables object.
     */
    text(value, vars) {
      return formatLocalizedText(localizedText(value, hostLocale), vars);
    },
    t(value, vars) {
      return formatLocalizedText(localizedText(value, hostLocale), vars);
    },
  });
  return Object.freeze({
    plugin: meta,
    locale,
    logger,
    on(event, handler) {
      if (typeof event !== "string" || !PLUGIN_EVENTS.includes(event)) {
        throw new Error(t("Unknown plugin event: {event}", { event: String(event) }));
      }
      if (typeof handler !== "function") {
        throw new Error(t("Event handler must be a function"));
      }
      let handlers = state.handlers.get(event);
      if (!handlers) {
        handlers = new Set();
        state.handlers.set(event, handlers);
      }
      handlers.add(handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        handlers.delete(handler);
        if (handlers.size === 0) state.handlers.delete(event);
      };
    },
    effect(fn) {
      if (typeof fn !== "function") throw new Error(t("ctx.effect requires a function"));
      const cleanup = fn();
      if (typeof cleanup === "function") state.cleanups.push(cleanup);
      else if (cleanup !== undefined && cleanup !== null) {
        throw new Error(t("ctx.effect can only return a cleanup function or undefined"));
      }
    },
    conversations: Object.freeze({
      rename: (conversationId, title) =>
        callCore(id, "conversations.rename", { conversationId, title }),
      list: () => callCore(id, "conversations.list", {}),
      setTags: (conversationId, tagIds) =>
        callCore(id, "conversations.tags.set", { conversationId, tagIds }),
      sync: (input) =>
        callCore(id, "conversations.sync", input && typeof input === "object" ? input : {}),
      create: (input) => {
        const source =
          input && typeof input === "object" && !Array.isArray(input) ? input : {};
        const templateConversationId = source.templateConversationId;
        if (typeof templateConversationId !== "string" || !templateConversationId.trim()) {
          return Promise.reject(new Error(t("Missing template conversation ID")));
        }
        if (
          source.title !== undefined &&
          source.title !== null &&
          typeof source.title !== "string"
        ) {
          return Promise.reject(new Error(t("Conversation title must be a string")));
        }
        return callCore(id, "conversations.create", {
          templateConversationId,
          ...(typeof source.title === "string" ? { title: source.title } : {}),
        });
      },
      send: (conversationId, text) => {
        if (typeof conversationId !== "string" || !conversationId.trim()) {
          return Promise.reject(new Error(t("Missing conversation ID")));
        }
        if (typeof text !== "string") {
          return Promise.reject(new Error(t("Message content must be a string")));
        }
        return callCore(id, "conversations.send", { conversationId, text });
      },
      remove: (conversationId) =>
        callCore(id, "conversations.remove", { conversationId }),
    }),
    tags: Object.freeze({
      list: () => callCore(id, "tags.list", {}),
      create: (name, color) => callCore(id, "tags.create", { name, color }),
    }),
    panels: Object.freeze({
      register: (panel) => registerContribution("panels", panel),
    }),
    peer: Object.freeze({
      register: (item) => {
        if (!["create", "conversation", "toolbar", "message", "status"].includes(item?.placement)
            || (item.placement !== "status" && typeof item.action !== "function") || state.peer.size >= 24) {
          throw new Error("Invalid peer contribution");
        }
        return registerContribution("peer", item);
      },
    }),
    newConversations: Object.freeze({
      register: (contribution) =>
        registerContribution("panels", {
          ...(contribution && typeof contribution === "object" && !Array.isArray(contribution)
            ? contribution
            : {}),
          newConversation: true,
        }),
      registerForm: (contribution) => {
        if (!contribution || typeof contribution !== "object" || Array.isArray(contribution)) {
          throw new Error(t("ctx.newConversations.registerForm requires a plain object"));
        }
        if (typeof contribution.renderForm !== "function") {
          throw new Error(t("ctx.newConversations.registerForm requires a renderForm function"));
        }
        if (typeof contribution.action !== "function") {
          throw new Error(t("ctx.newConversations.registerForm requires an action function"));
        }
        const formContribution = {
          ...contribution,
          render: contribution.renderForm,
          newConversation: true,
        };
        delete formContribution.renderForm;
        delete formContribution.form;
        return registerContribution("panels", formContribution, { form: true });
      },
    }),
    sidebar: Object.freeze({
      register: (contribution) => registerContribution("sidebar", contribution),
    }),
    pets: Object.freeze({
      register: (contribution) => {
        if (state.pets.size >= MAX_PLUGIN_PETS) {
          throw new Error(t("Too many pets in one plugin (max {max})", { max: MAX_PLUGIN_PETS }));
        }
        return registerContribution("pets", contribution);
      },
    }),
    connections: Object.freeze({
      register: (contribution) => registerContribution("connections", contribution),
    }),
    settings: Object.freeze({
      register: (contribution) => registerContribution("settings", contribution),
    }),
    secrets: Object.freeze({
      get: (key) => callCore(id, "secrets.get", { key }),
      set: (key, value) => callCore(id, "secrets.set", { key, value }),
      delete: (key) => callCore(id, "secrets.delete", { key }),
    }),
    storage: Object.freeze({
      get: (key) => {
        const error = storageKeyError(key);
        return error ? Promise.reject(new Error(error)) : callCore(id, "storage.get", { key });
      },
      set: (key, value) => {
        const error = storageKeyError(key);
        if (error) return Promise.reject(new Error(error));
        if (!isJsonValue(value)) {
          return Promise.reject(new Error(t("Plugin storage value must be JSON-serializable")));
        }
        return callCore(id, "storage.set", { key, value });
      },
      delete: (key) => {
        const error = storageKeyError(key);
        return error ? Promise.reject(new Error(error)) : callCore(id, "storage.delete", { key });
      },
    }),
    models: Object.freeze({
      complete: (input) => {
        const source =
          input && typeof input === "object" && !Array.isArray(input) ? input : {};
        if (typeof source.conversationId !== "string" || !source.conversationId.trim()) {
          return Promise.reject(new Error(t("Missing conversation ID")));
        }
        if (typeof source.prompt !== "string") {
          return Promise.reject(new Error(t("Message content must be a string")));
        }
        if (source.model !== undefined && typeof source.model !== "string") {
          return Promise.reject(new Error(t("Model must be a string")));
        }
        if (source.harnessId !== undefined && typeof source.harnessId !== "string") {
          return Promise.reject(new Error(t("Harness must be a string")));
        }
        return callCore(id, "models.complete", {
          conversationId: source.conversationId,
          prompt: source.prompt,
          ...(typeof source.model === "string" ? { model: source.model } : {}),
          ...(typeof source.harnessId === "string" ? { harnessId: source.harnessId } : {}),
        });
      },
    }),
    harnesses: Object.freeze({
      register: (contribution) => registerHarness(state, contribution),
    }),
    themes: Object.freeze({
      register: (contribution) => registerTheme(state, contribution),
    }),
    network: Object.freeze({
      identity: () => callCore(id, "network.identity", {}),
      signTransportChallenge: (providerId, challenge) =>
        callCore(id, "network.signTransportChallenge", { providerId, challenge }),
      nodes: () => callCore(id, "network.nodes", {}),
      localNode: () => callCore(id, "network.localNode", {}),
      reloadTransport: (transportId) => callCore(id, "network.reloadTransport", { transportId }),
      bootstrapNode: (input) => callCore(id, "network.bootstrapNode", input && typeof input === "object" ? input : {}),
    }),
    trust: Object.freeze({
      grant: (input) =>
        callCore(id, "trust.grant", input && typeof input === "object" ? input : {}),
      revoke: (idOrGrantId) =>
        callCore(
          id,
          "trust.revoke",
          typeof idOrGrantId === "string" ? { id: idOrGrantId } : idOrGrantId || {},
        ),
      list: () => callCore(id, "trust.list", {}),
      authorize: (input) =>
        callCore(id, "trust.authorize", input && typeof input === "object" ? input : {}),
      addIssuer: (input) =>
        callCore(id, "trust.addIssuer", input && typeof input === "object" ? input : {}),
    }),
    sessions: Object.freeze({
      create: (input) =>
        callCore(id, "network.createSession", input && typeof input === "object" ? input : {}),
      get: (sessionId) => callCore(id, "network.getSession", { sessionId }),
      list: () => callCore(id, "network.listSessions", {}),
      bind: (input) =>
        callCore(id, "network.bindSession", input && typeof input === "object" ? input : {}),
      plan: (input) =>
        callCore(id, "network.planBinding", input && typeof input === "object" ? input : {}),
      authorize: (input) =>
        callCore(id, "network.authorize", input && typeof input === "object" ? input : {}),
      invokeCapability: (sessionId, slot, request) =>
        callCore(id, "network.invokeCapability", { sessionId, slot, request }),
    }),
    transports: Object.freeze({
      register: registerService("transports", state.transports, []),
    }),
    capabilities: Object.freeze({
      register: registerService("capabilities", state.capabilities, ["invoke"]),
    }),
    placements: Object.freeze({
      register: registerService("placements", state.placements, ["plan"]),
    }),
  });
}

async function disposeState(state) {
  closeChannelsFor(state.entry.id, null, "plugin-disposed");
  const cleanups = state.cleanups.splice(0).reverse();
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      emitLog(state.id, "error", [t("Cleanup failed: {error}", { error: formatArg(error) })]);
    }
  }
  state.handlers.clear();
  state.peer.clear();
  state.panels.clear();
  state.sidebar.clear();
  state.pets.clear();
  state.connections.clear();
  state.settings.clear();
  state.harnesses.clear();
  state.themes.clear();
  state.transports.clear();
  state.capabilities.clear();
  state.placements.clear();
  state.active = false;
}

async function loadPlugin(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id) {
    throw new Error(t("Invalid plugin entry"));
  }
  if (typeof entry.main !== "string" || !entry.main) {
    throw new Error(t("Plugin is missing an entry file"));
  }
  if (plugins.has(entry.id)) throw new Error(t("Plugin already loaded: {id}", { id: entry.id }));
  const state = {
    entry,
    handlers: new Map(),
    peer: new Map(),
    panels: new Map(),
    sidebar: new Map(),
    pets: new Map(),
    connections: new Map(),
    settings: new Map(),
    harnesses: new Map(),
    themes: new Map(),
    transports: new Map(),
    capabilities: new Map(),
    placements: new Map(),
    cleanups: [],
    active: false,
  };
  const ctx = makeContext(state);
  plugins.set(entry.id, state);
  try {
    const mod = await import(pathToFileURL(entry.main).href);
    let activate = mod?.default;
    if (typeof activate !== "function") activate = mod?.activate;
    if (typeof activate !== "function") activate = mod?.apply;
    if (typeof activate !== "function") {
      throw new Error(t("The entry module must export an activate / apply function or a default function"));
    }
    const cleanup = await activate(ctx);
    if (cleanup !== undefined && cleanup !== null && typeof cleanup !== "function") {
      throw new Error(t("activate can only return a cleanup function or undefined"));
    }
    if (typeof cleanup === "function") state.cleanups.push(cleanup);
    state.active = true;
  } catch (error) {
    await disposeState(state);
    plugins.delete(entry.id);
    throw error;
  }
}

async function handleInit(msg) {
  const requestedLocale = matchLocale(msg.locale);
  if (requestedLocale) {
    hostLocale = requestedLocale;
    setHostI18nLocale(requestedLocale);
  }
  const results = [];
  const entries = Array.isArray(msg.plugins) ? msg.plugins : [];
  for (const entry of entries) {
    const id = entry && typeof entry.id === "string" ? entry.id : "";
    try {
      await loadPlugin(entry);
      const loaded = plugins.get(entry.id);
      const summarize = (map) =>
        [...map.values()].map((item) => ({
          id: item.id,
          title: item.title,
          description: item.description,
          ...(item.newConversation ? { newConversation: true } : {}),
          ...(item.form ? { form: true } : {}),
        }));
      results.push({
        id,
        ok: true,
        peer: loaded ? [...loaded.peer.values()].map(({ id, title, placement }) => ({ id, title: title.slice(0, 100), placement })) : [],
        panels: loaded ? summarize(loaded.panels) : [],
        sidebar: loaded ? summarize(loaded.sidebar) : [],
        pets: loaded ? summarize(loaded.pets) : [],
        connections: loaded ? summarize(loaded.connections) : [],
        settings: loaded ? summarize(loaded.settings) : [],
        harnesses: loaded ? [...loaded.harnesses.values()] : [],
        themes: loaded ? [...loaded.themes.values()] : [],
        transports: loaded
          ? [...loaded.transports.values()].map((item) => ({
              id: item.id,
              name: item.title,
              description: item.description,
            }))
          : [],
        capabilities: loaded
          ? [...loaded.capabilities.values()].map((item) => ({
              id: item.id,
              kind: item.kind || item.id,
              title: item.title,
              description: item.description,
            }))
          : [],
        placements: loaded
          ? [...loaded.placements.values()].map((item) => ({
              id: item.id,
              title: item.title,
              description: item.description,
            }))
          : [],
      });
    } catch (error) {
      results.push({
        id,
        ok: false,
        error: error && error.message ? String(error.message) : String(error),
      });
    }
  }
  readySent = true;
  send({ op: "ready", results });
}

async function handleServiceRequest(msg, payload, state, pluginId) {
  const method = msg.method;
  if (method === "transport.start") {
    const transportId = typeof payload.transportId === "string" ? payload.transportId : "";
    const provider = state.transports.get(transportId);
    if (!provider) throw new Error(`Transport not found: ${pluginId}/${transportId}`);
    const env = {
      localNode:
        payload.node && typeof payload.node === "object" && !Array.isArray(payload.node)
          ? payload.node
          : null,
      setNodes: (nodes) =>
        sendStream({
          event: "nodes",
          pluginId,
          transportId,
          nodes: Array.isArray(nodes) ? nodes : [],
        }),
      accept: (remoteNodeId) =>
        createHostChannel({
          pluginId,
          transportId,
          channelId: `hc_${++hostChannelSeq}`,
          remoteNodeId: typeof remoteNodeId === "string" ? remoteNodeId : "",
          incoming: true,
        }),
    };
    provider.env = env;
    if (provider.start) await provider.start(env);
    return true;
  }
  if (method === "transport.stop") {
    const transportId = typeof payload.transportId === "string" ? payload.transportId : "";
    const provider = state.transports.get(transportId);
    if (!provider) return true;
    if (provider.stop) await provider.stop();
    provider.env = null;
    closeChannelsFor(pluginId, transportId, "transport-stopped");
    return true;
  }
  if (method === "transport.listNodes") {
    const transportId = typeof payload.transportId === "string" ? payload.transportId : "";
    const provider = state.transports.get(transportId);
    if (!provider) return [];
    if (!provider.listNodes) return [];
    const nodes = await provider.listNodes();
    return Array.isArray(nodes) ? nodes : [];
  }
  if (method === "transport.dial") {
    const transportId = typeof payload.transportId === "string" ? payload.transportId : "";
    const provider = state.transports.get(transportId);
    if (!provider) throw new Error(`Transport not found: ${pluginId}/${transportId}`);
    if (!provider.dial) throw new Error(`Transport ${transportId} does not support dial`);
    const channelId = typeof payload.channelId === "string" ? payload.channelId : "";
    if (!channelId || channels.has(channelId)) throw new Error("Invalid or duplicate channel id");
    const remoteNodeId =
      typeof payload.remoteNodeId === "string" ? payload.remoteNodeId : "";
    const channel = createHostChannel({
      pluginId,
      transportId,
      channelId,
      remoteNodeId,
      incoming: false,
    });
    try {
      const result = await provider.dial(
        remoteNodeId,
        payload.options && typeof payload.options === "object" ? payload.options : {},
        channel,
      );
      if (result === false) throw new Error("Transport provider refused the connection");
    } catch (error) {
      channel.close();
      throw error;
    }
    return true;
  }
  if (method === "capability.invoke") {
    const capabilityId =
      typeof payload.capabilityId === "string" ? payload.capabilityId : "";
    const capability = state.capabilities.get(capabilityId);
    if (!capability) throw new Error(`Capability not found: ${pluginId}/${capabilityId}`);
    const result = await capability.invoke(
      payload.input && typeof payload.input === "object" ? payload.input : {},
      payload.context && typeof payload.context === "object" ? payload.context : {},
    );
    return result === undefined ? null : result;
  }
  if (method === "fabric.plan") {
    const placementId =
      typeof payload.placementId === "string" ? payload.placementId : "";
    const placement = state.placements.get(placementId);
    if (!placement) throw new Error(`Placement not found: ${pluginId}/${placementId}`);
    const result = await placement.plan(
      payload.input && typeof payload.input === "object" ? payload.input : {},
    );
    return result === undefined ? null : result;
  }
  throw new Error(`Unknown plugin service request: ${String(method)}`);
}

async function handleRequest(msg) {
  const id = msg.id;
  // Requests share the event queue. Let the preview CLI wait for asynchronous
  // handlers even when a plugin contributes no renderable settings.
  if (msg.method === "events.flush") {
    send({ op: "response", id, ok: true, result: true });
    return;
  }
  const payload = msg.payload && typeof msg.payload === "object" ? msg.payload : {};
  try {
    const pluginId = typeof payload.pluginId === "string" ? payload.pluginId : "";
    if (
      msg.method === "transport.start" ||
      msg.method === "transport.stop" ||
      msg.method === "transport.listNodes" ||
      msg.method === "transport.dial" ||
      msg.method === "capability.invoke" ||
      msg.method === "fabric.plan"
    ) {
      const serviceState = plugins.get(pluginId);
      if (!serviceState || !serviceState.active) {
        throw new Error(t("Plugin is not running: {pluginId}", { pluginId }));
      }
      const result = await handleServiceRequest(msg, payload, serviceState, pluginId);
      try {
        JSON.stringify(result === undefined ? null : result);
      } catch {
        throw new Error(t("The page data returned by the plugin cannot be serialized"));
      }
      send({ op: "response", id, ok: true, result: result === undefined ? null : result });
      return;
    }
    const kind = msg.method === "peer.render" || msg.method === "peer.action" ? "peer" :
      msg.method === "sidebar.render" || msg.method === "sidebar.action"
        ? "sidebar"
        : msg.method === "pet.render" || msg.method === "pet.action"
          ? "pets"
          : msg.method === "connections.render" || msg.method === "connections.action"
            ? "connections"
            : msg.method === "settings.render" || msg.method === "settings.action"
              ? "settings"
              : "panels";
    const itemId =
      kind === "sidebar"
        ? typeof payload.sidebarId === "string" && payload.sidebarId
          ? payload.sidebarId
          : "default"
        : kind === "pets"
          ? typeof payload.petId === "string" && payload.petId
            ? payload.petId
            : "default"
          : kind === "connections"
            ? typeof payload.connectionId === "string" && payload.connectionId
              ? payload.connectionId
              : "default"
            : kind === "settings"
              ? typeof payload.settingsId === "string" && payload.settingsId
                ? payload.settingsId
                : "default"
              : typeof payload.panelId === "string" && payload.panelId
                ? payload.panelId
                : "default";
    const state = plugins.get(pluginId);
    if (!state || !state.active) {
      throw new Error(t("Plugin is not running: {pluginId}", { pluginId }));
    }
    const item = state[kind].get(itemId);
    if (!item) {
      const label = contributionKindLabel(kind);
      throw new Error(
        t("{label} not found: {pluginId}/{itemId}", { label, pluginId, itemId }),
      );
    }
    let result;
    if (
      msg.method === "peer.render" ||
      msg.method === "panel.render" ||
      msg.method === "sidebar.render" ||
      msg.method === "pet.render" ||
      msg.method === "connections.render" ||
      msg.method === "settings.render"
    ) {
      result = await item.render(payload.input && typeof payload.input === "object" ? payload.input : {});
    } else if (
      msg.method === "peer.action" ||
      msg.method === "panel.action" ||
      msg.method === "sidebar.action" ||
      msg.method === "pet.action" ||
      msg.method === "connections.action" ||
      msg.method === "settings.action"
    ) {
      if (!item.action) {
        const label = contributionKindLabel(kind);
        throw new Error(
          t("{label} does not support actions: {pluginId}/{itemId}", { label, pluginId, itemId }),
        );
      }
      result = await item.action(
        payload.action && typeof payload.action === "object" ? payload.action : {},
        payload.input && typeof payload.input === "object" ? payload.input : {},
      );
    } else {
      throw new Error(t("Unknown plugin request: {method}", { method: String(msg.method) }));
    }
    const view = result === undefined ? null : result;
    try {
      JSON.stringify(view);
    } catch {
      throw new Error(t("The page data returned by the plugin cannot be serialized"));
    }
    send({ op: "response", id, ok: true, result: view });
  } catch (error) {
    send({
      op: "response",
      id,
      ok: false,
      error: error && error.message ? String(error.message) : String(error),
    });
  }
}

async function dispatchEvent(event, payload) {
  for (const state of [...plugins.values()]) {
    if (!state.active) continue;
    const handlers = state.handlers.get(event);
    if (!handlers || handlers.size === 0) continue;
    for (const handler of [...handlers]) {
      try {
        await handler(payload);
      } catch (error) {
        emitLog(state.entry.id, "error", [
          t("Failed to handle event {event}: {error}", { event, error: formatArg(error) }),
        ]);
      }
    }
  }
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const state of [...plugins.values()]) {
    await disposeState(state);
  }
  plugins.clear();
  for (const entry of pendingCalls.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(t("Plugin host is shutting down")));
  }
  pendingCalls.clear();
  try {
    process.stdin.pause();
  } catch {
    /* ignore */
  }
  process.exit(code);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;
  if (msg.op === "init") enqueue(() => handleInit(msg));
  else if (msg.op === "event") enqueue(() => dispatchEvent(msg.event, msg.payload));
  else if (msg.op === "request") enqueue(() => handleRequest(msg));
  else if (msg.op === "result") handleResult(msg);
  else if (msg.op === "stream") handleCoreStream(msg);
  else if (msg.op === "shutdown") enqueue(() => shutdown(0));
});
rl.on("close", () => {
  void shutdown(0);
});

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
process.on("uncaughtException", (error) => {
  emitLog(null, "error", [`uncaught exception: ${formatArg(error)}`]);
  setTimeout(() => process.exit(1), 20);
});
process.on("unhandledRejection", (reason) => {
  emitLog(null, "error", [`unhandled rejection: ${formatArg(reason)}`]);
});
