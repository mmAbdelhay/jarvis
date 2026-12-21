import { GitError, runGit } from "../git/run.js";

import { validatedSha } from "./commit-reads.js";
import {
  hasMirrorCommit,
  NO_HOOKS_ARGS,
  readMirrorBranchSha,
  runHookFreeGit,
} from "./mirror-git.js";
import {
  assertMirrorPushIsSafe,
  checkedBranchRef,
  readRemoteBranchSha,
  runLeasedPush,
} from "./mirror-push.js";

/**
 * Where a deleted branch's last commit is kept: outside `refs/heads/*`, so the mirror's fetch
 * refspec never prunes it and branch listings never see it, and still a ref, so gc keeps it.
 */
export const DELETED_BRANCH_REF_PREFIX = "refs/tracker/deleted/";

/** One restore point: the branch as it was deleted. */
export interface DeletedBranchRef {
  branch: string;
  sha: string;
}

interface RemoteBranchOptions {
  mirrorPath: string;
  branch: string;
  /** The repo's remote: the mirror's one `remote.origin.url` must be exactly it. */
  remoteUrl: string;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  timeoutMilliseconds?: number | undefined;
  /** Jarvis: the host OS, from the entry point: `runGit` stops a timed-out push by process group off `win32`. */
  platform?: NodeJS.Platform | undefined;
}

export interface DeleteRemoteBranchOptions extends RemoteBranchOptions {
  /** The branch's tip the plan showed: the delete's lease, and the commit kept for a restore. */
  expectedSha: string;
}

/**
 * - `deleted`: this call deleted the branch; the remote and the mirror no longer have it.
 * - `lease-failed`: the remote branch isn't at `expectedSha`, so nothing was deleted.
 * - `already-gone`: the remote has no such branch, and this call did not delete it: someone else
 *   did, or an earlier attempt whose outcome wasn't known. Log it as gone, never as deleted by the
 *   tracker. The restore ref is kept all the same.
 * - `rejected`: the remote refused it (a protected branch, a hook); `reason` is git's summary.
 */
export type DeleteRemoteBranchResult =
  | { kind: "deleted" }
  | { kind: "lease-failed" }
  | { kind: "already-gone" }
  | { kind: "rejected"; reason: string };

export interface RestoreRemoteBranchOptions extends RemoteBranchOptions {
  /** The commit a delete kept under its restore ref. */
  sha: string;
}

/** `name-taken`: the remote has a branch of that name again, so nothing was overwritten. */
export type RestoreRemoteBranchResult =
  | { kind: "restored" }
  | { kind: "name-taken" }
  | { kind: "rejected"; reason: string };

/** A restore asked for a commit no delete kept, so nothing is pushed. */
export class MissingRestoreRefError extends Error {
  constructor(
    readonly branch: string,
    readonly sha: string,
  ) {
    super(`No deleted copy of ${branch} at ${sha} is kept in the mirror; nothing was restored.`);
    this.name = "MissingRestoreRefError";
  }
}

/**
 * The delete or restore push itself failed in transit (ssh, network, timeout), so the remote may
 * have changed. Only the push throws it: a failure before the push is the plain error, nothing sent.
 */
export class PushTransportError extends Error {
  constructor(
    readonly ref: string,
    readonly gitError: GitError,
  ) {
    super(
      gitError.timedOut
        ? `The push of ${ref} timed out, so it isn't known whether the remote changed.`
        : `The push of ${ref} failed, so it isn't known whether the remote changed.`,
    );
    this.name = "PushTransportError";
  }
}

// Only the push's own git failure is a transport failure; a classified outcome passes through.
const pushOrTransportError = async (
  ...parameters: Parameters<typeof runLeasedPush>
): ReturnType<typeof runLeasedPush> => {
  try {
    return await runLeasedPush(...parameters);
  } catch (error) {
    throw error instanceof GitError ? new PushTransportError(parameters[1], error) : error;
  }
};

