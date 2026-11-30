// The Inbox (Phone-Inbox.dc.html) as data, kept out of app/inbox.tsx so it is unit testable:
// what is waiting for the owner across the collab, work and live-session stores, plus the
// call history's missed calls. `inboxCount` is the ONE count the People tab badge and the
// Inbox header both show.

import type { CallHistoryRow } from "./call-store";
import type { CoeditInvitationView } from "./coedit-store";
import type { IncomingRequest } from "./collab-store";
import { diffLines } from "./work-diff";
import type { WorkBody, WorkCard } from "./work-store";

export type InboxSources = {
  requests: readonly IncomingRequest[];
  cards: readonly WorkCard[];
  invitations: readonly CoeditInvitationView[];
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

/** Missed calls are listed but not counted: call history has no "seen" mark, so a count of
 *  them could never go back to zero. */
export function inboxCount(s: InboxSources): number {
  return (
    s.requests.length +
    s.cards.filter((c) => ACTIONABLE.has(c.state) && !isRefusedEdit(c)).length +
    s.invitations.length
  );
}

/** A path inside a `.git` directory (any segment, either slash). */
export function isGitPath(path: string): boolean {
  return path.split(/[\\/]/).some((seg) => seg.toLowerCase() === ".git");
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
  | { kind: "needs-ack" }
  | { kind: "ready"; confirmSensitive: boolean };

/** Whether Apply may be pressed. A sensitive edit needs the explicit "I read the change"
 *  toggle (`ack`), and then goes out with `confirmSensitive: true`. */
export function editGate(card: WorkCard, body: WorkBody | undefined, ack: boolean): EditGate {
  if (isRefusedEdit(card)) return { kind: "refused" };
  if (body?.diff === undefined) return { kind: "loading" };
  if (diffLines(body.diff).truncated) return { kind: "truncated" };
  const sensitive = (card.sensitive?.length ?? 0) > 0;
  if (sensitive && !ack) return { kind: "needs-ack" };
  return { kind: "ready", confirmSensitive: sensitive };
}

const MISSED_OUTCOMES = new Set<CallHistoryRow["outcome"]>([
  "missed",
  "no-answer",
  "cancelled",
  "declined",
]);

export type InboxItem =
  | { kind: "request"; key: string; at: number; request: IncomingRequest }
  | { kind: "edit"; key: string; at: number; card: WorkCard; refused: boolean }
  | { kind: "agent"; key: string; at: number; card: WorkCard }
  | { kind: "invite"; key: string; at: number; invitation: CoeditInvitationView }
  | { kind: "call"; key: string; at: number; row: CallHistoryRow };

export const MAX_CALL_ITEMS = 5;

/** Every Inbox row, newest first. */
export function inboxItems(s: InboxSources & { history: readonly CallHistoryRow[] }): InboxItem[] {
  const items: InboxItem[] = [];
  for (const r of s.requests) {
    items.push({ kind: "request", key: `r:${r.login}`, at: r.receivedAt, request: r });
  }
  for (const c of s.cards) {
    const refused = isRefusedEdit(c);
    if (!LISTED.has(c.state) && !refused) continue;
    if (c.kind === "edit")
      items.push({ kind: "edit", key: `w:${c.id}`, at: c.at, card: c, refused });
    else items.push({ kind: "agent", key: `w:${c.id}`, at: c.at, card: c });
  }
  for (const i of s.invitations) {
    items.push({ kind: "invite", key: `i:${i.sid}`, at: i.expiresAt, invitation: i });
  }
  let calls = 0;
  for (const row of s.history) {
    if (calls >= MAX_CALL_ITEMS) break;
    if (row.direction !== "in" || !MISSED_OUTCOMES.has(row.outcome)) continue;
    calls += 1;
    items.push({ kind: "call", key: `c:${row.call}`, at: row.endedAt, row });
  }
  return items.sort((a, b) => b.at - a.at);
}
