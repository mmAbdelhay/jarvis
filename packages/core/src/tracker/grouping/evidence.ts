// The evidence rules of docs/04 §3 on plain data: each rule reports what it found and how sure it
// is. Deciding links, suggestions and merges from these findings is the grouping engine's job.
import type {
  AppSettings,
  ChangeSetCommit,
  EvidenceConfidence,
  PullRequest,
  Repository,
  SuggestionKind,
  SuggestionTarget,
  TrackedBranch,
} from "../model.js";

import {
  branchNameKey,
  comparableTitle,
  environmentNameKeys,
  haveDifferentTickets,
  SIMILAR_TITLE_THRESHOLD,
  titleSimilarity,
  titleTicketKeys,
} from "./names.js";

export interface BranchRef {
  repositoryId: string;
  branchName: string;
}

/** A change-set commit plus what only the weak author rules read; absent when not gathered. */
export interface EvidenceCommit extends ChangeSetCommit {
  authorEmail?: string;
  changedFiles?: readonly string[];
}

export interface EvidenceBranch extends TrackedBranch {
  /** Null when it has no change set (no fork point, or one the mirror can't read). */
  commits: readonly EvidenceCommit[] | null;
}

/** A feature as it stands before this grouping run. */
export interface EvidenceFeature {
  id: string;
  members: readonly BranchRef[];
}

export type EvidenceSettings = Pick<
  AppSettings,
  "kindBranchPrefixes" | "copyBranchPattern" | "patchIdOverlapThreshold"
>;

export interface EvidenceInput {
  repositories: readonly Repository[];
  /** Tracked branches of every repo, deleted ones included. */
  branches: readonly EvidenceBranch[];
  /** Every stored PR of these repos: links are only believed when they point at one of these. */
  pullRequests: readonly PullRequest[];
  features: readonly EvidenceFeature[];
  settings: EvidenceSettings;
}

/** One piece of evidence that `branch` belongs with `target`; the role fields follow `FeatureMember`. */
export interface EvidenceFinding {
  branch: BranchRef;
  target: SuggestionTarget;
  kind: SuggestionKind;
  confidence: EvidenceConfidence;
  /** The role the rule implies; null when it says nothing about the role. */
  role: "env-copy" | "stack" | null;
  /** `env-copy`: the environment it was made for, null when unknown. */
  forEnvironment: string | null;
  /** `env-copy`: the branch it copies. */
  sourceBranch: string | null;
  /** `stack`: the branch it builds on. */
  parentBranch: string | null;
  /** Short plain text from the data; branch names in it are unsanitised. */
  detail: string;
}

/**
 * Fewest commits with patch-ids a branch needs before overlap counts. With one, a single shared
 * change (a version bump, a fix cherry-picked to several branches) would read as a 100% copy.
 */
export const MIN_PATCH_ID_COMMITS = 2;

/** "Created close together" for the author rules: a working week either side. */
export const CREATED_CLOSE_TOGETHER_MS = 7 * 24 * 60 * 60 * 1000;

/** Shorter names (`ui`, `api`) repeat across repos by chance. */
export const MIN_CROSS_REPO_NAME_KEY_LENGTH = 4;

const DAY_MS = 24 * 60 * 60 * 1000;
const SHORT_SHA_LENGTH = 7;

interface RepositoryInfo {
  repository: Repository;
  label: string;
  environmentBranches: ReadonlySet<string>;
}

/** What the copy rules work out once per run and reuse for every source; filled as they ask. */
interface EvidenceMemo {
  /** `first` → `second` → whether `first`'s SHAs are a strict subset of `second`'s. */
  strictSubsets: Map<EvidenceBranch, Map<EvidenceBranch, boolean>>;
  counted: Map<EvidenceBranch, readonly EvidenceCommit[]>;
  memberCommits: Map<EvidenceBranch, readonly EvidenceCommit[]>;
  /** Per repo: commit SHA → the non-environment branches that authored it. */
  authors: Map<string, Map<string, readonly EvidenceBranch[]>>;
}

/** Indexes over one `EvidenceInput`, built once per grouping run. */
export interface EvidenceContext {
  settings: EvidenceSettings;
  repositories: ReadonlyMap<string, RepositoryInfo>;
  /** `owner/name` in lower case → repository id. */
  repositoryByFullName: ReadonlyMap<string, string>;
  branches: ReadonlyMap<string, EvidenceBranch>;
  /** Per repo, sorted by name. */
  branchesByRepository: ReadonlyMap<string, readonly EvidenceBranch[]>;
  /** Per repo: commit SHA → the branches whose change set holds it as an ordinary commit. */
  commitOwners: ReadonlyMap<string, ReadonlyMap<string, readonly EvidenceBranch[]>>;
  /** Each input branch's ordinary commit SHAs, by the branch object itself. */
  shas: ReadonlyMap<EvidenceBranch, ReadonlySet<string>>;
  pullRequests: ReadonlyMap<string, PullRequest>;
  /** This branch's own PRs, by number: see `belongsToBranch`. */
  pullRequestsByBranch: ReadonlyMap<string, readonly PullRequest[]>;
  branchByPullRequest: ReadonlyMap<string, EvidenceBranch>;
  /** Per repo: `branchNameKey` → branches. */
  nameKeys: ReadonlyMap<string, ReadonlyMap<string, readonly EvidenceBranch[]>>;
  features: readonly EvidenceFeature[];
  featureByBranch: ReadonlyMap<string, EvidenceFeature>;
  memo: EvidenceMemo;
}

