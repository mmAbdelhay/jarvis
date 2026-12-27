import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error a plain script with no types
import { checkCommits } from "./check-public.mjs";
// @ts-expect-error a plain script with no types
import { pushedRanges } from "./scan.mjs";

const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const NONE = "0".repeat(40);
// Built at run time, so this file holds nothing the check would report.
const token = ["gh", "p_", "a1B2".repeat(9)].join("");

describe("what a push is scanned for", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.invalid", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
  const commit = (file: string, text: string, message: string) => {
    writeFileSync(join(repo, file), text);
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", message);
  };
  const found = (range: string[], words: string[] = []) =>
    (checkCommits(git, range, words) as { kind: string; file: string }[]).map(
      (f) => `${f.kind} ${f.file.replace(/\b[0-9a-f]{7,}\b/, "SHA")}`,
    );

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "scan-"));
    git("init", "-q", "-b", "main");
    commit("a.txt", "fine\n", "start");
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("reads git's list of refs: updates, new branches, and nothing for a deleted one", () => {
    const lines = [
      `refs/heads/x ${SHA} refs/heads/x ${OLD}`,
      `refs/heads/new ${SHA} refs/heads/new ${NONE}`,
      `(delete) ${NONE} refs/heads/gone ${OLD}`,
      "",
    ];
    expect(pushedRanges(lines.join("\n"))).toEqual([{ tip: SHA, base: OLD }, { tip: SHA }]);
  });

  it("finds a secret that a later commit removed again", () => {
    commit("a.txt", `key = ${token}\n`, "add");
    commit("a.txt", "fine again\n", "remove");
    expect(found(["HEAD~2..HEAD"])).toEqual(["github-token SHA a.txt"]);
    expect(found(["HEAD~1..HEAD"])).toEqual([]);
  });

  it("finds a private word in a commit's message and in what it adds", () => {
    commit("b.txt", "made for Initech\n", "work for initech");
    expect(found(["HEAD~1..HEAD"], ["initech"])).toEqual([
      "private-word #1 message of SHA",
      "private-word #1 SHA b.txt",
    ]);
  });
});
