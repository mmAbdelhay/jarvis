// PR review comments, as the laptop's review service reports them over
// `reviews:list` / `reviews:thread`, plus the two phone actions (reply on
// GitHub, Deliver now). The app imports `@jarvis/core` type-only, and the
// list/thread shapes live in the desktop package, so the minimal wire
// shapes are mirrored here and every value is rebuilt field by field from
// `unknown` (plans-store.ts's store pattern, wire/push.ts's parse
// discipline): a malformed item is dropped, never thrown on, and any extra
// key on the wire is left behind.
import { type Language, t } from "./i18n";
import type { RpcClient, RpcResult } from "./rpc-client";

export type PrKey = string;

/** `owner/name#N`, bounded — the laptop's `PushData.pr` check, plus no
 *  owner or name made only of dots (`..` is never a GitHub name). */
const PR_KEY_PATTERN = /^[\w.-]+\/[\w.-]+#\d+$/;
const DOTS_ONLY = /(^|\/)\.+(\/|#)/;
const MAX_PR_KEY_CHARS = 140;

export function isPrKey(value: unknown): value is PrKey {
  return (
    typeof value === "string" &&
    value.length <= MAX_PR_KEY_CHARS &&
    PR_KEY_PATTERN.test(value) &&
    !DOTS_ONLY.test(value)
  );
}

/** A `[pr]` route param as expo-router hands it back: possibly an array,
 *  possibly still percent-encoded. A bad escape answers undefined. */
export function prKeyFromParam(value: unknown): PrKey | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== "string") return undefined;
  let decoded = first;
  if (first.includes("%")) {
    try {
      decoded = decodeURIComponent(first);
    } catch {
      return undefined;
    }
  }
  return isPrKey(decoded) ? decoded : undefined;
}

/** The thread route for an already-validated key, as one path segment. */
export function reviewRoute(key: PrKey): string {
  return `/reviews/${encodeURIComponent(key)}`;
}

export type ReviewPr = {
  repo: string;
  number: number;
  title: string;
  headRef: string;
  author: string;
  url: string;
  isDraft: boolean;
  role: "mine" | "review-requested" | "reviewed";
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";
  /** From a laptop that reads them; absent from an older one. */
  checks?: "success" | "failure" | "pending";
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  createdAt?: number;
  updatedAt?: number;
  /** The branch it merges into. */
  baseRef?: string;
  /** The description (at most 4_000 characters); only the thread has it, never the list. */
  body?: string;
  /** At most 10; only the thread has them. */
  labels?: string[];
  assignees?: string[];
  /** When the head commit was made. */
  lastCommitAt?: number;
};

/** The longest description or diff hunk the phone keeps. */
export const REVIEW_TEXT_MAX = 4_000;

/** The list sections, in the order shown; mirrors core's `ReviewGroup`. */
export type ReviewGroup =
  | "needs-review"
  | "changes-requested"
  | "approved"
  | "waiting"
  | "reviewed"
  | "drafts";
export const REVIEW_GROUP_ORDER: readonly ReviewGroup[] = [
  "needs-review",
  "changes-requested",
  "approved",
  "waiting",
  "reviewed",
  "drafts",
];
export type ReviewAttention = "stuck" | "needs-review" | "changes-requested" | null;

export type ReviewLink =
  | { kind: "linked"; paneKey: string; how: "manual" | "auto" }
  | { kind: "none" }
  | { kind: "ambiguous"; paneKeys: string[] };

export const WAIT_REASONS = [
  "no-link",
  "ambiguous",
  "no-agent",
  "unsupported",
  "approval-prompt",
  "busy",
  "typing",
  "batching",
  "paused",
  "nothing",
] as const;
export type ReviewWaitReason = (typeof WAIT_REASONS)[number];

export type ReviewListItem = {
  key: PrKey;
  pr: ReviewPr;
  link: ReviewLink;
  queued: number;
  delivered: number;
  waitReason?: ReviewWaitReason;
  lastActivity?: number;
  /** From the laptop; absent from an older one (`itemGroup` falls back to local rules). */
  group?: ReviewGroup;
  /** `null` is the laptop saying nothing is asked of you; absent means it did not say. */
  attention?: ReviewAttention;
  /** A review request nobody has touched for two days; absent from an older laptop. */
  stale?: boolean;
  /** The laptop's tracked people thread for this PR; absent when none or malformed. */
  prThread?: ReviewPrThread;
  /** The PR's fix room; absent when none or malformed. */
  fixRoom?: ReviewFixRoom;
};

export type ReviewFixRoom = { team: string; state: string };

export type ReviewPrThread = {
  conv: string;
  root: string;
  status: string;
  turn: "me" | "them" | "none";
};

export type ReviewCommentData = {
  id: string;
  kind: "issue" | "review-inline" | "review-body";
  author: string;
  isBot: boolean;
  body: string;
  path?: string;
  line?: number;
  createdAt: number;
  inReplyTo?: string;
  /** The diff around an inline comment, at most 4_000 characters. */
  diffHunk?: string;
};

export type ReviewCommentState = "queued" | "delivered" | "own" | "history";

export type ReviewThreadComment = {
  comment: ReviewCommentData;
  state: ReviewCommentState;
  /** From outside the repository's team: kept out of the agent until Send to session. */
  held?: true;
  deliveredTo?: string;
  deliveredAt?: number;
};

/** An "Ask agent to review" / "Post summary" the laptop is holding until the agent is idle. */
export type ReviewPending = { id: string; kind: "review" | "summary"; at: number };

export type ReviewThread = {
  key: PrKey;
  pr: ReviewPr;
  link: ReviewLink;
  waitReason?: ReviewWaitReason;
  comments: ReviewThreadComment[];
  /** Waiting instructions; none from a laptop that does not keep them. */
  pending: ReviewPending[];
  /** GitHub's review threads; absent from a laptop without them or when it could not read them. */
  threads?: ReviewThreadInfo[];
  /** The laptop project Check out would open a terminal in; absent when none matches. */
  checkoutProject?: string;
  prThread?: ReviewPrThread;
  fixRoom?: ReviewFixRoom;
};

/** One GitHub review thread: Resolve acts on `id`, shown on the comment `rootCommentId`. */
export type ReviewThreadInfo = {
  id: string;
  resolved: boolean;
  outdated: boolean;
  rootCommentId: string;
};

const THREAD_ID = /^[A-Za-z0-9_=-]{1,100}$/;

function parseThreads(value: unknown): ReviewThreadInfo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: ReviewThreadInfo[] = [];
  for (const entry of value) {
    const raw = record(entry);
    if (raw === undefined) continue;
    if (!str(raw.id) || !THREAD_ID.test(raw.id) || !str(raw.rootCommentId)) continue;
    out.push({
      id: raw.id,
      resolved: raw.resolved === true,
      outdated: raw.outdated === true,
      rootCommentId: raw.rootCommentId,
    });
  }
  return out;
}

