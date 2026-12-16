import { constants as bufferConstants } from "node:buffer";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { gitSupportsReftable } from "../git/installation.js";
import { GitError, runGit } from "../git/run.js";

import {
  CommitReadError,
  searchFirstParentLine,
  listFirstParentLineAbove,
  listAncestryPath,
  findMissingCommits,
  computeCombinedDiffPatchId,
  computePatchIds,
  computeReversePatchIds,
  findReachable,
  HISTORY_MAX_OUTPUT_BYTES,
  InvalidRevisionError,
  isAncestor,
  listCommitsBetween,
  listFirstParentLine,
  loadReachableSet,
  mergeBases,
  readCommitGraph,
  readCommits,
  readDatedCommitGraph,
  readMergeResolutionDiff,
  readMergeResolutions,
  classifyCommitReadError,
} from "./commit-reads.js";
import { createMirror, fetchMirror } from "./mirror-git.js";
import type { RefFormat } from "./mirror-git.js";

// Jarvis: the platform each timed git run is given, kept apart so PT's assertions stay as they are.
const timedGitPlatforms = vi.hoisted(() => [] as Array<NodeJS.Platform | undefined>);

// Records the platform of each timed run; the real git still runs.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  const record = (options: { timeoutMilliseconds?: number; platform?: NodeJS.Platform } = {}) => {
    if (options.timeoutMilliseconds !== undefined) {
      timedGitPlatforms.push(options.platform);
    }
  };
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      record(args[1]);
      return actual.runGit(...args);
    },
    runGitPipeline: (...args: Parameters<typeof actual.runGitPipeline>) => {
      record(args[2]);
      return actual.runGitPipeline(...args);
    },
  };
});

const LARGE_LINE_LENGTH = 3000;
const MISSING_SHA = "1".repeat(40);
const LONG_LINES = Array.from({ length: 200 }, (_, i) => `long line ${i}`);
// Patience and myers cut this change differently, so a diff of it shows which one ran.
const BLOCK_BEFORE = "x\ny\nz\nunique\nx\ny\nz\ntail1\nx\ny\nz\n";
const BLOCK_AFTER = "unique\nx\ny\nz\nx\ny\nz\nother\nx\ny\nz\ntail1\n";
const SHARED_LINES = `${Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n")}\n`;

const reftableAvailable = await gitSupportsReftable();
const refFormats: RefFormat[] = reftableAvailable ? ["files", "reftable"] : ["files"];

const patchIdOf = async (path: string, sha: string): Promise<string> => {
  const result = (await computePatchIds(path, [sha])).get(sha);
  if (result?.kind !== "patch") {
    throw new Error(`Expected a patch-id for ${sha}, got ${JSON.stringify(result)}`);
  }
  return result.patchId;
};

const findRealGit = async (): Promise<string> => {
  const candidates = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => join(directory, "git"));
  const found = await Promise.all(
    candidates.map((candidate) =>
      lstat(candidate).then(
        () => true,
        () => false,
      ),
    ),
  );
  const realGit = candidates[found.indexOf(true)];
  if (realGit === undefined) {
    throw new Error("git not found on PATH");
  }
  return realGit;
};

