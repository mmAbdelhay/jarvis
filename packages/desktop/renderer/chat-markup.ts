// People chat's message format (beta 2): a small, Markdown-like markup that is stored and sent as
// plain text, so a phone or an older Jarvis shows it readably as it is.
//
//   **bold**  *italic* or _italic_  __underline__  ~~strike~~  `code`  ```lang\ncode block```
//   [label](https://…)  bare https://… links  @login mentions
//   "- " / "* " bulleted lists, "1. " numbered lists, "> " quotes
//
// Rendering is strict, because every message is a contact's untrusted text: the text is parsed
// into a small tree, and the tree is built with createElement and textContent only. Nothing a
// peer wrote ever becomes HTML or an attribute other than a checked link: a link is kept only
// for http(s) without credentials, and a click on it never navigates the window — it goes to
// the caller's guarded open-external path. The tree is capped in depth and size.
import { cleanText } from "./collab-text.js";
import { SHORTCODES } from "./emoji-data.js";

export type Inline =
  | { t: "text"; v: string }
  | { t: "b" | "i" | "u" | "s"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "mention"; login: string };

export type Block =
  | { t: "p"; lines: Inline[][] }
  | { t: "pre"; lang: string; v: string }
  | { t: "quote"; lines: Inline[][] }
  | { t: "ul"; items: Inline[][] }
  | { t: "ol"; start: number; items: Inline[][] };

export const MAX_DEPTH = 4;
export const MAX_NODES = 2_000;
const HREF_MAX = 2_048;
const LOGIN = "[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}";
// Sticky, bounded patterns: each is tried at one position and reads at most a fixed number of
// characters, so the inline scan stays linear in the text.
const MENTION_AT = new RegExp(`@(${LOGIN})(?![A-Za-z0-9_-])`, "y");
const URL_AT = /https?:\/\/[^\s<>"`]{1,2048}/iy;
const LINK_AT = /\[([^\]\n]{1,300})\]\(([^)\s]{1,2048})\)/y;
const WORD = /[\p{L}\p{N}_]/u;
const SPACE = /\s/;
/** A Slack-style `:shortcode:` (an older Jarvis or a phone sends them as text). */
const SHORTCODE_AT = /:([a-z0-9_+-]{1,32}):/y;

/** Only this much of a message is parsed as markup; anything after it is shown as plain text. */
export const MARKUP_MAX_CHARS = 8_000;

/** The URL a link may open: http(s) only, no credentials; undefined for anything else. */
export function safeHref(raw: string): string | undefined {
  if (raw.length > HREF_MAX) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  if (u.username !== "" || u.password !== "") return undefined;
  return u.toString();
}

/** Trailing punctuation is not part of a bare URL ("see https://x.dev."). One pass. */
function trimUrl(url: string): string {
  let opens = 0;
  let closes = 0;
  for (const ch of url) {
    if (ch === "(") opens++;
    else if (ch === ")") closes++;
  }
  let end = url.length;
  while (end > 0 && ".,;:!?'\")]".includes(url[end - 1] as string)) {
    if (url[end - 1] === ")") {
      if (opens >= closes) break;
      closes--;
    }
    end--;
  }
  return url.slice(0, end);
}

type Budget = { nodes: number };

type Kind = "b" | "i" | "u" | "s";
const PAIRS: readonly [string, Kind][] = [
  ["**", "b"],
  ["__", "u"],
  ["~~", "s"],
  ["*", "i"],
  ["_", "i"],
];

/**
 * One line, scanned once: for each delimiter the positions where it may close a span (content
 * not space-padded at its end, a single * or _ not part of a double one, a closing _ not inside
 * a word), and every backtick. A span's closer is then a binary search, never a rescan.
 */
type LineIndex = { line: string; closers: Map<string, number[]>; ticks: number[] };

function indexLine(line: string): LineIndex {
  const closers = new Map<string, number[]>(PAIRS.map(([d]) => [d, []]));
  const ticks: number[] = [];
  for (let j = 0; j < line.length; j++) {
    const ch = line[j] as string;
    if (ch === "`") {
      ticks.push(j);
      continue;
    }
    if (ch !== "*" && ch !== "_" && ch !== "~") continue;
    if (j === 0 || SPACE.test(line[j - 1] as string)) continue;
    const next = line[j + 1];
    for (const [d] of PAIRS) {
      if (!line.startsWith(d, j)) continue;
      if (d.length === 1 && next === d) continue;
      const after = line[j + d.length];
      if (d === "_" && after !== undefined && WORD.test(after)) continue;
      closers.get(d)?.push(j);
    }
  }
  return { line, closers, ticks };
}

