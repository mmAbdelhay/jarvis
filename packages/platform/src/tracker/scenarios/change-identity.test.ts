import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ChangeSetUnavailableError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import { computeChangeSet } from "../identity/change-set.js";
import { fetchMirror } from "../mirror/mirror-git.js";
import { getCommitPatchIds, patchIdScheme } from "../settings/commit-patch-ids.js";
import { listTrackedBranches } from "../settings/tracked-branches.js";
import {
  countGitCalls,
  createIdentityHarness,
  type IdentityHarness,
} from "../__fixtures__/identity-harness.js";

// Spec 005 scenarios 1-4, 9 and 10, and the reviewer's real-git cases for the fork-point and
// change-set rule (specs/005 notes; histories as in /tmp/pr-tracker-fork-rule-review/cases.sh).
// Where the rule is known to list too many or too few, the test asserts that known result and
// says so, so a later change shows.

const CASE_TIMEOUT = 60_000;

const inCase = (run: (h: IdentityHarness) => Promise<void>) => async () => {
  const harness = await createIdentityHarness();
  try {
    await run(harness);
  } finally {
    await harness.dispose();
  }
};

const expectBranch = async (
  h: IdentityHarness,
  branch: string,
  fork: string | null,
  names: string[],
) => {
  expect(await h.forkName(branch)).toBe(fork);
  expect(await h.changeSetNames(branch)).toEqual(names.toSorted());
};

// Newest first along the line, each merge's resolution then what it brought in, children first.
const expectOrder = async (h: IdentityHarness, branch: string, names: string[]) => {
  const { commits } = await h.changeSet(branch);
  expect(
    commits.map(({ subject, origin }) =>
      origin === "merge-resolution" ? `res:${subject}` : subject,
    ),
  ).toEqual(names);
};

