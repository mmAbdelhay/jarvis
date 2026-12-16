import type {
  ForcePushGuardResult,
  ForcePushRefusal,
  ForcePushTeammateCommit,
  ForcePushTeammatePullRequest,
} from "../model.js";

/** One commit the push would rewrite, as the mirror has it. */
export interface GuardCommit {
  sha: string;
  authorName: string;
  authorEmail: string;
}

export interface GuardPullRequest {
  number: number;
  authorLogin: string | null;
}

/** What the guard needs to know about one branch a plan force-pushes. */
export interface ForcePushGuardInput {
  repositoryId: string;
  branch: string;
  /** The branch's SHA when the plan was made; the push's lease. Null when it doesn't exist. */
  leaseSha: string | null;
  /** The repo's mapped environment branches. */
  environmentBranches: readonly string[];
  /** GitHub-protected branches; undefined while the tracker doesn't know them. */
  protectedBranches: readonly string[] | undefined;
  /** The repo's default branch, if a sync has read it. */
  defaultBranch: string | undefined;
  /** The repo profile's `my_identities`: logins and emails. */
  myIdentities: readonly string[];
  /** Commits on the branch that the push would rewrite. */
  commits: readonly GuardCommit[];
  /** Open PRs whose head is the branch. */
  openPullRequests: readonly GuardPullRequest[];
  /** A fast-forward push: it rewrites nothing, so `commits` and PRs aren't judged. */
  fastForward?: boolean;
}

const REFUSAL_REASONS: Readonly<Record<ForcePushRefusal, string>> = {
  "environment-branch": "it is an environment branch",
  "protected-branch": "it is a protected branch",
  "default-branch-unknown":
    "the repo's default branch isn't known until a GitHub sync, so it could be the protected one",
};

/** Why the guard refuses, worded for the user. */
export const describeRefusal = (refusal: ForcePushRefusal): string => REFUSAL_REASONS[refusal];

const NOREPLY_PATTERN = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/iu;

/** The GitHub login a noreply address stands for, so a commit made through the web UI counts as its login. */
export const noreplyLogin = (email: string): string | undefined =>
  NOREPLY_PATTERN.exec(email.trim())?.[1];

const sameIdentity = (left: string, right: string): boolean =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

const isMine = (identities: readonly string[], identity: string | null | undefined): boolean =>
  identity !== null &&
  identity !== undefined &&
  identities.some((known) => sameIdentity(known, identity));

const commitIsMine = (identities: readonly string[], commit: GuardCommit): boolean =>
  isMine(identities, commit.authorEmail) || isMine(identities, noreplyLogin(commit.authorEmail));

/**
 * The force-push guard (docs/05) as pure rules. An environment or protected branch is refused with
 * no override; without protection data the default branch counts as protected. A branch with
 * someone else's commits or open PR is a teammate branch: only the user's override runs it. A
 * fast-forward push rewrites nothing, so it gets the refusals but never the teammate check.
 */
export const evaluateForcePush = (input: ForcePushGuardInput): ForcePushGuardResult => {
  const protectionKnown = input.protectedBranches !== undefined;
  const protectedBranches =
    input.protectedBranches ?? (input.defaultBranch === undefined ? [] : [input.defaultBranch]);
  const refusals: ForcePushRefusal[] = [];
  // Ignoring case refuses more, never less: a mapping typed in another case still names the branch.
  if (input.environmentBranches.some((branch) => sameIdentity(branch, input.branch))) {
    refusals.push("environment-branch");
  }
  if (protectedBranches.some((branch) => sameIdentity(branch, input.branch))) {
    refusals.push("protected-branch");
  }
  // Without protection data or the default branch, any branch could be the protected one.
  if (!protectionKnown && input.defaultBranch === undefined) {
    refusals.push("default-branch-unknown");
  }

  // A fast-forward keeps everyone's commits, so there is no teammate's work to warn about.
  const fastForward = input.fastForward === true;
  const teammateCommits: ForcePushTeammateCommit[] = fastForward
    ? []
    : input.commits
        .filter((commit) => !commitIsMine(input.myIdentities, commit))
        .map(({ sha, authorName, authorEmail }) => ({ sha, authorName, authorEmail }));
  const teammatePullRequests: ForcePushTeammatePullRequest[] = fastForward
    ? []
    : input.openPullRequests
        .filter((pull) => !isMine(input.myIdentities, pull.authorLogin))
        .map(({ number, authorLogin }) => ({ number, authorLogin }));

  const authors = [
    ...teammateCommits.map(({ authorEmail }) => authorEmail),
    ...teammatePullRequests.map(({ authorLogin }) => authorLogin ?? "a deleted account"),
  ];
  const teammateAuthors = authors.filter(
    (author, i) => authors.findIndex((earlier) => sameIdentity(earlier, author)) === i,
  );

  const verdict =
    refusals.length > 0 ? "refused" : teammateAuthors.length > 0 ? "teammate-branch" : "allowed";
  return {
    repositoryId: input.repositoryId,
    branch: input.branch,
    verdict,
    refusals,
    leaseSha: input.leaseSha,
    protectionKnown,
    teammateCommits,
    teammatePullRequests,
    teammateAuthors,
    ...(fastForward ? { fastForward: true } : {}),
  };
};
