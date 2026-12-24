// Domain types from docs/03-concepts-and-data-model.md, shared by every layer.

export type FeatureKind = "feature" | "bug" | "hotfix";

export type FeatureState = "active" | "done" | "archived";

export type MemberRole = "main" | "env-copy" | "stack";

/**
 * Per feature × repo × environment, then rolled up to the worst repo status. `unknown` is what
 * couldn't be read or told, so a guess never shows as `in`.
 */
export type EnvironmentStatus =
  | "in"
  | "partial"
  | "pr-open"
  | "blocked-by-stack"
  | "missing"
  | "held"
  | "not-targeted"
  | "unknown";

export type PrOpenFlag = "conflict" | "checks-failing" | "review-pending" | "draft";

export type EvidenceSource = "auto" | "manual";

export type EvidenceConfidence = "strong" | "medium" | "weak";

/**
 * A write action's life (docs/05 "Confirmation model"). `conflict`: a repo part stopped on a
 * cherry-pick conflict and its worktree is kept for a continue or an abort; it ends `continued`,
 * `aborted` or `failed` once no part is left open. The last six are final.
 */
export type ActionState =
  | "awaiting-approval"
  | "approved"
  | "running"
  | "conflict"
  | "succeeded"
  | "failed"
  | "aborted"
  | "continued"
  | "rejected"
  | "expired";

export type ApprovalMode = "self" | "user";

/** A GitHub account the tracker acts as. Never the "active" gh account by accident. */
export interface AccountProfile {
  id: string;
  label: string;
  githubLogin: string;
  tokenSource: "gh" | "keychain";
  /** Host part of the SSH remote: "github.com" or an alias from ~/.ssh/config. */
  sshHost: string;
  commitName: string;
  commitEmail: string;
  /** Logins and emails that count as "me" for the force-push guard. */
  myIdentities: string[];
}

/** A github.com account `gh` is logged in to, for picking a profile's login. Never carries a token. */
export interface GhAccount {
  login: string;
  host: string;
  /** gh's active account; the tracker never switches it. */
  active: boolean;
  scopes: string[];
  /** gh's own check result, e.g. `success`, `error`, `timeout`. */
  state: string;
}

/** A set of repos whose branches, features and environments never mix with another's (spec 025). */
export interface Workspace {
  id: string;
  name: string;
  /** Home Jarvis project's origin key (`host/owner/name`, lowercase); absent when unlinked. */
  projectKey?: string;
}

/** Sets up a tracker for a Jarvis project: a workspace linked to it, with the project's repo. */
export interface ProjectTrackerSetUpInput {
  projectKey: string;
  projectName: string;
  profileId?: string;
}

export interface ProjectTrackerSetUp {
  workspace: Workspace;
  repository: Repository;
}

/** What a workspace holds, for the delete dialog: merged-away features aren't counted. */
export interface WorkspaceContents {
  repositories: number;
  features: number;
}

/** How many items need attention in one workspace, for counts that cover every workspace. */
export interface WorkspaceAttentionCount {
  workspaceId: string;
  count: number;
}

/** Which workspace a read covers: an id or a name; without one, the default workspace. */
export interface WorkspaceScope {
  workspace?: string;
}

/** A read's workspace: the one named, else the named repo's, else the default one. */
export interface WorkspaceReadScope extends WorkspaceScope {
  /** A repo label or `owner/name`; one of another workspace than the one named is refused. */
  repo?: string;
}

export interface Environment {
  /**
   * Environments are defined per workspace; the name is unique within it. Always set on what the
   * tracker returns; ignored on an edited list, which is saved to the workspace it is sent for.
   */
  workspaceId?: string;
  name: string;
  /** Position in the promotion order (dev → uat → master). Warnings and column order only. */
  order?: number;
  color?: string;
}

export interface RepoEnvironmentBranch {
  environment: string;
  branch: string;
}

export interface Repository {
  id: string;
  /** The one workspace it belongs to; its environment mapping uses that workspace's environments. */
  workspaceId: string;
  owner: string;
  name: string;
  label: string;
  accountProfileId: string;
  remoteUrl?: string;
  environments: RepoEnvironmentBranch[];
  /** Cross-repo order (e.g. backend before portal). Raises warnings, never blocks. */
  order?: number;
  enabled: boolean;
}

/** What a repo rename forgot of its grouping: the new name is a different repo. */
export interface FeatureLinksWiped {
  /** Every member, manual ones included. */
  members: number;
  manualMembers: number;
  unlinks: number;
  /** Dismissed suggestions on either side, which may now be raised again. */
  dismissedSuggestions: number;
}

/** A repo after an update; `wipedFeatureLinks` only when the update renamed it. */
export interface RepositoryUpdateResult {
  repository: Repository;
  wipedFeatureLinks?: FeatureLinksWiped;
}

/** One part of the account check (docs/05 "Account check"). */
export interface AccessCheckPart {
  passed: boolean;
  /** What was seen, or what failed and how to fix it. */
  message: string;
  /** Machine-readable cause of a failure, e.g. `login-mismatch`, `not-found`, `permission-denied`. */
  reason?: string;
}

export interface AccessCheckParts {
  /** GitHub API as the profile's token: login, repo visible, push access. */
  api: AccessCheckPart;
  /** `ssh -T git@<ssh_host>` answers as the profile's login. */
  ssh: AccessCheckPart;
  /** `git ls-remote` through the repo's remote URL. */
  remote: AccessCheckPart;
}

/** The latest account check of a repo. Passing enables the repo; failing disables it. */
export interface RepositoryAccessCheck {
  repositoryId: string;
  /** ISO 8601. */
  checkedAt: string;
  passed: boolean;
  parts: AccessCheckParts;
  /** Login the token belongs to, when the API answered. */
  apiLogin?: string;
  /** Login the SSH key belongs to, when ssh answered. */
  sshLogin?: string;
  /** Push permission on the repo, when the API returned it. */
  canPush?: boolean;
  /** One line summing up the result, e.g. "API as X ✓, SSH as X ✓, push ✓". */
  message: string;
}

/** Which GitHub repository to read the facts of, and optionally which profiles may read it. */
export interface GitHubRepositoryInspectInput {
  owner: string;
  name: string;
  /** Try only these profiles, in this order. Absent: every profile, the owner's own first. */
  profileIds?: string[];
}

/** What GitHub says about a repo, read with the first profile whose token could see it. */
export interface GitHubRepositoryFacts {
  /** The profile that could read the repo; null when none could. */
  profileId: string | null;
  defaultBranch: string | null;
  /** At most 500 names, as GitHub lists them. */
  branches: string[];
  /** The branch list was cut at 500. */
  truncated: boolean;
}

/** One reviewed AI fill draft: one tracker (workspace) to create, or to add to and fill gaps in. */
export interface ApplyDraftInput {
  /** The existing tracker to fill; null for a new one. */
  workspaceId: string | null;
  name: string;
  linkProjectKey: string | null;
  /** The final order. For an existing tracker it starts with its current list (after `renames`). */
  environments: string[];
  repos: {
    owner: string;
    name: string;
    label: string;
    profileId: string;
    /** Already tracked in `workspaceId`: only its empty environment cells are filled. */
    existing: boolean;
    /** Only filled cells; for an existing repo, gaps only (a cell already set is left alone). */
    mapping: { environment: string; branch: string }[];
    /** Accepted branch suggestions on an existing repo: each overwrites that cell, set or not. */
    overrides: { environment: string; branch: string }[];
    /** An accepted account suggestion: set `profileId` on an existing repo (it is checked again). */
    profileOverride: boolean;
  }[];
  /** Accepted environment-name suggestions. */
  renames: { from: string; to: string }[];
}

/** A draft either applied whole or stored nothing; `error` is a short message for the user. */
export type ApplyDraftResult =
  | { ok: true; workspaceId: string; repositoryIds: string[] }
  | { ok: false; error: string };

/** How a mirror stores its refs; decided once when the mirror is created. */
export type MirrorRefFormat = "files" | "reftable";

