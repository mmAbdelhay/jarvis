// Slack-style chat (beta 2): operations on messages that already exist — reactions, edits,
// deletes and pins — plus the thread parent a reply carries, the GIF line format and @mentions.
//
// Wire compatibility: a message stays the B1 `msg` frame, signed over `jarvis-chat-v1` and its
// text, so a peer without these features still shows it as plain text. Everything new is either
// an extra field with its own signature (the thread parent) or a new frame type (`op`, `op-ack`,
// `typing`), which an older peer's chat service drops without answering. All of it is untrusted
// contact input, checked here before anything is stored.
import type { Conversation } from "./chat.js";
import { stripPrMarker } from "./pr-threads.js";
import { MAX_CLOCK_SKEW_MS, MAX_TEXT_BYTES } from "./chat.js";

export type ChatOpKind = "react" | "unreact" | "edit" | "delete" | "pin" | "unpin";
export const CHAT_OP_KINDS: readonly ChatOpKind[] = [
  "react",
  "unreact",
  "edit",
  "delete",
  "pin",
  "unpin",
];

/** One operation on message `target` of conversation `conv`. `value` is the emoji (react /
 *  unreact), the new text (edit) or "" (delete, pin, unpin). */
export interface ChatOp {
  id: string;
  conv: string;
  from: string;
  at: number;
  op: ChatOpKind;
  target: string;
  value: string;
}

/** A reaction is one emoji: at most this many UTF-8 bytes (a family or flag sequence fits). */
export const MAX_EMOJI_BYTES = 32;

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const LOGIN_CHARS = "[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}";
/** Pictographs, flags, keycaps, skin tones, tags and the joiners between them; nothing else. */
/** A digit, # or * only as a keycap (followed by U+20E3, with or without VS16). */
const EMOJI_RE =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200d\ufe0f\u{e0020}-\u{e007f}]|[#*0-9]\ufe0f?\u20e3)+$/u;
const EMOJI_BASE_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;

export const chatOpSigData = (o: Omit<ChatOp, "from">): string =>
  `jarvis-chat-op-v1\n${o.conv}\n${o.id}\n${o.at}\n${o.op}\n${o.target}\n${o.value}`;
/** A reply's thread parent, signed apart from the B1 message signature (old peers ignore it). */
export const chatThreadSigData = (conv: string, id: string, parent: string): string =>
  `jarvis-chat-thread-v1\n${conv}\n${id}\n${parent}`;

const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

/** True for one emoji (or emoji sequence) of at most MAX_EMOJI_BYTES. */
export function isReactionEmoji(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v !== "" &&
    utf8Length(v) <= MAX_EMOJI_BYTES &&
    EMOJI_RE.test(v) &&
    EMOJI_BASE_RE.test(v)
  );
}

export type OpRejection =
  | "malformed"
  | "unknown-conv"
  | "not-member"
  | "future"
  | "too-long"
  | "bad-emoji"
  | "unknown-target"
  | "not-author";

export type IncomingOpResult = { ok: true; op: ChatOp } | { ok: false; reason: OpRejection };

/**
 * Checks an incoming op. `target` is the stored message it names (undefined when this side does
 * not have it). Only the author of a message may edit or delete it; any member may react to it or
 * pin it. A deleted message takes no further ops but a repeated delete.
 */
export function validateIncomingOp(
  m: unknown,
  ctx: {
    conv?: Conversation;
    now: number;
    target?: { sender: string; deleted: boolean };
  },
): IncomingOpResult {
  const bad = (reason: OpRejection): IncomingOpResult => ({ ok: false, reason });
  if (typeof m !== "object" || m === null || Array.isArray(m)) return bad("malformed");
  const o = m as Record<string, unknown>;
  if (
    typeof o.id !== "string" ||
    !ID_RE.test(o.id) ||
    typeof o.conv !== "string" ||
    typeof o.from !== "string" ||
    o.from === "" ||
    typeof o.at !== "number" ||
    !Number.isSafeInteger(o.at) ||
    o.at < 0 ||
    typeof o.op !== "string" ||
    !(CHAT_OP_KINDS as readonly string[]).includes(o.op) ||
    typeof o.target !== "string" ||
    !ID_RE.test(o.target) ||
    typeof o.value !== "string"
  ) {
    return bad("malformed");
  }
  const op = o.op as ChatOpKind;
  if (!ctx.conv || ctx.conv.id !== o.conv) return bad("unknown-conv");
  const from = o.from.toLowerCase();
  if (!ctx.conv.members.includes(from)) return bad("not-member");
  if (o.at > ctx.now + MAX_CLOCK_SKEW_MS) return bad("future");
  if (op === "react" || op === "unreact") {
    if (!isReactionEmoji(o.value)) return bad("bad-emoji");
  } else if (op === "edit") {
    if (o.value.trim() === "") return bad("malformed");
    if (utf8Length(o.value) > MAX_TEXT_BYTES) return bad("too-long");
  } else if (o.value !== "") {
    return bad("malformed");
  }
  if (!ctx.target) return bad("unknown-target");
  if ((op === "edit" || op === "delete") && ctx.target.sender !== from) return bad("not-author");
  if (ctx.target.deleted && op !== "delete") return bad("unknown-target");
  return {
    ok: true,
    op: { id: o.id, conv: o.conv, from, at: o.at, op, target: o.target, value: o.value },
  };
}

