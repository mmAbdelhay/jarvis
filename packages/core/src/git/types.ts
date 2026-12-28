// The spec names `GitProvider` as one of the interfaces `core` depends on
// (Components → core/ — orchestrator). Git is OS access, so `core` declares
// the shape and `platform` implements it over `simple-git`; this is the same
// injected seam as `Spawner`, `CommandRunner` and `SessionStore`.

/** git's own porcelain status letters, plus `?` for untracked. */
export type GitStatusLetter = "M" | "A" | "D" | "R" | "C" | "U" | "?";

export type GitFileChange = {
  /** Repo-relative POSIX path. May be Arabic or mixed-script. */
  path: string;
  status: GitStatusLetter;
  insertions: number;
  deletions: number;
  staged: boolean;
};

export type GitChanges = {
  repoPath: string;
  /** Branch name, or the short SHA when `detached` is true. */
  branch: string;
  detached: boolean;
  files: GitFileChange[];
  insertions: number;
  deletions: number;
  /** The branch this one tracks ("origin/main"), when it tracks one. */
  upstream?: string;
  /** Commits here and not on `upstream`, and the other way round. Both 0
   *  (or absent) without an upstream. */
  ahead?: number;
  behind?: number;
};

// `beforeLine`/`afterLine` are written as explicit `| undefined` rather than
// optional properties because every diff line sets both keys — one of them to
// undefined — and the renderer reads them positionally. Optionals would invite
// conditional spreads at every construction site for no gain.
export type GitDiffLine = {
  kind: "context" | "added" | "removed";
  /** The line's text with the leading +/-/space marker already stripped. */
  text: string;
  beforeLine: number | undefined;
  afterLine: number | undefined;
};

export type GitDiffHunk = {
  /** The verbatim `@@ -a,b +c,d @@ …` header line. */
  header: string;
  lines: GitDiffLine[];
};

export type GitFileDiff = {
  path: string;
  /**
   * True when the file's content is genuinely binary — confirmed by git
   * itself (`Binary files … differ`) or by reading the file and finding a
   * NUL byte. `false` here does not mean the diff is safe to render in
   * full: check `tooLarge` too.
   */
  binary: boolean;
  /**
   * True when the file (untracked) or its diff (tracked) exceeded the
   * provider's size cap and was never read or parsed, so `hunks` is empty
   * and whether the content is really binary is unknown — `binary` stays
   * `false` in this case rather than guessing. Optional so existing
   * consumers that only checked `binary` are unaffected; a consumer that
   * wants to tell a real binary file apart from "too large to show" (e.g.
   * to offer "open externally" instead of "not displayable") must check
   * this field explicitly.
   */
  tooLarge?: boolean;
  hunks: GitDiffHunk[];
};

export type GitCommitResult = {
  /** Short SHA, as git prints it. */
  sha: string;
  filesChanged: number;
};

export type GitFailureCode =
  | "not-a-repo"
  | "nothing-staged"
  | "empty-message"
  | "conflict"
  | "failed"
  // GitRemoteOps' own refusals.
  | "invalid-branch"
  | "no-upstream"
  | "no-remote"
  | "diverged"
  | "rejected"
  | "detached"
  | "no-gh"
  // GitHub refused the sign-in: expired, revoked or never made.
  | "signed-out"
  // GitWorktrees' own.
  | "not-a-worktree"
  | "base-dirty"
  | "worktree-dirty"
  // checkout's own: the PR head could not be pinned.
  | "fetch-failed"
  | "pr-head-mismatch"
  | "branch-diverged";

export type GitFailure = { code: GitFailureCode; detail: string };

// Git failures are values, not exceptions. The spec's error-handling table
// says a git error is "shown in the Changes view, never blocks the
// assistant" — a returned outcome makes that structural instead of relying
// on every call site remembering a try/catch.
export type GitOutcome<T> = { ok: true; value: T } | { ok: false; error: GitFailure };

export type GitBranches = {
  /** The checked-out branch; the short SHA when `detached`. */
  current: string;
  detached: boolean;
  /** Every local branch, in git's own order. */
  local: string[];
};

export type GitPullResult = {
  /** Whether HEAD moved — false when there was nothing to bring in. */
  updated: boolean;
};

