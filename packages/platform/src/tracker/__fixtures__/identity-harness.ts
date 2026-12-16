import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

import { vi } from "vitest";

import { createFixtureRepo, type FixtureRepo } from "./index.js";
import type { BranchPresence, ChangeSet, TrackedBranch } from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";
import { parseGitVersion } from "../git/version.js";
import { trackRepositoryBranches, type TrackBranchesResult } from "../identity/branch-tracking.js";
import { type ChangeSetRequest, computeChangeSet } from "../identity/change-set.js";
import { computeBranchPresence } from "../identity/presence.js";
import { createMirror, fetchMirror } from "../mirror/mirror-git.js";
import { insertAccountProfile } from "../settings/account-profiles.js";
import { insertRepository } from "../settings/repositories.js";
import { getTrackedBranch } from "../settings/tracked-branches.js";

import { createTestDatabase, type TestDatabase, workProfile } from "./test-database.js";

export const ENVIRONMENT_BRANCHES = ["dev", "uat", "master"];

const installedGitVersion = async (): Promise<string> => {
  const version = parseGitVersion(await runGit(["--version"]));
  if (version === null) {
    throw new Error("Could not read the installed git version");
  }
  return version;
};

/**
 * One repo's history built with the reviewer's helpers (`/tmp/pr-tracker-fork-rule-review/lib.sh`),
 * a real mirror of it, and a migrated database. `sync` fetches and tracks, like a repo sync.
 */
export interface IdentityHarness {
  readonly repo: FixtureRepo;
  readonly database: DatabaseSync;
  readonly repositoryId: string;
  readonly mirrorPath: string;
  readonly gitVersion: string;
  exclusions: string[];
  sync(): Promise<TrackBranchesResult>;
  /** Tracks without fetching first. */
  track(): Promise<TrackBranchesResult>;
  stored(branch: string): TrackedBranch | undefined;
  changeSet(branch: string): Promise<ChangeSet>;
  /** Presence in an environment named after its branch. */
  presence(branch: string, environmentBranch: string): Promise<BranchPresence>;
  /** Change-set subjects sorted, merge resolutions as `res:<subject>`, repeats kept. */
  changeSetNames(branch: string): Promise<string[]>;
  /** The stored fork point's subject; null when none is recorded. */
  forkName(branch: string): Promise<string | null>;
  rev(ref: string): Promise<string>;
  /** A commit adding `<name>.txt`. */
  c(name: string): Promise<string>;
  /** A commit rewriting the shared `cf.txt`, so merges of two of them conflict. */
  ce(name: string): Promise<string>;
  sw(ref: string): Promise<void>;
  nb(name: string, start?: string): Promise<void>;
  detach(ref?: string): Promise<void>;
  mg(message: string, ref: string): Promise<string>;
  /** A merge that resolves a `cf.txt` conflict by hand when there is one. */
  mgc(message: string, ref: string): Promise<string>;
  ffto(target: string, source: string): Promise<void>;
  cpick(target: string, sha: string): Promise<string>;
  /** `M(first, second)` written to `branch`: the swapped-merge shape. */
  swapmerge(message: string, first: string, second: string, branch: string): Promise<void>;
  /** Drops objects nothing references from the mirror, like a gc after a force-push. */
  pruneMirror(): Promise<void>;
  dispose(): Promise<void>;
}

