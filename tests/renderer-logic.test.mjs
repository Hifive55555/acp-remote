// Pure renderer logic that has no DOM dependency: new-conversation helpers,
// preview file-type/size helpers and the clipboard fallback.
import test from "node:test";
import assert from "node:assert/strict";
import module from "node:module";
import { getLocale, setLocale } from "../src/lib/i18n.ts";
import { copyTextToClipboard } from "../src/lib/clipboard.ts";
import {
  extensionOf,
  fileNameOf,
  formatFileSize,
  isImagePath,
  isMarkdownPath,
  languageForPath,
  languageLabel,
} from "../src/lib/preview.ts";

// src/lib/new-conversation.ts uses an extensionless relative import ("./format")
// that Vite resolves for the renderer. Teach Node's ESM resolver the same .ts
// fallback so the real module can be exercised without bundling it.
const extensionlessTsResolve = {
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error?.code === "ERR_MODULE_NOT_FOUND" &&
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        !/\.[a-z0-9]+$/i.test(specifier)
      ) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
};
if (typeof module.registerHooks === "function") {
  module.registerHooks(extensionlessTsResolve);
} else {
  const loader = `export async function resolve(specifier, context, nextResolve) {
    try { return await nextResolve(specifier, context); }
    catch (error) {
      if (error?.code === "ERR_MODULE_NOT_FOUND" && (specifier.startsWith("./") || specifier.startsWith("../")) && !/\\.[a-z0-9]+$/i.test(specifier)) {
        return nextResolve(specifier + ".ts", context);
      }
      throw error;
    }
  }`;
  module.register(`data:text/javascript,${encodeURIComponent(loader)}`, import.meta.url);
}
const {
  hostWorkspaceDraftKey,
  peerWorkspaceDraftKey,
  pendingWorkspaceGroupKey,
  sendFirstPrompt,
} = await import("../src/lib/new-conversation.ts");

function withLocale(locale) {
  const previous = getLocale();
  setLocale(locale);
  return () => setLocale(previous);
}

test("new-conversation: hostWorkspaceDraftKey keys local paths across hosts and trims trailing separators", () => {
  assert.deepEqual(JSON.parse(hostWorkspaceDraftKey({ localWorkspace: " /home/me/proj/// " })), [
    "local",
    "/home/me/proj",
  ]);
  assert.deepEqual(
    JSON.parse(hostWorkspaceDraftKey({ filesSide: "A", localWorkspace: "C:\\work\\proj\\\\" })),
    ["local", "C:\\work\\proj"],
  );
  assert.deepEqual(JSON.parse(hostWorkspaceDraftKey({ localWorkspace: "/home/me/proj/" })), [
    "local",
    "/home/me/proj",
  ]);
  for (const options of [
    {},
    { localWorkspace: undefined },
    { localWorkspace: null },
    { localWorkspace: "   " },
  ]) {
    assert.deepEqual(JSON.parse(hostWorkspaceDraftKey(options)), ["local", ""]);
  }

  const base = hostWorkspaceDraftKey({ filesSide: "A", localWorkspace: "/work/app" });
  assert.equal(
    hostWorkspaceDraftKey({ filesSide: "A", profileId: "p1", localWorkspace: "/work/app" }),
    base,
  );
  assert.equal(
    hostWorkspaceDraftKey({
      filesSide: "A",
      profileId: "p2",
      remoteWorkspace: "/other",
      localWorkspace: "/work/app",
    }),
    base,
  );
});

