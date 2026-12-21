import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { GitHubPullRequestReview } from "@jarvis/core/tracker";

import {
  type FakeHttpServer,
  type FakeResponse,
  type RecordedRequest,
  startFakeHttpServer,
} from "../__fixtures__/index.js";

import {
  createGitHubClient,
  GITHUB_MAX_PAGES,
  type GitHubConditional,
  type GitHubPullRequestSummary,
  nextLinkFromHeader,
} from "./client.js";
import { GitHubApiError, type GitHubApiErrorKind } from "./errors.js";

const TOKEN = "ghp_secretTokenValue1234567890";
const SHA = "a".repeat(40);

const pullRequestBody = (number: number, overrides: Record<string, unknown> = {}) => ({
  number,
  title: `PR ${number}`,
  body: "Some text",
  state: "open",
  draft: true,
  user: { login: "amy", id: 1 },
  head: { ref: "feature/x", sha: SHA, repo: { full_name: "fork/widgets", private: false } },
  base: { ref: "dev", sha: "b".repeat(40) },
  labels: [{ id: 1, name: "bug" }, { name: "urgent" }],
  html_url: `https://github.com/acme/widgets/pull/${number}`,
  merge_commit_sha: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  merged_at: null,
  closed_at: null,
  extra_field: "ignored",
  ...overrides,
});

const pullRequestSummary = (number: number): GitHubPullRequestSummary => ({
  number,
  title: `PR ${number}`,
  body: "Some text",
  state: "open",
  draft: true,
  authorLogin: "amy",
  head: { ref: "feature/x", sha: SHA, repositoryFullName: "fork/widgets" },
  base: { ref: "dev" },
  labels: ["bug", "urgent"],
  url: `https://github.com/acme/widgets/pull/${number}`,
  mergeCommitSha: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  mergedAt: null,
  closedAt: null,
});

const repositoryBody = {
  full_name: "acme/widgets",
  private: true,
  default_branch: "main",
  permissions: { admin: false, push: true, pull: true },
};

const caught = async (promise: Promise<unknown>): Promise<GitHubApiError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GitHubApiError);
    const apiError = error as GitHubApiError;
    expect(String(apiError)).not.toContain(TOKEN);
    expect(JSON.stringify(apiError)).not.toContain(TOKEN);
    expect(apiError.stack ?? "").not.toContain(TOKEN);
    return apiError;
  }
  throw new Error("Expected the call to fail");
};

describe("nextLinkFromHeader", () => {
  it.each([
    [null, undefined],
    ["", undefined],
    ['<https://x/2>; rel="prev"', undefined],
    ["<https://x/2>", undefined],
    ['<https://x/2>; rel="nextish"', undefined],
    ['<https://x/1>; rel="prev", <https://x/3?a=1,2>; rel="next"', "https://x/3?a=1,2"],
    ["<https://x/3>;rel=next", "https://x/3"],
  ])("reads %j", (header, expected) => {
    expect(nextLinkFromHeader(header)).toBe(expected);
  });
});