const compareText = (first: string, second: string): number =>
  first < second ? -1 : first > second ? 1 : 0;

const branchKey = (repositoryId: string, name: string): string => `${repositoryId}\u0000${name}`;
const keyOf = (branch: EvidenceBranch): string => branchKey(branch.repositoryId, branch.name);
const pullRequestKey = (repositoryId: string, number: number): string =>
  `${repositoryId}#${number}`;

const byBranchOrder = (first: EvidenceBranch, second: EvidenceBranch): number =>
  compareText(first.repositoryId, second.repositoryId) || compareText(first.name, second.name);

const pushTo = <Key, Value>(map: Map<Key, Value[]>, key: Key, value: Value) => {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
};

const ordinaryCommits = (branch: EvidenceBranch): readonly EvidenceCommit[] =>
  (branch.commits ?? []).filter((commit) => commit.origin === "commit");

/**
 * A PR is this branch's when it comes from this repo (not a fork with the same branch name) and is
 * open, or its head commit is the branch's head or in its change set. A closed PR whose head is
 * neither belongs to an earlier branch of this name.
 */
const belongsToBranch = (
  pull: PullRequest,
  branch: EvidenceBranch,
  fullName: string,
  shas: ReadonlySet<string>,
): boolean =>
  pull.headRef === branch.name &&
  pull.headRepositoryFullName?.toLowerCase() === fullName &&
  (pull.state === "open" || pull.headSha === branch.headSha || shas.has(pull.headSha));

export const buildEvidenceContext = (input: EvidenceInput): EvidenceContext => {
  const repositories = new Map<string, RepositoryInfo>();
  const repositoryByFullName = new Map<string, string>();
  for (const repository of input.repositories) {
    repositories.set(repository.id, {
      repository,
      label: repository.label,
      environmentBranches: new Set(repository.environments.map(({ branch }) => branch)),
    });
    repositoryByFullName.set(`${repository.owner}/${repository.name}`.toLowerCase(), repository.id);
  }

  const sortedBranches = [...input.branches].sort(byBranchOrder);
  const branches = new Map<string, EvidenceBranch>();
  const branchesByRepository = new Map<string, EvidenceBranch[]>();
  const commitOwners = new Map<string, Map<string, EvidenceBranch[]>>();
  const shas = new Map<EvidenceBranch, Set<string>>();
  const nameKeys = new Map<string, Map<string, EvidenceBranch[]>>();
  for (const branch of sortedBranches) {
    branches.set(keyOf(branch), branch);
    pushTo(branchesByRepository, branch.repositoryId, branch);
    const owners = commitOwners.get(branch.repositoryId) ?? new Map<string, EvidenceBranch[]>();
    commitOwners.set(branch.repositoryId, owners);
    const own = new Set<string>();
    for (const commit of ordinaryCommits(branch)) {
      own.add(commit.sha);
      pushTo(owners, commit.sha, branch);
    }
    shas.set(branch, own);
    const keys = nameKeys.get(branch.repositoryId) ?? new Map<string, EvidenceBranch[]>();
    nameKeys.set(branch.repositoryId, keys);
    pushTo(keys, branchNameKey(branch.name, input.settings.kindBranchPrefixes), branch);
  }

  const pullRequests = new Map<string, PullRequest>();
  const pullRequestsByBranch = new Map<string, PullRequest[]>();
  const branchByPullRequest = new Map<string, EvidenceBranch>();
  const sortedPulls = [...input.pullRequests].sort(
    (first, second) =>
      compareText(first.repositoryId, second.repositoryId) || first.number - second.number,
  );
  for (const pull of sortedPulls) {
    const key = pullRequestKey(pull.repositoryId, pull.number);
    pullRequests.set(key, pull);
    const branch = branches.get(branchKey(pull.repositoryId, pull.headRef));
    const repository = repositories.get(pull.repositoryId)?.repository;
    if (branch === undefined || repository === undefined) {
      continue;
    }
    const fullName = `${repository.owner}/${repository.name}`.toLowerCase();
    if (belongsToBranch(pull, branch, fullName, shas.get(branch) ?? new Set())) {
      pushTo(pullRequestsByBranch, keyOf(branch), pull);
      branchByPullRequest.set(key, branch);
    }
  }

  const featureByBranch = new Map<string, EvidenceFeature>();
  const features = [...input.features].sort((first, second) => compareText(first.id, second.id));
  for (const feature of features) {
    for (const member of feature.members) {
      featureByBranch.set(branchKey(member.repositoryId, member.branchName), feature);
    }
  }

  return {
    settings: input.settings,
    repositories,
    repositoryByFullName,
    branches,
    branchesByRepository,
    commitOwners,
    shas,
    pullRequests,
    pullRequestsByBranch,
    branchByPullRequest,
    nameKeys,
    features,
    featureByBranch,
    memo: {
      strictSubsets: new Map(),
      counted: new Map(),
      memberCommits: new Map(),
      authors: new Map(),
    },
  };
};

const isEnvironmentBranch = (branch: EvidenceBranch, context: EvidenceContext): boolean =>
  context.repositories.get(branch.repositoryId)?.environmentBranches.has(branch.name) ?? true;

/**
 * Sources are active, non-environment branches of a known repo. A deleted branch isn't tracked or
 * unassigned (docs/04 §1), so it never starts new evidence.
 */
const isSource = (branch: EvidenceBranch, context: EvidenceContext): boolean =>
  branch.deletedAt === null &&
  context.branches.get(keyOf(branch)) !== undefined &&
  !isEnvironmentBranch(branch, context);