/** Why the last mirror fetch failed. */
export interface MirrorFailure {
  /** Core's `MirrorErrorKind` (e.g. `case-collision`, `timeout`); a plain string here so older rows still read. */
  kind: string;
  message: string;
}

/** The local mirror of a repo: where it came from and how its last fetch went. */
export interface RepositoryMirrorStatus {
  repositoryId: string;
  /** The remote URL the mirror was cloned from; a different effective URL means a re-clone. */
  remoteUrl: string;
  refFormat: MirrorRefFormat;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  lastAttemptAt?: string;
  /** ISO 8601. */
  lastSuccessAt?: string;
  /** Branches in the mirror after the last successful fetch. */
  branchCount?: number;
  /** Set when the last attempt failed; cleared by the next success. */
  lastError?: MirrorFailure;
}

export type MirrorSyncOutcome = "synced" | "skipped" | "failed";

/** What one mirror sync did. */
export interface MirrorSyncResult {
  repositoryId: string;
  outcome: MirrorSyncOutcome;
  /** The mirror's state after the sync; absent when it has none yet. */
  status?: RepositoryMirrorStatus;
  /** Why it was skipped or failed. */
  message?: string;
}

/** A branch in a repo's local mirror. */
export interface RepositoryBranch {
  name: string;
  sha: string;
  /** Committer date of the branch tip, ISO 8601 in UTC. */
  committedAt: string;
}

export type PullRequestState = "open" | "closed" | "merged";

/** GitHub's `mergeable_state`, spelled as GitHub spells it. `unknown` also means "still computing". */
export type PullRequestMergeableState =
  | "behind"
  | "blocked"
  | "clean"
  | "dirty"
  | "draft"
  | "has_hooks"
  | "unknown"
  | "unstable";

export type PullRequestChecksState = "failing" | "pending" | "passing" | "none";

/** A PR nobody has reviewed yet is `pending`, which is what the `review-pending` flag needs. */
export type PullRequestReviewState = "changes-requested" | "approved" | "pending";

export type PullRequestMergeMethodGuess = "merge" | "squash-or-rebase";

/** Another PR named in a body or comment, resolved to its full reference. */
export interface PullRequestLink {
  owner: string;
  repo: string;
  number: number;
}

/** A PR as last synced from GitHub. `null` is what GitHub answered, not a missing value. */
export interface PullRequest {
  repositoryId: string;
  number: number;
  title: string;
  /** Capped when stored. */
  body: string | null;
  /** Null for deleted accounts. */
  authorLogin: string | null;
  headRef: string;
  headSha: string;
  /** Null when the fork was deleted. */
  headRepositoryFullName: string | null;
  baseRef: string;
  state: PullRequestState;
  draft: boolean;
  mergeableState: PullRequestMergeableState;
  checksState: PullRequestChecksState;
  reviewState: PullRequestReviewState;
  mergeCommitSha: string | null;
  /** Null until the PR is merged. */
  mergeMethodGuess: PullRequestMergeMethodGuess | null;
  url: string;
  labels: string[];
  links: PullRequestLink[];
  /** ISO 8601, like the other times here. */
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
}

export interface PullRequestFilter {
  state?: PullRequestState;
}

/** Why the last GitHub sync failed. */
export interface RepositorySyncFailure {
  /** A plain string, like `MirrorFailure.kind`, so older rows still read. */
  kind: string;
  message: string;
}

/** A branch the tracker follows in a repo. Stays recorded after it leaves the remote. */
export interface TrackedBranch {
  repositoryId: string;
  name: string;
  headSha: string;
  /**
   * Null while unknown or when no boundary was found. Kept while the old head stays on the new
   * head's first-parent line, so merges can't shift the change set; re-derived after a rewrite.
   */
  forkPointSha: string | null;
  /** The branch it forked from; set only with a fork point, and null if that couldn't be told. */
  forkedFrom: string | null;
  /** ISO 8601, like the other times here. */
  firstSeenAt: string;
  lastSeenAt: string;
  /** When it was found gone from the remote; null while it's active. */
  deletedAt: string | null;
}

/** `merge-resolution` is what someone changed by hand while merging, not an ordinary commit. */
export type ChangeSetCommitOrigin = "commit" | "merge-resolution";

export interface ChangeSetCommit {
  sha: string;
  subject: string;
  /** Null when it has none, such as an empty commit. */
  patchId: string | null;
  /** From `(cherry picked from commit <sha>)` trailers: someone's text, never proof of presence. */
  cherryPickedFrom: string[];
  origin: ChangeSetCommitOrigin;
  /** ISO 8601 in UTC; null when unreadable. A copy can't be older than this, give or take a day. */
  authoredAt: string | null;
}

/**
 * A branch's own change: what it adds on top of its fork point, without what merges brought in. A
 * branch with no boundary gets a typed error instead, never a change set of its whole history.
 */
export interface ChangeSet {
  repositoryId: string;
  branch: string;
  headSha: string;
  forkPointSha: string;
  /** Can be empty; presence then reads `no-commits`, never `all`. */
  commits: ChangeSetCommit[];
}

/** How a commit was found: an exact `sha`, a re-applied `patch-id`, or squashed through a `pull-request` or a `combined-diff`. */
export type CommitPresenceMatch = "sha" | "patch-id" | "pull-request" | "combined-diff";

export interface CommitPresent {
  sha: string;
  state: "present";
  matchedBy: CommitPresenceMatch;
  /** The environment commit that matched: the commit itself, its copy, or the squash commit. */
  environmentSha?: string;
  /** Set only when matched through a merged PR. */
  pullRequestNumber?: number;
}

export interface CommitMissing {
  sha: string;
  state: "missing";
}

/** Why a commit's presence can't be told either way. */
export type CommitPresenceUnknownReason = "unmatched-merge-resolution" | "empty-commit";

/** Neither present nor missing, so a guess never shows as either. */
export interface CommitPresenceUnknown {
  sha: string;
  state: "unknown";
  reason: CommitPresenceUnknownReason;
}

export type CommitPresence = CommitPresent | CommitMissing | CommitPresenceUnknown;

/**
 * `all` means every commit is `present`; one `unknown` commit makes it `some`, never `all`.
 * `none` means no commit is `present`, even with `unknown` ones; `some` needs at least one.
 * `no-commits` is an empty change set: nothing to find, so never `all`.
 */
export type BranchPresenceOverall = "all" | "some" | "none" | "no-commits";

/** Which of a branch's change-set commits have reached one environment. */
export interface BranchPresence {
  repositoryId: string;
  branch: string;
  environment: string;
  /** The branch that environment maps to in this repo. */
  environmentBranch: string;
  overall: BranchPresenceOverall;
  /** One per change-set commit, in change-set order. */
  commits: CommitPresence[];
}

/** A change set and its presence in one environment, from one read, so they always agree. */
export interface ChangeSetWithPresence {
  changeSet: ChangeSet;
  presence: BranchPresence;
}

/** How a repo's GitHub sync stands. An absent merge setting is unknown (no push access). */
export interface RepositorySyncStatus {
  repositoryId: string;
  /** The `owner/name` the stored data came from. */
  fullName?: string;
  defaultBranch?: string;
  allowMergeCommit?: boolean;
  allowSquashMerge?: boolean;
  allowRebaseMerge?: boolean;
  deleteBranchOnMerge?: boolean;
  /** The first-sync window the stored data was read with. */
  firstSyncWindowDays?: number;
  /** The latest PR update time fully processed, as GitHub wrote it (ISO 8601). */
  updatedAtWatermark?: string;
  /** ISO 8601. */
  lastAttemptAt?: string;
  /** ISO 8601. */
  lastSuccessAt?: string;
  /** Set when an attempt failed; cleared by the next success. */
  lastError?: RepositorySyncFailure;
  /** ISO 8601. Don't call GitHub for this repo before then. */
  rateLimitResetAt?: string;
}

export interface RepositorySyncCounts {
  /** PR rows inserted or updated. */
  written: number;
  /** PR rows removed because GitHub kept answering 404 for them. */
  removed: number;
  /** PRs that failed this run; the next run retries them. */
  pullRequestFailures: number;
  headsFetched: number;
  headFetchFailures: number;
}

