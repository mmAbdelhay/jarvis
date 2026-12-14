import { createHash } from "node:crypto";

import {
  type FakeHttpServer,
  type FakeResponse,
  type RecordedRequest,
  startFakeHttpServer,
} from "./index.js";

export interface FakePull {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft: boolean;
  /** The PR's author; null for a deleted account. */
  authorLogin: string | null;
  headRef: string;
  headSha: string;
  headRepository: string | null;
  baseRef: string;
  labels: string[];
  mergeable: boolean | null;
  mergeableState: string;
  mergeCommitSha: string | null;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
}

export type FakeNewPull = Partial<FakePull> & Pick<FakePull, "number" | "updatedAt">;

/** The ways creating a PR can fail, each answered as GitHub does. */
export type FakeCreatePullFailure =
  | "exists"
  | "no-commits"
  | "unauthorized"
  | "forbidden"
  | "secondary-rate-limit"
  | "not-found"
  | "server-error";

/** The ways merging or retargeting a PR can be made to fail on request, each answered as GitHub does. */
export type FakeWritePullFailure =
  /** A 405 with GitHub's generic "not mergeable" text: the client's `other` reason. */
  | "not-mergeable"
  /** A 405 whose text names this blocker, as the client's `refusalReason` reads it. */
  | "draft"
  | "method-not-allowed"
  | "checks"
  | "reviews"
  | "behind"
  | "conflict"
  | "head-moved"
  | "invalid"
  | "unauthorized"
  | "forbidden"
  | "secondary-rate-limit"
  | "not-found"
  | "server-error";

/** One merge the fake did, in order. */
export interface FakeMerge {
  number: number;
  /** The head SHA that was merged. */
  sha: string;
  mergeMethod: string;
  commitTitle: string | undefined;
  commitMessage: string | undefined;
  /** The commit the merge left on the base. */
  mergeCommitSha: string;
}

/** One retarget the fake did, in order. */
export interface FakeRetarget {
  number: number;
  from: string;
  to: string;
}

export interface FakeRepositorySettings {
  default_branch: string;
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
  delete_branch_on_merge?: boolean;
}

interface Interruption {
  matcher: RegExp;
  /** How many more requests it catches. */
  remaining: number;
  response?: FakeResponse | undefined;
  action?: (() => void) | undefined;
}

// A hash of the body, so a 304 means the data really is the same.
const contentEtag = (body: unknown): string =>
  `"${createHash("sha1").update(JSON.stringify(body)).digest("hex")}"`;

/**
 * One GitHub repo on a fake HTTP server, with state a test can change between syncs. It honours
 * `If-None-Match` from a hash of what it would answer, so a 304 means the data really is the same.
 */
export interface FakeGitHubRepository {
  readonly server: FakeHttpServer;
  readonly requests: readonly RecordedRequest[];
  settings: FakeRepositorySettings;
  /** Items per page of the PR lists; a smaller value forces `Link` paging. */
  pullListPageSize: number;
  /** Sent on every normal answer, such as `x-ratelimit-*`. */
  rateLimitHeaders: Record<string, string>;
  /** Answers that may still cost quota; past it they are rate limited. Undefined means no limit. */
  requestBudget: number | undefined;
  setPull(pull: FakeNewPull): void;
  removePull(number: number): void;
  setReviews(number: number, reviews: readonly unknown[]): void;
  setComments(number: number, comments: readonly unknown[]): void;
  setCheckRuns(sha: string, runs: readonly unknown[]): void;
  setCombinedStatus(sha: string, status: { state: string; statuses: unknown[] }): void;
  /** Answers the next `times` requests whose path matches with `response`. */
  failOn(matcher: RegExp, response: FakeResponse, times?: number): void;
  /**
   * Branch tips by name; a created PR takes its head SHA from here. Empty means any branch exists;
   * once it has entries, an unknown head or base gets GitHub's 422 `invalid`. "No commits between"
   * fires only on equal tips: unlike GitHub, a head that is an ancestor of the base still opens.
   */
  branches: Record<string, string>;
  /** Answers the next PR create with `failure` and stores nothing. */
  failNextCreate(failure: FakeCreatePullFailure): void;
  /** Each PR as `POST /pulls` created it, in order. Later `setPull` calls don't change these copies. */
  readonly createdPulls: readonly FakePull[];
  /** Answers the next merge with `failure` and changes nothing. */
  failNextMerge(failure: FakeWritePullFailure): void;
  /** Answers the next retarget with `failure` and changes nothing. */
  failNextRetarget(failure: FakeWritePullFailure): void;
  /**
   * Each merge as `PUT /pulls/{n}/merge` did it. A merge closes the PR, sets its merge commit and,
   * when `branches` has the base, moves the base there. It refuses a closed or draft PR, a merge
   * method the settings turn off, a `mergeable_state` of behind, dirty or blocked (405), and a `sha`
   * other than the head (409).
   */
  readonly mergedPulls: readonly FakeMerge[];
  /** Each base change as `PATCH /pulls/{n}` did it. */
  readonly retargetedPulls: readonly FakeRetarget[];
  /** Runs `action` just before answering the next request whose path matches. */
  beforeRequest(matcher: RegExp, action: () => void): void;
  /** Leaves the `ETag` header out on paths that match, like GitHub may. */
  withholdEtag(matcher: RegExp): void;
  /** Requests since the last call. */
  takeRequests(): RecordedRequest[];
  close(): Promise<void>;
}