describe("commit reads", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let mirror: string;
  const shas: Record<string, string> = {};
  const sha = (name: string): string => {
    const value = shas[name];
    if (value === undefined) {
      throw new Error(`No fixture commit called ${name}`);
    }
    return value;
  };

  const newMirror = async (name: string, refFormat?: RefFormat) => {
    const path = join(workspace, "mirrors", `${name}.git`);
    await createMirror({
      path,
      remoteUrl: fixture.dir,
      refFormat,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    await fetchMirror({ path, timeoutMilliseconds: 60_000 });
    return path;
  };

  // Raw objects, so a test can hold what `git commit` would refuse or clean up.
  let rawCount = 0;
  const rawCommit = async (branch: string, body: Buffer | string): Promise<string> => {
    const file = join(workspace, `raw-commit-${rawCount++}`);
    await writeFile(file, body);
    const commit = await fixture.git(["hash-object", "-t", "commit", "-w", "--literally", file]);
    await fixture.git(["update-ref", `refs/heads/${branch}`, commit]);
    return commit;
  };

  const conflictingMerge = async (other: string, resolved: string, message: string) => {
    await fixture.git(["merge", "--no-ff", "-m", message, other]).catch(() => undefined);
    await writeFile(join(fixture.dir, "conflict.txt"), resolved);
    await fixture.git(["add", "conflict.txt"]);
    await fixture.git(["commit", "--quiet", "-m", message]);
    return fixture.git(["rev-parse", "HEAD"]);
  };

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-commit-reads-"));
    fixture = await createFixtureRepo();
    const commit: FixtureRepo["commit"] = (...args) => fixture.commit(...args);
    const onBranch = async (name: string, from = "master") => {
      await fixture.checkout(from);
      await fixture.branch(name);
    };

    shas.root = await commit("initial", {
      "shared.txt": SHARED_LINES,
      "conflict.txt": "one\ntwo\n",
      "mode.sh": "echo hello\n",
      "moved.txt": "moved content\nmore\n",
      "binary.dat": "\0one",
      "latin.txt": "plain\n",
    });

    // Plain feature, and copies of its commits.
    await onBranch("feature/plain");
    shas.plain1 = await commit("plain one", {
      "shared.txt": SHARED_LINES.replace("line 20", "plain one"),
    });
    shas.plain2 = await commit("plain two", { "plain.txt": "plain two\n" });
    shas.plain3 = await commit("plain three", { "plain3.txt": "plain three\n" });

    await onBranch("copies");
    shas.offset = await commit("shifts lines", { "shared.txt": `new first\n${SHARED_LINES}` });
    shas.picked = await fixture.cherryPick(sha("plain1"));
    shas.pickedTwo = await fixture.cherryPick(sha("plain2"));

    await onBranch("rebased", "feature/plain");
    await fixture.git(["rebase", "--quiet", sha("offset")]);

    await onBranch("different");
    shas.different = await commit("same subject, other change", {
      "shared.txt": SHARED_LINES.replace("line 20", "another change"),
    });

    // Shapes that can silently change a patch-id.
    await onBranch("shapes");
    shas.empty = await commit("empty", {});
    await fixture.git(["mv", "moved.txt", "renamed.txt"]);
    shas.rename = await commit("rename", {});
    await chmod(join(fixture.dir, "mode.sh"), 0o755);
    await fixture.git(["update-index", "--chmod=+x", "mode.sh"]);
    shas.modeOn = await commit("mode on", {});
    await chmod(join(fixture.dir, "mode.sh"), 0o644);
    await fixture.git(["update-index", "--chmod=-x", "mode.sh"]);
    shas.modeOff = await commit("mode off", {});
    shas.binaryOne = await commit("binary one", { "binary.dat": "\0two" });
    shas.binaryTwo = await commit("binary two", { "binary.dat": "\0three" });
    shas.notIndented = await commit("not indented", { "indent.txt": "z()\n" });
    await fixture.git(["rm", "--quiet", "indent.txt"]);
    await commit("remove not indented", {});
    shas.indented = await commit("indented", { "indent.txt": "    z()\n" });
    await fixture.git(["rm", "--quiet", "indent.txt"]);
    await commit("remove indented", {});
    shas.noFinalNewline = await commit("no final newline", { "newline.txt": "added" });
    await fixture.git(["rm", "--quiet", "newline.txt"]);
    await commit("remove no final newline", {});
    shas.finalNewline = await commit("final newline", { "newline.txt": "added\n" });
    await commit("blank context, before", { "blank.txt": "one\n\ntwo\n" });
    shas.blankContext = await commit("blank context", { "blank.txt": "one\n\ntwo changed\n" });
    await writeFile(join(fixture.dir, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    shas.notUtf8 = await commit("bytes that are not UTF-8", {});
    await writeFile(join(fixture.dir, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe8, 0x0a]));
    shas.notUtf8Other = await commit("other bytes that are not UTF-8", {});
    shas.unicodePath = await commit("path outside ASCII", { "café.txt": "path\n" });
    shas.lookalike = await commit("file content that looks like a patch-id header", {
      "lookalike.txt": `commit ${MISSING_SHA}\ndiff --git a/x b/x\n${MISSING_SHA}\nFrom ${MISSING_SHA}\n`,
    });
    shas.afterLookalike = await commit("after the lookalike", { "after.txt": "after\n" });

    // Merges: clean, by hand, modify/delete, rename, octopus.
    await onBranch("merge/side");
    shas.conflictSide = await commit("side", { "conflict.txt": "one\nside\n" });
    await onBranch("merge/other");
    shas.conflictOther = await commit("other", { "conflict.txt": "one\nother\n" });
    await onBranch("merge/resolved", "merge/other");
    shas.resolved = await conflictingMerge("merge/side", "one\nresolved\n", "resolved by hand");
    await onBranch("merge/resolved-again", "merge/other");
    shas.resolvedAgain = await conflictingMerge("merge/side", "one\nresolved\n", "same again");
    await onBranch("merge/resolved-otherwise", "merge/other");
    shas.resolvedOtherwise = await conflictingMerge("merge/side", "one\nelse\n", "other answer");
    await onBranch("merge/side-copy");
    await commit("side, rewritten", { "conflict.txt": "one\nside\n" });
    await onBranch("merge/resolved-on-copy", "merge/other");
    shas.resolvedOnCopies = await conflictingMerge(
      "merge/side-copy",
      "one\nresolved\n",
      "resolved by hand, on a rewritten side",
    );

    await onBranch("merge/a");
    shas.mergeA = await commit("a", { "a.txt": "a\n" });
    await onBranch("merge/b");
    shas.mergeB = await commit("b", { "b.txt": "b\n" });
    await onBranch("merge/clean", "merge/a");
    shas.cleanMerge = await fixture.merge("merge/b", "clean merge");
    await onBranch("merge/octopus", "merge/a");
    await fixture.git(["branch", "merge/c", "master"]);
    await fixture.checkout("merge/c");
    shas.mergeC = await commit("c", { "c.txt": "c\n" });
    await fixture.checkout("merge/octopus");
    await fixture.git(["merge", "--no-ff", "--quiet", "-m", "octopus", "merge/b", "merge/c"]);
    shas.octopus = await fixture.git(["rev-parse", "HEAD"]);

    await onBranch("merge/keep", "merge/side");
    await onBranch("merge/delete");
    await fixture.git(["rm", "--quiet", "conflict.txt"]);
    shas.deleted = await commit("delete", {});
    await fixture.checkout("merge/keep");
    shas.keptOverDelete = await conflictingMerge("merge/delete", "one\nside\n", "keep the file");

    await onBranch("merge/mode", "merge/a");
    await fixture.git(["merge", "--no-ff", "--no-commit", "--quiet", "merge/b"]);
    await chmod(join(fixture.dir, "mode.sh"), 0o755);
    await fixture.git(["update-index", "--chmod=+x", "mode.sh"]);
    await fixture.git(["add", "mode.sh"]);
    await fixture.git(["commit", "--quiet", "-m", "merge that only changes a mode"]);
    shas.modeResolved = await fixture.git(["rev-parse", "HEAD"]);

    await onBranch("merge/rename-left");
    await fixture.git(["mv", "moved.txt", "left.txt"]);
    shas.renameLeft = await commit("rename on the left", {});
    await onBranch("merge/rename-clean");
    shas.renameRight = await commit("edit on the right", {
      "moved.txt": "moved content\nedited\n",
    });
    shas.renameMerge = await fixture.merge("merge/rename-left", "rename merge");

    await onBranch("merge/hand-edit", "merge/a");
    await fixture.git(["merge", "--no-ff", "--no-commit", "--quiet", "merge/b"]);
    await writeFile(join(fixture.dir, "extra.txt"), "added during the merge\n");
    await fixture.git(["add", "extra.txt"]);
    await fixture.git(["commit", "--quiet", "-m", "merge with a hand edit"]);
    shas.handEdit = await fixture.git(["rev-parse", "HEAD"]);

    // Hand edits that differ only in whitespace.
    const handEditedMerge = async (name: string, content: string) => {
      await onBranch(`merge/edit-${name}`, "merge/a");
      await fixture.git(["merge", "--no-ff", "--no-commit", "--quiet", "merge/b"]);
      await writeFile(join(fixture.dir, "edit.txt"), content);
      await fixture.git(["add", "edit.txt"]);
      await fixture.git(["commit", "--quiet", "-m", `hand edit ${name}`]);
      return fixture.git(["rev-parse", "HEAD"]);
    };
    shas.editNotIndented = await handEditedMerge("not-indented", "z()\n");
    shas.editIndented = await handEditedMerge("indented", "    z()\n");

    // The same rename of files with different content, as a commit and inside a merge.
    const renames = async (name: string, content: string) => {
      await onBranch(`rename/${name}/base`);
      await commit("file to rename", { "to-rename.txt": content });
      await onBranch(`rename/${name}/commit`, `rename/${name}/base`);
      await fixture.git(["mv", "to-rename.txt", "renamed-away.txt"]);
      shas[`renameCommit${name}`] = await commit("rename", {});
      await onBranch(`rename/${name}/a`, `rename/${name}/base`);
      await commit("side a", { "rename-a.txt": "a\n" });
      await onBranch(`rename/${name}/b`, `rename/${name}/base`);
      await commit("side b", { "rename-b.txt": "b\n" });
      await onBranch(`rename/${name}/merge`, `rename/${name}/a`);
      await fixture.git(["merge", "--no-ff", "--no-commit", "--quiet", `rename/${name}/b`]);
      await fixture.git(["mv", "to-rename.txt", "renamed-away.txt"]);
      await fixture.git(["commit", "--quiet", "-m", "merge that renames"]);
      shas[`renameMerge${name}`] = await fixture.git(["rev-parse", "HEAD"]);
    };
    await renames("One", "alpha\nalpha two\n");
    await renames("Two", "beta\nbeta two\n");

    // A conflict and a hand edit far apart in one long file: the diff depends on its settings.
    const longFile = (middle: string, block: string) =>
      `${[...LONG_LINES.slice(0, 100), middle, ...LONG_LINES.slice(100)].join("\n")}\n${block}`;
    await onBranch("long/base");
    await commit("long file", { "long.txt": longFile("base", BLOCK_BEFORE) });
    await onBranch("long/side", "long/base");
    await commit("long side", { "long.txt": longFile("side", BLOCK_BEFORE) });
    await onBranch("long/resolved", "long/base");
    await commit("long other", { "long.txt": longFile("other", BLOCK_BEFORE) });
    await fixture.git(["merge", "--no-ff", "-m", "long", "long/side"]).catch(() => undefined);
    await writeFile(join(fixture.dir, "long.txt"), longFile("resolved", BLOCK_AFTER));
    await fixture.git(["add", "long.txt"]);
    await fixture.git(["commit", "--quiet", "-m", "long conflict resolved"]);
    shas.longResolved = await fixture.git(["rev-parse", "HEAD"]);

    // Criss-cross: each side merged the other, so there are two best common ancestors.
    await onBranch("cross/left");
    shas.crossLeft = await commit("cross left", { "cross-left.txt": "left\n" });
    await onBranch("cross/right");
    shas.crossRight = await commit("cross right", { "cross-right.txt": "right\n" });
    await onBranch("cross/left-merge", "cross/left");
    shas.crossLeftMerge = await fixture.merge("cross/right", "left takes right");
    await onBranch("cross/right-merge", "cross/right");
    shas.crossRightMerge = await fixture.merge("cross/left", "right takes left");

    // A branch with an environment branch merged in twice, and a squash of a whole branch.
    await onBranch("env");
    shas.env1 = await commit("env one", { "env1.txt": "env one\n" });
    await onBranch("feature/merged-env", "env");
    shas.own1 = await commit("own one", { "own1.txt": "own one\n" });
    await fixture.checkout("env");
    shas.env2 = await commit("env two", { "env2.txt": "env two\n" });
    await fixture.checkout("feature/merged-env");
    shas.envMerge1 = await fixture.merge("env", "merge env");
    shas.own2 = await commit("own two", { "own2.txt": "own two\n" });
    await fixture.checkout("env");
    shas.env3 = await commit("env three", { "env3.txt": "env three\n" });
    await fixture.checkout("feature/merged-env");
    shas.envMerge2 = await fixture.merge("env", "merge env again");

    await onBranch("squashed");
    await fixture.git(["merge", "--squash", "--quiet", "feature/plain"]);
    shas.squash = await commit("squash of plain", {});

    await onBranch("no-change", "feature/plain");
    await fixture.git(["revert", "--no-edit", "HEAD"]);
    shas.reverted = await fixture.git(["rev-parse", "HEAD"]);

    // A real conflicted pick: `--no-edit` keeps the comments git writes below the trailer.
    await onBranch("picks/conflicted", "merge/other");
    await fixture.git(["cherry-pick", "-x", sha("conflictSide")]).catch(() => undefined);
    await writeFile(join(fixture.dir, "conflict.txt"), "one\nboth\n");
    await fixture.git(["add", "conflict.txt"]);
    await fixture.git(["commit", "--quiet", "--no-edit"]);
    shas.conflictedPick = await fixture.git(["rev-parse", "HEAD"]);

    // Message text is anyone's text.
    await onBranch("messages");
    shas.tricky = await commit(
      [
        'subject %H %x00 | \x1f \x1e "quoted" --option',
        "",
        "body line with a separator-looking value \x1e\x1f",
        "--- not a diff",
        "commit 0000000000000000000000000000000000000000",
        "",
        `see (cherry picked from commit ${sha("plain1")}) inline, which is not a trailer`,
        "(cherry picked from commit abc1234)",
        ` (cherry picked from commit ${sha("plain1")})`,
        "",
        `(cherry picked from commit ${sha("plain1")})`,
        `(cherry picked from commit ${sha("plain2")})`,
        `(cherry picked from commit ${sha("plain2")})`,
        "Signed-off-by: Someone <someone@fixture.test>",
      ].join("\n"),
      { "tricky.txt": "tricky\n" },
      { name: 'Ana "Quote" Núñez', email: "ana+tag@fixture.test" },
    );
    const tree = await fixture.git(["rev-parse", `${sha("root")}^{tree}`]);
    const header = (rest: string) =>
      `tree ${tree}\nauthor A <a@fixture.test> 1767258000 +0300\ncommitter C <c@fixture.test> 1767261600 -0500\n${rest}`;
    shas.latinDeclared = await rawCommit(
      "raw/latin-declared",
      Buffer.concat([
        Buffer.from(header("encoding ISO-8859-1\n\n")),
        Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
      ]),
    );
    shas.latinUndeclared = await rawCommit(
      "raw/latin-undeclared",
      Buffer.concat([
        Buffer.from(header("\n")),
        Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x0a]),
        Buffer.from(`(cherry picked from commit ${sha("plain3")})\n`),
      ]),
    );
    shas.nulInMessage = await rawCommit(
      "raw/nul-in-message",
      header(`\nbefore\0after\n\n(cherry picked from commit ${sha("plain3")})\n`),
    );
    shas.emptyMessage = await rawCommit("raw/empty-message", header("\n"));
    shas.badDates = await rawCommit(
      "raw/bad-dates",
      `tree ${tree}\nauthor A <a@fixture.test> notadate +0000\ncommitter C <c@fixture.test> 1767261600 +0000\n\nbad dates\n`,
    );
    shas.badCommitDate = await rawCommit(
      "raw/bad-commit-date",
      `tree ${tree}\nparent ${sha("root")}\nauthor A <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> notadate +0000\n\nbad commit date\n`,
    );
    shas.nulInAuthor = await rawCommit(
      "raw/nul-in-author",
      `tree ${tree}\nauthor A\0B <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 1767261600 +0000\n\nnul in the author\n`,
    );
    shas.afterNasty = await rawCommit("raw/after-nasty", header("\nplain message after\n"));

    // Commit dates that disagree with the graph: the older commit is the child.
    const dated = (parents: string[], date: number, message: string) =>
      `tree ${tree}\n${parents.map((parent) => `parent ${parent}\n`).join("")}author A <a@fixture.test> ${date} +0000\ncommitter C <c@fixture.test> ${date} +0000\n\n${message}\n`;
    shas.skewBase = await rawCommit("raw/skew-base", dated([], 1000, "skew base"));
    shas.skewParent = await rawCommit("raw/skew-parent", dated([sha("skewBase")], 3000, "parent"));
    shas.skewChild = await rawCommit(
      "raw/skew-child",
      dated([sha("skewParent")], 2000, "child, dated before its parent"),
    );
    shas.skewMerge = await rawCommit(
      "raw/skew-merge",
      dated([sha("skewParent"), sha("skewChild")], 4000, "merge of both"),
    );

    // Every kind of near-miss in the final paragraph, each with its own SHA.
    const trailer = (digit: string) => `(cherry picked from commit ${digit.repeat(40)})`;
    shas.trailers = await rawCommit(
      "raw/trailers",
      header(
        [
          "",
          "subject",
          "",
          trailer("1"),
          "",
          `inline ${trailer("2")} text`,
          `before ${trailer("3")}`,
          `${trailer("4")} after`,
          ` ${trailer("5")}`,
          `joined\r${trailer("6")}`,
          `${trailer("7")}\rjoined`,
          `joined ${trailer("8")}`,
          `${trailer("9")} joined`,
          trailer("a"),
          `${trailer("b")}\r`,
          trailer("c"),
          "",
        ].join("\n"),
      ),
    );
    shas.trailersEarlier = await rawCommit(
      "raw/trailers-earlier",
      header(`\nsubject\n\n${trailer("d")}\n\nlast paragraph\n\n\n`),
    );
    shas.trailerAboveComments = await rawCommit(
      "raw/trailer-above-comments",
      header(
        `\nsubject\n\n${trailer("e")}\n\n# Conflicts:\n#\tconflict.txt\n\n# Please enter the commit message for your changes.\n#\n# On branch master\n`,
      ),
    );
    shas.trailerAboveCoAuthor = await rawCommit(
      "raw/trailer-above-co-author",
      header(
        `\nsubject\n\n${trailer("f")}\n\nCo-authored-by: Someone <someone@fixture.test>\nSigned-off-by: Someone <someone@fixture.test>\n`,
      ),
    );
    shas.trailerQuoted = await rawCommit(
      "raw/trailer-quoted",
      header(
        `\nsubject\n\nThe original message said\n${trailer("0")}\n\nThat line is only quoted here, and proves nothing.\n`,
      ),
    );
    shas.trailerAboveText = await rawCommit(
      "raw/trailer-above-text",
      header(
        `\nsubject\n\n(cherry picked from commit ${"ab".repeat(20)})\n\nordinary closing text\n`,
      ),
    );
    shas.onlyTrailersAndComments = await rawCommit(
      "raw/only-trailers-and-comments",
      header(
        `\nSigned-off-by: A <a@fixture.test>\n\n# a comment\n#\n\nCo-authored-by: B <b@fixture.test>\n\n# another comment\n`,
      ),
    );

    // Roots: one with files on another line, one with an empty tree.
    const emptyTree = await fixture.git(["hash-object", "-t", "tree", "-w", "/dev/null"]);
    shas.emptyRoot = await fixture.git(["commit-tree", "-m", "empty root", emptyTree]);
    await fixture.git(["update-ref", "refs/heads/roots/empty", sha("emptyRoot")]);
    await fixture.git(["switch", "--quiet", "--orphan", "roots/files"]);
    shas.fileRoot = await commit("root with files", { "unrelated.txt": "unrelated\n" });

    // Valid ref name that looks like an option: it must work, as a ref, never as an option.
    await fixture.git(["update-ref", "refs/heads/-dash", sha("plain2")]);

    // A long line, written in one go.
    const parts: string[] = [
      `commit refs/heads/large\ncommitter F <f@fixture.test> 1767258000 +0000\ndata 3\none\nfrom ${sha("root")}\nM 100644 inline large.txt\ndata 2\n0\n`,
    ];
    for (let i = 1; i < LARGE_LINE_LENGTH; i++) {
      const content = `${i}\n`;
      parts.push(
        `commit refs/heads/large\ncommitter F <f@fixture.test> ${1767258000 + i} +0000\ndata 3\nnum\nM 100644 inline large.txt\ndata ${content.length}\n${content}\n`,
      );
    }
    await runGit(["fast-import", "--quiet"], { cwd: fixture.dir, input: parts.join("") });

    await fixture.git(["switch", "--quiet", "--force", "master"]);

    mirror = await newMirror("main");
  }, 120_000);

  afterAll(async () => {
    try {
      await fixture?.dispose();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Puts a logging git first on PATH for the length of `run`, to see which processes it starts.
  const countingGitCalls = async <T>(run: () => Promise<T>) => {
    const binDirectory = await mkdtemp(join(workspace, "counting-git-"));
    const log = join(binDirectory, "calls.log");
    const wrapper = join(binDirectory, "git");
    const realGit = await findRealGit();
    await writeFile(
      wrapper,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${realGit}' "$@"\n`,
    );
    await chmod(wrapper, 0o755);
    vi.stubEnv("PATH", `${binDirectory}${delimiter}${process.env.PATH ?? ""}`);
    const result = await run();
    vi.unstubAllEnvs();
    return { result, calls: (await readFile(log, "utf8")).trim().split("\n") };
  };

  describe("readCommits", () => {
    it("reads every field of a plain commit", async () => {
      const { commits, missing } = await readCommits(mirror, [sha("plain2")]);
      const dates = await fixture.git(["log", "-1", "--format=%at %ct", sha("plain2")]);
      const [authored = "", committed = ""] = dates.split(" ");
      expect(missing).toEqual([]);
      expect(commits.get(sha("plain2"))).toEqual({
        sha: sha("plain2"),
        parents: [sha("plain1")],
        authorName: "Fixture Dev",
        authorEmail: "dev@fixture.test",
        authoredAt: new Date(Number(authored) * 1000).toISOString(),
        committedAt: new Date(Number(committed) * 1000).toISOString(),
        subject: "plain two",
        cherryPickedFrom: [],
        messageOmitted: false,
      });
    });

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "reads a large batch in a few processes, in the order asked for",
      {
        timeout: 60_000,
      },
      async () => {
        const { commits: line } = await listFirstParentLine(mirror, "refs/heads/large");
        const { result, calls } = await countingGitCalls(() => readCommits(mirror, line));
        expect([...result.commits.keys()]).toEqual(line);
        // One to sort out what's there, then one per batch of 2000.
        expect(calls).toHaveLength(3);
      },
    );

    describe("with a message larger than a read can hold", () => {
      const SEVENTY_MB = 70 * 1000 * 1000;
      let path: string;
      let bigBody: string;
      let bigSubject: string;
      let notUtf8Subject: string;
      let notUtf8Author: string;

      const rawInMirror = async (body: Buffer | string) => {
        const file = join(workspace, `big-commit-${rawCount++}`);
        await writeFile(file, body);
        return runGit([
          `--git-dir=${path}`,
          "hash-object",
          "-t",
          "commit",
          "-w",
          "--literally",
          file,
        ]);
      };

      beforeAll(async () => {
        path = await newMirror("big-message");
        const tree = await runGit([`--git-dir=${path}`, "rev-parse", `${sha("root")}^{tree}`]);
        const people = `tree ${tree}\nauthor A <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 1767261600 +0000\n\n`;
        bigBody = await rawInMirror(
          `${people}short subject\n\n${"x".repeat(SEVENTY_MB)}\n\n(cherry picked from commit ${sha("plain1")})\n`,
        );
        bigSubject = await rawInMirror(`${people}${"y".repeat(SEVENTY_MB)}\n`);
        const latinBytes = Buffer.alloc(SEVENTY_MB, 0xe9);
        notUtf8Subject = await rawInMirror(
          Buffer.concat([Buffer.from(people), latinBytes, Buffer.from("\n")]),
        );
        notUtf8Author = await rawInMirror(
          Buffer.concat([
            Buffer.from(`tree ${tree}\nauthor `),
            latinBytes,
            Buffer.from(
              ` <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 1767261600 +0000\n\nlatin author\n`,
            ),
          ]),
        );
      }, 60_000);

      // POSIX only: counts git calls through a #!/bin/sh wrapper.
      it.skipIf(process.platform === "win32")(
        "answers it and the normal commit beside it",
        { timeout: 60_000 },
        async () => {
          const { result, calls } = await countingGitCalls(() =>
            readCommits(path, [sha("plain2"), bigBody, sha("plain3")]),
          );
          expect([...result.commits.keys()]).toEqual([sha("plain2"), bigBody, sha("plain3")]);
          expect(result.commits.get(sha("plain2"))).toMatchObject({
            subject: "plain two",
            messageOmitted: false,
          });
          expect(result.commits.get(sha("plain3"))?.messageOmitted).toBe(false);
          expect(result.commits.get(bigBody)).toMatchObject({
            sha: bigBody,
            authorName: "A",
            authorEmail: "a@fixture.test",
            subject: "short subject",
            cherryPickedFrom: [],
            messageOmitted: true,
          });
          // cat-file, the whole batch, [plain2, big], [plain3], plain2, big, big without its message.
          expect(calls.length).toBeLessThanOrEqual(7);
        },
      );

      it("cuts a subject too large to read", { timeout: 60_000 }, async () => {
        const { commits } = await readCommits(path, [bigSubject]);
        const commit = commits.get(bigSubject);
        expect(commit?.messageOmitted).toBe(true);
        expect(commit?.subject.length).toBeLessThan(2000);
        expect(commit?.subject.startsWith("yyy")).toBe(true);
      });

      // Git won't cut bytes that aren't UTF-8, so the cut read overflows as well.
      it.each([
        ["subject", () => notUtf8Subject],
        ["author", () => notUtf8Author],
      ])(
        "answers an oversized %s that is not UTF-8, and the commits beside it",
        { timeout: 60_000 },
        async (_field, odd) => {
          const { commits } = await readCommits(path, [sha("plain2"), odd(), sha("plain3")]);
          expect([...commits.keys()]).toEqual([sha("plain2"), odd(), sha("plain3")]);
          expect(commits.get(sha("plain2"))).toMatchObject({
            sha: sha("plain2"),
            parents: [sha("plain1")],
            authorName: "Fixture Dev",
            subject: "plain two",
            messageOmitted: false,
          });
          expect(commits.get(sha("plain3"))).toMatchObject({
            sha: sha("plain3"),
            parents: [sha("plain2")],
            authorName: "Fixture Dev",
            subject: "plain three",
            messageOmitted: false,
          });
          expect(commits.get(odd())).toEqual({
            sha: odd(),
            parents: [],
            authorName: "",
            authorEmail: "",
            authoredAt: new Date(1767258000 * 1000).toISOString(),
            committedAt: new Date(1767261600 * 1000).toISOString(),
            subject: "",
            cherryPickedFrom: [],
            messageOmitted: true,
          });
        },
      );
    });

    it("reads trailers only from whole lines of the final paragraph", async () => {
      const { commits } = await readCommits(mirror, [sha("trailers"), sha("trailersEarlier")]);
      expect(commits.get(sha("trailers"))?.cherryPickedFrom).toEqual([
        "a".repeat(40),
        "b".repeat(40),
        "c".repeat(40),
      ]);
      expect(commits.get(sha("trailersEarlier"))?.cherryPickedFrom).toEqual([]);
    });

    it("reads the trailer of a conflicted cherry-pick -x committed with --no-edit", async () => {
      // Without git's own comments below the trailer, this test wouldn't show anything.
      const message = await fixture.git(["log", "-1", "--format=%B", sha("conflictedPick")]);
      expect(message).toMatch(/\n\n# Conflicts:\n#\tconflict\.txt/u);
      const { commits } = await readCommits(mirror, [sha("conflictedPick")]);
      expect(commits.get(sha("conflictedPick"))?.cherryPickedFrom).toEqual([sha("conflictSide")]);
    });

    it("reads a trailer above the comments commit.cleanup=whitespace keeps", async () => {
      const { commits } = await readCommits(mirror, [sha("trailerAboveComments")]);
      expect(commits.get(sha("trailerAboveComments"))?.cherryPickedFrom).toEqual(["e".repeat(40)]);
    });

    it("reads a trailer above a separate paragraph of other trailers", async () => {
      const { commits } = await readCommits(mirror, [sha("trailerAboveCoAuthor")]);
      expect(commits.get(sha("trailerAboveCoAuthor"))?.cherryPickedFrom).toEqual(["f".repeat(40)]);
    });

    it("does not read a trailer quoted in a paragraph followed by prose", async () => {
      const { commits } = await readCommits(mirror, [sha("trailerQuoted")]);
      expect(commits.get(sha("trailerQuoted"))?.cherryPickedFrom).toEqual([]);
    });

    it("does not read a trailer in a paragraph followed by ordinary text", async () => {
      const { commits } = await readCommits(mirror, [sha("trailerAboveText")]);
      expect(commits.get(sha("trailerAboveText"))?.cherryPickedFrom).toEqual([]);
    });

    it("reads nothing from a message of only trailers and comments", async () => {
      const { commits } = await readCommits(mirror, [sha("onlyTrailersAndComments")]);
      expect(commits.get(sha("onlyTrailersAndComments"))).toMatchObject({
        subject: "Signed-off-by: A <a@fixture.test>",
        cherryPickedFrom: [],
      });
    });

    it("keeps the commits after one with a NUL in its author", async () => {
      const { commits } = await readCommits(mirror, [sha("nulInAuthor"), sha("afterNasty")]);
      expect(commits.get(sha("nulInAuthor"))?.subject).toBe("nul in the author");
      expect(commits.get(sha("afterNasty"))?.subject).toBe("plain message after");
    });

    it("gives author and committer dates in UTC, whatever zone the commit used", async () => {
      const { commits } = await readCommits(mirror, [sha("latinDeclared")]);
      const commit = commits.get(sha("latinDeclared"));
      expect(commit?.authoredAt).toBe(new Date(1767258000 * 1000).toISOString());
      expect(commit?.committedAt).toBe(new Date(1767261600 * 1000).toISOString());
    });

    it("reports both parents of a merge and none for a root, in parent order", async () => {
      const { commits } = await readCommits(mirror, [sha("cleanMerge"), sha("root")]);
      expect(commits.get(sha("cleanMerge"))?.parents).toEqual([sha("mergeA"), sha("mergeB")]);
      expect(commits.get(sha("root"))?.parents).toEqual([]);
    });

    it("reads the trailer cherry-pick -x wrote", async () => {
      const { commits } = await readCommits(mirror, [sha("picked")]);
      expect(commits.get(sha("picked"))?.cherryPickedFrom).toEqual([sha("plain1")]);
    });

    it("keeps tricky message text out of the fields, and takes only whole-line trailers", async () => {
      const { commits } = await readCommits(mirror, [sha("tricky"), sha("plain3")]);
      const commit = commits.get(sha("tricky"));
      expect(commit?.subject).toBe('subject %H %x00 | \x1f \x1e "quoted" --option');
      expect(commit?.authorName).toBe('Ana "Quote" Núñez');
      expect(commit?.authorEmail).toBe("ana+tag@fixture.test");
      expect(commit?.cherryPickedFrom).toEqual([sha("plain1"), sha("plain2")]);
      expect(commits.get(sha("plain3"))?.subject).toBe("plain three");
    });

    it("decodes a declared encoding and survives undeclared bytes", async () => {
      const { commits } = await readCommits(mirror, [
        sha("latinDeclared"),
        sha("latinUndeclared"),
        sha("plain3"),
      ]);
      expect(commits.get(sha("latinDeclared"))?.subject).toBe("café");
      const undeclared = commits.get(sha("latinUndeclared"));
      expect(undeclared?.subject).toBe("caf�");
      expect(undeclared?.cherryPickedFrom).toEqual([sha("plain3")]);
      expect(commits.get(sha("plain3"))?.subject).toBe("plain three");
    });

    it("cuts a message at a NUL without shifting the next commit", async () => {
      const { commits } = await readCommits(mirror, [
        sha("nulInMessage"),
        sha("emptyMessage"),
        sha("afterNasty"),
      ]);
      expect(commits.get(sha("nulInMessage"))?.subject).toBe("before");
      expect(commits.get(sha("emptyMessage"))?.subject).toBe("");
      expect(commits.get(sha("afterNasty"))?.subject).toBe("plain message after");
    });

    it("reports a date git cannot read as undefined", async () => {
      const { commits } = await readCommits(mirror, [sha("badDates")]);
      const commit = commits.get(sha("badDates"));
      expect(commit?.authoredAt).toBeUndefined();
      expect(commit?.committedAt).toBe(new Date(1767261600 * 1000).toISOString());
    });

    it("answers the rest of the batch and lists what is missing or not a commit", async () => {
      const tree = await runGit([`--git-dir=${mirror}`, "rev-parse", `${sha("root")}^{tree}`]);
      const { commits, missing } = await readCommits(mirror, [
        sha("plain1"),
        MISSING_SHA,
        tree,
        sha("plain2"),
      ]);
      expect([...commits.keys()]).toEqual([sha("plain1"), sha("plain2")]);
      expect(missing).toEqual([MISSING_SHA, tree]);
    });

    it("handles duplicates and an empty list", async () => {
      const { commits } = await readCommits(mirror, [sha("plain1"), sha("plain1")]);
      expect(commits.size).toBe(1);
      await expect(readCommits(mirror, [])).resolves.toEqual({ commits: new Map(), missing: [] });
    });
  });

  describe.each(refFormats)("history reads on a %s mirror", (refFormat) => {
    let path: string;

    beforeAll(async () => {
      path = await newMirror(`history-${refFormat}`, refFormat);
      expect(await runGit([`--git-dir=${path}`, "rev-parse", "--show-ref-format"])).toBe(refFormat);
    });

    it("walks the first-parent line, newest first, by SHA or by ref", async () => {
      const expected = [
        sha("envMerge2"),
        sha("own2"),
        sha("envMerge1"),
        sha("own1"),
        sha("env1"),
        sha("root"),
      ];
      const bySha = await listFirstParentLine(path, sha("envMerge2"));
      expect(bySha).toEqual({ commits: expected, reachedUntil: false });
      const byRef = await listFirstParentLine(path, "refs/heads/feature/merged-env");
      expect(byRef).toEqual({ commits: expected, reachedUntil: false });
    });

    it("stops at a commit on the line, without including it", async () => {
      await expect(
        listFirstParentLine(path, "refs/heads/feature/merged-env", { until: sha("envMerge1") }),
      ).resolves.toEqual({ commits: [sha("envMerge2"), sha("own2")], reachedUntil: true });
    });

    it("walks the whole line and says so when the stop commit is not on it", async () => {
      // env2 is reachable, through a merge's other parent, but isn't on the first-parent line.
      await expect(
        listFirstParentLine(path, "refs/heads/feature/merged-env", { until: sha("env2") }),
      ).resolves.toEqual({
        commits: [
          sha("envMerge2"),
          sha("own2"),
          sha("envMerge1"),
          sha("own1"),
          sha("env1"),
          sha("root"),
        ],
        reachedUntil: false,
      });
    });

    it("copes with a long line", async () => {
      const { commits } = await listFirstParentLine(path, "refs/heads/large");
      expect(commits).toHaveLength(LARGE_LINE_LENGTH + 1);
      expect(commits.at(-1)).toBe(sha("root"));
      const middle = commits[1000] ?? "";
      const stopped = await listFirstParentLine(path, "refs/heads/large", { until: middle });
      expect(stopped.commits).toHaveLength(1000);
      expect(stopped.reachedUntil).toBe(true);
    });

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "stops reading soon after a stop commit near the tip",
      { timeout: 60_000 },
      async () => {
        const { commits: line } = await listFirstParentLine(path, "refs/heads/large");
        const until = line[10] ?? "";
        const { result, calls } = await countingGitCalls(() =>
          listFirstParentLine(path, "refs/heads/large", { until }),
        );
        expect(result).toEqual({ commits: line.slice(0, 10), reachedUntil: true });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatch(/--max-count=1024 /u);
      },
    );

    it.each([1023, 1024, 1025, 3000])(
      "cuts exactly at position %i, across pages",
      { timeout: 60_000 },
      async (position) => {
        const { commits: line } = await listFirstParentLine(path, "refs/heads/large");
        const until = line[position] ?? "";
        await expect(listFirstParentLine(path, "refs/heads/large", { until })).resolves.toEqual({
          commits: line.slice(0, position),
          reachedUntil: true,
        });
      },
    );

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "reads a line that lacks the stop commit in few processes",
      {
        timeout: 60_000,
      },
      async () => {
        const { commits: line } = await listFirstParentLine(path, "refs/heads/large");
        const { result, calls } = await countingGitCalls(() =>
          listFirstParentLine(path, "refs/heads/large", { until: sha("env1") }),
        );
        expect(result).toEqual({ commits: line, reachedUntil: false });
        // Pages double: 1024, then 2048, which comes back short.
        expect(calls).toHaveLength(2);
      },
    );

    it("treats a ref that looks like an option as a ref", async () => {
      const { commits } = await listFirstParentLine(path, "refs/heads/-dash");
      expect(commits[0]).toBe(sha("plain2"));
    });

    it("answers isAncestor both ways, by SHA or by ref", async () => {
      await expect(isAncestor(path, sha("plain1"), sha("plain3"))).resolves.toBe(true);
      await expect(isAncestor(path, sha("plain3"), sha("plain1"))).resolves.toBe(false);
      await expect(isAncestor(path, sha("plain3"), sha("plain3"))).resolves.toBe(true);
      await expect(isAncestor(path, sha("plain1"), "refs/heads/feature/plain")).resolves.toBe(true);
      await expect(isAncestor(path, sha("fileRoot"), "refs/heads/feature/plain")).resolves.toBe(
        false,
      );
    });

    it("finds which SHAs a tip reaches, missing ones simply not", async () => {
      const reachable = await findReachable(
        path,
        [sha("own1"), sha("env2"), sha("env3"), sha("plain1"), MISSING_SHA, sha("own1")],
        "refs/heads/feature/merged-env",
      );
      expect(reachable).toEqual(new Set([sha("own1"), sha("env2"), sha("env3")]));
    });

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "answers a large reachability batch from one process",
      { timeout: 60_000 },
      async () => {
        const { commits } = await listFirstParentLine(path, "refs/heads/large");
        const { result, calls } = await countingGitCalls(() =>
          findReachable(path, commits, "refs/heads/large"),
        );
        expect(result.size).toBe(commits.length);
        expect(calls).toHaveLength(1);
      },
    );

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "loads a set that answers any number of questions from one walk",
      {
        timeout: 60_000,
      },
      async () => {
        const { commits } = await listFirstParentLine(path, "refs/heads/large");
        const { result: reachable, calls } = await countingGitCalls(() =>
          loadReachableSet(path, "refs/heads/large"),
        );
        expect(calls).toHaveLength(1);
        expect(commits.every((commit) => reachable.has(commit))).toBe(true);
        expect(reachable.has(sha("plain1"))).toBe(false);
        expect(reachable.has(MISSING_SHA)).toBe(false);
      },
    );

    it("reaches nothing when stopped at the tip itself", async () => {
      await expect(
        listFirstParentLine(path, "refs/heads/env", { until: sha("env3") }),
      ).resolves.toEqual({ commits: [], reachedUntil: true });
    });

    it("lists what a range brings in, including through merges", async () => {
      await expect(
        listCommitsBetween(path, sha("own1"), sha("envMerge1")).then((list) => new Set(list)),
      ).resolves.toEqual(new Set([sha("envMerge1"), sha("env2")]));
      await expect(
        listCommitsBetween(path, "refs/heads/feature/merged-env", "refs/heads/feature/merged-env"),
      ).resolves.toEqual([]);
      await expect(listCommitsBetween(path, sha("envMerge1"), "refs/heads/env")).resolves.toEqual([
        sha("env3"),
      ]);
    });

    it("lists children before parents, even when commit dates say otherwise", async () => {
      await expect(listCommitsBetween(path, sha("skewBase"), sha("skewMerge"))).resolves.toEqual([
        sha("skewMerge"),
        sha("skewChild"),
        sha("skewParent"),
      ]);
    });

    it("finds a merge base, and none for unrelated histories", async () => {
      await expect(mergeBases(path, sha("own1"), "refs/heads/env")).resolves.toEqual([sha("env1")]);
      await expect(mergeBases(path, sha("plain1"), sha("fileRoot"))).resolves.toEqual([]);
    });

    it("finds every best merge base of a criss-cross", async () => {
      const bases = await mergeBases(path, sha("crossLeftMerge"), sha("crossRightMerge"));
      expect(new Set(bases)).toEqual(new Set([sha("crossLeft"), sha("crossRight")]));
      expect(bases).toHaveLength(2);
    });

    it("computes patch-ids and resolutions the same way as on any other mirror", async () => {
      expect(await patchIdOf(path, sha("plain1"))).toBe(await patchIdOf(mirror, sha("plain1")));
      await expect(readMergeResolutionDiff(path, sha("resolved"))).resolves.toEqual(
        await readMergeResolutionDiff(mirror, sha("resolved")),
      );
    });
  });

  describe("readDatedCommitGraph", () => {
    it("reads the same graph as readCommitGraph, with committer dates in UTC", async () => {
      const dated = await readDatedCommitGraph(mirror, [sha("plain3")], [sha("root")]);
      const plain = await readCommitGraph(mirror, [sha("plain3")], [sha("root")]);
      expect(dated.map(({ sha: commit, parents }) => ({ sha: commit, parents }))).toEqual(plain);
      expect(plain.map(({ sha: commit }) => commit)).toEqual([
        sha("plain3"),
        sha("plain2"),
        sha("plain1"),
      ]);
      const committed = await fixture.git(["log", "-1", "--format=%ct", sha("plain2")]);
      expect(dated[1]?.committedAt).toBe(new Date(Number(committed) * 1000).toISOString());
    });

    it("reads a root with no parents, a merge with both, and an unreadable date as undefined", async () => {
      const [badDate, root] = await readDatedCommitGraph(mirror, [sha("badCommitDate")], []);
      expect(badDate).toEqual({
        sha: sha("badCommitDate"),
        parents: [sha("root")],
        committedAt: undefined,
      });
      expect(root).toMatchObject({ sha: sha("root"), parents: [] });
      const [merge] = await readDatedCommitGraph(mirror, [sha("cleanMerge")], [sha("mergeA")]);
      expect(merge?.parents).toEqual([sha("mergeA"), sha("mergeB")]);
    });

    it("refuses a tip that is not a commit", async () => {
      await expect(readDatedCommitGraph(mirror, [MISSING_SHA], [])).rejects.toMatchObject({
        kind: "missing-commit",
      });
    });
  });

  describe("computePatchIds", () => {
    it("gives the same id across cherry-pick, even with shifted lines", async () => {
      expect(await patchIdOf(mirror, sha("picked"))).toBe(await patchIdOf(mirror, sha("plain1")));
    });

    it("gives the same id across a rebase", async () => {
      const { commits } = await listFirstParentLine(mirror, "refs/heads/rebased", {
        until: sha("offset"),
      });
      const originals = [sha("plain3"), sha("plain2"), sha("plain1")];
      expect(commits).toHaveLength(originals.length);
      expect(commits).not.toEqual(originals);
      const rewritten = await Promise.all(commits.map((commit) => patchIdOf(mirror, commit)));
      expect(rewritten).toEqual(
        await Promise.all(originals.map((commit) => patchIdOf(mirror, commit))),
      );
    });

    it("gives different ids to different changes", async () => {
      expect(await patchIdOf(mirror, sha("different"))).not.toBe(
        await patchIdOf(mirror, sha("plain1")),
      );
    });

    it("gives a root commit with files an id, and an empty-tree root none", async () => {
      const results = await computePatchIds(mirror, [sha("fileRoot"), sha("emptyRoot")]);
      expect(results.get(sha("fileRoot"))?.kind).toBe("patch");
      expect(results.get(sha("emptyRoot"))).toEqual({ kind: "empty" });
    });

    it("reports an empty commit as empty, and a reverted file as its own change", async () => {
      const results = await computePatchIds(mirror, [sha("empty"), sha("reverted")]);
      expect(results.get(sha("empty"))).toEqual({ kind: "empty" });
      expect(results.get(sha("reverted"))?.kind).toBe("patch");
    });

    it("does not give merges a patch-id", async () => {
      const results = await computePatchIds(mirror, [
        sha("cleanMerge"),
        sha("resolved"),
        sha("octopus"),
      ]);
      expect(results.get(sha("cleanMerge"))).toEqual({ kind: "merge" });
      expect(results.get(sha("resolved"))).toEqual({ kind: "merge" });
      expect(results.get(sha("octopus"))).toEqual({ kind: "merge" });
    });

    it("answers a batch with a missing object, and with something that is not a commit", async () => {
      const tree = await runGit([`--git-dir=${mirror}`, "rev-parse", `${sha("root")}^{tree}`]);
      const results = await computePatchIds(mirror, [
        MISSING_SHA,
        sha("plain1"),
        tree,
        sha("cleanMerge"),
        sha("empty"),
      ]);
      expect(results.get(MISSING_SHA)).toEqual({ kind: "missing" });
      expect(results.get(tree)).toEqual({ kind: "missing" });
      expect(results.get(sha("plain1"))?.kind).toBe("patch");
      expect(results.get(sha("cleanMerge"))).toEqual({ kind: "merge" });
      expect(results.get(sha("empty"))).toEqual({ kind: "empty" });
    });

    it("needs no process for an empty list, and copes with only merges or only missing", async () => {
      await expect(computePatchIds(mirror, [])).resolves.toEqual(new Map());
      await expect(computePatchIds(mirror, [sha("cleanMerge")])).resolves.toEqual(
        new Map([[sha("cleanMerge"), { kind: "merge" }]]),
      );
      await expect(computePatchIds(mirror, [MISSING_SHA])).resolves.toEqual(
        new Map([[MISSING_SHA, { kind: "missing" }]]),
      );
    });

    it("gives a rename a stable id from its full content", async () => {
      expect(await patchIdOf(mirror, sha("rename"))).toMatch(/^[0-9a-f]{40}$/u);
    });

    // POSIX only: reads file modes the fixture sets with chmod.
    it.skipIf(process.platform === "win32")("tells mode changes apart", async () => {
      const on = await patchIdOf(mirror, sha("modeOn"));
      const off = await patchIdOf(mirror, sha("modeOff"));
      expect(on).not.toBe(off);
    });

    it("tells binary changes to the same file apart", async () => {
      const one = await patchIdOf(mirror, sha("binaryOne"));
      const two = await patchIdOf(mirror, sha("binaryTwo"));
      expect(one).not.toBe(two);
    });

    it("keeps bytes that are not UTF-8 apart", async () => {
      const one = await patchIdOf(mirror, sha("notUtf8"));
      const two = await patchIdOf(mirror, sha("notUtf8Other"));
      expect(one).not.toBe(two);
    });

    // A false "present" is the worst answer, and cherry-picks and rebases keep whitespace.
    it("tells changes apart that differ only in whitespace", async () => {
      expect(await patchIdOf(mirror, sha("indented"))).not.toBe(
        await patchIdOf(mirror, sha("notIndented")),
      );
      expect(await patchIdOf(mirror, sha("noFinalNewline"))).not.toBe(
        await patchIdOf(mirror, sha("finalNewline")),
      );
    });

    it("tells apart renames of different content", async () => {
      expect(await patchIdOf(mirror, sha("renameCommitOne"))).not.toBe(
        await patchIdOf(mirror, sha("renameCommitTwo")),
      );
    });

    it("stops at the limit it is given", async () => {
      const error = await computePatchIds(mirror, [sha("plain1")], {
        timeoutMilliseconds: 1,
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CommitReadError);
      expect((error as CommitReadError).kind).toBe("timeout");
    });

    it("is not confused by file content that looks like patch-id input", async () => {
      const results = await computePatchIds(mirror, [sha("lookalike"), sha("afterLookalike")]);
      const lookalike = results.get(sha("lookalike"));
      const after = results.get(sha("afterLookalike"));
      expect(lookalike?.kind).toBe("patch");
      expect(after?.kind).toBe("patch");
      expect(lookalike).not.toEqual(after);
      expect(after).toEqual({
        kind: "patch",
        patchId: await patchIdOf(mirror, sha("afterLookalike")),
      });
    });

    // POSIX only: reads file modes the fixture sets with chmod.
    it.skipIf(process.platform === "win32")(
      "gives a commit the same id alone or in a batch",
      async () => {
        const names = ["plain1", "plain2", "rename", "modeOn", "binaryTwo", "notUtf8", "lookalike"];
        const batch = await computePatchIds(mirror, names.map(sha));
        const alone = await Promise.all(names.map((name) => patchIdOf(mirror, sha(name))));
        expect(names.map((name) => batch.get(sha(name)))).toEqual(
          alone.map((patchId) => ({ kind: "patch", patchId })),
        );
      },
    );

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "computes a large batch with one diff-tree and one patch-id",
      {
        timeout: 60_000,
      },
      async () => {
        const { commits } = await listFirstParentLine(mirror, "refs/heads/large");

        const { result: results, calls } = await countingGitCalls(() =>
          computePatchIds(mirror, commits),
        );

        expect(calls.filter((call) => call.includes(" diff-tree "))).toHaveLength(1);
        expect(calls.filter((call) => call.includes(" patch-id "))).toHaveLength(1);
        expect(calls.length).toBeLessThanOrEqual(4);
        expect(results.size).toBe(commits.length);
        const ids = [...results.values()].flatMap((result) =>
          result.kind === "patch" ? [result.patchId] : [],
        );
        expect(ids).toHaveLength(commits.length);
        expect(new Set(ids).size).toBe(commits.length);
      },
    );
  });

  describe("computeReversePatchIds", () => {
    // POSIX only: reads file modes the fixture sets with chmod.
    it.skipIf(process.platform === "win32")(
      "gives a commit the patch-id of the commit that reverts it, both ways",
      async () => {
        const reverse = await computeReversePatchIds(mirror, [
          sha("plain3"),
          sha("reverted"),
          sha("modeOn"),
        ]);
        expect(reverse.get(sha("plain3"))).toBe(await patchIdOf(mirror, sha("reverted")));
        expect(reverse.get(sha("reverted"))).toBe(await patchIdOf(mirror, sha("plain3")));
        expect(reverse.get(sha("modeOn"))).toBe(await patchIdOf(mirror, sha("modeOff")));
        expect(reverse.get(sha("plain3"))).not.toBe(await patchIdOf(mirror, sha("plain3")));
      },
    );

    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "gives the reverse of a squash, and none to merges, empty or missing commits",
      async () => {
        const commits = [
          MISSING_SHA,
          sha("squash"),
          sha("cleanMerge"),
          sha("empty"),
          sha("emptyRoot"),
          sha("fileRoot"),
        ];
        const { result: reverse, calls } = await countingGitCalls(() =>
          computeReversePatchIds(mirror, commits),
        );
        expect([...reverse.keys()].toSorted()).toEqual([sha("squash"), sha("fileRoot")].toSorted());
        expect(reverse.get(sha("squash"))).toMatch(/^[0-9a-f]{40}$/u);
        expect(calls.filter((call) => call.includes(" diff-tree "))).toHaveLength(1);
        expect(calls.filter((call) => call.includes(" patch-id "))).toHaveLength(1);
        expect(calls).toHaveLength(2);
        await expect(computeReversePatchIds(mirror, [])).resolves.toEqual(new Map());
      },
    );
  });

  describe("computeCombinedDiffPatchId", () => {
    it("matches a squash of the same branch", async () => {
      await expect(
        computeCombinedDiffPatchId(mirror, sha("root"), "refs/heads/feature/plain"),
      ).resolves.toBe(await patchIdOf(mirror, sha("squash")));
    });

    it("is undefined when the two sides have the same content", async () => {
      await expect(
        computeCombinedDiffPatchId(mirror, sha("plain3"), sha("plain3")),
      ).resolves.toBeUndefined();
    });

    it("tells combined diffs apart that differ only in whitespace", async () => {
      const parentOf = async (name: string) =>
        (await readCommits(mirror, [sha(name)])).commits.get(sha(name))?.parents[0] ?? "";
      const notIndented = await computeCombinedDiffPatchId(
        mirror,
        await parentOf("notIndented"),
        sha("notIndented"),
      );
      const indented = await computeCombinedDiffPatchId(
        mirror,
        await parentOf("indented"),
        sha("indented"),
      );
      expect(notIndented).toBeDefined();
      expect(indented).not.toBe(notIndented);
    });

    it("reports a missing commit as a typed error", async () => {
      await expect(
        computeCombinedDiffPatchId(mirror, MISSING_SHA, sha("plain1")),
      ).rejects.toMatchObject({ kind: "missing-commit" });
    });
  });

  describe("readMergeResolutionDiff", () => {
    it("is empty for a clean merge", async () => {
      await expect(readMergeResolutionDiff(mirror, sha("cleanMerge"))).resolves.toEqual({
        kind: "empty",
      });
    });

    it("is empty for a clean merge involving a rename", async () => {
      await expect(readMergeResolutionDiff(mirror, sha("renameMerge"))).resolves.toEqual({
        kind: "empty",
      });
    });

    it("returns a patch-id for a conflict resolved by hand", async () => {
      const result = await readMergeResolutionDiff(mirror, sha("resolved"));
      expect(result.kind).toBe("resolved");
      expect(result.kind === "resolved" ? result.patchId : "").toMatch(/^[0-9a-f]{40}$/u);
    });

    it("tells two different resolutions of one conflict apart", async () => {
      expect(await readMergeResolutionDiff(mirror, sha("resolved"))).not.toEqual(
        await readMergeResolutionDiff(mirror, sha("resolvedOtherwise")),
      );
    });

    it("gives the same resolution of the same parents the same id", async () => {
      expect(await readMergeResolutionDiff(mirror, sha("resolvedAgain"))).toEqual(
        await readMergeResolutionDiff(mirror, sha("resolved")),
      );
    });

    // The conflict markers git re-creates name the parents, so this id can't match across a rewrite.
    it("gives the same resolution of rewritten parents a different id", async () => {
      expect(await readMergeResolutionDiff(mirror, sha("resolvedOnCopies"))).not.toEqual(
        await readMergeResolutionDiff(mirror, sha("resolved")),
      );
    });

    it("counts a hand edit in a merge that had no conflict", async () => {
      await expect(readMergeResolutionDiff(mirror, sha("handEdit"))).resolves.toMatchObject({
        kind: "resolved",
      });
    });

    it("is empty when a conflict ended exactly as the automatic merge left it", async () => {
      await expect(readMergeResolutionDiff(mirror, sha("keptOverDelete"))).resolves.toEqual({
        kind: "empty",
      });
    });

    // POSIX only: reads file modes the fixture sets with chmod.
    it.skipIf(process.platform === "win32")(
      "counts a mode change made during a merge",
      async () => {
        await expect(readMergeResolutionDiff(mirror, sha("modeResolved"))).resolves.toMatchObject({
          kind: "resolved",
        });
      },
    );

    it("has defined answers for an octopus and for a commit that is not a merge", async () => {
      await expect(readMergeResolutionDiff(mirror, sha("octopus"))).resolves.toEqual({
        kind: "octopus",
      });
      await expect(readMergeResolutionDiff(mirror, sha("plain1"))).resolves.toEqual({
        kind: "not-a-merge",
      });
      await expect(readMergeResolutionDiff(mirror, sha("root"))).resolves.toEqual({
        kind: "not-a-merge",
      });
    });

    it("reports a missing commit as a typed error", async () => {
      await expect(readMergeResolutionDiff(mirror, MISSING_SHA)).rejects.toMatchObject({
        kind: "missing-commit",
      });
    });
  });

  describe("readMergeResolutions", () => {
    // POSIX only: counts git calls through a #!/bin/sh wrapper, and reads chmod-set modes.
    it.skipIf(process.platform === "win32")(
      "assigns each answer to its own merge, in a fixed number of processes",
      async () => {
        const merges = [
          sha("resolved"),
          sha("cleanMerge"),
          sha("octopus"),
          sha("resolvedOtherwise"),
          sha("plain1"),
          MISSING_SHA,
          sha("keptOverDelete"),
          sha("root"),
          sha("modeResolved"),
          sha("resolvedAgain"),
          sha("handEdit"),
          sha("resolved"),
        ];
        const { result, calls } = await countingGitCalls(() =>
          readMergeResolutions(mirror, merges),
        );

        // What each answers on its own, through a pipeline of its own.
        const alone = async (name: string) => readMergeResolutionDiff(mirror, sha(name));
        expect(result.get(sha("resolved"))).toEqual(await alone("resolved"));
        expect(result.get(sha("resolved"))?.kind).toBe("resolved");
        expect(result.get(sha("resolvedOtherwise"))).toEqual(await alone("resolvedOtherwise"));
        expect(result.get(sha("resolvedOtherwise"))).not.toEqual(result.get(sha("resolved")));
        expect(result.get(sha("resolvedAgain"))).toEqual(result.get(sha("resolved")));
        expect(result.get(sha("modeResolved"))).toEqual(await alone("modeResolved"));
        expect(result.get(sha("modeResolved"))?.kind).toBe("resolved");
        expect(result.get(sha("handEdit"))).toEqual(await alone("handEdit"));
        expect(result.get(sha("handEdit"))?.kind).toBe("resolved");
        expect(result.get(sha("cleanMerge"))).toEqual({ kind: "empty" });
        expect(result.get(sha("keptOverDelete"))).toEqual({ kind: "empty" });
        expect(result.get(sha("octopus"))).toEqual({ kind: "octopus" });
        expect(result.get(sha("plain1"))).toEqual({ kind: "not-a-merge" });
        expect(result.get(sha("root"))).toEqual({ kind: "not-a-merge" });
        expect(result.get(MISSING_SHA)).toEqual({ kind: "missing" });
        expect(result.size).toBe(new Set(merges).size);

        // cat-file, rev-list, one log --raw, one log | patch-id.
        expect(calls).toHaveLength(5);
      },
    );

    it("tells apart merge edits that differ only in whitespace", async () => {
      const results = await readMergeResolutions(mirror, [
        sha("editNotIndented"),
        sha("editIndented"),
      ]);
      expect(results.get(sha("editNotIndented"))?.kind).toBe("resolved");
      expect(results.get(sha("editIndented"))?.kind).toBe("resolved");
      expect(results.get(sha("editNotIndented"))).not.toEqual(results.get(sha("editIndented")));
    });

    it("tells apart merges that rename files of different content", async () => {
      const results = await readMergeResolutions(mirror, [
        sha("renameMergeOne"),
        sha("renameMergeTwo"),
      ]);
      expect(results.get(sha("renameMergeOne"))?.kind).toBe("resolved");
      expect(results.get(sha("renameMergeOne"))).not.toEqual(results.get(sha("renameMergeTwo")));
    });

    it("needs no process for an empty list", async () => {
      await expect(readMergeResolutions("/nonexistent/mirror.git", [])).resolves.toEqual(new Map());
    });

    it("answers the other merges when git cannot re-merge one", { timeout: 60_000 }, async () => {
      const path = await newMirror("broken-merge");
      const brokenMerge = await runGit(
        [`--git-dir=${path}`, "hash-object", "-t", "commit", "-w", "--literally", "--stdin"],
        {
          input: `tree ${MISSING_SHA}\nparent ${sha("mergeA")}\nparent ${sha("mergeB")}\nauthor A <a@fixture.test> 1 +0000\ncommitter C <c@fixture.test> 1 +0000\n\nbroken\n`,
        },
      );
      const results = await readMergeResolutions(path, [
        sha("resolved"),
        brokenMerge,
        sha("cleanMerge"),
        sha("octopus"),
      ]);
      expect(results.get(sha("resolved"))).toEqual(
        await readMergeResolutionDiff(path, sha("resolved")),
      );
      expect(results.get(sha("cleanMerge"))).toEqual({ kind: "empty" });
      expect(results.get(sha("octopus"))).toEqual({ kind: "octopus" });
      const broken = results.get(brokenMerge);
      expect(broken?.kind).toBe("failed");
      expect(broken?.kind === "failed" ? broken.error : undefined).toBeInstanceOf(CommitReadError);
      await expect(readMergeResolutionDiff(path, brokenMerge)).rejects.toMatchObject({
        kind: "failed",
      });
    });

    // Splitting after a timeout could take many times the limit, so it reports the batch instead.
    // POSIX only: counts git calls through a #!/bin/sh wrapper.
    it.skipIf(process.platform === "win32")(
      "reports a timeout for the batch without trying again",
      async () => {
        const { result, calls } = await countingGitCalls(() =>
          readMergeResolutions(mirror, [sha("resolved"), sha("handEdit")], {
            timeoutMilliseconds: 1,
          }),
        );
        for (const name of ["resolved", "handEdit"]) {
          const answer = result.get(sha(name));
          expect(answer?.kind).toBe("failed");
          expect(answer?.kind === "failed" ? answer.error.kind : undefined).toBe("timeout");
        }
        expect(calls.filter((call) => call.includes("--remerge-diff")).length).toBeLessThanOrEqual(
          1,
        );
      },
    );
  });

  // Each test fetches a fresh mirror of the whole fixture, 3000-commit line included: over 2 s under load.
  describe("settings outside our control", { timeout: 30_000 }, () => {
    const HOSTILE_CONFIG = `
[diff]
\tsuppressBlankEmpty = true
\tnoprefix = true
\tmnemonicPrefix = true
\tcontext = 10
\tinterHunkContext = 5
\trenames = copies
\talgorithm = patience
\tindentHeuristic = false
\texternal = /bin/false
\trelative = true
[core]
\tabbrev = 12
\tquotePath = false
[merge]
\tconflictStyle = diff3
\trenames = false
[patchid]
\tverbatim = true
\tstable = false
[i18n]
\tlogOutputEncoding = ISO-8859-1
[log]
\tshowSignature = true
`;
    const NAMES = [
      "plain1",
      "rename",
      "modeOn",
      "binaryTwo",
      "notUtf8",
      "unicodePath",
      "empty",
      "cleanMerge",
      "blankContext",
    ];
    const snapshot = async (path: string) => ({
      patchIds: await computePatchIds(path, NAMES.map(sha)),
      combined: await computeCombinedDiffPatchId(path, sha("root"), "refs/heads/feature/plain"),
      resolution: await readMergeResolutionDiff(path, sha("resolved")),
      renameMerge: await readMergeResolutionDiff(path, sha("renameMerge")),
      longResolved: await readMergeResolutionDiff(path, sha("longResolved")),
      handEdit: await readMergeResolutionDiff(path, sha("handEdit")),
      commit: (await readCommits(path, [sha("latinDeclared")])).commits.get(sha("latinDeclared")),
    });

    const remergeText = (path: string, name: string) =>
      runGit([`--git-dir=${path}`, "show", "--remerge-diff", "--format=", sha(name)]);

    it("gives the same answers under the diff, merge and log settings above", async () => {
      const path = await newMirror("hostile-config");
      await appendFile(join(path, "config"), HOSTILE_CONFIG);
      expect(await snapshot(path)).toEqual(await snapshot(mirror));
    });

    it.each([
      ["context", "context = 25"],
      ["algorithm", "algorithm = patience"],
    ])("gives a long conflict file the same id under another diff.%s", async (name, setting) => {
      const path = await newMirror(`hostile-diff-${name}`);
      await appendFile(join(path, "config"), `[diff]\n\t${setting}\n`);
      // The setting does change this merge's diff, so only overriding it can keep the id.
      expect(await remergeText(path, "longResolved")).not.toBe(
        await remergeText(mirror, "longResolved"),
      );
      const baseline = await readMergeResolutionDiff(mirror, sha("longResolved"));
      expect(baseline.kind).toBe("resolved");
      await expect(readMergeResolutionDiff(path, sha("longResolved"))).resolves.toEqual(baseline);
    });

    it("reads no attributes from the tree attr.tree names", async () => {
      const path = await newMirror("hostile-attr-tree");
      const blob = await runGit([`--git-dir=${path}`, "hash-object", "-w", "--stdin"], {
        input: "* -diff\n",
      });
      const tree = await runGit([`--git-dir=${path}`, "mktree"], {
        input: `100644 blob ${blob}\t.gitattributes\n`,
      });
      await appendFile(join(path, "config"), `[attr]\n\ttree = ${tree}\n`);
      // The setting does reach git: left alone, it turns the change into a binary one.
      expect(await remergeText(path, "handEdit")).toContain("Binary files");
      expect(await snapshot(path)).toEqual(await snapshot(mirror));
    });

    it("ignores a core.bigFileThreshold in the mirror", async () => {
      const path = await newMirror("hostile-big-file");
      await appendFile(join(path, "config"), "[core]\n\tbigFileThreshold = 1\n");
      expect(await remergeText(path, "handEdit")).toContain("Binary files");
      expect(await snapshot(path)).toEqual(await snapshot(mirror));
    });

    it("ignores the attributes file in the home directory and GIT_DIFF_OPTS", async () => {
      const baseline = await snapshot(mirror);
      const home = join(workspace, "hostile-home");
      await mkdir(join(home, ".config", "git"), { recursive: true });
      await writeFile(join(home, ".config", "git", "attributes"), "* binary\n");
      vi.stubEnv("HOME", home);
      vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
      vi.stubEnv("GIT_DIFF_OPTS", "--unified=0");
      expect(await snapshot(mirror)).toEqual(baseline);
    });
  });

  describe("hostile revisions", () => {
    const NOT_REVISIONS = [
      "",
      "-",
      "--",
      "--all",
      "-n1",
      "--output=/tmp/owned",
      "--end-of-options",
      "HEAD",
      "master",
      "dev",
      "@{u}",
      ":/fix",
      "..",
      "abc1234",
      "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
      `${MISSING_SHA}^`,
      `${MISSING_SHA}^{tree}`,
      `${MISSING_SHA}..${MISSING_SHA}`,
      `${MISSING_SHA}\n`,
      `${MISSING_SHA}\n--all`,
      ` ${MISSING_SHA}`,
      "refs/heads/",
      "refs/heads/a..b",
      "refs/heads/a^{tree}",
      "refs/heads/a~1",
      "refs/heads/a b",
      "refs/heads/a\n--all",
      "refs/heads/a:b",
      "refs/heads/a\\b",
      "refs/heads/.hidden",
      "refs/heads/a/.hidden",
      "refs/heads/a.lock",
      "refs/heads/a.lock/b",
      "refs/heads/a/",
      "refs/heads/a//b",
      "refs/heads/a.",
      "refs/heads/a@{1}",
      "refs/tags/v1",
      "refs/pull/x/head",
      "refs/pull/1/merge",
      "refs/remotes/origin/master",
    ];
    const NOT_SHAS = ["refs/heads/master", ...NOT_REVISIONS];
    const good = MISSING_SHA;

    // A path that isn't a repo, so anything reaching git would fail with a different error.
    const nowhere = "/nonexistent/mirror.git";

    it.each(NOT_REVISIONS)("rejects %j as a revision before running git", async (value) => {
      const calls = [
        () => listFirstParentLine(nowhere, value),
        () => isAncestor(nowhere, value, good),
        () => isAncestor(nowhere, good, value),
        () => findReachable(nowhere, [good], value),
        () => listCommitsBetween(nowhere, value, good),
        () => listCommitsBetween(nowhere, good, value),
        () => loadReachableSet(nowhere, value),
        () => mergeBases(nowhere, value, good),
        () => mergeBases(nowhere, good, value),
        () => computeCombinedDiffPatchId(nowhere, value, good),
        () => computeCombinedDiffPatchId(nowhere, good, value),
      ];
      await Promise.all(
        calls.map((call) => expect(call()).rejects.toBeInstanceOf(InvalidRevisionError)),
      );
    });

    it.each(NOT_SHAS)("rejects %j as a SHA before running git", async (value) => {
      const calls = [
        () => readCommits(nowhere, [good, value]),
        () => computePatchIds(nowhere, [good, value]),
        () => findReachable(nowhere, [good, value], good),
        () => listFirstParentLine(nowhere, good, { until: value }),
        () => readMergeResolutionDiff(nowhere, value),
        () => readMergeResolutions(nowhere, [good, value]),
      ];
      await Promise.all(
        calls.map((call) => expect(call()).rejects.toBeInstanceOf(InvalidRevisionError)),
      );
    });

    it("leaves no file behind from an option-like value", async () => {
      const target = join(workspace, "owned");
      await expect(listFirstParentLine(mirror, `--output=${target}`)).rejects.toBeInstanceOf(
        InvalidRevisionError,
      );
      await expect(lstat(target)).rejects.toThrow();
    });
  });

  describe("errors", () => {
    it.each([
      ["listFirstParentLine", () => listFirstParentLine(mirror, MISSING_SHA)],
      ["a missing ref", () => listFirstParentLine(mirror, "refs/heads/no-such-branch")],
      ["isAncestor", () => isAncestor(mirror, MISSING_SHA, sha("plain1"))],
      ["findReachable", () => findReachable(mirror, [sha("plain1")], MISSING_SHA)],
      ["listCommitsBetween", () => listCommitsBetween(mirror, MISSING_SHA, sha("plain1"))],
      ["loadReachableSet", () => loadReachableSet(mirror, MISSING_SHA)],
      ["mergeBases", () => mergeBases(mirror, MISSING_SHA, sha("plain1"))],
    ])("%s reports a missing commit as a typed error", async (_name, call) => {
      const error = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CommitReadError);
      expect((error as CommitReadError).kind).toBe("missing-commit");
      expect((error as CommitReadError).gitError).toBeInstanceOf(GitError);
    });

    it("readCommitGraph refuses a tip or an exclusion that is not a commit", async () => {
      const blob = await runGit([`--git-dir=${mirror}`, "hash-object", "-w", "--stdin"], {
        input: "not a commit\n",
      });
      const errors = await Promise.all(
        [readCommitGraph(mirror, [blob], []), readCommitGraph(mirror, [sha("plain1")], [blob])].map(
          (read: Promise<unknown>) => read.catch((caught: unknown) => caught),
        ),
      );
      for (const error of errors) {
        expect(error).toBeInstanceOf(CommitReadError);
        expect((error as CommitReadError).kind).toBe("missing-commit");
      }
    });

    it("reports a path that is not a repository as a plain failure", async () => {
      const errors = await Promise.all(
        [
          readCommits("/nonexistent/mirror.git", [MISSING_SHA]),
          computePatchIds("/nonexistent/mirror.git", [MISSING_SHA]),
          listFirstParentLine("/nonexistent/mirror.git", MISSING_SHA),
          isAncestor("/nonexistent/mirror.git", MISSING_SHA, MISSING_SHA),
        ].map((read: Promise<unknown>) => read.catch((caught: unknown) => caught)),
      );
      for (const error of errors) {
        expect(error).toBeInstanceOf(CommitReadError);
        expect((error as CommitReadError).kind).toBe("failed");
      }
    });

    it("stops a real read at the limit it is given", { timeout: 60_000 }, async () => {
      const error = await listFirstParentLine(mirror, "refs/heads/large", {
        until: sha("root"),
        timeoutMilliseconds: 1,
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CommitReadError);
      expect((error as CommitReadError).kind).toBe("timeout");
      expect((error as CommitReadError).gitError.timedOut).toBe(true);
    });

    it("keeps its output cap below the longest string V8 can make", () => {
      expect(HISTORY_MAX_OUTPUT_BYTES).toBeLessThan(bufferConstants.MAX_STRING_LENGTH);
    });

    it("sorts a stopped command as a timeout", () => {
      const error = classifyCommitReadError(
        new GitError(["rev-list"], null, "", { timeoutMilliseconds: 10 }),
      );
      expect(error.kind).toBe("timeout");
    });
  });
  // Jarvis: the entry point's platform reaches every timed git run, so a timeout stops it the
  // right way (process groups are POSIX only).
  describe("the platform option", () => {
    const linux = { platform: "linux" as const };
    const platformsOf = async (read: () => Promise<unknown>) => {
      timedGitPlatforms.length = 0;
      await read();
      return new Set(timedGitPlatforms);
    };

    it.each<[string, () => Promise<unknown>]>([
      ["readCommits", () => readCommits(mirror, [sha("plain2")], linux)],
      [
        "searchFirstParentLine",
        () => searchFirstParentLine(mirror, sha("plain2"), () => false, linux),
      ],
      ["listFirstParentLine", () => listFirstParentLine(mirror, sha("plain2"), linux)],
      [
        "listFirstParentLine with until",
        () => listFirstParentLine(mirror, sha("plain2"), { until: sha("root"), ...linux }),
      ],
      [
        "listFirstParentLineAbove",
        () => listFirstParentLineAbove(mirror, sha("plain2"), sha("root"), linux),
      ],
      ["listAncestryPath", () => listAncestryPath(mirror, sha("root"), sha("plain2"), linux)],
      ["findMissingCommits", () => findMissingCommits(mirror, [sha("plain2"), MISSING_SHA], linux)],
      ["readCommitGraph", () => readCommitGraph(mirror, [sha("plain2")], [sha("root")], linux)],
      [
        "readDatedCommitGraph",
        () => readDatedCommitGraph(mirror, [sha("plain2")], [sha("root")], linux),
      ],
      ["isAncestor", () => isAncestor(mirror, sha("root"), sha("plain2"), linux)],
      ["loadReachableSet", () => loadReachableSet(mirror, sha("plain2"), linux)],
      ["findReachable", () => findReachable(mirror, [sha("plain1")], sha("plain2"), linux)],
      ["listCommitsBetween", () => listCommitsBetween(mirror, sha("root"), sha("plain2"), linux)],
      ["mergeBases", () => mergeBases(mirror, sha("plain1"), sha("plain2"), linux)],
      ["computePatchIds", () => computePatchIds(mirror, [sha("plain2"), sha("resolved")], linux)],
      ["computeReversePatchIds", () => computeReversePatchIds(mirror, [sha("plain2")], linux)],
      [
        "computeCombinedDiffPatchId",
        () => computeCombinedDiffPatchId(mirror, sha("root"), sha("plain2"), linux),
      ],
      ["readMergeResolutions", () => readMergeResolutions(mirror, [sha("resolved")], linux)],
      ["readMergeResolutionDiff", () => readMergeResolutionDiff(mirror, sha("resolved"), linux)],
    ])("%s passes it to every timed run", async (_name, read) => {
      expect(await platformsOf(read)).toEqual(new Set(["linux"]));
    });
  });
});
