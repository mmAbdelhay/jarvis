import { GitError, runGit } from "../git/run.js";
import { buildEnvironment } from "../process/run-command.js";

import {
  InvalidRevisionError,
  isAncestor,
  platformOf,
  validatedRevision,
  validatedSha,
} from "./commit-reads.js";
import {
  assertMirrorFetchIsSafe,
  assertMirrorPushRunsNoConfiguredCommands,
  assertMirrorRemote,
  MIRROR_SSH_COMMAND,
  NO_HOOKS_ARGS,
  runHookFreeGit,
} from "./mirror-git.js";

/** One branch's objects over ssh; the push of a copy is usually small. */
export const PUSH_TIMEOUT_MILLISECONDS = 10 * 60 * 1000;

/** One ref listing over ssh. */
export const LS_REMOTE_TIMEOUT_MILLISECONDS = 60 * 1000;

export interface PushBranchOptions {
  mirrorPath: string;
  /** The commit to push, e.g. a worktree's HEAD; the mirror shares its objects. */
  sourceSha: string;
  branch: string;
  /** The remote's branch tip the push expects; null expects the branch to be absent. */
  expectedSha: string | null;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  timeoutMilliseconds?: number | undefined;
  /** The repo's remote; when given, the mirror's own must be exactly it. */
  remoteUrl?: string | undefined;
  /** Jarvis: the host OS, from the entry point: `runGit` stops a timed-out push by process group off `win32`. */
  platform?: NodeJS.Platform | undefined;
}

/**
 * - `pushed`: the remote and the mirror's own branch now point at `sourceSha`. `upToDate` when
 *   the remote already had exactly that (git's `=`), e.g. a retry after an unknown outcome.
 * - `lease-failed`: the remote branch wasn't what `expectedSha` said (it exists, moved or is gone).
 * - `rejected`: the remote refused it (a protected branch, a hook); `reason` is git's summary.
 */
export type PushBranchResult =
  | { kind: "pushed"; upToDate: boolean }
  | { kind: "lease-failed" }
  | { kind: "rejected"; reason: string };

export interface PushRefStatus {
  /** git's one-character flag: `!` for rejected, others for success. */
  flag: string;
  to: string;
  summary: string;
}

/** The environment a mirror's push or `ls-remote` runs in: an ssh that can't prompt. */
export const sshEnvironment = (baseEnvironment: NodeJS.ProcessEnv | undefined) =>
  buildEnvironment(baseEnvironment ?? process.env, { GIT_SSH_COMMAND: MIRROR_SSH_COMMAND });

const branchRef = (branch: string) => {
  // A valid ref, but `git branch` refuses such names, and they read as options elsewhere.
  if (branch.startsWith("-")) {
    throw new InvalidRevisionError(branch);
  }
  return validatedRevision(`refs/heads/${branch}`);
};

/** `refs/heads/<branch>`, checked by git's own rules too, which know more than the local one. */
export const checkedBranchRef = async (branch: string): Promise<string> => {
  const ref = branchRef(branch);
  await runGit(["check-ref-format", ref]);
  return ref;
};

/** Ref lines of `git push --porcelain`: `<flag>\t<from>:<to>\t<summary>`. Pure. */
export const parsePushPorcelain = (output: string): PushRefStatus[] =>
  output
    .split("\n")
    .map((line) => line.split("\t"))
    .filter((fields) => fields.length === 3 && fields[0]?.length === 1)
    .map(([flag = "", refs = "", summary = ""]) => ({
      flag,
      to: refs.slice(refs.lastIndexOf(":") + 1),
      summary,
    }));

/**
 * A push's outcome from its porcelain line for `ref`; undefined when git printed none, or more
 * than one (a push to several URLs), since then the outcome can't be told. Pure.
 */
export const classifyPushStatus = (
  statuses: readonly PushRefStatus[],
  ref: string,
): PushBranchResult | undefined => {
  const matching = statuses.filter((candidate) => candidate.to === ref);
  const [status] = matching;
  if (status === undefined || matching.length > 1) {
    return undefined;
  }
  if (status.flag !== "!") {
    return { kind: "pushed", upToDate: status.flag === "=" };
  }
  // The remote's own ref check losing a race with another push is a lease failure too.
  const remoteMoved =
    status.summary.startsWith("[remote rejected]") &&
    (status.summary.includes("cannot lock ref") || status.summary.includes("expected"));
  return status.summary.includes("stale info") || remoteMoved
    ? { kind: "lease-failed" }
    : { kind: "rejected", reason: status.summary };
};

/** git finished the push without exactly one line for the ref, so whether it happened isn't known. */
export class UnknownPushOutcomeError extends Error {
  constructor(readonly ref: string) {
    super(
      `git didn't report exactly one outcome for ${ref}, so it isn't known whether it changed.`,
    );
    this.name = "UnknownPushOutcomeError";
  }
}

/**
 * Throws, before any push, unless the mirror has exactly one remote URL (`expectedUrl` when given)
 * and its config names nothing a push would run or redirect to.
 */
export const assertMirrorPushIsSafe = async (
  mirrorPath: string,
  expectedUrl: string | undefined,
): Promise<void> => {
  await assertMirrorRemote(mirrorPath, expectedUrl);
  await assertMirrorPushRunsNoConfiguredCommands(mirrorPath);
};

export interface LeasedPushOptions {
  mirrorPath: string;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  timeoutMilliseconds?: number | undefined;
  /** Jarvis: the host OS, from the entry point: `runGit` stops a timed-out push by process group off `win32`. */
  platform?: NodeJS.Platform | undefined;
}