export const rateLimitedResponse = (
  headers: Record<string, string>,
  status = 403,
): FakeResponse => ({ status, body: { message: "API rate limit exceeded" }, headers });

const validationFailed = (message: string): FakeResponse => ({
  status: 422,
  body: {
    message: "Validation Failed",
    errors: [{ resource: "PullRequest", code: "custom", message }],
    documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request",
  },
});

export const pullRequestExistsResponse = (owner: string, head: string): FakeResponse =>
  validationFailed(`A pull request already exists for ${owner}:${head}.`);

export const noCommitsResponse = (base: string, head: string): FakeResponse =>
  validationFailed(`No commits between ${base} and ${head}`);

/** GitHub's answer when the head or base branch doesn't exist. */
export const invalidBranchResponse = (field: "head" | "base"): FakeResponse => ({
  status: 422,
  body: {
    message: "Validation Failed",
    errors: [{ resource: "PullRequest", field, code: "invalid" }],
    documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request",
  },
});

const createFailureResponse = (
  failure: FakeCreatePullFailure,
  owner: string,
  base: string,
  head: string,
): FakeResponse => {
  switch (failure) {
    case "exists":
      return pullRequestExistsResponse(owner, head);
    case "no-commits":
      return noCommitsResponse(base, head);
    case "unauthorized":
      return { status: 401, body: { message: "Bad credentials" } };
    case "forbidden":
      return { status: 403, body: { message: "Resource not accessible by integration" } };
    case "secondary-rate-limit":
      return {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit. Please wait a few minutes." },
      };
    case "not-found":
      return { status: 404, body: { message: "Not Found" } };
    case "server-error":
      return { status: 502, body: { message: "Server Error" } };
  }
};

/** GitHub's 405 when a PR can't be merged; `message` says why. */
export const notMergeableResponse = (message = "Pull Request is not mergeable"): FakeResponse => ({
  status: 405,
  body: {
    message,
    documentation_url: "https://docs.github.com/rest/pulls/pulls#merge-a-pull-request",
  },
});

/** GitHub's 409 when the `sha` of a merge is no longer the PR's head. */
export const headMovedResponse = (): FakeResponse => ({
  status: 409,
  body: {
    message: "Head branch was modified. Review and try the merge again.",
    documentation_url: "https://docs.github.com/rest/pulls/pulls#merge-a-pull-request",
  },
});

/** GitHub's 405 texts for each blocker; `conflict` stands in for GitHub's generic text. */
export const mergeRefusalMessages = {
  draft: "Pull Request is still a draft",
  "method-not-allowed": "Merge commits are not allowed on this repository.",
  checks: 'Required status check "ci" is expected.',
  reviews: "At least 1 approving review is required by reviewers with write access.",
  behind: "Head branch is not up to date with the base branch",
  conflict: "Merge conflict between base and head",
} as const;

