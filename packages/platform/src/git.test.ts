import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUnifiedDiff } from "@jarvis/core";
import { simpleGit } from "simple-git";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGitProvider,
  createGitRemoteOps,
  createGitWorktrees,
  DEFAULT_GIT_TIMEOUT_MS,
  type GhRunner,
  gitIsIgnored,
  gitOriginUrl,
} from "./git.js";

/**
 * Whether this process may create symlinks. On macOS and Linux always; on
 * Windows only with Developer Mode or the SeCreateSymbolicLink privilege,
 * without which symlink() fails with EPERM. The tests that need one are
 * skipped rather than failed there: the containment rule they pin does not
 * depend on the host being able to plant the link.
 */
const canSymlink = ((): boolean => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-symlink-probe-"));
  try {
    writeFileSync(join(dir, "target"), "");
    symlinkSync(join(dir, "target"), join(dir, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

// Every test here spawns real git several times over. On a Windows CI
// runner each spawn can take the better part of a second, so the default
// 5 s budget cut off a test mid-way ("stages a renamed file", 5.1 s) and
// its cleanup then hit EBUSY on the folder git still held.
vi.setConfig({ testTimeout: 30_000 });

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "__fixtures__");

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

/**
 * Creates a real git repository in a temp directory with one committed file.
 * The spec's Testing section requires git operations to be tested against
 * temporary repositories created in the test, not against a mocked driver —
 * a mock would only prove we can restate our own assumptions about git.
 */
async function makeRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-git-"));
  // Retried: on Windows a git process that has just exited can hold the
  // folder for a moment longer.
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  const git = simpleGit(dir);
  await git.init(["--initial-branch=main"]);
  await git.addConfig("user.name", "Jarvis Test");
  await git.addConfig("user.email", "test@example.invalid");
  await git.addConfig("commit.gpgsign", "false");

  await writeFile(join(dir, "kept.txt"), "one\ntwo\nthree\n", "utf8");
  await git.add(["kept.txt"]);
  await git.commit("initial");

  return dir;
}

describe("createGitProvider().changes", () => {
  it("reports a modified file with its status letter and line counts", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\nfour\n", "utf8");

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    expect(outcome.value.branch).toBe("main");
    expect(outcome.value.detached).toBe(false);
    expect(outcome.value.files).toHaveLength(1);
    expect(outcome.value.files[0]).toMatchObject({
      path: "kept.txt",
      status: "M",
      insertions: 2,
      deletions: 1,
      staged: false,
    });
    expect(outcome.value.insertions).toBe(2);
    expect(outcome.value.deletions).toBe(1);
  });

  it("marks a staged file as staged and keeps its counts", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "added.txt"), "a\nb\n", "utf8");
    await simpleGit(dir).add(["added.txt"]);

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");

    expect(outcome.value.files[0]).toMatchObject({
      path: "added.txt",
      status: "A",
      staged: true,
      insertions: 2,
      deletions: 0,
    });
  });

  it("lists an untracked file with `?` and zero counts", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "loose.txt"), "x\n", "utf8");

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");

    expect(outcome.value.files[0]).toMatchObject({
      path: "loose.txt",
      status: "?",
      staged: false,
      insertions: 0,
      deletions: 0,
    });
  });

  it("keeps an Arabic file path intact", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "خدمة.txt"), "س\n", "utf8");

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.files.map((file) => file.path)).toContain("خدمة.txt");
  });

  it("reports a deleted file with the D status letter", async () => {
    const dir = await makeRepo();
    await rm(join(dir, "kept.txt"));

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");

    expect(outcome.value.files[0]).toMatchObject({
      path: "kept.txt",
      status: "D",
      staged: false,
    });
  });

  it("reports a renamed and staged file with the R status letter", async () => {
    const dir = await makeRepo();
    const git = simpleGit(dir);
    await git.mv("kept.txt", "renamed.txt");

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");

    expect(outcome.value.files).toHaveLength(1);
    expect(outcome.value.files[0]).toMatchObject({
      status: "R",
      staged: true,
    });
  });

  it("reports real insertions/deletions for a rename with content changes, not 0/0", async () => {
    // Regression test: simple-git's diffSummary reports a renamed file as
    // "kept.txt => renamed.txt", not as the new path alone. A counts lookup
    // keyed by the raw diffSummary string never matches status.files[].path
    // (always the new path) and silently falls back to zero.
    const dir = await makeRepo();
    const git = simpleGit(dir);
    await git.mv("kept.txt", "renamed.txt");
    await writeFile(join(dir, "renamed.txt"), "one\nTWO\nthree\nfour\n", "utf8");
    await git.add(["renamed.txt"]);

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    expect(outcome.value.files).toHaveLength(1);
    expect(outcome.value.files[0]).toMatchObject({
      path: "renamed.txt",
      status: "R",
      staged: true,
      insertions: 2,
      deletions: 1,
    });
    expect(outcome.value.insertions).toBe(2);
    expect(outcome.value.deletions).toBe(1);
  });

  it("reports real insertions/deletions for a rename in a subdirectory (brace notation)", async () => {
    // Same bug, brace form: a common directory collapses the diffSummary
    // key to "sub/{kept.txt => renamed.txt}", which must resolve to
    // "sub/renamed.txt" to match status.files[].path.
    const dir = await makeRepo();
    const git = simpleGit(dir);
    await mkdir(join(dir, "sub"));
    await writeFile(join(dir, "sub", "kept2.txt"), "one\ntwo\nthree\n", "utf8");
    await git.add(["sub/kept2.txt"]);
    await git.commit("add sub file");

    await git.mv("sub/kept2.txt", "sub/renamed2.txt");
    await writeFile(join(dir, "sub", "renamed2.txt"), "one\nTWO\nthree\nfour\n", "utf8");
    await git.add(["sub/renamed2.txt"]);

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    const renamed = outcome.value.files.find((file) => file.path === "sub/renamed2.txt");
    expect(renamed).toMatchObject({
      status: "R",
      staged: true,
      insertions: 2,
      deletions: 1,
    });
  });

  it("rolls a rename's real counts up into the totals alongside an ordinary edit", async () => {
    const dir = await makeRepo();
    const git = simpleGit(dir);
    await git.mv("kept.txt", "renamed.txt");
    await writeFile(join(dir, "renamed.txt"), "one\nTWO\nthree\nfour\n", "utf8");
    await git.add(["renamed.txt"]);
    await writeFile(join(dir, "loose.txt"), "x\ny\n", "utf8");

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    expect(outcome.value.files).toHaveLength(2);
    // renamed.txt: +2/-1 (staged), loose.txt: untracked, +0/-0.
    expect(outcome.value.insertions).toBe(2);
    expect(outcome.value.deletions).toBe(1);
  });

  it("reports a detached HEAD as detached with the short SHA as the branch", async () => {
    const dir = await makeRepo();
    const git = simpleGit(dir);
    const head = (await git.revparse(["HEAD"])).trim();
    await git.checkout([head]);

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.detached).toBe(true);
    expect(head.startsWith(outcome.value.branch)).toBe(true);
  });

  it("returns a clean repo with no files and zero totals", async () => {
    const dir = await makeRepo();

    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error("expected ok");

    expect(outcome.value.files).toEqual([]);
    expect(outcome.value.insertions).toBe(0);
    expect(outcome.value.deletions).toBe(0);
  });

  it("returns a not-a-repo failure instead of throwing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-plain-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const outcome = await createGitProvider().changes(dir);
    expect(outcome).toEqual({
      ok: false,
      error: { code: "not-a-repo", detail: dir },
    });
  });

  it("returns a failure, not a rejection, for a path that does not exist", async () => {
    const outcome = await createGitProvider().changes("/definitely/not/here");
    expect(outcome.ok).toBe(false);
  });

  it("returns a failure instead of hanging when the git process exceeds the timeout", async () => {
    // A stalled index lock or a huge repo must not hang the caller forever —
    // GitOutcome cannot express "still running". Rather than waiting out a
    // real multi-second hang (the suite must stay fast), the provider's
    // timeout is injected as an unreasonably small bound: any real spawn of
    // the git binary takes far longer than 1ms of wall time, so the
    // timeout plugin reliably fires almost immediately, without a sleep in
    // this test.
    const dir = await makeRepo();

    const outcome = await createGitProvider(1).changes(dir);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.error.code).toBe("failed");
    expect(outcome.error.detail).toContain("timed out");
  });

  it("uses a generous default timeout so a normal repo is unaffected", async () => {
    expect(DEFAULT_GIT_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
  });
});