/** A URL Copy link may put on the clipboard: https, host exactly github.com, no credentials. */
export function safeGithubUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" &&
      parsed.host === "github.com" &&
      parsed.username === "" &&
      parsed.password === ""
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

type Raw = Record<string, unknown>;

function record(value: unknown): Raw | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : undefined;
}

function str(value: unknown): value is string {
  return typeof value === "string";
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function time(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** An activity time worth showing: 0 means "never", not 1970. */
function activity(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** core's cleanInvisible (reviews/message.ts), mirrored: the app does not import @jarvis/core
 *  values. Drops bidi controls and zero-width characters from text written by other people. */
export function cleanInvisible(text: string): string {
  return (
    text
      // NEL, U+2028 and U+2029 are line breaks: shown as one, never joined or dropped.
      .replace(/[\u0085\u2028\u2029]/g, "\n")
      .replace(
        // biome-ignore lint/suspicious/noMisleadingCharacterClass: variation selectors and tag characters are listed on purpose, to be stripped.
        /[\p{Cf}\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu,
        "",
      )
  );
}

/** Up to ten non-empty strings; anything else is dropped. */
function names(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((entry): entry is string => str(entry) && entry !== "")
    .slice(0, 10)
    .map(cleanInvisible);
  return out.length === 0 ? undefined : out;
}

function parsePr(value: unknown): ReviewPr | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { repo, number, title, headRef, author, url, isDraft, role } = raw;
  if (!str(repo) || !count(number) || !str(title) || !str(headRef) || !str(author)) {
    return undefined;
  }
  if (!str(url) || typeof isDraft !== "boolean") return undefined;
  if (role !== "mine" && role !== "review-requested" && role !== "reviewed") return undefined;
  if (!isPrKey(`${repo}#${number}`)) return undefined;
  const decision = raw.reviewDecision;
  const reviewDecision =
    decision === "APPROVED" || decision === "CHANGES_REQUESTED" || decision === "REVIEW_REQUIRED"
      ? decision
      : undefined;
  const checks =
    raw.checks === "success" || raw.checks === "failure" || raw.checks === "pending"
      ? raw.checks
      : undefined;
  const mergeable =
    raw.mergeable === "MERGEABLE" || raw.mergeable === "CONFLICTING" || raw.mergeable === "UNKNOWN"
      ? raw.mergeable
      : undefined;
  const additions = count(raw.additions) ? raw.additions : undefined;
  const deletions = count(raw.deletions) ? raw.deletions : undefined;
  const changedFiles = count(raw.changedFiles) ? raw.changedFiles : undefined;
  const createdAt = activity(raw.createdAt) ? raw.createdAt : undefined;
  const updatedAt = activity(raw.updatedAt) ? raw.updatedAt : undefined;
  const baseRef = str(raw.baseRef) && raw.baseRef !== "" ? cleanInvisible(raw.baseRef) : undefined;
  const body =
    str(raw.body) && raw.body !== ""
      ? cleanInvisible(raw.body).slice(0, REVIEW_TEXT_MAX)
      : undefined;
  const labels = names(raw.labels);
  const assignees = names(raw.assignees);
  const lastCommitAt = activity(raw.lastCommitAt) ? raw.lastCommitAt : undefined;
  return {
    repo,
    number,
    title: cleanInvisible(title),
    headRef: cleanInvisible(headRef),
    author: cleanInvisible(author),
    url,
    isDraft,
    role,
    ...(reviewDecision === undefined ? {} : { reviewDecision }),
    ...(checks === undefined ? {} : { checks }),
    ...(mergeable === undefined ? {} : { mergeable }),
    ...(additions === undefined ? {} : { additions }),
    ...(deletions === undefined ? {} : { deletions }),
    ...(changedFiles === undefined ? {} : { changedFiles }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(baseRef === undefined ? {} : { baseRef }),
    ...(body === undefined ? {} : { body }),
    ...(labels === undefined ? {} : { labels }),
    ...(assignees === undefined ? {} : { assignees }),
    ...(lastCommitAt === undefined ? {} : { lastCommitAt }),
  };
}

function parseLink(value: unknown): ReviewLink | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  if (raw.kind === "none") return { kind: "none" };
  if (raw.kind === "linked") {
    if (!str(raw.paneKey) || (raw.how !== "manual" && raw.how !== "auto")) return undefined;
    return { kind: "linked", paneKey: raw.paneKey, how: raw.how };
  }
  if (raw.kind === "ambiguous") {
    if (!Array.isArray(raw.paneKeys) || !raw.paneKeys.every(str)) return undefined;
    return { kind: "ambiguous", paneKeys: [...raw.paneKeys] };
  }
  return undefined;
}

function parseWait(value: unknown): ReviewWaitReason | undefined {
  return typeof value === "string" && (WAIT_REASONS as readonly string[]).includes(value)
    ? (value as ReviewWaitReason)
    : undefined;
}

function parseItem(value: unknown): ReviewListItem | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const pr = parsePr(raw.pr);
  const link = parseLink(raw.link);
  if (pr === undefined || link === undefined) return undefined;
  if (!count(raw.queued) || !count(raw.delivered)) return undefined;
  const waitReason = parseWait(raw.waitReason);
  const lastActivity = activity(raw.lastActivity) ? raw.lastActivity : undefined;
  const group = (REVIEW_GROUP_ORDER as readonly unknown[]).includes(raw.group)
    ? (raw.group as ReviewGroup)
    : undefined;
  const prThread = parsePrThread(raw.prThread);
  const fixRoom = parseFixRoom(raw.fixRoom);
  const attention =
    raw.attention === null ||
    raw.attention === "stuck" ||
    raw.attention === "needs-review" ||
    raw.attention === "changes-requested"
      ? (raw.attention as ReviewAttention)
      : undefined;
  return {
    key: `${pr.repo}#${pr.number}`,
    pr,
    link,
    queued: raw.queued,
    delivered: raw.delivered,
    ...(waitReason === undefined ? {} : { waitReason }),
    ...(lastActivity === undefined ? {} : { lastActivity }),
    ...(group === undefined ? {} : { group }),
    ...(attention === undefined ? {} : { attention }),
    ...(raw.stale === true ? { stale: true } : {}),
    ...(prThread === undefined ? {} : { prThread }),
    ...(fixRoom === undefined ? {} : { fixRoom }),
  };
}

/** Only a joined, open or closed room is named; an offered, declined or denied one is not. */
export function fixRoomShown(room: ReviewFixRoom): boolean {
  return room.state === "joined" || room.state === "open" || room.state === "closed";
}

function parseFixRoom(value: unknown): ReviewFixRoom | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { team, state } = raw;
  if (!str(team) || team === "" || team.length > 100 || !str(state) || state === "") {
    return undefined;
  }
  return { team, state };
}

/** The room screen for a PR's fix room (the same route the chat's PR card takes). */
export function fixRoomRoute(room: ReviewFixRoom): {
  pathname: "/rooms";
  params: { fix: string; closed?: string };
} {
  return {
    pathname: "/rooms",
    params: room.state === "closed" ? { fix: room.team, closed: "1" } : { fix: room.team },
  };
}

function parsePrThread(value: unknown): ReviewPrThread | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { conv, root, status, turn } = raw;
  if (!str(conv) || conv === "" || !str(root) || root === "" || !str(status)) return undefined;
  if (turn !== "me" && turn !== "them" && turn !== "none") return undefined;
  return { conv, root, status, turn };
}