const writeFailureResponse = (failure: FakeWritePullFailure): FakeResponse => {
  switch (failure) {
    case "not-mergeable":
      return notMergeableResponse();
    case "draft":
    case "method-not-allowed":
    case "checks":
    case "reviews":
    case "behind":
    case "conflict":
      return notMergeableResponse(mergeRefusalMessages[failure]);
    case "head-moved":
      return headMovedResponse();
    case "invalid":
      return invalidBranchResponse("base");
    case "unauthorized":
    case "forbidden":
    case "secondary-rate-limit":
    case "not-found":
    case "server-error":
      return createFailureResponse(failure, "", "", "");
  }
};

const mergeMethodSettings = {
  merge: "allow_merge_commit",
  squash: "allow_squash_merge",
  rebase: "allow_rebase_merge",
} as const;

const mergeMethodRefusals = {
  merge: "Merge commits are not allowed on this repository.",
  squash: "Squash merges are not allowed on this repository.",
  rebase: "Rebase merges are not allowed on this repository.",
} as const;

const isMergeMethod = (value: unknown): value is keyof typeof mergeMethodSettings =>
  typeof value === "string" && Object.hasOwn(mergeMethodSettings, value);

// Stable per PR, head and method, so a test can predict it.
const fakeMergeCommitSha = (number: number, headSha: string, method: string): string =>
  createHash("sha1").update(`merge ${number} ${headSha} ${method}`).digest("hex");