test("new-conversation: hostWorkspaceDraftKey keeps B-side remote paths scoped by profile", () => {
  assert.deepEqual(
    JSON.parse(
      hostWorkspaceDraftKey({
        filesSide: "B",
        profileId: "profile-1",
        remoteWorkspace: " /srv/app/// ",
        localWorkspace: "/ignored/local",
      }),
    ),
    ["remote", "profile-1", "/srv/app"],
  );
  assert.deepEqual(
    JSON.parse(hostWorkspaceDraftKey({ filesSide: "B", remoteWorkspace: "/srv/app/" })),
    ["remote", "", "/srv/app"],
  );
  assert.deepEqual(JSON.parse(hostWorkspaceDraftKey({ filesSide: "B", profileId: "p1" })), [
    "remote",
    "p1",
    "",
  ]);
  assert.notEqual(
    hostWorkspaceDraftKey({ filesSide: "B", profileId: "p1", remoteWorkspace: "/srv/app" }),
    hostWorkspaceDraftKey({ filesSide: "B", profileId: "p2", remoteWorkspace: "/srv/app" }),
  );
  assert.notEqual(
    hostWorkspaceDraftKey({ filesSide: "B", profileId: "p1", remoteWorkspace: "/srv/app" }),
    hostWorkspaceDraftKey({ filesSide: "A", profileId: "p1", localWorkspace: "/srv/app" }),
  );
});

test("new-conversation: peerWorkspaceDraftKey and pendingWorkspaceGroupKey follow host grouping", () => {
  assert.deepEqual(JSON.parse(peerWorkspaceDraftKey("peer-1", "ws-2")), ["peer", "peer-1", "ws-2"]);
  assert.deepEqual(
    JSON.parse(peerWorkspaceDraftKey('peer "odd"', "ws/with/slashes")),
    ["peer", 'peer "odd"', "ws/with/slashes"],
  );
  assert.notEqual(peerWorkspaceDraftKey("peer-1", "ws-1"), peerWorkspaceDraftKey("peer-2", "ws-1"));
  assert.notEqual(peerWorkspaceDraftKey("peer-1", "ws-1"), peerWorkspaceDraftKey("peer-1", "ws-2"));

  assert.equal(
    pendingWorkspaceGroupKey({ peerId: "peer-1", workspaceId: "ws 2", workspacePath: "/ignored" }),
    "peer:peer-1|ws 2",
  );
  assert.equal(
    pendingWorkspaceGroupKey({ peerId: "peer-1", workspacePath: "/home/me/proj/", local: true }),
    "local:local|/home/me/proj",
  );
  assert.equal(
    pendingWorkspaceGroupKey({
      workspaceId: "ws-1",
      workspacePath: "/srv/app//",
      profileId: "p1",
    }),
    "local:p1|/srv/app",
  );
  assert.equal(pendingWorkspaceGroupKey({ workspacePath: "/srv/app", local: false }), "local:|/srv/app");
  assert.equal(
    pendingWorkspaceGroupKey({
      workspacePath: "C:\\work\\proj\\",
      profileId: "p1",
      local: false,
    }),
    "local:p1|C:/work/proj",
  );
  assert.equal(
    pendingWorkspaceGroupKey({ workspacePath: "C:\\", profileId: "p1", local: false }),
    "local:p1|C:/",
  );
  assert.equal(pendingWorkspaceGroupKey({ workspacePath: "/srv/app", local: true, profileId: "p1" }), "local:local|/srv/app");
  assert.equal(pendingWorkspaceGroupKey({}), null);
  assert.equal(pendingWorkspaceGroupKey({ workspacePath: "", local: true }), null);
  assert.equal(pendingWorkspaceGroupKey({ workspacePath: undefined, profileId: "p1" }), null);
  assert.equal(pendingWorkspaceGroupKey({ peerId: "peer-1" }), null);
});

