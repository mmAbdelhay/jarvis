// PR review threads on the phone: the labels and tones for what the laptop derived (status,
// whose turn, round, timeline), and the filters of the Threads list. The phone has no `gh`: it
// shows these and posts marker replies through the laptop.
import type { PrInfo, PrManualState, PrStatus, ThreadSummary } from "./chat-store";
import { type Language, type MessageKey, STRINGS, t } from "./i18n";

/** Which colour family a status draws in (theme keys: warning, danger, success, violet). */
export type PrTone = "warn" | "bad" | "good" | "violet" | "muted" | "accent";

export function prTone(status: PrStatus | undefined): PrTone {
  switch (status) {
    case "changes-requested":
      return "bad";
    case "approved":
      return "good";
    case "merged":
      return "violet";
    case "closed":
      return "muted";
    default:
      return "warn";
  }
}

export const isTrackedPr = (pr: PrInfo | undefined): boolean => pr?.mode === "tracking";
export const isDonePr = (pr: PrInfo | undefined): boolean =>
  pr?.status === "merged" || pr?.status === "closed";

export function prStatusLabel(status: PrStatus | undefined, language: Language): string {
  return t(language, `pr.status.${status ?? "waiting-review"}` as MessageKey);
}

/** "Your turn · re-review", "Waiting on them" or "Done". */
export function prTurnLabel(pr: PrInfo, language: Language): string {
  const turn = pr.turn ?? "none";
  if (turn === "them") return t(language, "pr.turn.them");
  if (turn === "none") return t(language, "pr.turn.none");
  const specific = `pr.turn.me.${pr.status ?? "waiting-review"}`;
  return t(language, Object.hasOwn(STRINGS, specific) ? (specific as MessageKey) : "pr.turn.me");
}

/** The turn pill is shown while someone has the turn, or when the PR is done. */
export const showsTurn = (pr: PrInfo): boolean => (pr.turn ?? "none") !== "none" || isDonePr(pr);

export const prRoundLabel = (pr: PrInfo, language: Language): string =>
  t(language, "pr.round", { n: String(pr.round ?? 1) });

export const prMarkerLabel = (kind: PrManualState | "track", language: Language): string =>
  t(language, `pr.marker.${kind}` as MessageKey);

export function prEventLabel(e: { kind: string; by?: string }, language: Language): string {
  return t(language, `pr.ev.${e.kind}` as MessageKey, {
    who: e.by === undefined ? "" : `@${e.by}`,
  });
}

/** Threads-list filters. "pr" is every tracked PR; "me" and "them" narrow it by whose turn. */
export type PrFilter = "pr" | "me" | "them";

export function prThreadMatches(t: ThreadSummary, filter: PrFilter): boolean {
  if (!isTrackedPr(t.pr)) return false;
  if (filter === "pr") return true;
  return !isDonePr(t.pr) && t.pr?.turn === filter;
}

/** The "PR reviews" chip (and the On me / On them chips under it) only once a thread tracks one. */
export const hasPrThreads = (threads: readonly ThreadSummary[]): boolean =>
  threads.some((x) => isTrackedPr(x.pr));

/** The buttons of a thread's PR header: while the PR is open every one may post any of the
 *  three (without GitHub the author is only a guess), and the one most likely theirs is the
 *  primary. */
export function prHeaderActions(
  pr: PrInfo,
  self: string | undefined,
): {
  approve: boolean;
  changes: boolean;
  fixed: boolean;
  mark: boolean;
  primary: "approve" | "fixed";
} {
  const open = isTrackedPr(pr) && !isDonePr(pr);
  const author = self !== undefined && (pr.author ?? "").toLowerCase() === self.toLowerCase();
  return {
    approve: open,
    changes: open,
    fixed: open,
    mark: open,
    primary: author ? "fixed" : "approve",
  };
}
