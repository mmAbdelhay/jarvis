import { z } from "zod";

import type {
  GitHubCheckRun,
  GitHubCombinedStatus,
  GitHubIssueComment,
  GitHubPullRequestReview,
} from "@jarvis/core/tracker";

import {
  ERROR_BODY_LIMIT_BYTES,
  errorFromFetchFailure,
  errorFromResponse,
  mergeRefusalReason,
  GitHubApiError,
  type GitHubApiErrorKind,
  type GitHubRateLimit,
  isRateLimitedByHeaders,
  rateLimitFromHeaders,
} from "./errors.js";

export const GITHUB_API_URL = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const DEFAULT_GITHUB_TIMEOUT_MILLISECONDS = 15_000;
/** Safety cap for one list call: 10,000 items at 100 per page. */
export const GITHUB_MAX_PAGES = 100;

const PER_PAGE = 100;

export interface GitHubClientOptions {
  token: string;
  baseUrl?: string | undefined;
  fetch?: typeof globalThis.fetch | undefined;
  timeoutMilliseconds?: number | undefined;
}

export interface GitHubUser {
  id: number;
  login: string;
}

export interface GitHubRepositoryPermissions {
  admin: boolean;
  push: boolean;
  pull: boolean;
}

export interface GitHubRepository {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  /** What the token's user may do. All false when GitHub leaves the field out. */
  permissions: GitHubRepositoryPermissions;
}

export interface GitHubRepositorySettings {
  defaultBranch: string;
  /** The merge settings are undefined when GitHub leaves them out (tokens without push access). */
  allowMergeCommit: boolean | undefined;
  allowSquashMerge: boolean | undefined;
  allowRebaseMerge: boolean | undefined;
  deleteBranchOnMerge: boolean | undefined;
}

export interface GitHubPullRequestSummary {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft: boolean;
  /** Null for deleted ("ghost") accounts. */
  authorLogin: string | null;
  /** `repositoryFullName` is null when the fork was deleted. */
  head: { ref: string; sha: string; repositoryFullName: string | null };
  base: { ref: string };
  labels: string[];
  url: string;
  mergeCommitSha: string | null;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
}

export interface GitHubPullRequest extends GitHubPullRequestSummary {
  /** Null while GitHub is still computing it. */
  mergeable: boolean | null;
  mergeableState: string;
}

export interface GitHubNotModified {
  notModified: true;
}

export interface GitHubModified<T> {
  notModified: false;
  data: T;
  /**
   * Pass it back as `etag` next time. Weak ETags stay as they are. On lists it's the first page's,
   * so only `state=all` PRs keep it past one page. Other lists give none when the first page has a
   * next link or is full: a change beyond it could leave it matching and a 304 would hide that.
   */
  etag: string | undefined;
}

export type GitHubConditional<T> = GitHubNotModified | GitHubModified<T>;

export interface GitHubConditionalOptions {
  /** Sent as `If-None-Match`; a 304 answers `{ notModified: true }`. */
  etag?: string | undefined;
}

export interface ListPullRequestsOptions extends GitHubConditionalOptions {
  /** Defaults to `all`. An ETag belongs to the state it was read with. */
  state?: "open" | "all" | undefined;
  /** Most recently updated first. The first match is the last item returned; no further page is read. */
  stopWhen?: ((pullRequest: GitHubPullRequestSummary) => boolean) | undefined;
  /** Only PRs from this head, as GitHub's `head` filter: `owner:branch`. */
  head?: string | undefined;
  /** Only PRs into this base branch. */
  base?: string | undefined;
}

export interface CreatePullRequestInput {
  title: string;
  body: string;
  /** A branch of the same repo, or `owner:branch` for a fork. */
  head: string;
  base: string;
  /** Defaults to false. */
  draft?: boolean | undefined;
}

export type GitHubMergeMethod = "merge" | "squash" | "rebase";

export const GITHUB_MERGE_METHODS: readonly GitHubMergeMethod[] = ["merge", "squash", "rebase"];

export interface MergePullRequestInput {
  /** The head SHA the merge is pinned to: GitHub refuses with 409 once the head moved. */
  sha: string;
  mergeMethod: GitHubMergeMethod;
  commitTitle?: string | undefined;
  commitMessage?: string | undefined;
}