test("new-conversation: sendFirstPrompt creates once, signals the created id and sends the first prompt", async () => {
  const calls = [];
  const attachments = [{ id: "attachment-1" }];
  const result = await sendFirstPrompt(
    async () => {
      calls.push("create");
      return { ok: true, id: "conv-1", ignored: "create-extra" };
    },
    async (id, text, receivedAttachments) => {
      calls.push(["send", id, text, receivedAttachments]);
      return { ok: true, queued: true, id: "sent-id" };
    },
    "  hello  ",
    attachments,
    (id) => {
      calls.push(["created", id]);
    },
  );
  assert.deepEqual(result, { ok: true, queued: true, id: "conv-1" });
  assert.deepEqual(calls, [
    "create",
    ["created", "conv-1"],
    ["send", "conv-1", "  hello  ", attachments],
  ]);
  assert.equal(calls[2][3], attachments);

  const minimal = await sendFirstPrompt(
    async () => ({ ok: true, id: "conv-2" }),
    async (id, text, receivedAttachments) => ({
      ok: true,
      id,
      text,
      attachments: receivedAttachments ?? null,
    }),
    "hi",
  );
  assert.deepEqual(minimal, { ok: true, id: "conv-2", text: "hi", attachments: null });
});

test("new-conversation: sendFirstPrompt stops without sending when creation fails or has no id", async () => {
  const calls = [];
  const failed = await sendFirstPrompt(
    async () => {
      calls.push("create");
      return { ok: false, error: "create failed", errorCode: "E_CREATE", detail: 1 };
    },
    async () => {
      calls.push("send");
      return { ok: true };
    },
    "hello",
    undefined,
    () => calls.push("created"),
  );
  assert.deepEqual(failed, { ok: false, error: "create failed", errorCode: "E_CREATE", detail: 1 });
  assert.deepEqual(calls, ["create"]);

  let createdCalls = 0;
  const missingId = await sendFirstPrompt(
    async () => ({ ok: true, warning: "no id" }),
    async () => {
      calls.push("send");
      return { ok: true };
    },
    "hello",
    undefined,
    () => {
      createdCalls += 1;
    },
  );
  assert.deepEqual(missingId, { ok: false, warning: "no id" });
  assert.equal(createdCalls, 0);
  assert.deepEqual(calls, ["create"]);

  const okFalseWithId = await sendFirstPrompt(
    async () => ({ ok: false, id: "conv-bad", error: "nope" }),
    async () => {
      calls.push("send");
      return { ok: true };
    },
    "hello",
    undefined,
    () => {
      createdCalls += 1;
    },
  );
  assert.deepEqual(okFalseWithId, { ok: false, id: "conv-bad", error: "nope" });
  assert.equal(createdCalls, 0);
  assert.deepEqual(calls, ["create"]);
});

test("new-conversation: sendFirstPrompt keeps the created id when sending fails", async () => {
  const created = [];
  let sendCalls = 0;
  const result = await sendFirstPrompt(
    async () => ({ ok: true, id: "conv-3" }),
    async (id) => {
      sendCalls += 1;
      assert.equal(id, "conv-3");
      return { ok: false, error: "send failed", errorCode: "E_SEND" };
    },
    "draft text",
    [],
    (id) => created.push(id),
  );
  assert.deepEqual(result, { ok: false, error: "send failed", errorCode: "E_SEND", id: "conv-3" });
  assert.deepEqual(created, ["conv-3"]);
  assert.equal(sendCalls, 1);

  const sentWithOtherId = await sendFirstPrompt(
    async () => ({ ok: true, id: "conv-4" }),
    async () => ({ ok: false, id: "different-id", error: "failed" }),
    "text",
  );
  assert.equal(sentWithOtherId.id, "conv-4");
});

