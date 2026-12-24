// PR review threads on the phone: the labels and tones for what the laptop derived (status,
// whose turn, round, timeline), and the filters of the Threads list. The phone has no `gh`: it
// shows these and posts marker replies through the laptop.
import type {
  FixRoomInfo,
  PrInfo,
  PrManualState,
  PrStatus,
  PushRequest,
  ThreadSummary,
} from "./chat-store";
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
  /** Undo a manual "merged" or "closed" mark. */
  reopen: boolean;
  primary: "approve" | "fixed";
} {
  const open = isTrackedPr(pr) && !isDonePr(pr);
  const author = self !== undefined && (pr.author ?? "").toLowerCase() === self.toLowerCase();
  return {
    approve: open,
    changes: open,
    fixed: open,
    mark: open,
    reopen: isTrackedPr(pr) && isDonePr(pr) && pr.canReopen === true,
    primary: author ? "fixed" : "approve",
  };
}

// ---- PR fix rooms ------------------------------------------------------------------------------

/** "Room · 3/7 confirmed": the header's room line. */
export const fixRoomLabel = (room: Pick<FixRoomInfo, "confirmed" | "total">, language: Language) =>
  t(language, "fix.room.progress", { n: String(room.confirmed), m: String(room.total) });

/** What the PR header shows about a fix room: the progress once a room is open or joined, and
 *  "Open on your laptop" where the desktop has Open, Join and Connect (the phone has none). */
export function fixRoomHeader(
  pr: PrInfo,
  language: Language,
): { progress?: string; team?: string; closed?: true; laptopNote?: string } {
  if (!isTrackedPr(pr)) return {};
  const room = pr.fixRoom;
  if (room === undefined) {
    if (isDonePr(pr)) return {};
    return {
      laptopNote: t(
        language,
        pr.canOpenFixRoom === false ? "fix.room.notHost" : "fix.room.onLaptop",
      ),
    };
  }
  if (room.state === "offered") return { laptopNote: t(language, "fix.room.onLaptop") };
  if (room.state === "declined" || room.state === "denied") return {};
  return {
    progress: fixRoomLabel(room, language),
    team: room.team,
    ...(room.state === "closed" ? { closed: true as const } : {}),
  };
}

export type RoomMarkerTone = "warn" | "bad" | "good" | "muted" | "violet";

/** How a room marker line is drawn: its one readable line, cleaned and capped, and its tone.
 *  Routine (quiet) lines are one muted line; milestones carry a coloured bar. */
export function roomMarkerLabel(
  marker: { kind: string; quiet: boolean },
  text: string,
): { text: string; tone: RoomMarkerTone; muted: boolean } {
  const tones: Record<string, RoomMarkerTone> = {
    push: "warn",
    human: "bad",
    done: "good",
    closed: "muted",
  };
  const line = [...text.replace(/\s+/g, " ").trim()].slice(0, 300).join("");
  return {
    text: line,
    tone: marker.quiet ? "muted" : (tones[marker.kind] ?? "violet"),
    muted: marker.quiet,
  };
}

/** The thread's push line offers Push / Not yet only while its own request is the one waiting
 *  (the desktop's rule: a stale line never offers a decision). */
export function pendingPushFor(
  pushId: string | undefined,
  room: FixRoomInfo | undefined,
): PushRequest | undefined {
  const pending = room?.pendingPush;
  return pushId !== undefined && pending !== undefined && pending.id === pushId
    ? pending
    : undefined;
}

/** "Fixed · re-review" on a `done` line: the human's call, never automatic. */
export const offersFixed = (marker: { kind: string; quiet: boolean }, pr: PrInfo | undefined) =>
  marker.kind === "done" && isTrackedPr(pr) && !isDonePr(pr);

/** "agent wants to push 2 commits to branch (fixes #3, #5)". */
export function pushWantsLabel(req: PushRequest, language: Language): string {
  const fixes =
    req.tasks.length === 0
      ? ""
      : t(language, "fix.push.fixes", { list: req.tasks.map((n) => `#${n}`).join(", ") });
  return t(language, "fix.push.wants", {
    agent: req.agent,
    n: String(req.commits),
    branch: req.branch,
    fixes,
  });
}

/** What became of a decided request. `retry`: a push GitHub refused (or that failed) may be asked
 *  again; every other answer is final. */
export type PushResult =
  | "busy"
  | "pushed"
  | "held"
  | "unknown"
  | "expired"
  | "moved"
  | "rejected"
  | "failed"
  | "closed";

const PUSH_ERRORS = new Set<string>([
  "unknown",
  "expired",
  "moved",
  "rejected",
  "failed",
  "closed",
]);

/** Maps the laptop's decide answer (or a transport failure) to a result. */
export function pushResultOf(answer: unknown, push: boolean): PushResult {
  if (typeof answer === "object" && answer !== null) {
    const a = answer as { ok?: unknown; error?: unknown };
    if (a.ok === true) return push ? "pushed" : "held";
    if (typeof a.error === "string" && PUSH_ERRORS.has(a.error)) return a.error as PushResult;
  }
  return "failed";
}

export const pushRetryable = (r: PushResult | undefined): boolean =>
  r === undefined || r === "rejected" || r === "failed";

export function pushResultLabel(
  r: PushResult,
  language: Language,
  head?: string,
): string | undefined {
  if (r === "busy") return undefined;
  if (r === "pushed") {
    const sha = head === undefined || head === "" ? "" : ` ${head.slice(0, 7)}`;
    return t(language, "fix.push.pushed", { sha });
  }
  if (r === "held") return t(language, "fix.push.held");
  return t(language, `fix.push.err.${r}` as MessageKey);
}
