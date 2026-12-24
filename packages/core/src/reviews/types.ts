export type PrKey = string;

export function prKey(repo: string, number: number): PrKey {
  return `${repo}#${number}`;
}

export type PullRequest = {
  repo: string;
  number: number;
  title: string;
  headRef: string;
  author: string;
  url: string;
  isDraft: boolean;
  role: "mine" | "review-requested" | "reviewed";
  /** GitHub's overall verdict on the PR, when it has one. */
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";
  /** The signed-in user's latest review of the PR (epoch ms), when they left one. */
  myReview?: {
    state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";
    at: number;
  };
  /** The head commit's CI roll-up; absent when GitHub reports none. */
  checks?: "success" | "failure" | "pending";
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  /** Epoch ms. */
  createdAt?: number;
  updatedAt?: number;
  /** The branch the PR merges into. */
  baseRef?: string;
  /** The description, cut at 4_000 characters. Only `thread()` carries it, never `list()`. */
  body?: string;
  /** At most 10; only `thread()` carries them. */
  labels?: string[];
  /** At most 10 logins; only `thread()` carries them. */
  assignees?: string[];
  /** When the head commit was made (epoch ms). */
  lastCommitAt?: number;
};

export type AuthorAssociation =
  | "OWNER"
  | "MEMBER"
  | "COLLABORATOR"
  | "CONTRIBUTOR"
  | "FIRST_TIME_CONTRIBUTOR"
  | "FIRST_TIMER"
  | "MANNEQUIN"
  | "NONE";

/** Associations whose comments are pasted to the agent without approval. */
export const TRUSTED_ASSOCIATIONS: ReadonlySet<AuthorAssociation> = new Set([
  "OWNER",
  "MEMBER",
  "COLLABORATOR",
]);

export type ReviewComment = {
  id: string;
  kind: "issue" | "review-inline" | "review-body";
  author: string;
  isBot: boolean;
  association?: AuthorAssociation;
  body: string;
  path?: string;
  line?: number;
  diffHunk?: string;
  createdAt: number;
  inReplyTo?: string;
};

export function reviewCommentKey(prKey: PrKey, kind: ReviewComment["kind"], id: string): string {
  return `${prKey}|${kind}|${id}`;
}

export type QueuedComment = {
  prKey: PrKey;
  comment: ReviewComment;
  state: "queued" | "delivered" | "own" | "history";
  deliveredTo?: string;
  deliveredAt?: number;
  /** Kept out of delivery (set at arrival); older builds ignore it. */
  held?: true;
};

/** One comment to store, with the state a *new* entry starts in. An existing
 *  entry keeps its state and delivery fields unless `state` is `own`. */
export type ReviewCommentWrite = {
  comment: ReviewComment;
  state: "queued" | "history" | "own";
  held?: true;
};

/** Entries unseen in a listing for this long are pruned from the store file. */
export const REVIEW_PRUNE_AFTER_MS = 14 * 86_400_000;
/** The store is pruned at most this often. */
export const REVIEW_PRUNE_EVERY_MS = 86_400_000;

export type ReviewsConfig = {
  enabled: boolean;
  intervalSeconds: number;
  repos: Record<string, boolean>;
  authors: string[];
  requireText: string;
  ignoreBots: boolean;
  autoLink: boolean;
  batchSeconds: number;
  /** Whose comments are pasted to the agent: the repository team only, or anyone. */
  trust: "collaborators" | "anyone";
  notify: {
    comment: boolean;
    queued: boolean;
    requested: boolean;
    ciFailed: boolean;
    approved: boolean;
    conflicts: boolean;
    stale: boolean;
  };
  /** Local "HH:MM" (24 h) window with no notices, spanning midnight when from > to; null is off. */
  quietHours: { from: string; to: string } | null;
};

export const DEFAULT_REVIEWS_CONFIG: ReviewsConfig = {
  enabled: true,
  intervalSeconds: 60,
  repos: {},
  authors: [],
  requireText: "",
  ignoreBots: true,
  autoLink: true,
  batchSeconds: 30,
  trust: "collaborators",
  notify: {
    comment: true,
    queued: true,
    requested: true,
    ciFailed: true,
    approved: true,
    conflicts: true,
    stale: true,
  },
  quietHours: null,
};

export const REVIEW_MARKER = "<!-- jarvis:auto -->";

/** What `gh` can say about itself. `unreachable` means gh is installed but GitHub could not be
 *  asked (offline, rate-limited, or an unexpected answer): not the same as signed out. */
export type ReviewsGhStatus =
  | { kind: "ok"; login: string }
  | { kind: "no-gh" }
  | { kind: "logged-out" }
  | { kind: "unreachable"; reason: "network" | "rate-limited" | "api" };

/** GitHub refused a request for rate limits; nothing should call it again before `retryAt`
 *  (epoch ms). */
export class GhRateLimitError extends Error {
  constructor(readonly retryAt: number) {
    super("GitHub rate limit reached");
    this.name = "GhRateLimitError";
  }
}

/** gh answered 401 / "Bad credentials": the sign-in is gone, so the cached login is stale.
 *  Lives here (not in platform) so the poller can recognise it without a platform import. */
export class GhAuthError extends Error {
  constructor(message = "GitHub sign-in failed") {
    super(message);
    this.name = "GhAuthError";
  }
}

