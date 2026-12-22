// The Inbox (Phone-Inbox.dc.html) as data, kept out of app/inbox.tsx so it is unit testable:
// what is waiting for the owner across the collab, work and live-session stores, plus the
// call history's missed calls. `inboxCount` is the ONE count the People tab badge and the
// Inbox header both show.

import type { CallHistoryRow } from "./call-store";
import type { CoeditInvitationView } from "./coedit-store";
import type { PushRequest } from "./chat-store";
import type { IncomingRequest } from "./collab-store";
import { diffLines } from "./work-diff";
import type { WorkBody, WorkCard } from "./work-store";

export type InboxSources = {
  requests: readonly IncomingRequest[];
  cards: readonly WorkCard[];
  invitations: readonly CoeditInvitationView[];
  /** Fix-room push requests waiting for the author's answer (fixroom:pending). */
  pushes?: readonly PushRequest[];
};

/** Work-card states that wait on the owner: approve/apply, or send the agent's reply. */
const ACTIONABLE = new Set<WorkCard["state"]>(["pending", "reply-ready"]);

/** Card states the Inbox lists: still open, or an edit the laptop refused. */
const LISTED = new Set<WorkCard["state"]>([
  "pending",
  "waiting-idle",
  "waiting-reply",
  "reply-ready",
  "applying",
]);

/** Invitations still open at `now` (an expired one can no longer be joined). */
export function liveInvitations(
  invitations: readonly CoeditInvitationView[],
  now: number,
): CoeditInvitationView[] {
  return invitations.filter((i) => i.expiresAt > now);
}

/** Missed calls are listed but not counted: call history has no "seen" mark, so a count of
 *  them could never go back to zero. */
export function inboxCount(s: InboxSources, now: number): number {
  return (
    s.requests.length +
    (s.pushes?.length ?? 0) +
    s.cards.filter((c) => ACTIONABLE.has(c.state) && !isRefusedEdit(c)).length +
    liveInvitations(s.invitations, now).length
  );
}

/** A path inside a `.git` directory (any segment, either slash). */
export function isGitPath(path: string): boolean {
  // The server's rule (core collab/work.ts pathProblem; the desktop's waitingCard): any case,
  // trailing dots and spaces ignored.
  return path.split(/[\\/]/).some((seg) => seg.toLowerCase().replace(/[. ]+$/, "") === ".git");
}

/** An edit the laptop will not apply: it touches .git, or the laptop already refused it so. */
export function isRefusedEdit(card: WorkCard): boolean {
  if (card.kind !== "edit") return false;
  if ((card.paths ?? []).some(isGitPath)) return true;
  return card.state === "failed" && /git-dir|\.git\b/.test(card.detail ?? "");
}

export type EditGate =
  | { kind: "refused" }
  | { kind: "loading" }
  | { kind: "truncated" }
  | { kind: "laptop-only" }
  | { kind: "ready" };

/** Whether Apply may be offered. A sensitive edit is applied only on the laptop (it refuses
 *  one approved from the phone with `sensitive-desktop-only`), so the phone never offers it. */
export function editGate(card: WorkCard, body: WorkBody | undefined): EditGate {
  if (isRefusedEdit(card)) return { kind: "refused" };
  if ((card.sensitive?.length ?? 0) > 0) return { kind: "laptop-only" };
  if (body?.diff === undefined) return { kind: "loading" };
  if (diffLines(body.diff).truncated) return { kind: "truncated" };
  return { kind: "ready" };
}

const MISSED_OUTCOMES = new Set<string>(["missed", "no-answer", "cancelled", "declined"]);

export type InboxItem =
  | { kind: "request"; key: string; at: number; request: IncomingRequest }
  | { kind: "edit"; key: string; at: number; card: WorkCard; refused: boolean }
  | { kind: "agent"; key: string; at: number; card: WorkCard }
  | { kind: "invite"; key: string; at: number; invitation: CoeditInvitationView }
  | { kind: "call"; key: string; at: number; row: CallHistoryRow }
  | { kind: "push"; key: string; at: number; request: PushRequest };

/** The laptop's own window and cap (renderer/inbox-items.ts): older missed calls are history,
 *  not Inbox. The phone and the laptop list the same missed calls. */
export const CALL_WINDOW_MS = 7 * 86_400_000;
export const MAX_CALL_ITEMS = 10;

/** Why a call-history row is, or is not, an Inbox card: the one rule the Inbox and the Calls
 *  list share, so a missed call in one is never silently absent from the other. */
export type MissedCallState =
  | "in-inbox"
  /** Dismissed from the Inbox (on any device); still in the call history. */
  | "dismissed"
  /** Older than the Inbox window: history only. */
  | "old"
  /** Not a missed or declined incoming call. */
  | "none";

export function missedCallState(
  row: Pick<CallHistoryRow, "direction" | "outcome" | "peer" | "call" | "startedAt">,
  dismissed: ReadonlySet<string> | readonly string[],
  now: number,
): MissedCallState {
  if (row.direction !== "in" || !MISSED_OUTCOMES.has(row.outcome)) return "none";
  const set = dismissed instanceof Set ? dismissed : new Set(dismissed);
  if (set.has(callKey(row))) return "dismissed";
  if (now - row.startedAt > CALL_WINDOW_MS) return "old";
  return "in-inbox";
}

/** Every Inbox row, newest first. */
/** The header's "N missed calls" key, by count (Arabic has a dual and 3–10 / 11+ forms). */
export function missedKey(
  n: number,
): "inbox.missed1" | "inbox.missed2" | "inbox.missedN" | "inbox.missedMany" {
  if (n === 1) return "inbox.missed1";
  if (n === 2) return "inbox.missed2";
  return n <= 10 ? "inbox.missedN" : "inbox.missedMany";
}

/** A missed call's dismiss key, shared with the laptop (inbox:dismissCall): `caller:call`; an
 *  incoming call's caller is its peer. */
export const callKey = (row: Pick<CallHistoryRow, "peer" | "call">): string =>
  `${row.peer}:${row.call}`;

export function inboxItems(
  s: InboxSources & { history: readonly CallHistoryRow[]; dismissed?: readonly string[] },
  now: number,
): InboxItem[] {
  const dismissed = new Set(s.dismissed ?? []);
  const items: InboxItem[] = [];
  for (const r of s.requests) {
    items.push({ kind: "request", key: `r:${r.login}`, at: r.receivedAt, request: r });
  }
  for (const p of s.pushes ?? []) {
    items.push({ kind: "push", key: `p:${p.id}`, at: p.at, request: p });
  }
  for (const c of s.cards) {
    const refused = isRefusedEdit(c);
    if (!LISTED.has(c.state) && !refused) continue;
    if (c.kind === "edit")
      items.push({ kind: "edit", key: `w:${c.id}`, at: c.at, card: c, refused });
    else items.push({ kind: "agent", key: `w:${c.id}`, at: c.at, card: c });
  }
  for (const i of liveInvitations(s.invitations, now)) {
    items.push({ kind: "invite", key: `i:${i.sid}`, at: i.expiresAt, invitation: i });
  }
  const missed = s.history
    .filter((row) => missedCallState(row, dismissed, now) === "in-inbox")
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, MAX_CALL_ITEMS);
  for (const row of missed) {
    items.push({ kind: "call", key: `c:${row.call}`, at: row.endedAt, row });
  }
  return items.sort((a, b) => b.at - a.at);
}
