const SAMPLE_LIMIT = 8192;
const PREVIEW_MAX_CHARS = 48;

function cleanThoughtLine(raw: string): string {
  let line = raw.trim();
  if (!line) return "";
  line = line.replace(/^>\s*/, "");
  line = line.replace(/^#{1,6}\s*/, "");
  line = line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, "");
  line = line
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "");
  line = line.replace(/^[*_`]+/, "").replace(/[*_`]+$/, "");
  return line.replace(/\s+/g, " ").trim();
}

/**
 * Extract a compact single-line preview from a streamed thought block.
 *
 * DeepSeek Harness streams the full reasoning text, so the collapsed activity
 * row only needs its opening characters. Codex-style agents often emit a
 * short Markdown heading or strong title as the first line; stripping the
 * Markdown markers leaves exactly that title for the row.
 */
export function thoughtPreview(text: string | null | undefined): string {
  if (typeof text !== "string" || !text) return "";
  const sample = text.length > SAMPLE_LIMIT ? text.slice(0, SAMPLE_LIMIT) : text;
  for (const raw of sample.split(/\r?\n/)) {
    const line = cleanThoughtLine(raw);
    if (!line) continue;
    const chars = Array.from(line);
    if (chars.length <= PREVIEW_MAX_CHARS) return line;
    let cut = chars.slice(0, PREVIEW_MAX_CHARS).join("").trimEnd();
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace >= Math.floor(PREVIEW_MAX_CHARS * 0.6)) {
      cut = cut.slice(0, lastSpace).trimEnd();
    }
    return `${cut}…`;
  }
  return "";
}
