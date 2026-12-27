// PR review threads: a thread whose first message is a GitHub pull request link can be tracked
// as a review. Who asked, what was decided and whose turn it is travel as plain signed thread
// replies with a marker line, so a peer without this feature shows readable text and acks them
// like any message (no new frame or op kind: an older peer never acks one of those).
//
//   🔀 Tracking PR review: acme/api#412        ← the announcement
//   jarvis-pr:acme/api#412
//
//   ● Requested changes                        ← a manual state
//   jarvis-pr-state:changes-requested
//
// Everything here is pure: the marker format, the status a thread derives from its markers and
// from what GitHub says, and the polling delay. The desktop service (core/collab-prs.ts) holds
// the state and talks to `gh`.
import { firstPrRef, type PrRef } from "../reviews/pr-url.js";

export type PrManualState =
  | "changes-requested"
  | "approved"
  | "fixed"
  | "merged"
  | "closed"
  /** Undoes a manual "merged" or "closed": the thread shows its state from before the mark. */
  | "reopened";
export const PR_MANUAL_STATES: readonly PrManualState[] = [
  "changes-requested",
  "approved",
  "fixed",
  "merged",
  "closed",
  "reopened",
];

export type PrStatus =
  | "waiting-review"
  | "changes-requested"
  | "re-review"
  | "approved"
  | "merged"
  | "closed"
  | "draft";
export type PrTurn = "me" | "them" | "none";

const REPO_CHARS = "[A-Za-z0-9_.-]{1,100}\\/[A-Za-z0-9_.-]{1,100}";
const REPO_RE = new RegExp(`^${REPO_CHARS}$`);
const PR_KEY_RE = new RegExp(`^(${REPO_CHARS})#(\\d{1,8})$`);
const MAX_PR_NUMBER = 10_000_000;
const READABLE_MAX = 200;

/** `owner/repo#n` is a safe name: letters, digits, `_.-` only, and a sensible number. */
export function validPrRef(ref: PrRef): boolean {
  return (
    REPO_RE.test(ref.repo) &&
    !ref.repo.startsWith("-") &&
    !ref.repo.includes("..") &&
    Number.isSafeInteger(ref.number) &&
    ref.number >= 1 &&
    ref.number <= MAX_PR_NUMBER
  );
}

/** The PR a `owner/repo#n` key names, or undefined when it is not a valid one (inverse of prRefKey). */
export function parsePrKey(key: string): PrRef | undefined {
  const m = PR_KEY_RE.exec(key);
  if (m === null) return undefined;
  const ref = { repo: m[1] as string, number: Number(m[2]) };
  return validPrRef(ref) ? ref : undefined;
}

export const prRefKey = (ref: PrRef): string => `${ref.repo}#${ref.number}`;

const READABLE: Record<PrManualState, string> = {
  "changes-requested": "● Requested changes",
  approved: "● Approved",
  fixed: "● Fixed · ready for re-review",
  merged: "● Merged",
  closed: "● Closed",
  reopened: "● Reopened",
};

/** The announcement that a thread tracks a PR (a normal thread reply). */
export function prTrackLine(ref: PrRef): string {
  return `🔀 Tracking PR review: ${prRefKey(ref)}\njarvis-pr:${prRefKey(ref)}`;
}

/** A manual state change (a normal thread reply). */
export function prStateLine(state: PrManualState): string {
  return `${READABLE[state]}\njarvis-pr-state:${state}`;
}

export type PrMarker = { kind: "track"; ref: PrRef } | { kind: "state"; state: PrManualState };

const TRACK_RE = new RegExp(`^jarvis-pr:(${REPO_CHARS})#(\\d{1,8})$`);
const STATE_RE = /^jarvis-pr-state:([a-z-]{1,24})$/;

/** The marker a message is, or undefined for any other text: exactly one readable line, then the
 *  marker line. Untrusted: a malformed or out-of-range marker is plain text. */
export function parsePrMarker(text: string): PrMarker | undefined {
  const lines = text.trim().split("\n");
  if (lines.length !== 2) return undefined;
  const [readable, marker] = lines as [string, string];
  if (readable.length > READABLE_MAX) return undefined;
  const track = TRACK_RE.exec(marker);
  if (track !== null) {
    const ref = { repo: track[1] as string, number: Number(track[2]) };
    // The readable line must say what the marker says (an old peer and previews show it).
    return validPrRef(ref) && readable === prTrackLine(ref).split("\n")[0]
      ? { kind: "track", ref }
      : undefined;
  }
  const state = STATE_RE.exec(marker)?.[1];
  if (
    state !== undefined &&
    (PR_MANUAL_STATES as readonly string[]).includes(state) &&
    readable === READABLE[state as PrManualState]
  ) {
    return { kind: "state", state: state as PrManualState };
  }
  return undefined;
}

