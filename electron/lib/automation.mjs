// Local automation bridge used by the disposable QA sandbox.
//
// It is only started when ACP_REMOTE_AUTOMATION_PORT is set and listens on
// 127.0.0.1. Tests and AI agents can inspect the renderer, drive native
// dialogs, read the clipboard, and run local scripts without taking
// screenshots and clicking through the OS UI.

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Automation request body is too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("Automation request body is not valid JSON"));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function dialogOptions(options) {
  if (!options || typeof options !== "object") return {};
  const result = {};
  for (const key of [
    "title",
    "message",
    "detail",
    "type",
    "defaultId",
    "cancelId",
    "name",
    "defaultPath",
  ]) {
    if (options[key] !== undefined) result[key] = options[key];
  }
  if (Array.isArray(options.buttons)) result.buttons = options.buttons.map(String);
  if (Array.isArray(options.properties)) result.properties = options.properties.map(String);
  if (Array.isArray(options.filters)) {
    result.filters = options.filters.map((filter) => ({
      name: String(filter?.name || ""),
      extensions: Array.isArray(filter?.extensions) ? filter.extensions.map(String) : [],
    }));
  }
  return result;
}

export async function createAutomation({
  port = 0,
  dialog,
  shell,
  clipboard,
  getWindow,
  getController,
  getAppInfo = () => ({}),
  quit = () => {},
}) {
  const pendingDialogs = [];
  const shellActions = [];
  let server = null;
  let closing = false;

  function enqueueDialog(kind, options) {
    return new Promise((resolve) => {
      const id = randomUUID();
      const record = {
        id,
        kind,
        options: dialogOptions(options),
        createdAt: new Date().toISOString(),
      };
      pendingDialogs.push({ id, kind, record, resolve });
    });
  }

  const dialogBridge = {
    showOpenDialog(...args) {
      const options = args.length > 1 ? args[1] : args[0];
      return enqueueDialog("open", options);
    },
    showSaveDialog(...args) {
      const options = args.length > 1 ? args[1] : args[0];
      return enqueueDialog("save", options);
    },
    showMessageBox(...args) {
      const options = args.length > 1 ? args[1] : args[0];
      return enqueueDialog("message", options);
    },
    showErrorBox(title, content) {
      const id = randomUUID();
      pendingDialogs.push({
        id,
        kind: "error",
        record: {
          id,
          kind: "error",
          options: { title: String(title ?? ""), message: String(content ?? "") },
          createdAt: new Date().toISOString(),
        },
        resolve: null,
      });
      return undefined;
    },
  };

  const shellBridge = {
    async openExternal(url) {
      shellActions.push({ type: "openExternal", url: String(url), at: new Date().toISOString() });
      if (shellActions.length > 200) shellActions.shift();
    },
    showItemInFolder(path) {
      shellActions.push({ type: "showItemInFolder", path: String(path), at: new Date().toISOString() });
      if (shellActions.length > 200) shellActions.shift();
    },
  };

  function listDialogs() {
    return pendingDialogs.map((item) => item.record);
  }

  function respondDialog(params = {}) {
    let index = -1;
    if (typeof params.id === "string" && params.id) {
      index = pendingDialogs.findIndex((item) => item.id === params.id);
    } else if (typeof params.kind === "string" && params.kind) {
      index = pendingDialogs.findIndex((item) => item.kind === params.kind);
    } else {
      index = pendingDialogs.length ? 0 : -1;
    }
    if (index < 0) throw new Error("没有匹配的待处理原生对话框");
    const [item] = pendingDialogs.splice(index, 1);
    if (item.kind === "error") {
      return { id: item.id, dismissed: true };
    }
    if (item.kind === "message") {
      const buttons = Array.isArray(item.record.options.buttons)
        ? item.record.options.buttons
        : [];
      const requested = params.response ?? params.button ?? item.record.options.defaultId ?? 0;
      const response = Number.isInteger(requested) ? requested : Number(requested);
      if (!Number.isInteger(response) || response < 0 || (buttons.length && response >= buttons.length)) {
        pendingDialogs.splice(index, 0, item);
        throw new Error(`无效的对话框按钮序号：${params.response ?? params.button}`);
      }
      const result = { response, checkboxChecked: Boolean(params.checkboxChecked) };
      item.resolve(result);
      return { id: item.id, result };
    }
    const paths = Array.isArray(params.filePaths)
      ? params.filePaths.map(String)
      : params.filePath
        ? [String(params.filePath)]
        : [];
    const canceled = Boolean(params.canceled) || paths.length === 0;
    if (canceled) {
      const result = { canceled: true, filePaths: [] };
      item.resolve(result);
      return { id: item.id, result };
    }
    if (item.kind === "save") {
      const result = { canceled: false, filePath: paths[0] };
      item.resolve(result);
      return { id: item.id, result };
    }
    const result = { canceled: false, filePaths: paths };
    item.resolve(result);
    return { id: item.id, result };
  }

  function requireWindow() {
    const window = getWindow?.();
    if (!window || window.isDestroyed?.()) throw new Error("主窗口尚未就绪");
    return window;
  }

  function windowInfo(window = getWindow?.()) {
    if (!window || window.isDestroyed?.()) return null;
    return {
      bounds: window.getBounds?.(),
      visible: window.isVisible?.(),
      maximized: window.isMaximized?.(),
      minimized: window.isMinimized?.(),
      focused: window.isFocused?.(),
    };
  }

  const actions = {
    async ping() {
      return { pong: true };
    },
    async info() {
      return {
        ...getAppInfo(),
        pid: process.pid,
        pendingDialogs: pendingDialogs.length,
        window: windowInfo(),
      };
    },
    async eval({ code }) {
      if (typeof code !== "string") throw new Error("eval 需要字符串 code");
      const window = requireWindow();
      const result = await window.webContents.executeJavaScript(code, true);
      return result === undefined ? null : result;
    },
    async screenshot() {
      const window = requireWindow();
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("窗口截图超时（当前桌面可能未显示测试窗口，请使用 DOM/原生命令验收）")), 5000);
      });
      const image = await Promise.race([window.capturePage(), timeout]).finally(() => clearTimeout(timer));
      const size = image.getSize();
      return {
        width: size.width,
        height: size.height,
        base64: image.toPNG().toString("base64"),
      };
    },
    async state() {
      const controller = getController?.();
      if (!controller || typeof controller.getRendererSnapshot !== "function") {
        throw new Error("控制器尚未就绪");
      }
      return controller.getRendererSnapshot();
    },
    async dialogs() {
      return { dialogs: listDialogs() };
    },
    async respond(params) {
      return respondDialog(params);
    },
    async events({ clear = false } = {}) {
      const shellEvents = shellActions.slice();
      if (clear) shellActions.length = 0;
      return { shell: shellEvents };
    },
    async clipboard({ operation, text } = {}) {
      if (!clipboard) throw new Error("当前环境不支持剪贴板");
      if (operation === "read") return { text: await clipboard.readText() };
      if (operation === "write") {
        await clipboard.writeText(String(text ?? ""));
        return { ok: true };
      }
      if (operation === "clear") {
        await clipboard.clear();
        return { ok: true };
      }
      throw new Error("clipboard operation 必须是 read、write 或 clear");
    },
    async input({ event } = {}) {
      if (!event || typeof event !== "object") throw new Error("input 需要有效 event");
      requireWindow().webContents.sendInputEvent(event);
      return { ok: true };
    },
    async window({ operation, ...params } = {}) {
      const window = requireWindow();
      switch (operation) {
        case "show":
          window.show();
          break;
        case "hide":
          window.hide();
          break;
        case "focus":
          window.focus();
          break;
        case "minimize":
          window.minimize();
          break;
        case "maximize":
          window.maximize();
          break;
        case "unmaximize":
          window.unmaximize();
          break;
        case "restore":
          window.restore();
          break;
        case "reload":
          window.webContents.reload();
          break;
        case "setSize":
          window.setSize(Number(params.width), Number(params.height));
          break;
        case "setBounds":
          window.setBounds({
            x: Number(params.x ?? window.getBounds().x),
            y: Number(params.y ?? window.getBounds().y),
            width: Number(params.width ?? window.getBounds().width),
            height: Number(params.height ?? window.getBounds().height),
          });
          break;
        case "close":
          window.close();
          break;
        default:
          throw new Error(`未知窗口操作：${operation}`);
      }
      return { operation, window: windowInfo(window) };
    },
    async quit() {
      setTimeout(() => quit(), 25);
      return { ok: true };
    },
  };

  server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") {
        sendJson(response, 200, {
          ok: true,
          ...getAppInfo(),
          windowReady: Boolean(windowInfo()),
          pendingDialogs: pendingDialogs.length,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/command") {
        const body = await readJsonBody(request);
        const action = typeof body?.action === "string" ? actions[body.action] : null;
        if (!action) throw new Error(`未知自动化操作：${body?.action}`);
        const result = await action(body);
        sendJson(response, 200, { ok: true, result: result === undefined ? null : result });
        return;
      }
      sendJson(response, 404, { ok: false, error: "Not found" });
    } catch (error) {
      sendJson(response, 400, { ok: false, error: error?.message || String(error) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`[automation] listening http://127.0.0.1:${actualPort}`);

  async function close() {
    if (closing) return;
    closing = true;
    for (const item of pendingDialogs.splice(0)) {
      if (item.kind === "message") item.resolve?.({ response: item.record.options.defaultId ?? 0, checkboxChecked: false });
      else if (item.kind === "open" || item.kind === "save") item.resolve?.({ canceled: true, filePaths: [] });
    }
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    dialog: dialogBridge,
    shell: shellBridge,
    close,
  };
}