const parsedBody = (request: RecordedRequest): Record<string, unknown> | undefined => {
  try {
    const json: unknown = JSON.parse(request.body);
    return typeof json === "object" && json !== null
      ? (json as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const problemsParsingJson: FakeResponse = {
  status: 400,
  body: { message: "Problems parsing JSON" },
};

const apiPull = (owner: string, name: string, pull: FakePull) => ({
  number: pull.number,
  title: pull.title,
  body: pull.body,
  state: pull.state,
  draft: pull.draft,
  user: pull.authorLogin === null ? null : { login: pull.authorLogin },
  head: {
    ref: pull.headRef,
    sha: pull.headSha,
    repo: pull.headRepository === null ? null : { full_name: pull.headRepository },
  },
  base: { ref: pull.baseRef },
  labels: pull.labels.map((label) => ({ name: label })),
  html_url: `https://github.com/${owner}/${name}/pull/${pull.number}`,
  merge_commit_sha: pull.mergeCommitSha,
  created_at: pull.createdAt,
  updated_at: pull.updatedAt,
  merged_at: pull.mergedAt,
  closed_at: pull.closedAt,
});

export const createFakeGitHubRepository = async (
  owner = "acme",
  name = "backend",
  // A shared server lets one service sync several fake repos through one base URL.
  sharedServer?: FakeHttpServer,
): Promise<FakeGitHubRepository> => {
  const server = sharedServer ?? (await startFakeHttpServer());
  const repositoryPath = `/repos/${owner}/${name}`;
  const pulls = new Map<number, FakePull>();
  const reviews = new Map<number, readonly unknown[]>();
  const comments = new Map<number, readonly unknown[]>();
  const checkRuns = new Map<string, readonly unknown[]>();
  const statuses = new Map<string, { state: string; statuses: unknown[] }>();
  const interruptions: Interruption[] = [];
  const withheld: RegExp[] = [];
  const createFailures: FakeCreatePullFailure[] = [];
  const createdPulls: FakePull[] = [];
  const mergeFailures: FakeWritePullFailure[] = [];
  const retargetFailures: FakeWritePullFailure[] = [];
  const mergedPulls: FakeMerge[] = [];
  const retargetedPulls: FakeRetarget[] = [];
  let taken = 0;

  const interrupted = (path: string): FakeResponse | undefined => {
    for (const interruption of interruptions) {
      if (interruption.remaining > 0 && interruption.matcher.test(path)) {
        interruption.remaining -= 1;
        interruption.action?.();
        if (interruption.response !== undefined) {
          return interruption.response;
        }
      }
    }
    return undefined;
  };

  const answer = (request: RecordedRequest, compute: () => FakeResponse): FakeResponse => {
    const stop = interrupted(request.path);
    if (stop !== undefined) {
      return stop;
    }
    const computed = compute();
    if (computed.status !== undefined && computed.status !== 200) {
      return computed;
    }
    const etag = contentEtag(computed.body);
    const sendsEtag = !withheld.some((matcher) => matcher.test(request.path));
    if (sendsEtag && request.headers["if-none-match"] === etag) {
      return { status: 304, headers: { ...fake.rateLimitHeaders, etag } };
    }
    // After the 304 check: like GitHub, a 304 costs nothing.
    if (fake.requestBudget !== undefined) {
      if (fake.requestBudget <= 0) {
        return rateLimitedResponse({ "retry-after": "60" });
      }
      fake.requestBudget -= 1;
    }
    return {
      ...computed,
      headers: { ...computed.headers, ...fake.rateLimitHeaders, ...(sendsEtag ? { etag } : {}) },
    };
  };

  const fake: FakeGitHubRepository = {
    server,
    requests: server.requests,
    settings: {
      default_branch: "master",
      allow_merge_commit: true,
      // GitHub's defaults for a new repo: all three merge methods allowed.
      allow_squash_merge: true,
      allow_rebase_merge: true,
      delete_branch_on_merge: false,
    },
    pullListPageSize: 100,
    rateLimitHeaders: {},
    requestBudget: undefined,

    setPull: (input) => {
      const pull: FakePull = {
        title: `PR ${input.number}`,
        body: null,
        state: "open",
        draft: false,
        authorLogin: "amy",
        headRef: `feature/${input.number}`,
        headSha: input.number.toString(16).padStart(40, "a"),
        headRepository: `${owner}/${name}`,
        baseRef: "dev",
        labels: [],
        mergeable: true,
        mergeableState: "clean",
        mergeCommitSha: null,
        createdAt: "2020-01-01T00:00:00Z",
        mergedAt: null,
        closedAt: null,
        ...pulls.get(input.number),
        ...input,
      };
      const known = pulls.has(input.number);
      pulls.set(input.number, pull);
      const pullPath = `${repositoryPath}/pulls/${input.number}`;
      if (!known) {
        server.respond("GET", pullPath, (request) =>
          answer(request, () => {
            const current = pulls.get(input.number);
            return current === undefined
              ? { status: 404, body: { message: "Not Found" } }
              : {
                  body: {
                    ...apiPull(owner, name, current),
                    mergeable: current.mergeable,
                    mergeable_state: current.mergeableState,
                  },
                };
          }),
        );
        server.respond("PUT", `${pullPath}/merge`, (request) =>
          answer(request, () => mergePull(input.number, request)),
        );
        server.respond("PATCH", pullPath, (request) =>
          answer(request, () => retargetPull(input.number, request)),
        );
        server.respond("GET", `${pullPath}/reviews`, (request) =>
          answer(request, () => ({ body: reviews.get(input.number) ?? [] })),
        );
        server.respond("GET", `${repositoryPath}/issues/${input.number}/comments`, (request) =>
          answer(request, () => ({ body: comments.get(input.number) ?? [] })),
        );
      }
      server.respond("GET", `${repositoryPath}/commits/${pull.headSha}/check-runs`, (request) =>
        answer(request, () => ({
          body: { check_runs: checkRuns.get(pull.headSha) ?? [] },
        })),
      );
      server.respond("GET", `${repositoryPath}/commits/${pull.headSha}/status`, (request) =>
        answer(request, () => ({
          body: statuses.get(pull.headSha) ?? { state: "pending", statuses: [] },
        })),
      );
    },

    removePull: (number) => {
      pulls.delete(number);
    },
    setReviews: (number, list) => {
      reviews.set(number, list);
    },
    setComments: (number, list) => {
      comments.set(number, list);
    },
    setCheckRuns: (sha, runs) => {
      checkRuns.set(sha, runs);
    },
    setCombinedStatus: (sha, status) => {
      statuses.set(sha, status);
    },

    failOn: (matcher, response, times = 1) => {
      interruptions.push({ matcher, remaining: times, response });
    },
    beforeRequest: (matcher, action) => {
      interruptions.push({ matcher, remaining: 1, action });
    },
    withholdEtag: (matcher) => {
      withheld.push(matcher);
    },

    branches: {},
    failNextCreate: (failure) => {
      createFailures.push(failure);
    },
    createdPulls,
    failNextMerge: (failure) => {
      mergeFailures.push(failure);
    },
    failNextRetarget: (failure) => {
      retargetFailures.push(failure);
    },
    mergedPulls,
    retargetedPulls,

    takeRequests: () => {
      const fresh = server.requests.slice(taken);
      taken = server.requests.length;
      return [...fresh];
    },

    close: () => server.close(),
  };

  const createPull = (request: RecordedRequest): FakeResponse => {
    const input = JSON.parse(request.body) as Record<string, unknown>;
    const text = (field: string) => (typeof input[field] === "string" ? input[field] : "");
    const title = text("title");
    const base = text("base");
    // `owner:branch` names a fork's branch; this fake only knows its own repo.
    const [headOwner, headRef] = text("head").includes(":")
      ? (text("head").split(":", 2) as [string, string])
      : [owner, text("head")];
    const failure = createFailures.shift();
    if (failure !== undefined) {
      return createFailureResponse(failure, headOwner, base, headRef);
    }
    if (title === "" || base === "" || headRef === "") {
      return {
        status: 422,
        body: { message: "Validation Failed", errors: [{ code: "missing_field" }] },
      };
    }
    const knowsBranches = Object.keys(fake.branches).length > 0;
    if (knowsBranches && fake.branches[headRef] === undefined) {
      return invalidBranchResponse("head");
    }
    if (knowsBranches && fake.branches[base] === undefined) {
      return invalidBranchResponse("base");
    }
    // A fork's branch of the same name is another head, so the owner counts too.
    const open = [...pulls.values()].some(
      (pull) =>
        pull.state === "open" &&
        pull.headRef === headRef &&
        pull.headRepository?.split("/")[0]?.toLowerCase() === headOwner.toLowerCase() &&
        pull.baseRef === base,
    );
    if (open) {
      return pullRequestExistsResponse(headOwner, headRef);
    }
    const headSha = fake.branches[headRef];
    if (headSha !== undefined && headSha === fake.branches[base]) {
      return noCommitsResponse(base, headRef);
    }
    const number = Math.max(0, ...pulls.keys()) + 1;
    const now = new Date().toISOString();
    fake.setPull({
      number,
      title,
      body: typeof input.body === "string" ? input.body : null,
      draft: input.draft === true,
      headRef,
      ...(headSha === undefined ? {} : { headSha }),
      headRepository: `${headOwner}/${name}`,
      baseRef: base,
      // GitHub computes mergeability later.
      mergeable: null,
      mergeableState: "unknown",
      createdAt: now,
      updatedAt: now,
    });
    const created = pulls.get(number) as FakePull;
    createdPulls.push({ ...created, labels: [...created.labels] });
    return {
      status: 201,
      body: {
        ...apiPull(owner, name, created),
        mergeable: created.mergeable,
        mergeable_state: created.mergeableState,
      },
    };
  };

  const pullBody = (pull: FakePull) => ({
    ...apiPull(owner, name, pull),
    mergeable: pull.mergeable,
    mergeable_state: pull.mergeableState,
  });

  const mergePull = (number: number, request: RecordedRequest): FakeResponse => {
    const pull = pulls.get(number);
    if (pull === undefined) {
      return { status: 404, body: { message: "Not Found" } };
    }
    const failure = mergeFailures.shift();
    if (failure !== undefined) {
      return writeFailureResponse(failure);
    }
    const input = parsedBody(request);
    if (input === undefined) {
      return problemsParsingJson;
    }
    const method = input.merge_method ?? "merge";
    if (!isMergeMethod(method)) {
      return {
        status: 422,
        body: {
          message: "Validation Failed",
          errors: [{ resource: "PullRequest", field: "merge_method", code: "invalid" }],
        },
      };
    }
    if (pull.state === "closed" || pull.mergedAt !== null) {
      return notMergeableResponse();
    }
    if (pull.draft) {
      return notMergeableResponse(mergeRefusalMessages.draft);
    }
    if (fake.settings[mergeMethodSettings[method]] === false) {
      return notMergeableResponse(mergeMethodRefusals[method]);
    }
    // GitHub takes the merge without `sha`; with one, it must still be the head.
    if (typeof input.sha === "string" && input.sha !== pull.headSha) {
      return headMovedResponse();
    }
    // Strict protection: a head behind its base must be brought up to date first.
    if (pull.mergeableState === "behind") {
      return notMergeableResponse(mergeRefusalMessages.behind);
    }
    if (
      pull.mergeable === false ||
      pull.mergeableState === "dirty" ||
      pull.mergeableState === "blocked"
    ) {
      return notMergeableResponse();
    }
    const mergeCommitSha = fakeMergeCommitSha(number, pull.headSha, method);
    const now = new Date().toISOString();
    fake.setPull({
      number,
      state: "closed",
      mergeCommitSha,
      mergedAt: now,
      closedAt: now,
      updatedAt: now,
      mergeable: null,
      mergeableState: "unknown",
    });
    if (fake.branches[pull.baseRef] !== undefined) {
      fake.branches[pull.baseRef] = mergeCommitSha;
    }
    const text = (field: string) => (typeof input[field] === "string" ? input[field] : undefined);
    mergedPulls.push({
      number,
      sha: pull.headSha,
      mergeMethod: method,
      commitTitle: text("commit_title"),
      commitMessage: text("commit_message"),
      mergeCommitSha,
    });
    return {
      body: { sha: mergeCommitSha, merged: true, message: "Pull Request successfully merged" },
    };
  };

  const retargetPull = (number: number, request: RecordedRequest): FakeResponse => {
    const pull = pulls.get(number);
    if (pull === undefined) {
      return { status: 404, body: { message: "Not Found" } };
    }
    const failure = retargetFailures.shift();
    if (failure !== undefined) {
      return writeFailureResponse(failure);
    }
    const input = parsedBody(request);
    if (input === undefined) {
      return problemsParsingJson;
    }
    const base = typeof input.base === "string" ? input.base : "";
    const knowsBranches = Object.keys(fake.branches).length > 0;
    if (base === "" || (knowsBranches && fake.branches[base] === undefined)) {
      return invalidBranchResponse("base");
    }
    if (pull.state === "closed") {
      return validationFailed("Cannot change the base branch of a closed pull request.");
    }
    const headOwner = pull.headRepository?.split("/")[0] ?? owner;
    const alreadyOpen = [...pulls.values()].some(
      (other) =>
        other.number !== number &&
        other.state === "open" &&
        other.headRef === pull.headRef &&
        other.headRepository === pull.headRepository &&
        other.baseRef === base,
    );
    if (alreadyOpen) {
      return pullRequestExistsResponse(headOwner, pull.headRef);
    }
    const from = pull.baseRef;
    fake.setPull({
      number,
      baseRef: base,
      updatedAt: new Date().toISOString(),
      // GitHub computes mergeability again against the new base.
      mergeable: null,
      mergeableState: "unknown",
    });
    retargetedPulls.push({ number, from, to: base });
    return { body: pullBody(pulls.get(number) as FakePull) };
  };

  server.respond("POST", `${repositoryPath}/pulls`, (request) =>
    answer(request, () => createPull(request)),
  );

  server.respond("GET", repositoryPath, (request) =>
    answer(request, () => ({ body: fake.settings })),
  );

  server.respond("GET", `${repositoryPath}/pulls`, (request) =>
    // Inside `answer`: a `beforeRequest` action must be able to change the page it runs before.
    answer(request, () => {
      const url = new URL(request.path, server.url);
      const state = url.searchParams.get("state") ?? "open";
      const page = Number(url.searchParams.get("page") ?? "1");
      // GitHub's filters: `head` is `owner:branch`, the head repo's owner and branch; `base` a branch.
      const head = url.searchParams.get("head");
      const base = url.searchParams.get("base");
      const fromHead = (pull: FakePull) =>
        head === null ||
        `${(pull.headRepository ?? "").split("/")[0] ?? ""}:${pull.headRef}`.toLowerCase() ===
          head.toLowerCase();
      const sorted = [...pulls.values()]
        .filter((pull) => state === "all" || pull.state === state)
        .filter((pull) => fromHead(pull) && (base === null || pull.baseRef === base))
        .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      const size = fake.pullListPageSize;
      const items = sorted
        .slice((page - 1) * size, page * size)
        .map((pull) => apiPull(owner, name, pull));
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      const headers: Record<string, string> =
        page * size < sorted.length ? { link: `<${next.href}>; rel="next"` } : {};
      return { body: items, headers };
    }),
  );

  return fake;
};