// Hex chunks, each marked with an `x` a SHA never holds: lower case only, so a case-insensitive
// `files` backend can't merge two names, no `/` from the branch, so no directory/file clash, and
// every path part well under a filesystem's 255-byte limit.
const ENCODED_CHUNK_LENGTH = 120;
const ENCODED_SEGMENT = /^x(?:[0-9a-f]{2})+$/u;
const ENCODED_CHUNK = new RegExp(`.{1,${ENCODED_CHUNK_LENGTH}}`, "gu");

const encodeBranch = (branch: string): string =>
  (Buffer.from(branch, "utf8").toString("hex").match(ENCODED_CHUNK) ?? [])
    .map((chunk) => `x${chunk}`)
    .join("/");

/** The branch a restore ref's encoded parts name; undefined when they aren't one we wrote. */
const decodeBranch = (segments: readonly string[]): string | undefined => {
  const wellFormed =
    segments.length > 0 &&
    segments.every(
      (segment, index) =>
        ENCODED_SEGMENT.test(segment) &&
        (index === segments.length - 1 || segment.length === ENCODED_CHUNK_LENGTH + 1),
    );
  if (!wellFormed) {
    return undefined;
  }
  const branch = Buffer.from(segments.map((segment) => segment.slice(1)).join(""), "hex").toString(
    "utf8",
  );
  // Bytes that aren't UTF-8 decode lossily and so don't round-trip.
  return encodeBranch(branch) === segments.join("/") ? branch : undefined;
};

/** `refs/tracker/deleted/<branch as hex parts>/<sha>`, from a branch name and a full SHA. */
export const deletedBranchRef = (branch: string, sha: string): string =>
  `${DELETED_BRANCH_REF_PREFIX}${encodeBranch(branch)}/${validatedSha(sha)}`;

const mirrorGit = (mirrorPath: string, args: readonly string[]) =>
  runHookFreeGit([`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, ...args]);

// Ref reads fire no hook, so a mirror refused for writing can still be listed.
const readMirrorGit = (mirrorPath: string, args: readonly string[]) =>
  runGit([`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, ...args]);

const readRef = async (mirrorPath: string, ref: string): Promise<string | null> => {
  try {
    return await readMirrorGit(mirrorPath, ["rev-parse", "--verify", "--quiet", ref]);
  } catch (error) {
    // With --quiet, exit 1 means only "no such ref"; a broken repo exits 128.
    if (error instanceof GitError && error.exitCode === 1) {
      return null;
    }
    throw error;
  }
};

/** Every restore point the mirror keeps. A ref not in our encoding, or not at its named SHA, is skipped. */
export const listDeletedBranchRefs = async (mirrorPath: string): Promise<DeletedBranchRef[]> => {
  const output = await readMirrorGit(mirrorPath, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    DELETED_BRANCH_REF_PREFIX,
  ]);
  return output
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      // Ref names can't contain spaces.
      const space = line.indexOf(" ");
      const objectName = line.slice(0, space);
      const parts = line
        .slice(space + 1)
        .slice(DELETED_BRANCH_REF_PREFIX.length)
        .split("/");
      const sha = parts.pop();
      const branch = decodeBranch(parts);
      return branch !== undefined && sha === objectName ? [{ branch, sha }] : [];
    });
};

/** Whether the mirror keeps `branch` as deleted at `sha`. */
export const hasDeletedBranchRef = async (
  mirrorPath: string,
  branch: string,
  sha: string,
): Promise<boolean> => {
  await checkedBranchRef(branch);
  return (await readRef(mirrorPath, deletedBranchRef(branch, sha))) === sha;
};

/** Drops the mirror's own branch while it is still at `sha`, as a fetch's prune would. */
const dropMirrorBranchAt = async (mirrorPath: string, branch: string, ref: string, sha: string) => {
  if ((await readMirrorBranchSha(mirrorPath, branch)) === sha) {
    await mirrorGit(mirrorPath, ["update-ref", "-d", ref, sha]);
  }
};