export interface GitHubMergeResult {
  /** The merge, squash or last rebased commit on the base. */
  sha: string;
  merged: boolean;
}

export interface GitHubClient {
  /** From the latest response that carried the headers; undefined until one has. */
  readonly lastRateLimit: GitHubRateLimit | undefined;
  getAuthenticatedUser(): Promise<GitHubUser>;
  getRepository(owner: string, name: string): Promise<GitHubRepository>;
  /** One page (1-based, 100 per page) of the repo's branch names, as GitHub lists them. */
  listBranchNames(owner: string, name: string, page: number): Promise<string[]>;
  getRepositorySettings(
    owner: string,
    name: string,
    options?: GitHubConditionalOptions,
  ): Promise<GitHubConditional<GitHubRepositorySettings>>;
  listPullRequests(
    owner: string,
    name: string,
    options?: ListPullRequestsOptions,
  ): Promise<GitHubConditional<GitHubPullRequestSummary[]>>;
  getPullRequest(
    owner: string,
    name: string,
    number: number,
    options?: GitHubConditionalOptions,
  ): Promise<GitHubConditional<GitHubPullRequest>>;
  listPullRequestReviews(
    owner: string,
    name: string,
    number: number,
    options?: GitHubConditionalOptions,
  ): Promise<GitHubConditional<GitHubPullRequestReview[]>>;
  listIssueComments(
    owner: string,
    name: string,
    number: number,
    options?: GitHubConditionalOptions,
  ): Promise<GitHubConditional<GitHubIssueComment[]>>;
  listCheckRuns(
    owner: string,
    name: string,
    sha: string,
    options?: GitHubConditionalOptions,
  ): Promise<GitHubConditional<GitHubCheckRun[]>>;
  getCombinedStatus(
    owner: string,
    name: string,
    sha: string,
    options?: GitHubConditionalOptions,
  ): Promise<GitHubConditional<GitHubCombinedStatus>>;
  /**
   * A GitHub write: sent once, never retried. When the error has `outcomeUnknown`, the PR may
   * still have been created, so look for it before trying again.
   */
  createPullRequest(
    owner: string,
    name: string,
    input: CreatePullRequestInput,
  ): Promise<GitHubPullRequest>;
  /**
   * A GitHub write, sent once. `sha` must be the full lower-case head SHA. Errors: `not-mergeable`
   * (405, with `refusalReason`), `head-moved` (409), `validation-failed` (422). With
   * `outcomeUnknown` (including a 200 saying `merged: false`), re-read the PR before trying again.
   */
  mergePullRequest(
    owner: string,
    name: string,
    number: number,
    input: MergePullRequestInput,
  ): Promise<GitHubMergeResult>;
  /**
   * A GitHub write, sent once. A refused base is `validation-failed` (422), or
   * `pull-request-exists` when an open PR already joins the head and the new base.
   */
  updatePullRequestBase(
    owner: string,
    name: string,
    number: number,
    base: string,
  ): Promise<GitHubPullRequest>;
}

const userSchema = z.object({ id: z.number().int(), login: z.string().min(1) });

const repositorySchema = z.object({
  full_name: z.string().min(1),
  private: z.boolean(),
  default_branch: z.string().min(1),
  permissions: z
    .object({ admin: z.boolean(), push: z.boolean(), pull: z.boolean() })
    .partial()
    .optional(),
});

const repositorySettingsSchema = z
  .object({
    default_branch: z.string().min(1),
    allow_merge_commit: z.boolean().optional(),
    allow_squash_merge: z.boolean().optional(),
    allow_rebase_merge: z.boolean().optional(),
    delete_branch_on_merge: z.boolean().optional(),
  })
  .transform(
    (raw): GitHubRepositorySettings => ({
      defaultBranch: raw.default_branch,
      allowMergeCommit: raw.allow_merge_commit,
      allowSquashMerge: raw.allow_squash_merge,
      allowRebaseMerge: raw.allow_rebase_merge,
      deleteBranchOnMerge: raw.delete_branch_on_merge,
    }),
  );