/** A marker message as its readable first line (for previews); other text unchanged. */
export function stripPrMarker(text: string): string {
  return parsePrMarker(text) === undefined ? text : (text.trim().split("\n")[0] as string);
}

const LOOSE_URL_RE = /https?:\/\/\S+/g;
const MAIN_CONTENT_MAX = 140;

/** The PR a message is about, when a PR link is its main content: the link with a few words of
 *  its own ("please review …"), not a long message that happens to mention one. */
export function prLinkOf(text: string): PrRef | undefined {
  if (parsePrMarker(text) !== undefined) return undefined;
  const ref = firstPrRef(text);
  if (ref === undefined || !validPrRef(ref)) return undefined;
  return text.replace(LOOSE_URL_RE, " ").trim().length <= MAIN_CONTENT_MAX ? ref : undefined;
}

// ---- derived state --------------------------------------------------------------------------

export type PrReview = {
  author: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
  at: number;
  comments?: number;
};

/** What `gh pr view` says about a PR. Times are ms. */
/** The head commit's checks, summed up. */
export type PrChecks = "passing" | "failing" | "running";

export type PrGhSnapshot = {
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  title: string;
  author: string;
  /** The PR's head branch (`headRefName`). */
  headRefName?: string;
  /** The commit the PR's head branch is at. */
  headRefOid?: string;
  /** True for a PR from a fork: its branch name is not origin's. */
  isCrossRepository?: boolean;
  /** The repository the head branch lives in (the push target's URL is built from these). */
  headRepoOwner?: string;
  headRepoName?: string;
  reviewDecision?: string;
  checks?: PrChecks;
  reviews: PrReview[];
  /** Logins asked for a review. */
  reviewRequests: string[];
  commits: { at: number }[];
  mergedAt?: number;
  closedAt?: number;
};

export type PrEventKind =
  | "asked"
  | "changes-requested"
  | "approved"
  | "fixed"
  | "pushed"
  | "merged"
  | "closed"
  | "reopened";

export type PrEvent = { at: number; kind: PrEventKind; by?: string; comments?: number };

export type PrMarkerEvent = { from: string; at: number; state: PrManualState };

export type PrDerived = {
  status: PrStatus;
  turn: PrTurn;
  round: number;
  /** Who wrote the PR: GitHub's author when known, else whoever posted the link. */
  author: string;
  events: PrEvent[];
};

const EVENTS_MAX = 40;
const SAME_EVENT_MS = 10 * 60_000;

const MANUAL_STATUS: Record<Exclude<PrManualState, "reopened">, PrStatus> = {
  "changes-requested": "changes-requested",
  approved: "approved",
  fixed: "re-review",
  merged: "merged",
  closed: "closed",
};

type StandingMarker = PrMarkerEvent & { state: Exclude<PrManualState, "reopened"> };
const isDoneMark = (m: StandingMarker | undefined): boolean =>
  m?.state === "merged" || m?.state === "closed";

/** The markers (oldest first) that still count for the status. A manual "merged" or "closed"
 *  stands while GitHub says the PR is open: its dev and uat copies may be merged while the one
 *  tracked here, to master, waits. "Reopened" undoes it, and so does newer work on the PR: a
 *  commit, an approval or a change request (a comment does not, bots post those). */
function standingMarkers(
  markers: readonly PrMarkerEvent[],
  gh: PrGhSnapshot | undefined,
): StandingMarker[] {
  let standing: StandingMarker[] = [];
  for (const { state, ...m } of markers) {
    if (state === "reopened") standing = standing.filter((s) => !isDoneMark(s));
    else standing.push({ ...m, state });
  }
  const last = standing.at(-1);
  if (last === undefined || !isDoneMark(last) || gh === undefined) return standing;
  const newest = Math.max(
    0,
    ...gh.commits.map((c) => c.at),
    ...gh.reviews
      .filter((r) => r.state === "APPROVED" || r.state === "CHANGES_REQUESTED")
      .map((r) => r.at),
  );
  return newest > last.at ? standing.filter((s) => !isDoneMark(s)) : standing;
}