/** `git push --porcelain --no-verify --force-with-lease=<ref>:<lease> origin <refspec>`, hooks off. */
const leasedPushArgs = (mirrorPath: string, ref: string, lease: string, refspec: string) => [
  `--git-dir=${mirrorPath}`,
  ...NO_HOOKS_ARGS,
  "push",
  "--porcelain",
  "--no-verify",
  `--force-with-lease=${ref}:${lease}`,
  "origin",
  refspec,
];

/**
 * The outcome of one leased push of `refspec` for `ref`, from git's porcelain: a refusal by git or
 * the remote is an answer; ssh, network and timeout failures throw the `GitError`, and a push git
 * finished without exactly one line for `ref` throws `UnknownPushOutcomeError`. Only the push and
 * delete functions here and in `mirror-delete` run it, after their own checks.
 */
export const runLeasedPush = async (
  options: LeasedPushOptions,
  ref: string,
  lease: string,
  refspec: string,
): Promise<PushBranchResult> => {
  let output: string;
  try {
    output = await runHookFreeGit(leasedPushArgs(options.mirrorPath, ref, lease, refspec), {
      baseEnvironment: sshEnvironment(options.baseEnvironment),
      timeoutMilliseconds: options.timeoutMilliseconds ?? PUSH_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });
  } catch (error) {
    const result =
      error instanceof GitError
        ? classifyPushStatus(parsePushPorcelain(error.stdout), ref)
        : undefined;
    if (result === undefined || result.kind === "pushed") {
      throw error;
    }
    return result;
  }
  const result = classifyPushStatus(parsePushPorcelain(output), ref);
  if (result === undefined) {
    throw new UnknownPushOutcomeError(ref);
  }
  return result;
};

/**
 * Pushes `sourceSha` to `refs/heads/<branch>` on the mirror's remote with
 * `--force-with-lease=refs/heads/<branch>:<expectedSha or empty>` (docs/05 "Force-push guard").
 * A successful push also moves the mirror's own branch, through its fetch refspec, so reads see
 * it before the next fetch. Expecting absent, a branch already at `sourceSha` is git's `=` and
 * reads as `pushed` with `upToDate`, so a retry after an unknown outcome is safe.
 * Refuses, before any push, a mirror with a second or unexpected remote URL or planted push config.
 * Needs the repo's mirror lock. Other failures (ssh, network, timeout) throw the `GitError`.
 */
export const pushBranch = async (options: PushBranchOptions): Promise<PushBranchResult> => {
  const { mirrorPath } = options;
  const sourceSha = validatedSha(options.sourceSha);
  const expected = options.expectedSha === null ? "" : validatedSha(options.expectedSha);
  const ref = await checkedBranchRef(options.branch);
  await assertMirrorPushIsSafe(mirrorPath, options.remoteUrl);
  return runLeasedPush(options, ref, expected, `${sourceSha}:${ref}`);
};

export interface FastForwardPushOptions extends Omit<PushBranchOptions, "expectedSha"> {
  /** The branch's tip the plan was made from: the push's lease, and what `sourceSha` must contain. */
  expectedSha: string;
}

/** `not-fast-forward`: `sourceSha` doesn't contain `expectedSha`, so nothing was pushed. */
export type FastForwardPushResult = PushBranchResult | { kind: "not-fast-forward" };

/**
 * A push that never rewrites history (docs/05 "Sync copy"): refused before any network call unless
 * `expectedSha` is an ancestor of `sourceSha`, then `pushBranch` with the lease at `expectedSha`,
 * so the remote can't have moved meanwhile either. Needs the repo's mirror lock.
 */
export const pushFastForward = async (
  options: FastForwardPushOptions,
): Promise<FastForwardPushResult> => {
  const expectedSha = validatedSha(options.expectedSha);
  const sourceSha = validatedSha(options.sourceSha);
  if (!(await isAncestor(options.mirrorPath, expectedSha, sourceSha, platformOf(options)))) {
    return { kind: "not-fast-forward" };
  }
  return pushBranch({ ...options, sourceSha, expectedSha });
};

/**
 * The branch's tip on the mirror's remote (`ls-remote --heads`), or null when it has no such
 * branch. For "the copy branch already exists → refuse". Network, read-only.
 */
export const readRemoteBranchSha = async (
  mirrorPath: string,
  branch: string,
  options: {
    baseEnvironment?: NodeJS.ProcessEnv | undefined;
    timeoutMilliseconds?: number | undefined;
    /** The repo's remote; when given, the mirror's own must be exactly it. */
    remoteUrl?: string | undefined;
    /** Jarvis: the host OS, from the entry point. */
    platform?: NodeJS.Platform | undefined;
  } = {},
): Promise<string | null> => {
  const ref = await checkedBranchRef(branch);
  await assertMirrorFetchIsSafe(mirrorPath, options.remoteUrl);
  const output = await runHookFreeGit(
    [`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, "ls-remote", "--heads", "origin", ref],
    {
      baseEnvironment: sshEnvironment(options.baseEnvironment),
      timeoutMilliseconds: options.timeoutMilliseconds ?? LS_REMOTE_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    },
  );
  // A pattern matches any ref ending in it (`x/<branch>` too), so only the exact name counts.
  const line = output
    .split("\n")
    .map((entry) => entry.split("\t"))
    .find(([, name]) => name === ref);
  return line?.[0] ?? null;
};