/** `new_case` from lib.sh: R on dev, uat and master at R, then D1 on dev. */
export const createIdentityHarness = async (): Promise<IdentityHarness> => {
  // A step that throws undoes the ones before it: the caller never gets a harness to dispose.
  const cleanups: Array<() => Promise<void>> = [];
  try {
    const store: TestDatabase = await createTestDatabase();
    cleanups.push(() => store.close());
    const workspace = await mkdtemp(join(tmpdir(), "tracker-identity-"));
    cleanups.push(() => rm(workspace, { recursive: true, force: true }));
    const repo = await createFixtureRepo({ initialBranch: "dev" });
    cleanups.push(() => repo.dispose());
    const profile = insertAccountProfile(store.database, workProfile);
    const { id: repositoryId } = insertRepository(store.database, {
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    });
    const mirrorPath = join(workspace, "mirror.git");
    await createMirror({
      path: mirrorPath,
      remoteUrl: repo.dir,
      refFormat: "files",
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    const gitVersion = await installedGitVersion();
    let syncCount = 0;

    const git = (args: readonly string[]) => repo.git(args);
    const commitFile = (name: string, file: string) => repo.commit(name, { [file]: name });
    const mgc = async (message: string, ref: string) => {
      try {
        return await repo.merge(ref, message);
      } catch {
        await writeFile(join(repo.dir, "cf.txt"), `resolved-${message}\n`);
        await git(["add", "cf.txt"]);
        await git(["commit", "--quiet", "-m", message]);
        return git(["rev-parse", "HEAD"]);
      }
    };
    const subjectOf = (sha: string) => git(["log", "-1", "--format=%s", sha]);
    const changeSetRequest = (branch: string): ChangeSetRequest => {
      const row = getTrackedBranch(store.database, repositoryId, branch);
      if (row === undefined) {
        throw new Error(`Branch ${branch} is not tracked`);
      }
      return {
        database: store.database,
        mirrorPath,
        repositoryId,
        branch,
        headSha: row.headSha,
        forkPointSha: row.forkPointSha,
        environmentBranches: ENVIRONMENT_BRANCHES,
        gitVersion,
        at: new Date("2026-11-02T00:00:00Z"),
      };
    };

    const harness: IdentityHarness = {
      repo,
      database: store.database,
      repositoryId,
      mirrorPath,
      gitVersion,
      exclusions: [],
      async sync() {
        await fetchMirror({ path: mirrorPath, timeoutMilliseconds: 60_000 });
        return harness.track();
      },
      track() {
        syncCount += 1;
        return trackRepositoryBranches({
          database: store.database,
          repositoryId,
          mirrorPath,
          environmentBranches: ENVIRONMENT_BRANCHES,
          exclusions: harness.exclusions,
          gitVersion,
          at: new Date(Date.parse("2026-11-01T00:00:00Z") + syncCount * 60_000),
        });
      },
      stored: (branch) => getTrackedBranch(store.database, repositoryId, branch),
      changeSet: (branch) => computeChangeSet(changeSetRequest(branch)),
      presence: (branch, environmentBranch) =>
        computeBranchPresence({
          ...changeSetRequest(branch),
          environment: environmentBranch,
          environmentBranch,
        }),
      async changeSetNames(branch) {
        const { commits } = await harness.changeSet(branch);
        return commits
          .map(({ subject, origin }) =>
            origin === "merge-resolution" ? `res:${subject}` : subject,
          )
          .toSorted();
      },
      async forkName(branch) {
        const fork = harness.stored(branch)?.forkPointSha ?? null;
        return fork === null ? null : subjectOf(fork);
      },
      rev: (ref) => git(["rev-parse", "--verify", `${ref}^{commit}`]),
      c: (name) => commitFile(name, `${name}.txt`),
      ce: (name) => commitFile(name, "cf.txt"),
      async sw(ref) {
        await git(["switch", "--quiet", ref]);
      },
      async nb(name, start) {
        await git(["switch", "--quiet", "-c", name, ...(start === undefined ? [] : [start])]);
      },
      async detach(ref) {
        await git(["switch", "--quiet", "--detach", ...(ref === undefined ? [] : [ref])]);
      },
      mg: (message, ref) => repo.merge(ref, message),
      mgc,
      async ffto(target, source) {
        await harness.sw(target);
        await git(["merge", "--quiet", "--ff-only", source]);
      },
      async cpick(target, sha) {
        await harness.sw(target);
        await git(["cherry-pick", sha]);
        return git(["rev-parse", "HEAD"]);
      },
      async swapmerge(message, first, second, branch) {
        await harness.detach(first);
        await mgc(message, second);
        await git(["branch", "--force", branch, "HEAD"]);
        await harness.sw(branch);
      },
      async pruneMirror() {
        await runGit([`--git-dir=${mirrorPath}`, "reflog", "expire", "--expire=now", "--all"]);
        await runGit([`--git-dir=${mirrorPath}`, "gc", "--quiet", "--prune=now"]);
      },
      async dispose() {
        await store.close();
        await repo.dispose();
        await rm(workspace, { recursive: true, force: true });
      },
    };

    await harness.ce("R");
    await git(["branch", "uat"]);
    await git(["branch", "master"]);
    await harness.c("D1");
    return harness;
  } catch (error) {
    for (const cleanup of cleanups.toReversed()) {
      await cleanup().catch(() => undefined);
    }
    throw error;
  }
};

const findRealGit = async (): Promise<string> => {
  if (process.platform === "win32") {
    throw new Error("the #!/bin/sh git wrapper needs a POSIX system");
  }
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

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/**
 * Runs `run` with each git call whose arguments contain `pattern` held until `meanwhile` is done,
 * so a test can change the store between a run's reads and its writes. `pattern` is put in a
 * single-quoted shell word, so it must not hold a quote.
 */
export const runWithGitHeld = async <T>(
  pattern: string,
  run: () => Promise<T>,
  meanwhile: () => unknown,
): Promise<T> => {
  const binDirectory = await mkdtemp(join(tmpdir(), "tracker-holding-git-"));
  const held = join(binDirectory, "held");
  const release = join(binDirectory, "release");
  await writeFile(
    join(binDirectory, "git"),
    `#!/bin/sh\ncase "$*" in *'${pattern}'*) : >> '${held}'; while [ ! -e '${release}' ]; do sleep 0.02; done ;; esac\nexec '${await findRealGit()}' "$@"\n`,
  );
  await chmod(join(binDirectory, "git"), 0o755);
  vi.stubEnv("PATH", `${binDirectory}${delimiter}${process.env.PATH ?? ""}`);
  try {
    let settled = false;
    const running = run();
    running.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    // Polled in order: each check depends on whether the last one found the call held.
    /* eslint-disable no-await-in-loop */
    while (!(await exists(held))) {
      if (settled) {
        throw new Error(`No git call matched ${JSON.stringify(pattern)}`);
      }
      await sleep(20);
    }
    /* eslint-enable no-await-in-loop */
    await meanwhile();
    await writeFile(release, "");
    return await running;
  } finally {
    await writeFile(release, "");
    vi.unstubAllEnvs();
    await rm(binDirectory, { recursive: true, force: true });
  }
};

/** Puts a logging git first on PATH for the length of `run`: one line of arguments per process. */
export const countGitCalls = async <T>(
  run: () => Promise<T>,
): Promise<{ result: T; calls: string[] }> => {
  const binDirectory = await mkdtemp(join(tmpdir(), "tracker-counting-git-"));
  const log = join(binDirectory, "calls.log");
  const wrapper = join(binDirectory, "git");
  await writeFile(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${await findRealGit()}' "$@"\n`,
  );
  await chmod(wrapper, 0o755);
  await writeFile(log, "");
  vi.stubEnv("PATH", `${binDirectory}${delimiter}${process.env.PATH ?? ""}`);
  try {
    const result = await run();
    const calls = (await readFile(log, "utf8")).split("\n").filter((line) => line !== "");
    return { result, calls };
  } finally {
    vi.unstubAllEnvs();
    await rm(binDirectory, { recursive: true, force: true });
  }
};