interface RepositorySyncResultBase {
  counts: RepositorySyncCounts;
}

export interface RepositorySynced extends RepositorySyncResultBase {
  outcome: "synced";
}

/** Everything else was kept up to date, but the watermark and list ETags wait for the failed PRs. */
export interface RepositorySyncPartial extends RepositorySyncResultBase {
  outcome: "partial";
  /** Of the first failure: a GitHub error kind or `unexpected`. */
  kind: string;
  message: string;
  failedPullRequests: number[];
}

export interface RepositorySyncSkipped extends RepositorySyncResultBase {
  outcome: "skipped";
  message: string;
}

export interface RepositorySyncRateLimited extends RepositorySyncResultBase {
  outcome: "rate-limited";
  message: string;
  /** ISO 8601. */
  resetAt: string;
}

export interface RepositorySyncAccountProblem extends RepositorySyncResultBase {
  outcome: "account-problem";
  message: string;
}

export interface RepositorySyncFailed extends RepositorySyncResultBase {
  outcome: "failed";
  /** A GitHub error kind, `repository-changed` or `unexpected`. */
  kind: string;
  message: string;
}

/** Stopped on request, not a failure: what was read is kept and the watermark and list ETags stay. */
export interface RepositorySyncCancelled extends RepositorySyncResultBase {
  outcome: "cancelled";
  message: string;
}

/** What the GitHub half of one repo's sync did. */
export type RepositorySyncResult =
  | RepositorySynced
  | RepositorySyncPartial
  | RepositorySyncSkipped
  | RepositorySyncRateLimited
  | RepositorySyncAccountProblem
  | RepositorySyncFailed
  | RepositorySyncCancelled;

export type BranchTrackingOutcome = "tracked" | "skipped" | "failed";

/** What recording a repo's branches did after its mirror fetch. */
export interface BranchTrackingResult {
  outcome: BranchTrackingOutcome;
  /** Set when tracked. */
  counts?: BranchTrackingCounts;
  /** Why it was skipped or failed. */
  message?: string;
}

export interface BranchTrackingCounts {
  /** Branches found that are neither environment branches nor excluded. */
  tracked: number;
  markedDeleted: number;
  /** Branches whose tip couldn't be read as a commit; left as stored. */
  unreadable: number;
}

/** What one `syncRepository` did: the mirror, branch tracking and GitHub parts, and a single outcome. */
export interface RepositorySyncRun {
  repositoryId: string;
  /**
   * The GitHub outcome, except that a good GitHub sync with a failed mirror fetch is `partial`.
   * Branch tracking never changes it: its failure shows in `tracking` alone.
   */
  outcome: RepositorySyncResult["outcome"];
  mirror: MirrorSyncResult;
  tracking: BranchTrackingResult;
  github: RepositorySyncResult;
  /**
   * The one grouping run after the syncs (docs/04 §3). It spans every repo, so every run of one
   * `syncAllRepositories` carries the same result. Never changes `outcome`.
   */
  grouping?: GroupingRunResult;
  /**
   * The one status run after grouping (spec 007), with auto `done` applied. Like grouping, every
   * run of one `syncAllRepositories` carries the same result, and it never changes `outcome`.
   */
  status?: StatusRunResult;
  /** Why it isn't a plain `synced`. */
  message?: string;
}

export type StatusRunOutcome = "computed" | "skipped" | "failed";

/** What one status run after a sync read and changed. */
export interface StatusRunCounts {
  /** Features given a status: every one not archived. */
  features: number;
  branches: number;
  /** Reads that failed, shown as `unknown`. */
  unreadable: number;
  /** Features auto `done` moved to `done`. */
  done: number;
  reopened: number;
  /** State changes not written: the feature was changed, archived or merged away meanwhile. */
  refused: number;
}

/** What status did after a sync. A failure here never fails the sync. */
export interface StatusRunResult {
  outcome: StatusRunOutcome;
  /** Set when computed. */
  counts?: StatusRunCounts;
  /** Why it was skipped or failed. */
  message?: string;
}

export type GroupingOutcome = "grouped" | "skipped" | "failed";

/** What one grouping run changed. */
export interface GroupingCounts {
  /** Features made for a branch with no strong evidence. */
  created: number;
  /** Branches placed, moved or given a new role automatically; a new feature's main isn't counted. */
  placed: number;
  merged: number;
  /** Automatic members of a reused branch name taken out. */
  removed: number;
  /** Features whose automatic title or kind changed. */
  refreshed: number;
  /** Suggestions raised for the first time. */
  suggested: number;
  withdrawn: number;
  /** Decisions the store or the re-check refused: a manual decision appeared since the reads. */
  refused: number;
  /** Active branches with no change set, so no commit-based evidence. */
  skippedBranches: number;
}

/** A manual member kept although its branch name now seems to name newer work: worth a look. */
export interface ReusedManualMember {
  repositoryId: string;
  branchName: string;
  featureId: string;
}

/** What grouping did after a sync. A failure here never fails the sync. */
export interface GroupingRunResult {
  outcome: GroupingOutcome;
  /** Set when grouped. */
  counts?: GroupingCounts;
  /** Set when grouped, empty when there are none. */
  reusedManualMembers?: ReusedManualMember[];
  /** Why it was skipped or failed. */
  message?: string;
}

/** How a repo stands for sync: `getSyncStatus`'s answer. */
export interface RepositorySyncOverview {
  repositoryId: string;
  label: string;
  owner: string;
  name: string;
  enabled: boolean;
  /** Absent until a sync has recorded something. */
  status?: RepositorySyncStatus;
  /** The last GitHub sync or mirror fetch failed on the repo's account; the message points at `repo check`. */
  accountProblem?: { message: string };
  /** The last mirror fetch failed; absent once one succeeds or the repo's remote changes. */
  mirrorProblem?: MirrorFailure;
  /** ISO 8601. Set while a rate limit keeps syncs from calling GitHub for this repo. */
  rateLimitedUntil?: string;
  /**
   * The last branch tracking run in this process failed; absent once one succeeds. Kept in memory,
   * so a restart or another process (the CLI) doesn't see it.
   */
  trackingProblem?: { message: string; at: string };
  /**
   * The last grouping run in this process failed; absent once one succeeds. Grouping spans every
   * repo, so every repo shows the same one. Kept in memory, like `trackingProblem`.
   */
  groupingProblem?: { message: string; at: string };
  /** The last status run after a sync in this process failed; absent once one succeeds. */
  statusProblem?: { message: string; at: string };
}

/** Fields the user supplies when adding a profile; the id is generated. */
export type AccountProfileInput = Omit<AccountProfile, "id">;

export type AccountProfileUpdate = Partial<AccountProfileInput>;

/** New repos are always stored disabled; `environments` defaults to one same-named branch per environment of its workspace. */
export interface RepositoryInput {
  owner: string;
  name: string;
  label: string;
  accountProfileId: string;
  remoteUrl?: string;
  order?: number;
  environments?: RepoEnvironmentBranch[];
  /** Defaults to the default workspace. */
  workspaceId?: string;
}

/** `null` clears an optional field; an absent key leaves it unchanged. */
export interface RepositoryUpdate {
  owner?: string;
  name?: string;
  label?: string;
  accountProfileId?: string;
  remoteUrl?: string | null;
  order?: number | null;
}

/** The app's colour theme (docs/07 §9): fixed, or following the desktop. */
export type ThemeSetting = "light" | "dark" | "system";

