import {
  GhAuthError,
  GhRateLimitError,
  type PullRequest,
  type ReviewThreadInfo,
} from "@jarvis/core";

// Core owns the class so the poller can recognise it; re-exported for callers of this module.
export { GhAuthError };

/** How many PRs one role (authored, review-requested) is read per repository. */
export const PR_SEARCH_FIRST = 100;

/** The fields read for each PR. Later tasks append to it. */
export const PR_FIELDS =
  "number title headRefName url isDraft author { login } reviewDecision latestReviews(first: 20) { nodes { author { login } state submittedAt } } mergeable additions deletions changedFiles createdAt updatedAt baseRefName body labels(first: 10) { nodes { name } } assignees(first: 10) { nodes { login } } commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }";

/** One `gh api graphql` call per repo: three searches (authored by me, review requested of me,
 *  reviewed by me) and the quota. The search strings are variables, never interpolated into the query text. */
export const PR_SEARCH_QUERY = `query($mine: String!, $requested: String!, $reviewed: String!) {
  mine: search(query: $mine, type: ISSUE, first: ${PR_SEARCH_FIRST}) {
    issueCount
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  requested: search(query: $requested, type: ISSUE, first: ${PR_SEARCH_FIRST}) {
    issueCount
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  reviewed: search(query: $reviewed, type: ISSUE, first: ${PR_SEARCH_FIRST}) {
    issueCount
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  rateLimit { cost remaining limit resetAt }
}`;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;

/** The gh arguments for one repo's listing. `-f` sends raw strings: a repo or login can never be
 *  read as a number, a boolean or a file (`-F` would). Both parts are validated first. */
export function prSearchArgs(repo: string, login: string): string[] {
  if (typeof repo !== "string" || !REPO.test(repo)) throw new Error("Invalid repository");
  if (typeof login !== "string" || !LOGIN.test(login)) throw new Error("Invalid login");
  return [
    "api",
    "graphql",
    "-f",
    `query=${PR_SEARCH_QUERY}`,
    "-f",
    `mine=repo:${repo} is:pr is:open author:${login}`,
    "-f",
    `requested=repo:${repo} is:pr is:open review-requested:${login}`,
    "-f",
    `reviewed=repo:${repo} is:pr is:open reviewed-by:${login} -author:${login}`,
  ];
}

export type PrSearchResult = {
  prs: PullRequest[];
  truncated: boolean;
  cost?: number;
  remaining?: number;
  limit?: number;
  resetAt?: number;
};

type Node = {
  number?: number;
  title?: string;
  headRefName?: string;
  url?: string;
  isDraft?: boolean;
  author?: { login?: string } | null;
  reviewDecision?: string | null;
  latestReviews?: {
    nodes?:
      | ({ author?: { login?: string } | null; state?: string; submittedAt?: string } | null)[]
      | null;
  } | null;
  mergeable?: string | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  createdAt?: string;
  updatedAt?: string;
  commits?: {
    nodes?:
      | ({
          commit?: { committedDate?: string; statusCheckRollup?: { state?: string } | null } | null;
        } | null)[]
      | null;
  } | null;
  baseRefName?: string | null;
  body?: string | null;
  labels?: { nodes?: ({ name?: string } | null)[] | null } | null;
  assignees?: { nodes?: ({ login?: string } | null)[] | null } | null;
};
type Search = { issueCount?: number; nodes?: (Node | null)[] | null };
type Answer = {
  data?: {
    mine?: Search | null;
    requested?: Search | null;
    reviewed?: Search | null;
    rateLimit?: {
      cost?: number;
      remaining?: number;
      limit?: number;
      resetAt?: string;
    } | null;
  } | null;
  errors?: { type?: string; message?: string }[];
};

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