/** `reviews:list`'s value; a malformed item is dropped. */
export function parseReviewList(value: unknown): ReviewListItem[] {
  if (!Array.isArray(value)) return [];
  const items: ReviewListItem[] = [];
  for (const entry of value) {
    const item = parseItem(entry);
    if (item !== undefined) items.push(item);
  }
  return items;
}

function parseComment(value: unknown): ReviewCommentData | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { id, kind, author, isBot, body, path, line, createdAt, inReplyTo, diffHunk } = raw;
  if (!str(id) || !str(author) || typeof isBot !== "boolean" || !str(body)) return undefined;
  if (kind !== "issue" && kind !== "review-inline" && kind !== "review-body") return undefined;
  if (!time(createdAt)) return undefined;
  if (path !== undefined && !str(path)) return undefined;
  if (line !== undefined && !count(line)) return undefined;
  if (inReplyTo !== undefined && !str(inReplyTo)) return undefined;
  return {
    id,
    kind,
    author: cleanInvisible(author),
    isBot,
    body: cleanInvisible(body),
    createdAt,
    ...(path === undefined ? {} : { path: cleanInvisible(path) }),
    ...(line === undefined ? {} : { line }),
    ...(inReplyTo === undefined ? {} : { inReplyTo }),
    ...(str(diffHunk) && diffHunk !== ""
      ? { diffHunk: cleanInvisible(diffHunk).slice(0, REVIEW_TEXT_MAX) }
      : {}),
  };
}

function parseThreadComment(value: unknown): ReviewThreadComment | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const comment = parseComment(raw.comment);
  const state = raw.state;
  if (comment === undefined) return undefined;
  if (state !== "queued" && state !== "delivered" && state !== "own" && state !== "history") {
    return undefined;
  }
  const deliveredTo = str(raw.deliveredTo) ? raw.deliveredTo : undefined;
  const deliveredAt = time(raw.deliveredAt) ? raw.deliveredAt : undefined;
  return {
    comment,
    state,
    ...(raw.held === true ? { held: true as const } : {}),
    ...(deliveredTo === undefined ? {} : { deliveredTo }),
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
  };
}

function parsePending(value: unknown): ReviewPending[] {
  if (!Array.isArray(value)) return [];
  const out: ReviewPending[] = [];
  for (const entry of value) {
    const raw = record(entry);
    if (raw === undefined) continue;
    if (!str(raw.id) || !time(raw.at)) continue;
    if (raw.kind !== "review" && raw.kind !== "summary") continue;
    out.push({ id: raw.id, kind: raw.kind, at: raw.at });
  }
  return out;
}

/** `reviews:thread`'s value; undefined when the PR or link is malformed. */
export function parseReviewThread(value: unknown): ReviewThread | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const pr = parsePr(raw.pr);
  const link = parseLink(raw.link);
  if (pr === undefined || link === undefined) return undefined;
  const comments: ReviewThreadComment[] = [];
  if (Array.isArray(raw.comments)) {
    for (const entry of raw.comments) {
      const parsed = parseThreadComment(entry);
      if (parsed !== undefined) comments.push(parsed);
    }
  }
  const waitReason = parseWait(raw.waitReason);
  const threads = parseThreads(raw.threads);
  const prThread = parsePrThread(raw.prThread);
  const fixRoom = parseFixRoom(raw.fixRoom);
  return {
    key: `${pr.repo}#${pr.number}`,
    pr,
    link,
    ...(waitReason === undefined ? {} : { waitReason }),
    comments,
    pending: parsePending(raw.pending),
    ...(threads === undefined ? {} : { threads }),
    ...(str(raw.checkoutProject) && raw.checkoutProject !== ""
      ? { checkoutProject: raw.checkoutProject }
      : {}),
    ...(prThread === undefined ? {} : { prThread }),
    ...(fixRoom === undefined ? {} : { fixRoom }),
  };
}

// ---- laptop status ---------------------------------------------------------

export type ReviewsGhState =
  | { kind: "ok"; login: string }
  | { kind: "no-gh" }
  | { kind: "logged-out" }
  | { kind: "unreachable"; reason: "network" | "rate-limited" | "api" }
  | { kind: "checking" };

export type ReviewsStatus = {
  gh: ReviewsGhState;
  enabled: boolean;
  paused: string[];
  repoErrors: { repo: string; message: string }[];
  rateLimitedUntil?: number;
  lastOkAt?: number;
  /** The laptop's poll interval, to tell a dead poller from a quiet one. */
  intervalSeconds?: number;
  /** Repos with more PRs in a role than one listing holds: only the first 100 are shown. */
  truncated: string[];
};

export type ReviewsFreshness =
  | { kind: "notChecked" }
  | { kind: "stale"; lastOkAt: number }
  | { kind: "listening"; login: string; lastOkAt: number };

/** The listening line's state (the desktop's rule): stale after 3 intervals without a good tick. */
export function reviewsFreshness(status: ReviewsStatus, now: number): ReviewsFreshness | undefined {
  if (!status.enabled || status.gh.kind !== "ok") return undefined;
  if (status.lastOkAt === undefined) return { kind: "notChecked" };
  const interval = status.intervalSeconds ?? 60;
  return now - status.lastOkAt > 3 * interval * 1000
    ? { kind: "stale", lastOkAt: status.lastOkAt }
    : { kind: "listening", login: status.gh.login, lastOkAt: status.lastOkAt };
}

const MAX_REPO_ERRORS = 10;
const MAX_REPO_ERROR_CHARS = 200;

function parseGh(value: unknown): ReviewsGhState {
  const raw = record(value);
  if (raw === undefined) return { kind: "checking" };
  if (raw.kind === "ok" && str(raw.login)) return { kind: "ok", login: raw.login };
  if (raw.kind === "no-gh") return { kind: "no-gh" };
  if (raw.kind === "logged-out") return { kind: "logged-out" };
  if (raw.kind === "unreachable") {
    const reason = raw.reason === "network" || raw.reason === "rate-limited" ? raw.reason : "api";
    return { kind: "unreachable", reason };
  }
  // A kind from a newer laptop: never signed out, just not reachable by name.
  return { kind: "unreachable", reason: "api" };
}

