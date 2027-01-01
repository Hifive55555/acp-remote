import mobile from "./mobile.ts";
import tutorial from "./tutorial.ts";
// Chinese (Simplified) catalogue. Keys are the English source strings used by
// `t(...)`; values are the Chinese copy. Every group lives in its own file so
// translations can be maintained without touching unrelated UI code.
import app from "./app.ts";
import sidebar from "./sidebar.ts";
import conversation from "./conversation.ts";
import newConversation from "./new-conversation.ts";
import preview from "./preview.ts";
import plugins from "./plugins.ts";
import peers from "./peers.ts";
import notifications from "./notifications.ts";
import lib from "./lib.ts";
import demo from "./demo.ts";
import shortcuts from "./shortcuts.ts";
import git from "./git.ts";

export const zhCN: Record<string, string> = {
  ...app,
  ...tutorial,
  ...sidebar,
  ...conversation,
  ...newConversation,
  ...preview,
  ...plugins,
  ...peers,
  ...notifications,
  ...lib,
  ...demo,
  ...mobile,
  ...shortcuts,
  ...git,
};