/** The context's own object for a source, which the lookups by branch object need. */
const sourceOf = (branch: EvidenceBranch, context: EvidenceContext): EvidenceBranch =>
  context.branches.get(keyOf(branch)) ?? branch;

/**
 * Targets may be deleted: a copy still belongs with an original that was merged and removed. Never
 * the source itself, and never an environment branch.
 */
const eligibleTarget = (
  target: EvidenceBranch,
  source: EvidenceBranch,
  context: EvidenceContext,
): boolean => keyOf(target) !== keyOf(source) && !isEnvironmentBranch(target, context);

const ownPullRequests = (
  branch: EvidenceBranch,
  context: EvidenceContext,
): readonly PullRequest[] => context.pullRequestsByBranch.get(keyOf(branch)) ?? [];

const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA_LENGTH);

const toBranch = (branch: EvidenceBranch): SuggestionTarget => ({
  type: "branch",
  repositoryId: branch.repositoryId,
  branchName: branch.name,
});

interface FindingParts {
  target: SuggestionTarget;
  kind: SuggestionKind;
  confidence: EvidenceConfidence;
  detail: string;
  role?: "env-copy" | "stack";
  forEnvironment?: string | null;
  sourceBranch?: string;
  parentBranch?: string;
}

const finding = (branch: EvidenceBranch, parts: FindingParts): EvidenceFinding => ({
  branch: { repositoryId: branch.repositoryId, branchName: branch.name },
  target: parts.target,
  kind: parts.kind,
  confidence: parts.confidence,
  role: parts.role ?? null,
  forEnvironment: parts.role === "env-copy" ? (parts.forEnvironment ?? null) : null,
  sourceBranch: parts.role === "env-copy" ? (parts.sourceBranch ?? null) : null,
  parentBranch: parts.role === "stack" ? (parts.parentBranch ?? null) : null,
  detail: parts.detail,
});

const environmentOfBranch = (repositoryId: string, branchName: string, context: EvidenceContext) =>
  context.repositories
    .get(repositoryId)
    ?.repository.environments.find(({ branch }) => branch === branchName)?.environment;

/**
 * The environment a copy was made for: its own PR's base when that's an environment branch, else
 * its name when it names exactly one environment, else unknown.
 */
const copyEnvironment = (branch: EvidenceBranch, context: EvidenceContext): string | null => {
  const pulls = [...ownPullRequests(branch, context)].sort(
    (first, second) => Number(second.state === "open") - Number(first.state === "open"),
  );
  for (const pull of pulls) {
    const environment = environmentOfBranch(branch.repositoryId, pull.baseRef, context);
    if (environment !== undefined) {
      return environment;
    }
  }
  const repository = context.repositories.get(branch.repositoryId)?.repository;
  if (repository === undefined) {
    return null;
  }
  const named = new Set(
    environmentNameKeys(branch.name, repository.environments, context.settings).map(
      ({ environment }) => environment,
    ),
  );
  return named.size === 1 ? ([...named][0] ?? null) : null;
};

const isFullSha = (text: string): boolean =>
  (text.length === 40 || text.length === 64) &&
  [...text].every(
    (character) => (character >= "0" && character <= "9") || (character >= "a" && character <= "f"),
  );

const timeOf = (iso: string | null): number | undefined => {
  if (iso === null) {
    return undefined;
  }
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
};

type Rule = (branch: EvidenceBranch, context: EvidenceContext) => EvidenceFinding[];

const NO_SHAS: ReadonlySet<string> = new Set();

const shasOf = (branch: EvidenceBranch, context: EvidenceContext): ReadonlySet<string> =>
  context.shas.get(branch) ?? NO_SHAS;

/** Whether `first`'s commits are a strict subset of `second`'s, remembered per pair. */
const isStrictSubset = (
  first: EvidenceBranch,
  second: EvidenceBranch,
  context: EvidenceContext,
): boolean => {
  const firstShas = shasOf(first, context);
  const secondShas = shasOf(second, context);
  if (firstShas.size >= secondShas.size) {
    return false;
  }
  const known = context.memo.strictSubsets.get(first) ?? new Map<EvidenceBranch, boolean>();
  context.memo.strictSubsets.set(first, known);
  let subset = known.get(second);
  if (subset === undefined) {
    subset = [...firstShas].every((sha) => secondShas.has(sha));
    known.set(second, subset);
  }
  return subset;
};

const remember = <Key, Value>(memo: Map<Key, Value>, key: Key, compute: () => Value): Value => {
  const known = memo.get(key);
  if (known !== undefined) {
    return known;
  }
  const value = compute();
  memo.set(key, value);
  return value;
};

/**
 * What the copy rules count on a source: ordinary commits with a patch-id that no other tracked
 * branch holds by SHA unless it holds all of this one's and more. A smaller, equal or overlapping
 * holder is where the commit came from (selectChangeSet lists what a merge brought in as ordinary
 * commits), even after that branch moved on; strict supersets are stacks on this branch or merges
 * of it, which say nothing against it.
 */
const countedCommits = (branch: EvidenceBranch, context: EvidenceContext) =>
  remember(context.memo.counted, branch, () => {
    const owners = context.commitOwners.get(branch.repositoryId);
    return ordinaryCommits(branch).filter(
      (commit) =>
        commit.patchId !== null &&
        !(owners?.get(commit.sha) ?? []).some(
          (owner) => owner !== branch && !isStrictSubset(branch, owner, context),
        ),
    );
  });

