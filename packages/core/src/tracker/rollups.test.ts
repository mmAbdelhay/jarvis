import { describe, expect, it } from "vitest";

import type { GitHubCheckRun, GitHubPullRequestReview } from "./github-types.js";
import {
  extractPullRequestLinks,
  guessMergeMethod,
  rollUpChecks,
  rollUpReviews,
} from "./rollups.js";

const run = (status: string, conclusion: string | null = null): GitHubCheckRun => ({
  name: "ci",
  status,
  conclusion,
});
const completed = (conclusion: string) => run("completed", conclusion);

describe("rollUpChecks", () => {
  it("is none with no check runs and no statuses", () => {
    expect(rollUpChecks([], undefined)).toBe("none");
  });

  it("reads an empty combined status as none, even though GitHub says pending", () => {
    expect(rollUpChecks([], { state: "pending", statuses: [] })).toBe("none");
    expect(rollUpChecks([completed("success")], { state: "pending", statuses: [] })).toBe(
      "passing",
    );
  });

  it.each([
    ["success", "passing"],
    ["neutral", "passing"],
    ["skipped", "passing"],
    ["failure", "failing"],
    ["timed_out", "failing"],
    ["cancelled", "failing"],
    ["action_required", "failing"],
    ["startup_failure", "failing"],
    ["stale", "pending"],
    ["something_new", "pending"],
  ])("treats a run concluded %s as %s", (conclusion, expected) => {
    expect(rollUpChecks([completed(conclusion)], undefined)).toBe(expected);
  });

  it.each(["queued", "in_progress", "waiting", "requested", "pending"])(
    "treats a %s run as pending",
    (status) => {
      expect(rollUpChecks([run(status)], undefined)).toBe("pending");
    },
  );

  it("treats a completed run with no conclusion as pending", () => {
    expect(rollUpChecks([run("completed")], undefined)).toBe("pending");
  });

  it("orders failing over pending over passing, across both sources", () => {
    const passing = completed("success");
    const pending = run("in_progress");
    const failing = completed("failure");
    expect(rollUpChecks([passing, pending], undefined)).toBe("pending");
    expect(rollUpChecks([passing, pending, failing], undefined)).toBe("failing");
    expect(
      rollUpChecks([passing], { state: "pending", statuses: [{ context: "a", state: "pending" }] }),
    ).toBe("pending");
    expect(
      rollUpChecks([pending], { state: "failure", statuses: [{ context: "a", state: "error" }] }),
    ).toBe("failing");
    expect(
      rollUpChecks([], { state: "success", statuses: [{ context: "a", state: "success" }] }),
    ).toBe("passing");
  });

  it("trusts the combined state for statuses beyond the page it didn't list", () => {
    expect(
      rollUpChecks([], { state: "failure", statuses: [{ context: "a", state: "success" }] }),
    ).toBe("failing");
  });
});