/** Global settings from docs/07 §9, one stored row per key. */
export interface AppSettings {
  syncIntervalMinutes: number;
  /** Glob patterns for branches the tracker never turns into features. */
  branchExclusions: string[];
  staleAfterDays: number;
  /** Days with no activity after which a feature `in` every target environment becomes `done`. */
  doneAfterDays: number;
  /** `{branch}` and `{env}` are replaced when naming a copy branch. */
  copyBranchPattern: string;
  /** How far back the first GitHub sync looks. */
  firstSyncWindowDays: number;
  agentWriteApproval: ApprovalMode;
  /** PR label → kind, the first kind-guessing rule (docs/04 §3a). Labels match case-insensitively. */
  kindLabelMap: Record<string, FeatureKind>;
  /** Branch name prefixes per kind, the second kind-guessing rule. A prefix belongs to one kind. */
  kindBranchPrefixes: Record<FeatureKind, string[]>;
  /** Share of a branch's commits whose patch-ids must match another feature's to count as a copy, above 0 and up to 1. */
  patchIdOverlapThreshold: number;
  /** Whether the app serves MCP to local agents (docs/06); off until the owner turns it on. */
  mcpEnabled: boolean;
  /** The 127.0.0.1 port the MCP server listens on, 1024 to 65535. */
  mcpPort: number;
  /** Whether MCP agents may change grouping and holds (docs/06 "Organise"); off until the owner allows it. */
  mcpOrganise: boolean;
  /** Whether the installed app starts headless at login (Linux XDG autostart); off until turned on. */
  startAtLogin: boolean;
  /** With a tray icon, closing the window keeps the app running; off, closing quits as without one. */
  keepRunningInTray: boolean;
  /** The first-run guide was closed or finished, so it never shows again; false on a new store. */
  firstRunDone: boolean;
  /** Light, dark, or the desktop's colour scheme; `system` until the owner picks one. */
  theme: ThemeSetting;
  /**
   * The workspace open in the app (spec 025): the screens show it, and MCP tools read it when an
   * agent names none. Null for the default one; an id that no longer exists reads as the default.
   */
  openWorkspaceId: string | null;
}

/** A "not yet" flag for one environment, so an intentional gap isn't flagged. */
export interface FeatureHold {
  environment: string;
  note: string;
  createdAt: string;
}

/** Every environment, or only the listed ones; an empty list targets none. */
export type TargetEnvironments = "all" | string[];

/** One feature, bug fix or hotfix (docs/03 "Feature"). A merged-away id reads as its survivor. */
export interface Feature {
  /** `F-0042`: from a global counter, never reused. */
  id: string;
  /** Set when it was made and never changed; its members, holds and targets are all in it. */
  workspaceId: string;
  title: string;
  /** Set by the user: automatic grouping never changes it. */
  titleManual: boolean;
  kind: FeatureKind;
  kindManual: boolean;
  /** Guessed by the base heuristic (docs/04 §3a rule 3), so worth a second look. */
  kindGuessed: boolean;
  /** The branch the main member was created from; null while unknown. */
  originBase: string | null;
  /** Repos the user added before any branch exists there; the rest come from members. */
  extraRepositoryIds: string[];
  /** Environments it should reach, in promotion order. */
  targetEnvironments: TargetEnvironments;
  holds: FeatureHold[];
  state: FeatureState;
  notes: string;
  createdAt: string;
  updatedAt: string;
  /** When auto `done` last made it `done`; null while it isn't done that way. */
  doneAt: string | null;
}

/** Each docs/04 §3 rule, plus `manual` for a link the user made. */
export type EvidenceKind =
  | "cherry-pick-trailer"
  | "tracker-copy"
  | "pr-base"
  | "patch-id-overlap"
  | "env-suffix-name"
  | "same-pr-title"
  | "pr-mention"
  | "forked-from-feature-branch"
  | "same-author-files"
  | "cross-repo-pr-link"
  | "cross-repo-branch-name"
  | "cross-repo-pr-title"
  | "cross-repo-author-time"
  | "manual";

/** What a rule found; `manual` is never a suggestion. */
export type SuggestionKind = Exclude<EvidenceKind, "manual">;

export type SuggestionState = "open" | "accepted" | "dismissed";

/** A branch in a feature. Kept after the branch is deleted, as history. */
export interface FeatureMember {
  featureId: string;
  repositoryId: string;
  branchName: string;
  role: MemberRole;
  /** `env-copy` only: the environment it was made for, null when unknown. */
  forEnvironment: string | null;
  /** `env-copy` only: the branch it copies, null when unknown. */
  sourceBranch: string | null;
  /** `stack` only, and always set there: the branch it builds on. */
  parentBranch: string | null;
  /** A `manual` member is never moved or removed by automatic grouping. */
  source: EvidenceSource;
  linkedAt: string;
}

/** Why a member was put in its feature; kept while it stays there. */
export interface LinkEvidence {
  id: number;
  featureId: string;
  repositoryId: string;
  branchName: string;
  source: EvidenceSource;
  kind: EvidenceKind;
  confidence: EvidenceConfidence;
  /** E.g. "commit abc123 is cherry-pick -x of def456". */
  detail: string;
  createdAt: string;
}

/** What a suggestion would link a branch to: a feature, or the feature another branch is in. */
export type SuggestionTarget =
  | { type: "feature"; featureId: string }
  | { type: "branch"; repositoryId: string; branchName: string };

/** A medium or weak link left for the user to accept or dismiss; a dismissal is remembered. */
export interface GroupingSuggestion {
  /** Never reused. */
  id: number;
  repositoryId: string;
  branchName: string;
  target: SuggestionTarget;
  /** The role the branch would get; its fields follow `FeatureMember`'s rules. */
  role: MemberRole;
  forEnvironment: string | null;
  sourceBranch: string | null;
  parentBranch: string | null;
  kind: SuggestionKind;
  confidence: EvidenceConfidence;
  detail: string;
  state: SuggestionState;
  createdAt: string;
  /** Null while open. */
  decidedAt: string | null;
}

/** An open suggestion as the feature reads show it, with the feature accepting it would link into. */
export interface OpenSuggestion extends GroupingSuggestion {
  /** Resolved now: a merged target's survivor, or the feature the target branch is in; null when none. */
  targetFeatureId: string | null;
}

/** A feature as `listFeatures` shows it: with its members and every repo it spans. */
export interface FeatureSummary extends Feature {
  /** Deleted branches too, as history. */
  members: FeatureMember[];
  /** Repos with a member, plus extra repos, in the repo list's order. */
  repositoryIds: string[];
}

/** A member as `getFeature` shows it, with its tracked branch's state. */
export interface FeatureDetailMember extends FeatureMember {
  /** The tracked branch's last seen head; null when it has no readable tracked row. */
  headSha: string | null;
  /** When the branch was found gone from the remote; null while active or untracked. */
  deletedAt: string | null;
}

/** Everything `getFeature` knows about one feature. */
export interface FeatureDetail extends FeatureSummary {
  members: FeatureDetailMember[];
  /** Why each member is where it is. */
  evidence: LinkEvidence[];
  /** Open suggestions into this feature, or taking one of its members elsewhere. */
  suggestions: OpenSuggestion[];
  /** Stored PRs whose head is one of its members, most recently updated first. */
  pullRequests: PullRequest[];
}

/**
 * `listFeatures` filters. Without `state`, archived features are left out. Without `workspace`,
 * the named `repo`'s workspace, else the default one.
 */
export interface FeatureFilter extends WorkspaceScope {
  kind?: FeatureKind;
  state?: FeatureState;
  /** Case-insensitive, in the id, title and member branch names. */
  text?: string;
  /** A repo label or `owner/name`. */
  repo?: string;
}

/** How `findFeature` read a reference. */
export type FeatureReferenceKind = "feature-id" | "repo-branch" | "pull-request" | "branch-name";

/** A branch a reference named, and the feature it's in (null when none). */
export interface FeatureBranchMatch {
  repositoryId: string;
  branchName: string;
  featureId: string | null;
}

export interface FeatureLookup {
  matchedBy: FeatureReferenceKind;
  /** Empty when nothing matched. */
  features: FeatureSummary[];
  /** For branch and PR references: every branch the reference named. */
  branches: FeatureBranchMatch[];
  /** Plain words when the answer needs one, e.g. a branch name found in several repos. */
  message?: string;
}

/** An active tracked branch in no feature, with the open suggestions for it. */
export interface UnassignedBranch {
  branch: TrackedBranch;
  suggestions: OpenSuggestion[];
}