/** `reviews:status`'s value; undefined when it is not an object. `gh: null`
 *  (the laptop's first check has not finished) is `checking`. */
export function parseReviewStatus(value: unknown): ReviewsStatus | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const repoErrors: { repo: string; message: string }[] = [];
  const errors = record(raw.repoErrors);
  if (errors !== undefined) {
    for (const [repo, message] of Object.entries(errors)) {
      if (repoErrors.length >= MAX_REPO_ERRORS) break;
      if (str(message)) repoErrors.push({ repo, message: message.slice(0, MAX_REPO_ERROR_CHARS) });
    }
  }
  const paused = Array.isArray(raw.paused) ? raw.paused.filter(str) : [];
  const truncated = Array.isArray(raw.truncated)
    ? raw.truncated.filter(str).slice(0, MAX_REPO_ERRORS)
    : [];
  const until = activity(raw.rateLimitedUntil) ? raw.rateLimitedUntil : undefined;
  const lastOkAt = activity(raw.lastOkAt) ? raw.lastOkAt : undefined;
  const intervalSeconds =
    typeof raw.intervalSeconds === "number" &&
    Number.isFinite(raw.intervalSeconds) &&
    raw.intervalSeconds > 0
      ? raw.intervalSeconds
      : undefined;
  return {
    gh: parseGh(raw.gh),
    enabled: raw.enabled !== false,
    paused,
    repoErrors,
    truncated,
    ...(until === undefined ? {} : { rateLimitedUntil: until }),
    ...(lastOkAt === undefined ? {} : { lastOkAt }),
    ...(intervalSeconds === undefined ? {} : { intervalSeconds }),
  };
}

export type ReviewsHomeModel =
  | { kind: "hidden" }
  | { kind: "setup"; reason: "no-gh" | "logged-out" | "off" | "unreachable" | "checking" }
  | { kind: "list"; items: ReviewListItem[]; count: number };

/** What Home shows for Reviews: the list, a setup card saying why there is
 *  none, or nothing (gh fine and no PRs, or a laptop without the channel). */
export function reviewsHomeModel(input: {
  status?: ReviewsStatus;
  statusUnsupported: boolean;
  items?: readonly ReviewListItem[];
}): ReviewsHomeModel {
  const items = [...(input.items ?? [])];
  if (input.statusUnsupported && items.length === 0) return { kind: "hidden" };
  const status = input.status;
  if (status !== undefined) {
    if (!status.enabled) return { kind: "setup", reason: "off" };
    if (status.gh.kind !== "ok") return { kind: "setup", reason: status.gh.kind };
  }
  if (items.length === 0) return { kind: "hidden" };
  return { kind: "list", items, count: needsYouCount(items) };
}

// ---- view models -----------------------------------------------------------

/** Nothing can receive the comments: no pane, several panes, or no agent. */
function blocked(reason: ReviewWaitReason | undefined): boolean {
  return (
    reason === "no-link" ||
    reason === "ambiguous" ||
    reason === "no-agent" ||
    reason === "paused" ||
    reason === "unsupported"
  );
}

/** The section of a PR; the same first-match rules as core's `reviewGroup`. */
function localGroup(pr: ReviewPr): ReviewGroup {
  if (pr.isDraft) return "drafts";
  if (pr.role === "review-requested") return "needs-review";
  if (pr.role === "reviewed") return "reviewed";
  if (pr.role === "mine" && pr.reviewDecision === "CHANGES_REQUESTED") return "changes-requested";
  if (pr.role === "mine" && pr.reviewDecision === "APPROVED") return "approved";
  return "waiting";
}

export function itemGroup(item: ReviewListItem): ReviewGroup {
  return item.group ?? localGroup(item.pr);
}

export function itemAttention(item: ReviewListItem): ReviewAttention {
  if (item.attention !== undefined) return item.attention;
  if (item.queued > 0 && (item.link.kind !== "linked" || blocked(item.waitReason))) return "stuck";
  const group = localGroup(item.pr);
  return group === "needs-review" || group === "changes-requested" ? group : null;
}

/** How many PRs need you: the one number on the nav badge and Home. */
export function needsYouCount(items: readonly ReviewListItem[]): number {
  return items.filter((item) => itemAttention(item) !== null).length;
}

function compareItems(a: ReviewListItem, b: ReviewListItem): number {
  const ga = itemGroup(a);
  const gb = itemGroup(b);
  const group = REVIEW_GROUP_ORDER.indexOf(ga) - REVIEW_GROUP_ORDER.indexOf(gb);
  if (group !== 0) return group;
  const stuck = Number(itemAttention(b) === "stuck") - Number(itemAttention(a) === "stuck");
  if (stuck !== 0) return stuck;
  const queued = Number(b.queued > 0) - Number(a.queued > 0);
  if (queued !== 0) return queued;
  return ga === "needs-review"
    ? (a.lastActivity ?? 0) - (b.lastActivity ?? 0)
    : (b.lastActivity ?? 0) - (a.lastActivity ?? 0);
}

/** The items under their section headers, sections in the laptop's order, empty ones left out. */
export function groupReviewItems(
  items: readonly ReviewListItem[],
): { group: ReviewGroup; items: ReviewListItem[] }[] {
  const sorted = [...items].sort(compareItems);
  const out: { group: ReviewGroup; items: ReviewListItem[] }[] = [];
  for (const item of sorted) {
    const group = itemGroup(item);
    const last = out.at(-1);
    if (last?.group === group) last.items.push(item);
    else out.push({ group, items: [item] });
  }
  return out;
}

export type ReviewCardChip =
  | { kind: "queued"; count: number }
  | { kind: "waiting"; count: number }
  | { kind: "delivered" }
  | { kind: "none" };

export type ReviewCardModel = {
  tone: "warning" | "danger" | "success" | "muted";
  linked: boolean;
  chip: ReviewCardChip;
  repoName: string;
  /** No pane will take the comments; the card says where to open one. */
  needsTerminal: boolean;
};

export function reviewCardModel(item: ReviewListItem): ReviewCardModel {
  const repoName = item.pr.repo.split("/").at(-1) ?? item.pr.repo;
  const linked = item.link.kind === "linked";
  const stuck = item.queued > 0 && (blocked(item.waitReason) || item.link.kind !== "linked");
  if (stuck) {
    return {
      tone: "danger",
      linked,
      chip: { kind: "waiting", count: item.queued },
      repoName,
      needsTerminal: item.link.kind !== "linked",
    };
  }
  if (item.queued > 0) {
    return {
      tone: "warning",
      linked,
      chip: { kind: "queued", count: item.queued },
      repoName,
      needsTerminal: false,
    };
  }
  if (item.delivered > 0) {
    return { tone: "success", linked, chip: { kind: "delivered" }, repoName, needsTerminal: false };
  }
  return { tone: "muted", linked, chip: { kind: "none" }, repoName, needsTerminal: false };
}

