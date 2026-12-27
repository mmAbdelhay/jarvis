// The phone chat's pure models (kept out of the screens so they are unit tested): attachment
// kinds and linking a file announcement to its transfer, the long-press actions, thread
// summaries, the header's status line, search, pins and the typing line.

import type { ChatMessage, ChatSummary, ContactStatusInfo, Transfer } from "./chat-store";
import { hhmm } from "./collab-ui";
import { type Language, type MessageKey, t } from "./i18n";
import { plainText } from "./chat-markup";

/** The six quick reactions of the long-press sheet (the laptop's order). */
export const QUICK_REACTIONS: readonly string[] = ["👍", "❤️", "😂", "😮", "👏", "🎉"];

export type AttachmentKind = "image" | "voice" | "video" | "file";

/** What an attachment looks like in the chat, by its file name (as the laptop names clips). */
export function attachmentKind(name: string): AttachmentKind {
  if (/^voice-message-\d{8}-\d{6}\.(webm|m4a)$/.test(name)) return "voice";
  if (/^video-clip-\d{8}-\d{6}\.webm$/.test(name)) return "video";
  if (/\.(gif|png|jpe?g|webp)$/i.test(name)) return "image";
  return "file";
}

const lc = (s: string): string => s.toLowerCase();

/**
 * Each attachment message is linked to its file transfer by the file's hash (one transfer each,
 * the laptop's rule): mine to an outgoing one, theirs to the incoming one from that sender,
 * the closest in time first.
 */
export function linkAttachments(
  messages: readonly ChatMessage[],
  transfers: readonly Transfer[],
): Map<string, Transfer> {
  const linked = new Map<string, Transfer>();
  const claimed = new Set<string>();
  for (const m of messages) {
    if (m.att === undefined || m.deleted) continue;
    const sha = m.att.sha256;
    const candidates = transfers
      .filter(
        (x) =>
          !claimed.has(x.xfer) &&
          x.sha256 === sha &&
          (m.mine ? x.direction === "out" : x.direction === "in" && lc(x.peer) === lc(m.from)),
      )
      .sort(
        (a, b) => Math.abs((a.createdAt ?? m.at) - m.at) - Math.abs((b.createdAt ?? m.at) - m.at),
      );
    const pick = candidates[0];
    if (pick === undefined) continue;
    claimed.add(pick.xfer);
    linked.set(m.id, pick);
  }
  return linked;
}

/** What the attachment card shows: a playable/viewable row, or a file card with its state. */
export type AttachmentView =
  | { kind: "image" | "voice" | "video"; ready: boolean; transfer: Transfer }
  | { kind: "file"; transfer: Transfer }
  | { kind: "waiting"; name: string };

/**
 * `ready`: the bytes are on the laptop and can be read (ours, or theirs once received). A card
 * whose transfer failed ("interrupted") or is not yet accepted is still the right kind of card
 * (an image frame, a voice-note row), with its state in place of the player.
 */
export function attachmentView(m: ChatMessage, transfer: Transfer | undefined): AttachmentView {
  const name = m.att?.name ?? "";
  if (transfer === undefined) return { kind: "waiting", name };
  const kind = attachmentKind(transfer.name);
  if (kind === "file") return { kind, transfer };
  const ready = transfer.direction === "out" || transfer.state === "done";
  return { kind, ready, transfer };
}

export type MessageAction =
  | "react"
  | "thread"
  | "askAgent"
  | "trackPr"
  | "pin"
  | "unpin"
  | "copy"
  | "addTodo"
  | "edit"
  | "delete"
  | "markUnread";

/** The long-press sheet's rows for a message (a deleted one has none; edit/delete are mine only,
 *  and a file, GIF or agent reply has no text to edit). */
export function messageActions(
  m: ChatMessage,
  opts: { inThread: boolean; editable: boolean; canAskAgent: boolean },
): MessageAction[] {
  // A shared-task line is a status note, not a message to act on.
  if (m.deleted || m.taskLine !== undefined || m.roomMarker !== undefined) return [];
  const out: MessageAction[] = ["react"];
  if (!opts.inThread) out.push("thread");
  if (opts.canAskAgent) out.push("askAgent");
  // A PR link (not yet tracked) can become a PR review thread.
  if (!opts.inThread && m.pr !== undefined && (m.pr.mode === "none" || m.pr.mode === "stopped")) {
    out.push("trackPr");
  }
  out.push(m.pinned ? "unpin" : "pin");
  if (m.att === undefined) out.push("copy");
  // Every message that still exists can become a todo (the laptop refuses what has no text).
  out.push("addTodo");
  if (m.mine) {
    if (opts.editable) out.push("edit");
    out.push("delete");
  }
  return out;
}

/** A routine marker line (a shared-task sync, a fix-room task change): muted, and never counted
 *  unread (the laptop leaves it out of every unread count it sends). */
export const isQuietLine = (m: {
  taskLine?: { quiet: boolean };
  roomMarker?: { quiet: boolean };
}): boolean => m.taskLine?.quiet === true || m.roomMarker?.quiet === true;