/** Where a manually linked member goes; the fields follow `FeatureMember`'s rules. */
export interface MemberLinkOptions {
  /** `stack` only, and required there: the branch it builds on, in the same repo. */
  parent?: string;
  /** `env-copy` only: the environment it was made for. */
  forEnvironment?: string;
  /** `env-copy` only: the branch it copies, in the same repo. */
  source?: string;
}

/** A member for `createFeature`: `repo:branch`, `main` unless a role is given. */
export interface FeatureMemberInput extends MemberLinkOptions {
  member: string;
  role?: MemberRole;
}

export interface FeatureInput {
  title: string;
  kind: FeatureKind;
  members?: FeatureMemberInput[];
  /** Defaults to the first member's workspace, else the default one; members must all be in it. */
  workspaceId?: string;
}

/** What the user may change; a title or kind given here is never changed by grouping again. */
export interface FeatureEdit {
  title?: string;
  kind?: FeatureKind;
  targetEnvironments?: TargetEnvironments;
  notes?: string;
}

export interface UnlinkResult {
  feature: Feature;
  /** False when the branch wasn't in the feature: the unlink is still remembered. */
  removed: boolean;
}

/** `listCleanup` filters. Without `workspace`, the named `repo`'s workspace, else the default one. */
export interface CleanupFilter extends WorkspaceScope {
  /** A repo label or `owner/name`: only its branches. */
  repo?: string;
}

/** Without `workspace`, the named `repo`'s workspace, else the default one. */
export interface SuggestionListFilter extends WorkspaceScope {
  /** A repo label or `owner/name`: suggestions for its branches. */
  repo?: string;
}

export interface AcceptedSuggestion {
  suggestion: GroupingSuggestion;
  member: FeatureMember;
}

/** Why a status reads `unknown`. */
export type EnvironmentStatusUnknownReason =
  /** A relevant member's change set or presence couldn't be read. */
  | "unreadable"
  /** Nothing to find: an empty change set is never `in`. */
  | "no-commits"
  /** Some commits' presence can't be told either way. */
  | "unknown-commits";

export interface EnvironmentStatusUnknown {
  reason: EnvironmentStatusUnknownReason;
  /** The member branch it concerns. */
  branchName: string;
  /** For `unreadable`: what failed, e.g. core's `no-boundary`. */
  detail?: string;
}

/** A change-set commit as a status lists it. */
export interface EnvironmentStatusCommit {
  sha: string;
  subject: string;
  /** The member branch whose change set holds it. */
  branchName: string;
}

/** A present commit, with how presence found it. */
export interface EnvironmentStatusPresentCommit extends EnvironmentStatusCommit {
  matchedBy: CommitPresenceMatch;
  /** As presence gives it; for a main commit present through its conflicted pick, the pick's. */
  environmentSha?: string;
  pullRequestNumber?: number;
  /** The conflicted pick's SHA, when the main commit is present only through it. */
  pairedThrough?: string;
}

export interface EnvironmentStatusUnknownCommit extends EnvironmentStatusCommit {
  reason: CommitPresenceUnknownReason;
}

/** An open PR from a relevant member into the environment's branch. */
export interface EnvironmentStatusPullRequest {
  number: number;
  title: string;
  url: string;
  headRef: string;
  flags: PrOpenFlag[];
  /** Set with `review-pending`: nobody reviewed yet, or changes were requested. */
  reviewPending?: "pending" | "changes-requested";
}

/** Why a drift check made no claim. */
export type CopyDriftUnknownReason =
  /** A change set couldn't be read. */
  | "unreadable"
  /** No `sourceBranch` and no `main` in the copy's repo. */
  | "no-source"
  /** No `sourceBranch` and several `main` members in the copy's repo. */
  | "several-sources";

export interface CopyDriftUnknown {
  reason: CopyDriftUnknownReason;
  /** The branch it concerns: the unreadable side, or the copy. */
  branchName: string;
  /** For `unreadable`: what failed, e.g. core's `no-boundary`. */
  detail?: string;
}

/** An env-copy behind its source (docs/04 §5). Computed with the stacks, not stored. */
export interface CopyDrift {
  repositoryId: string;
  /** The environment the copy is for. */
  environment: string;
  copyBranch: string;
  /** Null when it couldn't be told (`unknown` says why). */
  sourceBranch: string | null;
  /** Source commits whose change isn't on the copy, nor in its environment yet: any makes it drift. */
  behind: EnvironmentStatusCommit[];
  /** Copy commits whose change isn't on the source, which may need to go back. Information only. */
  onlyOnCopy: EnvironmentStatusCommit[];
  /** Source empty commits and merge resolutions not on the copy by SHA or trailer: never drift. */
  unknownCommits: EnvironmentStatusUnknownCommit[];
  /** Set when no claim could be made; the lists are then empty. */
  unknown?: CopyDriftUnknown;
}

/** A stack node's open PR into its parent, or an ancestor it was retargeted to, nearest first. */
export interface StackPullRequest extends EnvironmentStatusPullRequest {
  mergeableState: PullRequestMergeableState;
}

/** How a stack node was found merged into its parent branch, or an ancestor by a retargeted PR. */
export type StackMerge = { by: "pull-request"; pullRequestNumber: number } | { by: "presence" };

/** Why a stack node needs a rebase onto its parent. */
export type StackRebase =
  /** The parent's PR was merged by squash or rebase, and the node still holds its old commits. */
  | { reason: "parent-squashed"; pullRequestNumber: number }
  /** The parent was rewritten: these parent commits sit in the node under another SHA, by patch-id. */
  | { reason: "parent-moved"; missingParentCommits: EnvironmentStatusCommit[] };

/** Whether a node's changes are all on its `main`. */
export type StackPresence = "present" | "not-present" | "unknown";

/** One `stack` member in its feature's tree (docs/04 §6). */
export interface StackNode {
  branchName: string;
  /** As stored on the member; null only on a malformed row. */
  parentBranch: string | null;
  /** 1 directly under a `main`; null when detached (unknown parent or a cycle above it). */
  depth: number | null;
  /** Attached child branches, by name. */
  children: string[];
  pullRequest: StackPullRequest | null;
  merged: StackMerge | null;
  /** Branch deleted with no PR up its chain but closed ones: shown, never counted or blocking. */
  abandoned: boolean;
  /** Null when not needed or not known; `unreadable` then says why it wasn't known. */
  needsRebase: StackRebase | null;
  /** Parent commits the node lacks by SHA, as information; empty when not checked. */
  parentAhead: EnvironmentStatusCommit[];
  /** The open PR's `mergeable_state` is `dirty`. */
  conflict: boolean;
  /** An open, non-draft PR GitHub would merge: `clean`, `unstable` or `has_hooks`. */
  mergeable: boolean;
  /** Its own answer there, or present when merged into a branch that is present, up the chain. */
  onMain: StackPresence;
  /** Its change set without its parent's commits, by SHA; null when either can't be read. */
  ownCommits: EnvironmentStatusCommit[] | null;
  /** A change set a check needed but couldn't read. */
  unreadable?: { branchName: string; detail: string };
}

/** Something wrong with the stored stack shape; the nodes concerned are detached. */
export type StackProblem =
  | { kind: "unknown-parent"; branchName: string; parentBranch: string | null }
  | { kind: "cycle"; branches: string[] };

/** `main` has an environment PR open or merged while the stack is not complete. */
export interface StackEnvironmentWarning {
  environment: string;
  environmentBranch: string;
  pullRequestNumber: number;
  state: "open" | "merged";
  headRef: string;
}

/**
 * Whether every node not abandoned is on `main`. `unknown` when some can't be told and none is
 * missing; only `incomplete` blocks the status.
 */
export type StackCollapse = "complete" | "incomplete" | "unknown";