function ghStatus(gh: PrGhSnapshot): { status: PrStatus; at: number } {
  if (gh.state === "MERGED") return { status: "merged", at: gh.mergedAt ?? 0 };
  if (gh.state === "CLOSED") return { status: "closed", at: gh.closedAt ?? 0 };
  if (gh.isDraft) return { status: "draft", at: 0 };
  const decisive = gh.reviews
    .filter((r) => r.state === "APPROVED" || r.state === "CHANGES_REQUESTED")
    .sort((a, b) => a.at - b.at)
    .at(-1);
  if (decisive === undefined) return { status: "waiting-review", at: 0 };
  const lastCommit = Math.max(0, ...gh.commits.map((c) => c.at));
  if (decisive.state === "CHANGES_REQUESTED") {
    return lastCommit > decisive.at
      ? { status: "re-review", at: lastCommit }
      : { status: "changes-requested", at: decisive.at };
  }
  if (gh.reviewDecision === "CHANGES_REQUESTED")
    return { status: "changes-requested", at: decisive.at };
  return { status: "approved", at: decisive.at };
}

/** Whether a reviewer is the one the PR waits on: GitHub asked them, they reviewed before the
 *  latest push, they review through markers here, the chat is 1:1, or GitHub has no reviewer
 *  set at all (the link was only shared in chat). Without GitHub data it is a guess, so everyone
 *  who is not the author counts. */
