import { GhAuthError, GhRateLimitError, type PullRequest } from "@jarvis/core";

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