describe("createGitHubClient", () => {
  let server: FakeHttpServer;

  beforeEach(async () => {
    server = await startFakeHttpServer();
  });

  afterEach(async () => {
    await server.close();
  });

  const client = (timeoutMilliseconds?: number) =>
    createGitHubClient({ token: TOKEN, baseUrl: `${server.url}/`, timeoutMilliseconds });

  it("reads the authenticated user and sends the GitHub headers", async () => {
    server.respond("GET", "/user", { body: { id: 583231, login: "octocat", name: "Mona" } });

    expect(await client().getAuthenticatedUser()).toEqual({ id: 583231, login: "octocat" });

    expect(server.requests).toHaveLength(1);
    const [request] = server.requests;
    expect(request?.path).toBe("/user");
    expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.headers.accept).toBe("application/vnd.github+json");
    expect(request?.headers["x-github-api-version"]).toBe("2022-11-28");
    expect(request?.headers["user-agent"]).toBe("pr-tracker");
  });

  it("reads a repository with its permissions", async () => {
    server.respond("GET", "/repos/acme/widgets", { body: repositoryBody });

    expect(await client().getRepository("acme", "widgets")).toEqual({
      fullName: "acme/widgets",
      private: true,
      defaultBranch: "main",
      permissions: { admin: false, push: true, pull: true },
    });
  });

  it("treats missing permissions as none", async () => {
    const { permissions: _permissions, ...withoutPermissions } = repositoryBody;
    server.respond("GET", "/repos/acme/widgets", { body: withoutPermissions });

    const repository = await client().getRepository("acme", "widgets");
    expect(repository.permissions).toEqual({ admin: false, push: false, pull: false });
  });

  it("encodes owner and name in the path", async () => {
    await caught(client().getRepository("a b", "c/d?e#f"));
    expect(server.requests[0]?.path).toBe("/repos/a%20b/c%2Fd%3Fe%23f");
  });

  it.each([
    [401, {}, "bad-credentials"],
    [403, {}, "forbidden"],
    [404, {}, "not-found"],
    [500, {}, "server-error"],
    [502, {}, "server-error"],
  ] as const)("maps status %i to %s", async (status, headers, kind: GitHubApiErrorKind) => {
    server.respond("GET", "/user", { status, headers, body: { message: `echo ${TOKEN}` } });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
  });

  it('says "not found or no access" for a repository the token can\'t see', async () => {
    const error = await caught(client().getRepository("acme", "secret"));
    expect(error.kind).toBe("not-found");
    expect(error.message).toBe("GET /repos/acme/secret: not found or no access.");
  });

  it("reports a primary rate limit with its reset time", async () => {
    server.respond("GET", "/user", {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1767225600" },
      body: { message: "API rate limit exceeded" },
    });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("rate-limited");
    expect(error.resetAt).toEqual(new Date("2026-01-01T00:00:00Z"));
  });

  it("reports a secondary rate limit with retry-after", async () => {
    server.respond("GET", "/user", { status: 429, headers: { "retry-after": "60" } });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("rate-limited");
    expect(error.retryAfterSeconds).toBe(60);
  });

  it("reports a secondary rate limit sent as a plain 403, without echoing the body", async () => {
    server.respond("GET", "/user", {
      status: 403,
      body: { message: `You have exceeded a secondary rate limit. ${TOKEN}` },
    });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("rate-limited");
    expect(error.resetAt).toBeUndefined();
    expect(error.retryAfterSeconds).toBeUndefined();
    expect(error.message).not.toContain("secondary");
  });

  it("reads only the start of a huge 403 body", async () => {
    const message = `rate limit ${"x".repeat(10_000)}`;
    server.respond("GET", "/user", { status: 403, body: { message } });

    // Truncated JSON doesn't parse, so it stays a plain forbidden rather than buffering it all.
    expect((await caught(client().getAuthenticatedUser())).kind).toBe("forbidden");
  });

  it("reports a huge reset through a real response as rate-limited, not network", async () => {
    server.respond("GET", "/user", {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "99999999999999" },
    });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("rate-limited");
    expect(error.status).toBe(403);
    expect(error.resetAt).toBeUndefined();
  });

  it("reports a huge retry-after through a real response as rate-limited", async () => {
    server.respond("GET", "/user", { status: 429, headers: { "retry-after": "9".repeat(400) } });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("rate-limited");
    expect(error.retryAfterSeconds).toBeUndefined();
    expect(error.message).not.toContain("Infinity");
  });

  describe("redirects", () => {
    let foreign: FakeHttpServer;

    beforeEach(async () => {
      foreign = await startFakeHttpServer();
    });

    afterEach(async () => {
      await foreign.close();
    });

    const redirectToForeign = () => {
      server.respond("GET", "/repos/acme/widgets", {
        status: 302,
        headers: { location: `${foreign.url}/stolen?secret=abc` },
      });
    };

    it("rejects a cross-origin redirect and keeps the token from the other server", async () => {
      redirectToForeign();
      foreign.respond("GET", "/stolen", {
        body: repositoryBody,
        headers: { "x-ratelimit-remaining": "1", "x-ratelimit-reset": "1767225600" },
      });
      const api = client();

      const error = await caught(api.getRepository("acme", "widgets"));

      expect(error.kind).toBe("unexpected-response");
      expect(error.message).not.toContain(foreign.url);
      expect(error.message).not.toContain("secret=abc");
      expect(foreign.requests).toHaveLength(1);
      expect(foreign.requests[0]?.headers.authorization).toBeUndefined();
      // The other server's headers say nothing about our quota.
      expect(api.lastRateLimit).toBeUndefined();
    });

    it("doesn't take a 304 from another origin as notModified", async () => {
      redirectToForeign();
      foreign.respond("GET", "/stolen", { status: 304 });

      const error = await caught(
        client().getRepositorySettings("acme", "widgets", { etag: '"x"' }),
      );

      expect(error.kind).toBe("unexpected-response");
    });

    it.each([401, 403])("doesn't keep a %i from another origin as the status", async (status) => {
      redirectToForeign();
      foreign.respond("GET", "/stolen", { status });

      const error = await caught(client().getRepository("acme", "widgets"));

      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBeUndefined();
    });

    it("rejects a same-host redirect to another port", async () => {
      redirectToForeign();
      foreign.respond("GET", "/stolen", { status: 500 });

      expect(new URL(foreign.url).hostname).toBe(new URL(server.url).hostname);
      expect((await caught(client().getRepository("acme", "widgets"))).kind).toBe(
        "unexpected-response",
      );
    });

    it("follows a same-origin 301, as for a renamed repository", async () => {
      server.respond("GET", "/repos/acme/widgets", {
        status: 301,
        headers: { location: `${server.url}/repositories/42` },
      });
      server.respond("GET", "/repositories/42", { body: repositoryBody });

      const repository = await client().getRepository("acme", "widgets");

      expect(repository.fullName).toBe("acme/widgets");
      expect(server.requests.map(({ path }) => path)).toEqual([
        "/repos/acme/widgets",
        "/repositories/42",
      ]);
      expect(server.requests[1]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    });

    it("rejects a cross-origin redirect on a later page", async () => {
      server.respond("GET", "/repos/acme/widgets/issues/5/comments?per_page=100", {
        body: [{ id: 1, body: "a", user: null }],
        headers: { link: `<${server.url}/page-2>; rel="next"` },
      });
      server.respond("GET", "/page-2", {
        status: 302,
        headers: { location: `${foreign.url}/stolen` },
      });
      foreign.respond("GET", "/stolen", { body: [{ id: 2, body: "evil", user: null }] });

      const error = await caught(client().listIssueComments("acme", "widgets", 5));

      expect(error.kind).toBe("unexpected-response");
      expect(error.message).toContain("(page 2)");
    });
  });

  it("tells the user to authorize the token for SAML SSO", async () => {
    server.respond("GET", "/repos/acme/widgets", {
      status: 403,
      headers: {
        "x-github-sso": "required; url=https://github.com/orgs/acme/sso?authorization_request=abc",
      },
      body: { message: "Resource protected by organization SAML enforcement." },
    });

    const error = await caught(client().getRepository("acme", "widgets"));
    expect(error.kind).toBe("forbidden");
    expect(error.ssoRequired).toBe(true);
    expect(error.message).toContain("single sign-on");
    expect(error.message).not.toContain("authorization_request");
  });

  it("times out when the body stalls after the headers", async () => {
    server.respond("GET", "/user", {
      body: { id: 1, login: "stalled" },
      stallAfterHeadersMilliseconds: 2_000,
    });

    const error = await caught(client(100).getAuthenticatedUser());
    expect(error.kind).toBe("network");
    expect(error.timedOut).toBe(true);
  });

  it("rejects malformed JSON", async () => {
    server.respond("GET", "/user", { rawBody: '{"login": ' });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("unexpected-response");
    expect(error.status).toBe(200);
  });

  it("rejects a body of the wrong shape", async () => {
    server.respond("GET", "/user", { body: { id: "not-a-number", login: "octocat" } });

    const error = await caught(client().getAuthenticatedUser());
    expect(error.kind).toBe("unexpected-response");
  });

  it("reports a refused connection as a network error", async () => {
    const closed = await startFakeHttpServer();
    await closed.close();
    const offline = createGitHubClient({ token: TOKEN, baseUrl: closed.url });

    const error = await caught(offline.getAuthenticatedUser());
    expect(error.kind).toBe("network");
    expect(error.timedOut).toBe(false);
    expect(error.status).toBeUndefined();
  });

  it("reports a timeout as a network error flagged timedOut", async () => {
    server.respond("GET", "/user", { body: { id: 1, login: "slow" }, delayMilliseconds: 2_000 });

    const error = await caught(client(100).getAuthenticatedUser());
    expect(error.kind).toBe("network");
    expect(error.timedOut).toBe(true);
  });

  it("keeps the token out of the error when fetch rejects the header value", async () => {
    const badToken = `${TOKEN}\nInjected: header`;
    const broken = createGitHubClient({ token: badToken, baseUrl: server.url });

    const error = await caught(broken.getAuthenticatedUser());
    expect(error.kind).toBe("network");
    expect(server.requests).toHaveLength(0);
  });

  describe("conditional requests", () => {
    const SETTINGS_PATH = "/repos/acme/widgets";
    const WEAK_ETAG = 'W/"abc123"';

    const honourEtag = (request: RecordedRequest): FakeResponse =>
      request.headers["if-none-match"] === WEAK_ETAG
        ? { status: 304, headers: { etag: WEAK_ETAG } }
        : { body: repositoryBody, headers: { etag: WEAK_ETAG } };

    it("returns the data and the ETag unchanged, and sends no If-None-Match without one", async () => {
      server.respond("GET", SETTINGS_PATH, honourEtag);

      const result = await client().getRepositorySettings("acme", "widgets");

      expect(result).toMatchObject({ notModified: false, etag: WEAK_ETAG });
      expect(server.requests[0]?.headers["if-none-match"]).toBeUndefined();
    });

    it("sends If-None-Match and answers notModified on a 304 without reading a body", async () => {
      server.respond("GET", SETTINGS_PATH, honourEtag);

      const result = await client().getRepositorySettings("acme", "widgets", { etag: WEAK_ETAG });

      expect(result).toEqual({ notModified: true });
      expect(server.requests[0]?.headers["if-none-match"]).toBe(WEAK_ETAG);
    });

    it("gives an undefined etag when GitHub sends none", async () => {
      server.respond("GET", SETTINGS_PATH, { body: repositoryBody });

      const result = await client().getRepositorySettings("acme", "widgets");

      expect(result).toMatchObject({ notModified: false, etag: undefined });
    });

    it("treats a 304 nobody asked for as an error", async () => {
      server.respond("GET", SETTINGS_PATH, { status: 304 });

      const error = await caught(client().getRepositorySettings("acme", "widgets"));
      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(304);
      expect((await caught(client().getRepository("acme", "widgets"))).kind).toBe(
        "unexpected-response",
      );
    });

    it("still classifies errors on a conditional request", async () => {
      server.respond("GET", SETTINGS_PATH, { status: 401 });

      const error = await caught(
        client().getRepositorySettings("acme", "widgets", { etag: WEAK_ETAG }),
      );
      expect(error.kind).toBe("bad-credentials");
    });
  });

  describe("paging", () => {
    const REVIEWS_PATH = "/repos/acme/widgets/pulls/7/reviews?per_page=100";
    const review = (login: string) => ({
      user: { login },
      state: "APPROVED",
      submitted_at: "2026-01-01T00:00:00Z",
    });
    const logins = (result: GitHubConditional<GitHubPullRequestReview[]>) =>
      result.notModified ? undefined : result.data.map(({ userLogin }) => userLogin);
    const nextLink = (target: string) => ({
      link: `<${target}>; rel="next", <${server.url}/last>; rel="last"`,
    });

    const COMMENTS_PATH = "/repos/acme/widgets/issues/7/comments?per_page=100";
    const CHECK_RUNS_PATH = `/repos/acme/widgets/commits/${SHA}/check-runs?filter=latest&per_page=100`;
    const lists = [
      [
        "reviews",
        REVIEWS_PATH,
        (count: number) => Array.from({ length: count }, () => review("a")),
        () => client().listPullRequestReviews("acme", "widgets", 7),
      ],
      [
        "issue comments",
        COMMENTS_PATH,
        (count: number) =>
          Array.from({ length: count }, (_, id) => ({ id, body: "a", user: null })),
        () => client().listIssueComments("acme", "widgets", 7),
      ],
      [
        "check runs",
        CHECK_RUNS_PATH,
        (count: number) => ({
          check_runs: Array.from({ length: count }, () => ({
            name: "build",
            status: "queued",
            conclusion: null,
          })),
        }),
        () => client().listCheckRuns("acme", "widgets", SHA),
      ],
    ] as const;

    // A change on page 2 leaves page 1's ETag matching, so a stored one would hide it behind a 304.
    it.each(lists)("gives no ETag for %s spanning two pages", async (_label, path, page, list) => {
      server.respond("GET", path, {
        body: page(1),
        headers: { etag: '"first"', link: `<${server.url}/page-2>; rel="next"` },
      });
      server.respond("GET", "/page-2", { body: page(1), headers: { etag: '"second"' } });

      const result = await list();

      expect(result).toMatchObject({ notModified: false, etag: undefined });
      expect(server.requests).toHaveLength(2);
    });

    it.each(lists)("gives the ETag for %s on one page", async (_label, path, page, list) => {
      server.respond("GET", path, { body: page(1), headers: { etag: '"only"' } });

      expect(await list()).toMatchObject({ notModified: false, etag: '"only"' });
    });

    // The next item would land on a new page and may leave this page's ETag matching.
    it.each(lists)("gives no ETag for %s on a full page", async (_label, path, page, list) => {
      server.respond("GET", path, { body: page(100), headers: { etag: '"full"' } });

      const result = await list();

      expect(result).toMatchObject({ notModified: false, etag: undefined });
      expect(server.requests).toHaveLength(1);
    });

    it.each(lists)("gives the ETag for %s one short of full", async (_label, path, page, list) => {
      server.respond("GET", path, { body: page(99), headers: { etag: '"short"' } });

      expect(await list()).toMatchObject({ notModified: false, etag: '"short"' });
    });

    it("follows next links across pages, keeps order and gives no ETag", async () => {
      server.respond("GET", REVIEWS_PATH, {
        body: [review("a"), review("b")],
        headers: { etag: '"first"', ...nextLink(`${server.url}/page-2?per_page=100`) },
      });
      server.respond("GET", "/page-2?per_page=100", {
        body: [review("c")],
        headers: { etag: '"second"', ...nextLink(`${server.url}/page-3`) },
      });
      server.respond("GET", "/page-3", {
        body: [review("d")],
        headers: {
          etag: '"third"',
          link: `<${server.url}/page-2>; rel="prev", <${server.url}/first>; rel="first"`,
        },
      });

      const result = await client().listPullRequestReviews("acme", "widgets", 7, { etag: '"old"' });

      expect(logins(result)).toEqual(["a", "b", "c", "d"]);
      expect(result).toMatchObject({ etag: undefined });
      expect(server.requests.map(({ path }) => path)).toEqual([
        REVIEWS_PATH,
        "/page-2?per_page=100",
        "/page-3",
      ]);
      // Only the first page is conditional; a 304 on a later one would mean nothing.
      expect(server.requests.map(({ headers }) => headers["if-none-match"])).toEqual([
        '"old"',
        undefined,
        undefined,
      ]);
      expect(server.requests[2]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    });

    it("reads nothing further when the first page answers 304", async () => {
      server.respond("GET", REVIEWS_PATH, { status: 304 });

      const result = await client().listPullRequestReviews("acme", "widgets", 7, { etag: '"x"' });

      expect(result).toEqual({ notModified: true });
      expect(server.requests).toHaveLength(1);
    });

    it("treats a 304 on a later page as an error", async () => {
      server.respond("GET", REVIEWS_PATH, {
        body: [review("a")],
        headers: nextLink(`${server.url}/page-2`),
      });
      server.respond("GET", "/page-2", { status: 304 });

      const error = await caught(
        client().listPullRequestReviews("acme", "widgets", 7, { etag: '"x"' }),
      );
      expect(error.kind).toBe("unexpected-response");
      expect(error.message).toContain("(page 2)");
    });

    it("resolves a relative next link and reads an unquoted rel with several relations", async () => {
      server.respond("GET", REVIEWS_PATH, {
        body: [review("a")],
        headers: { link: '</page-2>; title="x"; REL=next' },
      });
      server.respond("GET", "/page-2", {
        body: [review("b")],
        headers: { link: `<${server.url}/page-3>; rel="prefetch next"` },
      });
      server.respond("GET", "/page-3", { body: [review("c")] });

      const result = await client().listPullRequestReviews("acme", "widgets", 7);

      expect(logins(result)).toEqual(["a", "b", "c"]);
    });

    it("refuses a next link on another origin and never sends the token there", async () => {
      const foreign = await startFakeHttpServer();
      try {
        foreign.respond("GET", "/stolen", { body: [review("evil")] });
        server.respond("GET", REVIEWS_PATH, {
          body: [review("a")],
          headers: { link: `<${foreign.url}/stolen?secret=abc>; rel="next"` },
        });

        const error = await caught(client().listPullRequestReviews("acme", "widgets", 7));

        expect(error.kind).toBe("unexpected-response");
        expect(error.message).not.toContain("secret=abc");
        expect(foreign.requests).toHaveLength(0);
        expect(server.requests).toHaveLength(1);
      } finally {
        await foreign.close();
      }
    });

    it.each([
      ["another scheme", (url: string) => url.replace("http://", "https://")],
      ["embedded credentials", (url: string) => url.replace("http://", "http://user:pass@")],
      ["a protocol-relative host", () => "//example.invalid/next"],
      ["an unparsable URL", () => "http://[bad"],
    ])("refuses a next link with %s", async (_label, target) => {
      server.respond("GET", REVIEWS_PATH, {
        body: [review("a")],
        headers: { link: `<${target(`${server.url}/next`)}>; rel="next"` },
      });

      const error = await caught(client().listPullRequestReviews("acme", "widgets", 7));

      expect(error.kind).toBe("unexpected-response");
      expect(server.requests).toHaveLength(1);
    });

    it("stops at the page cap", async () => {
      server.respond("GET", REVIEWS_PATH, () => ({
        body: [review("loop")],
        headers: nextLink(`${server.url}${REVIEWS_PATH}`),
      }));

      const error = await caught(client().listPullRequestReviews("acme", "widgets", 7));

      expect(error.kind).toBe("unexpected-response");
      expect(error.message).toContain(`${GITHUB_MAX_PAGES} pages`);
      expect(server.requests).toHaveLength(GITHUB_MAX_PAGES);
    });

    it("surfaces a rate limit on a later page as rate-limited", async () => {
      server.respond("GET", REVIEWS_PATH, {
        body: [review("a")],
        headers: nextLink(`${server.url}/page-2`),
      });
      server.respond("GET", "/page-2", {
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1767225600" },
        body: { message: "API rate limit exceeded" },
      });

      const error = await caught(client().listPullRequestReviews("acme", "widgets", 7));

      expect(error.kind).toBe("rate-limited");
      expect(error.resetAt).toEqual(new Date("2026-01-01T00:00:00Z"));
    });

    it.each([
      ["the wrong shape", { body: [{ user: null }] }],
      ["not JSON", { rawBody: "[{" }],
    ])("rejects a later page that is %s", async (_label, response: FakeResponse) => {
      server.respond("GET", REVIEWS_PATH, {
        body: [review("a")],
        headers: nextLink(`${server.url}/page-2`),
      });
      server.respond("GET", "/page-2", response);

      const error = await caught(client().listPullRequestReviews("acme", "widgets", 7));

      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(200);
    });
  });

  describe("listPullRequests", () => {
    const PULLS_PATH =
      "/repos/acme/widgets/pulls?state=all&sort=updated&direction=desc&per_page=100";
    const numbers = (result: GitHubConditional<GitHubPullRequestSummary[]>) =>
      result.notModified ? undefined : result.data.map(({ number }) => number);

    const respondWithTwoPages = () => {
      server.respond("GET", PULLS_PATH, {
        body: [pullRequestBody(5), pullRequestBody(4), pullRequestBody(3)],
        headers: { etag: '"first"', link: `<${server.url}/pulls-2>; rel="next"` },
      });
      server.respond("GET", "/pulls-2", { body: [pullRequestBody(2), pullRequestBody(1)] });
    };

    it("asks for all states by update time and maps the summaries", async () => {
      server.respond("GET", PULLS_PATH, {
        body: [pullRequestBody(5, { mergeable: true })],
        headers: { etag: '"first"' },
      });

      const result = await client().listPullRequests("acme", "widgets");

      expect(server.requests[0]?.path).toBe(PULLS_PATH);
      expect(result).toEqual({
        notModified: false,
        etag: '"first"',
        data: [pullRequestSummary(5)],
      });
    });

    it("passes GitHub's head and base filters, encoded", async () => {
      const filtered =
        "/repos/acme/widgets/pulls?state=open&head=acme%3Afeature%2Fa&base=dev&sort=updated&direction=desc&per_page=100";
      server.respond("GET", filtered, { body: [pullRequestBody(5)] });

      const result = await client().listPullRequests("acme", "widgets", {
        state: "open",
        head: "acme:feature/a",
        base: "dev",
      });

      expect(server.requests[0]?.path).toBe(filtered);
      expect(numbers(result)).toEqual([5]);
    });

    it("reads every page without stopWhen", async () => {
      respondWithTwoPages();

      const result = await client().listPullRequests("acme", "widgets");

      expect(numbers(result)).toEqual([5, 4, 3, 2, 1]);
    });

    it.each([undefined, "all"] as const)(
      "with state %s keeps the first ETag across two pages, since any update moves a PR to page 1",
      async (state) => {
        respondWithTwoPages();

        const result = await client().listPullRequests("acme", "widgets", { state });

        expect(result).toMatchObject({ etag: '"first"' });
        expect(server.requests).toHaveLength(2);
      },
    );

    describe("with state=open", () => {
      const OPEN_PATH = PULLS_PATH.replace("state=all", "state=open");
      const pullRequests = (count: number) =>
        Array.from({ length: count }, (_, i) => pullRequestBody(i + 1));

      // A PR closing on page 2 just leaves the list, without touching page 1.
      it("gives no ETag across two pages", async () => {
        server.respond("GET", OPEN_PATH, {
          body: pullRequests(1),
          headers: { etag: '"first"', link: `<${server.url}/pulls-2>; rel="next"` },
        });
        server.respond("GET", "/pulls-2", { body: pullRequests(1) });

        const result = await client().listPullRequests("acme", "widgets", { state: "open" });

        expect(result).toMatchObject({ notModified: false, etag: undefined });
        expect(server.requests).toHaveLength(2);
      });

      it("gives no ETag on a full page", async () => {
        server.respond("GET", OPEN_PATH, { body: pullRequests(100), headers: { etag: '"full"' } });

        const result = await client().listPullRequests("acme", "widgets", { state: "open" });

        expect(result).toMatchObject({ notModified: false, etag: undefined });
      });

      it("gives the ETag on a shorter page", async () => {
        server.respond("GET", OPEN_PATH, { body: pullRequests(99), headers: { etag: '"short"' } });

        const result = await client().listPullRequests("acme", "widgets", { state: "open" });

        expect(result).toMatchObject({ notModified: false, etag: '"short"' });
      });

      it("gives no ETag when stopWhen matches on a first page that has a next link", async () => {
        server.respond("GET", OPEN_PATH, {
          body: pullRequests(3),
          headers: { etag: '"first"', link: `<${server.url}/pulls-2>; rel="next"` },
        });

        const result = await client().listPullRequests("acme", "widgets", {
          state: "open",
          stopWhen: ({ number }) => number === 2,
        });

        expect(numbers(result)).toEqual([1, 2]);
        expect(result).toMatchObject({ notModified: false, etag: undefined });
        expect(server.requests).toHaveLength(1);
      });
    });

    it("keeps the ETag on a full page of all states", async () => {
      server.respond("GET", PULLS_PATH, {
        body: Array.from({ length: 100 }, (_, i) => pullRequestBody(i + 1)),
        headers: { etag: '"full"' },
      });

      const result = await client().listPullRequests("acme", "widgets");

      expect(result).toMatchObject({ notModified: false, etag: '"full"' });
    });

    it.each([
      [undefined, "all"],
      ["all", "all"],
      ["open", "open"],
    ] as const)("with state %s asks GitHub for state=%s", async (state, expected) => {
      await caught(client().listPullRequests("acme", "widgets", { state }));

      expect(server.requests[0]?.path).toBe(PULLS_PATH.replace("state=all", `state=${expected}`));
    });

    it("finds an open PR older than a stopWhen boundary with state=open", async () => {
      const boundary = "2026-03-01T00:00:00Z";
      const recent = pullRequestBody(9, { state: "closed", updated_at: "2026-04-01T00:00:00Z" });
      const old = pullRequestBody(1, { updated_at: "2026-01-01T00:00:00Z" });
      server.respond("GET", PULLS_PATH, {
        body: [recent, pullRequestBody(8, { updated_at: boundary }), old],
      });
      server.respond("GET", PULLS_PATH.replace("state=all", "state=open"), {
        body: [pullRequestBody(8, { updated_at: boundary }), old],
      });

      const windowed = await client().listPullRequests("acme", "widgets", {
        stopWhen: ({ updatedAt }) => updatedAt <= boundary,
      });
      const open = await client().listPullRequests("acme", "widgets", { state: "open" });

      expect(numbers(windowed)).toEqual([9, 8]);
      expect(numbers(open)).toEqual([8, 1]);
    });

    it("stops at the first stopWhen match, drops what follows and reads no further page", async () => {
      respondWithTwoPages();
      const seen: number[] = [];

      const result = await client().listPullRequests("acme", "widgets", {
        stopWhen: (pullRequest) => {
          seen.push(pullRequest.number);
          return pullRequest.number === 4;
        },
      });

      expect(numbers(result)).toEqual([5, 4]);
      expect(seen).toEqual([5, 4]);
      expect(result).toMatchObject({ etag: '"first"' });
      expect(server.requests).toHaveLength(1);
    });

    it("reads the next page when stopWhen only matches there", async () => {
      respondWithTwoPages();

      const result = await client().listPullRequests("acme", "widgets", {
        stopWhen: (pullRequest) => pullRequest.number === 2,
      });

      expect(numbers(result)).toEqual([5, 4, 3, 2]);
      expect(server.requests).toHaveLength(2);
    });

    it("passes the etag and answers notModified on 304", async () => {
      server.respond("GET", PULLS_PATH, { status: 304 });

      const result = await client().listPullRequests("acme", "widgets", { etag: '"first"' });

      expect(result).toEqual({ notModified: true });
      expect(server.requests[0]?.headers["if-none-match"]).toBe('"first"');
    });

    it("keeps a stopWhen failure as it is, not as a network error", async () => {
      respondWithTwoPages();
      const failure = new Error("watermark broke");

      await expect(
        client().listPullRequests("acme", "widgets", {
          stopWhen: () => {
            throw failure;
          },
        }),
      ).rejects.toBe(failure);
    });

    it("parses a deleted account, a deleted fork, a null body and a missing draft", async () => {
      const { draft: _draft, ...withoutDraft } = pullRequestBody(1, {
        user: null,
        body: null,
        head: { ref: "gone", sha: SHA, repo: null },
      });
      server.respond("GET", PULLS_PATH, { body: [withoutDraft] });

      const result = await client().listPullRequests("acme", "widgets");

      expect(result).toMatchObject({
        data: [
          {
            authorLogin: null,
            body: null,
            draft: false,
            head: { ref: "gone", sha: SHA, repositoryFullName: null },
          },
        ],
      });
    });

    it("rejects a page holding a malformed PR", async () => {
      server.respond("GET", PULLS_PATH, { body: [pullRequestBody(1), { number: "two" }] });

      const error = await caught(client().listPullRequests("acme", "widgets"));

      expect(error.kind).toBe("unexpected-response");
    });
  });

  describe("read endpoints", () => {
    it("reads one pull request with its mergeability", async () => {
      server.respond("GET", "/repos/acme/widgets/pulls/5", {
        body: pullRequestBody(5, { mergeable: false, mergeable_state: "dirty" }),
        headers: { etag: '"pr"' },
      });

      expect(await client().getPullRequest("acme", "widgets", 5)).toEqual({
        notModified: false,
        etag: '"pr"',
        data: { ...pullRequestSummary(5), mergeable: false, mergeableState: "dirty" },
      });
    });

    it("keeps a mergeability GitHub is still computing as null", async () => {
      server.respond("GET", "/repos/acme/widgets/pulls/5", {
        body: pullRequestBody(5, {
          mergeable: null,
          mergeable_state: "unknown",
          user: null,
          body: null,
          head: { ref: "gone", sha: SHA, repo: null },
        }),
      });

      expect(await client().getPullRequest("acme", "widgets", 5)).toMatchObject({
        data: {
          mergeable: null,
          mergeableState: "unknown",
          authorLogin: null,
          body: null,
          head: { repositoryFullName: null },
        },
      });
    });

    it("reads a merged pull request", async () => {
      server.respond("GET", "/repos/acme/widgets/pulls/5", {
        body: pullRequestBody(5, {
          state: "closed",
          merged_at: "2026-02-01T00:00:00Z",
          closed_at: "2026-02-01T00:00:00Z",
          merge_commit_sha: SHA,
        }),
      });

      expect(await client().getPullRequest("acme", "widgets", 5)).toMatchObject({
        data: {
          state: "closed",
          mergedAt: "2026-02-01T00:00:00Z",
          closedAt: "2026-02-01T00:00:00Z",
          mergeCommitSha: SHA,
        },
      });
    });

    it("reads reviews, including a deleted reviewer and an unsubmitted review", async () => {
      server.respond("GET", "/repos/acme/widgets/pulls/5/reviews?per_page=100", {
        body: [
          {
            id: 1,
            user: { login: "amy" },
            state: "APPROVED",
            submitted_at: "2026-01-01T00:00:00Z",
          },
          { id: 2, user: null, state: "COMMENTED", submitted_at: "2026-01-02T00:00:00Z" },
          { id: 3, user: { login: "bob" }, state: "PENDING" },
        ],
      });

      expect(await client().listPullRequestReviews("acme", "widgets", 5)).toMatchObject({
        data: [
          { userLogin: "amy", state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" },
          { userLogin: null, state: "COMMENTED", submittedAt: "2026-01-02T00:00:00Z" },
          { userLogin: "bob", state: "PENDING", submittedAt: null },
        ],
      });
    });

    it("reads issue comments, including a deleted author and a null body", async () => {
      server.respond("GET", "/repos/acme/widgets/issues/5/comments?per_page=100", {
        body: [
          { id: 10, body: "see #4", user: { login: "amy" }, extra: "ignored" },
          { id: 11, body: null, user: null },
        ],
      });

      const result = await client().listIssueComments("acme", "widgets", 5);

      expect(result).toMatchObject({
        data: [
          { id: 10, body: "see #4", authorLogin: "amy" },
          { id: 11, body: null, authorLogin: null },
        ],
      });
    });

    it("unwraps check runs across pages", async () => {
      const path = `/repos/acme/widgets/commits/${SHA}/check-runs?filter=latest&per_page=100`;
      server.respond("GET", path, {
        body: {
          total_count: 2,
          check_runs: [{ id: 1, name: "build", status: "in_progress", conclusion: null }],
        },
        headers: { link: `<${server.url}/check-runs-2>; rel="next"` },
      });
      server.respond("GET", "/check-runs-2", {
        body: {
          total_count: 2,
          check_runs: [{ id: 2, name: "lint", status: "completed", conclusion: "success" }],
        },
      });

      expect(await client().listCheckRuns("acme", "widgets", SHA)).toMatchObject({
        data: [
          { name: "build", status: "in_progress", conclusion: null },
          { name: "lint", status: "completed", conclusion: "success" },
        ],
      });
    });

    it("asks for the latest check run of each name, explicitly", async () => {
      server.respond("GET", `/repos/acme/widgets/commits/${SHA}/check-runs`, {
        body: { check_runs: [] },
      });

      await client().listCheckRuns("acme", "widgets", SHA);

      const { path } = server.requests.at(-1) ?? { path: "" };
      expect(new URL(path, server.url).searchParams.get("filter")).toBe("latest");
    });

    it("rejects check runs that are not wrapped", async () => {
      server.respond("GET", `/repos/acme/widgets/commits/${SHA}/check-runs`, { body: [] });

      const error = await caught(client().listCheckRuns("acme", "widgets", SHA));
      expect(error.kind).toBe("unexpected-response");
    });

    it("reads the combined status", async () => {
      server.respond("GET", `/repos/acme/widgets/commits/${SHA}/status`, {
        body: {
          state: "pending",
          sha: SHA,
          statuses: [{ id: 1, context: "ci/build", state: "pending", description: null }],
        },
        headers: { etag: '"status"' },
      });

      expect(await client().getCombinedStatus("acme", "widgets", SHA)).toEqual({
        notModified: false,
        etag: '"status"',
        data: { state: "pending", statuses: [{ context: "ci/build", state: "pending" }] },
      });
    });

    it("reads the repository settings", async () => {
      server.respond("GET", "/repos/acme/widgets", {
        body: {
          ...repositoryBody,
          allow_merge_commit: true,
          allow_squash_merge: false,
          allow_rebase_merge: true,
          delete_branch_on_merge: false,
        },
      });

      expect(await client().getRepositorySettings("acme", "widgets")).toMatchObject({
        data: {
          defaultBranch: "main",
          allowMergeCommit: true,
          allowSquashMerge: false,
          allowRebaseMerge: true,
          deleteBranchOnMerge: false,
        },
      });
    });

    it("leaves repository settings undefined when GitHub leaves them out", async () => {
      server.respond("GET", "/repos/acme/widgets", { body: repositoryBody });

      const result = await client().getRepositorySettings("acme", "widgets");

      expect(result).toEqual({
        notModified: false,
        etag: undefined,
        data: {
          defaultBranch: "main",
          allowMergeCommit: undefined,
          allowSquashMerge: undefined,
          allowRebaseMerge: undefined,
          deleteBranchOnMerge: undefined,
        },
      });
    });
  });

  describe("input checks", () => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
      "refuses PR number %s before any request",
      async (number) => {
        const errors = await Promise.all(
          [
            client().getPullRequest("acme", "widgets", number),
            client().listPullRequestReviews("acme", "widgets", number),
            client().listIssueComments("acme", "widgets", number),
          ].map(caught),
        );
        expect(errors.map(({ kind }) => kind)).toEqual(Array(3).fill("unexpected-response"));
        expect(server.requests).toHaveLength(0);
      },
    );

    it.each(["", "abc", "not-hex-at-all", "../../user", `${SHA}/../x`, `${SHA}\n`, "a".repeat(65)])(
      "refuses SHA %j before any request",
      async (sha) => {
        expect((await caught(client().listCheckRuns("acme", "widgets", sha))).kind).toBe(
          "unexpected-response",
        );
        expect((await caught(client().getCombinedStatus("acme", "widgets", sha))).kind).toBe(
          "unexpected-response",
        );
        expect(server.requests).toHaveLength(0);
      },
    );

    it.each([
      ["..", "widgets"],
      ["acme", ".."],
      [".", "widgets"],
      ["", "widgets"],
    ])("refuses repository %j/%j before any request", async (owner, name) => {
      await caught(client().getRepository(owner, name));
      await caught(client().listPullRequests(owner, name));
      expect(server.requests).toHaveLength(0);
    });

    it("encodes owner and name on the new endpoints", async () => {
      await caught(client().listPullRequests("a b", "c/d?e#f"));
      expect(server.requests[0]?.path).toMatch(/^\/repos\/a%20b\/c%2Fd%3Fe%23f\/pulls\?/);
    });
  });

  it("only ever sends GET, without a body, from the read methods", async () => {
    const api = client();
    await Promise.allSettled([
      api.getAuthenticatedUser(),
      api.getRepository("acme", "widgets"),
      api.getRepositorySettings("acme", "widgets"),
      api.listPullRequests("acme", "widgets"),
      api.getPullRequest("acme", "widgets", 1),
      api.listPullRequestReviews("acme", "widgets", 1),
      api.listIssueComments("acme", "widgets", 1),
      api.listCheckRuns("acme", "widgets", SHA),
      api.getCombinedStatus("acme", "widgets", SHA),
    ]);

    expect(server.requests).toHaveLength(9);
    expect(new Set(server.requests.map(({ method }) => method))).toEqual(new Set(["GET"]));
    expect(server.requests.every(({ body }) => body === "")).toBe(true);
  });

  describe("createPullRequest", () => {
    const PULLS_PATH = "/repos/acme/widgets/pulls";
    const input = { title: "Send x → uat", body: "Feature F-1", head: "copy/x-uat", base: "uat" };
    const validationFailed = (message: string) => ({
      status: 422,
      body: {
        message: "Validation Failed",
        errors: [{ resource: "PullRequest", code: "custom", message: `${message} ${TOKEN}` }],
      },
    });

    it("POSTs the JSON body with the GitHub headers and returns the created PR", async () => {
      server.respond("POST", PULLS_PATH, {
        status: 201,
        body: pullRequestBody(42, { draft: false, mergeable: null, mergeable_state: "unknown" }),
      });

      const created = await client().createPullRequest("acme", "widgets", input);

      expect(created).toEqual({
        ...pullRequestSummary(42),
        draft: false,
        mergeable: null,
        mergeableState: "unknown",
      });
      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request?.method).toBe("POST");
      expect(request?.path).toBe(PULLS_PATH);
      expect(JSON.parse(request?.body ?? "")).toEqual({ ...input, draft: false });
      expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request?.headers.accept).toBe("application/vnd.github+json");
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.headers["x-github-api-version"]).toBe("2022-11-28");
      expect(request?.headers["user-agent"]).toBe("pr-tracker");
      expect(request?.headers["if-none-match"]).toBeUndefined();
    });

    it("sends draft when asked", async () => {
      server.respond("POST", PULLS_PATH, { status: 201, body: pullRequestBody(7) });

      await client().createPullRequest("acme", "widgets", { ...input, draft: true });

      expect(JSON.parse(server.requests[0]?.body ?? "")).toMatchObject({ draft: true });
    });

    it.each([
      ["A pull request already exists for acme:copy/x-uat.", "pull-request-exists"],
      ["No commits between uat and copy/x-uat", "no-commits"],
      ["Head sha can't be blank", "unexpected-response"],
    ] as const)("maps a 422 saying %j to %s, without echoing it", async (message, kind) => {
      server.respond("POST", PULLS_PATH, validationFailed(message));

      const error = await caught(client().createPullRequest("acme", "widgets", input));

      expect(error.kind).toBe(kind);
      expect(error.status).toBe(422);
      expect(error.outcomeUnknown).toBe(false);
      expect(error.message).toMatch(/^POST \/repos\/acme\/widgets\/pulls: /);
      expect(error.message).not.toContain("copy/x-uat");
    });

    it("only classifies the 422 body of a write: a GET 422 stays unexpected", async () => {
      server.respond("GET", "/repos/acme/widgets/pulls/1", {
        status: 422,
        body: { message: "A pull request already exists for acme:x." },
      });

      const error = await caught(client().getPullRequest("acme", "widgets", 1));
      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(422);
    });

    it("maps a secondary rate limit sent as a plain 403 to rate-limited", async () => {
      server.respond("POST", PULLS_PATH, {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit." },
      });

      const error = await caught(client().createPullRequest("acme", "widgets", input));
      expect(error.kind).toBe("rate-limited");
      expect(error.outcomeUnknown).toBe(false);
    });

    it("reads the reason from the top-level message too", async () => {
      server.respond("POST", PULLS_PATH, {
        status: 422,
        body: { message: "A pull request already exists for acme:copy/x-uat." },
      });

      expect((await caught(client().createPullRequest("acme", "widgets", input))).kind).toBe(
        "pull-request-exists",
      );
    });

    it.each([
      [401, "bad-credentials"],
      [403, "forbidden"],
      [404, "not-found"],
    ] as const)("maps %i to %s", async (status, kind: GitHubApiErrorKind) => {
      server.respond("POST", PULLS_PATH, { status, body: { message: `echo ${TOKEN}` } });

      const error = await caught(client().createPullRequest("acme", "widgets", input));
      expect(error.kind).toBe(kind);
      expect(error.status).toBe(status);
      expect(error.outcomeUnknown).toBe(false);
    });

    it.each([500, 502, 503])(
      "sends a write once: %i is not retried and its outcome is unknown",
      async (status) => {
        server.respond("POST", PULLS_PATH, { status });

        const error = await caught(client().createPullRequest("acme", "widgets", input));
        expect(error.kind).toBe("server-error");
        expect(error.outcomeUnknown).toBe(true);
        expect(server.requests).toHaveLength(1);
      },
    );

    it("never flags a read as outcome unknown", async () => {
      server.respond("GET", "/user", { status: 502 });
      server.respond("GET", "/repos/acme/widgets", { status: 200, rawBody: "not json" });
      server.respond("GET", "/repos/acme/widgets/pulls/1", { delayMilliseconds: 500 });

      expect((await caught(client().getAuthenticatedUser())).outcomeUnknown).toBe(false);
      expect((await caught(client().getRepository("acme", "widgets"))).outcomeUnknown).toBe(false);
      const timedOut = await caught(client(50).getPullRequest("acme", "widgets", 1));
      expect(timedOut.timedOut).toBe(true);
      expect(timedOut.outcomeUnknown).toBe(false);
    });

    it("flags a refused connection on a write as outcome unknown", async () => {
      const refused = createGitHubClient({
        token: TOKEN,
        baseUrl: server.url,
        fetch: () => Promise.reject(new TypeError("fetch failed")),
      });

      const error = await caught(refused.createPullRequest("acme", "widgets", input));
      expect(error.kind).toBe("network");
      expect(error.outcomeUnknown).toBe(true);
    });

    it("sends a write once: a timeout is not retried", async () => {
      server.respond("POST", PULLS_PATH, { status: 201, body: {}, delayMilliseconds: 500 });

      const error = await caught(client(50).createPullRequest("acme", "widgets", input));

      expect(error.kind).toBe("network");
      expect(error.timedOut).toBe(true);
      expect(error.outcomeUnknown).toBe(true);
      expect(server.requests).toHaveLength(1);
    });

    it.each([301, 307, 308])("does not follow a %i redirect on a write", async (status) => {
      server.respond("POST", PULLS_PATH, {
        status,
        headers: { location: `${server.url}/repos/acme/renamed/pulls` },
      });
      server.respond("POST", "/repos/acme/renamed/pulls", {
        status: 201,
        body: pullRequestBody(1),
      });

      const error = await caught(client().createPullRequest("acme", "widgets", input));

      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(status);
      expect(error.outcomeUnknown).toBe(false);
      expect(server.requests.map(({ path }) => path)).toEqual([PULLS_PATH]);
    });

    it.each([
      ["of the wrong shape", { body: { number: "x" } }],
      ["that is not JSON", { rawBody: '{"number": 4' }],
    ])("flags a 201 %s as outcome unknown", async (_label, response) => {
      server.respond("POST", PULLS_PATH, { status: 201, ...response });

      const error = await caught(client().createPullRequest("acme", "widgets", input));
      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(201);
      expect(error.outcomeUnknown).toBe(true);
    });

    it("refuses an invalid repository before any request", async () => {
      await caught(client().createPullRequest("..", "widgets", input));
      expect(server.requests).toHaveLength(0);
    });
  });

  describe("mergePullRequest", () => {
    const MERGE_PATH = "/repos/acme/widgets/pulls/42/merge";
    const MERGE_SHA = "c".repeat(40);
    const input = { sha: SHA, mergeMethod: "squash" } as const;
    const merge = (timeoutMilliseconds?: number) =>
      client(timeoutMilliseconds).mergePullRequest("acme", "widgets", 42, input);

    it("PUTs the pinned SHA and method with the GitHub headers and returns the merge", async () => {
      server.respond("PUT", MERGE_PATH, {
        body: { sha: MERGE_SHA, merged: true, message: "Pull Request successfully merged" },
      });

      expect(await merge()).toEqual({ sha: MERGE_SHA, merged: true });

      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request?.method).toBe("PUT");
      expect(request?.path).toBe(MERGE_PATH);
      expect(JSON.parse(request?.body ?? "")).toEqual({ sha: SHA, merge_method: "squash" });
      expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request?.headers.accept).toBe("application/vnd.github+json");
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.headers["x-github-api-version"]).toBe("2022-11-28");
      expect(request?.headers["user-agent"]).toBe("pr-tracker");
      expect(request?.headers["if-none-match"]).toBeUndefined();
    });

    it("sends the commit title and message when given", async () => {
      server.respond("PUT", MERGE_PATH, { body: { sha: MERGE_SHA, merged: true } });

      await client().mergePullRequest("acme", "widgets", 42, {
        ...input,
        mergeMethod: "merge",
        commitTitle: "Merge x",
        commitMessage: "Body",
      });

      expect(JSON.parse(server.requests[0]?.body ?? "")).toEqual({
        sha: SHA,
        merge_method: "merge",
        commit_title: "Merge x",
        commit_message: "Body",
      });
    });

    it.each([
      [405, "Pull Request is not mergeable", "not-mergeable"],
      [405, "Pull Request is still a draft", "not-mergeable"],
      [409, "Head branch was modified. Review and try the merge again.", "head-moved"],
      [422, "Validation Failed", "validation-failed"],
      [401, "Bad credentials", "bad-credentials"],
      [403, "Resource not accessible by integration", "forbidden"],
      [403, "You have exceeded a secondary rate limit.", "rate-limited"],
      [404, "Not Found", "not-found"],
    ] as const)(
      "maps %i %j to %s, without echoing the body",
      async (status, message, kind: GitHubApiErrorKind) => {
        server.respond("PUT", MERGE_PATH, { status, body: { message: `${message} ${TOKEN}` } });

        const error = await caught(merge());

        expect(error.kind).toBe(kind);
        expect(error.status).toBe(status);
        expect(error.outcomeUnknown).toBe(false);
        expect(error.message).toMatch(/^PUT \/repos\/acme\/widgets\/pulls\/42\/merge: /);
        expect(error.message).not.toContain(message);
        expect(server.requests).toHaveLength(1);
      },
    );

    it.each([
      ["Pull Request is still a draft", "draft"],
      ["Merge commits are not allowed on this repository.", "method-not-allowed"],
      ["Squash merges are not allowed on this repository.", "method-not-allowed"],
      ['Required status check "ci" is expected.', "checks"],
      ["2 of 3 required status checks are failing.", "checks"],
      ["At least 1 approving review is required by reviewers with write access.", "reviews"],
      ["Changes requested", "reviews"],
      ["Head branch is not up to date with the base branch", "behind"],
      ["Merge conflict between base and head", "conflict"],
      ["Pull Request is not mergeable", "other"],
    ] as const)(
      "reads the 405 %j as the %s reason, without keeping the text",
      async (message, reason) => {
        server.respond("PUT", MERGE_PATH, {
          status: 405,
          body: { message: `${message} ${TOKEN}`, documentation_url: "https://docs.github.com" },
        });

        const error = await caught(merge());

        expect(error.kind).toBe("not-mergeable");
        expect(error.refusalReason).toBe(reason);
        expect(error.outcomeUnknown).toBe(false);
        expect(error.message).toBe(
          "PUT /repos/acme/widgets/pulls/42/merge: GitHub refused the merge (405): the PR is not mergeable.",
        );
        expect(JSON.stringify(error)).not.toContain(message);
      },
    );

    it.each([
      ["an empty body", { status: 405 }],
      ["a body that is not JSON", { status: 405, rawBody: "draft" }],
    ])("reads a 405 with %s as the other reason", async (_label, response) => {
      server.respond("PUT", MERGE_PATH, response);

      expect((await caught(merge())).refusalReason).toBe("other");
    });

    it("sets no refusal reason on other kinds", async () => {
      server.respond("PUT", MERGE_PATH, {
        status: 409,
        body: { message: "Pull Request is still a draft" },
      });

      expect((await caught(merge())).refusalReason).toBeUndefined();
    });

    it("maps a 429 to rate-limited", async () => {
      server.respond("PUT", MERGE_PATH, { status: 429, headers: { "retry-after": "30" } });

      const error = await caught(merge());
      expect(error.kind).toBe("rate-limited");
      expect(error.retryAfterSeconds).toBe(30);
      expect(error.outcomeUnknown).toBe(false);
    });

    it("keeps 405 and 409 unexpected on other requests", async () => {
      server.respond("GET", "/repos/acme/widgets/pulls/42", { status: 405 });
      server.respond("POST", "/repos/acme/widgets/pulls", { status: 409 });

      expect((await caught(client().getPullRequest("acme", "widgets", 42))).kind).toBe(
        "unexpected-response",
      );
      expect(
        (
          await caught(
            client().createPullRequest("acme", "widgets", {
              title: "t",
              body: "b",
              head: "h",
              base: "b",
            }),
          )
        ).kind,
      ).toBe("unexpected-response");
    });

    it.each([500, 502, 503])(
      "sends the merge once: %i is not retried and its outcome is unknown",
      async (status) => {
        server.respond("PUT", MERGE_PATH, { status });

        const error = await caught(merge());
        expect(error.kind).toBe("server-error");
        expect(error.outcomeUnknown).toBe(true);
        expect(server.requests).toHaveLength(1);
      },
    );

    it("sends the merge once: a timeout is not retried and its outcome is unknown", async () => {
      server.respond("PUT", MERGE_PATH, {
        body: { sha: MERGE_SHA, merged: true },
        delayMilliseconds: 500,
      });

      const error = await caught(merge(50));

      expect(error.kind).toBe("network");
      expect(error.timedOut).toBe(true);
      expect(error.outcomeUnknown).toBe(true);
      expect(server.requests).toHaveLength(1);
    });

    it("flags a refused connection as outcome unknown", async () => {
      const refused = createGitHubClient({
        token: TOKEN,
        baseUrl: server.url,
        fetch: () => Promise.reject(new TypeError("fetch failed")),
      });

      const error = await caught(refused.mergePullRequest("acme", "widgets", 42, input));
      expect(error.kind).toBe("network");
      expect(error.outcomeUnknown).toBe(true);
    });

    it.each([301, 307, 308])("does not follow a %i redirect", async (status) => {
      server.respond("PUT", MERGE_PATH, {
        status,
        headers: { location: `${server.url}/repos/acme/renamed/pulls/42/merge` },
      });
      server.respond("PUT", "/repos/acme/renamed/pulls/42/merge", {
        body: { sha: MERGE_SHA, merged: true },
      });

      const error = await caught(merge());

      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(status);
      expect(error.outcomeUnknown).toBe(false);
      expect(server.requests.map(({ path }) => path)).toEqual([MERGE_PATH]);
    });

    it.each([
      ["of the wrong shape", { body: { merged: "yes" } }],
      ["that is not JSON", { rawBody: '{"sha": ' }],
    ])("flags a 200 %s as outcome unknown", async (_label, response) => {
      server.respond("PUT", MERGE_PATH, { status: 200, ...response });

      const error = await caught(merge());
      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(200);
      expect(error.outcomeUnknown).toBe(true);
    });

    it("flags a 200 saying merged: false as outcome unknown", async () => {
      server.respond("PUT", MERGE_PATH, {
        body: { sha: MERGE_SHA, merged: false, message: `Merge failed ${TOKEN}` },
      });

      const error = await caught(merge());
      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(200);
      expect(error.outcomeUnknown).toBe(true);
      expect(error.message).not.toContain("Merge failed");
      expect(server.requests).toHaveLength(1);
    });

    it("sends a full 64-character SHA", async () => {
      server.respond("PUT", MERGE_PATH, { body: { sha: MERGE_SHA, merged: true } });

      await client().mergePullRequest("acme", "widgets", 42, { ...input, sha: "e".repeat(64) });

      expect(JSON.parse(server.requests[0]?.body ?? "")).toMatchObject({ sha: "e".repeat(64) });
    });

    it.each([
      ["an invalid repository", () => client().mergePullRequest("..", "widgets", 42, input)],
      ["an invalid number", () => client().mergePullRequest("acme", "widgets", 0, input)],
      [
        "a SHA that is not hexadecimal",
        () => client().mergePullRequest("acme", "widgets", 42, { ...input, sha: "../../x" }),
      ],
      [
        "a short SHA",
        () => client().mergePullRequest("acme", "widgets", 42, { ...input, sha: SHA.slice(0, 12) }),
      ],
      [
        "an upper-case SHA",
        () => client().mergePullRequest("acme", "widgets", 42, { ...input, sha: "A".repeat(40) }),
      ],
      [
        "a SHA of neither 40 nor 64 characters",
        () => client().mergePullRequest("acme", "widgets", 42, { ...input, sha: "a".repeat(50) }),
      ],
      [
        "an unknown merge method",
        () =>
          client().mergePullRequest("acme", "widgets", 42, {
            ...input,
            mergeMethod: "fast-forward" as "merge",
          }),
      ],
    ])("refuses %s before any request", async (_label, call) => {
      const error = await caught(call());
      expect(error.outcomeUnknown).toBe(false);
      expect(server.requests).toHaveLength(0);
    });
  });

  describe("updatePullRequestBase", () => {
    const PULL_PATH = "/repos/acme/widgets/pulls/42";
    const retarget = (timeoutMilliseconds?: number) =>
      client(timeoutMilliseconds).updatePullRequestBase("acme", "widgets", 42, "feat-main");

    it("PATCHes the base with the GitHub headers and returns the PR", async () => {
      server.respond("PATCH", PULL_PATH, {
        body: pullRequestBody(42, {
          base: { ref: "feat-main" },
          mergeable: null,
          mergeable_state: "unknown",
        }),
      });

      expect(await retarget()).toEqual({
        ...pullRequestSummary(42),
        base: { ref: "feat-main" },
        mergeable: null,
        mergeableState: "unknown",
      });

      expect(server.requests).toHaveLength(1);
      const [request] = server.requests;
      expect(request?.method).toBe("PATCH");
      expect(request?.path).toBe(PULL_PATH);
      expect(JSON.parse(request?.body ?? "")).toEqual({ base: "feat-main" });
      expect(request?.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request?.headers.accept).toBe("application/vnd.github+json");
      expect(request?.headers["content-type"]).toBe("application/json");
      expect(request?.headers["x-github-api-version"]).toBe("2022-11-28");
      expect(request?.headers["if-none-match"]).toBeUndefined();
    });

    it.each([
      [
        { message: "Validation Failed", errors: [{ field: "base", code: "invalid" }] },
        "validation-failed",
      ],
      [{ message: "Cannot change the base branch of a closed pull request." }, "validation-failed"],
      [{ message: "A pull request already exists for acme:feat-b." }, "pull-request-exists"],
    ] as const)("maps a 422 %j to %s, without echoing it", async (body, kind) => {
      server.respond("PATCH", PULL_PATH, { status: 422, body });

      const error = await caught(retarget());

      expect(error.kind).toBe(kind);
      expect(error.status).toBe(422);
      expect(error.outcomeUnknown).toBe(false);
      expect(error.message).toMatch(/^PATCH \/repos\/acme\/widgets\/pulls\/42: /);
      expect(error.message).not.toContain("feat-");
    });

    it.each([
      [401, "bad-credentials"],
      [403, "forbidden"],
      [404, "not-found"],
      [405, "unexpected-response"],
    ] as const)("maps %i to %s", async (status, kind: GitHubApiErrorKind) => {
      server.respond("PATCH", PULL_PATH, { status, body: { message: `echo ${TOKEN}` } });

      const error = await caught(retarget());
      expect(error.kind).toBe(kind);
      expect(error.status).toBe(status);
      expect(error.outcomeUnknown).toBe(false);
    });

    it("maps a rate limit to rate-limited", async () => {
      server.respond("PATCH", PULL_PATH, {
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1767225600" },
      });

      const error = await caught(retarget());
      expect(error.kind).toBe("rate-limited");
      expect(error.outcomeUnknown).toBe(false);
    });

    it.each([500, 502, 503])(
      "sends the retarget once: %i is not retried and its outcome is unknown",
      async (status) => {
        server.respond("PATCH", PULL_PATH, { status });

        const error = await caught(retarget());
        expect(error.kind).toBe("server-error");
        expect(error.outcomeUnknown).toBe(true);
        expect(server.requests).toHaveLength(1);
      },
    );

    it("sends the retarget once: a timeout is not retried and its outcome is unknown", async () => {
      server.respond("PATCH", PULL_PATH, { body: pullRequestBody(42), delayMilliseconds: 500 });

      const error = await caught(retarget(50));

      expect(error.kind).toBe("network");
      expect(error.timedOut).toBe(true);
      expect(error.outcomeUnknown).toBe(true);
      expect(server.requests).toHaveLength(1);
    });

    it("flags a refused connection as outcome unknown", async () => {
      const refused = createGitHubClient({
        token: TOKEN,
        baseUrl: server.url,
        fetch: () => Promise.reject(new TypeError("fetch failed")),
      });

      const error = await caught(refused.updatePullRequestBase("acme", "widgets", 42, "main"));
      expect(error.kind).toBe("network");
      expect(error.outcomeUnknown).toBe(true);
    });

    it.each([301, 307, 308])("does not follow a %i redirect", async (status) => {
      server.respond("PATCH", PULL_PATH, {
        status,
        headers: { location: `${server.url}/repos/acme/renamed/pulls/42` },
      });
      server.respond("PATCH", "/repos/acme/renamed/pulls/42", { body: pullRequestBody(42) });

      const error = await caught(retarget());

      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(status);
      expect(error.outcomeUnknown).toBe(false);
      expect(server.requests.map(({ path }) => path)).toEqual([PULL_PATH]);
    });

    it("flags a 200 of the wrong shape as outcome unknown", async () => {
      server.respond("PATCH", PULL_PATH, { body: { number: "x" } });

      const error = await caught(retarget());
      expect(error.kind).toBe("unexpected-response");
      expect(error.status).toBe(200);
      expect(error.outcomeUnknown).toBe(true);
    });

    it.each([
      ["an invalid repository", () => client().updatePullRequestBase("acme", ".", 42, "main")],
      ["an invalid number", () => client().updatePullRequestBase("acme", "widgets", -1, "main")],
      ["an empty base", () => client().updatePullRequestBase("acme", "widgets", 42, " ")],
    ])("refuses %s before any request", async (_label, call) => {
      await caught(call());
      expect(server.requests).toHaveLength(0);
    });
  });

  describe("rate-limit info", () => {
    const RATE_HEADERS = { "x-ratelimit-remaining": "4999", "x-ratelimit-reset": "1767225600" };
    const resetAt = new Date("2026-01-01T00:00:00Z");

    it("starts empty and follows each response, including a 304 and errors", async () => {
      const api = client();
      expect(api.lastRateLimit).toBeUndefined();

      server.respond("GET", "/user", { body: { id: 1, login: "a" }, headers: RATE_HEADERS });
      await api.getAuthenticatedUser();
      expect(api.lastRateLimit).toEqual({ remaining: 4999, resetAt });

      server.respond("GET", "/repos/acme/widgets", {
        status: 304,
        headers: { ...RATE_HEADERS, "x-ratelimit-remaining": "4998" },
      });
      await api.getRepositorySettings("acme", "widgets", { etag: '"x"' });
      expect(api.lastRateLimit).toEqual({ remaining: 4998, resetAt });

      server.respond("GET", "/repos/acme/widgets", {
        status: 500,
        headers: { ...RATE_HEADERS, "x-ratelimit-remaining": "4997" },
      });
      await caught(api.getRepository("acme", "widgets"));
      expect(api.lastRateLimit).toEqual({ remaining: 4997, resetAt });
    });

    it("keeps the last value when a response has no usable headers", async () => {
      const api = client();
      server.respond("GET", "/user", { body: { id: 1, login: "a" }, headers: RATE_HEADERS });
      await api.getAuthenticatedUser();

      server.respond("GET", "/user", {
        body: { id: 1, login: "a" },
        headers: { "x-ratelimit-remaining": "many", "x-ratelimit-reset": "1767225600" },
      });
      await api.getAuthenticatedUser();
      server.respond("GET", "/user", {
        body: { id: 1, login: "a" },
        headers: { "x-ratelimit-remaining": "1", "x-ratelimit-reset": "9".repeat(400) },
      });
      await api.getAuthenticatedUser();

      expect(api.lastRateLimit).toEqual({ remaining: 4999, resetAt });
    });
  });
});