test("new-conversation: sendFirstPrompt surfaces thrown exceptions and preserves the created id", async () => {
  const createError = await sendFirstPrompt(
    async () => {
      throw new Error("create exploded");
    },
    async () => ({ ok: true }),
    "hello",
  );
  assert.deepEqual(createError, { ok: false, id: undefined, error: "create exploded" });

  const createStringError = await sendFirstPrompt(
    async () => {
      throw "raw create failure";
    },
    async () => ({ ok: true }),
    "hello",
  );
  assert.deepEqual(createStringError, { ok: false, id: undefined, error: "raw create failure" });

  const created = [];
  const sendError = await sendFirstPrompt(
    async () => ({ ok: true, id: "conv-5" }),
    async () => {
      throw new Error("send exploded");
    },
    "hello",
    undefined,
    (id) => created.push(id),
  );
  assert.deepEqual(sendError, { ok: false, id: "conv-5", error: "send exploded" });
  assert.deepEqual(created, ["conv-5"]);

  let sendCalls = 0;
  const callbackError = await sendFirstPrompt(
    async () => ({ ok: true, id: "conv-6" }),
    async () => {
      sendCalls += 1;
      return { ok: true };
    },
    "hello",
    undefined,
    () => {
      throw new Error("callback failed");
    },
  );
  assert.deepEqual(callbackError, { ok: false, id: "conv-6", error: "callback failed" });
  assert.equal(sendCalls, 0);
});

test("preview: fileNameOf and extensionOf handle paths and dotfiles", () => {
  assert.equal(fileNameOf("dir/sub/file.TXT"), "file.TXT");
  assert.equal(fileNameOf("file"), "file");
  assert.equal(fileNameOf(""), "");
  assert.equal(fileNameOf("a/b/"), "a/b/");
  assert.equal(fileNameOf("C:\\dir\\file.ts"), "C:\\dir\\file.ts");

  assert.equal(extensionOf("dir/sub/file.TS"), "ts");
  assert.equal(extensionOf("C:\\dir\\file.ts"), "ts");
  assert.equal(extensionOf("archive.tar.gz"), "gz");
  assert.equal(extensionOf(".gitignore"), "");
  assert.equal(extensionOf("dir.v1/file"), "");
  assert.equal(extensionOf("file."), "");
  assert.equal(extensionOf("file"), "");
});

test("preview: languageForPath maps extensions and special filenames", () => {
  const expected = {
    "a.ts": "typescript",
    "a.TSX": "typescript",
    "a.mts": "typescript",
    "a.cts": "typescript",
    "a.js": "javascript",
    "a.jsx": "javascript",
    "a.mjs": "javascript",
    "a.cjs": "javascript",
    "a.py": "python",
    "a.pyw": "python",
    "a.h": "c",
    "a.c": "c",
    "a.cc": "cpp",
    "a.cpp": "cpp",
    "a.cxx": "cpp",
    "a.hpp": "cpp",
    "a.cs": "csharp",
    "a.css": "css",
    "a.diff": "diff",
    "a.go": "go",
    "a.gql": "graphql",
    "a.graphql": "graphql",
    "a.ini": "ini",
    "a.java": "java",
    "a.json": "json",
    "a.jsonc": "json",
    "a.kt": "kotlin",
    "a.kts": "kotlin",
    "a.less": "less",
    "a.lua": "lua",
    "a.md": "markdown",
    "a.markdown": "markdown",
    "a.mdx": "markdown",
    "a.php": "php",
    "a.pl": "perl",
    "a.r": "r",
    "a.rb": "ruby",
    "a.rs": "rust",
    "a.scss": "scss",
    "a.bash": "bash",
    "a.sh": "bash",
    "a.zsh": "bash",
    "a.sql": "sql",
    "a.swift": "swift",
    "a.toml": "ini",
    "a.vb": "vbnet",
    "a.vue": "xml",
    "a.html": "xml",
    "a.htm": "xml",
    "a.xhtml": "xml",
    "a.svg": "xml",
    "a.xml": "xml",
    "a.yaml": "yaml",
    "a.yml": "yaml",
    "a.wasm": "wasm",
    "a.unknown": null,
    "LICENSE": null,
    "": null,
  };
  for (const [path, language] of Object.entries(expected)) {
    assert.equal(languageForPath(path), language, path);
  }
  assert.equal(languageForPath("Makefile"), "makefile");
  assert.equal(languageForPath("makefile"), "makefile");
  assert.equal(languageForPath("dir/GNUmakefile"), "makefile");
  assert.equal(languageForPath("dir/Makefile.ts"), "typescript");
  assert.equal(languageForPath("Dockerfile"), null);
  assert.equal(languageForPath("CMakeLists.txt"), null);
});

