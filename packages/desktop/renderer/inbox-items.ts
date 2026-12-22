// What the Inbox lists, as plain data: the five sources folded into one ordered list with a
// filter and a count for each chip. Pure (no DOM, no api) so the badge, the "waiting" line and
// the chips can be checked against each other. The badge uses inboxCount; this module never
// counts waiting items a second way.
import type { CoeditInvitation } from "../src/core/collab-coedit.js";
import type { WorkCard } from "../src/core/collab-work.js";
import type { IncomingRequest } from "../src/core/collab-peer.js";
import type { PushRequest } from "../src/core/fix-push.js";
import { inboxCount, invitationLive, isGitPath, waitingCard } from "./inbox-count.js";

export type CallRow = {
  call: string;
  caller: string;
  direction: "in" | "out";
  peer: string;
  kind: "audio" | "video";
  outcome: string;
  startedAt: number;
};

export type InboxSourceData = {
  requests: readonly IncomingRequest[];
  cards: readonly WorkCard[];
  invitations: readonly CoeditInvitation[];
  history: readonly CallRow[];
  /** Missed calls the user dismissed (`caller:call`): off the Inbox, still in the history. */
  dismissed?: readonly string[];
  /** Fix-room push requests waiting for me (the author). */
  pushes?: readonly PushRequest[];
  /** Requests decided from this sheet that have left the waiting list: shown with their answer. */
  settledPushes?: readonly PushRequest[];
};

/** A missed call's dismiss key (inbox:dismissCall). */
export const callKey = (row: Pick<CallRow, "caller" | "call">): string =>
  `${row.caller}:${row.call}`;

export type Filter = "all" | "edits" | "connect" | "agent" | "calls";
export const FILTERS: readonly Filter[] = ["all", "edits", "connect", "agent", "calls"];

export type Item =
  | { key: string; at: number; kind: "edit"; card: WorkCard }
  | { key: string; at: number; kind: "agent"; card: WorkCard }
  | { key: string; at: number; kind: "notice"; card: WorkCard; reason: string }
  | { key: string; at: number; kind: "connect"; req: IncomingRequest }
  | { key: string; at: number; kind: "coedit"; inv: CoeditInvitation }
  | { key: string; at: number; kind: "call"; row: CallRow }
  | { key: string; at: number; kind: "fixpush"; push: PushRequest; settled?: true };

/** Missed and declined calls older than this are history, not inbox. */
export const CALL_WINDOW_MS = 7 * 86_400_000;
const MAX_CALLS = 10;
/** A refused-automatically notice stays this long. */
export const NOTICE_WINDOW_MS = 3 * 86_400_000;
const MAX_NOTICES = 5;
const MISSED = new Set(["missed", "cancelled", "no-answer", "declined"]);

/** Whether a diff (or the paths a card names) reaches into `.git`; such a diff is never applied. */
export function touchesGit(card: { paths?: readonly string[] }, diff: string | undefined): boolean {
  // The server's rule (core collab/work.ts pathProblem): any case, trailing dots and spaces ignored.
  const isGit = isGitPath;
  if ((card.paths ?? []).some(isGit)) return true;
  if (diff === undefined) return false;
  for (const line of diff.split("\n")) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m !== null && (isGit(m[1] ?? "") || isGit(m[2] ?? ""))) return true;
  }
  return false;
}

/** Approved messages the agent has not answered yet: shown, with Decline, but nothing waits on you. */
const WORKING = new Set(["waiting-idle", "waiting-reply"]);
const REFUSED = /^refused: (.*)$/;