/** A thread parent carried by a message: a valid id that is not the message's own. */
export function validThreadParent(parent: unknown, id: string): parent is string {
  return typeof parent === "string" && ID_RE.test(parent) && parent !== id;
}

// ---- GIF line ------------------------------------------------------------------------------

/** A GIF travels as one line of text, so a peer without GIF support shows the link:
 *  `[GIF 480x270] https://media2.giphy.com/media/<id>/giphy.gif`. */
export type GifRef = { url: string; width: number; height: number };

const GIF_LINE_RE = /^\[GIF (\d{1,4})x(\d{1,4})\] (https:\/\/\S{1,500})$/;
/** Hosts a GIF may be fetched from: GIPHY's media CDN only. */
const GIF_HOST_RE = /^media[0-9]?\.giphy\.com$/;

/** True for an https URL on GIPHY's media hosts, without credentials or a port. */
export function isGifMediaUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    u.port === "" &&
    u.username === "" &&
    u.password === "" &&
    GIF_HOST_RE.test(u.hostname)
  );
}

export function gifLine(g: GifRef): string {
  return `[GIF ${g.width}x${g.height}] ${g.url}`;
}

/** The GIF a message text is, or undefined when it is anything else (then it is plain text). */
export function parseGifLine(text: string): GifRef | undefined {
  const m = GIF_LINE_RE.exec(text);
  if (m === null) return undefined;
  const width = Number(m[1]);
  const height = Number(m[2]);
  const url = m[3] as string;
  if (width < 1 || height < 1 || !isGifMediaUrl(url)) return undefined;
  return { url, width, height };
}

// ---- mentions ------------------------------------------------------------------------------

const MENTION_RE = new RegExp(`(^|[^A-Za-z0-9_@-])@(${LOGIN_CHARS})(?![A-Za-z0-9_-])`, "giu");

/** The logins `text` mentions as `@login` (lowercase, each once), outside code. */
export function mentionsOf(text: string): string[] {
  const plain = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  const out = new Set<string>();
  for (const m of plain.matchAll(MENTION_RE)) out.add((m[2] as string).toLowerCase());
  return [...out];
}

// ---- attachments and previews ---------------------------------------------------------------

/** A file (or recorded clip) offered in a conversation is also announced as a message, so it
 *  takes reactions, threads, pins and deletes like any other: `📎 <name> [att:<sha256>]`. A peer
 *  without this shows the line as text; the file itself still comes as an offer. */
export type AttachmentRef = { name: string; sha256: string };

const ATT_LINE_RE = /^📎 (.{1,200}) \[att:([0-9a-f]{64})\]$/u;

export function attachmentLine(a: AttachmentRef): string {
  const name = [...a.name.replace(/[\r\n[\]]/g, " ")].slice(0, 200).join("").trim() || "file";
  return `📎 ${name} [att:${a.sha256}]`;
}

export function parseAttachmentLine(text: string): AttachmentRef | undefined {
  const m = ATT_LINE_RE.exec(text);
  return m === null ? undefined : { name: m[1] as string, sha256: m[2] as string };
}

/** What a recorded clip's (or any file's) notification says. */
export function fileLabel(name: string): string {
  if (/^voice-message-\d{8}-\d{6}\.(?:webm|m4a)$/.test(name)) return "🎤 Voice message";
  if (/^video-clip-\d{8}-\d{6}\.webm$/.test(name)) return "🎥 Video clip";
  return `📎 ${name}`;
}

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

export const PREVIEW_MAX = 80;

/** A short, plain preview of a message for a notification: markup dropped, a GIF as "GIF", an
 *  attachment as its file label, at most PREVIEW_MAX characters. */
export function chatPreview(text: string): string {
  const t = hideMarkerLines(stripPrMarker(text.trim())).trim();
  if (parseGifLine(t) !== undefined) return "GIF";
  const att = parseAttachmentLine(t);
  if (att !== undefined) return fileLabel(att.name);
  const plain = t
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
    .replace(/\[([^\]\n]{1,300})\]\([^)\s]{1,2048}\)/g, "$1")
    .replace(/(\*\*|__|~~|[*_`])/g, "")
    .replace(/^\s*(?:>|[-*•]|\d{1,4}[.)])\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  return chars.length > PREVIEW_MAX ? `${chars.slice(0, PREVIEW_MAX - 1).join("")}…` : plain;
}