/** A feature's stack in one repo. Computed, not stored. */
export interface StackTree {
  featureId: string;
  repositoryId: string;
  /** The `main` members it is rooted at, by name; normally one. */
  mainBranches: string[];
  /** Attached nodes depth-first from the mains (children by name), then detached ones by name. */
  nodes: StackNode[];
  /** Unmerged attached nodes not abandoned, bottom-up: deepest first, then by name. */
  mergeOrder: string[];
  /**
   * The first in `mergeOrder` that is `mergeable`, needs no rebase, whose open PR's base isn't a
   * merged node, and whose children are all merged or abandoned.
   */
  nextMergeable: string | null;
  collapse: StackCollapse;
  problems: StackProblem[];
  warnings: StackEnvironmentWarning[];
}

/** One feature in one repo and environment (docs/03 "Environment status", docs/04 §4). */
export interface RepositoryEnvironmentStatus {
  repositoryId: string;
  environment: string;
  /** The branch that environment maps to in this repo. */
  environmentBranch: string;
  status: EnvironmentStatus;
  /**
   * Union of `pullRequests`' flags. Kept as facts with any status, `in` included, so a `partial`
   * with a PR shows them too; the feature cell takes them only from repos that aren't `in`.
   */
  flags: PrOpenFlag[];
  /** Kept as facts with any status, `in` included. */
  pullRequests: EnvironmentStatusPullRequest[];
  /** Whose changes were checked: the `main` members, then the env-copies for this environment. */
  members: FeatureMember[];
  presentCommits: EnvironmentStatusPresentCommit[];
  /** What `partial` lists as not there yet. */
  missingCommits: EnvironmentStatusCommit[];
  unknownCommits: EnvironmentStatusUnknownCommit[];
  /** Set when the status is `unknown`. */
  unknown?: EnvironmentStatusUnknown;
  /** Set when the status is `held`. */
  hold?: FeatureHold;
  /** The env-copies for this environment and how far behind they are. */
  copyDrift: CopyDrift[];
  /**
   * Commits a direct merge of a `main` into the environment branch would bring that aren't its
   * own (`targetTip..head`, no merges, minus its change set), such as unrelated `dev` work on a
   * dev-based branch sent to `master` (docs/08 B). Set when read and the status isn't `in` or
   * `not-targeted`.
   */
  carriedCommits?: EnvironmentStatusCommit[];
}

/** The feature-level cell: the worst repo status, with the per-repo breakdown. */
export interface FeatureEnvironmentStatus {
  environment: string;
  status: EnvironmentStatus;
  /** Union over the repos below that aren't `in`: a PR left open after the change landed doesn't flag the cell. */
  flags: PrOpenFlag[];
  /** Some env-copy below is behind its source. */
  copyDrift: boolean;
  /** The touched repos that have this environment, in the repo list's order. */
  repositories: RepositoryEnvironmentStatus[];
}

/** Where a feature is: one cell per environment of its workspace, in promotion order. */
export interface FeatureStatus {
  featureId: string;
  /** Repos with a member, plus extra repos, in the repo list's order. */
  repositoryIds: string[];
  environments: FeatureEnvironmentStatus[];
}

/** Why a tracked branch is ready for cleanup (docs/04 §1); both can hold. */
export type CleanupReason =
  /** Its whole change set is present in every environment branch of its repo. */
  | "merged-everywhere"
  /**
   * No activity (commit, or its own PR opened, merged or closed) for the stale threshold, no open
   * PR from or into it, and not a member of an active feature still short of a target environment.
   */
  | "inactive";

/** A stale tracked branch. Listed only: deleting it is an M5 action. */
export interface CleanupItem {
  repositoryId: string;
  branchName: string;
  headSha: string;
  reasons: CleanupReason[];
  /** The tip's committer date from the mirror; null when unknown (an unreadable date reads as the epoch). */
  lastCommitAt: string | null;
  /** Whole days since its latest activity: the tip commit or its own PRs' creation, merge or close; null when unknown. */
  idleDays: number | null;
  lastAuthor: string | null;
  /** The feature it is a member of, if any. */
  featureId: string | null;
  /** Change-set commits definitely in no environment branch (unknown ones aside); null when that couldn't be read. */
  unmergedCommits: number | null;
  /** Open PRs from it, which deleting it would close. */
  openPullRequestNumbers: number[];
  /** Open PRs into it, such as a stack child's, which deleting it would leave without a base. */
  openPullRequestsInto: number[];
  /** Plain words, e.g. "no activity for 45 days, no open PR". */
  detail: string;
}

/**
 * docs/04 §7, worst first. `unknown` sits below the confirmed problems and above the routine
 * warnings: it may hide any of them, so it's never left out. Agent actions (item 9) come in M5.
 */
export type NeedsAttentionKind =
  | "partial"
  | "pull-request-problem"
  | "blocked-by-stack"
  | "copy-drift"
  | "repo-order"
  | "unknown"
  | "promotion-gap"
  | "suggestion"
  | "unassigned"
  | "reused-manual-member"
  | "empty-feature"
  | "missing-too-long"
  | "out-of-step"
  | "cleanup";

interface NeedsAttentionItemBase {
  /** 1 is the most severe; kinds that docs/04 §7 lists together share a rank. */
  rank: number;
  featureId: string | null;
  repositoryId: string | null;
  environment: string | null;
  branchName: string | null;
  /** Plain words; names in it come from git and GitHub, so sanitise before printing. */
  detail: string;
}

/** Changes `partial` in one repo and environment. */
export interface PartialAttention extends NeedsAttentionItemBase {
  kind: "partial";
  missingCommits: EnvironmentStatusCommit[];
  presentCount: number;
}

/** An open PR into an environment with a conflict or failing checks. */
export interface PullRequestProblemAttention extends NeedsAttentionItemBase {
  kind: "pull-request-problem";
  pullRequest: EnvironmentStatusPullRequest;
}

/** `main` has an environment PR open or merged while its stack is incomplete. */
export interface BlockedByStackAttention extends NeedsAttentionItemBase {
  kind: "blocked-by-stack";
  warning: StackEnvironmentWarning;
  mergeOrder: string[];
}

/** An env-copy behind its source. */
export interface CopyDriftAttention extends NeedsAttentionItemBase {
  kind: "copy-drift";
  drift: CopyDrift;
}

/** Repos of one feature at different places in one environment. */
export interface OutOfStepAttention extends NeedsAttentionItemBase {
  /** `repo-order` when a repo configured to go later is `in` before an earlier one. */
  kind: "repo-order" | "out-of-step";
  inRepositoryIds: string[];
  behindRepositoryIds: string[];
}

/** What an `unknown` item couldn't tell. */
export type UnknownAttentionSubject =
  /** A repo and environment's status. */
  | "status"
  /** Whether an env-copy is behind its source. */
  | "copy-drift"
  /** Whether a stack with an environment PR from its `main` is merged, or its shape is broken. */
  | "stack";

/** Something that couldn't be told and may hide a confirmed problem. */
export interface UnknownAttention extends NeedsAttentionItemBase {
  kind: "unknown";
  about: UnknownAttentionSubject;
  /** Why, where known; null for a stack, whose nodes say. */
  unknown: EnvironmentStatusUnknown | CopyDriftUnknown | null;
  /** For `copy-drift`. */
  drift?: CopyDrift;
  /** For `stack`, with an environment PR. */
  warning?: StackEnvironmentWarning;
  /** For `stack`, with a broken shape (cycle, unknown parent). */
  problem?: StackProblem;
}

/** Missing from an environment while `in` a later one in promotion order. */
export interface PromotionGapAttention extends NeedsAttentionItemBase {
  kind: "promotion-gap";
  status: EnvironmentStatus;
  /** The later environments it is `in`. */
  inEnvironments: string[];
}

export interface SuggestionAttention extends NeedsAttentionItemBase {
  kind: "suggestion";
  suggestion: GroupingSuggestion;
}

/** An active tracked branch in no feature and not stale; its open suggestions ride along. */
export interface UnassignedAttention extends NeedsAttentionItemBase {
  kind: "unassigned";
  branch: TrackedBranch;
  suggestions: GroupingSuggestion[];
}

/** A manual member whose branch name now seems to name newer work. */
export interface ReusedManualMemberAttention extends NeedsAttentionItemBase {
  kind: "reused-manual-member";
}