/**
 * A target member's own commits with a patch-id: those no tracked branch holding a strict subset of
 * its commits also holds, so a stack child isn't measured on what it took from its parent. Unlike
 * `countedCommits`, an equal holder doesn't remove them, or two equal branches would both lose all.
 */
const memberCommits = (member: EvidenceBranch, context: EvidenceContext) =>
  remember(context.memo.memberCommits, member, () => {
    const owners = context.commitOwners.get(member.repositoryId);
    return ordinaryCommits(member).filter(
      (commit) =>
        commit.patchId !== null &&
        !(owners?.get(commit.sha) ?? []).some((owner) => isStrictSubset(owner, member, context)),
    );
  });

/** The owners that authored a commit: stacks on them and branches that merged them hold more. */
const minimalOwners = (
  owners: readonly EvidenceBranch[],
  context: EvidenceContext,
): EvidenceBranch[] =>
  owners.filter((owner) => !owners.some((other) => isStrictSubset(other, owner, context)));

/** The non-environment branches that authored a commit, the same for every source but its own. */
const authorsOf = (
  repositoryId: string,
  sha: string,
  context: EvidenceContext,
): readonly EvidenceBranch[] => {
  const byCommit = context.memo.authors.get(repositoryId) ?? new Map<string, EvidenceBranch[]>();
  context.memo.authors.set(repositoryId, byCommit);
  return remember(byCommit, sha, () =>
    minimalOwners(
      (context.commitOwners.get(repositoryId)?.get(sha) ?? []).filter(
        (owner) => !isEnvironmentBranch(owner, context),
      ),
      context,
    ),
  );
};

interface TrailerPair {
  target: EvidenceBranch;
  copies: Array<[string, string]>;
  /** Its commits whose trailer has this target as the one authoring branch. */
  sole: Set<string>;
}

/**
 * A `cherry picked from` trailer naming a commit on another tracked branch, given to the branch that
 * authored it. Strong when it alone authored the picked commits and they make up the threshold
 * share of this branch's counted commits; one fix picked into other work is medium.
 */
export const cherryPickTrailerEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const self = sourceOf(branch, context);
  const owners = context.commitOwners.get(self.repositoryId);
  const counted = countedCommits(self, context);
  const pairs = new Map<EvidenceBranch, TrailerPair>();
  for (const commit of counted) {
    for (const trailer of new Set(commit.cherryPickedFrom.map((sha) => sha.toLowerCase()))) {
      if (!isFullSha(trailer)) {
        continue;
      }
      const trailerOwners = owners?.get(trailer) ?? [];
      // Leaving itself out can change who authored it, so that case isn't shared.
      const authors = trailerOwners.includes(self)
        ? minimalOwners(
            trailerOwners.filter((owner) => eligibleTarget(owner, self, context)),
            context,
          )
        : authorsOf(self.repositoryId, trailer, context);
      for (const author of authors) {
        const entry = pairs.get(author) ?? { target: author, copies: [], sole: new Set() };
        entry.copies.push([commit.sha, trailer]);
        if (authors.length === 1) {
          entry.sole.add(commit.sha);
        }
        pairs.set(author, entry);
      }
    }
  }
  const forEnvironment = pairs.size > 0 ? copyEnvironment(branch, context) : null;
  return [...pairs.values()].map(({ target, copies, sole }) => {
    const [copy, original] = copies[0] ?? ["", ""];
    const more = copies.length > 1 ? ` (and ${copies.length - 1} more)` : "";
    const strong = sole.size / counted.length >= context.settings.patchIdOverlapThreshold;
    return finding(branch, {
      target: toBranch(target),
      kind: "cherry-pick-trailer",
      confidence: strong ? "strong" : "medium",
      role: "env-copy",
      forEnvironment,
      sourceBranch: target.name,
      detail: `commit ${shortSha(copy)} is cherry-pick -x of ${shortSha(original)} on ${target.name}${more}`,
    });
  });
};

/** A merged PR's base may be a newer branch reusing the name: believe it only if it fits in time or holds the head. */
const mergedInto = (pull: PullRequest, target: EvidenceBranch, context: EvidenceContext) => {
  if (pull.state !== "merged") {
    return true;
  }
  if (target.headSha === pull.headSha || shasOf(target, context).has(pull.headSha)) {
    return true;
  }
  const merged = timeOf(pull.mergedAt);
  const seen = timeOf(target.firstSeenAt);
  return merged !== undefined && seen !== undefined && merged >= seen;
};

/** Strong: its open or merged PR is based on another tracked non-environment branch. */
export const pullRequestBaseEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const found = new Map<string, EvidenceFinding>();
  const pulls = ownPullRequests(branch, context).filter((pull) => pull.state !== "closed");
  for (const pull of pulls) {
    const target = context.branches.get(branchKey(branch.repositoryId, pull.baseRef));
    if (
      target === undefined ||
      !eligibleTarget(target, branch, context) ||
      found.has(keyOf(target)) ||
      !mergedInto(pull, target, context)
    ) {
      continue;
    }
    found.set(
      keyOf(target),
      finding(branch, {
        target: toBranch(target),
        kind: "pr-base",
        confidence: "strong",
        role: "stack",
        parentBranch: target.name,
        detail: `PR #${pull.number} targets ${target.name}`,
      }),
    );
  }
  return [...found.values()];
};

interface PatchIdGroup {
  target: SuggestionTarget;
  label: string;
  branches: readonly EvidenceBranch[];
}