describe("createGitProvider().diff", () => {
  it("returns parsed hunks for a modified tracked file", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    expect(outcome.value.path).toBe("kept.txt");
    expect(outcome.value.binary).toBe(false);
    expect(outcome.value.hunks).toHaveLength(1);
    const kinds = outcome.value.hunks[0]?.lines.map((line) => line.kind);
    expect(kinds).toContain("removed");
    expect(kinds).toContain("added");
  });

  it("diffs against HEAD so a staged change is still visible", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");
    await simpleGit(dir).add(["kept.txt"]);

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.hunks).toHaveLength(1);
  });

  it("diffs against HEAD so an unstaged edit on top of a staged one is still visible", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");
    await simpleGit(dir).add(["kept.txt"]);
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nTHREE\n", "utf8");

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");
    const texts = outcome.value.hunks.flatMap((hunk) => hunk.lines.map((line) => line.text));
    expect(texts).toContain("TWO");
    expect(texts).toContain("THREE");
  });

  it("renders an untracked file as one all-added hunk", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "new.txt"), "alpha\nbeta\n", "utf8");

    const outcome = await createGitProvider().diff(dir, "new.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.hunks[0]?.lines).toEqual([
      { kind: "added", text: "alpha", beforeLine: undefined, afterLine: 1 },
      { kind: "added", text: "beta", beforeLine: undefined, afterLine: 2 },
    ]);
  });

  it("renders a staged (but not yet committed) new file as one all-added hunk", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "new.txt"), "alpha\nbeta\n", "utf8");
    await simpleGit(dir).add(["new.txt"]);

    const outcome = await createGitProvider().diff(dir, "new.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.hunks[0]?.lines.map((line) => line.text)).toEqual(["alpha", "beta"]);
  });

  it("refuses a path that escapes the repository", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().diff(dir, "../../../etc/passwd");
    expect(outcome.ok).toBe(false);
  });

  it("refuses an absolute path", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().diff(dir, "/etc/passwd");
    expect(outcome.ok).toBe(false);
  });

  it.skipIf(!canSymlink)(
    "refuses an untracked symlink whose target resolves outside the repository (P17)",
    async () => {
      const dir = await makeRepo();
      const secretDir = await mkdtemp(join(tmpdir(), "jarvis-secret-"));
      cleanups.push(() => rm(secretDir, { recursive: true, force: true }));
      const secretPath = join(secretDir, "id_rsa");
      await writeFile(secretPath, "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n", "utf8");

      // insideRepo() is a lexical-only check on the *link's own* path
      // ("link.txt" — no "../", not absolute) and would pass it; the escape
      // is entirely in what the link resolves to.
      await symlink(secretPath, join(dir, "link.txt"));

      const outcome = await createGitProvider().diff(dir, "link.txt");
      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      // Must be a normal GitOutcome failure, never leak the secret content.
      expect(JSON.stringify(outcome)).not.toContain("secret");
    },
  );

  it("still reads a legitimate untracked file when the repo itself sits under a symlinked root", async () => {
    // makeRepo() already creates its repo under os.tmpdir(), which is
    // itself a symlink on macOS (/tmp -> /private/tmp) — this is the
    // regression the P17 fix (comparing resolved repo root vs resolved
    // file) most easily causes if only one side were resolved.
    const dir = await makeRepo();
    await writeFile(join(dir, "new.txt"), "alpha\nbeta\n", "utf8");

    const outcome = await createGitProvider().diff(dir, "new.txt");
    if (!outcome.ok) throw new Error("expected ok, got failure");
    expect(outcome.value.hunks[0]?.lines.map((line) => line.text)).toEqual(["alpha", "beta"]);
  });

  it("returns an empty diff, not a failure, for an unchanged file", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.hunks).toEqual([]);
  });

  it("returns an empty diff for a path git has never heard of", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().diff(dir, "never-existed.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.hunks).toEqual([]);
    expect(outcome.value.binary).toBe(false);
  });

  it("reports a deleted file as an all-removed diff", async () => {
    const dir = await makeRepo();
    await rm(join(dir, "kept.txt"));

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");
    const kinds = outcome.value.hunks.flatMap((hunk) => hunk.lines.map((line) => line.kind));
    expect(kinds.every((kind) => kind === "removed")).toBe(true);
    expect(kinds.length).toBeGreaterThan(0);
  });

  it("shows a pure rename as no content delta, agreeing with changes()'s 0/0", async () => {
    const dir = await makeRepo();
    await simpleGit(dir).mv("kept.txt", "renamed.txt");

    const provider = createGitProvider();
    const changesOutcome = await provider.changes(dir);
    if (!changesOutcome.ok) throw new Error("expected ok");
    const row = changesOutcome.value.files.find((file) => file.path === "renamed.txt");
    expect(row).toMatchObject({ insertions: 0, deletions: 0 });

    const outcome = await provider.diff(dir, "renamed.txt");
    if (!outcome.ok) throw new Error("expected ok");
    // A pure rename has no content delta at all — no `git diff` hunks — so
    // the diff pane must agree with the file list's 0/0, not report the
    // whole file as newly added just because the new path never existed at
    // HEAD under its own name alone.
    expect(outcome.value.hunks).toEqual([]);
    expect(outcome.value.binary).toBe(false);
  });

  it("shows a rename with edits as only the edited lines, not the whole file", async () => {
    const dir = await makeRepo();
    const git = simpleGit(dir);
    await git.mv("kept.txt", "renamed.txt");
    await writeFile(join(dir, "renamed.txt"), "one\nTWO\nthree\n", "utf8");

    const outcome = await createGitProvider().diff(dir, "renamed.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.path).toBe("renamed.txt");
    expect(outcome.value.binary).toBe(false);
    expect(outcome.value.hunks).toHaveLength(1);
    const lines = outcome.value.hunks[0]?.lines ?? [];
    // Only the one edited line changes; "one" and "three" survive as
    // context, not as removed+added noise for the whole file.
    expect(lines.filter((line) => line.kind === "removed").map((line) => line.text)).toEqual([
      "two",
    ]);
    expect(lines.filter((line) => line.kind === "added").map((line) => line.text)).toEqual(["TWO"]);
    expect(lines.some((line) => line.kind === "context" && line.text === "one")).toBe(true);
    expect(lines.some((line) => line.kind === "context" && line.text === "three")).toBe(true);
  });

  it("detects a binary file instead of returning empty hunks", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), Buffer.from([0, 1, 2, 3, 0, 255]));

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.binary).toBe(true);
    expect(outcome.value.hunks).toEqual([]);
  });

  it("treats a binary untracked file as binary, not as text with a NUL byte in it", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "new.bin"), Buffer.from([0, 1, 2, 3]));

    const outcome = await createGitProvider().diff(dir, "new.bin");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.binary).toBe(true);
    expect(outcome.value.hunks).toEqual([]);
  });

  it("caps a large untracked file as too-large rather than reading it whole or calling it binary", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "huge.txt"), "x".repeat(2_000_001), "utf8");

    const outcome = await createGitProvider().diff(dir, "huge.txt");
    if (!outcome.ok) throw new Error("expected ok");
    // A large text file is not binary — reporting it as such would be a lie
    // the UI has no way to catch. `tooLarge` says "not shown", `binary`
    // stays false because the content was never read to know either way.
    expect(outcome.value.binary).toBe(false);
    expect(outcome.value.tooLarge).toBe(true);
    expect(outcome.value.hunks).toEqual([]);
  });

  it("caps a large tracked diff as too-large rather than parsing it whole or calling it binary", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "x\n".repeat(1_500_000), "utf8");

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.binary).toBe(false);
    expect(outcome.value.tooLarge).toBe(true);
    expect(outcome.value.hunks).toEqual([]);
  });

  it("returns a not-a-repo failure instead of throwing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-plain-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));

    const outcome = await createGitProvider().diff(dir, "whatever.txt");
    expect(outcome.ok).toBe(false);
  });

  it("matches a captured real `git diff` fixture for a modified file", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\nfour\n", "utf8");

    const outcome = await createGitProvider().diff(dir, "kept.txt");
    if (!outcome.ok) throw new Error("expected ok");

    const rawFixture = await readFile(join(FIXTURES, "diff-modified.txt"), "utf8");
    const expected = parseUnifiedDiff("kept.txt", rawFixture);

    // Confirms two independent things at once: the fixture is genuine `git
    // diff` output (captured once with the real git binary, committed so a
    // reviewer can re-run this), and the live provider — talking to its own
    // temp repo — produces the exact same hunks the parser derives from it.
    expect(outcome.value).toEqual(expected);
    expect(outcome.value.hunks).toEqual([
      {
        header: "@@ -1,3 +1,4 @@",
        lines: [
          { kind: "context", text: "one", beforeLine: 1, afterLine: 1 },
          { kind: "removed", text: "two", beforeLine: 2, afterLine: undefined },
          { kind: "added", text: "TWO", beforeLine: undefined, afterLine: 2 },
          { kind: "context", text: "three", beforeLine: 3, afterLine: 3 },
          { kind: "added", text: "four", beforeLine: undefined, afterLine: 4 },
        ],
      },
    ]);
  });

  it("matches a captured real file's content for an added file", async () => {
    const dir = await makeRepo();
    const content = await readFile(join(FIXTURES, "diff-added-content.txt"), "utf8");
    await writeFile(join(dir, "new.txt"), content, "utf8");

    const outcome = await createGitProvider().diff(dir, "new.txt");
    if (!outcome.ok) throw new Error("expected ok");
    expect(outcome.value.hunks[0]?.lines.map((line) => line.text)).toEqual(["alpha", "beta"]);
  });
});