/** The first value in sorted `list` that is ≥ `min`, or -1. */
function firstAtLeast(list: number[], min: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((list[mid] as number) < min) lo = mid + 1;
    else hi = mid;
  }
  return lo < list.length ? (list[lo] as number) : -1;
}

function parseRange(
  ix: LineIndex,
  from: number,
  to: number,
  depth: number,
  budget: Budget,
): Inline[] {
  const s = ix.line;
  const out: Inline[] = [];
  let buf = "";
  const flush = (): void => {
    if (buf !== "") out.push({ t: "text", v: buf });
    buf = "";
  };
  const push = (node: Inline): void => {
    flush();
    budget.nodes++;
    out.push(node);
  };
  let i = from;
  while (i < to) {
    if (budget.nodes >= MAX_NODES) {
      buf += s.slice(i, to);
      break;
    }
    const ch = s[i] as string;
    const prev = i === 0 ? "" : (s[i - 1] as string);
    if (ch === "`") {
      const j = firstAtLeast(ix.ticks, i + 1);
      if (j > i + 1 && j < to) {
        push({ t: "code", v: s.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
    }
    if (ch === "[") {
      LINK_AT.lastIndex = i;
      const m = LINK_AT.exec(s);
      const href = m && i + m[0].length <= to ? safeHref(m[2] as string) : undefined;
      if (m && href) {
        const labelEnd = i + 1 + (m[1] as string).length;
        push({
          t: "link",
          href,
          c:
            depth < MAX_DEPTH
              ? parseRange(ix, i + 1, labelEnd, depth + 1, budget)
              : [{ t: "text", v: m[1] as string }],
        });
        i += m[0].length;
        continue;
      }
    }
    if ((ch === "h" || ch === "H") && !WORD.test(prev)) {
      URL_AT.lastIndex = i;
      const m = URL_AT.exec(s);
      if (m) {
        const url = trimUrl(m[0].slice(0, to - i));
        const href = url === "" ? undefined : safeHref(url);
        if (href) {
          push({ t: "link", href, c: [{ t: "text", v: url }] });
          i += url.length;
          continue;
        }
      }
    }
    if (ch === ":") {
      SHORTCODE_AT.lastIndex = i;
      const m = SHORTCODE_AT.exec(s);
      const emoji = m && i + m[0].length <= to ? SHORTCODES.get(m[1] as string) : undefined;
      if (m && emoji !== undefined) {
        buf += emoji;
        i += m[0].length;
        continue;
      }
    }
    if (ch === "@" && !WORD.test(prev) && prev !== "@") {
      MENTION_AT.lastIndex = i;
      const m = MENTION_AT.exec(s);
      if (m && i + m[0].length <= to) {
        push({ t: "mention", login: (m[1] as string).toLowerCase() });
        i += m[0].length;
        continue;
      }
    }
    if (depth < MAX_DEPTH && (ch === "*" || ch === "_" || ch === "~")) {
      let done = false;
      for (const [delim, kind] of PAIRS) {
        if (!s.startsWith(delim, i)) continue;
        // `_` opens only at a word boundary, so snake_case_names stay text.
        if (delim[0] === "_" && WORD.test(prev)) continue;
        const start = i + delim.length;
        // Content must not start with a space.
        if (start >= to || SPACE.test(s[start] as string)) continue;
        const end = firstAtLeast(ix.closers.get(delim) ?? [], start + 1);
        if (end === -1 || end + delim.length > to) continue;
        push({ t: kind, c: parseRange(ix, start, end, depth + 1, budget) });
        i = end + delim.length;
        done = true;
        break;
      }
      if (done) continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

/** One line of inline markup. Linear: each delimiter's closer comes from the line's index. */
export function parseInline(s: string, depth = 0, budget: Budget = { nodes: 0 }): Inline[] {
  const line = s.includes("\n") ? s.replace(/\n/g, " ") : s;
  return parseRange(indexLine(line), 0, line.length, depth, budget);
}

const UL = /^\s{0,3}[-*•]\s+(.*)$/;
const OL = /^\s{0,3}(\d{1,4})[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const FENCE_OPEN = /^```([^`\n]*)$/;

/** Machine marker lines (`jarvis-<kind>:<value>`, e.g. the shared-todos marker) are for programs,
 *  not readers: every such line is hidden wherever text is shown (bubbles, previews, notifications).
 *  The same rule is copied in the laptop renderer and the phone (chat-markup.ts). */
const MARKER_LINE_RE = /^jarvis-[a-z][a-z-]{0,30}:\S*$/;

export function hideMarkerLines(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => !MARKER_LINE_RE.test(line))
    .join("\n");
}

/** A message with text that is nothing but marker lines: it has nothing to show. */
export function isMarkersOnly(text: string): boolean {
  return text.trim() !== "" && hideMarkerLines(text).trim() === "";
}

export function parseMarkup(text: string): Block[] {
  const budget: Budget = { nodes: 0 };
  const all = hideMarkerLines(text);
  // The safety net: past MARKUP_MAX_CHARS the rest is one plain-text paragraph.
  const head = all.length > MARKUP_MAX_CHARS ? all.slice(0, MARKUP_MAX_CHARS) : all;
  const tail = all.length > MARKUP_MAX_CHARS ? all.slice(MARKUP_MAX_CHARS) : "";
  const lines = head.split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    // ```one-line code```
    const one = /^```([^`\n]+)```$/.exec(line);
    if (one) {
      blocks.push({ t: "pre", lang: "", v: one[1] as string });
      i++;
      continue;
    }
    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i] as string)) {
        body.push(lines[i] as string);
        i++;
      }
      i++; // the closing fence (or the end)
      blocks.push({ t: "pre", lang: (fence[1] as string).trim(), v: body.join("\n") });
      continue;
    }
    if (QUOTE.test(line)) {
      const q: Inline[][] = [];
      while (i < lines.length && QUOTE.test(lines[i] as string)) {
        q.push(
          parseInline((QUOTE.exec(lines[i] as string) as RegExpExecArray)[1] as string, 0, budget),
        );
        i++;
      }
      blocks.push({ t: "quote", lines: q });
      continue;
    }
    if (UL.test(line)) {
      const items: Inline[][] = [];
      while (i < lines.length && UL.test(lines[i] as string)) {
        items.push(
          parseInline((UL.exec(lines[i] as string) as RegExpExecArray)[1] as string, 0, budget),
        );
        i++;
      }
      blocks.push({ t: "ul", items });
      continue;
    }
    if (OL.test(line)) {
      const first = OL.exec(line) as RegExpExecArray;
      const items: Inline[][] = [];
      while (i < lines.length && OL.test(lines[i] as string)) {
        items.push(
          parseInline((OL.exec(lines[i] as string) as RegExpExecArray)[2] as string, 0, budget),
        );
        i++;
      }
      blocks.push({ t: "ol", start: Math.min(Number(first[1]), 9999), items });
      continue;
    }
    const para: Inline[][] = [];
    while (i < lines.length) {
      const l = lines[i] as string;
      if (para.length > 0 && (FENCE_OPEN.test(l) || QUOTE.test(l) || UL.test(l) || OL.test(l)))
        break;
      para.push(parseInline(l, 0, budget));
      i++;
      if (FENCE_OPEN.test(l)) break;
    }
    blocks.push({ t: "p", lines: para });
  }
  if (tail !== "") {
    blocks.push({ t: "p", lines: tail.split("\n").map((v) => [{ t: "text", v }]) });
  }
  return blocks;
}

export type RenderOptions = {
  /** Our own login: a mention of it is highlighted as ours. */
  self?: string;
  /** A click on a checked link (never navigates the window). */
  onLink(href: string): void;
  /** A code block's element (the thread's snippet card); default: a plain <pre>. */
  codeBlock?(lang: string, code: string): HTMLElement;
};

function inlineNodes(nodes: Inline[], o: RenderOptions, parent: HTMLElement): void {
  for (const n of nodes) {
    switch (n.t) {
      case "text":
        parent.append(document.createTextNode(cleanText(n.v)));
        break;
      case "code": {
        const c = document.createElement("code");
        c.className = "chat-code";
        c.textContent = cleanText(n.v);
        parent.append(c);
        break;
      }
      case "mention": {
        const m = document.createElement("span");
        m.className = `chat-mention${o.self !== undefined && n.login === o.self.toLowerCase() ? " chat-mention--me" : ""}`;
        const b = document.createElement("bdi");
        b.textContent = `@${n.login}`;
        m.append(b);
        parent.append(m);
        break;
      }
      case "link": {
        const a = document.createElement("a");
        a.className = "chat-link";
        a.href = n.href;
        a.rel = "noreferrer noopener";
        a.title = n.href;
        a.addEventListener("click", (e) => {
          e.preventDefault();
          o.onLink(n.href);
        });
        inlineNodes(n.c, o, a);
        parent.append(a);
        break;
      }
      default: {
        const tag = n.t === "b" ? "strong" : n.t === "i" ? "em" : n.t === "u" ? "u" : "s";
        const e = document.createElement(tag);
        inlineNodes(n.c, o, e);
        parent.append(e);
      }
    }
  }
}

function lineBlock(tag: "p" | "blockquote", lines: Inline[][], o: RenderOptions): HTMLElement {
  const e = document.createElement(tag);
  e.className = tag === "p" ? "chat-p" : "chat-quote";
  lines.forEach((l, i) => {
    if (i > 0) e.append(document.createElement("br"));
    inlineNodes(l, o, e);
  });
  return e;
}

/** The message's elements, built node by node; never innerHTML. */
export function renderMarkup(text: string, o: RenderOptions): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const b of parseMarkup(text)) {
    if (b.t === "p") frag.append(lineBlock("p", b.lines, o));
    else if (b.t === "quote") frag.append(lineBlock("blockquote", b.lines, o));
    else if (b.t === "pre") {
      if (o.codeBlock) frag.append(o.codeBlock(cleanText(b.lang), cleanText(b.v)));
      else {
        const pre = document.createElement("pre");
        pre.className = "chat-pre";
        pre.dir = "ltr";
        pre.textContent = cleanText(b.v);
        frag.append(pre);
      }
    } else {
      const list = document.createElement(b.t);
      list.className = "chat-list";
      if (b.t === "ol" && b.start !== 1) list.setAttribute("start", String(b.start));
      for (const item of b.items) {
        const li = document.createElement("li");
        inlineNodes(item, o, li);
        list.append(li);
      }
      frag.append(list);
    }
  }
  return frag;
}

/** The message's text with its markup removed (search, previews, copy as plain text). */
export function plainText(text: string): string {
  const inl = (nodes: Inline[]): string =>
    nodes
      .map((n) =>
        n.t === "text" || n.t === "code" ? n.v : n.t === "mention" ? `@${n.login}` : inl(n.c),
      )
      .join("");
  return parseMarkup(text)
    .map((b) =>
      b.t === "pre"
        ? b.v
        : b.t === "p" || b.t === "quote"
          ? b.lines.map(inl).join("\n")
          : b.items.map(inl).join("\n"),
    )
    .join("\n");
}

// ---- GIF lines (the same format as @jarvis/core's chat-ops.ts; a test keeps them equal) -----

export type GifRef = { url: string; width: number; height: number };
const GIF_LINE_RE = /^\[GIF (\d{1,4})x(\d{1,4})\] (https:\/\/\S{1,500})$/;
const GIF_HOST_RE = /^media[0-9]?\.giphy\.com$/;

export function parseGifLine(text: string): GifRef | undefined {
  const m = GIF_LINE_RE.exec(text);
  if (m === null) return undefined;
  const width = Number(m[1]);
  const height = Number(m[2]);
  let u: URL;
  try {
    u = new URL(m[3] as string);
  } catch {
    return undefined;
  }
  if (
    width < 1 ||
    height < 1 ||
    u.protocol !== "https:" ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== "" ||
    !GIF_HOST_RE.test(u.hostname)
  ) {
    return undefined;
  }
  return { url: m[3] as string, width, height };
}

export const gifLine = (g: GifRef): string => `[GIF ${g.width}x${g.height}] ${g.url}`;

// ---- an agent's reply posted in the chat (the same line as @jarvis/core's work.ts) ----------

const AGENT_REPLY_LINE_RE = /^\[Agent reply ([A-Za-z0-9_-]{8,64})\]\n/;

/** `[Agent reply <message id>]` + newline + the reply: which message it answers, and the reply. */
export function parseAgentReply(text: string): { msg: string; reply: string } | undefined {
  const m = AGENT_REPLY_LINE_RE.exec(text);
  if (m === null) return undefined;
  return { msg: m[1] as string, reply: text.slice(m[0].length) };
}

// ---- attachment lines (the same format as @jarvis/core's chat-ops.ts; a test keeps them equal)

const ATT_LINE_RE = /^📎 (.{1,200}) \[att:([0-9a-f]{64})\]$/u;

export function parseAttachmentLine(text: string): { name: string; sha256: string } | undefined {
  const m = ATT_LINE_RE.exec(text);
  return m === null ? undefined : { name: m[1] as string, sha256: m[2] as string };
}

// ---- composer helpers ----------------------------------------------------------------------

export type Format = "b" | "i" | "u" | "s" | "code" | "pre" | "quote" | "ul" | "ol" | "link";
export type Edit = { value: string; start: number; end: number };

const WRAP: Record<"b" | "i" | "u" | "s" | "code", string> = {
  b: "**",
  i: "_",
  u: "__",
  s: "~~",
  code: "`",
};

/** Applies a toolbar format to the selection [start, end) of `value`: wraps it in markers (or
 *  unwraps it when it already is), or prefixes each selected line. Returns the new value and
 *  selection. */
export function applyFormat(value: string, start: number, end: number, f: Format): Edit {
  const sel = value.slice(start, end);
  if (f in WRAP) {
    const m = WRAP[f as keyof typeof WRAP];
    const before = value.slice(start - m.length, start);
    const after = value.slice(end, end + m.length);
    if (before === m && after === m) {
      const v = value.slice(0, start - m.length) + sel + value.slice(end + m.length);
      return { value: v, start: start - m.length, end: end - m.length };
    }
    const v = value.slice(0, start) + m + sel + m + value.slice(end);
    return { value: v, start: start + m.length, end: end + m.length };
  }
  if (f === "link") {
    const label = sel === "" ? "link" : sel;
    const v = `${value.slice(0, start)}[${label}](https://)${value.slice(end)}`;
    const urlAt = start + label.length + 3;
    return { value: v, start: urlAt, end: urlAt + "https://".length };
  }
  if (f === "pre") {
    const body = sel === "" ? "" : sel;
    const lead = start > 0 && value[start - 1] !== "\n" ? "\n" : "";
    const v = `${value.slice(0, start)}${lead}\`\`\`\n${body}\n\`\`\`${value.slice(end)}`;
    const caret = start + lead.length + 4;
    return { value: v, start: caret, end: caret + body.length };
  }
  // Line formats: every line the selection touches.
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const nl = value.indexOf("\n", end);
  const lineEnd = nl === -1 ? value.length : nl;
  const lines = value.slice(lineStart, lineEnd).split("\n");
  const prefix = (n: number): string => (f === "quote" ? "> " : f === "ul" ? "- " : `${n + 1}. `);
  const re = f === "quote" ? QUOTE : f === "ul" ? UL : OL;
  const all = lines.every((l) => re.test(l));
  const next = lines
    .map((l, n) =>
      all
        ? f === "ol"
          ? ((re.exec(l) as RegExpExecArray)[2] as string)
          : ((re.exec(l) as RegExpExecArray)[1] as string)
        : prefix(n) + l,
    )
    .join("\n");
  const v = value.slice(0, lineStart) + next + value.slice(lineEnd);
  return { value: v, start: lineStart, end: lineStart + next.length };
}

/** The `@partial` being typed at the caret, for the mention popover. */
export function mentionQuery(
  value: string,
  caret: number,
): { at: number; query: string } | undefined {
  const m = /(^|[^A-Za-z0-9_@-])@([A-Za-z0-9-]{0,39})$/.exec(value.slice(0, caret));
  if (!m) return undefined;
  const query = m[2] as string;
  return { at: caret - query.length - 1, query: query.toLowerCase() };
}

/** The `/command` being typed (the whole input so far starts with "/"). */
export function slashQuery(value: string, caret: number): string | undefined {
  const m = /^\/([a-z-]{0,20})$/.exec(value.slice(0, caret));
  return m ? (m[1] as string) : undefined;
}
