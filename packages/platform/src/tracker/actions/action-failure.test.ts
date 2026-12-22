import { describe, expect, it } from "vitest";

import { GitError } from "../git/run.js";

import {
  ActionFailedWithOutcome,
  describeActionFailure,
  LOCAL_PATH_PLACEHOLDER,
  sanitizeActionOutcome,
  sanitizeActionText,
} from "./action-failure.js";

const dataDirectory = "/home/jane/.local/share/pr-tracker";
const privatePaths = [dataDirectory, "/home/jane", "/tmp"];

describe("sanitizeActionText", () => {
  it("replaces a path under the data directory, its tail to the end of the line", () => {
    expect(
      sanitizeActionText(
        `Couldn't remove ${dataDirectory}/worktrees/abc-def: busy\nnext line`,
        privatePaths,
      ),
    ).toBe(`Couldn't remove ${LOCAL_PATH_PLACEHOLDER}\nnext line`);
  });

  it("replaces a Windows path's tail after a backslash too", () => {
    const root = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\tracker-x\\data";
    expect(
      sanitizeActionText(`Couldn't remove ${root}\\worktrees\\abc-def: busy\nnext`, [root]),
    ).toBe(`Couldn't remove ${LOCAL_PATH_PLACEHOLDER}\nnext`);
    expect(sanitizeActionText(`at ${root}`, [root])).toBe(`at ${LOCAL_PATH_PLACEHOLDER}`);
  });

  it("replaces the longest root first, so the data directory never shows as home plus a tail", () => {
    const text = sanitizeActionText(`at ${dataDirectory}/mirrors/x.git`, privatePaths);

    expect(text).toBe(`at ${LOCAL_PATH_PLACEHOLDER}`);
    expect(text).not.toContain("jane");
  });

  it.each([
    ["file:///home/alice/x/y", `file://${LOCAL_PATH_PLACEHOLDER}`],
    ["--git-dir=/home/alice/x", `--git-dir=${LOCAL_PATH_PLACEHOLDER}`],
    ["path (/home/alice/x)", `path (${LOCAL_PATH_PLACEHOLDER}`],
    ["dir:/tmp/abc", `dir:${LOCAL_PATH_PLACEHOLDER}`],
    ["/home/alice,/tmp/a", `${LOCAL_PATH_PLACEHOLDER},${LOCAL_PATH_PLACEHOLDER}`],
    ["in /home/alice.", `in ${LOCAL_PATH_PLACEHOLDER}.`],
    ["at /home/alice/My Repo/x", `at ${LOCAL_PATH_PLACEHOLDER}`],
    ["'/home/alice/My Repo/x' is busy", `'${LOCAL_PATH_PLACEHOLDER}' is busy`],
  ])("finds a private path in %j", (text, expected) => {
    const cleaned = sanitizeActionText(text, ["/home/alice", "/tmp"]);

    expect(cleaned).toBe(expected);
    expect(cleaned).not.toContain("alice");
  });

  it("matches a private root only as a whole path", () => {
    for (const line of [
      "backend: pushed feature/tmp-cleanup--dev (1 commit picked).",
      "backend: copied /tmpfile.txt and /home/janet/notes",
      "kept a/tmp/b",
    ]) {
      expect(sanitizeActionText(line, privatePaths)).toBe(line);
    }
    expect(sanitizeActionText('"/tmp" and /tmp', privatePaths)).toBe(
      `"${LOCAL_PATH_PLACEHOLDER}" and ${LOCAL_PATH_PLACEHOLDER}`,
    );
  });

  it("keeps git-like words an outcome may carry: titles and file names", () => {
    const outcome = {
      summary: "Sent F-0001 to dev in 1 repo.",
      details: [
        'backend: opened PR #3 fix-x--dev → dev, "Fix: fatal: crash → dev"',
        "backend: failed: cherry-picking abc onto x--dev conflicts in docs/hint: x.md",
        "fatal: kept as written",
      ],
    };

    expect(sanitizeActionOutcome(outcome, privatePaths)).toEqual(outcome);
  });

  it("leaves PR URLs, branch names and file names alone", () => {
    const line =
      "backend: opened PR #3 fix-x--dev → dev: https://github.com/acme/backend/pull/3 (src/a.ts)";

    expect(sanitizeActionText(line, privatePaths)).toBe(line);
  });

  it("cleans every line of an outcome", () => {
    expect(
      sanitizeActionOutcome(
        { summary: `Done in /tmp/work`, details: [`kept ${dataDirectory}/worktrees/x`, "ok"] },
        privatePaths,
      ),
    ).toEqual({
      summary: `Done in ${LOCAL_PATH_PLACEHOLDER}`,
      details: [`kept ${LOCAL_PATH_PLACEHOLDER}`, "ok"],
    });
  });

  it("keeps a delete's per-branch results, each reason cleaned", () => {
    const deleted = {
      repositoryId: "repo-backend",
      branch: "old",
      sha: "a".repeat(40),
      result: "deleted" as const,
      reason: null,
    };
    expect(
      sanitizeActionOutcome(
        {
          summary: "backend: deleted 1 of 2 branches; 1 failed.",
          details: [],
          branches: [deleted, { ...deleted, branch: "x", result: "failed", reason: "in /tmp/a" }],
        },
        privatePaths,
      ).branches,
    ).toEqual([
      deleted,
      { ...deleted, branch: "x", result: "failed", reason: `in ${LOCAL_PATH_PLACEHOLDER}` },
    ]);
  });
});

describe("describeActionFailure", () => {
  it("gives a fixed message for a git failure, never its arguments or stderr", () => {
    const error = new GitError(
      [`--git-dir=${dataDirectory}/mirrors/r.git`, "push"],
      128,
      `fatal: '${dataDirectory}/remote.git' does not appear to be a git repository`,
    );

    expect(describeActionFailure(error, privatePaths)).toBe("A git command failed.");
  });

  it("drops whole lines of git output from an error, and only those", () => {
    const message = [
      "backend: failed: the push was refused",
      "fatal: unable to access the remote",
      "hint: Updates were rejected",
      "error: failed to push some refs",
      'portal: failed: "Fix: fatal: crash" conflicts in docs/hint: x.md',
    ].join("\n");

    expect(describeActionFailure(new Error(message), privatePaths)).toBe(
      [
        "backend: failed: the push was refused",
        'portal: failed: "Fix: fatal: crash" conflicts in docs/hint: x.md',
      ].join("\n"),
    );
  });

  it("says a git command timed out", () => {
    const error = new GitError(["push"], null, "", { timeoutMilliseconds: 1000 });

    expect(describeActionFailure(error, privatePaths)).toBe("A git command timed out.");
  });

  it("cleans any other error's message", () => {
    expect(
      describeActionFailure(new Error(`No space left in ${dataDirectory}/worktrees`), privatePaths),
    ).toBe(`No space left in ${LOCAL_PATH_PLACEHOLDER}`);
    expect(describeActionFailure("plain text", privatePaths)).toBe("plain text");
  });

  it("keeps the outcome a partly failed run carries", () => {
    const outcome = { summary: "Failed in 1 of 2 repos.", details: ["a", "b"] };
    const error = new ActionFailedWithOutcome("Failed in 1 of 2 repos.", outcome);

    expect(error.outcome).toBe(outcome);
    expect(describeActionFailure(error, privatePaths)).toBe("Failed in 1 of 2 repos.");
  });
});
