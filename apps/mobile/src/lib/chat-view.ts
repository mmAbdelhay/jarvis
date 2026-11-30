// Phone-Chat.dc.html's conversation as data, kept out of app/chat.tsx so it is unit testable:
// day separators, the receipt line under each run of my messages ("Read · 11:31"), and who
// the 1:1 header (avatar, presence, call buttons) is about.

import type { ChatMessage, ChatState, ChatSummary } from "./chat-store";
import { receiptOf } from "./chat-store";
import { dayLabel, hhmm } from "./collab-ui";
import { type Language, t } from "./i18n";

export type ChatRow =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: ChatMessage; first: boolean }
  | { kind: "receipt"; key: string; text: string };

/** The exact receipt words — "Sent", "Delivered", "Read" — and the time. */
export function receiptLine(m: ChatMessage, memberCount: number, language: Language): string {
  return `${t(language, `chat.receipt.${receiptOf(m, memberCount)}`)} · ${hhmm(m.at)}`;
}

/** Messages in order with a day separator before each new day and one receipt line after
 *  each run of my own messages. `first`: the first of a run from the same sender. */
export function chatRows(
  messages: readonly ChatMessage[],
  memberCount: number,
  nowMs: number,
  language: Language,
): ChatRow[] {
  const rows: ChatRow[] = [];
  let lastDay: string | undefined;
  messages.forEach((m, i) => {
    const day = dayLabel(m.at, nowMs, language);
    const newDay = day !== lastDay;
    if (newDay) {
      rows.push({ kind: "day", key: `d:${m.id}`, label: day });
      lastDay = day;
    }
    const prev = messages[i - 1];
    const first = newDay || prev === undefined || prev.from !== m.from || prev.mine !== m.mine;
    rows.push({ kind: "message", key: m.id, message: m, first });
    const next = messages[i + 1];
    const nextDay = next === undefined ? undefined : dayLabel(next.at, nowMs, language);
    const runEnds = next === undefined || !next.mine || nextDay !== day;
    if (m.mine && runEnds) {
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