/**
 * Deletes `refs/heads/<branch>` on the mirror's remote with
 * `--force-with-lease=refs/heads/<branch>:<expectedSha>` (docs/05 "Archive / clean up branches").
 * Refuses, before any write, a mirror whose remote isn't exactly `remoteUrl` or whose config names
 * a command a push would run. Then keeps the commit as a restore ref, safe from gc and the fetch's
 * prune, for `restoreRemoteBranch`; a refused delete drops it again unless it was there before.
 * git reports a branch already gone as a failed lease, so a failed lease asks the remote which.
 * Needs the repo's mirror lock. ssh, network and timeout failures of the push throw
 * `PushTransportError`, and a push git ends without exactly one line for the branch throws
 * `UnknownPushOutcomeError`; both keep the restore ref, as the delete may have happened. Any other
 * throw means nothing was deleted.
 * Known limit: a mirror re-clone (e.g. after a remote URL change, which may mean another repo)
 * drops the restore refs on purpose; the activity log keeps the SHA for a manual restore.
 */
export const deleteRemoteBranch = async (
  options: DeleteRemoteBranchOptions,
): Promise<DeleteRemoteBranchResult> => {
  const { mirrorPath } = options;
  const sha = validatedSha(options.expectedSha);
  const ref = await checkedBranchRef(options.branch);
  const restoreRef = deletedBranchRef(options.branch, sha);
  await assertMirrorPushIsSafe(mirrorPath, options.remoteUrl);
  if (!(await hasMirrorCommit(mirrorPath, sha))) {
    throw new Error(
      `The mirror doesn't have ${options.branch} at ${sha}, so it couldn't be kept for a restore; nothing was deleted.`,
    );
  }
  const keptBefore = (await readRef(mirrorPath, restoreRef)) === sha;
  await mirrorGit(mirrorPath, ["update-ref", "--no-deref", restoreRef, sha]);
  const forget = async () => {
    if (!keptBefore) {
      await mirrorGit(mirrorPath, ["update-ref", "-d", restoreRef, sha]);
    }
  };

  const result = await pushOrTransportError(options, ref, sha, `:${ref}`);
  // Mirror tidying after the push is best effort: its outcome stands, and the next fetch prunes.
  const tidy = (work: () => Promise<void>) => work().catch(() => undefined);
  if (result.kind === "pushed") {
    // The push's own tracking update drops it; this covers a mirror that was behind the remote.
    await tidy(() => dropMirrorBranchAt(mirrorPath, options.branch, ref, sha));
    return { kind: "deleted" };
  }
  if (result.kind === "rejected") {
    await tidy(forget);
    return result;
  }
  const remoteSha = await readRemoteBranchSha(mirrorPath, options.branch, {
    baseEnvironment: options.baseEnvironment,
    remoteUrl: options.remoteUrl,
    platform: options.platform,
  });
  if (remoteSha === null) {
    await tidy(() => dropMirrorBranchAt(mirrorPath, options.branch, ref, sha));
    return { kind: "already-gone" };
  }
  await forget();
  return { kind: "lease-failed" };
};

/**
 * Re-creates `refs/heads/<branch>` on the mirror's remote at `sha`, expecting it absent
 * (`--force-with-lease=refs/heads/<branch>:`), so it never overwrites a branch of that name.
 * Throws, before any push, unless a delete kept that commit (`MissingRestoreRefError`), the
 * mirror's remote is exactly `remoteUrl`, and its config names no command a push would run.
 * A branch already back at exactly `sha` reads as restored. The restore ref stays. Needs the
 * repo's mirror lock. ssh, network and timeout failures of the push throw `PushTransportError`.
 * Known limit: after a mirror re-clone the restore ref is gone, so this refuses; the activity log
 * keeps the SHA for a manual restore.
 */
export const restoreRemoteBranch = async (
  options: RestoreRemoteBranchOptions,
): Promise<RestoreRemoteBranchResult> => {
  const { mirrorPath } = options;
  const sha = validatedSha(options.sha);
  const ref = await checkedBranchRef(options.branch);
  await assertMirrorPushIsSafe(mirrorPath, options.remoteUrl);
  if (!(await hasDeletedBranchRef(mirrorPath, options.branch, sha))) {
    throw new MissingRestoreRefError(options.branch, sha);
  }
  const result = await pushOrTransportError(options, ref, "", `${sha}:${ref}`);
  if (result.kind === "pushed") {
    return { kind: "restored" };
  }
  return result.kind === "lease-failed" ? { kind: "name-taken" } : result;
};