const earliestPullRequestTime = (
  branch: EvidenceBranch,
  context: EvidenceContext,
): number | undefined => {
  const times = ownPullRequests(branch, context)
    .map((pull) => timeOf(pull.createdAt))
    .filter((time) => time !== undefined);
  return times.length === 0 ? undefined : Math.min(...times);
};

const hasEnvironmentPullRequest = (branch: EvidenceBranch, context: EvidenceContext): boolean =>
  ownPullRequests(branch, context).some(
    (pull) => environmentOfBranch(branch.repositoryId, pull.baseRef, context) !== undefined,
  );

/**
 * Whether `original` is the original of `copy`, two branches holding the same changes: seen first,
 * then by name, then the later first PR is the copy, then the one with a PR into an environment is.
 * Undefined when none of these tell.
 */
const isOriginalOf = (
  original: EvidenceBranch,
  copy: EvidenceBranch,
  context: EvidenceContext,
): boolean | undefined => {
  const originalSeen = timeOf(original.firstSeenAt) ?? 0;
  const copySeen = timeOf(copy.firstSeenAt) ?? 0;
  if (originalSeen !== copySeen) {
    return originalSeen < copySeen;
  }
  const repository = context.repositories.get(copy.repositoryId)?.repository;
  const keys = (name: string) =>
    repository === undefined
      ? []
      : environmentNameKeys(name, repository.environments, context.settings);
  const prefixes = context.settings.kindBranchPrefixes;
  if (keys(copy.name).some(({ key }) => key === branchNameKey(original.name, prefixes))) {
    return true;
  }
  if (keys(original.name).some(({ key }) => key === branchNameKey(copy.name, prefixes))) {
    return false;
  }
  const originalPull = earliestPullRequestTime(original, context);
  const copyPull = earliestPullRequestTime(copy, context);
  if (originalPull !== undefined && copyPull !== undefined && originalPull !== copyPull) {
    return originalPull < copyPull;
  }
  const originalToEnvironment = hasEnvironmentPullRequest(original, context);
  const copyToEnvironment = hasEnvironmentPullRequest(copy, context);
  return originalToEnvironment === copyToEnvironment ? undefined : copyToEnvironment;
};

const patchIdGroups = (branch: EvidenceBranch, context: EvidenceContext): PatchIdGroup[] => {
  const inRepo = (candidate: EvidenceBranch) =>
    candidate.repositoryId === branch.repositoryId && eligibleTarget(candidate, branch, context);
  const groups: PatchIdGroup[] = [];
  for (const feature of context.features) {
    const members = feature.members
      .map((member) => context.branches.get(branchKey(member.repositoryId, member.branchName)))
      .filter((member): member is EvidenceBranch => member !== undefined && inRepo(member))
      .sort(byBranchOrder);
    if (members.length > 0) {
      groups.push({
        target: { type: "feature", featureId: feature.id },
        label: `feature ${feature.id}`,
        branches: members,
      });
    }
  }
  for (const candidate of context.branchesByRepository.get(branch.repositoryId) ?? []) {
    if (inRepo(candidate) && !context.featureByBranch.has(keyOf(candidate))) {
      groups.push({ target: toBranch(candidate), label: candidate.name, branches: [candidate] });
    }
  }
  return groups;
};

/** The share of `member`'s commits (see `memberCommits`, none held by `branch` by SHA) among `patchIds`. */
const shareOfMember = (
  member: EvidenceBranch,
  branch: EvidenceBranch,
  patchIds: ReadonlySet<string | null>,
  context: EvidenceContext,
): number => {
  const shas = shasOf(branch, context);
  const commits = memberCommits(member, context).filter((commit) => !shas.has(commit.sha));
  const matched = commits.filter((commit) => patchIds.has(commit.patchId)).length;
  return commits.length === 0 ? 0 : matched / commits.length;
};

/**
 * At least the threshold share of its counted commits (see `countedCommits`) match another
 * feature's patch-ids. Strong only when the matched commits are also the threshold share of the
 * closest member's own and it's clear which of the two is the copy; otherwise medium.
 */
export const patchIdOverlapEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const self = sourceOf(branch, context);
  const counted = countedCommits(self, context);
  if (counted.length < MIN_PATCH_ID_COMMITS) {
    return [];
  }
  const countedPatchIds = new Set(counted.map((commit) => commit.patchId));
  const threshold = context.settings.patchIdOverlapThreshold;
  const found: EvidenceFinding[] = [];
  for (const group of patchIdGroups(branch, context)) {
    let best: { member: EvidenceBranch; matched: number } | undefined;
    const matchedOverall = new Set<string>();
    for (const member of group.branches) {
      const memberPatchIds = new Set(ordinaryCommits(member).map((commit) => commit.patchId));
      const matched = counted.filter((commit) => memberPatchIds.has(commit.patchId));
      for (const commit of matched) {
        matchedOverall.add(commit.sha);
      }
      if (matched.length > 0 && (best === undefined || matched.length > best.matched)) {
        best = { member, matched: matched.length };
      }
    }
    const share = matchedOverall.size / counted.length;
    if (best === undefined || share < threshold) {
      continue;
    }
    const original = isOriginalOf(best.member, branch, context);
    if (original === false) {
      continue;
    }
    const coversMember = shareOfMember(best.member, self, countedPatchIds, context) >= threshold;
    found.push(
      finding(branch, {
        target: group.target,
        kind: "patch-id-overlap",
        confidence: original === true && coversMember ? "strong" : "medium",
        role: "env-copy",
        forEnvironment: copyEnvironment(branch, context),
        sourceBranch: best.member.name,
        detail: `${matchedOverall.size} of ${counted.length} commits share patch-ids with ${group.label} (${Math.floor(share * 100)}%)`,
      }),
    );
  }
  return found;
};

