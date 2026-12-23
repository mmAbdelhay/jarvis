import { readFileSync } from "node:fs";
import { GhRateLimitError } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import {
  PR_SEARCH_FIRST,
  PR_SEARCH_QUERY,
  parsePrSearch,
  parseReviewThreads,
  prSearchArgs,
  reviewThreadsArgs,
} from "./gh-pr-query.js";

const fixture = (): string =>
  readFileSync(new URL("./__fixtures__/gh-pr-search.json", import.meta.url), "utf8");

describe("gh PR search", () => {
  it("builds raw-string variables, never -F", () => {
    const args = prSearchArgs("mm/jarvis", "mmAbdelhay");
    expect(args.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(args.filter((a) => a === "-F")).toEqual([]);
    expect(args).toContain("mine=repo:mm/jarvis is:pr is:open author:mmAbdelhay");
    expect(args).toContain("requested=repo:mm/jarvis is:pr is:open review-requested:mmAbdelhay");
    expect(args).toContain(`query=${PR_SEARCH_QUERY}`);
  });

  it("asks for the first 100 of each role and the quota", () => {
    expect(PR_SEARCH_FIRST).toBe(100);
    expect(PR_SEARCH_QUERY).toMatch(/mine: search\(query: \$mine, type: ISSUE, first: 100\)/);
    expect(PR_SEARCH_QUERY).toMatch(/requested: search\(query: \$requested/);
    expect(PR_SEARCH_QUERY).toContain("rateLimit { cost remaining limit resetAt }");
  });

  it("refuses a repository or login that could change the query", () => {
    expect(() => prSearchArgs("mm/jarvis is:private", "me")).toThrow("Invalid repository");
    expect(() => prSearchArgs("mm/jarvis", "me author:x")).toThrow("Invalid login");
    expect(() => prSearchArgs("mm/jarvis", "")).toThrow("Invalid login");
  });

  it("parses the fixture, mine wins duplicates, flags truncation", () => {
    const r = parsePrSearch(fixture(), "mm/jarvis", "mmAbdelhay");
    expect(r.prs.map((p) => [p.number, p.role])).toEqual([
      [18, "mine"],
      [21, "review-requested"],
    ]);
    expect(r.prs[1]).toMatchObject({
      repo: "mm/jarvis",
      isDraft: true,
      author: "gaber",
    });
    expect(r.truncated).toBe(false);
    expect(r.remaining! / r.limit!).toBeCloseTo(0.98);
    expect(r.cost).toBe(1);
    expect(r.resetAt).toBe(Date.parse("2026-12-23T10:00:00Z"));
  });

  it("is truncated when a role has more than one page", () => {
    const answer = JSON.parse(fixture()) as {
      data: { requested: { issueCount: number } };
    };
    answer.data.requested.issueCount = 101;
    expect(parsePrSearch(JSON.stringify(answer), "mm/jarvis", "me").truncated).toBe(true);
  });

  it("RATE_LIMITED is a GhRateLimitError at resetAt", () => {
    const stdout = JSON.stringify({
      errors: [{ type: "RATE_LIMITED" }],
      data: { rateLimit: { resetAt: "2026-12-23T10:00:00Z" } },
    });
    try {
      parsePrSearch(stdout, "a/b", "me");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(GhRateLimitError);
      expect((error as GhRateLimitError).retryAt).toBe(Date.parse("2026-12-23T10:00:00Z"));
    }
  });

  it("any other GraphQL error is an error, not an empty list", () => {
    expect(() =>
      parsePrSearch(JSON.stringify({ errors: [{ message: "boom" }] }), "a/b", "me"),
    ).toThrow("boom");
  });
});

describe("review threads", () => {
  it("parses review threads", () => {
    expect(
      parseReviewThreads(
        JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  nodes: [
                    {
                      id: "PRRT_1",
                      isResolved: true,
                      isOutdated: false,
                      path: "a.ts",
                      comments: { nodes: [{ databaseId: 100 }] },
                    },
                  ],
                },
              },
            },
          },
        }),
      ),
    ).toEqual([
      { id: "PRRT_1", resolved: true, outdated: false, path: "a.ts", rootCommentId: "100" },
    ]);
  });

  it("skips malformed nodes and throws on a GraphQL error", () => {
    const bad = {
      data: {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                null,
                { id: "x y", isResolved: true, comments: { nodes: [{ databaseId: 1 }] } },
              ],
            },
          },
        },
      },
    };
    expect(parseReviewThreads(JSON.stringify(bad))).toEqual([]);
    expect(() => parseReviewThreads(JSON.stringify({ errors: [{ message: "boom" }] }))).toThrow(
      "boom",
    );
  });

  it("interpolates only the validated number; strings go through -f", () => {
    const args = reviewThreadsArgs("mm/jarvis", 18);
    expect(args).not.toContain("-F");
    expect(args).toEqual(expect.arrayContaining(["owner=mm", "name=jarvis"]));
    expect(args.find((a) => a.startsWith("query="))).toContain("pullRequest(number: 18)");
    expect(() => reviewThreadsArgs("mm/jarvis", 1.5)).toThrow("Invalid PR number");
    expect(() => reviewThreadsArgs("mm jarvis", 1)).toThrow("Invalid repository");
  });
});