describe("change identity scenarios", { timeout: CASE_TIMEOUT }, () => {
  describe("spec scenarios", () => {
    it(
      "1. plain branch (case 01): the change set is its three commits",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.c("F3");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2", "F3"]);
        expect(h.stored("F")?.forkedFrom).toBe("dev");
        const { commits } = await h.changeSet("F");
        // Newest first.
        expect(commits.map(({ subject }) => subject)).toEqual(["F3", "F2", "F1"]);
        expect(
          commits.every(({ origin, patchId }) => origin === "commit" && patchId !== null),
        ).toBe(true);
      }),
    );

    it(
      "2. environment merged in twice, clean (case 02a): only its own commits",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M1", "dev");
        await h.c("F2");
        await h.sync();
        await h.sw("dev");
        await h.c("D3");
        await h.sw("F");
        await h.mg("M2", "dev");
        await h.c("F3");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2", "F3"]);
        await expectOrder(h, "F", ["F3", "F2", "F1"]);
      }),
    );

    it(
      "2. environment merged in twice with conflicts (case 02b): own commits plus both resolutions",
      inCase(async (h) => {
        await h.nb("F");
        await h.ce("F1");
        await h.sync();
        await h.sw("dev");
        await h.ce("D2");
        await h.sw("F");
        await h.mgc("M1", "dev");
        await h.ce("F2");
        await h.sync();
        await h.sw("dev");
        await h.ce("D3");
        await h.sw("F");
        await h.mgc("M2", "dev");
        await h.c("F3");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2", "F3", "res:M1", "res:M2"]);
        await expectOrder(h, "F", ["F3", "res:M2", "F2", "res:M1", "F1"]);
        const resolutions = (await h.changeSet("F")).commits.filter(
          ({ origin }) => origin === "merge-resolution",
        );
        expect(resolutions.every(({ patchId }) => patchId !== null)).toBe(true);
      }),
    );

    it(
      "3. fork point stays through merges, moves on a rebase (case 03), and rewritten commits match by patch-id",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        const before = await h.changeSet("F");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.repo.git(["rebase", "--quiet", "dev"]);
        await h.sync();

        await expectBranch(h, "F", "D2", ["F1", "F2"]);
        const after = await h.changeSet("F");
        expect(after.commits.map(({ sha }) => sha)).not.toEqual(
          before.commits.map(({ sha }) => sha),
        );
        expect(after.commits.map(({ patchId }) => patchId)).toEqual(
          before.commits.map(({ patchId }) => patchId),
        );
      }),
    );

    it(
      "4. branch already merged into dev when first seen (case 05)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sw("dev");
        await h.c("D2");
        await h.mg("Y", "F");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2"]);
      }),
    );

    it(
      "9. deleted branch stays recorded, is not tracked, and its change set stays readable",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        const result = await h.sync();

        expect(result.markedDeleted).toBe(1);
        expect(h.stored("F")?.deletedAt).not.toBeNull();
        expect(listTrackedBranches(h.database, h.repositoryId).map(({ name }) => name)).toEqual([]);
        expect(
          listTrackedBranches(h.database, h.repositoryId, { includeDeleted: true }).map(
            ({ name }) => name,
          ),
        ).toEqual(["F"]);
        await expectBranch(h, "F", "D1", ["F1"]);
      }),
    );

    it(
      "10. environment branches and excluded branches are not tracked",
      inCase(async (h) => {
        h.exclusions = ["release/*", "tmp-?"];
        // One work tree, so one git command at a time; each branch starts from dev.
        /* eslint-disable no-await-in-loop */
        for (const name of ["release/1.0", "tmp-1", "release-notes", "release/a/b"]) {
          await h.nb(name, "dev");
          await h.c(`${name.replaceAll("/", "-")}-1`);
        }
        /* eslint-enable no-await-in-loop */
        await h.sync();

        // `*` crosses `/`, so `release/*` covers release/a/b too.
        expect(listTrackedBranches(h.database, h.repositoryId).map(({ name }) => name)).toEqual([
          "release-notes",
        ]);
      }),
    );
  });

  describe("reviewer's cases", () => {
    it(
      "04 rebased onto master: fork point re-derived on the master line",
      inCase(async (h) => {
        await h.c("D2");
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("master");
        await h.c("H1");
        await h.sw("F");
        await h.repo.git(["rebase", "--quiet", "--onto", "master", "dev"]);
        await h.sync();

        await expectBranch(h, "F", "H1", ["F1"]);
        expect(h.stored("F")?.forkedFrom).toBe("master");
      }),
    );

    it(
      "06a merged into dev then continued, recorded before",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.mg("Y", "F");
        await h.sw("F");
        await h.c("F2");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2"]);
      }),
    );

    it(
      "06b merged into dev then continued, first seen after",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("dev");
        await h.mg("Y", "F");
        await h.sw("F");
        await h.c("F2");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2"]);
      }),
    );

    it(
      "07a dev fast-forwarded to the recorded branch: fork point kept",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        await h.ffto("dev", "F");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2"]);
      }),
    );

    it(
      "08 fast-forwarded into dev before first sight: empty, too few (known)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.ffto("dev", "F");
        await h.sync();

        await expectBranch(h, "F", "F2", []);
      }),
    );

    it(
      "09 fast-forwarded then continued, first sight: only F3, too few (known), never the whole history",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.ffto("dev", "F");
        await h.sw("F");
        const f3 = await h.c("F3");
        await h.cpick("master", f3);
        await h.sync();

        await expectBranch(h, "F", "F2", ["F3"]);
      }),
    );

    it(
      "10a swapped merge M(dev, F) written to F",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.swapmerge("M", "dev", "F", "F");
        await h.sync();

        await expectBranch(h, "F", "D2", ["F1", "F2"]);
      }),
    );

    it(
      "11a rebased, then the old head merged back: both copies listed (same patch-ids)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        const old = await h.rev("HEAD");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.repo.git(["rebase", "--quiet", "dev"]);
        await h.sync();
        await h.mg("M", old);
        await h.sync();

        await expectBranch(h, "F", "D2", ["F1", "F1", "F2", "F2"]);
        await expectOrder(h, "F", ["F2", "F1", "F2", "F1"]);
        const ids = (await h.changeSet("F")).commits.map(({ patchId }) => patchId);
        expect(new Set(ids).size).toBe(2);
      }),
    );

    it(
      "12a side line pulled in, then a child branch",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.detach();
        const side = await h.c("S1");
        await h.sw("F");
        await h.c("F2");
        await h.mg("M", side);
        await h.sync();
        await expectBranch(h, "F", "D1", ["F1", "F2", "S1"]);
        await expectOrder(h, "F", ["S1", "F2", "F1"]);

        await h.nb("C");
        await h.c("C1");
        await h.sync();
        await expectBranch(h, "C", "D1", ["C1", "F1", "F2", "S1"]);
        await expectOrder(h, "C", ["C1", "S1", "F2", "F1"]);
      }),
    );

    it(
      "12b side tip held by a teammate's tracked branch is still listed",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.nb("teammate");
        await h.c("S1");
        await h.sw("F");
        const f2 = await h.c("F2");
        await h.mg("M", "teammate");
        await h.sync();
        await h.cpick("uat", f1);
        await h.cpick("uat", f2);
        await fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });

        await expectBranch(h, "F", "D1", ["F1", "F2", "S1"]);
      }),
    );

    it(
      "13a another feature merged in: its commit is listed too, too many (known)",
      inCase(async (h) => {
        await h.nb("A");
        await h.c("A1");
        await h.sw("dev");
        await h.nb("B");
        await h.c("B1");
        await h.mg("M", "A");
        await h.c("B2");
        await h.sync();

        await expectBranch(h, "B", "D1", ["A1", "B1", "B2"]);
      }),
    );

    it(
      "14 stack: the child's change set holds the parent's commits (rule 5)",
      inCase(async (h) => {
        await h.nb("P");
        await h.c("P1");
        await h.c("P2");
        await h.nb("C");
        await h.c("C1");
        await h.sync();

        await expectBranch(h, "P", "D1", ["P1", "P2"]);
        await expectBranch(h, "C", "D1", ["C1", "P1", "P2"]);
      }),
    );

    it(
      "16a name reused for unrelated work, not seen deleted: re-derived",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        const firstSeen = h.stored("F")?.firstSeenAt;
        await h.sw("dev");
        await h.c("D2");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.nb("F");
        await h.c("N1");
        await h.sync();

        await expectBranch(h, "F", "D2", ["N1"]);
        expect(h.stored("F")?.firstSeenAt).toBe(firstSeen);
      }),
    );

    it(
      "16b name reused and the old head pruned from the mirror: re-derived",
      inCase(async (h) => {
        await h.nb("F");
        const oldHead = await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.nb("F");
        await h.c("N1");
        await fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });
        await h.pruneMirror();
        await expect(
          runGit([`--git-dir=${h.mirrorPath}`, "cat-file", "-e", `${oldHead}^{commit}`]),
        ).rejects.toThrow();
        await h.track();

        await expectBranch(h, "F", "D2", ["N1"]);
      }),
    );

    it(
      "17 deleted, then restored and continued: fork point kept, first seen kept",
      inCase(async (h) => {
        await h.nb("F");
        const old = await h.c("F1");
        await h.sync();
        const firstSeen = h.stored("F")?.firstSeenAt;
        await h.sw("dev");
        await h.c("D2");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.sync();
        expect(h.stored("F")?.deletedAt).not.toBeNull();
        await h.nb("F", old);
        await h.c("F2");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2"]);
        expect(h.stored("F")).toMatchObject({ deletedAt: null, firstSeenAt: firstSeen });
      }),
    );

    it(
      "17 variant: a deleted name back on unrelated work restarts, first seen included",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        const firstSeen = h.stored("F")?.firstSeenAt;
        await h.sw("dev");
        await h.c("D2");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.sync();
        await h.nb("F");
        await h.c("N1");
        await h.sync();

        await expectBranch(h, "F", "D2", ["N1"]);
        expect(h.stored("F")?.deletedAt).toBeNull();
        expect(h.stored("F")?.firstSeenAt).not.toBe(firstSeen);
      }),
    );

    it(
      "X1 fast-forwarded into dev, seen deleted, restored and amended: fork point kept by rule 2",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        const old = await h.c("F2");
        await h.sync();
        await h.ffto("dev", "F");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.sync();
        expect(h.stored("F")?.deletedAt).not.toBeNull();
        const firstSeen = h.stored("F")?.firstSeenAt;
        await h.nb("F", old);
        await writeFile(join(h.repo.dir, "extra.txt"), "y\n");
        await h.repo.git(["add", "extra.txt"]);
        await h.repo.git(["commit", "--quiet", "--amend", "-m", "F2b"]);
        await h.cpick("master", await h.rev("F"));
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2b"]);
        // The old head is off the new line: a restart, with rule 2's fork point.
        expect(h.stored("F")?.deletedAt).toBeNull();
        expect(h.stored("F")?.firstSeenAt).not.toBe(firstSeen);
      }),
    );

    it(
      "X2 partly in dev, seen deleted, then a teammate's line merges the old head: fork point kept by rule 2",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        const old = await h.c("F2");
        await h.sync();
        await h.ffto("dev", f1);
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.sync();
        expect(h.stored("F")?.deletedAt).not.toBeNull();
        await h.detach(f1);
        await h.c("T1");
        await h.mg("M", old);
        await h.repo.git(["branch", "--force", "F", "HEAD"]);
        await h.sw("F");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2", "T1"]);
        await expectOrder(h, "F", ["F2", "T1", "F1"]);
      }),
    );

    it(
      "X3 merged into dev, seen deleted, name reused from the dev tip: lists F1 too, too many (known)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.mg("Y", "F");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.sync();
        await h.nb("F");
        await h.c("N1");
        await h.sync();

        await expectBranch(h, "F", "D2", ["F1", "N1"]);
        await expectOrder(h, "F", ["N1", "F1"]);
      }),
    );

    it(
      "a deleted branch with no own commits, back on master work: restarted through the compare plan",
      inCase(async (h) => {
        await h.nb("F");
        await h.sync();
        const firstSeen = h.stored("F")?.firstSeenAt;
        await h.sw("dev");
        await h.repo.git(["branch", "--quiet", "-D", "F"]);
        await h.sync();
        expect(h.stored("F")?.deletedAt).not.toBeNull();
        await h.sw("master");
        await h.c("H1");
        await h.nb("F");
        await h.c("N1");
        await h.sync();

        await expectBranch(h, "F", "H1", ["N1"]);
        expect(h.stored("F")).toMatchObject({ forkedFrom: "master", deletedAt: null });
        expect(h.stored("F")?.firstSeenAt).not.toBe(firstSeen);
      }),
    );

    it(
      "a side that reached dev only through the merged feature stays listed (arrival base, not the tip)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.detach();
        const side = await h.c("S1");
        await h.sw("F");
        await h.c("F2");
        await h.mg("M", side);
        await h.sw("dev");
        await h.c("D2");
        await h.mg("Y", "F");
        await h.sync();

        // dev's tip reaches S1, so measuring from it would drop S1 and could read as `in`.
        await expectBranch(h, "F", "D1", ["F1", "F2", "S1"]);
        await expectOrder(h, "F", ["S1", "F2", "F1"]);
      }),
    );

    it(
      "21a orphan branch: no boundary, a typed error and never the whole history",
      inCase(async (h) => {
        await h.repo.git(["checkout", "--quiet", "--orphan", "F"]);
        await h.repo.git(["rm", "-rfq", "."]);
        await h.c("O1");
        await h.sync();

        expect(h.stored("F")?.forkPointSha).toBeNull();
        await expect(h.changeSet("F")).rejects.toMatchObject({
          name: "ChangeSetUnavailableError",
          reason: "no-boundary",
        });
      }),
    );

    it(
      "22a foxtrot: dev fast-forwarded through the merge lists D2 too, too many (known)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M", "dev");
        await h.sync();
        await h.ffto("dev", "F");
        await h.sync();

        await expectBranch(h, "F", "D1", ["D2", "F1"]);
        await expectOrder(h, "F", ["D2", "F1"]);
      }),
    );

    it(
      "25a no own commits, then one",
      inCase(async (h) => {
        await h.nb("F");
        await h.sync();
        expect(await h.forkName("F")).toBe("D1");
        await h.c("F1");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1"]);
      }),
    );

    it(
      "25b no own commits, fast-forwarded to a newer dev, then one",
      inCase(async (h) => {
        await h.nb("F");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.repo.git(["merge", "--quiet", "--ff-only", "dev"]);
        await h.sync();
        await expectBranch(h, "F", "D2", []);

        await h.c("F1");
        await h.sync();
        await expectBranch(h, "F", "D2", ["F1"]);
      }),
    );

    it(
      "26 merge dev, merged to dev, more work, merge dev again",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M1", "dev");
        await h.sync();
        await h.sw("dev");
        await h.c("D3");
        await h.mg("Y", "F");
        await h.sw("F");
        await h.c("F2");
        await h.sw("dev");
        await h.c("D4");
        await h.sw("F");
        await h.mg("M2", "dev");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2"]);
        await expectOrder(h, "F", ["F2", "F1"]);
      }),
    );

    it(
      "27b side tip off the dev line, then the feature merged to dev",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("dev");
        await h.nb("Z");
        await h.c("Z1");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M", "dev");
        await h.sw("Z");
        await h.mg("ZM", "dev");
        await h.ffto("dev", "Z");
        await h.repo.git(["branch", "--quiet", "-D", "Z"]);
        await h.sw("dev");
        await h.mg("Y", "F");
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1"]);
      }),
    );

    it(
      "28a merged into dev, then fast-forwarded to the dev merge: re-derived past the merge",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.mg("Y", "F");
        await h.sync();
        await h.sw("F");
        await h.repo.git(["merge", "--quiet", "--ff-only", "dev"]);
        await h.sync();

        await expectBranch(h, "F", "D2", ["F1"]);
      }),
    );

    it(
      "28b same, continued, the new commit alone copied to master",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        await h.mg("Y", "F");
        await h.sync();
        await h.sw("F");
        await h.repo.git(["merge", "--quiet", "--ff-only", "dev"]);
        await h.sync();
        const f2 = await h.c("F2");
        await h.cpick("master", f2);
        await h.sync();

        await expectBranch(h, "F", "D2", ["F1", "F2"]);
      }),
    );

    it(
      "28e amended after a fast-forward into dev: fork point kept below the own commits",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        await h.ffto("dev", "F");
        await h.sw("F");
        await writeFile(join(h.repo.dir, "extra.txt"), "y\n");
        await h.repo.git(["add", "extra.txt"]);
        await h.repo.git(["commit", "--quiet", "--amend", "-m", "F2b"]);
        await h.cpick("master", await h.rev("F"));
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2b"]);
      }),
    );

    it(
      "31 side line that had merged dev itself before the pull",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.detach();
        await h.c("S1");
        await h.sw("dev");
        const dev = await h.c("D2");
        await h.detach("F");
        await h.c("S1b");
        await h.mg("SM", dev);
        const side = await h.c("S2");
        await h.sw("F");
        await h.c("F2");
        await h.mg("M", side);
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1", "F2", "S1b", "S2"]);
        await expectOrder(h, "F", ["S2", "S1b", "F2", "F1"]);
      }),
    );

    it(
      "34 octopus of dev and uat: no resolution by parent count (rule 4; the model listed res:M from git output)",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("uat");
        await h.c("U1");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.repo.git(["merge", "--quiet", "--no-ff", "--no-edit", "-m", "M", "dev", "uat"]);
        await h.sync();

        await expectBranch(h, "F", "D1", ["F1"]);
      }),
    );

    it(
      "36 child merges the parent's update: parent commits stay in the child's set (rule 5)",
      inCase(async (h) => {
        await h.nb("P");
        await h.c("P1");
        await h.nb("C");
        await h.c("C1");
        await h.sw("P");
        await h.c("P2");
        await h.sw("C");
        await h.mg("M", "P");
        await h.c("C2");
        const p1 = await h.rev("P~1");
        const c1 = await h.rev("C^1^1");
        const c2 = await h.rev("C");
        await h.sync();
        await h.cpick("master", p1);
        await h.cpick("master", c1);
        await h.cpick("master", c2);
        await fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });

        await expectBranch(h, "C", "D1", ["C1", "C2", "P1", "P2"]);
      }),
    );
  });

  describe("reasons for no change set", () => {
    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "no recorded fork point is no-boundary, before any git read",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        const { result, calls } = await countGitCalls(() =>
          computeChangeSet({
            database: h.database,
            mirrorPath: h.mirrorPath,
            repositoryId: h.repositoryId,
            branch: "F",
            headSha: h.stored("F")?.headSha ?? "",
            forkPointSha: null,
            environmentBranches: ["dev"],
            gitVersion: h.gitVersion,
            at: new Date(),
          }).catch((caught: unknown) => caught),
        );
        expect(result).toBeInstanceOf(ChangeSetUnavailableError);
        expect(result).toMatchObject({ reason: "no-boundary", branch: "F" });
        expect(calls).toEqual([]);
      }),
    );

    it(
      "a head the mirror lacks is head-missing",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        const row = h.stored("F");
        const error = await computeChangeSet({
          database: h.database,
          mirrorPath: h.mirrorPath,
          repositoryId: h.repositoryId,
          branch: "F",
          headSha: "9".repeat(40),
          forkPointSha: row?.forkPointSha ?? null,
          environmentBranches: ["dev"],
          gitVersion: h.gitVersion,
          at: new Date(),
        }).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ChangeSetUnavailableError);
        expect(error).toMatchObject({ reason: "head-missing", branch: "F" });
      }),
    );

    it(
      "a fork point off the head line is boundary-off-line",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("dev");
        const elsewhere = await h.c("D2");
        await h.sync();
        await expect(
          computeChangeSet({
            database: h.database,
            mirrorPath: h.mirrorPath,
            repositoryId: h.repositoryId,
            branch: "F",
            headSha: await h.rev("F"),
            forkPointSha: elsewhere,
            environmentBranches: ["dev"],
            gitVersion: h.gitVersion,
            at: new Date(),
          }),
        ).rejects.toMatchObject({ reason: "boundary-off-line" });
      }),
    );
  });

  describe("a merge whose resolution cannot be read", () => {
    it(
      "fails the change set as resolution-failed instead of dropping the merge",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.sw("dev");
        const d2 = await h.c("D2");
        await h.sync();
        // A merge whose tree the mirror doesn't have: git can't re-merge it.
        const broken = await runGit(
          [
            `--git-dir=${h.mirrorPath}`,
            "hash-object",
            "-t",
            "commit",
            "-w",
            "--literally",
            "--stdin",
          ],
          {
            input: `tree ${"1".repeat(40)}\nparent ${f1}\nparent ${d2}\nauthor A <a@fixture.test> 1 +0000\ncommitter C <c@fixture.test> 1 +0000\n\nbroken\n`,
          },
        );

        await expect(
          computeChangeSet({
            database: h.database,
            mirrorPath: h.mirrorPath,
            repositoryId: h.repositoryId,
            branch: "F",
            headSha: broken,
            forkPointSha: await h.rev("dev~1"),
            environmentBranches: ["dev"],
            gitVersion: h.gitVersion,
            at: new Date(),
          }),
        ).rejects.toMatchObject({ name: "ChangeSetUnavailableError", reason: "resolution-failed" });
      }),
    );
  });

  describe("batching", () => {
    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "a change set costs the same processes for 2 merges as for 8, and caches patch-ids",
      inCase(async (h) => {
        const build = async (branch: string, merges: number) => {
          await h.nb(branch, "dev");
          // One work tree, so one git command at a time.
          /* eslint-disable no-await-in-loop */
          for (let i = 0; i < merges; i++) {
            await h.c(`${branch}-own-${i}`);
            await h.sw("dev");
            await h.c(`${branch}-dev-${i}`);
            await h.sw(branch);
            await h.mg(`${branch}-merge-${i}`, "dev");
          }
          /* eslint-enable no-await-in-loop */
        };
        await build("small", 2);
        await build("large", 8);
        await h.sync();

        const small = await countGitCalls(() => h.changeSet("small"));
        const large = await countGitCalls(() => h.changeSet("large"));
        expect(large.result.commits).toHaveLength(8);
        expect(large.calls).toHaveLength(small.calls.length);

        const scheme = patchIdScheme(h.gitVersion);
        const shas = large.result.commits.map(({ sha }) => sha);
        expect(getCommitPatchIds(h.database, h.repositoryId, scheme, shas).size).toBe(8);
        const again = await countGitCalls(() => h.changeSet("large"));
        expect(again.calls.length).toBeLessThan(large.calls.length);
      }),
    );
  });
});
