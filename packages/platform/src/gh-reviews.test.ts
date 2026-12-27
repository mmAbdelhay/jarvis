import { GhAuthError, GhRateLimitError, type PullRequest } from "@jarvis/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGhPrState, createGhReviews } from "./gh-reviews.js";
import type { GhRunner } from "./git.js";

const pr: PullRequest = {
  repo: "owner/project",
  number: 42,
  title: "Fix it",
  headRef: "fix",
  author: "alice",
  url: "https://github.com/owner/project/pull/42",
  isDraft: true,
  role: "mine",
};
const raw = {
  id: 123,
  user: { login: "reviewer", type: "Bot" },
  body: "Please fix this",
  created_at: "2026-10-18T10:00:00Z",
  submitted_at: "2026-10-18T11:00:00Z",
  path: "src/main.ts",
  line: 7,
  diff_hunk: "@@ -1 +1 @@",
  in_reply_to_id: 99,
};
function response(status: number, body: unknown = [], headers = "") {
  return {
    code: status >= 400 ? 1 : 0,
    stdout: `HTTP/2.0 ${status}\r\n${headers}\r\n\r\n${JSON.stringify(body)}`,
    stderr: "",
  };
}
function client(gh: GhRunner) {
  return createGhReviews({ gh, stdinGh: async () => response(201, raw) });
}

afterEach(() => vi.restoreAllMocks());