/** Medium: its name is another branch's name plus an environment, ignoring kind prefixes. */
export const environmentNameEvidence: Rule = (branch, context) => {
  const repository = context.repositories.get(branch.repositoryId)?.repository;
  if (repository === undefined || !isSource(branch, context)) {
    return [];
  }
  const found = new Map<string, EvidenceFinding>();
  const byKey = context.nameKeys.get(branch.repositoryId);
  for (const { key, environment } of environmentNameKeys(
    branch.name,
    repository.environments,
    context.settings,
  )) {
    for (const target of byKey?.get(key) ?? []) {
      if (!eligibleTarget(target, branch, context) || found.has(keyOf(target))) {
        continue;
      }
      found.set(
        keyOf(target),
        finding(branch, {
          target: toBranch(target),
          kind: "env-suffix-name",
          confidence: "medium",
          role: "env-copy",
          forEnvironment: environment,
          sourceBranch: target.name,
          detail: `${branch.name} is ${target.name} plus environment ${environment}`,
        }),
      );
    }
  }
  return [...found.values()];
};

const titledPulls = (branch: EvidenceBranch, context: EvidenceContext) =>
  ownPullRequests(branch, context).flatMap((pull) => {
    const title = comparableTitle(pull.title);
    return title === null ? [] : [{ pull, title, tickets: titleTicketKeys(pull.title) }];
  });

/** Medium: one of its PRs has the same normalised title as another branch's PR in this repo. */
export const samePullRequestTitleEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const own = titledPulls(branch, context);
  const found: EvidenceFinding[] = [];
  for (const target of context.branchesByRepository.get(branch.repositoryId) ?? []) {
    if (own.length === 0 || !eligibleTarget(target, branch, context)) {
      continue;
    }
    const theirs = titledPulls(target, context);
    const match = own
      .flatMap((mine) =>
        theirs
          .filter(
            (other) =>
              other.title === mine.title && !haveDifferentTickets(mine.tickets, other.tickets),
          )
          .map((other) => [mine, other] as const),
      )
      .at(0);
    if (match !== undefined) {
      found.push(
        finding(branch, {
          target: toBranch(target),
          kind: "same-pr-title",
          confidence: "medium",
          detail: `PR #${match[0].pull.number} has the same title as #${match[1].pull.number} on ${target.name}`,
        }),
      );
    }
  }
  return found;
};

const BODY_SEPARATORS = new Set([..."`\"'()<>[]{},;|*"]);
const TRAILING_PUNCTUATION = new Set([...".:!?"]);

/** Whitespace- and bracket-separated words of a body, with trailing sentence punctuation dropped. */
const bodyWords = (body: string): Set<string> => {
  const words = new Set<string>();
  let current = "";
  const flush = () => {
    let end = current.length;
    while (end > 0 && TRAILING_PUNCTUATION.has(current.charAt(end - 1))) {
      end -= 1;
    }
    if (end > 0) {
      words.add(current.slice(0, end));
    }
    current = "";
  };
  for (const character of body) {
    if (character.trim() === "" || BODY_SEPARATORS.has(character)) {
      flush();
    } else {
      current += character;
    }
  }
  flush();
  return words;
};

// A one-word branch name (`payments`, `main`) is too likely to be an ordinary word in a body.
const isDistinctiveName = (name: string): boolean =>
  name.includes("/") || name.includes("-") || name.includes("_");

interface LinkedBranch {
  pull: PullRequest;
  target: EvidenceBranch;
  number: number;
  reference: string;
}

const linkedBranches = (
  branch: EvidenceBranch,
  context: EvidenceContext,
  sameRepository: boolean,
): LinkedBranch[] => {
  const found: LinkedBranch[] = [];
  for (const pull of ownPullRequests(branch, context)) {
    for (const link of pull.links) {
      const repositoryId = context.repositoryByFullName.get(
        `${link.owner}/${link.repo}`.toLowerCase(),
      );
      if (repositoryId === undefined || (repositoryId === branch.repositoryId) !== sameRepository) {
        continue;
      }
      // Stored links are a heuristic (`#123456`, `readme.md#12`): only a stored PR counts.
      const target = context.branchByPullRequest.get(pullRequestKey(repositoryId, link.number));
      if (target !== undefined && eligibleTarget(target, branch, context)) {
        found.push({
          pull,
          target,
          number: link.number,
          reference: `${link.owner}/${link.repo}#${link.number}`,
        });
      }
    }
  }
  return found;
};

/** Medium: its PR links a stored PR of another tracked branch, or names a tracked branch in the body. */
export const pullRequestMentionEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const found = new Map<string, EvidenceFinding>();
  for (const { pull, target, number } of linkedBranches(branch, context, true)) {
    if (!found.has(keyOf(target))) {
      found.set(
        keyOf(target),
        finding(branch, {
          target: toBranch(target),
          kind: "pr-mention",
          confidence: "medium",
          detail: `PR #${pull.number} mentions #${number} on ${target.name}`,
        }),
      );
    }
  }
  for (const pull of ownPullRequests(branch, context)) {
    if (pull.body === null) {
      continue;
    }
    const words = bodyWords(pull.body);
    for (const target of context.branchesByRepository.get(branch.repositoryId) ?? []) {
      if (
        isDistinctiveName(target.name) &&
        words.has(target.name) &&
        !found.has(keyOf(target)) &&
        eligibleTarget(target, branch, context)
      ) {
        found.set(
          keyOf(target),
          finding(branch, {
            target: toBranch(target),
            kind: "pr-mention",
            confidence: "medium",
            detail: `PR #${pull.number} mentions branch ${target.name}`,
          }),
        );
      }
    }
  }
  return [...found.values()];
};