describe("createGitProvider() staging and commit", () => {
  it("stages a file and reports it as staged", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");

    expect(await provider.stage(dir, ["kept.txt"])).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]?.staged).toBe(true);
  });

  it("unstages a file again", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    expect(await provider.unstage(dir, ["kept.txt"])).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]?.staged).toBe(false);
  });

  it("commits what is staged and returns the short sha", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const outcome = await provider.commit(dir, "تعديل الاختبارات");
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);
    expect(outcome.value.sha.length).toBeGreaterThan(0);
    expect(outcome.value.filesChanged).toBe(1);

    const log = await simpleGit(dir).log();
    expect(log.latest?.message).toBe("تعديل الاختبارات");

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files).toEqual([]);
  });

  it("commits an Arabic message and the real sha appears at HEAD via git log", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "one\nTWO\nthree\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const outcome = await provider.commit(dir, "إصلاح خطأ في الاختبارات");
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    const head = (await simpleGit(dir).revparse(["--short", "HEAD"])).trim();
    expect(outcome.value.sha).toBe(head);
  });

  it("refuses to commit with nothing staged", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().commit(dir, "nothing here");
    expect(outcome).toMatchObject({ ok: false, error: { code: "nothing-staged" } });
  });

  it("refuses an empty or whitespace-only commit message", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const outcome = await provider.commit(dir, "   ");
    expect(outcome).toMatchObject({ ok: false, error: { code: "empty-message" } });
  });

  it("refuses an empty message even though something is staged, without committing it", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);
    const before = (await simpleGit(dir).revparse(["HEAD"])).trim();

    await provider.commit(dir, "");

    const after = (await simpleGit(dir).revparse(["HEAD"])).trim();
    expect(after).toBe(before);
  });

  it("commits a multi-line message (subject + body) intact", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const message = "subject line\n\nbody line one\nbody line two";
    const outcome = await provider.commit(dir, message);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    const raw = (await simpleGit(dir).raw(["log", "-1", "--format=%B"])).trimEnd();
    expect(raw).toBe(message);
  });

  it("commits a message containing quotes intact", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const message = `fix: handle "quoted" and 'single' text`;
    const outcome = await provider.commit(dir, message);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    const subject = (await simpleGit(dir).raw(["log", "-1", "--format=%s"])).trim();
    expect(subject).toBe(message);
  });

  it("commits a message starting with a leading dash intact, not as a flag", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const message = "-force cleanup of stale entries";
    const outcome = await provider.commit(dir, message);
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    const subject = (await simpleGit(dir).raw(["log", "-1", "--format=%s"])).trim();
    expect(subject).toBe(message);
  });

  it("reports a conflict instead of committing over an unresolved merge", async () => {
    const dir = await makeRepo();
    const git = simpleGit(dir);

    await git.checkoutLocalBranch("feature");
    await writeFile(join(dir, "kept.txt"), "one\ntwo\nFEATURE\n", "utf8");
    await git.add(["kept.txt"]);
    await git.commit("feature change");

    await git.checkout("main");
    await writeFile(join(dir, "kept.txt"), "one\ntwo\nMAIN\n", "utf8");
    await git.add(["kept.txt"]);
    await git.commit("main change");

    await git.merge(["feature"]).catch(() => undefined);

    const outcome = await createGitProvider().commit(dir, "resolve merge");
    expect(outcome).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("reports a failure, not a false success, when a pre-commit hook rejects the commit", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    const hooksDir = join(dir, ".git", "hooks");
    await mkdir(hooksDir, { recursive: true });
    await writeFile(join(hooksDir, "pre-commit"), "#!/bin/sh\nexit 1\n", "utf8");
    await chmod(join(hooksDir, "pre-commit"), 0o755);

    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);
    const before = (await simpleGit(dir).revparse(["HEAD"])).trim();

    const outcome = await provider.commit(dir, "should not land");

    expect(outcome.ok).toBe(false);
    const after = (await simpleGit(dir).revparse(["HEAD"])).trim();
    expect(after).toBe(before);
  });

  it("reports the real sha and files-changed count from git, not counted optimistically", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed one\n", "utf8");
    await writeFile(join(dir, "second.txt"), "second\n", "utf8");
    await provider.stage(dir, ["kept.txt", "second.txt"]);

    const outcome = await provider.commit(dir, "two files");
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);

    expect(outcome.value.filesChanged).toBe(2);
    const realSha = (await simpleGit(dir).revparse(["--short", "HEAD"])).trim();
    expect(outcome.value.sha).toBe(realSha);
  });

  it("commits successfully on an unborn HEAD (a repository with no commits yet)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-git-unborn-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const git = simpleGit(dir);
    await git.init(["--initial-branch=main"]);
    await git.addConfig("user.name", "Jarvis Test");
    await git.addConfig("user.email", "test@example.invalid");
    await git.addConfig("commit.gpgsign", "false");

    const provider = createGitProvider();
    await writeFile(join(dir, "first.txt"), "hello\n", "utf8");

    const staged = await provider.stage(dir, ["first.txt"]);
    expect(staged).toEqual({ ok: true, value: null });

    const outcome = await provider.commit(dir, "first commit");
    if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}`);
    expect(outcome.value.filesChanged).toBe(1);

    const log = await git.log();
    expect(log.latest?.message).toBe("first commit");
  });

  it("refuses to commit on an unborn HEAD with nothing staged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-git-unborn-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const git = simpleGit(dir);
    await git.init(["--initial-branch=main"]);
    await git.addConfig("user.name", "Jarvis Test");
    await git.addConfig("user.email", "test@example.invalid");
    await git.addConfig("commit.gpgsign", "false");

    const outcome = await createGitProvider().commit(dir, "nothing staged yet");
    expect(outcome).toMatchObject({ ok: false, error: { code: "nothing-staged" } });
  });

  it("unstages on an unborn HEAD (git reset against a nonexistent HEAD) without throwing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-git-unborn-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const git = simpleGit(dir);
    await git.init(["--initial-branch=main"]);
    await git.addConfig("user.name", "Jarvis Test");
    await git.addConfig("user.email", "test@example.invalid");
    await git.addConfig("commit.gpgsign", "false");

    const provider = createGitProvider();
    await writeFile(join(dir, "first.txt"), "hello\n", "utf8");
    await provider.stage(dir, ["first.txt"]);

    const outcome = await provider.unstage(dir, ["first.txt"]);
    expect(outcome.ok).toBe(true);

    const status = await git.status();
    expect(status.staged).toEqual([]);
    expect(status.not_added).toEqual(["first.txt"]);
  });

  it("refuses to stage a path outside the repository", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().stage(dir, ["../escape.txt"]);
    expect(outcome.ok).toBe(false);
  });

  it("refuses to unstage a path outside the repository", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().unstage(dir, ["../escape.txt"]);
    expect(outcome.ok).toBe(false);
  });

  it("returns a failure, not a throw, staging a path that does not exist", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().stage(dir, ["does-not-exist.txt"]);
    expect(outcome.ok).toBe(false);
  });

  // C3: a path beginning with "-" would otherwise be read by git itself as
  // an option rather than a pathspec — `--pathspec-from-file=/abs/path`
  // makes git read arbitrary paths out of a file it names, leaking its
  // lines back through the staged-file list. insideRepo() must refuse this
  // before it ever reaches the git binary.
  it("refuses a staged path beginning with '-' (option injection) before it reaches git", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().stage(dir, ["--pathspec-from-file=/etc/passwd"]);
    expect(outcome.ok).toBe(false);
    // Asserted on the error text, not just ok:false: git itself would also
    // fail on this (a pathspec read out of /etc/passwd rarely matches a
    // tracked file) but only *after* reading and echoing the file's
    // content back into its own "fatal: pathspec '<line>' did not match"
    // stderr — which is itself the leak. Refused here means git was never
    // invoked at all.
    if (outcome.ok) throw new Error("expected failure");
    expect(outcome.error.detail).toContain("outside the repository");
    const status = await simpleGit(dir).status();
    expect(status.staged).toEqual([]);
  });

  it("refuses an unstage path beginning with '-'", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().unstage(dir, ["-x"]);
    expect(outcome.ok).toBe(false);
  });

  it("still stages a normal path unaffected by the '-' guard", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "brand-new2.txt"), "content\n", "utf8");
    const outcome = await provider.stage(dir, ["brand-new2.txt"]);
    expect(outcome).toEqual({ ok: true, value: null });
  });

  it("is a no-op staging an already-staged file", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    const outcome = await provider.stage(dir, ["kept.txt"]);
    expect(outcome).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]?.staged).toBe(true);
  });

  it("stages an untracked file", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "brand-new.txt"), "content\n", "utf8");

    const outcome = await provider.stage(dir, ["brand-new.txt"]);
    expect(outcome).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]).toMatchObject({ path: "brand-new.txt", staged: true });
  });

  it("stages a deleted file", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await rm(join(dir, "kept.txt"));

    const outcome = await provider.stage(dir, ["kept.txt"]);
    expect(outcome).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]).toMatchObject({ path: "kept.txt", status: "D", staged: true });
  });

  it("stages a renamed file", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    const git = simpleGit(dir);
    await git.raw(["mv", "kept.txt", "renamed.txt"]);

    const outcome = await provider.stage(dir, ["renamed.txt"]);
    expect(outcome).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]).toMatchObject({ status: "R", staged: true });
  });

  it("treats an empty path list as a no-op rather than staging everything", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");

    expect(await provider.stage(dir, [])).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]?.staged).toBe(false);
  });

  it("treats an empty path list on unstage as a no-op", async () => {
    const dir = await makeRepo();
    const provider = createGitProvider();
    await writeFile(join(dir, "kept.txt"), "changed\n", "utf8");
    await provider.stage(dir, ["kept.txt"]);

    expect(await provider.unstage(dir, [])).toEqual({ ok: true, value: null });

    const after = await provider.changes(dir);
    if (!after.ok) throw new Error("expected ok");
    expect(after.value.files[0]?.staged).toBe(true);
  });
});

describe("gitOriginUrl", () => {
  it("reads origin, and is undefined without one or outside a repo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-origin-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    expect(await gitOriginUrl(dir)).toBeUndefined();
    const git = simpleGit(dir);
    await git.init();
    expect(await gitOriginUrl(dir)).toBeUndefined();
    await git.addRemote("origin", "git@github.com:o/r.git");
    expect(await gitOriginUrl(dir)).toBe("git@github.com:o/r.git");
  });
});

describe("gitIsIgnored", () => {
  it("follows .gitignore, and fails closed outside a repo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-ignored-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    expect(await gitIsIgnored(dir, "a.ts")).toBe(true);
    await simpleGit(dir).init();
    await writeFile(join(dir, ".gitignore"), "secret.env\nbuild/\n");
    expect(await gitIsIgnored(dir, "a.ts")).toBe(false);
    expect(await gitIsIgnored(dir, "secret.env")).toBe(true);
    expect(await gitIsIgnored(dir, "build/out.js")).toBe(true);
  });
});

/**
 * A bare "remote" and a clone of it that tracks `main`, both real. A second
 * clone stands in for someone else pushing.
 */
async function makeRemotePair(): Promise<{ remote: string; local: string; other: string }> {
  const base = await mkdtemp(join(tmpdir(), "jarvis-git-remote-"));
  cleanups.push(() => rm(base, { recursive: true, force: true }));
  const seed = await makeRepo();
  const remote = join(base, "remote.git");
  await simpleGit().clone(seed, remote, ["--bare"]);
  const local = join(base, "local");
  const other = join(base, "other");
  for (const dir of [local, other]) {
    await simpleGit().clone(remote, dir);
    const git = simpleGit(dir);
    await git.addConfig("user.name", "Jarvis Test");
    await git.addConfig("user.email", "test@example.invalid");
    await git.addConfig("commit.gpgsign", "false");
  }
  return { remote, local, other };
}

/** A file git checked out, with Git for Windows' CRLF conversion undone so
 *  one expectation holds on every platform. */
async function readCheckedOut(path: string): Promise<string> {
  return (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
}

async function commitFile(dir: string, name: string, text: string): Promise<void> {
  await writeFile(join(dir, name), text, "utf8");
  const git = simpleGit(dir);
  await git.add([name]);
  await git.commit(`add ${name}`);
}

describe("createGitProvider().changes tracking", () => {
  it("reports the upstream and how far ahead and behind it the branch is", async () => {
    const { local, other } = await makeRemotePair();
    await commitFile(other, "theirs.txt", "x\n");
    await simpleGit(other).push();
    await simpleGit(local).fetch();
    await commitFile(local, "mine.txt", "y\n");

    const outcome = await createGitProvider().changes(local);
    if (!outcome.ok) throw new Error(outcome.error.detail);
    expect(outcome.value).toMatchObject({ upstream: "origin/main", ahead: 1, behind: 1 });
  });

  it("leaves the tracking fields out entirely for a branch that tracks nothing", async () => {
    const dir = await makeRepo();
    const outcome = await createGitProvider().changes(dir);
    if (!outcome.ok) throw new Error(outcome.error.detail);
    expect("upstream" in outcome.value).toBe(false);
  });
});

describe("createGitRemoteOps branches", () => {
  it("lists local branches and switches between them", async () => {
    const dir = await makeRepo();
    const ops = createGitRemoteOps();

    expect(await ops.switchBranch(dir, "feat/voice", true)).toEqual({ ok: true, value: null });
    const listed = await ops.branches(dir);
    if (!listed.ok) throw new Error(listed.error.detail);
    expect(listed.value.current).toBe("feat/voice");
    expect(listed.value.local).toEqual(expect.arrayContaining(["main", "feat/voice"]));

    expect(await ops.switchBranch(dir, "main", false)).toEqual({ ok: true, value: null });
    expect((await simpleGit(dir).status()).current).toBe("main");
  });

  it("refuses a name git would read as an option or not accept as a ref", async () => {
    const dir = await makeRepo();
    const ops = createGitRemoteOps();
    for (const name of ["-D", "--orphan", "has space", "a..b", "", "trailing/"]) {
      const result = await ops.switchBranch(dir, name, true);
      expect(result.ok ? "ok" : result.error.code).toBe("invalid-branch");
    }
    expect((await simpleGit(dir).branchLocal()).all).toEqual(["main"]);
  });

  it("refuses to switch to a branch that does not exist without creating it", async () => {
    const dir = await makeRepo();
    const result = await createGitRemoteOps().switchBranch(dir, "nope", false);
    expect(result.ok ? "ok" : result.error.code).toBe("invalid-branch");
  });

  it("carries uncommitted changes across a switch, as git does", async () => {
    const dir = await makeRepo();
    await writeFile(join(dir, "kept.txt"), "edited\n", "utf8");
    await createGitRemoteOps().switchBranch(dir, "wip", true);
    expect(await readFile(join(dir, "kept.txt"), "utf8")).toBe("edited\n");
  });
});

describe("createGitRemoteOps pull and push", () => {
  it("fast-forwards a pull and says whether anything came in", async () => {
    const { local, other } = await makeRemotePair();
    const ops = createGitRemoteOps();
    expect(await ops.pull(local)).toEqual({ ok: true, value: { updated: false } });

    await commitFile(other, "theirs.txt", "x\n");
    await simpleGit(other).push();
    expect(await ops.pull(local)).toEqual({ ok: true, value: { updated: true } });
    expect(await readCheckedOut(join(local, "theirs.txt"))).toBe("x\n");
  });

  it("refuses to pull into a diverged branch rather than merging", async () => {
    const { local, other } = await makeRemotePair();
    await commitFile(other, "theirs.txt", "x\n");
    await simpleGit(other).push();
    await commitFile(local, "mine.txt", "y\n");
    const head = await simpleGit(local).revparse(["HEAD"]);

    const result = await createGitRemoteOps().pull(local);
    expect(result.ok ? "ok" : result.error.code).toBe("diverged");
    expect(await simpleGit(local).revparse(["HEAD"])).toBe(head);
  });

  it("says a branch with no upstream has nothing to pull from", async () => {
    const dir = await makeRepo();
    const result = await createGitRemoteOps().pull(dir);
    expect(result.ok ? "ok" : result.error.code).toBe("no-upstream");
  });

  it("pushes a tracked branch, and a new branch to origin with its upstream set", async () => {
    const { local, remote } = await makeRemotePair();
    const ops = createGitRemoteOps();
    await commitFile(local, "mine.txt", "y\n");
    expect(await ops.push(local)).toEqual({
      ok: true,
      value: { remote: "origin", branch: "main", upstreamSet: false },
    });

    await ops.switchBranch(local, "feat/x", true);
    await commitFile(local, "feature.txt", "z\n");
    expect(await ops.push(local)).toEqual({
      ok: true,
      value: { remote: "origin", branch: "feat/x", upstreamSet: true },
    });
    expect((await simpleGit(remote).branch()).all).toEqual(expect.arrayContaining(["feat/x"]));
    expect((await simpleGit(local).status()).tracking).toBe("origin/feat/x");
  });

  it("never forces: a push the remote is ahead of is refused, not overwritten", async () => {
    const { local, other } = await makeRemotePair();
    await commitFile(other, "theirs.txt", "x\n");
    await simpleGit(other).push();
    await commitFile(local, "mine.txt", "y\n");

    const result = await createGitRemoteOps().push(local);
    expect(result.ok ? "ok" : result.error.code).toBe("rejected");
  });

  it("says there is nowhere to push when the repository has no remote", async () => {
    const dir = await makeRepo();
    const result = await createGitRemoteOps().push(dir);
    expect(result.ok ? "ok" : result.error.code).toBe("no-remote");
  });
});

describe("createGitRemoteOps pull requests", () => {
  function ghDouble(answers: Record<string, { code: number; stdout: string; stderr?: string }>) {
    const calls: string[][] = [];
    const gh: GhRunner = async (args) => {
      calls.push(args);
      const answer = answers[args.slice(0, 2).join(" ")] ?? { code: 1, stdout: "" };
      return { stderr: "", ...answer };
    };
    return { gh, calls };
  }

  it("reuses the open pull request for the branch", async () => {
    const { local } = await makeRemotePair();
    const { gh, calls } = ghDouble({
      "pr view": { code: 0, stdout: '{"url":"https://github.com/o/r/pull/7","state":"OPEN"}' },
    });
    const result = await createGitRemoteOps({ gh }).pullRequest(local);
    expect(result).toEqual({
      ok: true,
      value: { url: "https://github.com/o/r/pull/7", created: false },
    });
    expect(calls).toHaveLength(1);
  });

  it("pushes a branch the remote lacks, then creates the pull request", async () => {
    const { local, remote } = await makeRemotePair();
    const ops0 = createGitRemoteOps();
    await ops0.switchBranch(local, "feat/pr", true);
    await commitFile(local, "pr.txt", "p\n");
    const { gh, calls } = ghDouble({
      "pr view": { code: 1, stdout: "", stderr: "no pull requests found" },
      "pr create": {
        code: 0,
        stdout: "Warning: 1 uncommitted change\nhttps://github.com/o/r/pull/8\n",
      },
    });

    const result = await createGitRemoteOps({ gh }).pullRequest(local);

    expect(result).toEqual({
      ok: true,
      value: { url: "https://github.com/o/r/pull/8", created: true },
    });
    expect(calls.map((args) => args.slice(0, 2).join(" "))).toEqual(["pr view", "pr create"]);
    expect((await simpleGit(remote).branch()).all).toEqual(expect.arrayContaining(["feat/pr"]));
  });

  it("names gh when it is missing or signed out", async () => {
    const { local } = await makeRemotePair();
    const missing: GhRunner = async () => {
      throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
    };
    const absent = await createGitRemoteOps({ gh: missing }).pullRequest(local);
    expect(absent.ok ? "ok" : absent.error.code).toBe("no-gh");

    const { gh } = ghDouble({
      "pr create": {
        code: 4,
        stdout: "",
        stderr: "To get started with GitHub CLI, please run:  gh auth login",
      },
    });
    const signedOut = await createGitRemoteOps({ gh }).pullRequest(local);
    expect(signedOut.ok ? "ok" : signedOut.error.code).toBe("signed-out");
  });
});

describe("createGitWorktrees", () => {
  async function setup() {
    const repo = await makeRepo();
    const root = await mkdtemp(join(tmpdir(), "jarvis-worktrees-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    return { repo, root, worktrees: createGitWorktrees({ root }) };
  }

  it("makes a worktree on a new branch, outside the repository", async () => {
    const { repo, root, worktrees } = await setup();
    const made = await worktrees.create(repo, "Claude Acme/1");
    if (!made.ok) throw new Error(made.error.detail);

    expect(made.value.branch).toBe("jarvis/claude-acme-1");
    expect(made.value.path.startsWith(root)).toBe(true);
    expect(await readCheckedOut(join(made.value.path, "kept.txt"))).toBe("one\ntwo\nthree\n");
    // The main checkout is untouched: same branch, nothing new in it.
    expect((await simpleGit(repo).status()).isClean()).toBe(true);
  });

  /** A repo with `origin` having a PR branch; returns the origin and the branch's head sha. */
  async function withPrBranch(repo: string, branch = "feat/x") {
    const origin = await makeRepo();
    await simpleGit(origin).checkoutLocalBranch(branch);
    await commitFile(origin, "pr.txt", "p\n");
    const sha = (await simpleGit(origin).revparse(["HEAD"])).trim();
    await simpleGit(origin).checkout("main");
    await simpleGit(repo).addRemote("origin", origin);
    return { origin, sha };
  }
  const advance = async (origin: string, branch: string, name: string): Promise<string> => {
    await simpleGit(origin).checkout(branch);
    await commitFile(origin, name, "n\n");
    const sha = (await simpleGit(origin).revparse(["HEAD"])).trim();
    await simpleGit(origin).checkout("main");
    return sha;
  };

  it("checkout uses the main checkout only when it is on the branch at the sha", async () => {
    const { repo, worktrees } = await setup();
    const { sha } = await withPrBranch(repo);
    await simpleGit(repo).fetch("origin");
    await simpleGit(repo).checkout(["-b", "feat/x", "origin/feat/x"]);
    expect(await worktrees.checkout(repo, "feat/x", sha)).toEqual({
      ok: true,
      value: { path: repo, branch: "feat/x" },
    });
  });

  it("checkout makes a worktree on the fetched PR head", async () => {
    const { repo, root, worktrees } = await setup();
    const { sha } = await withPrBranch(repo);
    const out = await worktrees.checkout(repo, "feat/x", sha);
    if (!out.ok) throw new Error(out.error.detail);
    expect(out.value.branch).toBe("feat/x");
    expect(out.value.path.startsWith(await realpath(root))).toBe(true);
    expect(await readCheckedOut(join(out.value.path, "pr.txt"))).toBe("p\n");
  });

  it("checkout does not return the main checkout when it is on another commit of main", async () => {
    const { repo, worktrees } = await setup();
    const { sha } = await withPrBranch(repo, "main2");
    // The PR claims head name "main" at another sha: refused, not the user's main checkout.
    const out = await worktrees.checkout(repo, "main", sha);
    expect(out.ok ? "ok" : out.error.code).toBe("pr-head-mismatch");
  });

  it("checkout refuses a head whose origin branch is at a different sha", async () => {
    const { repo, origin, worktrees } = await setup().then(async (x) => ({
      ...x,
      ...(await withPrBranch(x.repo)),
    }));
    const other = await advance(origin, "feat/x", "later.txt");
    const stale = "0".repeat(40);
    const out = await worktrees.checkout(repo, "feat/x", stale);
    expect(out.ok ? "ok" : out.error.code).toBe("pr-head-mismatch");
    expect(other).not.toBe(stale);
  });

  it("a second checkout of the same branch reuses the worktree", async () => {
    const { repo, worktrees } = await setup();
    const { sha } = await withPrBranch(repo);
    const first = await worktrees.checkout(repo, "feat/x", sha);
    const second = await worktrees.checkout(repo, "feat/x", sha);
    if (!first.ok || !second.ok) throw new Error("expected both to succeed");
    expect(second.value.path).toBe(first.value.path);
  });

  it("branches whose names slugify alike get distinct worktrees", async () => {
    const { repo, worktrees } = await setup();
    const { origin, sha } = await withPrBranch(repo, "feat/x");
    await simpleGit(origin).checkout(["-b", "feat-x", "main"]);
    await commitFile(origin, "other.txt", "o\n");
    const sha2 = (await simpleGit(origin).revparse(["HEAD"])).trim();
    await simpleGit(origin).checkout("main");
    const a = await worktrees.checkout(repo, "feat/x", sha);
    const b = await worktrees.checkout(repo, "feat-x", sha2);
    if (!a.ok || !b.ok) throw new Error("expected both to succeed");
    expect(a.value.path).not.toBe(b.value.path);
  });

  it("checkout fast-forwards a stale local branch to the PR head", async () => {
    const { repo, origin, worktrees } = await setup().then(async (x) => ({
      ...x,
      ...(await withPrBranch(x.repo)),
    }));
    const first = await worktrees.checkout(
      repo,
      "feat/x",
      (await simpleGit(origin).revparse(["feat/x"])).trim(),
    );
    if (!first.ok) throw new Error(first.error.detail);
    const newer = await advance(origin, "feat/x", "newer.txt");
    // Reused worktree is clean and behind: moved up.
    const again = await worktrees.checkout(repo, "feat/x", newer);
    if (!again.ok) throw new Error(again.error.detail);
    expect(again.value.path).toBe(first.value.path);
    expect(await readCheckedOut(join(again.value.path, "newer.txt"))).toBe("n\n");
  });

  it("checkout fast-forwards a stale local branch that is checked out nowhere", async () => {
    const { repo, origin, worktrees } = await setup().then(async (x) => ({
      ...x,
      ...(await withPrBranch(x.repo)),
    }));
    await simpleGit(repo).fetch("origin");
    await simpleGit(repo).branch(["feat/x", "origin/feat/x"]);
    const newer = await advance(origin, "feat/x", "newer.txt");
    const out = await worktrees.checkout(repo, "feat/x", newer);
    if (!out.ok) throw new Error(out.error.detail);
    expect((await simpleGit(repo).revparse(["feat/x"])).trim()).toBe(newer);
  });

  it("checkout refuses a diverged local branch", async () => {
    const { repo, origin, worktrees } = await setup().then(async (x) => ({
      ...x,
      ...(await withPrBranch(x.repo)),
    }));
    await simpleGit(repo).fetch("origin");
    await simpleGit(repo).checkoutBranch("scratch", "origin/feat/x");
    await commitFile(repo, "mine.txt", "m\n");
    await simpleGit(repo).branch(["feat/x", "scratch"]);
    await simpleGit(repo).checkout("main");
    const newer = await advance(origin, "feat/x", "newer.txt");
    const out = await worktrees.checkout(repo, "feat/x", newer);
    expect(out.ok ? "ok" : out.error.code).toBe("branch-diverged");
  });

  it("checkout refuses a dirty worktree it would have to move", async () => {
    const { repo, origin, worktrees } = await setup().then(async (x) => ({
      ...x,
      ...(await withPrBranch(x.repo)),
    }));
    const first = await worktrees.checkout(
      repo,
      "feat/x",
      (await simpleGit(origin).revparse(["feat/x"])).trim(),
    );
    if (!first.ok) throw new Error(first.error.detail);
    await writeFile(join(first.value.path, "pr.txt"), "dirty\n", "utf8");
    const newer = await advance(origin, "feat/x", "newer.txt");
    const out = await worktrees.checkout(repo, "feat/x", newer);
    expect(out.ok ? "ok" : out.error.code).toBe("worktree-dirty");
  });

  it("checkout: a failed fetch is refused unless the local branch is already at the sha", async () => {
    const { repo, worktrees } = await setup();
    const sha = (await simpleGit(repo).revparse(["HEAD"])).trim();
    // No origin at all: fetch fails.
    await simpleGit(repo).branch(["feat/y"]);
    const ok = await worktrees.checkout(repo, "feat/y", sha);
    expect(ok.ok).toBe(true);
    const bad = await worktrees.checkout(repo, "feat/z", sha);
    expect(bad.ok ? "ok" : bad.error.code).toBe("fetch-failed");
  });

  it.each(["--x", "a..b", "+x", "@{-1}", "a@{1}", ""])("checkout refuses %j", async (name) => {
    const { repo, worktrees } = await setup();
    const out = await worktrees.checkout(repo, name, "0".repeat(40));
    expect(out.ok ? "ok" : out.error.code).toBe("invalid-branch");
  });

  it("runs a project configured as a subdirectory in the same subdirectory", async () => {
    const { repo, worktrees } = await setup();
    await mkdir(join(repo, "app"));
    await writeFile(join(repo, "app", "x.ts"), "x\n", "utf8");
    await simpleGit(repo).add(["app/x.ts"]);
    await simpleGit(repo).commit("app");

    const made = await worktrees.create(join(repo, "app"), "s");
    if (!made.ok) throw new Error(made.error.detail);
    expect(made.value.path.endsWith(join("-s", "app"))).toBe(true);
  });

  // macOS reaches its temp directory through the /var -> /private/var link
  // and Windows through 8.3 short names; git reports the other spelling. A
  // symlinked path is the same mismatch on any platform.
  it("makes the worktree when the repository is reached through another spelling", async () => {
    const { repo, root, worktrees } = await setup();
    const linkDir = await mkdtemp(join(tmpdir(), "jarvis-link-"));
    cleanups.push(() => rm(linkDir, { recursive: true, force: true }));
    const linked = join(linkDir, "repo");
    await symlink(repo, linked, "junction");

    const made = await worktrees.create(linked, "s");
    if (!made.ok) throw new Error(made.error.detail);
    expect(made.value.path.startsWith(root)).toBe(true);
    const found = await worktrees.info(made.value.path);
    expect(found.ok && found.value !== null).toBe(true);
  });

  it("knows a worktree from a main checkout", async () => {
    const { repo, worktrees } = await setup();
    const made = await worktrees.create(repo, "s");
    if (!made.ok) throw new Error(made.error.detail);

    expect(await worktrees.info(repo)).toEqual({ ok: true, value: null });
    const found = await worktrees.info(made.value.path);
    if (!found.ok || found.value === null) throw new Error("expected a worktree");
    expect(found.value).toMatchObject({ branch: "jarvis/s", baseBranch: "main" });
    expect(await realpath(found.value.base)).toBe(await realpath(repo));
  });

  it("merges a worktree's commits back into the main checkout", async () => {
    const { repo, worktrees } = await setup();
    const made = await worktrees.create(repo, "s");
    if (!made.ok) throw new Error(made.error.detail);
    await commitFile(made.value.path, "feature.txt", "f\n");

    expect(await worktrees.mergeBack(made.value.path)).toEqual({
      ok: true,
      value: { into: "main" },
    });
    expect(await readCheckedOut(join(repo, "feature.txt"))).toBe("f\n");
  });

  it("refuses to merge over uncommitted work on either side", async () => {
    const { repo, worktrees } = await setup();
    const made = await worktrees.create(repo, "s");
    if (!made.ok) throw new Error(made.error.detail);

    await writeFile(join(made.value.path, "kept.txt"), "wip\n", "utf8");
    const fromDirtyWorktree = await worktrees.mergeBack(made.value.path);
    expect(fromDirtyWorktree.ok ? "ok" : fromDirtyWorktree.error.code).toBe("worktree-dirty");

    await simpleGit(made.value.path).checkout(["--", "kept.txt"]);
    await writeFile(join(repo, "kept.txt"), "local\n", "utf8");
    const intoDirtyBase = await worktrees.mergeBack(made.value.path);
    expect(intoDirtyBase.ok ? "ok" : intoDirtyBase.error.code).toBe("base-dirty");
  });

  it("backs a conflicting merge out completely", async () => {
    const { repo, worktrees } = await setup();
    const made = await worktrees.create(repo, "s");
    if (!made.ok) throw new Error(made.error.detail);
    await commitFile(made.value.path, "kept.txt", "theirs\n");
    await commitFile(repo, "kept.txt", "ours\n");

    const result = await worktrees.mergeBack(made.value.path);
    expect(result.ok ? "ok" : result.error.code).toBe("conflict");
    const status = await simpleGit(repo).status();
    expect(status.conflicted).toEqual([]);
    expect(status.isClean()).toBe(true);
  });

  it("removes a clean worktree and keeps its branch, but not one with work in it", async () => {
    const { repo, worktrees } = await setup();
    const made = await worktrees.create(repo, "s");
    if (!made.ok) throw new Error(made.error.detail);

    await writeFile(join(made.value.path, "kept.txt"), "wip\n", "utf8");
    const dirty = await worktrees.remove(made.value.path);
    expect(dirty.ok ? "ok" : dirty.error.code).toBe("worktree-dirty");

    await simpleGit(made.value.path).checkout(["--", "kept.txt"]);
    expect(await worktrees.remove(made.value.path)).toEqual({ ok: true, value: null });
    expect((await simpleGit(repo).branchLocal()).all).toEqual(expect.arrayContaining(["jarvis/s"]));
  });

  it("answers rather than throwing for a directory that is no repository", async () => {
    const { root, worktrees } = await setup();
    const made = await worktrees.create(root, "s");
    expect(made.ok ? "ok" : made.error.code).toBe("not-a-repo");
    expect(await worktrees.info(root)).toEqual({ ok: true, value: null });
  });
});
