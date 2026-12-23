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
export const PR_FIELDS = "number title headRefName url isDraft author { login }";

/** One `gh api graphql` call per repo: two searches (authored by me, review requested of me) and
 *  the quota. The search strings are variables, never interpolated into the query text. */
export const PR_SEARCH_QUERY = `query($mine: String!, $requested: String!) {
  mine: search(query: $mine, type: ISSUE, first: ${PR_SEARCH_FIRST}) {
    issueCount
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  requested: search(query: $requested, type: ISSUE, first: ${PR_SEARCH_FIRST}) {
    issueCount
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  rateLimit { cost remaining limit resetAt }
}`;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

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
};
type Search = { issueCount?: number; nodes?: (Node | null)[] | null };
type Answer = {
  data?: {
    mine?: Search | null;
    requested?: Search | null;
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

/** Reads one listing answer. A GitHub rate limit is a `GhRateLimitError` at the reset time.
 *  `login` is the signed-in user (a later task reads "my review" with it). */
export function parsePrSearch(stdout: string, repo: string, _login: string): PrSearchResult {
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
  // `mine` first, so a PR in both roles stays mine.
  for (const [role, search] of [
    ["mine", answer.data?.mine],
    ["review-requested", answer.data?.requested],
  ] as const) {
    if ((search?.issueCount ?? 0) > PR_SEARCH_FIRST) truncated = true;
    for (const node of search?.nodes ?? []) {
      if (!node || typeof node.number !== "number" || seen.has(node.number)) continue;
      seen.add(node.number);
      prs.push({
        repo,
        number: node.number,
        title: node.title ?? "",
        headRef: node.headRefName ?? "",
        author: node.author?.login ?? "",
        url: node.url ?? "",
        isDraft: node.isDraft === true,
        role,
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
