// Phone-Chat's conversation as data, kept out of app/chat.tsx so it is unit testable: day
// separators, grouping of one sender's messages within 5 minutes, thread replies kept out of the
// main feed, the receipt line under my last message, and who the 1:1 header is about.

import { isMarkersOnly } from "./chat-markup";
import type { ChatMessage, ChatState, ChatSummary, Transfer } from "./chat-store";
import { formatSize, receiptOf } from "./chat-store";
import { dayLabel, hhmm } from "./collab-ui";
import { type Language, t } from "./i18n";

/** Messages from one sender this close together read as one group (tight spacing). */
export const GROUP_WINDOW_MS = 5 * 60_000;

export type ChatRow =
  | { kind: "day"; key: string; label: string }
  | {
      kind: "message";
      key: string;
      message: ChatMessage;
      /** The first of a group (a new sender, a gap over 5 minutes, or a new day). */
      first: boolean;
      /** The last of a group (the time and tail show here). */
      last: boolean;
    }
  | { kind: "receipt"; key: string; text: string };

/** The exact receipt words — "Sent", "Delivered", "Read" — and the time. */
export function receiptLine(m: ChatMessage, memberCount: number, language: Language): string {
  return `${t(language, `chat.receipt.${receiptOf(m, memberCount)}`)} · ${hhmm(m.at)}`;
}

const sameGroup = (a: ChatMessage, b: ChatMessage): boolean =>
  a.from === b.from && a.mine === b.mine && b.at - a.at <= GROUP_WINDOW_MS && b.at >= a.at;

/**
 * The main feed: messages in order (thread replies are not here; they live in their thread) with
 * a day separator before each new day, group flags, and one receipt line under my newest message.
 */
export function chatRows(
  all: readonly ChatMessage[],
  memberCount: number,
  nowMs: number,
  language: Language,
  opts: { thread?: string } = {},
): ChatRow[] {
  const messages = all.filter(
    (m) =>
      (opts.thread === undefined
        ? m.thread === undefined
        : m.id === opts.thread || m.thread === opts.thread) &&
      // Nothing but marker lines: nothing to show (a thread's first message stays as its anchor).
      (m.id === opts.thread || (m.replies ?? 0) > 0 || !isMarkersOnly(m.text)),
  );
  const rows: ChatRow[] = [];
  let lastDay: string | undefined;
  const newestMine = [...messages].reverse().find((m) => m.mine && !m.deleted);
  messages.forEach((m, i) => {
    const day = dayLabel(m.at, nowMs, language);
    const newDay = day !== lastDay;
    if (newDay) {
      rows.push({ kind: "day", key: `d:${m.id}`, label: day });
      lastDay = day;
    }
    const prev = messages[i - 1];
    const next = messages[i + 1];
    const first = newDay || prev === undefined || !sameGroup(prev, m);
    const last =
      next === undefined || !sameGroup(m, next) || dayLabel(next.at, nowMs, language) !== day;
    rows.push({ kind: "message", key: m.id, message: m, first, last });
    if (newestMine !== undefined && m.id === newestMine.id) {
      rows.push({ kind: "receipt", key: `r:${m.id}`, text: receiptLine(m, memberCount, language) });
    }
  });
  return rows;
}

/** The other person in an open 1:1 (or 1:1 draft); undefined for a group. */
export function directPeer(
  open: ChatState["open"],
  summary: ChatSummary | undefined,
  self: string | undefined,
): string | undefined {
  if (open === undefined) return undefined;
  if ("to" in open) return open.to;
  if (summary === undefined || summary.kind !== "direct") return undefined;
  return summary.members.find((m) => m.toLowerCase() !== self?.toLowerCase());
}

/** One line about a file transfer: who, what and how far it got ("Saved to …", "Waiting for …"). */
export function transferLine(x: Transfer, language: Language): string {
  const vars = {
    name: x.name,
    size: formatSize(x.size),
    received: formatSize(x.received),
    login: x.peer,
    path: x.path ?? "",
    error: x.error ?? "",
  };
  if (x.direction === "in") {
    switch (x.state) {
      case "offered":
        return t(language, "chat.file.offer", vars);
      case "accepted":
      case "streaming":
        return t(language, "chat.file.receiving", vars);
      case "done":
        return t(language, "chat.file.saved", vars);
      case "declined":
        return t(language, "chat.file.declined", vars);
      case "failed":
        return t(language, "chat.file.failed", vars);
    }
  }
  switch (x.state) {
    case "offered":
      return t(language, "chat.file.waiting", vars);
    case "accepted":
    case "streaming":
      return t(language, "chat.file.sending", vars);
    case "done":
      return t(language, "chat.file.sent", vars);
    case "declined":
      return t(language, "chat.file.theyDeclined", vars);
    case "failed":
      return t(language, "chat.file.failed", vars);
  }
}
