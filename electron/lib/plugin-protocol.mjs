// Shared constants between the core plugin manager and the extension host
// process. Keep this file dependency-free: the packaged app copies it next to
// plugin-host.mjs as a standalone resource.

export const PLUGIN_API_VERSION = 1;

export const PLUGIN_EVENTS = Object.freeze([
  "conversation.created",
  "conversation.deleted",
  "conversation.renamed",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "turn.cancelled",
  "message.completed",
]);

export const PLUGIN_EVENT_SET = new Set(PLUGIN_EVENTS);