/** An active or done feature with no members at all, e.g. after its last one was unlinked. */
export interface EmptyFeatureAttention extends NeedsAttentionItemBase {
  kind: "empty-feature";
}

/** `missing` from a target environment for longer than the stale threshold. */
export interface MissingTooLongAttention extends NeedsAttentionItemBase {
  kind: "missing-too-long";
  /** The earliest known time the work existed: a main's first sighting, first PR or first authored commit. */
  since: string;
  days: number;
}

/** Stale branches, collapsed into one item. */
export interface CleanupAttention extends NeedsAttentionItemBase {
  kind: "cleanup";
  branches: CleanupItem[];
}

export type NeedsAttentionItem =
  | PartialAttention
  | PullRequestProblemAttention
  | BlockedByStackAttention
  | CopyDriftAttention
  | OutOfStepAttention
  | UnknownAttention
  | PromotionGapAttention
  | SuggestionAttention
  | UnassignedAttention
  | ReusedManualMemberAttention
  | EmptyFeatureAttention
  | MissingTooLongAttention
  | CleanupAttention;

/** Why auto `done` moved a feature (spec 007 decision 2). */
export type FeatureStateChangeReason =
  /** `in` every target environment, with no activity for the auto-done threshold. */
  | "in-everywhere-and-idle"
  /** Activity newer than when it became done. */
  | "new-activity"
  /** A member has an open PR, from or into it, or a stack isn't `complete`. */
  | "in-flight"
  /** A target environment no longer reads `in`. */
  | "no-longer-in";

export interface FeatureStateChange {
  featureId: string;
  from: FeatureState;
  to: FeatureState;
  reason: FeatureStateChangeReason;
  /** The latest known activity on its members; null when none is known. */
  lastActivityAt: string | null;
}

/** `getFeatureStatus`'s answer: the feature, where it is, its stacks and its copies' drift. */
export interface FeatureStatusReport {
  feature: FeatureSummary;
  status: FeatureStatus;
  /** Per repo where it has `stack` members. */
  stackTrees: StackTree[];
  /** Its env-copies, each against its source. */
  copyDrift: CopyDrift[];
}

/** One feature in the matrix. */
export interface MatrixRow {
  feature: FeatureSummary;
  /** Null for an archived feature: status isn't computed for those. */
  status: FeatureStatus | null;
  /**
   * Latest activity across the members, as status reads it (tip commit, own PR create, merge or
   * close); null when none is known.
   */
  lastActivityAt: string | null;
}

/**
 * The matrix as the last status run left it, kept in the store so a relaunch can show it before
 * status runs again. May be stale: `asOf` is when that run read the store and the mirrors.
 */
export interface MatrixSnapshot {
  rows: MatrixRow[];
  asOf: string;
}

/** `getMatrix` filters, as `FeatureFilter`, plus one on the cells. */
export interface MatrixFilter extends FeatureFilter {
  /** Rows with at least one cell of this status. */
  status?: EnvironmentStatus;
}

export interface HoldReleaseResult {
  feature: Feature;
  /** False when there was no hold on that environment. */
  released: boolean;
}

/** `compareEnvironments` filters, as `FeatureFilter` without `state`: archived features never count. */
export type EnvironmentComparisonFilter = Omit<FeatureFilter, "state">;

/** One feature in a comparison, with its rolled-up cell in each environment. */
export interface EnvironmentComparisonEntry {
  feature: FeatureSummary;
  cellA: FeatureEnvironmentStatus;
  cellB: FeatureEnvironmentStatus;
}

/** Which environment's cell set the feature aside: A, B or both. */
export type EnvironmentComparisonSide = "a" | "b" | "both";

export interface EnvironmentComparisonSetAside extends EnvironmentComparisonEntry {
  side: EnvironmentComparisonSide;
}

/**
 * Two environments side by side, on the rolled-up cells: "in" means the cell is `in`, so `partial`
 * isn't. A feature lands in one list at most: `unknown` first, then held or not-targeted, then a gap.
 */
export interface EnvironmentComparison {
  environmentA: string;
  environmentB: string;
  /** `in` A and not `in` B: what promoting A into B would bring. */
  inANotB: EnvironmentComparisonEntry[];
  inBNotA: EnvironmentComparisonEntry[];
  /** `held` or `not-targeted` on a side, so an intended gap doesn't read as one. */
  heldOrNotTargeted: EnvironmentComparisonSetAside[];
  /** `unknown` on a side: can't be told, so never counted as a gap. */
  unknown: EnvironmentComparisonSetAside[];
}

/**
 * A kind of write action, each with its own executor in core. `test-noop` is test-only.
 * `continue-conflict` finishes a part an earlier action stopped on a cherry-pick conflict (spec 019).
 * `merge-stack-next` and `rebase-stack-child` act on a feature's stack (spec 020).
 * `delete-branches` and `restore-branch` are the user's own only (spec 021): never an agent's.
 */
export type ActionKind =
  | "test-noop"
  | "send-to-environment"
  | "continue-conflict"
  | "sync-copy"
  | "merge-stack-next"
  | "rebase-stack-child"
  | UserOnlyActionKind;

/** Kinds only the user's own click plans, confirms and runs: no agent, no approval override. */
export type UserOnlyActionKind = "delete-branches" | "restore-branch";

/** What an action is about; each kind says which parts it needs. References as in docs/06. */
export interface ActionTarget {
  /** A feature id or any reference `findFeature` takes. */
  feature?: string;
  /** A repo label or `owner/name`. */
  repository?: string;
  /** Several repos, each a label or `owner/name`, for a kind that acts on some of a feature's repos. */
  repositories?: string[];
  environment?: string;
  branch?: string;
  /** Several branches of `repository`, for a kind that acts on each (delete branches). */
  branches?: string[];
  /** A full commit SHA, e.g. the one a restore re-creates its branch at. */
  sha?: string;
  /** An earlier action, e.g. the one whose conflict a continue finishes. */
  action?: string;
}

/** The target with its references resolved, as a plan stores it. */
export interface ResolvedActionTarget {
  actionId?: string;
  featureId?: string;
  repositoryId?: string;
  repositoryIds?: string[];
  environment?: string;
  branch?: string;
  branches?: string[];
  sha?: string;
}

export type ActionStepKind =
  | "create-branch"
  | "cherry-pick"
  | "rebase"
  | "push"
  | "open-pr"
  | "retarget-pr"
  | "merge-pr"
  | "delete-branch"
  | "note";

/** One thing a plan will do, in order, worded for a person to read before confirming. */
export interface ActionStep {
  kind: ActionStepKind;
  /** Absent on a note about the whole plan. */
  repositoryId?: string;
  branch?: string;
  detail: string;
  /** Set on a step that rewrites a remote branch: the exact SHA its `--force-with-lease` expects. */
  leaseSha?: string;
  /** Only on a `push`: it moves the branch forward from `leaseSha` and never rewrites its history. */
  fastForward?: true;
  /** Only on a `create-branch` that restores a deleted branch: the commit it is created at. */
  sha?: string;
  /** Only on a `note`: what it is, so screens and agents needn't read its words. */
  note?: ActionNoteRole;
}

/**
 * A note's role in a plan: why a repo's part takes its route, something to check before
 * confirming, or a repo the plan leaves out. A note without one (or a plan stored before it) is
 * just a note.
 */
export type ActionNoteRole = "reason" | "warning" | "not-sent";

/** Who each repo's part of a plan runs as, from the repo's account profile. */
export interface ActionAccount {
  repositoryId: string;
  githubLogin: string;
  commitName: string;
  commitEmail: string;
}

export interface ActionExpectedConflict {
  repositoryId: string;
  branch?: string;
  files: string[];
  detail: string;
}

/** A branch a plan was made from and the SHA it had then; null when the branch didn't exist. */
export interface ActionPrecondition {
  repositoryId: string;
  branch: string;
  sha: string | null;
}

export type ForcePushVerdict = "allowed" | "teammate-branch" | "refused";