test("preview: languageLabel, isMarkdownPath and isImagePath identify file kinds", () => {
  for (const [language, label] of [
    ["javascript", "JavaScript"],
    ["typescript", "TypeScript"],
    ["cpp", "C++"],
    ["csharp", "C#"],
    ["bash", "Shell"],
    ["xml", "HTML / XML"],
    ["makefile", "Makefile"],
    ["json", "JSON"],
    ["wasm", "wasm"],
    ["custom-language", "custom-language"],
  ]) {
    assert.equal(languageLabel(language), label, language);
  }
  const restoreEn = withLocale("en");
  try {
    assert.equal(languageLabel(null), "Text");
    assert.equal(languageLabel(""), "Text");
  } finally {
    restoreEn();
  }
  const restoreZh = withLocale("zh-CN");
  try {
    assert.equal(languageLabel(null), "文本");
  } finally {
    restoreZh();
  }

  for (const path of ["README.md", "docs/a.markdown", "x.mdx", "A.MD", "dir/file.Markdown"]) {
    assert.equal(isMarkdownPath(path), true, path);
  }
  for (const path of ["a.mkd", "a.txt", "a.html", "README", ".md", "dir.md/file.txt"]) {
    assert.equal(isMarkdownPath(path), false, path);
  }

  for (const path of [
    "a.png",
    "a.JPG",
    "a.jpeg",
    "a.gif",
    "a.webp",
    "a.bmp",
    "a.ico",
    "a.avif",
    "a.svg",
    "dir/photo.PNG",
  ]) {
    assert.equal(isImagePath(path), true, path);
  }
  for (const path of ["a.tiff", "a.pdf", "a.txt", "README", "a.png.txt", "dir.png/file"]) {
    assert.equal(isImagePath(path), false, path);
  }
});

test("preview: formatFileSize formats byte counts with sensible precision", () => {
  for (const value of [null, undefined, NaN, Infinity, -Infinity, -1, -1024]) {
    assert.equal(formatFileSize(value), "—", String(value));
  }
  assert.equal(formatFileSize(0), "0 B");
  assert.equal(formatFileSize(1), "1 B");
  assert.equal(formatFileSize(512), "512 B");
  assert.equal(formatFileSize(1023), "1023 B");
  assert.equal(formatFileSize(1024), "1.0 KB");
  assert.equal(formatFileSize(1536), "1.5 KB");
  assert.equal(formatFileSize(99 * 1024), "99.0 KB");
  assert.equal(formatFileSize(100 * 1024), "100 KB");
  assert.equal(formatFileSize(1024 * 1024), "1.0 MB");
  assert.equal(formatFileSize(1.5 * 1024 * 1024), "1.5 MB");
  assert.equal(formatFileSize(250 * 1024 * 1024), "250 MB");
  assert.equal(formatFileSize(1024 ** 3), "1.0 GB");
  assert.equal(formatFileSize(2.5 * 1024 ** 3), "2.5 GB");
  assert.equal(formatFileSize(2048 * 1024 ** 3), "2048 GB");
});