/** A message the author may edit: plain text of their own (no file, GIF, agent line or shared-task card or line). */
export function isEditable(m: ChatMessage): boolean {
  return (
    m.mine &&
    !m.deleted &&
    m.att === undefined &&
    m.prMarker === undefined &&
    m.taskLine === undefined &&
    m.roomMarker === undefined &&
    m.task === undefined &&
    !/^\[GIF \d/.test(m.text) &&
    !m.text.startsWith("[Agent reply ")
  );
}

/** "3 replies · last 11:42" (the link under a thread's first message). */
export function threadSummary(m: ChatMessage, language: Language): string | undefined {
  if (m.replies === undefined || m.replies < 1) return undefined;
  const base = t(language, m.replies === 1 ? "chat.reply.one" : "chat.reply.many", {
    count: String(m.replies),
  });
  return m.lastReplyAt === undefined
    ? base
    : `${base} · ${t(language, "chat.reply.last", { time: hhmm(m.lastReplyAt) })}`;
}

/** A thread: its first message, and the replies in order. */
export function threadOf(
  messages: readonly ChatMessage[],
  rootId: string,
): { root: ChatMessage | undefined; replies: ChatMessage[] } {
  return {
    root: messages.find((m) => m.id === rootId),
    replies: messages.filter((m) => m.thread === rootId),
  };
}

/** The pinned, not-deleted messages, oldest first. */
export const pinnedMessages = (messages: readonly ChatMessage[]): ChatMessage[] =>
  messages.filter((m) => m.pinned === true && !m.deleted);

/** One line of a message for quotes, pins and search: the markup removed, whitespace folded. */
export function oneLine(text: string, max = 80): string {
  const flat = plainText(text).replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : flat;
}

/** Messages (newest first) whose plain text contains every word of `query`; a deleted one never. */
export function searchMessages(messages: readonly ChatMessage[], query: string): ChatMessage[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return messages
    .filter((m) => {
      if (m.deleted) return false;
      const hay = `${plainText(m.text)} ${m.from}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .reverse();
}

/** A quote of a message for the composer (swipe to reply): "> @from: first line" then a newline. */
export function quoteOf(m: ChatMessage): string {
  return `> @${m.from}: ${oneLine(m.text, 100)}\n`;
}

const STATUS_KEYS: ReadonlySet<string> = new Set([
  "available",
  "busy",
  "dnd",
  "brb",
  "away",
  "ooo",
  "in-call",
]);

/** The header's second line: "typing…", else the custom status text, else presence. */
export type HeaderStatus =
  | { kind: "typing"; text: string }
  | { kind: "custom"; text: string }
  | { kind: "presence"; text: string };

export function headerStatus(input: {
  language: Language;
  typing: readonly string[];
  group: boolean;
  memberCount: number;
  online: boolean | undefined;
  status: ContactStatusInfo | undefined;
}): HeaderStatus {
  const { language, typing, status } = input;
  if (typing.length > 0) {
    return {
      kind: "typing",
      text:
        input.group && typing.length === 1
          ? t(language, "chat.typing.who", { login: typing[0] as string })
          : t(language, "chat.typing"),
    };
  }
  if (input.group) {
    return {
      kind: "presence",
      text: t(language, "people.members", { count: String(input.memberCount) }),
    };
  }
  const text = status?.text;
  if (text !== undefined && text !== "") {
    return { kind: "custom", text: status?.emoji ? `${status.emoji} ${text}` : text };
  }
  // A chosen status, in words, when the laptop shares it; else just online or offline.
  const known = status?.status;
  if (input.online === true && known !== undefined && STATUS_KEYS.has(known)) {
    return { kind: "presence", text: t(language, `chat.status.${known}` as MessageKey) };
  }
  return {
    kind: "presence",
    text: t(language, input.online === true ? "chat.status.online" : "chat.status.offline"),
  };
}

/** The line above the composer in a group: who is typing. */
export function typingLine(typing: readonly string[], language: Language): string | undefined {
  if (typing.length === 0) return undefined;
  if (typing.length === 1) return t(language, "chat.typing.who", { login: typing[0] as string });
  return t(language, "chat.typing.many");
}

/** A 1:1's other member, or undefined for a group. */
export const isGroup = (summary: ChatSummary | undefined): boolean => summary?.kind === "group";

/** "Today 14:30", "Tomorrow 09:00", else "D/M/YYYY 09:00" (a scheduled time). */
export function scheduleLabel(at: number, nowMs: number, language: Language): string {
  const d = new Date(at);
  const now = new Date(nowMs);
  const dayStart = (x: Date): number =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(d) - dayStart(now)) / 86_400_000);
  const time = hhmm(at);
  if (days === 0) return t(language, "chat.later.todayAt", { time });
  if (days === 1) return t(language, "chat.later.tomorrowAt", { time });
  return t(language, "chat.later.dateAt", {
    date: `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`,
    time,
  });
}

/** `text` put over the selection [start, end) of `value`; the caret lands after it. */
export function insertText(value: string, start: number, end: number, text: string) {
  const s = Math.max(0, Math.min(start, value.length));
  const e = Math.max(s, Math.min(end, value.length));
  const next = value.slice(0, s) + text + value.slice(e);
  const caret = s + text.length;
  return { value: next, start: caret, end: caret };
}