/** `default-branch-unknown`: before a GitHub sync the default branch, protected by default, can't be told. */
export type ForcePushRefusal = "environment-branch" | "protected-branch" | "default-branch-unknown";

export interface ForcePushTeammateCommit {
  sha: string;
  authorName: string;
  authorEmail: string;
}

export interface ForcePushTeammatePullRequest {
  number: number;
  /** Null for a deleted account, which can't be the user's. */
  authorLogin: string | null;
}

/** The force-push guard's answer for one branch a plan rewrites (docs/05 "Force-push guard"). */
export interface ForcePushGuardResult {
  repositoryId: string;
  branch: string;
  verdict: ForcePushVerdict;
  /** Why it is refused; empty unless `refused`. */
  refusals: ForcePushRefusal[];
  /** The exact SHA the push's lease expects; null when the branch doesn't exist yet. */
  leaseSha: string | null;
  /** False when GitHub branch protection isn't known, so the default branch counted as protected. */
  protectionKnown: boolean;
  teammateCommits: ForcePushTeammateCommit[];
  teammatePullRequests: ForcePushTeammatePullRequest[];
  /** Every other author, by email or login, once each. */
  teammateAuthors: string[];
  /**
   * A fast-forward push: no history is rewritten, so only the refusals apply, never a teammate
   * check. Absent on a force-push and on plans stored before it existed.
   */
  fastForward?: true;
}

export type ActionPlanState = "planned" | "confirmed" | "expired";

/** What an action will do, made before anything runs; nothing changes until it is confirmed. */
export interface ActionPlan {
  planId: string;
  kind: ActionKind;
  target: ResolvedActionTarget;
  state: ActionPlanState;
  steps: ActionStep[];
  accounts: ActionAccount[];
  expectedConflicts: ActionExpectedConflict[];
  guard: ForcePushGuardResult[];
  /** A guard result is `refused`: the plan can never run. */
  refused: boolean;
  /** A guard result is `teammate-branch`: only the user's explicit override runs it. */
  needsGuardOverride: boolean;
  preconditions: ActionPrecondition[];
  requestedBy: ActionRequester;
  createdAt: string;
  /** 30 minutes after `createdAt`; an unconfirmed plan can't be confirmed afterwards. */
  expiresAt: string;
  /**
   * What the kind's executor runs from, exactly as confirmed (e.g. each repo's route and commits).
   * The kind's own shape, which its executor checks before running; absent when it needs none.
   */
  executorData?: unknown;
}

export type ActionRequester = { type: "user" } | { type: "agent"; name?: string };

/** The user's click, or the agent itself under `self` approval. */
export type ActionApprover = "user" | "self";

export interface ActionOutcome {
  summary: string;
  details: string[];
  /**
   * Each branch's result for a branch delete (spec 021), for screens to read instead of the lines.
   * Absent for other kinds; empty when the run stopped before touching any branch.
   */
  branches?: ActionBranchResult[];
}

export type ActionBranchResultKind = "deleted" | "skipped" | "already-gone" | "failed" | "unknown";

/** What happened to one branch of a delete plan. */
export interface ActionBranchResult {
  repositoryId: string;
  branch: string;
  /** The SHA it was planned at: the delete's lease. */
  sha: string;
  result: ActionBranchResultKind;
  /** Why it was skipped or failed, or what is unknown; null when it went as planned. */
  reason: string | null;
}

/** A branch's SHA right before the action pushed to it, so the user can restore it. */
export interface ActionPrePushSha {
  repositoryId: string;
  branch: string;
  sha: string | null;
}

/** A confirmed plan on its way to running (docs/03 "Action (write) and approval"). */
export interface Action {
  actionId: string;
  planId: string;
  kind: ActionKind;
  state: ActionState;
  /** Who asked for the plan. */
  requestedBy: ActionRequester;
  /** Who confirmed the plan: the user's click or an agent, not always the one who asked. */
  confirmedBy: ActionRequester;
  approvedBy: ActionApprover | null;
  /** The plan rewrites a teammate's branch: only `overrideGuard`, by the user, can approve it. */
  needsGuardOverride: boolean;
  guardOverriddenAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Only while awaiting approval: 24 hours after the request. */
  approvalExpiresAt: string | null;
  decidedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  outcome: ActionOutcome | null;
  prePushShas: ActionPrePushSha[];
  /** Why it failed, expired or was refused. */
  error: string | null;
}

/** One line of the local activity log: a state change of an action, with what it was. */
export interface ActivityEntry {
  id: number;
  actionId: string;
  planId: string;
  kind: ActionKind;
  at: string;
  /** Null for the entry that created the action. */
  fromState: ActionState | null;
  toState: ActionState;
  requestedBy: ActionRequester;
  confirmedBy: ActionRequester;
  approvedBy: ActionApprover | null;
  steps: ActionStep[];
  outcome: ActionOutcome | null;
  prePushShas: ActionPrePushSha[];
  error: string | null;
}

/**
 * A branch the tracker deleted (spec 021), from the activity log and the mirror's restore points.
 * The user's own window only: never MCP.
 */
export interface DeletedBranch {
  repositoryId: string;
  repositoryLabel: string;
  branch: string;
  /** Its tip when it was deleted: what a restore re-creates it at. */
  sha: string;
  /** Null for a restore point the activity log doesn't explain (e.g. a branch found already gone). */
  deletedAt: string | null;
  deletedBy: ActionRequester | null;
  actionId: string | null;
  /** The mirror keeps the commit, so the app can restore it; false after a mirror re-clone. */
  restorable: boolean;
}

/** Whether the user could delete a cleanup branch now, before planning (spec 021, decision 3). */
export interface BranchDeletionCheck {
  repositoryId: string;
  branchName: string;
  /** Why it would be left out of a delete plan; null when it could be deleted. */
  refusal: string | null;
  /** "in F-0042 (active)" for an active feature's member, which starts unselected; else null. */
  activeFeatureMark: string | null;
}

/** Per-repo and per-kind overrides of `agentWriteApproval`; the most specific wins. */
export interface ApprovalOverrides {
  byRepository: Record<string, ApprovalMode>;
  byKind: Partial<Record<ActionKind, ApprovalMode>>;
}

/** `null` clears an override; an absent key leaves it unchanged. */
export interface ApprovalOverridesUpdate {
  byRepository?: Record<string, ApprovalMode | null>;
  byKind?: Partial<Record<ActionKind, ApprovalMode | null>>;
}

/** `continued`: a continue action took it over and finished, or stopped on its own conflict. */
export type ActionConflictState = "open" | "continued" | "aborted" | "failed";

/** A commit still to pick onto the copy, after the one that conflicted. */
export interface ActionConflictPick {
  sha: string;
  subject: string;
}

/**
 * One repo part of an action stopped on a cherry-pick conflict (spec 019), as agents may read it:
 * no local path. `open` keeps its worktree for a continue or an abort.
 */
export interface ActionConflictSummary {
  actionId: string;
  repositoryId: string;
  featureId: string;
  environment: string;
  environmentBranch: string;
  copyBranch: string;
  /** The member the copy copies. */
  sourceBranch: string;
  /** The commit whose pick conflicted. */
  conflictSha: string;
  conflictingFiles: string[];
  /** Oldest first, after `conflictSha`. */
  remainingPicks: ActionConflictPick[];
  state: ActionConflictState;
  /** The continue action that took it over, once `continued`. */
  continuedBy: string | null;
  createdAt: string;
  closedAt: string | null;
}

/** With the kept worktree's local path, for the user's own window only: never over MCP. */
export interface ActionConflictDetails extends ActionConflictSummary {
  /** Null once the conflict is closed: its worktree is gone. */
  worktreePath: string | null;
}

/** Who confirmed a plan: the user's click in the app, or an agent over MCP. */
export type PlanConfirmation =
  /** `count`: the number of branches the user typed, required for a `delete-branches` plan. */
  { by: "user"; count?: number } | { by: "agent"; agentName?: string };

export type ActionEvent =
  | { type: "approval-requested"; action: Action }
  | { type: "action-changed"; action: Action };