describe("rollUpReviews", () => {
  const review = (
    userLogin: string | null,
    state: string,
    submittedAt: string | null = "2026-01-01T00:00:00Z",
  ): GitHubPullRequestReview => ({ userLogin, state, submittedAt });

  it("is pending with no reviews", () => {
    expect(rollUpReviews([])).toBe("pending");
  });

  it("uses the latest verdict per reviewer", () => {
    expect(
      rollUpReviews([
        review("amy", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
        review("amy", "APPROVED", "2026-01-02T00:00:00Z"),
      ]),
    ).toBe("approved");
    expect(
      rollUpReviews([
        review("amy", "APPROVED", "2026-01-02T00:00:00Z"),
        review("amy", "CHANGES_REQUESTED", "2026-01-03T00:00:00Z"),
      ]),
    ).toBe("changes-requested");
  });

  it("goes by submission time, not list order", () => {
    expect(
      rollUpReviews([
        review("amy", "APPROVED", "2026-01-02T00:00:00Z"),
        review("amy", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
      ]),
    ).toBe("approved");
  });

  it("treats differently cased logins as one reviewer", () => {
    expect(
      rollUpReviews([
        review("Amy", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
        review("amy", "APPROVED", "2026-01-02T00:00:00Z"),
      ]),
    ).toBe("approved");
  });

  it("puts changes requested over approved across reviewers", () => {
    expect(rollUpReviews([review("amy", "APPROVED"), review("bob", "CHANGES_REQUESTED")])).toBe(
      "changes-requested",
    );
  });

  it("doesn't let a comment replace an earlier verdict", () => {
    expect(
      rollUpReviews([
        review("amy", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
        review("amy", "COMMENTED", "2026-01-02T00:00:00Z"),
      ]),
    ).toBe("changes-requested");
  });

  it("is pending when there are only comments", () => {
    expect(rollUpReviews([review("amy", "COMMENTED")])).toBe("pending");
  });

  it("lets a dismissal clear the verdict", () => {
    expect(
      rollUpReviews([
        review("amy", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
        review("amy", "DISMISSED", "2026-01-02T00:00:00Z"),
      ]),
    ).toBe("pending");
  });

  it("keeps a verdict given after the same reviewer's dismissed one", () => {
    expect(
      rollUpReviews([
        review("amy", "DISMISSED", "2026-01-01T00:00:00Z"),
        review("amy", "APPROVED", "2026-01-02T00:00:00Z"),
      ]),
    ).toBe("approved");
  });

  it("ignores unsubmitted drafts and deleted accounts", () => {
    expect(rollUpReviews([review("amy", "PENDING", null)])).toBe("pending");
    expect(rollUpReviews([review(null, "CHANGES_REQUESTED")])).toBe("pending");
    expect(rollUpReviews([review("amy", "APPROVED"), review("amy", "PENDING", null)])).toBe(
      "approved",
    );
  });
});

describe("extractPullRequestLinks", () => {
  const self = { owner: "acme", repo: "backend", number: 5 };
  const extract = (...texts: Array<string | null>) => extractPullRequestLinks(texts, self);
  const link = (owner: string, repo: string, number: number) => ({ owner, repo, number });

  it("reads the three forms", () => {
    expect(extract("See other/thing#12")).toEqual([link("other", "thing", 12)]);
    expect(extract("See https://github.com/other/thing/pull/34")).toEqual([
      link("other", "thing", 34),
    ]);
    expect(extract("See #56")).toEqual([link("acme", "backend", 56)]);
  });

  it("reads several texts and skips empty ones, in order of appearance", () => {
    expect(extract("#1 and a/b#2", null, "then https://github.com/c/d/pull/3")).toEqual([
      link("acme", "backend", 1),
      link("a", "b", 2),
      link("c", "d", 3),
    ]);
  });

  it("accepts PR URLs with a tail or trailing punctuation", () => {
    expect(
      extract(
        "https://github.com/o/r/pull/1/files, http://www.github.com/o/r/pull/2#discussion_r9 (https://github.com/o/r/pull/3). https://github.com/o/r/pull/4.",
      ),
    ).toEqual([link("o", "r", 1), link("o", "r", 2), link("o", "r", 3), link("o", "r", 4)]);
  });

  it("accepts references wrapped in punctuation", () => {
    expect(extract("(#1), [#2]: Fixes #3. a/b#4!")).toEqual([
      link("acme", "backend", 1),
      link("acme", "backend", 2),
      link("acme", "backend", 3),
      link("a", "b", 4),
    ]);
  });

  it("accepts a dotted repo name", () => {
    expect(extract("other/my.repo-name_x#7")).toEqual([link("other", "my.repo-name_x", 7)]);
  });

  it("deduplicates case-insensitively, keeping the first spelling", () => {
    expect(extract("Other/Thing#9 other/thing#9", "https://github.com/OTHER/thing/pull/9")).toEqual(
      [link("Other", "Thing", 9)],
    );
  });

  it("treats #n and the full reference to the own repo as one link", () => {
    expect(extract("#9 ACME/backend#9")).toEqual([link("acme", "backend", 9)]);
  });

  it("drops links to the PR itself in any form", () => {
    expect(
      extract("#5 acme/backend#5 ACME/Backend#5 https://github.com/acme/backend/pull/5"),
    ).toEqual([]);
  });

  it.each([
    ["a word", "abc#123"],
    ["a longer token", "issue-#123"],
    ["a double hash", "##123"],
    ["an HTML entity", "&#123;"],
    ["a trailing word", "#123abc"],
    ["a trailing hyphen word", "#123-foo"],
    ["zero", "#0"],
    ["a leading zero", "#012"],
    ["a too large number", "#99999999999999999999"],
    ["a URL fragment", "https://example.com/page#123"],
    ["a foreign repo URL", "https://example.com/other/thing#123"],
    ["a scheme-less path", "example.com/other/thing#123"],
    ["a dotted owner", "example.com/thing#123"],
    ["a GitHub non-PR URL", "https://github.com/other/thing/issues/123"],
    ["a GitHub PR-lookalike host", "https://github.com.evil.test/other/thing/pull/123"],
    ["another host", "https://notgithub.com/other/thing/pull/123"],
    ["a PR URL with a bad number", "https://github.com/other/thing/pull/12x"],
    ["inline code", "use `#123` here"],
    ["a fenced block", "```\ncolor: #123;\nother/thing#4\n```"],
    ["an unterminated fence", "```\n#123"],
    ["an HTML comment", "<!-- Fixes #123 -->"],
    ["a dot repo", "other/..#123"],
  ])("ignores %s", (_label, text) => {
    expect(extract(text)).toEqual([]);
  });

  describe("URL matching", () => {
    it("stops a URL at a comma or a pipe", () => {
      expect(
        extract(
          "https://github.com/o/r/pull/1,https://github.com/o/r/pull/2 | https://github.com/o/r/pull/3|https://github.com/o/r/pull/4",
        ),
      ).toEqual([link("o", "r", 1), link("o", "r", 2), link("o", "r", 3), link("o", "r", 4)]);
    });

    it("accepts www.github.com", () => {
      expect(extract("https://www.github.com/o/r/pull/7")).toEqual([link("o", "r", 7)]);
    });

    it("still trims trailing punctuation of every kind", () => {
      expect(extract(`https://github.com/o/r/pull/1.;:!?'"*_~ next`)).toEqual([link("o", "r", 1)]);
    });

    it("reads a URL under the length cap with a long tail", () => {
      const tail = "x".repeat(1500);
      expect(extract(`https://github.com/o/r/pull/8/${tail}`)).toEqual([link("o", "r", 8)]);
    });

    it("stays fast on a long run of trailing dots", () => {
      const started = performance.now();

      expect(extract(`https://a/${".".repeat(65_000)}x`)).toEqual([]);

      // Generous: linear work takes milliseconds, quadratic takes many seconds.
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });

  describe("code fences", () => {
    it("stays fast on a long backtick run with a backtick later on the line", () => {
      const started = performance.now();

      const line = `${"`".repeat(64_000)}${" ".repeat(64_000)}\``;

      expect(extract(`${line}\nFixes #2`)).toEqual([link("acme", "backend", 2)]);

      // Generous: linear work takes milliseconds, quadratic takes seconds.
      expect(performance.now() - started).toBeLessThan(1000);
    });

    it.each([
      ["a tilde fence", "~~~\n#123\n~~~"],
      ["an unterminated tilde fence", "~~~ts\n#123"],
      ["an indented fence", "list:\n  ```\n  #123\n  ```"],
      ["a longer closing fence", "```\n#123\n`````"],
      ["a fence with Windows line ends", "```\r\n#123\r\n```\r\n"],
      ["a tilde line inside a backtick fence", "```\n~~~\n#123\n```"],
      ["a shorter marker inside a longer fence", "````\n```\n#123\n````"],
    ])("ignores %s", (_label, text) => {
      expect(extract(text)).toEqual([]);
    });

    it("reads what follows a closed fence", () => {
      expect(extract("~~~\n#1\n~~~\nthen #2")).toEqual([link("acme", "backend", 2)]);
      expect(extract("```\r\n#1\r\n```\r\nthen #2")).toEqual([link("acme", "backend", 2)]);
    });

    it("a fence marker mid-line opens no fence, so later text still links", () => {
      expect(extract("Use ``` for code.\nFixes #2")).toEqual([link("acme", "backend", 2)]);
      expect(extract("a ~~~ b\nFixes #3")).toEqual([link("acme", "backend", 3)]);
    });

    it("a line of inline backticks opens no fence", () => {
      expect(extract("```x``` here\nFixes #4")).toEqual([link("acme", "backend", 4)]);
    });

    it("an HTML comment left open still runs to the end of the text, across lines", () => {
      expect(extract("<!-- Fixes #1\nand #2")).toEqual([]);
    });
  });

  describe("characters directly before the hash", () => {
    it.each([
      ["an escaped hash", String.raw`\#123`],
      ["a Markdown link to an anchor", "[section](#123)"],
    ])("ignores %s", (_label, text) => {
      expect(extract(text)).toEqual([]);
    });

    it("a plain parenthesised reference still links, like a squash-merge title", () => {
      expect(extract("Fix login (#42)")).toEqual([link("acme", "backend", 42)]);
    });
  });

  it("reads what follows a code span or comment", () => {
    expect(extract("`#1` then #2 <!-- #3 --> and #4")).toEqual([
      link("acme", "backend", 2),
      link("acme", "backend", 4),
    ]);
  });
});

describe("guessMergeMethod", () => {
  it.each([
    [2, "merge"],
    [1, "squash-or-rebase"],
    [0, "squash-or-rebase"],
    [3, "squash-or-rebase"],
    [undefined, null],
  ])("with %s parents says %s", (parents, expected) => {
    expect(guessMergeMethod(parents)).toBe(expected);
  });
});