const DECISIONS = new Set(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"]);
const REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"]);

const MERGEABLE = new Set(["MERGEABLE", "CONFLICTING", "UNKNOWN"]);

/** GitHub's roll-up state as the three words the rows show; anything else is unknown. */
function checksOf(node: Node): PullRequest["checks"] {
  switch (node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "ERROR":
      return "failure";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return undefined;
  }
}

const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;

const stamp = (v: unknown): number | undefined => {
  const at = typeof v === "string" ? Date.parse(v) : Number.NaN;
  return Number.isFinite(at) ? at : undefined;
};

/** The PR description is cut here when it is parsed. */
export const PR_BODY_MAX = 4_000;

/** Up to ten non-empty strings; undefined when there are none. */
function namesOf(
  nodes: readonly (Record<string, unknown> | null)[] | null | undefined,
  key: string,
) {
  const out: string[] = [];
  for (const entry of nodes ?? []) {
    const value = entry?.[key];
    if (typeof value === "string" && value !== "" && out.length < 10) out.push(value);
  }
  return out.length === 0 ? undefined : out;
}

/** The signed-in user's newest review among a PR's latest reviews. */
function myReviewOf(node: Node, login: string): PullRequest["myReview"] {
  let best: NonNullable<PullRequest["myReview"]> | undefined;
  for (const review of node.latestReviews?.nodes ?? []) {
    if (!review || review.author?.login?.toLowerCase() !== login.toLowerCase()) continue;
    const at = Date.parse(review.submittedAt ?? "");
    if (!Number.isFinite(at) || !REVIEW_STATES.has(review.state ?? "")) continue;
    if (!best || at > best.at)
      best = { state: review.state as NonNullable<PullRequest["myReview"]>["state"], at };
  }
  return best;
}

/** Reads one listing answer. A GitHub rate limit is a `GhRateLimitError` at the reset time.
 *  `login` is the signed-in user, whose own review becomes `myReview`. */
export function parsePrSearch(stdout: string, repo: string, login: string): PrSearchResult {
  let answer: Answer;
  try {
    answer = JSON.parse(stdout) as Answer;
  } catch {
    throw new Error("gh returned an unreadable PR listing");
  }
  const rate = answer.data?.rateLimit ?? undefined;
  const resetAt = rate?.resetAt === undefined ? undefined : Date.parse(rate.resetAt);
  const errors = answer.errors ?? [];
  if (errors.some((e) => e.type === "RATE_LIMITED")) {
    throw new GhRateLimitError(
      resetAt !== undefined && Number.isFinite(resetAt) ? resetAt : Date.now() + 60_000,
    );
  }
  if (errors.length > 0) throw new Error(errors[0]?.message ?? "GitHub returned an error");
  const prs: PullRequest[] = [];
  const seen = new Set<number>();
  let truncated = false;
  // Precedence on duplicates: mine > review-requested > reviewed.
  for (const [role, search] of [
    ["mine", answer.data?.mine],
    ["review-requested", answer.data?.requested],
    ["reviewed", answer.data?.reviewed],
  ] as const) {
    if ((search?.issueCount ?? 0) > PR_SEARCH_FIRST) truncated = true;
    for (const node of search?.nodes ?? []) {
      if (!node || typeof node.number !== "number" || seen.has(node.number)) continue;
      seen.add(node.number);
      const myReview = myReviewOf(node, login);
      const checks = checksOf(node);
      const mergeable = MERGEABLE.has(node.mergeable ?? "")
        ? (node.mergeable as PullRequest["mergeable"])
        : undefined;
      const additions = count(node.additions);
      const deletions = count(node.deletions);
      const changedFiles = count(node.changedFiles);
      const createdAt = stamp(node.createdAt);
      const updatedAt = stamp(node.updatedAt);
      const lastCommitAt = stamp(node.commits?.nodes?.[0]?.commit?.committedDate);
      const labels = namesOf(node.labels?.nodes, "name");
      const assignees = namesOf(node.assignees?.nodes, "login");
      const body =
        typeof node.body === "string" && node.body !== ""
          ? node.body.slice(0, PR_BODY_MAX)
          : undefined;
      prs.push({
        repo,
        number: node.number,
        title: node.title ?? "",
        headRef: node.headRefName ?? "",
        author: node.author?.login ?? "",
        url: node.url ?? "",
        isDraft: node.isDraft === true,
        role,
        ...(DECISIONS.has(node.reviewDecision ?? "")
          ? { reviewDecision: node.reviewDecision as PullRequest["reviewDecision"] }
          : {}),
        ...(myReview ? { myReview } : {}),
        ...(checks === undefined ? {} : { checks }),
        ...(mergeable === undefined ? {} : { mergeable }),
        ...(additions === undefined ? {} : { additions }),
        ...(deletions === undefined ? {} : { deletions }),
        ...(changedFiles === undefined ? {} : { changedFiles }),
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
        ...(node.baseRefName ? { baseRef: node.baseRefName } : {}),
        ...(body === undefined ? {} : { body }),
        ...(labels === undefined ? {} : { labels }),
        ...(assignees === undefined ? {} : { assignees }),
        ...(lastCommitAt === undefined ? {} : { lastCommitAt }),
      });
    }
  }
  return {
    prs,
    truncated,
    ...(num(rate?.cost) === undefined ? {} : { cost: rate?.cost }),
    ...(num(rate?.remaining) === undefined ? {} : { remaining: rate?.remaining }),
    ...(num(rate?.limit) === undefined ? {} : { limit: rate?.limit }),
    ...(resetAt !== undefined && Number.isFinite(resetAt) ? { resetAt } : {}),
  };
}

/** A GraphQL node id (a review thread's): letters, digits, `_`, `=`, `-`. */
export const THREAD_ID = /^[A-Za-z0-9_=-]{1,100}$/;

function checkRepo(repo: string): [string, string] {
  if (typeof repo !== "string" || !REPO.test(repo)) throw new Error("Invalid repository");
  const [owner = "", name = ""] = repo.split("/");
  return [owner, name];
}

/** The review threads of one PR. `pullRequest(number:)` is an `Int!`, which `-f` would send as a
 *  string, so the validated number is written into the query text; owner and name stay `-f`. */
export function reviewThreadsQuery(number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid PR number");
  return `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: ${number}) {
      reviewThreads(first: 100) {
        nodes { id isResolved isOutdated path comments(first: 1) { nodes { databaseId } } }
      }
    }
  }
}`;
}

export function reviewThreadsArgs(repo: string, number: number): string[] {
  const [owner, name] = checkRepo(repo);
  return [
    "api",
    "graphql",
    "-f",
    `query=${reviewThreadsQuery(number)}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `name=${name}`,
  ];
}

export const RESOLVE_MUTATION = `mutation($id: ID!) {
  resolveReviewThread(input: { threadId: $id }) { thread { id isResolved } }
}`;
export const UNRESOLVE_MUTATION = `mutation($id: ID!) {
  unresolveReviewThread(input: { threadId: $id }) { thread { id isResolved } }
}`;

export function resolveThreadArgs(threadId: string, resolved: boolean): string[] {
  if (typeof threadId !== "string" || !THREAD_ID.test(threadId)) {
    throw new Error("Invalid thread ID");
  }
  return [
    "api",
    "graphql",
    "-f",
    `query=${resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION}`,
    "-f",
    `id=${threadId}`,
  ];
}

type ThreadNode = {
  id?: unknown;
  isResolved?: unknown;
  isOutdated?: unknown;
  path?: unknown;
  comments?: { nodes?: ({ databaseId?: unknown } | null)[] | null } | null;
};

/** Reads the threads answer; a GraphQL error is thrown, a malformed node is skipped. */
export function parseReviewThreads(stdout: string): ReviewThreadInfo[] {
  let answer: {
    data?: {
      repository?: {
        pullRequest?: { reviewThreads?: { nodes?: (ThreadNode | null)[] | null } | null } | null;
      } | null;
    } | null;
    errors?: { message?: string }[];
  };
  try {
    answer = JSON.parse(stdout);
  } catch {
    throw new Error("gh returned unreadable review threads");
  }
  if (answer.errors !== undefined && answer.errors.length > 0) {
    throw new Error(answer.errors[0]?.message ?? "GitHub returned an error");
  }
  const out: ReviewThreadInfo[] = [];
  for (const node of answer.data?.repository?.pullRequest?.reviewThreads?.nodes ?? []) {
    const root = node?.comments?.nodes?.[0]?.databaseId;
    if (
      !node ||
      typeof node.id !== "string" ||
      !THREAD_ID.test(node.id) ||
      typeof root !== "number" ||
      !Number.isSafeInteger(root)
    ) {
      continue;
    }
    out.push({
      id: node.id,
      resolved: node.isResolved === true,
      outdated: node.isOutdated === true,
      ...(typeof node.path === "string" ? { path: node.path } : {}),
      rootCommentId: String(root),
    });
  }
  return out;
}