export type ReviewsGh = {
  /** Never throws: a missing gh is `no-gh`, anything unexpected is `unreachable`. */
  status(): Promise<ReviewsGhStatus>;
  repoOf(cwd: string): Promise<string | undefined>;
  /** One listing call per repo. `truncated`: a role has more PRs than one page holds. */
  listPrs(
    repo: string,
    login: string,
  ): Promise<{
    prs: PullRequest[];
    truncated: boolean;
    remainingRatio?: number;
  }>;
  listComments(
    pr: PullRequest,
    cursor: { etag?: string; since?: number },
  ): Promise<
    | { kind: "unchanged" }
    | { kind: "ok"; comments: ReviewComment[]; etag?: string; remainingRatio?: number }
    | { kind: "rate-limited"; retryAt: number }
  >;
  postComment(pr: PullRequest, body: string): Promise<ReviewComment>;
  replyToReviewComment(pr: PullRequest, commentId: string, body: string): Promise<ReviewComment>;
  /** Approves or requests changes on the PR as the signed-in user (a write to GitHub). */
  submitReview(pr: PullRequest, kind: "approve" | "request-changes", body: string): Promise<void>;
  /** The PR's review threads (resolved state and the root inline comment of each). */
  reviewThreads(pr: PullRequest): Promise<ReviewThreadInfo[]>;
  resolveThread(pr: PullRequest, threadId: string, resolved: boolean): Promise<void>;
};

/** One GitHub review thread: `rootCommentId` is the databaseId of its first inline comment. */
export type ReviewThreadInfo = {
  id: string;
  resolved: boolean;
  outdated: boolean;
  path?: string;
  rootCommentId: string;
};

/** A request to paste an instruction into an agent ("Ask agent to review",
 *  "Post summary") that is waiting for the delivery gate. Only the kind, the
 *  target pane and the request time are kept: the text is rebuilt from the PR
 *  at delivery. At most one per kind per PR (the id is the dedupe key). */
export type ReviewInstruction = {
  id: string;
  prKey: PrKey;
  kind: "review" | "summary";
  /** A fixed target pane; absent: the PR's linked pane at delivery time. */
  paneKey?: string;
  /** When it was asked for (epoch ms). */
  at: number;
};

/** A waiting instruction is dropped after this long. */
export const REVIEW_INSTRUCTION_TTL_MS = 86_400_000;

export function instructionId(kind: ReviewInstruction["kind"], prKey: PrKey): string {
  return `${kind}:${prKey.toLowerCase()}`;
}

/** File-backed operations resolve after the serialized read or write completes. */
export type ReviewsStore = {
  cursor(prKey: PrKey): Promise<{ etag?: string; since: number } | undefined>;
  setCursor(prKey: PrKey, cursor: { etag?: string; since: number }): Promise<void>;
  isFirstRun(repo: string): Promise<boolean>;
  markSeeded(repo: string, at: number): Promise<void>;
  upsertComments(
    prKey: PrKey,
    comments: ReviewComment[],
    state: "queued" | "history",
  ): Promise<void>;
  /** IDs are reviewCommentKey values. */
  markDelivered(ids: readonly string[], paneKey: string, at: number): Promise<void>;
  markOwn(prKey: PrKey, comment: ReviewComment): Promise<void>;
  /** Every comment of one PR in a single write; see `ReviewCommentWrite`. */
  applyComments(prKey: PrKey, writes: readonly ReviewCommentWrite[]): Promise<void>;
  /** The threads of many PRs from one read; every asked key is in the map. */
  threads(prKeys: readonly PrKey[]): Promise<Map<PrKey, QueuedComment[]>>;
  /** Records that these PRs were listed at `at`, so `prune` keeps them. */
  markSeen(prKeys: readonly PrKey[], at: number): Promise<void>;
  /** Drops every PR not seen for `REVIEW_PRUNE_AFTER_MS` with all it owns (comments, cursor,
   *  notified keys, manual link, instructions). `repo:` cursors and `seeded` stay. Resolves the
   *  number of PRs dropped. `skipRepos` (lowercase `owner/name`): the PRs of these repos are not
   *  pruned, because this tick could not list them (a failed or not yet polled repo). */
  prune(now: number, skipRepos?: readonly string[]): Promise<number>;
  listQueued(prKey?: PrKey): Promise<QueuedComment[]>;
  /** Moves a `history` entry back to `queued`; false for any other state or unknown key. */
  requeue(key: string): Promise<boolean>;
  thread(prKey: PrKey): Promise<QueuedComment[]>;
  manualLinks(): Promise<Map<PrKey, string | null>>;
  setManualLink(prKey: PrKey, paneKey: string | null): Promise<void>;
  paused(): Promise<Set<string>>;
  setPaused(paneKey: string, paused: boolean): Promise<void>;
  /** Drops every manual link to a pane `isGone` matches (back to no manual
   *  entry — explicit null unlinks stay) and removes those panes from paused. */
  forgetPanes(isGone: (paneKey: string) => boolean): Promise<void>;
  wasNotified(key: string): Promise<boolean>;
  markNotified(key: string): Promise<void>;
  /** Instructions still waiting to be pasted, oldest first. */
  instructions(): Promise<ReviewInstruction[]>;
  /** Stores an instruction, replacing one with the same id. */
  putInstruction(instruction: ReviewInstruction): Promise<void>;
  /** Removes an instruction; false when there was none. */
  dropInstruction(id: string): Promise<boolean>;
};