// Deleted accounts come back as a null `user`.
const accountSchema = z.object({ login: z.string().min(1) }).nullish();

const pullRequestFieldsSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.enum(["open", "closed"]),
  // GitHub's schema doesn't promise `draft` on every PR.
  draft: z.boolean().optional(),
  user: accountSchema,
  head: z.object({
    ref: z.string().min(1),
    sha: z.string().min(1),
    repo: z.object({ full_name: z.string().min(1) }).nullish(),
  }),
  base: z.object({ ref: z.string().min(1) }),
  labels: z.array(z.object({ name: z.string() })),
  html_url: z.string().min(1),
  merge_commit_sha: z.string().nullish(),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  merged_at: z.string().nullish(),
  closed_at: z.string().nullish(),
});

const toPullRequestSummary = (
  raw: z.infer<typeof pullRequestFieldsSchema>,
): GitHubPullRequestSummary => ({
  number: raw.number,
  title: raw.title,
  body: raw.body ?? null,
  state: raw.state,
  draft: raw.draft ?? false,
  authorLogin: raw.user?.login ?? null,
  head: {
    ref: raw.head.ref,
    sha: raw.head.sha,
    repositoryFullName: raw.head.repo?.full_name ?? null,
  },
  base: { ref: raw.base.ref },
  labels: raw.labels.map((label) => label.name),
  url: raw.html_url,
  mergeCommitSha: raw.merge_commit_sha ?? null,
  createdAt: raw.created_at,
  updatedAt: raw.updated_at,
  mergedAt: raw.merged_at ?? null,
  closedAt: raw.closed_at ?? null,
});

const pullRequestSummarySchema = pullRequestFieldsSchema.transform(toPullRequestSummary);

const pullRequestSchema = pullRequestFieldsSchema
  .extend({ mergeable: z.boolean().nullish(), mergeable_state: z.string().nullish() })
  .transform(
    (raw): GitHubPullRequest => ({
      ...toPullRequestSummary(raw),
      mergeable: raw.mergeable ?? null,
      mergeableState: raw.mergeable_state ?? "unknown",
    }),
  );

const reviewSchema = z
  .object({ user: accountSchema, state: z.string().min(1), submitted_at: z.string().nullish() })
  .transform(
    (raw): GitHubPullRequestReview => ({
      userLogin: raw.user?.login ?? null,
      state: raw.state,
      submittedAt: raw.submitted_at ?? null,
    }),
  );

const issueCommentSchema = z
  .object({ id: z.number().int(), body: z.string().nullish(), user: accountSchema })
  .transform(
    (raw): GitHubIssueComment => ({
      id: raw.id,
      body: raw.body ?? null,
      authorLogin: raw.user?.login ?? null,
    }),
  );

const checkRunsPageSchema = z
  .object({
    check_runs: z.array(
      z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullish() }),
    ),
  })
  .transform(({ check_runs: checkRuns }): GitHubCheckRun[] =>
    checkRuns.map((run) => ({
      name: run.name,
      status: run.status,
      conclusion: run.conclusion ?? null,
    })),
  );

const combinedStatusSchema = z
  .object({
    state: z.string().min(1),
    statuses: z.array(z.object({ context: z.string(), state: z.string() })),
  })
  .transform(
    (raw): GitHubCombinedStatus => ({
      state: raw.state,
      statuses: raw.statuses.map(({ context, state }) => ({ context, state })),
    }),
  );

const mergeResultSchema = z.object({ sha: z.string().min(1), merged: z.boolean() });

const invalidInput = (message: string): GitHubApiError =>
  new GitHubApiError("unexpected-response", message);

// encodeURIComponent keeps dots, and fetch would collapse a `..` segment into another path.
const repositoryPath = (owner: string, name: string): string => {
  for (const segment of [owner, name]) {
    if (segment === "" || segment === "." || segment === "..") {
      throw invalidInput("Refused a GitHub request: invalid repository owner or name.");
    }
  }
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};

const validatedNumber = (number: number): number => {
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw invalidInput("Refused a GitHub request: a PR number must be a positive integer.");
  }
  return number;
};

