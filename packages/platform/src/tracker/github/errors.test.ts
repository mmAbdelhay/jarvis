import { describe, expect, it } from "vitest";

import {
  errorFromFetchFailure,
  errorFromResponse,
  GitHubApiError,
  rateLimitFromHeaders,
} from "./errors.js";

describe("errorFromResponse", () => {
  it.each([
    [401, {}, "bad-credentials"],
    [403, {}, "forbidden"],
    [403, { "x-ratelimit-remaining": "12" }, "forbidden"],
    [403, { "x-ratelimit-remaining": "0" }, "rate-limited"],
    [403, { "retry-after": "30" }, "rate-limited"],
    [429, {}, "rate-limited"],
    [404, {}, "not-found"],
    [500, {}, "server-error"],
    [503, {}, "server-error"],
    [422, {}, "unexpected-response"],
  ] as const)("maps %i with %o to %s", (status, headers, kind) => {
    const error = errorFromResponse("GET /user", status, new Headers(headers));
    expect(error).toBeInstanceOf(GitHubApiError);
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(error.message).toMatch(/^GET \/user: /);
  });

  it('says "not found or no access" for 404, since GitHub hides private repositories', () => {
    expect(errorFromResponse("GET /repos/a/b", 404, new Headers()).message).toContain(
      "not found or no access",
    );
  });

  it("reads the reset time and retry-after of a rate limit", () => {
    const reset = errorFromResponse(
      "GET /user",
      403,
      new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1767225600" }),
    );
    expect(reset.resetAt).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect(reset.message).toContain("2026-01-01T00:00:00.000Z");

    const retry = errorFromResponse("GET /user", 429, new Headers({ "retry-after": "45" }));
    expect(retry.retryAfterSeconds).toBe(45);
    expect(retry.message).toContain("45 seconds");
  });

  it.each([
    ['{"message":"You have exceeded a secondary rate limit."}', "rate-limited"],
    ['{"message":"API RATE LIMIT exceeded"}', "rate-limited"],
    ['{"message":"Must have admin rights"}', "forbidden"],
    ['{"message":"rate limit', "forbidden"],
    ["rate limit", "forbidden"],
    ['{"error":"rate limit"}', "forbidden"],
  ] as const)("classifies a header-less 403 with body %s as %s", (body, kind) => {
    const error = errorFromResponse("GET /user", 403, new Headers(), body);
    expect(error.kind).toBe(kind);
    expect(error.message).not.toContain(body);
    expect(JSON.stringify(error)).not.toContain("exceeded");
  });

  it.each([
    [
      '{"message":"Validation Failed","errors":[{"message":"A pull request already exists for a:b."}]}',
      "pull-request-exists",
    ],
    ['{"message":"A pull request already exists for a:b."}', "pull-request-exists"],
    [
      '{"message":"Validation Failed","errors":[{"message":"No commits between dev and b"}]}',
      "no-commits",
    ],
    [
      '{"message":"Validation Failed","errors":[{"code":"invalid","field":"head"}]}',
      "unexpected-response",
    ],
    ['{"message":"Validation Failed","errors":"No commits between"}', "unexpected-response"],
    ["No commits between", "unexpected-response"],
  ] as const)("classifies a 422 with body %s as %s", (body, kind) => {
    const error = errorFromResponse("POST /repos/a/b/pulls", 422, new Headers(), body);
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(422);
    expect(error.message).not.toContain("a:b");
    expect(error.message).not.toContain("dev");
  });

  it("only reads the body for 403 and 422", () => {
    const body = '{"message":"rate limit"}';
    expect(errorFromResponse("GET /user", 404, new Headers(), body).kind).toBe("not-found");
  });

  it("flags a 403 carrying x-github-sso as needing SSO authorization", () => {
    const error = errorFromResponse(
      "GET /repos/a/b",
      403,
      new Headers({ "x-github-sso": "required; url=https://github.com/orgs/a/sso?x=1" }),
    );
    expect(error.kind).toBe("forbidden");
    expect(error.ssoRequired).toBe(true);
    expect(error.message).toContain("Authorize the token for SSO");
    expect(error.message).not.toContain("https://");
    expect(errorFromResponse("GET /user", 403, new Headers()).ssoRequired).toBe(false);
  });

  it("ignores malformed rate-limit headers", () => {
    const error = errorFromResponse(
      "GET /user",
      429,
      new Headers({ "retry-after": "soon", "x-ratelimit-reset": "-1" }),
    );
    expect(error.retryAfterSeconds).toBeUndefined();
    expect(error.resetAt).toBeUndefined();
  });

  describe.each([
    ["one past the last valid date", "8640000000001"],
    ["far too large", "99999999999999"],
    ["beyond a finite number", "9".repeat(400)],
  ])("with an x-ratelimit-reset %s", (_label, reset) => {
    it.each([
      [403, { "x-ratelimit-remaining": "0" }],
      [429, {}],
    ] as const)("stays rate-limited on %i, treating the reset as absent", (status, headers) => {
      const error = errorFromResponse(
        "GET /user",
        status,
        new Headers({ ...headers, "x-ratelimit-reset": reset }),
      );

      expect(error.kind).toBe("rate-limited");
      expect(error.resetAt).toBeUndefined();
      expect(error.message).toBe("GET /user: GitHub rate limit reached.");
    });

    it.each([
      [403, { "x-ratelimit-remaining": "0" }],
      [429, {}],
    ] as const)("keeps retry-after on %i, without an Invalid Date", (status, headers) => {
      const error = errorFromResponse(
        "GET /user",
        status,
        new Headers({ ...headers, "retry-after": "60", "x-ratelimit-reset": reset }),
      );

      expect(error.kind).toBe("rate-limited");
      expect(error.retryAfterSeconds).toBe(60);
      expect(error.resetAt).toBeUndefined();
      expect(error.message).toContain("60 seconds");
    });
  });

  describe.each([
    ["beyond a safe integer", "9007199254740992"],
    ["beyond a finite number", "9".repeat(400)],
  ])("with a retry-after %s", (_label, retryAfter) => {
    it.each([
      [403, {}],
      [403, { "x-ratelimit-remaining": "0" }],
      [429, {}],
    ] as const)("stays rate-limited on %i with %o, treating it as absent", (status, headers) => {
      const error = errorFromResponse(
        "GET /user",
        status,
        new Headers({ ...headers, "retry-after": retryAfter }),
      );

      expect(error.kind).toBe("rate-limited");
      expect(error.retryAfterSeconds).toBeUndefined();
      expect(error.message).toBe("GET /user: GitHub rate limit reached.");
    });

    it("falls back to the reset time", () => {
      const error = errorFromResponse(
        "GET /user",
        429,
        new Headers({ "retry-after": retryAfter, "x-ratelimit-reset": "1767225600" }),
      );

      expect(error.retryAfterSeconds).toBeUndefined();
      expect(error.resetAt).toEqual(new Date("2026-01-01T00:00:00Z"));
      expect(error.message).toContain("Resets at 2026-01-01T00:00:00.000Z");
    });
  });

  it("still reads the largest safe retry-after", () => {
    const error = errorFromResponse(
      "GET /user",
      429,
      new Headers({ "retry-after": String(Number.MAX_SAFE_INTEGER) }),
    );
    expect(error.retryAfterSeconds).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("still reads the last valid reset date", () => {
    const error = errorFromResponse(
      "GET /user",
      429,
      new Headers({ "x-ratelimit-reset": "8640000000000" }),
    );
    expect(error.resetAt).toEqual(new Date(8_640_000_000_000_000));
  });
});

describe("rateLimitFromHeaders", () => {
  it.each(["8640000000001", "9".repeat(400)])("treats a reset of %s as absent", (reset) => {
    const headers = new Headers({ "x-ratelimit-remaining": "1", "x-ratelimit-reset": reset });
    expect(rateLimitFromHeaders(headers)).toBeUndefined();
  });

  it("treats an unsafe remaining count as absent", () => {
    const headers = new Headers({
      "x-ratelimit-remaining": "9".repeat(400),
      "x-ratelimit-reset": "1767225600",
    });
    expect(rateLimitFromHeaders(headers)).toBeUndefined();
  });
});

describe("errorFromFetchFailure", () => {
  it("flags timeouts", () => {
    const error = errorFromFetchFailure(
      "GET /user",
      new DOMException("The operation was aborted due to timeout", "TimeoutError"),
    );
    expect(error.kind).toBe("network");
    expect(error.timedOut).toBe(true);
  });

  it("keeps the error code but drops the message, which can quote header values", () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const error = errorFromFetchFailure(
      "GET /user",
      new TypeError("Bearer secret-token is invalid", { cause }),
    );
    expect(error.kind).toBe("network");
    expect(error.timedOut).toBe(false);
    expect(error.message).toBe("GET /user: could not reach GitHub (ECONNREFUSED).");
  });
});
