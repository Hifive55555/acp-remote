// Official example plugin: derive a short conversation title from the first
// user message. It uses only local text, no model call and no network access.

function deriveTitle(text) {
  const firstLine = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return "";
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 40) return collapsed;
  return `${collapsed.slice(0, 39)}…`;
}

export default async function activate(ctx) {
  ctx.on("message.completed", async (event) => {
    if (!event?.message || event.message.role !== "user") return;
    if (event.conversation?.titleSource !== "default") return;
    const title = deriveTitle(event.message.text);
    if (!title) return;
    const result = await ctx.conversations.rename(event.conversation.id, title);
    if (result && result.ok === false) {
      ctx.logger.warn(`自动标题失败：${result.error}`);
    }
  });
}