interface ForkParent {
  target: EvidenceBranch;
  /** How many of the parent's oldest commits it starts with. */
  prefix: number;
  total: number;
  added: number;
}

// The longest shared start wins; on a tie, a parent it holds whole beats one that moved on.
const forkRank = ({ prefix, total }: ForkParent): number => prefix * 2 + (prefix === total ? 1 : 0);

/**
 * Medium, no PR yet: its oldest commits are the oldest commits of another branch's change set, and
 * it adds its own, so it was cut from that branch (which may have moved on since). Of a chain
 * (w ⊂ x ⊂ y) the largest, nearest one is the parent. A branch that merged another in after its own
 * first commits doesn't match: a merge lists what it brought in above the older own commits.
 */
export const forkedFromFeatureBranchEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context) || ownPullRequests(branch, context).length > 0) {
    return [];
  }
  const ownOldestFirst = ordinaryCommits(branch)
    .map(({ sha }) => sha)
    .toReversed();
  const candidates = new Map<string, EvidenceBranch>();
  for (const sha of ownOldestFirst) {
    for (const owner of context.commitOwners.get(branch.repositoryId)?.get(sha) ?? []) {
      candidates.set(keyOf(owner), owner);
    }
  }
  let parents: ForkParent[] = [];
  for (const candidate of [...candidates.values()].sort(byBranchOrder)) {
    if (!eligibleTarget(candidate, branch, context)) {
      continue;
    }
    const theirs = ordinaryCommits(candidate)
      .map(({ sha }) => sha)
      .toReversed();
    let prefix = 0;
    while (prefix < theirs.length && theirs[prefix] === ownOldestFirst[prefix]) {
      prefix += 1;
    }
    const theirShas = shasOf(candidate, context);
    const added = ownOldestFirst.filter((sha) => !theirShas.has(sha)).length;
    if (prefix === 0 || added === 0) {
      continue;
    }
    const parent = { target: candidate, prefix, total: theirs.length, added };
    const best = parents[0];
    if (best === undefined || forkRank(parent) > forkRank(best)) {
      parents = [parent];
    } else if (forkRank(parent) === forkRank(best)) {
      parents.push(parent);
    }
  }
  return parents.map(({ target, prefix, total, added }) =>
    finding(branch, {
      target: toBranch(target),
      kind: "forked-from-feature-branch",
      confidence: "medium",
      role: "stack",
      parentBranch: target.name,
      detail: `holds ${prefix === total ? `all ${total}` : `the first ${prefix} of ${total}`} commits of ${target.name} and adds ${added}`,
    }),
  );
};

interface Authorship {
  emails: ReadonlySet<string>;
  logins: ReadonlySet<string>;
  files: ReadonlySet<string>;
  /** The oldest own commit's author time: when the work started. */
  startedAt: number | undefined;
}

const authorshipOf = (branch: EvidenceBranch, context: EvidenceContext): Authorship => {
  const commits = ordinaryCommits(branch);
  const times = commits
    .map((commit) => timeOf(commit.authoredAt))
    .filter((time) => time !== undefined);
  return {
    emails: new Set(
      commits.flatMap((commit) =>
        commit.authorEmail === undefined ? [] : [commit.authorEmail.trim().toLowerCase()],
      ),
    ),
    logins: new Set(
      ownPullRequests(branch, context).flatMap((pull) =>
        pull.authorLogin === null ? [] : [pull.authorLogin.toLowerCase()],
      ),
    ),
    files: new Set(commits.flatMap((commit) => commit.changedFiles ?? [])),
    startedAt: times.length === 0 ? undefined : Math.min(...times),
  };
};

const shareAny = (first: ReadonlySet<string>, second: ReadonlySet<string>): boolean =>
  [...first].some((value) => value !== "" && second.has(value));

const sameAuthor = (first: Authorship, second: Authorship): boolean =>
  shareAny(first.emails, second.emails) || shareAny(first.logins, second.logins);

const daysApart = (first: Authorship, second: Authorship): number | undefined => {
  if (first.startedAt === undefined || second.startedAt === undefined) {
    return undefined;
  }
  const gap = Math.abs(first.startedAt - second.startedAt);
  return gap > CREATED_CLOSE_TOGETHER_MS ? undefined : Math.round(gap / DAY_MS);
};

const days = (count: number): string => `${count} day${count === 1 ? "" : "s"}`;

/** Weak: same author, overlapping changed files, started close together. Needs file lists. */
export const sameAuthorFilesEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const mine = authorshipOf(branch, context);
  if (mine.files.size === 0) {
    return [];
  }
  const found: EvidenceFinding[] = [];
  for (const target of context.branchesByRepository.get(branch.repositoryId) ?? []) {
    if (!eligibleTarget(target, branch, context)) {
      continue;
    }
    const theirs = authorshipOf(target, context);
    const shared = [...mine.files].filter((file) => theirs.files.has(file)).length;
    const apart = daysApart(mine, theirs);
    if (shared > 0 && apart !== undefined && sameAuthor(mine, theirs)) {
      found.push(
        finding(branch, {
          target: toBranch(target),
          kind: "same-author-files",
          confidence: "weak",
          detail: `same author, ${shared} shared file${shared === 1 ? "" : "s"}, started ${days(apart)} apart from ${target.name}`,
        }),
      );
    }
  }
  return found;
};