// Hex only, so a value read from a response can't steer the request path.
const validatedSha = (sha: string): string => {
  if (!/^[0-9a-fA-F]{7,64}$/.test(sha)) {
    throw invalidInput("Refused a GitHub request: a commit SHA must be hexadecimal.");
  }
  return sha;
};

// A merge pins one exact commit: a short or mixed-case SHA could name another or fail to match.
const validatedFullSha = (sha: string): string => {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
    throw invalidInput(
      "Refused a GitHub request: the merge SHA must be a full lower-case commit SHA.",
    );
  }
  return sha;
};

// Callers may pass on a method from an agent; GitHub would answer an unknown one with 422.
const validatedMergeMethod = (method: GitHubMergeMethod): GitHubMergeMethod => {
  if (!GITHUB_MERGE_METHODS.includes(method)) {
    throw invalidInput(
      "Refused a GitHub request: the merge method must be merge, squash or rebase.",
    );
  }
  return method;
};

const validatedBase = (base: string): string => {
  if (base.trim() === "") {
    throw invalidInput("Refused a GitHub request: the base branch is empty.");
  }
  return base;
};

/** The target of the `rel="next"` entry of a `Link` header. */
export const nextLinkFromHeader = (header: string | null): string | undefined => {
  for (const [, target, parameters] of (header ?? "").matchAll(/<([^>]*)>([^<]*)/g)) {
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i.exec(parameters ?? "");
    const relations = (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/);
    if (relations.includes("next")) {
      return target;
    }
  }
  return undefined;
};

// The link comes from the response: following it elsewhere would hand that host the token.
const resolveNextUrl = (
  link: string,
  currentUrl: string,
  origin: string,
  request: string,
): string => {
  const url = URL.parse(link, currentUrl);
  if (url?.origin !== origin || url.username !== "" || url.password !== "") {
    throw new GitHubApiError(
      "unexpected-response",
      `${request}: refused a next-page link outside the GitHub API.`,
    );
  }
  return url.href;
};

/** What a write's refused status means for that endpoint, used when the generic mapping has no kind. */
interface WriteRefusal {
  kind: GitHubApiErrorKind;
  reason: string;
}

type FetchOptions =
  | { method: "GET"; etag?: string | undefined }
  | {
      method: "POST" | "PUT" | "PATCH";
      json: unknown;
      refusals?: Readonly<Partial<Record<number, WriteRefusal>>> | undefined;
    };

// The write may have landed: no answer, a server error, or a success we couldn't read.
const writeOutcomeUnknown = ({ kind, status }: GitHubApiError): boolean =>
  kind === "network" ||
  kind === "server-error" ||
  (kind === "unexpected-response" && status !== undefined && status >= 200 && status < 300);

const withWriteOutcome = (error: GitHubApiError): GitHubApiError =>
  writeOutcomeUnknown(error)
    ? new GitHubApiError(error.kind, error.message, {
        status: error.status,
        timedOut: error.timedOut,
        resetAt: error.resetAt,
        retryAfterSeconds: error.retryAfterSeconds,
        ssoRequired: error.ssoRequired,
        refusalReason: error.refusalReason,
        outcomeUnknown: true,
      })
    : error;

interface Page<T> {
  data: T;
  etag: string | undefined;
  nextLink: string | undefined;
}

// Reads at most `limit` bytes so a huge or endless error body can't be buffered whole.
const readPrefix = async (response: Response, limit: number): Promise<string | undefined> => {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.body?.getReader();
  if (reader === undefined) {
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      // Sequential by nature: each read waits for the next chunk of the stream.
      // eslint-disable-next-line no-await-in-loop
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, limit).toString("utf8");
};