function waitsOnMe(
  self: string,
  gh: PrGhSnapshot | undefined,
  markers: readonly PrMarkerEvent[],
  direct: boolean,
): boolean {
  if (gh === undefined || direct) return true;
  const me = self.toLowerCase();
  if (
    markers.some(
      (m) =>
        m.from.toLowerCase() === me && (m.state === "approved" || m.state === "changes-requested"),
    )
  ) {
    return true;
  }
  // A comment-only review does not make anyone "the reviewer".
  const decisive = gh.reviews.filter(
    (r) => r.state === "APPROVED" || r.state === "CHANGES_REQUESTED",
  );
  if (gh.reviewRequests.length === 0 && decisive.length === 0) return true;
  if (gh.reviewRequests.some((r) => r.toLowerCase() === me)) return true;
  const lastCommit = Math.max(0, ...gh.commits.map((c) => c.at));
  return gh.reviews.some(
    (r) =>
      r.author.toLowerCase() === me &&
      (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED") &&
      r.at < lastCommit,
  );
}

function turnOf(status: PrStatus, isAuthor: boolean, asked: boolean): PrTurn {
  switch (status) {
    case "waiting-review":
    case "re-review":
      return isAuthor ? "them" : asked ? "me" : "none";
    case "changes-requested":
      return isAuthor ? "me" : "them";
    case "approved":
    case "draft":
      return isAuthor ? "me" : "none";
    default:
      return "none";
  }
}

/** Review rounds after the first: each push or "fixed" marker after changes were asked for. The
 *  markers and GitHub are walked together in time, so a fix both posted and pushed counts once,
 *  and a second "fixed" with nothing in between does not count again. */
function cycles(markers: readonly PrMarkerEvent[], gh: PrGhSnapshot | undefined): number {
  type Step = { at: number; kind: "ask" | "fix" | "push" | "other" };
  const steps: Step[] = [
    ...markers.map(
      (m): Step => ({
        at: m.at,
        kind: m.state === "changes-requested" ? "ask" : m.state === "fixed" ? "fix" : "other",
      }),
    ),
    ...(gh?.reviews ?? [])
      .filter((r) => r.state === "CHANGES_REQUESTED")
      .map((r): Step => ({ at: r.at, kind: "ask" })),
    ...(gh?.commits ?? []).map((c): Step => ({ at: c.at, kind: "push" })),
  ].sort((a, b) => a.at - b.at || Number(b.kind === "ask") - Number(a.kind === "ask"));
  let pending = false;
  let afterFix = false;
  let n = 0;
  for (const s of steps) {
    if (s.kind === "ask") {
      pending = true;
      afterFix = false;
    } else if (s.kind === "push") {
      if (pending) {
        n += 1;
        pending = false;
        afterFix = true;
      }
    } else if (s.kind === "fix") {
      // Without a recorded request (the reviewer is on an older Jarvis) a "fixed" still counts.
      if (pending || !afterFix) n += 1;
      pending = false;
      afterFix = true;
    } else afterFix = false;
  }
  return n;
}

/** The status, round, whose turn and timeline of one PR thread, for `self`. Each person derives
 *  their own turn. GitHub wins over the manual markers when it knows something newer, and always
 *  when it says the PR is merged or closed. */
export function derivePr(input: {
  self: string;
  rootFrom: string;
  rootAt: number;
  markers: readonly PrMarkerEvent[];
  gh?: PrGhSnapshot;
  /** The conversation is 1:1: the other member is the reviewer. */
  direct?: boolean;
}): PrDerived {
  const { gh } = input;
  const markers = [...input.markers].sort((a, b) => a.at - b.at);
  const lastMarker = standingMarkers(markers, gh).at(-1);
  let status: PrStatus =
    lastMarker === undefined ? "waiting-review" : MANUAL_STATUS[lastMarker.state];
  if (gh !== undefined) {
    const g = ghStatus(gh);
    const terminal = g.status === "merged" || g.status === "closed";
    if (
      terminal ||
      (g.status === "draft" && !isDoneMark(lastMarker)) ||
      (lastMarker === undefined ? g.at > 0 : g.at > lastMarker.at)
    ) {
      status = g.status;
    }
  }
  const round = 1 + cycles(markers, gh);
  const author = gh?.author || input.rootFrom;
  const isAuthor = author.toLowerCase() === input.self.toLowerCase();

  const events: PrEvent[] = [{ at: input.rootAt, kind: "asked", by: input.rootFrom }];
  for (const m of markers) events.push({ at: m.at, kind: m.state, by: m.from });
  if (gh !== undefined) {
    const has = (kind: PrEventKind, at: number): boolean =>
      events.some((e) => e.kind === kind && Math.abs(e.at - at) <= SAME_EVENT_MS);
    const decisive = gh.reviews.filter(
      (r) => r.state === "APPROVED" || r.state === "CHANGES_REQUESTED",
    );
    for (const r of decisive) {
      const kind = r.state === "APPROVED" ? "approved" : "changes-requested";
      if (has(kind, r.at)) continue;
      events.push({
        at: r.at,
        kind,
        by: r.author,
        ...(r.comments === undefined || r.comments === 0 ? {} : { comments: r.comments }),
      });
    }
    // One "pushed" per review: the first push after it.
    const sorted = [...decisive].sort((a, b) => a.at - b.at);
    for (const r of sorted) {
      if (r.state !== "CHANGES_REQUESTED") continue;
      const next = gh.commits
        .map((c) => c.at)
        .filter((t) => t > r.at)
        .sort((a, b) => a - b)[0];
      if (next !== undefined && !has("fixed", next)) {
        events.push({ at: next, kind: "pushed", by: gh.author });
      }
    }
    if (gh.state === "MERGED" && !has("merged", gh.mergedAt ?? 0)) {
      events.push({ at: gh.mergedAt ?? 0, kind: "merged" });
    }
    if (gh.state === "CLOSED" && !has("closed", gh.closedAt ?? 0)) {
      events.push({ at: gh.closedAt ?? 0, kind: "closed" });
    }
  }
  events.sort((a, b) => a.at - b.at);
  return {
    status,
    turn: turnOf(status, isAuthor, waitsOnMe(input.self, gh, markers, input.direct === true)),
    round,
    author,
    events: events.slice(-EVENTS_MAX),
  };
}

const POLL_ACTIVE_MS = 2 * 60_000;
const POLL_IDLE_MS = 10 * 60_000;
const POLL_MAX_MS = 60 * 60_000;

/** The wait before asking GitHub about a tracked PR again: 2 minutes while the app is in use,
 *  10 when idle, doubling with each failure in a row (rate limits, no access). */
export function prPollDelay(input: { active: boolean; failures: number }): number {
  const base = input.active ? POLL_ACTIVE_MS : POLL_IDLE_MS;
  return Math.min(POLL_MAX_MS, base * 2 ** Math.min(Math.max(0, input.failures), 10));
}

// ---- GitHub port ----------------------------------------------------------------------------

export type PrStateResult =
  | { kind: "ok"; snapshot: PrGhSnapshot }
  /** No `gh`, not signed in, or no access to that repository. */
  | { kind: "unavailable" }
  | { kind: "rate-limited" };

/** What the desktop service needs from `gh` (a fake in tests; never the real GitHub). */
export type PrGhPort = {
  prState(ref: PrRef): Promise<PrStateResult>;
  /** Submits a review on GitHub (only when the user asks for "also on GitHub"). */
  submitReview(
    ref: PrRef,
    kind: "approve" | "request-changes",
    body: string,
  ): Promise<{ ok: true } | { ok: false; error: string }>;
};