/** Every item the sheet lists, newest first within kind groups the board shows top to bottom. */
export function buildItems(data: InboxSourceData, now: number): Item[] {
  const items: Item[] = [];
  for (const card of data.cards) {
    if (card.kind === "agent-msg" && (waitingCard(card) || WORKING.has(card.state))) {
      items.push({ key: `card:${card.id}`, at: card.at, kind: "agent", card });
    } else if (card.state === "pending") {
      items.push({
        key: `card:${card.id}`,
        at: card.at,
        kind: card.kind === "edit" ? "edit" : "agent",
        card,
      } as Item);
    } else if (
      card.kind === "edit" &&
      card.state === "failed" &&
      now - card.at <= NOTICE_WINDOW_MS
    ) {
      const m = REFUSED.exec(card.detail ?? "");
      if (m !== null) {
        items.push({
          key: `notice:${card.id}`,
          at: card.at,
          kind: "notice",
          card,
          reason: m[1] ?? "",
        });
      }
    }
  }
  for (const req of data.requests) {
    items.push({ key: `req:${req.login}`, at: req.receivedAt, kind: "connect", req });
  }
  for (const inv of data.invitations) {
    if (invitationLive(inv, now)) {
      items.push({ key: `coedit:${inv.sid}`, at: inv.expiresAt, kind: "coedit", inv });
    }
  }
  for (const push of data.pushes ?? []) {
    items.push({ key: `fixpush:${push.id}`, at: push.at, kind: "fixpush", push });
  }
  for (const push of data.settledPushes ?? []) {
    items.push({ key: `fixpush:${push.id}`, at: push.at, kind: "fixpush", push, settled: true });
  }
  const notices = items.filter((i) => i.kind === "notice");
  const keepNotices = new Set(
    notices
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_NOTICES)
      .map((i) => i.key),
  );
  const dismissed = new Set(data.dismissed ?? []);
  const calls: Item[] = data.history
    .filter(
      (h) =>
        h.direction === "in" &&
        MISSED.has(h.outcome) &&
        now - h.startedAt <= CALL_WINDOW_MS &&
        !dismissed.has(callKey(h)),
    )
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, MAX_CALLS)
    .map((row) => ({
      key: `call:${row.caller}:${row.call}`,
      at: row.startedAt,
      kind: "call",
      row,
    }));
  const order: Record<Item["kind"], number> = {
    fixpush: 0,
    edit: 0,
    connect: 1,
    agent: 2,
    coedit: 3,
    notice: 4,
    call: 5,
  };
  return [...items.filter((i) => i.kind !== "notice" || keepNotices.has(i.key)), ...calls].sort(
    (a, b) => order[a.kind] - order[b.kind] || b.at - a.at,
  );
}

export function matches(item: Item, filter: Filter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "edits":
      return item.kind === "edit" || item.kind === "notice";
    case "connect":
      return item.kind === "connect" || item.kind === "coedit";
    case "agent":
      return item.kind === "agent" || item.kind === "fixpush";
    case "calls":
      return item.kind === "call";
  }
}

/** The header line: "N waiting for you", or, when only missed calls are listed, "N missed calls". */
export function headerLine(
  waiting: number,
  items: readonly Item[],
  t: { waiting(n: number): string; missedCalls(n: number): string },
): string {
  const calls = items.filter((i) => i.kind === "call").length;
  return waiting === 0 && calls > 0 ? t.missedCalls(calls) : t.waiting(waiting);
}

/** Whether the badge counts this item (notices, missed calls and working agents are listed only). */
function countsAsWaiting(item: Item): boolean {
  if (item.kind === "notice" || item.kind === "call") return false;
  if (item.kind === "fixpush") return item.settled !== true;
  return item.kind === "edit" || item.kind === "agent" ? waitingCard(item.card) : true;
}

/**
 * The chip counts. All is the badge's own number; the others count their waiting items, and
 * Calls the listed missed calls (nothing waits on those). Notices are listed under Edits but
 * not counted, like the badge.
 */
export function chipCounts(
  data: InboxSourceData,
  items: readonly Item[],
  now: number,
): Record<Filter, number> {
  const waiting = (f: Filter): number =>
    items.filter((i) => countsAsWaiting(i) && matches(i, f)).length;
  return {
    all: inboxCount(data, now),
    edits: waiting("edits"),
    connect: waiting("connect"),
    agent: waiting("agent"),
    calls: items.filter((i) => i.kind === "call").length,
  };
}
