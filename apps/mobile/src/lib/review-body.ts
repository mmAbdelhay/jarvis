// Pull-request comment bodies on the phone (Reviews, Task 15): the same pre-pass
// and collapse rules as the laptop's review-markdown.ts, then MarkdownText.
// Bodies are untrusted: nothing here builds markup, and MarkdownText opens only
// https links.

/** A body longer than this many characters collapses. */
export const REVIEW_COLLAPSE_CHARS = 1_200;
/** …or with more lines than this. */
export const REVIEW_COLLAPSE_LINES = 20;
const COMMENT_MAX = 10_000;

function dropHtmlComments(raw: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = raw.indexOf("<!--", at);
    if (open === -1) return out + raw.slice(at);
    out += raw.slice(at, open);
    const close = raw.indexOf("-->", open + 4);
    if (close === -1 || close - open > COMMENT_MAX) return out; // unclosed: runs to the end
    at = close + 3;
  }
}

const TAG_KEPT_TEXT = /<\/?(?:details|summary|sub|sup)(?:\s[^<>]*)?>/gi;
const TAG_BREAK = /<br\s*\/?>/gi;

function fenceTables(text: string): string {
  const out: string[] = [];
  let inFence = false;
  let inTable = false;
  for (const line of text.split("\n")) {
    const fence = /^\s*(?:```|~~~)(.*)$/.exec(line);
    if (fence) {
      if (inTable) {
        out.push("```");
        inTable = false;
      }
      inFence = !inFence;
      // MarkdownText only knows column-0 backtick fences.
      out.push(`\`\`\`${fence[1] ?? ""}`);
      continue;
    }
    const row = !inFence && line.trimStart().startsWith("|");
    if (row && !inTable) {
      out.push("```");
      inTable = true;
    } else if (!row && inTable) {
      out.push("```");
      inTable = false;
    }
    out.push(row ? line.trim() : line);
  }
  if (inTable) out.push("```");
  return out.join("\n");
}

/** GitHub flavoured text → what MarkdownText understands. */
export function reviewBodyText(raw: string): string {
  const text = dropHtmlComments(raw).replace(TAG_BREAK, "\n").replace(TAG_KEPT_TEXT, "");
  return fenceTables(text);
}

/** A ```suggestion fence becomes a plain fence under a bold label. */
export function labelSuggestions(text: string, label: string): string {
  return text.replace(/^(\s*)(```|~~~)suggestion[^\n]*$/gm, `$1**${label}**\n$1$2`);
}

/** The visible part of a body, and whether there is more (a bot is one line, so no text). */
export function collapsedBody(
  raw: string,
  expanded: boolean,
  isBot: boolean,
): { text: string; more: boolean } {
  const text = reviewBodyText(raw).trim();
  const lines = text.split("\n");
  const long = text.length > REVIEW_COLLAPSE_CHARS || lines.length > REVIEW_COLLAPSE_LINES;
  const collapsible = isBot || long;
  if (!collapsible || expanded) return { text, more: collapsible };
  if (isBot) return { text: "", more: true };
  const byLines =
    lines.length > REVIEW_COLLAPSE_LINES ? lines.slice(0, REVIEW_COLLAPSE_LINES).join("\n") : text;
  return { text: byLines.slice(0, REVIEW_COLLAPSE_CHARS), more: true };
}