describe("createGhReviews", () => {
  it("reports missing gh separately from logged-out auth", async () => {
    expect(
      await client(async () => {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      }).status(),
    ).toEqual({ kind: "no-gh" });
    expect(
      await client(async () => ({
        code: 1,
        stdout: "",
        stderr: "HTTP 401: Bad credentials",
      })).status(),
    ).toEqual({ kind: "logged-out" });
  });

  it.each([
    [{ code: 1, stderr: "HTTP 401: Bad credentials" }, { kind: "logged-out" }],
    [
      {
        code: 1,
        stderr: "error connecting to api.github.com: dial tcp: lookup api.github.com: no such host",
      },
      { kind: "unreachable", reason: "network" },
    ],
    [
      { code: 1, stderr: "HTTP 403: API rate limit exceeded" },
      { kind: "unreachable", reason: "rate-limited" },
    ],
    [
      { code: 1, stderr: "HTTP 502: Bad Gateway" },
      { kind: "unreachable", reason: "network" },
    ],
    [
      { code: 1, stderr: "something odd" },
      { kind: "unreachable", reason: "api" },
    ],
    [
      { code: 0, stderr: "", stdout: "not json" },
      { kind: "unreachable", reason: "api" },
    ],
  ])("status classifies %o", async (result, expected) => {
    const gh = vi.fn<GhRunner>(async () => ({ stdout: "", ...result }));
    expect(await createGhReviews({ gh, stdinGh: vi.fn() }).status()).toEqual(expected);
    expect(gh).toHaveBeenCalledTimes(1);
    expect(gh.mock.calls[0]?.[0]).toEqual(["api", "user"]);
  });

  it("status is unreachable/network when gh itself times out", async () => {
    const gh = vi.fn<GhRunner>(async () => {
      throw new Error("gh timed out after 30000ms");
    });
    expect(await createGhReviews({ gh, stdinGh: vi.fn() }).status()).toEqual({
      kind: "unreachable",
      reason: "network",
    });
  });

  it("status is ok with one call and no gh auth status", async () => {
    const gh = vi.fn<GhRunner>(async () => ({ code: 0, stdout: '{"login":"mm"}', stderr: "" }));
    expect(await createGhReviews({ gh, stdinGh: vi.fn() }).status()).toEqual({
      kind: "ok",
      login: "mm",
    });
    expect(gh).toHaveBeenCalledTimes(1);
  });

  it("a rate-limited gh pr list throws GhRateLimitError", async () => {
    const gh = vi.fn<GhRunner>(async () => ({
      code: 1,
      stdout: "",
      stderr: "GraphQL: API rate limit exceeded for user ID 1",
    }));
    await expect(
      createGhReviews({ gh, stdinGh: vi.fn() }).listPrs("o/r", "me"),
    ).rejects.toBeInstanceOf(GhRateLimitError);
  });

  it("reads the authenticated login and repository in its cwd", async () => {
    const gh = vi.fn<GhRunner>(async (args) => ({
      code: 0,
      stdout:
        args[0] === "auth"
          ? ""
          : args[1] === "user"
            ? '{"login":"alice"}'
            : '{"nameWithOwner":"owner/project"}',
      stderr: "",
    }));
    const api = client(gh);
    expect(await api.status()).toEqual({ kind: "ok", login: "alice" });
    expect(await api.repoOf("/project")).toBe("owner/project");
    expect(gh).toHaveBeenLastCalledWith(["repo", "view", "--json", "nameWithOwner"], "/project");
    expect(
      await client(async () => ({ code: 1, stdout: "", stderr: "no repo" })).repoOf("/other"),
    ).toBeUndefined();
  });

  const listing = (cost = 1) =>
    JSON.stringify({
      data: {
        mine: {
          issueCount: 1,
          nodes: [
            {
              number: 42,
              title: "Fix it",
              headRefName: "fix",
              author: { login: "alice" },
              url: pr.url,
              isDraft: true,
            },
          ],
        },
        requested: { issueCount: 0, nodes: [] },
        rateLimit: { cost, remaining: 450, limit: 5000, resetAt: "2026-12-23T10:00:00Z" },
      },
    });

  it("listPrs is one spawn per repo and refuses a bad login", async () => {
    const gh = vi.fn<GhRunner>(async () => ({ code: 0, stdout: listing(), stderr: "" }));
    const reviews = client(gh);
    const listed = await reviews.listPrs(pr.repo, "alice");
    expect(gh).toHaveBeenCalledTimes(1);
    expect(gh.mock.calls[0]?.[0].slice(0, 2)).toEqual(["api", "graphql"]);
    expect(listed.prs).toEqual([pr]);
    expect(listed.truncated).toBe(false);
    expect(listed.remainingRatio).toBeCloseTo(0.09);
    await expect(reviews.listPrs(pr.repo, "bad login")).rejects.toThrow("Invalid login");
    await expect(reviews.listPrs("a/b c", "alice")).rejects.toThrow("Invalid repository");
    expect(gh).toHaveBeenCalledTimes(1);
  });

  it("logs a graphql cost above 10 once per repo per hour", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const gh = vi.fn<GhRunner>(async () => ({ code: 0, stdout: listing(12), stderr: "" }));
    const reviews = client(gh);
    await reviews.listPrs(pr.repo, "alice");
    await reviews.listPrs(pr.repo, "alice");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(`reviews: graphql cost 12 for ${pr.repo}`);
    log.mockClear();
    await client(async () => ({ code: 0, stdout: listing(3), stderr: "" })).listPrs(pr.repo, "al");
    expect(log).not.toHaveBeenCalled();
  });

  it("a 401 is a GhAuthError", async () => {
    const gh = vi.fn<GhRunner>(async () => ({
      code: 1,
      stdout: "",
      stderr: "gh: Bad credentials (HTTP 401)",
    }));
    await expect(client(gh).listPrs(pr.repo, "alice")).rejects.toBeInstanceOf(GhAuthError);
  });

  it("a signed-out gh (gh auth login in stderr) is a GhAuthError", async () => {
    const gh = vi.fn<GhRunner>(async () => ({
      code: 4,
      stdout: "",
      stderr: "To get started with GitHub CLI, please run:  gh auth login",
    }));
    await expect(client(gh).listPrs(pr.repo, "alice")).rejects.toBeInstanceOf(GhAuthError);
  });

  it("the stderr rate-limit path uses the answer's resetAt when it has one", async () => {
    const gh = vi.fn<GhRunner>(async () => ({
      code: 1,
      stdout: listing(),
      stderr: "API rate limit exceeded",
    }));
    const error = await client(gh)
      .listPrs(pr.repo, "alice")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GhRateLimitError);
    expect((error as GhRateLimitError).retryAt).toBe(Date.parse("2026-12-23T10:00:00Z"));
  });

  it("a RATE_LIMITED answer on a failed exit is a GhRateLimitError", async () => {
    const gh = vi.fn<GhRunner>(async () => ({
      code: 1,
      stdout: JSON.stringify({ errors: [{ type: "RATE_LIMITED" }] }),
      stderr: "",
    }));
    await expect(client(gh).listPrs(pr.repo, "alice")).rejects.toBeInstanceOf(GhRateLimitError);
  });

  it("returns unchanged only when every endpoint returns 304", async () => {
    expect(await client(async () => response(304)).listComments(pr, { etag: '"old"' })).toEqual({
      kind: "unchanged",
    });
  });

  it("uses Retry-After seconds for a 403", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100_000);
    expect(
      await client(async () => response(403, {}, "Retry-After: 60")).listComments(pr, {}),
    ).toEqual({ kind: "rate-limited", retryAt: 160_000 });
  });

  it("uses the rate reset when throttled without Retry-After", async () => {
    expect(
      await client(async () =>
        response(429, {}, "X-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: 200"),
      ).listComments(pr, {}),
    ).toEqual({ kind: "rate-limited", retryAt: 200_000 });
  });

  it("surfaces permission 403 responses with remaining quota", async () => {
    await expect(
      client(async () =>
        response(403, { message: "Resource not accessible" }, "X-RateLimit-Remaining: 100"),
      ).listComments(pr, {}),
    ).rejects.toThrow("gh API HTTP 403");
  });

  it("treats a 403 with exhausted quota as rate-limited", async () => {
    expect(
      await client(async () =>
        response(403, {}, "X-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: 200"),
      ).listComments(pr, {}),
    ).toEqual({ kind: "rate-limited", retryAt: 200_000 });
  });

  it("recognizes rate limit text case-insensitively in a 403 body", async () => {
    vi.spyOn(Date, "now").mockReturnValue(100_000);
    expect(
      await client(async () =>
        response(403, { message: "Secondary RATE LIMIT exceeded" }),
      ).listComments(pr, {}),
    ).toEqual({ kind: "rate-limited", retryAt: 160_000 });
  });

  it("ignores malformed JSON cursors and fetches without validators", async () => {
    const gh = vi.fn<GhRunner>(async () => response(200));
    expect(await client(gh).listComments(pr, { etag: "{invalid" })).toMatchObject({
      kind: "ok",
      comments: [],
    });
    expect(gh).toHaveBeenCalledTimes(3);
    for (const [args] of gh.mock.calls) expect(args).not.toContain("-H");
  });

  it.each(["1/../../user/repos", "-1", "1.5", "", "1?x=2", "1\n"])(
    "rejects invalid comment ID %j without running gh",
    async (commentId) => {
      const gh = vi.fn<GhRunner>();
      const stdinGh = vi.fn<GhRunner>();
      const api = createGhReviews({ gh, stdinGh });
      await expect(async () => api.replyToReviewComment(pr, commentId, "body")).rejects.toThrow(
        "Invalid comment ID",
      );
      expect(gh).not.toHaveBeenCalled();
      expect(stdinGh).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...pr, repo: "owner/project/../../user/repos" },
    { ...pr, repo: "owner" },
    { ...pr, repo: "owner/project?x=2" },
    { ...pr, repo: "owner/project\n" },
    { ...pr, number: -1 },
    { ...pr, number: 1.5 },
    { ...pr, number: NaN },
    { ...pr, number: "1/../../user/repos" as unknown as number },
  ])("rejects invalid PR path inputs %j before reads or writes", async (invalidPr) => {
    const gh = vi.fn<GhRunner>();
    const stdinGh = vi.fn<GhRunner>();
    const api = createGhReviews({ gh, stdinGh });
    await expect(api.listComments(invalidPr, {})).rejects.toThrow("Invalid");
    await expect(async () => api.postComment(invalidPr, "body")).rejects.toThrow("Invalid");
    await expect(async () => api.replyToReviewComment(invalidPr, "99", "body")).rejects.toThrow(
      "Invalid",
    );
    expect(gh).not.toHaveBeenCalled();
    expect(stdinGh).not.toHaveBeenCalled();
  });

  it("maps author_association", async () => {
    const gh = vi.fn<GhRunner>(async () =>
      response(200, [{ ...raw, author_association: "CONTRIBUTOR" }]),
    );
    const result = await client(gh).listComments(pr, {});
    expect(result.kind === "ok" && result.comments[0]?.association).toBe("CONTRIBUTOR");
  });

  it("maps all comment kinds, drops empty reviews and reports remaining ratio", async () => {
    const gh = vi.fn<GhRunner>(async (args) =>
      response(
        200,
        args[2]?.includes("/reviews") ? [raw, { ...raw, body: "  " }] : [raw],
        'ETag: W/"fresh"\r\nX-RateLimit-Remaining: 50\r\nX-RateLimit-Limit: 5000',
      ),
    );
    const result = await client(gh).listComments(pr, { since: 1000 });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.remainingRatio).toBe(0.01);
    expect(result.etag).toBeDefined();
    expect(result.comments).toEqual([
      {
        id: "123",
        kind: "issue",
        author: "reviewer",
        isBot: true,
        body: raw.body,
        createdAt: 1792317600000,
      },
      {
        id: "123",
        kind: "review-inline",
        author: "reviewer",
        isBot: true,
        body: raw.body,
        createdAt: 1792317600000,
        path: raw.path,
        line: 7,
        diffHunk: raw.diff_hunk,
        inReplyTo: "99",
      },
      {
        id: "123",
        kind: "review-body",
        author: "reviewer",
        isBot: true,
        body: raw.body,
        createdAt: 1792321200000,
      },
    ]);
    const conditional = vi.fn<GhRunner>(async (args) =>
      args[2]?.includes("/reviews") ? response(200, [raw]) : response(304),
    );
    const next = await client(conditional).listComments(pr, { since: 1000, etag: result.etag });
    expect(next.kind === "ok" && next.comments.map((c) => c.kind)).toEqual(["review-body"]);
    expect(
      conditional.mock.calls.every(([args]) => args.includes('If-None-Match: W/"fresh"')),
    ).toBe(true);
  });

  it("follows comment pagination", async () => {
    const gh = vi.fn<GhRunner>(async (args) =>
      args[2]?.includes("page=2")
        ? response(200, [{ ...raw, id: 124 }])
        : args[2]?.includes("/issues/")
          ? response(
              200,
              [raw],
              'Link: <https://api.github.com/repos/owner/project/issues/42/comments?per_page=100&page=2>; rel="next"',
            )
          : response(200),
    );
    const result = await client(gh).listComments(pr, {});
    expect(result.kind === "ok" && result.comments.map((c) => c.id)).toEqual(["123", "124"]);
  });

  it.each([
    "https://evil.example.com/repos/owner/project/issues/42/comments?page=2",
    "http://api.github.com/repos/owner/project/issues/42/comments?page=2",
    "https://api.github.com.evil.example/repos/owner/project/issues/42/comments?page=2",
    "user/repos?page=2",
  ])("stops paging at a next link %j that is not api.github.com or repos/", async (next) => {
    const gh = vi.fn<GhRunner>(async (args) =>
      args[2]?.includes("/issues/") && !args[2]?.includes("page=2")
        ? response(200, [raw], `Link: <${next}>; rel="next"`)
        : response(200),
    );
    const result = await client(gh).listComments(pr, {});
    expect(result.kind === "ok" && result.comments.map((c) => c.id)).toEqual(["123"]);
    expect(gh.mock.calls.some(([args]) => args[2]?.includes("page=2"))).toBe(false);
  });

  it("follows a relative repos/ next link", async () => {
    const gh = vi.fn<GhRunner>(async (args) =>
      args[2]?.includes("page=2")
        ? response(200, [{ ...raw, id: 124 }])
        : args[2]?.includes("/issues/")
          ? response(
              200,
              [raw],
              'Link: <repos/owner/project/issues/42/comments?page=2>; rel="next"',
            )
          : response(200),
    );
    const result = await client(gh).listComments(pr, {});
    expect(result.kind === "ok" && result.comments.map((c) => c.id)).toEqual(["123", "124"]);
  });

  it("skips comments without a finite timestamp, such as a pending review", async () => {
    const pending = { ...raw, id: 200, body: "draft thoughts", submitted_at: undefined };
    const noCreated = { ...raw, id: 201, created_at: undefined };
    const gh = vi.fn<GhRunner>(async (args) =>
      response(200, args[2]?.includes("/reviews") ? [pending, raw] : [noCreated, raw]),
    );
    const result = await client(gh).listComments(pr, {});
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.comments.map((c) => `${c.kind}:${c.id}`)).toEqual([
      "issue:123",
      "review-inline:123",
      "review-body:123",
    ]);
    expect(result.comments.every((c) => Number.isFinite(c.createdAt))).toBe(true);
  });

  it("keeps post and reply bodies exclusively in stdin JSON", async () => {
    const stdinGh = vi.fn(async () => ({ code: 0, stdout: JSON.stringify(raw), stderr: "" }));
    const api = createGhReviews({ gh: async () => response(200), stdinGh });
    const body = 'secret `$(shell)`\n"quoted"';
    expect((await api.postComment(pr, body)).kind).toBe("issue");
    expect((await api.replyToReviewComment(pr, "99", body)).kind).toBe("review-inline");
    for (const call of stdinGh.mock.calls as unknown as [string[], string, string][]) {
      expect(call[0]).toEqual(expect.arrayContaining(["--input", "-"]));
      expect(call[0].join(" ")).not.toContain(body);
      expect(JSON.parse(call[2])).toEqual({ body });
    }
  });

  it("surfaces API failures instead of treating them as empty comments", async () => {
    await expect(
      client(async () => response(500, { message: "failure" })).listComments(pr, {}),
    ).rejects.toThrow("500");
  });
});