/** One client per token, i.e. per account profile. */
export const createGitHubClient = ({
  token,
  baseUrl = GITHUB_API_URL,
  fetch = globalThis.fetch,
  timeoutMilliseconds = DEFAULT_GITHUB_TIMEOUT_MILLISECONDS,
}: GitHubClientOptions): GitHubClient => {
  const root = baseUrl.replace(/\/+$/, "");
  let lastRateLimit: GitHubRateLimit | undefined;

  /**
   * The only place that talks to GitHub: GET, or POST, PUT or PATCH for a write. Undefined means 304 to our
   * `etag`. It never retries, so a write is sent exactly once.
   */
  const fetchPage = async <T>(
    url: string,
    request: string,
    schema: z.ZodType<T>,
    options: FetchOptions = { method: "GET" },
  ): Promise<Page<T> | undefined> => {
    if (options.method === "GET") {
      return fetchPageOnce(url, request, schema, options);
    }
    try {
      return await fetchPageOnce(url, request, schema, options);
    } catch (error) {
      throw error instanceof GitHubApiError ? withWriteOutcome(error) : error;
    }
  };

  const fetchPageOnce = async <T>(
    url: string,
    request: string,
    schema: z.ZodType<T>,
    options: FetchOptions,
  ): Promise<Page<T> | undefined> => {
    const isWrite = options.method !== "GET";
    const etag = options.method === "GET" ? options.etag : undefined;
    let status: number;
    let body: string;
    let responseHeaders: Headers;
    try {
      const response = await fetch(url, {
        method: options.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": GITHUB_API_VERSION,
          "User-Agent": "pr-tracker",
          ...(etag === undefined ? {} : { "If-None-Match": etag }),
          ...(isWrite ? { "Content-Type": "application/json" } : {}),
        },
        ...(options.method !== "GET"
          ? // A followed redirect would send the write again, to a URL we didn't choose.
            { body: JSON.stringify(options.json), redirect: "manual" as const }
          : {}),
        // Covers reading the body too, so a stalled stream can't hang the call.
        signal: AbortSignal.timeout(timeoutMilliseconds),
      });
      // Before anything is read: another host's status, quota and data say nothing about GitHub.
      // An injected fetch can build a Response without a URL.
      if (response.url !== "" && URL.parse(response.url)?.origin !== URL.parse(url)?.origin) {
        await response.body?.cancel().catch(() => undefined);
        throw new GitHubApiError(
          "unexpected-response",
          `${request}: refused a redirect outside the GitHub API.`,
        );
      }
      status = response.status;
      responseHeaders = response.headers;
      lastRateLimit = rateLimitFromHeaders(response.headers) ?? lastRateLimit;
      // A 304 nobody asked for says nothing about our copy, so it stays an error below.
      if (status === 304 && etag !== undefined) {
        await response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      if (!response.ok) {
        const errorBody =
          // Only a write's 405 and 422 name a reason worth classifying.
          (isWrite && (status === 405 || status === 422)) ||
          (status === 403 && !isRateLimitedByHeaders(status, response.headers))
            ? await readPrefix(response, ERROR_BODY_LIMIT_BYTES)
            : undefined;
        // Cancel the rest so the connection is released; its content isn't needed.
        await response.body?.cancel().catch(() => undefined);
        const error = errorFromResponse(request, status, response.headers, errorBody);
        const refusal = options.method === "GET" ? undefined : options.refusals?.[status];
        // Only an otherwise unclassified status: a rate limit or a named 422 reason stays as it is.
        throw refusal !== undefined && error.kind === "unexpected-response"
          ? new GitHubApiError(refusal.kind, `${request}: ${refusal.reason}`, {
              status,
              refusalReason:
                refusal.kind === "not-mergeable" ? mergeRefusalReason(errorBody) : undefined,
            })
          : error;
      }
      body = await response.text();
    } catch (error) {
      if (error instanceof GitHubApiError) {
        throw error;
      }
      throw errorFromFetchFailure(request, error);
    }

    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      throw new GitHubApiError("unexpected-response", `${request}: response is not valid JSON.`, {
        status,
      });
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new GitHubApiError(
        "unexpected-response",
        `${request}: response doesn't have the expected shape.`,
        { status },
      );
    }
    return {
      data: parsed.data,
      etag: responseHeaders.get("etag") ?? undefined,
      nextLink: nextLinkFromHeader(responseHeaders.get("link")),
    };
  };

  const fetchUnconditionalPage = async <T>(
    url: string,
    request: string,
    schema: z.ZodType<T>,
    options: FetchOptions = { method: "GET" },
  ): Promise<Page<T>> => {
    const page = await fetchPage(url, request, schema, options);
    if (page === undefined) {
      throw new GitHubApiError("unexpected-response", `${request}: unexpected status 304.`);
    }
    return page;
  };

  const getJson = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const page = await fetchUnconditionalPage(`${root}${path}`, `GET ${path}`, schema);
    return page.data;
  };

  const getConditional = async <T>(
    path: string,
    schema: z.ZodType<T>,
    { etag }: GitHubConditionalOptions = {},
  ): Promise<GitHubConditional<T>> => {
    const page = await fetchPage(`${root}${path}`, `GET ${path}`, schema, { method: "GET", etag });
    return page === undefined
      ? { notModified: true }
      : { notModified: false, data: page.data, etag: page.etag };
  };

  // `path` must already carry a query string with per_page.
  const listAllPages = async <T>(
    path: string,
    pageSchema: z.ZodType<T[]>,
    {
      etag,
      stopWhen,
      firstPageCoversList = false,
    }: GitHubConditionalOptions & {
      stopWhen?: ((item: T) => boolean) | undefined;
      /** Any change to the list reaches the first page, so its ETag holds however long the list is. */
      firstPageCoversList?: boolean | undefined;
    },
  ): Promise<GitHubConditional<T[]>> => {
    const request = `GET ${path}`;
    let url = `${root}${path}`;
    const first = await fetchPage(url, request, pageSchema, { method: "GET", etag });
    if (first === undefined) {
      return { notModified: true };
    }
    // A full page counts as longer: its ETag may not change when the next item starts a new page.
    const singlePage = first.nextLink === undefined && first.data.length < PER_PAGE;
    const listEtag = firstPageCoversList || singlePage ? first.etag : undefined;
    const { origin } = new URL(url);
    const items: T[] = [];
    let page = first;
    for (let pageNumber = 1; ; pageNumber += 1) {
      for (const item of page.data) {
        items.push(item);
        if (stopWhen?.(item) === true) {
          return { notModified: false, data: items, etag: listEtag };
        }
      }
      if (page.nextLink === undefined) {
        return { notModified: false, data: items, etag: listEtag };
      }
      if (pageNumber >= GITHUB_MAX_PAGES) {
        throw new GitHubApiError(
          "unexpected-response",
          `${request}: more than ${GITHUB_MAX_PAGES} pages.`,
        );
      }
      url = resolveNextUrl(page.nextLink, url, origin, request);
      // Pages depend on each other: each one names the next.
      // eslint-disable-next-line no-await-in-loop
      page = await fetchUnconditionalPage(url, `${request} (page ${pageNumber + 1})`, pageSchema);
    }
  };

  return {
    get lastRateLimit() {
      return lastRateLimit;
    },

    getAuthenticatedUser: async () => {
      const user = await getJson("/user", userSchema);
      return { id: user.id, login: user.login };
    },

    getRepositorySettings: async (owner, name, options) =>
      getConditional(repositoryPath(owner, name), repositorySettingsSchema, options),

    listPullRequests: async (owner, name, { state = "all", etag, stopWhen, head, base } = {}) => {
      const filters = [
        head === undefined ? "" : `&head=${encodeURIComponent(head)}`,
        base === undefined ? "" : `&base=${encodeURIComponent(base)}`,
      ].join("");
      return listAllPages(
        `${repositoryPath(owner, name)}/pulls?state=${state}${filters}&sort=updated&direction=desc&per_page=${PER_PAGE}`,
        z.array(pullRequestSummarySchema),
        // Any update moves a PR to page 1, but closing one on page 2 of `open` just removes it.
        { etag, stopWhen, firstPageCoversList: state === "all" },
      );
    },

    getPullRequest: async (owner, name, number, options) =>
      getConditional(
        `${repositoryPath(owner, name)}/pulls/${validatedNumber(number)}`,
        pullRequestSchema,
        options,
      ),

    listPullRequestReviews: async (owner, name, number, options = {}) =>
      listAllPages(
        `${repositoryPath(owner, name)}/pulls/${validatedNumber(number)}/reviews?per_page=${PER_PAGE}`,
        z.array(reviewSchema),
        options,
      ),

    listIssueComments: async (owner, name, number, options = {}) =>
      listAllPages(
        `${repositoryPath(owner, name)}/issues/${validatedNumber(number)}/comments?per_page=${PER_PAGE}`,
        z.array(issueCommentSchema),
        options,
      ),

    listCheckRuns: async (owner, name, sha, options = {}) =>
      listAllPages(
        `${repositoryPath(owner, name)}/commits/${validatedSha(sha)}/check-runs?filter=latest&per_page=${PER_PAGE}`,
        checkRunsPageSchema,
        options,
      ),

    getCombinedStatus: async (owner, name, sha, options) =>
      getConditional(
        `${repositoryPath(owner, name)}/commits/${validatedSha(sha)}/status?per_page=${PER_PAGE}`,
        combinedStatusSchema,
        options,
      ),

    createPullRequest: async (owner, name, { title, body, head, base, draft = false }) => {
      const path = `${repositoryPath(owner, name)}/pulls`;
      const page = await fetchUnconditionalPage(
        `${root}${path}`,
        `POST ${path}`,
        pullRequestSchema,
        { method: "POST", json: { title, body, head, base, draft } },
      );
      return page.data;
    },

    mergePullRequest: async (
      owner,
      name,
      number,
      { sha, mergeMethod, commitTitle, commitMessage },
    ) => {
      const path = `${repositoryPath(owner, name)}/pulls/${validatedNumber(number)}/merge`;
      const page = await fetchUnconditionalPage(
        `${root}${path}`,
        `PUT ${path}`,
        mergeResultSchema,
        {
          method: "PUT",
          json: {
            sha: validatedFullSha(sha),
            merge_method: validatedMergeMethod(mergeMethod),
            ...(commitTitle === undefined ? {} : { commit_title: commitTitle }),
            ...(commitMessage === undefined ? {} : { commit_message: commitMessage }),
          },
          refusals: {
            405: {
              kind: "not-mergeable",
              reason: "GitHub refused the merge (405): the PR is not mergeable.",
            },
            409: {
              kind: "head-moved",
              reason: "GitHub refused the merge (409): the PR head moved since it was read.",
            },
            422: { kind: "validation-failed", reason: "GitHub refused the merge input (422)." },
          },
        },
      );
      // A success that says it didn't merge can't be trusted either way: the caller re-reads the PR.
      if (!page.data.merged) {
        throw new GitHubApiError(
          "unexpected-response",
          `PUT ${path}: GitHub answered without confirming the merge.`,
          { status: 200, outcomeUnknown: true },
        );
      }
      return { sha: page.data.sha, merged: true };
    },

    updatePullRequestBase: async (owner, name, number, base) => {
      const path = `${repositoryPath(owner, name)}/pulls/${validatedNumber(number)}`;
      const page = await fetchUnconditionalPage(
        `${root}${path}`,
        `PATCH ${path}`,
        pullRequestSchema,
        {
          method: "PATCH",
          json: { base: validatedBase(base) },
          refusals: {
            422: {
              kind: "validation-failed",
              reason:
                "GitHub refused the new base (422): it is invalid or the PR cannot move to it.",
            },
          },
        },
      );
      return page.data;
    },

    listBranchNames: async (owner, name, page) => {
      if (!Number.isInteger(page) || page < 1) {
        throw invalidInput("Refused a GitHub request: a page number must be a positive integer.");
      }
      const branches = await getJson(
        `${repositoryPath(owner, name)}/branches?per_page=${PER_PAGE}&page=${page}`,
        z.array(z.object({ name: z.string().min(1) })),
      );
      return branches.map((branch) => branch.name);
    },

    getRepository: async (owner, name) => {
      const repository = await getJson(repositoryPath(owner, name), repositorySchema);
      return {
        fullName: repository.full_name,
        private: repository.private,
        defaultBranch: repository.default_branch,
        permissions: {
          admin: repository.permissions?.admin ?? false,
          push: repository.permissions?.push ?? false,
          pull: repository.permissions?.pull ?? false,
        },
      };
    },
  };
};