const otherRepositoryBranches = (
  branch: EvidenceBranch,
  context: EvidenceContext,
): EvidenceBranch[] =>
  [...context.branchesByRepository]
    .filter(([repositoryId]) => repositoryId !== branch.repositoryId)
    .sort(([first], [second]) => compareText(first, second))
    .flatMap(([, branches]) =>
      branches.filter((target) => eligibleTarget(target, branch, context)),
    );

const labelOf = (repositoryId: string, context: EvidenceContext): string =>
  context.repositories.get(repositoryId)?.label ?? repositoryId;

/** Strong: its PR links a stored PR in another tracked repo whose head is a tracked branch. */
export const crossRepoPullRequestLinkEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const found = new Map<string, EvidenceFinding>();
  for (const { pull, target, reference } of linkedBranches(branch, context, false)) {
    if (!found.has(keyOf(target))) {
      found.set(
        keyOf(target),
        finding(branch, {
          target: toBranch(target),
          kind: "cross-repo-pr-link",
          confidence: "strong",
          detail: `PR #${pull.number} links ${reference} on ${target.name}`,
        }),
      );
    }
  }
  return [...found.values()];
};

/** Medium: the same name in another repo, ignoring kind prefixes. */
export const crossRepoBranchNameEvidence: Rule = (branch, context) => {
  const key = branchNameKey(branch.name, context.settings.kindBranchPrefixes);
  if (!isSource(branch, context) || [...key].length < MIN_CROSS_REPO_NAME_KEY_LENGTH) {
    return [];
  }
  return otherRepositoryBranches(branch, context)
    .filter((target) => branchNameKey(target.name, context.settings.kindBranchPrefixes) === key)
    .map((target) =>
      finding(branch, {
        target: toBranch(target),
        kind: "cross-repo-branch-name",
        confidence: "medium",
        detail: `${labelOf(target.repositoryId, context)} has ${target.name}, the same name ignoring kind prefixes`,
      }),
    );
};

/** Medium: one of its PRs has the same or a very similar title as a PR in another repo. */
export const crossRepoPullRequestTitleEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const own = titledPulls(branch, context);
  const found: EvidenceFinding[] = [];
  for (const target of own.length === 0 ? [] : otherRepositoryBranches(branch, context)) {
    const theirs = titledPulls(target, context);
    const match = own
      .flatMap((mine) =>
        theirs
          .filter(
            (other) =>
              !haveDifferentTickets(mine.tickets, other.tickets) &&
              titleSimilarity(mine.title, other.title) >= SIMILAR_TITLE_THRESHOLD,
          )
          .map((other) => [mine, other] as const),
      )
      .at(0);
    if (match !== undefined) {
      found.push(
        finding(branch, {
          target: toBranch(target),
          kind: "cross-repo-pr-title",
          confidence: "medium",
          detail: `PR #${match[0].pull.number} has a title like ${labelOf(target.repositoryId, context)}#${match[1].pull.number} on ${target.name}`,
        }),
      );
    }
  }
  return found;
};

/** Weak: the same author started work close together in another repo. */
export const crossRepoAuthorTimeEvidence: Rule = (branch, context) => {
  if (!isSource(branch, context)) {
    return [];
  }
  const mine = authorshipOf(branch, context);
  const found: EvidenceFinding[] = [];
  for (const target of otherRepositoryBranches(branch, context)) {
    const theirs = authorshipOf(target, context);
    const apart = daysApart(mine, theirs);
    if (apart !== undefined && sameAuthor(mine, theirs)) {
      found.push(
        finding(branch, {
          target: toBranch(target),
          kind: "cross-repo-author-time",
          confidence: "weak",
          detail: `same author in ${labelOf(target.repositoryId, context)}, started ${days(apart)} apart on ${target.name}`,
        }),
      );
    }
  }
  return found;
};

const RULES: ReadonlyArray<[SuggestionKind, Rule]> = [
  ["cherry-pick-trailer", cherryPickTrailerEvidence],
  ["pr-base", pullRequestBaseEvidence],
  ["patch-id-overlap", patchIdOverlapEvidence],
  ["env-suffix-name", environmentNameEvidence],
  ["same-pr-title", samePullRequestTitleEvidence],
  ["pr-mention", pullRequestMentionEvidence],
  ["forked-from-feature-branch", forkedFromFeatureBranchEvidence],
  ["same-author-files", sameAuthorFilesEvidence],
  ["cross-repo-pr-link", crossRepoPullRequestLinkEvidence],
  ["cross-repo-branch-name", crossRepoBranchNameEvidence],
  ["cross-repo-pr-title", crossRepoPullRequestTitleEvidence],
  ["cross-repo-author-time", crossRepoAuthorTimeEvidence],
];

const RULE_ORDER = new Map(RULES.map(([kind], i) => [kind, i]));

const targetText = (target: SuggestionTarget): string =>
  target.type === "feature"
    ? `feature\u0000${target.featureId}`
    : `branch\u0000${target.repositoryId}\u0000${target.branchName}`;

/** Every rule's findings for one branch, by rule order (docs/04 §3), then target, then detail. */
export const evidenceFor: Rule = (branch, context) =>
  RULES.flatMap(([, rule]) => rule(branch, context)).sort(
    (first, second) =>
      (RULE_ORDER.get(first.kind) ?? 0) - (RULE_ORDER.get(second.kind) ?? 0) ||
      compareText(targetText(first.target), targetText(second.target)) ||
      compareText(first.detail, second.detail),
  );