describe("createGhPrState", () => {
  const ref = { repo: "acme/api", number: 412 };
  const view = {
    state: "OPEN",
    isDraft: false,
    title: "Fix sync",
    author: { login: "gaber" },
    headRefName: "fix/sync",
    headRefOid: "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
    isCrossRepository: false,
    headRepositoryOwner: { login: "acme" },
    headRepository: { name: "api" },
    reviewDecision: "CHANGES_REQUESTED",
    reviews: [
      { author: { login: "me" }, state: "CHANGES_REQUESTED", submittedAt: "2026-12-10T09:40:00Z" },
      { author: { login: "x" }, state: "WEIRD", submittedAt: "2026-12-10T09:41:00Z" },
    ],
    reviewRequests: [{ login: "me" }, { name: "team" }],
    commits: [{ committedDate: "2026-12-10T08:00:00Z" }, { committedDate: "nope" }],
    mergedAt: null,
    closedAt: null,
  };

  it("asks gh pr view for the repo and number, and reads the snapshot", async () => {
    const calls: string[][] = [];
    const port = createGhPrState({
      gh: async (args) => {
        calls.push(args);
        return { code: 0, stdout: JSON.stringify(view), stderr: "" };
      },
    });
    const r = await port.prState(ref);
    expect(calls[0]?.slice(0, 5)).toEqual(["pr", "view", "412", "--repo", "acme/api"]);
    expect(calls[0]?.at(-1)).toContain("headRefName");
    expect(r).toEqual({
      kind: "ok",
      snapshot: {
        state: "OPEN",
        isDraft: false,
        title: "Fix sync",
        author: "gaber",
        headRefName: "fix/sync",
        headRefOid: "abcdef0123456789abcdef0123456789abcdef01",
        isCrossRepository: false,
        headRepoOwner: "acme",
        headRepoName: "api",
        reviewDecision: "CHANGES_REQUESTED",
        reviews: [
          { author: "me", state: "CHANGES_REQUESTED", at: Date.parse("2026-12-10T09:40:00Z") },
        ],
        reviewRequests: ["me"],
        commits: [{ at: Date.parse("2026-12-10T08:00:00Z") }],
      },
    });
  });

  const cancelled = {
    name: "test",
    workflowName: "CI",
    status: "COMPLETED",
    conclusion: "CANCELLED",
    startedAt: "2026-12-10T09:00:00Z",
  };
  it.each([
    [[{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }], "passing"],
    [[{ status: "IN_PROGRESS", conclusion: "" }, { state: "SUCCESS" }], "running"],
    [[{ status: "IN_PROGRESS" }, { state: "FAILURE" }], "failing"],
    [[], undefined],
    [
      [cancelled, { ...cancelled, conclusion: "SUCCESS", startedAt: "2026-12-10T09:01:00Z" }],
      "passing",
    ],
    [[cancelled, { ...cancelled, name: "lint", conclusion: "SUCCESS" }], "failing"],
    [[cancelled], "failing"],
  ])("sums up the checks %j", async (statusCheckRollup, checks) => {
    const port = createGhPrState({
      gh: async () => ({
        code: 0,
        stdout: JSON.stringify({ ...view, statusCheckRollup }),
        stderr: "",
      }),
    });
    const r = await port.prState(ref);
    expect(r.kind === "ok" && r.snapshot.checks).toBe(checks);
  });

  it("reads a merged PR", async () => {
    const port = createGhPrState({
      gh: async () => ({
        code: 0,
        stdout: JSON.stringify({ ...view, state: "MERGED", mergedAt: "2026-12-10T12:00:00Z" }),
        stderr: "",
      }),
    });
    const r = await port.prState(ref);
    expect(r.kind === "ok" && r.snapshot).toMatchObject({
      state: "MERGED",
      mergedAt: Date.parse("2026-12-10T12:00:00Z"),
    });
  });

  it("says unavailable without gh or access, rate-limited on a limit", async () => {
    const enoent = createGhPrState({
      gh: async () => {
        throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
      },
    });
    expect(await enoent.prState(ref)).toEqual({ kind: "unavailable" });
    const denied = createGhPrState({
      gh: async () => ({ code: 1, stdout: "", stderr: "Could not resolve to a Repository" }),
    });
    expect(await denied.prState(ref)).toEqual({ kind: "unavailable" });
    const limited = createGhPrState({
      gh: async () => ({ code: 1, stdout: "", stderr: "API rate limit exceeded" }),
    });
    expect(await limited.prState(ref)).toEqual({ kind: "rate-limited" });
    const junk = createGhPrState({ gh: async () => ({ code: 0, stdout: "not json", stderr: "" }) });
    expect(await junk.prState(ref)).toEqual({ kind: "unavailable" });
  });

  it("refuses an unsafe repository before running gh", async () => {
    const gh = vi.fn();
    const port = createGhPrState({ gh });
    await expect(port.prState({ repo: "--evil/x", number: 1 })).rejects.toThrow("Invalid");
    await expect(port.submitReview({ repo: "a/b", number: 0 }, "approve", "x")).rejects.toThrow();
    expect(gh).not.toHaveBeenCalled();
  });

  it("submits a review with the right flag", async () => {
    const calls: string[][] = [];
    const port = createGhPrState({
      gh: async (args) => {
        calls.push(args);
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    expect(await port.submitReview(ref, "approve", "ok")).toEqual({ ok: true });
    expect(await port.submitReview(ref, "request-changes", "fix")).toEqual({ ok: true });
    expect(calls[0]).toContain("--approve");
    expect(calls[1]).toContain("--request-changes");
    const bad = createGhPrState({ gh: async () => ({ code: 1, stdout: "", stderr: "denied" }) });
    expect(await bad.submitReview(ref, "approve", "x")).toEqual({ ok: false, error: "denied" });
  });

  it("submitReview sends the body on stdin, never argv", async () => {
    const stdinGh = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
    const api = createGhReviews({ gh: async () => response(200), stdinGh });
    await api.submitReview(pr, "request-changes", "please fix\n--admin");
    expect(stdinGh).toHaveBeenCalledWith(
      ["pr", "review", "42", "--repo", "owner/project", "--request-changes", "--body-file", "-"],
      expect.any(String),
      "please fix\n--admin",
    );
    await api.submitReview(pr, "approve", "");
    expect((stdinGh.mock.calls[1] as unknown as [string[]])[0]).toContain("--approve");
  });

  it("submitReview throws gh's stderr and refuses a bad PR", async () => {
    const stdinGh = vi.fn(async () => ({ code: 1, stdout: "", stderr: "not allowed" }));
    const api = createGhReviews({ gh: async () => response(200), stdinGh });
    await expect(api.submitReview(pr, "approve", "")).rejects.toThrow("not allowed");
    await expect(api.submitReview({ ...pr, repo: "a b/c" }, "approve", "")).rejects.toThrow(
      "Invalid",
    );
  });

  it("resolveThread refuses a bad node id", async () => {
    const gh = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    const api = createGhReviews({ gh, stdinGh: async () => response(201, raw) });
    await expect(api.resolveThread(pr, "x y", true)).rejects.toThrow("Invalid thread ID");
    expect(gh).not.toHaveBeenCalled();
  });

  it("resolveThread passes the id as a -f variable, never -F or query text", async () => {
    const gh = vi.fn(async () => ({
      code: 0,
      stdout: JSON.stringify({ data: { x: 1 } }),
      stderr: "",
    }));
    const api = createGhReviews({ gh, stdinGh: async () => response(201, raw) });
    await api.resolveThread(pr, "PRRT_abc=", false);
    const args = (gh.mock.calls[0] as unknown as [string[]])[0];
    expect(args).toContain("id=PRRT_abc=");
    expect(args).not.toContain("-F");
    expect(args.find((a) => a.startsWith("query="))).toContain("unresolveReviewThread");
    expect(args.find((a) => a.startsWith("query="))).not.toContain("PRRT_abc");
  });

  it("resolveThread turns a non-JSON answer into a plain error", async () => {
    const gh = vi.fn(async () => ({ code: 0, stdout: "<html>", stderr: "" }));
    const api = createGhReviews({ gh, stdinGh: async () => response(201, raw) });
    await expect(api.resolveThread(pr, "PRRT_1", true)).rejects.toThrow("unreadable");
  });

  it("reviewThreads reads the threads of one PR", async () => {
    const stdout = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                {
                  id: "PRRT_1",
                  isResolved: false,
                  isOutdated: true,
                  path: "a.ts",
                  comments: { nodes: [{ databaseId: 100 }] },
                },
              ],
            },
          },
        },
      },
    });
    const gh = vi.fn(async () => ({ code: 0, stdout, stderr: "" }));
    const api = createGhReviews({ gh, stdinGh: async () => response(201, raw) });
    expect(await api.reviewThreads(pr)).toEqual([
      { id: "PRRT_1", resolved: false, outdated: true, path: "a.ts", rootCommentId: "100" },
    ]);
    const args = (gh.mock.calls[0] as unknown as [string[]])[0];
    expect(args).toEqual(expect.arrayContaining(["owner=owner", "name=project"]));
    expect(args.find((a) => a.startsWith("query="))).toContain("pullRequest(number: 42)");
  });
});