/** First-strong isolate: a Latin repo or branch name cannot reorder Arabic text around it. */
export function isolate(text: string): string {
  return `\u2068${text}\u2069`;
}

const CI_KEYS = {
  success: "reviews.ci.success",
  failure: "reviews.ci.failure",
  pending: "reviews.ci.pending",
} as const;

export type ReviewRowSignals = {
  ci?: "success" | "failure" | "pending";
  conflicts: boolean;
  size?: { additions: number; deletions: number; files: number };
  openedAt?: number;
  updatedAt?: number;
  stale: boolean;
};

/** What a row can say beyond its state: CI, conflicts, size, age, a stale request.
 *  An older laptop sends none of it, and the row shows none. */
export function reviewSignals(item: ReviewListItem): ReviewRowSignals {
  const { checks, mergeable, additions, deletions, changedFiles, createdAt, updatedAt } = item.pr;
  return {
    ...(checks === undefined ? {} : { ci: checks }),
    conflicts: mergeable === "CONFLICTING",
    ...(additions !== undefined && deletions !== undefined && changedFiles !== undefined
      ? { size: { additions, deletions, files: changedFiles } }
      : {}),
    ...(createdAt === undefined ? {} : { openedAt: createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    stale: item.stale === true,
  };
}

/** The row chip's i18n key: "done" only for a merged or closed thread. */
export function prThreadLabelKey(
  link: ReviewPrThread,
):
  | "reviews.prThread.me"
  | "reviews.prThread.them"
  | "reviews.prThread.none"
  | "reviews.prThread.open" {
  if (link.turn === "me") return "reviews.prThread.me";
  if (link.turn === "them") return "reviews.prThread.them";
  return link.status === "merged" || link.status === "closed"
    ? "reviews.prThread.none"
    : "reviews.prThread.open";
}

/** What the card says to a screen reader: the state and the link, not only the title. */
export function reviewCardA11yLabel(language: Language, item: ReviewListItem): string {
  const model = reviewCardModel(item);
  const repo = language === "ar" ? isolate(model.repoName) : model.repoName;
  const parts = [`#${item.pr.number} ${item.pr.title}`, repo];
  if (item.pr.isDraft) parts.push(t(language, "reviews.draft"));
  if (model.chip.kind === "queued") {
    parts.push(t(language, "reviews.queued", { count: model.chip.count }));
  } else if (model.chip.kind === "waiting") {
    parts.push(t(language, "reviews.waiting", { count: model.chip.count }));
  } else if (model.chip.kind === "delivered") parts.push(t(language, "reviews.delivered"));
  if (model.linked) parts.push(t(language, "reviews.linked"));
  const signals = reviewSignals(item);
  if (signals.ci !== undefined) parts.push(t(language, CI_KEYS[signals.ci]));
  if (signals.conflicts) parts.push(t(language, "reviews.conflicts"));
  if (signals.stale) parts.push(t(language, "reviews.staleRequest"));
  if (item.prThread !== undefined) parts.push(t(language, prThreadLabelKey(item.prThread)));
  if (item.fixRoom !== undefined && fixRoomShown(item.fixRoom)) {
    parts.push(
      t(language, item.fixRoom.state === "closed" ? "reviews.fixRoom.closed" : "reviews.fixRoom"),
    );
  }
  return parts.join(", ");
}

/** "now", "5m", "2h", "3d" — Latin digits in both languages, like format.ts. */
export function reviewAge(now: number, at: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Items in the laptop's order: section, then stuck, then queued, then by age. */
export function sortReviewItems(items: readonly ReviewListItem[]): ReviewListItem[] {
  return [...items].sort(compareItems);
}

export type ReviewThreadEntry = ReviewThreadComment & {
  replies: ReviewThreadComment[];
  /** One of the replies is yours (sent from the phone or the session). */
  replied: boolean;
  /** Never queued because it carries Jarvis's own marker (a colleague's
   *  comment quoting it): shown as skipped, not as "earlier". */
  skipped: boolean;
};

/** core's REVIEW_MARKER (reviews/types.ts) — the mobile app does not import
 *  @jarvis/core values. */
export const JARVIS_MARKER = "<!-- jarvis:auto -->";

/** Top-level comments in order, each with its replies nested under it. */
export function reviewThreadEntries(thread: ReviewThread): ReviewThreadEntry[] {
  const ids = new Set(thread.comments.map((item) => item.comment.id));
  const entries: ReviewThreadEntry[] = [];
  const byId = new Map<string, ReviewThreadEntry>();
  const sorted = [...thread.comments].sort((a, b) => a.comment.createdAt - b.comment.createdAt);
  for (const item of sorted) {
    const parent = item.comment.inReplyTo;
    if (parent !== undefined && ids.has(parent)) continue;
    const entry = {
      ...item,
      replies: [],
      replied: false,
      skipped: item.state === "history" && item.comment.body.includes(JARVIS_MARKER),
    };
    entries.push(entry);
    byId.set(item.comment.id, entry);
  }
  for (const item of sorted) {
    const parent = item.comment.inReplyTo;
    if (parent === undefined || !ids.has(parent)) continue;
    const entry = byId.get(parent);
    if (entry === undefined) continue;
    entry.replies.push(item);
    if (item.state === "own") entry.replied = true;
  }
  return entries;
}

export type ReviewThreadSectionEntry = ReviewThreadEntry & {
  /** GitHub's thread id, when the laptop read it. */
  threadId?: string;
  resolved: boolean;
  outdated: boolean;
};

/** The thread for display: issue comments and review bodies as the conversation,
 *  inline threads grouped by file (files by their first comment's time). */
export function reviewThreadSections(thread: ReviewThread): {
  conversation: ReviewThreadSectionEntry[];
  files: { path: string; entries: ReviewThreadSectionEntry[] }[];
} {
  const conversation: ReviewThreadSectionEntry[] = [];
  const byPath = new Map<string, ReviewThreadSectionEntry[]>();
  for (const entry of reviewThreadEntries(thread)) {
    const info = thread.threads?.find((t) => t.rootCommentId === entry.comment.id);
    const withInfo: ReviewThreadSectionEntry = {
      ...entry,
      resolved: info?.resolved === true,
      outdated: info === undefined ? entry.comment.line === undefined : info.outdated,
      ...(info === undefined ? {} : { threadId: info.id }),
    };
    const { path } = entry.comment;
    if (entry.comment.kind !== "review-inline" || path === undefined) {
      conversation.push(withInfo);
      continue;
    }
    const list = byPath.get(path) ?? [];
    list.push(withInfo);
    byPath.set(path, list);
  }
  const files = [...byPath].map(([path, entries]) => ({ path, entries }));
  files.sort(
    (a, b) => (a.entries[0]?.comment.createdAt ?? 0) - (b.entries[0]?.comment.createdAt ?? 0),
  );
  return { conversation, files };
}

// ---- panes and thread actions ---------------------------------------------

/** A live Terminal pane as the laptop names it (`reviews:panes`): the key and a label, nothing else. */
export type ReviewsPaneOption = { paneKey: string; label: string };

/** `reviews:panes`'s value; a malformed option is dropped and extra keys are left behind. */
export function parseReviewPanes(value: unknown): ReviewsPaneOption[] {
  if (!Array.isArray(value)) return [];
  const out: ReviewsPaneOption[] = [];
  for (const entry of value) {
    const raw = record(entry);
    if (raw === undefined || !str(raw.paneKey) || !str(raw.label)) continue;
    out.push({ paneKey: raw.paneKey, label: raw.label });
  }
  return out;
}

/** What a pane is called: the laptop's label, never the raw key. */
export function paneLabelOf(
  paneKey: string,
  panes: readonly ReviewsPaneOption[],
  fallback: string,
): string {
  return panes.find((pane) => pane.paneKey === paneKey)?.label ?? fallback;
}

export type ReviewThreadActions = {
  askReview: boolean;
  postSummary: boolean;
  pause: "pause" | "resume" | null;
  changeLink: boolean;
  unlink: boolean;
  /** Approve / Request changes: only on a PR that is not mine. */
  review: boolean;
  /** Open a terminal on the branch: for a PR with no linked pane. */
  checkout: boolean;
};

/** Which thread actions the screen offers (the desktop page's rule). */
export function threadActions(
  thread: ReviewThread,
  status: ReviewsStatus | undefined,
): ReviewThreadActions {
  const linked = thread.link.kind === "linked";
  const paneKey = thread.link.kind === "linked" ? thread.link.paneKey : undefined;
  return {
    askReview: thread.pr.role === "review-requested" && linked,
    postSummary: true,
    pause:
      paneKey === undefined ? null : status?.paused.includes(paneKey) === true ? "resume" : "pause",
    changeLink: true,
    unlink: linked,
    review: thread.pr.role !== "mine",
    checkout: !linked,
  };
}

/** `reviews:pollNow`'s value: it ran, or a check ran moments ago and `retryAt` says when to ask again. */
export type ReviewsPollOutcome =
  | { ran: true }
  | { ran: false; retryAt: number; retryInMs?: number };

function parsePollOutcome(value: unknown): ReviewsPollOutcome | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  if (raw.ran === true) return { ran: true };
  if (raw.ran === false && time(raw.retryAt)) {
    return time(raw.retryInMs)
      ? { ran: false, retryAt: raw.retryAt, retryInMs: raw.retryInMs }
      : { ran: false, retryAt: raw.retryAt };
  }
  return undefined;
}

// ---- store -----------------------------------------------------------------

export type ReviewsErrorCode =
  | "loadFailed"
  | "notFound"
  | "replyFailed"
  | "deliverFailed"
  | "cancelFailed"
  | "deliverWaiting"
  | "actionFailed";
/** `deliverWaiting` carries why the laptop held the paste (shown with the wait labels). */
export type ReviewsError = { code: ReviewsErrorCode; detail?: string; wait?: ReviewWaitReason };

export type ReviewsState = {
  items?: ReviewListItem[];
  /** When `items` was last read successfully (this phone's clock): what a failed refresh is stale by. */
  itemsAt?: number;
  status?: ReviewsStatus;
  /** The laptop has no `reviews:status` (old build) or a policy forbids it. */
  statusUnsupported?: boolean;
  thread?: ReviewThread;
  /** The live Terminal panes (`loadPanes`), labelled by the laptop. */
  panes?: ReviewsPaneOption[];
  error?: ReviewsError;
  /** Not an error: the laptop kept the instruction until the agent is idle. */
  notice?: "instructionQueued" | "instructionDuplicate" | "reviewSubmitted";
};

export type ReviewsStore = {
  state: ReviewsState;
  load(): Promise<void>;
  /** Re-reads only `reviews:status` (the screen does this every 30 s while focused). */
  refreshStatus(): Promise<void>;
  openThread(key: string): Promise<void>;
  reply(body: string, inReplyTo?: string): Promise<boolean>;
  deliverNow(): Promise<boolean>;
  /** Drops a waiting instruction on the open thread; false when it was not waiting any more. */
  cancelInstruction(id: string): Promise<boolean>;
  /** Check now: the outcome (`retryAt` while a recent check holds it), undefined when the call failed. */
  pollNow(): Promise<ReviewsPollOutcome | undefined>;
  loadPanes(): Promise<void>;
  /** Links the open thread to a pane, or unlinks it with `null`. */
  link(paneKey: string | null): Promise<boolean>;
  pause(paneKey: string, paused: boolean): Promise<boolean>;
  /** "Ask agent to review" on the open thread, in `paneKey`. */
  sendReview(paneKey: string): Promise<boolean>;
  postSummary(): Promise<boolean>;
  /** "Send to session": an earlier comment becomes a queued one. */
  requeue(commentId: string): Promise<boolean>;
  /** Approve or request changes on GitHub for the open thread (the screen confirms first). */
  submitReview(kind: "approve" | "request-changes", body: string): Promise<boolean>;
  resolveThread(threadId: string, resolved: boolean): Promise<boolean>;
  /** Opens a terminal on the laptop, on the open PR's branch. */
  checkout(): Promise<boolean>;
  clearError(): void;
  subscribe(cb: () => void): () => void;
};

export type ReviewsStoreDeps = {
  client: Pick<RpcClient, "call" | "onPush" | "subscribe" | "unsubscribe">;
  now?: () => number;
};

function rpcError(result: RpcResult, code: ReviewsErrorCode): ReviewsError {
  if (!result.ok && result.error.kind === "remote") return { code, detail: result.error.text };
  return { code };
}

/** A mutate call succeeded unless the laptop answered `{ok: false, reason}`. */
function refusal(value: unknown): string | undefined {
  const raw = record(value);
  if (raw === undefined || raw.ok !== false) return undefined;
  // A GitHub write answers `error` (gh's message), the rest `reason`.
  if (str(raw.error) && raw.error !== "") return raw.error;
  return str(raw.reason) ? raw.reason : "refused";
}

/** A confirm sheet may write only to the PR it was opened for: the screen and the loaded thread
 *  must both still be that PR. */
export function confirmStillValid(
  sheetKey: PrKey | undefined,
  screenKey: PrKey | undefined,
  threadKey: PrKey | undefined,
): boolean {
  return sheetKey !== undefined && sheetKey === screenKey && sheetKey === threadKey;
}

/** The i18n key for a refusal the laptop words in English ("Unknown thread", …); undefined for
 *  anything else, which reads as the generic "couldn't do that". */
export function knownRefusalKey(
  detail: string | undefined,
): "reviews.error.ownPr" | "reviews.error.unknownThread" | "reviews.error.unknownPr" | undefined {
  const text = (detail ?? "").trim().toLowerCase();
  if (text === "cannot review your own pull request") return "reviews.error.ownPr";
  if (text === "unknown thread") return "reviews.error.unknownThread";
  if (text === "unknown pr" || text.startsWith("unknown pull request")) {
    return "reviews.error.unknownPr";
  }
  return undefined;
}

/** gh's or the laptop's own words, as a secondary line: cleaned, capped at 300, and absent when
 *  the text is a known refusal or only a reason code ("failed", "no-project"). */
export function refusalDetailLine(detail: string | undefined): string | undefined {
  if (detail === undefined || knownRefusalKey(detail) !== undefined) return undefined;
  const text = cleanInvisible(detail).trim();
  if (text === "" || /^[a-z-]{1,24}$/.test(text)) return undefined;
  return text.slice(0, 300);
}

/** An instruction outcome saying one of that kind was already waiting. */
function duplicateOf(value: unknown): boolean {
  return record(value)?.duplicate === true;
}

/** The wait of a delivery outcome `{sent: false, wait}`; undefined otherwise. */
function heldBack(value: unknown): ReviewWaitReason | undefined {
  const raw = record(value);
  return raw !== undefined && raw.sent === false ? (parseWait(raw.wait) ?? "nothing") : undefined;
}

/** While focused, the status is re-read this often (the poller's last good tick). */
export const REVIEWS_STATUS_POLL_MS = 30_000;

/** A reviews:changed push waits this long, so a burst becomes one load. */
export const REVIEWS_PUSH_DEBOUNCE_MS = 150;

/** The longest reply the phone sends (the laptop's own cap). */
export const REVIEW_REPLY_MAX = 65_536;

/** "hh:mm" of when the list on screen was read; "—" when it never was. */
export function reviewsDataFrom(at: number | undefined): string {
  if (at === undefined) return "—";
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The search and repo filter: `#n`, title, repo and head branch, case-insensitive. */
export function filterReviewItems(
  items: readonly ReviewListItem[],
  f: { query: string; repo: string },
): ReviewListItem[] {
  const query = f.query.trim().toLowerCase();
  return items.filter((item) => {
    if (f.repo !== "" && item.pr.repo !== f.repo) return false;
    if (query === "") return true;
    const hay = `#${item.pr.number} ${item.pr.title} ${item.pr.repo} ${item.pr.headRef}`;
    return hay.toLowerCase().includes(query);
  });
}

/** A saved repo filter counts only while that repo is still listed; else "" (no filter). */
export function reviewsRepoFilter(repos: readonly string[], repo: string): string {
  return repos.includes(repo) ? repo : "";
}

/** After a send for `key`: drop the stored draft only if it still holds what was sent. */
export function clearSentDraft(key: PrKey, sentText: string): void {
  if (replyDrafts.get(key) === sentText) replyDrafts.delete(key);
}

// Unsent reply text per PR, kept for the app session (not across restarts), like the laptop's.
const replyDrafts = new Map<string, string>();
export function reviewDraft(key: PrKey): string {
  return replyDrafts.get(key) ?? "";
}
export function setReviewDraft(key: PrKey, text: string): void {
  if (text === "") replyDrafts.delete(key);
  else replyDrafts.set(key, text);
}

// A reply that is posting, per PR, for the app session: a screen opened again for the same PR
// mid-post sees it, shows Send disabled, and clears its box when the post lands.
const replySending = new Map<string, string>();
const replySendListeners = new Set<(key: PrKey, landed: string | undefined) => void>();
/** True while a reply to this PR is posting. */
export function replyInFlight(key: PrKey): boolean {
  return replySending.has(key);
}
export function beginReplySend(key: PrKey, sentText: string): void {
  replySending.set(key, sentText);
  for (const listener of [...replySendListeners]) listener(key, undefined);
}
/** The post finished. On success the stored draft goes if it still holds the sent text, and
 *  listeners hear `landed` (the sent text) so a mounted box can clear itself the same way. */
export function endReplySend(key: PrKey, sentText: string, ok: boolean): void {
  replySending.delete(key);
  if (ok) clearSentDraft(key, sentText);
  for (const listener of [...replySendListeners]) listener(key, ok ? sentText : undefined);
}
export function subscribeReplySend(
  listener: (key: PrKey, landed: string | undefined) => void,
): () => void {
  replySendListeners.add(listener);
  return () => replySendListeners.delete(listener);
}

export function createReviewsStore(deps: ReviewsStoreDeps): ReviewsStore {
  const state: ReviewsState = {};
  const listeners = new Set<() => void>();
  let stopPush: (() => void) | undefined;
  let threadKey: PrKey | undefined;
  let threadSequence = 0;
  let loadSequence = 0;
  /** Its own counter: a status-only read never discards a list load, nor the reverse. */
  let statusSequence = 0;
  /** Pushes waiting out the debounce: `null` (any PR) wins over a key. */
  let pushed: { key: unknown } | undefined;
  let pushTimer: ReturnType<typeof setTimeout> | undefined;

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  async function refreshStatus(): Promise<void> {
    const sequence = ++statusSequence;
    const result = await deps.client.call("reviews:status", []);
    if (sequence !== statusSequence) return;
    const status = result.ok ? parseReviewStatus(result.value) : undefined;
    if (status !== undefined) state.status = status;
    // A failed read still redraws: the line goes stale as time passes.
    emit();
  }

  async function load(): Promise<void> {
    const sequence = ++loadSequence;
    // A full load carries a newer status than any status-only read in flight.
    ++statusSequence;
    // Status first: a test double hands results out in call order.
    const [statusResult, result] = await Promise.all([
      deps.client.call("reviews:status", []),
      deps.client.call("reviews:list", []),
    ]);
    if (sequence !== loadSequence) return;
    if (statusResult.ok) {
      const status = parseReviewStatus(statusResult.value);
      if (status !== undefined) state.status = status;
      state.statusUnsupported = false;
    } else if (
      statusResult.error.kind === "remote" &&
      (statusResult.error.code === "unknown-channel" || statusResult.error.code === "forbidden")
    ) {
      state.statusUnsupported = true;
      state.status = undefined;
    }
    if (!result.ok) state.error = rpcError(result, "loadFailed");
    else {
      state.items = parseReviewList(result.value);
      state.itemsAt = (deps.now ?? Date.now)();
      if (state.error?.code === "loadFailed") state.error = undefined;
    }
    emit();
  }

  async function openThread(key: string): Promise<void> {
    if (!isPrKey(key)) {
      state.error = { code: "notFound" };
      emit();
      return;
    }
    if (threadKey !== key) state.thread = undefined;
    threadKey = key;
    const sequence = ++threadSequence;
    const result = await deps.client.call("reviews:thread", [key]);
    if (sequence !== threadSequence) return;
    const parsed = result.ok ? parseReviewThread(result.value) : undefined;
    // A thread for some other PR is as good as none.
    const thread = parsed?.key === key ? parsed : undefined;
    if (!result.ok) state.error = rpcError(result, "loadFailed");
    else if (thread === undefined) {
      state.thread = undefined;
      state.error = { code: "notFound" };
    } else {
      state.thread = thread;
      if (state.error?.code === "loadFailed" || state.error?.code === "notFound") {
        state.error = undefined;
      }
    }
    emit();
  }

  async function mutate(
    channel: string,
    args: unknown[],
    code: ReviewsErrorCode,
    instruction = false,
    mustBeTrue = false,
  ): Promise<boolean> {
    if (state.error !== undefined || state.notice !== undefined) {
      state.error = undefined;
      state.notice = undefined;
      emit();
    }
    // Never kept for later: it would run long after the person gave up on it.
    const result = await deps.client.call(channel, args, { whenNotOpen: "reject" });
    const refused = result.ok ? refusal(result.value) : undefined;
    const wait = result.ok ? heldBack(result.value) : undefined;
    if (wait !== undefined && instruction) {
      // An instruction (review, summary) the laptop keeps until the agent is idle.
      state.notice = duplicateOf(result.ok ? result.value : undefined)
        ? "instructionDuplicate"
        : "instructionQueued";
      if (threadKey !== undefined) await openThread(threadKey);
      else emit();
      return true;
    }
    if (wait !== undefined) {
      state.error = { code: "deliverWaiting", wait };
      emit();
      return false;
    }
    // requeue answers a bare boolean: false means nothing was queued.
    const notTrue = mustBeTrue && result.ok && result.value !== true;
    if (!result.ok || refused !== undefined || notTrue) {
      state.error = result.ok ? { code, detail: refused } : rpcError(result, code);
      emit();
      return false;
    }
    state.error = undefined;
    if (threadKey !== undefined) await openThread(threadKey);
    return true;
  }

  async function reply(body: string, inReplyTo?: string): Promise<boolean> {
    const text = body.trim();
    if (threadKey === undefined || text.length === 0) return false;
    const args = inReplyTo === undefined ? [threadKey, text] : [threadKey, text, inReplyTo];
    return mutate("reviews:reply", args, "replyFailed");
  }

  async function deliverNow(): Promise<boolean> {
    if (threadKey === undefined) return false;
    return mutate("reviews:deliverNow", [threadKey], "deliverFailed");
  }

  async function cancelInstruction(id: string): Promise<boolean> {
    if (threadKey === undefined) return false;
    state.error = undefined;
    const result = await deps.client.call("reviews:cancelInstruction", [threadKey, id], {
      whenNotOpen: "reject",
    });
    if (!result.ok) {
      state.error = rpcError(result, "cancelFailed");
      emit();
      return false;
    }
    await openThread(threadKey);
    return result.value === true;
  }

  async function pollNow(): Promise<ReviewsPollOutcome | undefined> {
    const result = await deps.client.call("reviews:pollNow", []);
    const outcome = result.ok ? parsePollOutcome(result.value) : undefined;
    if (outcome?.ran === true) await load();
    return outcome;
  }

  async function loadPanes(): Promise<void> {
    const result = await deps.client.call("reviews:panes", []);
    state.panes = result.ok ? parseReviewPanes(result.value) : [];
    emit();
  }

  async function link(paneKey: string | null): Promise<boolean> {
    if (threadKey === undefined) return false;
    return mutate("reviews:link", [threadKey, paneKey], "actionFailed");
  }

  async function pause(paneKey: string, paused: boolean): Promise<boolean> {
    const done = await mutate("reviews:pause", [paneKey, paused], "actionFailed");
    // Which panes are paused lives in the status.
    if (done) await refreshStatus();
    return done;
  }

  async function sendReview(paneKey: string): Promise<boolean> {
    if (threadKey === undefined) return false;
    return mutate("reviews:sendReview", [threadKey, paneKey], "actionFailed", true);
  }

  async function postSummary(): Promise<boolean> {
    if (threadKey === undefined) return false;
    return mutate("reviews:postSummary", [threadKey], "actionFailed", true);
  }

  async function requeue(commentId: string): Promise<boolean> {
    if (threadKey === undefined) return false;
    return mutate("reviews:requeue", [threadKey, commentId], "actionFailed", false, true);
  }

  async function submitReview(kind: "approve" | "request-changes", body: string): Promise<boolean> {
    if (threadKey === undefined) return false;
    if (kind === "request-changes" && body.trim() === "") return false;
    const done = await mutate("reviews:submitReview", [threadKey, kind, body], "actionFailed");
    if (done) {
      state.notice = "reviewSubmitted";
      emit();
    }
    return done;
  }

  async function resolveThread(threadId: string, resolved: boolean): Promise<boolean> {
    if (threadKey === undefined || !THREAD_ID.test(threadId)) return false;
    return mutate("reviews:resolveThread", [threadKey, threadId, resolved], "actionFailed");
  }

  async function checkout(): Promise<boolean> {
    if (threadKey === undefined) return false;
    return mutate("reviews:checkout", [threadKey], "actionFailed");
  }

  function clearError(): void {
    if (state.error === undefined && state.notice === undefined) return;
    state.error = undefined;
    state.notice = undefined;
    emit();
  }

  function subscribe(cb: () => void): () => void {
    listeners.add(cb);
    if (listeners.size === 1) {
      stopPush = deps.client.onPush("reviews:changed", (payload) => {
        pushed =
          pushed === undefined
            ? { key: payload }
            : { key: pushed.key === payload ? payload : null };
        if (pushTimer !== undefined) return;
        pushTimer = setTimeout(() => {
          pushTimer = undefined;
          const key = pushed?.key;
          pushed = undefined;
          void load();
          if (threadKey !== undefined && (key === null || key === threadKey)) {
            void openThread(threadKey);
          }
        }, REVIEWS_PUSH_DEBOUNCE_MS);
      });
      deps.client.subscribe("reviews:changed");
    }
    return () => {
      listeners.delete(cb);
      if (listeners.size === 0) {
        stopPush?.();
        stopPush = undefined;
        if (pushTimer !== undefined) clearTimeout(pushTimer);
        pushTimer = undefined;
        pushed = undefined;
        deps.client.unsubscribe("reviews:changed");
      }
    };
  }

  return {
    state,
    load,
    refreshStatus,
    openThread,
    reply,
    deliverNow,
    cancelInstruction,
    pollNow,
    loadPanes,
    link,
    pause,
    sendReview,
    postSummary,
    requeue,
    submitReview,
    resolveThread,
    checkout,
    clearError,
    subscribe,
  };
}