export type GitPushResult = {
  remote: string;
  branch: string;
  /** True when this push also made `remote/branch` the upstream. */
  upstreamSet: boolean;
};

export type GitPullRequest = {
  url: string;
  /** False when one was already open for this branch and is reused. */
  created: boolean;
};

/**
 * The Changes view's branch, pull, push and pull-request controls — a
 * separate seam from GitProvider because these reach the network (a
 * remote, GitHub) and the other five never do. Every method answers with a
 * GitOutcome, never a rejection, like GitProvider's.
 */
export interface GitRemoteOps {
  branches(repoPath: string): Promise<GitOutcome<GitBranches>>;
  /** Checks out `name`, creating it from HEAD first when `create`. Local
   *  changes travel with the switch, as plain `git switch` does; git
   *  itself refuses a switch they would be lost in. */
  switchBranch(repoPath: string, name: string, create: boolean): Promise<GitOutcome<null>>;
  /** Fast-forward only: never a merge commit, never a conflict. */
  pull(repoPath: string): Promise<GitOutcome<GitPullResult>>;
  /** Pushes the current branch; one with no upstream yet is pushed to
   *  `origin` (or the only remote) and starts tracking it. Never forced. */
  push(repoPath: string): Promise<GitOutcome<GitPushResult>>;
  /** The open pull request for the current branch, or a new one (`gh pr
   *  create --fill`) — pushing first when the branch has commits its
   *  remote does not. */
  pullRequest(repoPath: string): Promise<GitOutcome<GitPullRequest>>;
}

export type GitWorktree = {
  /** Where the session should run: the new worktree, or the same
   *  subdirectory of it when the project is a subdirectory of its repo. */
  path: string;
  branch: string;
};

export type GitWorktreeInfo = {
  /** The repository the worktree was made from — its main checkout. */
  base: string;
  /** The worktree's own branch. */
  branch: string;
  /** What the main checkout has out: where a merge back would land. Empty
   *  when it is detached. */
  baseBranch: string;
};

/**
 * One git worktree per agent session, so agents working the same project
 * at once each have their own checkout and branch instead of writing over
 * one another. Every method answers with a GitOutcome, never a rejection.
 */
export interface GitWorktrees {
  /** A new worktree of `repoPath`'s repository on a new branch from HEAD,
   *  named from `label`. */
  create(repoPath: string, label: string): Promise<GitOutcome<GitWorktree>>;
  /** A worktree on `branch` at exactly `sha` (a PR's head commit), after fetching origin's
   *  branch. Refused when origin's branch is not at `sha` (`pr-head-mismatch`), when the fetch
   *  fails and the local branch is not already at `sha` (`fetch-failed`), when the local branch
   *  cannot fast-forward to `sha` (`branch-diverged`) or is checked out dirty
   *  (`worktree-dirty`). An existing worktree (or the main checkout) on the branch is reused. A
   *  name that fails git's ref rules, starts with `-` or `+`, or holds `@{` is `invalid-branch`. */
  checkout(repoPath: string, branch: string, sha: string): Promise<GitOutcome<GitWorktree>>;
  /** What `path` is a worktree of — null when it is a main checkout (or no
   *  repository's at all, which is the same "nothing to merge back"). */
  info(path: string): Promise<GitOutcome<GitWorktreeInfo | null>>;
  /** Merges the worktree's branch into whatever the main checkout has out
   *  (`--no-ff`). Refused while either side has uncommitted changes, and
   *  backed out completely on a conflict — the main checkout is never left
   *  mid-merge. */
  mergeBack(path: string): Promise<GitOutcome<{ into: string }>>;
  /** Removes the worktree, keeping its branch. Refused while it has
   *  uncommitted changes, as `git worktree remove` itself refuses. */
  remove(path: string): Promise<GitOutcome<null>>;
}

export interface GitProvider {
  changes(repoPath: string): Promise<GitOutcome<GitChanges>>;
  diff(repoPath: string, filePath: string): Promise<GitOutcome<GitFileDiff>>;
  stage(repoPath: string, paths: string[]): Promise<GitOutcome<null>>;
  unstage(repoPath: string, paths: string[]): Promise<GitOutcome<null>>;
  commit(repoPath: string, message: string): Promise<GitOutcome<GitCommitResult>>;
}