async function withGlobals(overrides, fn) {
  const keys = ["navigator", "document"];
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    for (const key of keys) {
      if (Object.hasOwn(overrides, key)) {
        if (overrides[key] === undefined) {
          delete globalThis[key];
        } else {
          Object.defineProperty(globalThis, key, {
            value: overrides[key],
            configurable: true,
            writable: true,
          });
        }
      }
    }
    return await fn();
  } finally {
    for (const key of keys) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function fakeDocument({ execCommand = () => true, createElementError, appendChildError } = {}) {
  const calls = [];
  const areas = [];
  const doc = {
    body: {
      appendChild(node) {
        calls.push(["appendChild", node]);
        if (appendChildError) throw appendChildError;
      },
    },
    createElement(tag) {
      calls.push(["createElement", tag]);
      if (createElementError) throw createElementError;
      const area = {
        value: "",
        style: {},
        selected: false,
        removed: false,
        select() {
          calls.push(["select", this.value]);
          this.selected = true;
        },
        remove() {
          calls.push(["remove", this.value]);
          this.removed = true;
        },
      };
      areas.push(area);
      return area;
    },
    execCommand(command) {
      calls.push(["execCommand", command]);
      return typeof execCommand === "function" ? execCommand(command) : execCommand;
    },
  };
  return { doc, calls, areas };
}

test("clipboard: prefers navigator.clipboard.writeText and returns true", async () => {
  const calls = [];
  const clipboard = {
    async writeText(text) {
      calls.push(text);
    },
  };
  const result = await withGlobals({ navigator: { clipboard } }, () => copyTextToClipboard("  copy me  "));
  assert.equal(result, true);
  assert.deepEqual(calls, ["  copy me  "]);
});

test("clipboard: falls back to execCommand when navigator.clipboard rejects", async () => {
  const clipboardCalls = [];
  const { doc, calls, areas } = fakeDocument({
    execCommand(command) {
      return command === "copy";
    },
  });
  const result = await withGlobals(
    {
      navigator: {
        clipboard: {
          writeText(text) {
            clipboardCalls.push(text);
            return Promise.reject(new Error("permission denied"));
          },
        },
      },
      document: doc,
    },
    () => copyTextToClipboard("fallback text"),
  );
  assert.equal(result, true);
  assert.deepEqual(clipboardCalls, ["fallback text"]);
  assert.equal(areas.length, 1);
  const area = areas[0];
  assert.equal(area.value, "fallback text");
  assert.equal(area.style.position, "fixed");
  assert.equal(area.style.opacity, "0");
  assert.equal(area.selected, true);
  assert.equal(area.removed, true);
  assert.deepEqual(
    calls.map((entry) => entry[0]),
    ["createElement", "appendChild", "select", "execCommand", "remove"],
  );
  assert.equal(calls[0][1], "textarea");
  assert.equal(calls[1][1], area);
  assert.deepEqual(calls[3], ["execCommand", "copy"]);
});

test("clipboard: propagates execCommand false and catches fallback exceptions", async () => {
  const { doc } = fakeDocument({ execCommand: () => false });
  const failed = await withGlobals(
    {
      navigator: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } },
      document: doc,
    },
    () => copyTextToClipboard("text"),
  );
  assert.equal(failed, false);

  const createThrows = fakeDocument({ createElementError: new Error("no document") });
  assert.equal(
    await withGlobals(
      {
        navigator: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } },
        document: createThrows.doc,
      },
      () => copyTextToClipboard("text"),
    ),
    false,
  );

  const appendThrows = fakeDocument({ appendChildError: new Error("no body") });
  assert.equal(
    await withGlobals(
      {
        navigator: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } },
        document: appendThrows.doc,
      },
      () => copyTextToClipboard("text"),
    ),
    false,
  );

  const execThrows = fakeDocument({
    execCommand: () => {
      throw new Error("exec unavailable");
    },
  });
  assert.equal(
    await withGlobals(
      {
        navigator: { clipboard: { writeText: () => Promise.reject(new Error("denied")) } },
        document: execThrows.doc,
      },
      () => copyTextToClipboard("text"),
    ),
    false,
  );

  assert.equal(
    await withGlobals({ navigator: undefined, document: undefined }, () => copyTextToClipboard("text")),
    false,
  );
  // A synchronous throw from writeText is also handled by the fallback.
  const { doc: syncDoc } = fakeDocument({ execCommand: () => true });
  assert.equal(
    await withGlobals(
      {
        navigator: {
          clipboard: {
            writeText() {
              throw new Error("sync failure");
            },
          },
        },
        document: syncDoc,
      },
      () => copyTextToClipboard("text"),
    ),
    true,
  );
});
