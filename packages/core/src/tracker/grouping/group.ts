// The grouping decision of docs/04 §3 on plain data: evidence findings plus the store's state in,
// the links, merges, new features and suggestions to write out. Git and store reads stay outside.
import type {
  EvidenceConfidence,
  Feature,
  FeatureKind,
  FeatureMember,
  GroupingSuggestion,
  MemberRole,
  PullRequest,
  Repository,
  SuggestionKind,
  SuggestionTarget,
} from "../model.js";

import type { BranchRef, EvidenceBranch, EvidenceFinding } from "./evidence.js";
import { guessKind, type KindSettings } from "./kind.js";

/** A manual unlink: grouping never puts the branch back into that feature. */
export interface UnlinkRef extends BranchRef {
  featureId: string;
  createdAt: string;
}

export interface GroupInput {
  /** The repos grouping covers: every enabled one, since evidence crosses repos. */
  repositories: readonly Repository[];
  /** Tracked branches of those repos, deleted ones included; `commits` null without a change set. */
  branches: readonly EvidenceBranch[];
  pullRequests: readonly PullRequest[];
  /** Every feature not merged away, archived ones included. */
  features: readonly Feature[];
  /**
   * Members of every repo, disabled ones too: only covered repos' members are placed, but all count
   * for decision 2, as they do when the plan is applied.
   */
  members: readonly FeatureMember[];
  /** Unlinks of every repo, for the same reason. */
  unlinks: readonly UnlinkRef[];
  /** Suggestions in any state: decided ones are the dismissal memory. */
  suggestions: readonly GroupingSuggestion[];
  /** `evidenceFor` of each branch, worked out against `features` without reused-name members. */
  findings: readonly EvidenceFinding[];
  /** Branches whose commits or author emails couldn't be read: their findings may be missing. */
  unreadBranches: readonly BranchRef[];
  /** Copies "Send to" made: branches with `tracker-copy` evidence for the feature they're in. */
  trackerCopies: readonly BranchRef[];
  settings: KindSettings;
}

/** A feature that exists, or one this plan creates for the branch with that key. */
export type FeatureRef = { type: "existing"; featureId: string } | { type: "new"; key: string };

export interface PlacementFields {
  role: MemberRole;
  forEnvironment: string | null;
  sourceBranch: string | null;
  parentBranch: string | null;
}

export interface PlannedEvidence {
  kind: SuggestionKind;
  confidence: EvidenceConfidence;
  detail: string;
}

export interface NewFeaturePlan {
  /** What placements name it by: `branchKey` of its main branch. */
  key: string;
  main: BranchRef;
  title: string;
  kind: FeatureKind;
  kindGuessed: boolean;
  originBase: string | null;
}

export interface PlacementPlan extends BranchRef, PlacementFields {
  feature: FeatureRef;
  /** Null for a branch placed as main only because another branch's evidence named it. */
  evidence: PlannedEvidence | null;
  /** Set when this placement rides on merging the branch's own feature (this id) away. */
  mergedFrom: string | null;
}

/** Two features made one; the older id survives (decision 1). */
export interface MergePlan {
  survivorId: string;
  mergedId: string;
  /** The automatic main member whose strong evidence asked for it. */
  branch: BranchRef;
}

/** New automatic values for a feature; the store keeps a manual title or kind regardless. */
export interface FeatureRefreshPlan {
  featureId: string;
  title?: string;
  kind?: FeatureKind;
  kindGuessed?: boolean;
}

export interface SuggestionPlan extends BranchRef, PlacementFields {
  target: SuggestionTarget;
  kind: SuggestionKind;
  confidence: EvidenceConfidence;
  detail: string;
}

export interface GroupPlan {
  /** Automatic members of an earlier branch with the same name, taken out. */
  removals: BranchRef[];
  /** Manual members whose branch name was reused since; kept, for the user to look at. */
  reusedManualMembers: Array<BranchRef & { featureId: string }>;
  newFeatures: NewFeaturePlan[];
  merges: MergePlan[];
  placements: PlacementPlan[];
  refreshes: FeatureRefreshPlan[];
  suggestions: SuggestionPlan[];
  /** Ids of open suggestions nothing supports any more. */
  withdrawals: number[];
}

/** Strong rules in the order they win for one feature: an explicit PR base says most. */
const LINK_PRIORITY: readonly SuggestionKind[] = [
  "pr-base",
  "tracker-copy",
  "cherry-pick-trailer",
  "patch-id-overlap",
  "cross-repo-pr-link",
];

// docs/04 §3 order, for sorting findings and suggestions.
const KIND_ORDER: readonly SuggestionKind[] = [
  "cherry-pick-trailer",
  "tracker-copy",
  "pr-base",
  "patch-id-overlap",
  "env-suffix-name",
  "same-pr-title",
  "pr-mention",
  "forked-from-feature-branch",
  "same-author-files",
  "cross-repo-pr-link",
  "cross-repo-branch-name",
  "cross-repo-pr-title",
  "cross-repo-author-time",
];

/** Rules that find the same pair from both sides; such a pair is suggested once. */
const SYMMETRIC_KINDS: ReadonlySet<SuggestionKind> = new Set<SuggestionKind>([
  "same-pr-title",
  "same-author-files",
  "cross-repo-pr-link",
  "cross-repo-branch-name",
  "cross-repo-pr-title",
  "cross-repo-author-time",
]);

/**
 * Cross-repo rules that only suggest. A tracker copy keeps its original's authors, dates and PR
 * title, so on a copy, asking or asked, they'd only repeat the original's pairs.
 */
const COPY_SILENT_KINDS: ReadonlySet<SuggestionKind> = new Set<SuggestionKind>([
  "cross-repo-branch-name",
  "cross-repo-pr-title",
  "cross-repo-author-time",
]);

const CONFIDENCE_RANK: Readonly<Record<EvidenceConfidence, number>> = {
  strong: 0,
  medium: 1,
  weak: 2,
};

/** `none`: a deleted branch, placed nowhere. `unassigned`: left for the user after an unlink. */
type Destination = FeatureRef | { type: "none" } | { type: "unassigned" };

const NOWHERE: Destination = { type: "none" };

const UNASSIGNED: Destination = { type: "unassigned" };

interface Edge {
  finding: EvidenceFinding;
  /** A branch target is followed, so the source goes wherever that branch ends up. */
  to: { type: "feature"; featureId: string } | { type: "branch"; key: string };
}

interface GroupState {
  repositories: ReadonlyMap<string, Repository>;
  /** Sorted by key. */
  branches: ReadonlyMap<string, EvidenceBranch>;
  branchNames: ReadonlySet<string>;
  features: ReadonlyMap<string, Feature>;
  /** After reused-name members are taken out. */
  members: ReadonlyMap<string, FeatureMember>;
  membersByFeature: ReadonlyMap<string, readonly FeatureMember[]>;
  /** `membersByFeature` plus the members of repos grouping doesn't cover, for decision 2 only. */
  mergeMembersByFeature: ReadonlyMap<string, readonly FeatureMember[]>;
  unlinks: ReadonlySet<string>;
  /** Keys of branches unlinked by hand from any feature since they were first seen. */
  unlinkedBranches: ReadonlySet<string>;
  /** Per source branch key, sorted. */
  findings: ReadonlyMap<string, readonly EvidenceFinding[]>;
  pullRequests: readonly PullRequest[];
  settings: KindSettings;
}

const compareText = (first: string, second: string): number =>
  first < second ? -1 : first > second ? 1 : 0;

const featureNumber = (id: string): number => Number(id.slice(2));

const compareFeatureIds = (first: string, second: string): number =>
  featureNumber(first) - featureNumber(second) || compareText(first, second);

const timeOf = (iso: string): number | undefined => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
};

export const branchKey = (repositoryId: string, branchName: string): string =>
  `${repositoryId}\u0000${branchName}`;

const keyOf = (branch: BranchRef): string => branchKey(branch.repositoryId, branch.branchName);

const keyOfBranch = (branch: EvidenceBranch): string => branchKey(branch.repositoryId, branch.name);

const targetText = (target: SuggestionTarget): string =>
  target.type === "feature"
    ? `feature\u0000${target.featureId}`
    : `branch\u0000${target.repositoryId}\u0000${target.branchName}`;

const suggestionIdentity = (
  source: BranchRef,
  target: SuggestionTarget,
  kind: SuggestionKind,
): string => `${keyOf(source)}\u0000${targetText(target)}\u0000${kind}`;

const kindIndex = (kind: SuggestionKind): number => KIND_ORDER.indexOf(kind);

const byFindingOrder = (first: EvidenceFinding, second: EvidenceFinding): number =>
  compareText(keyOf(first.branch), keyOf(second.branch)) ||
  kindIndex(first.kind) - kindIndex(second.kind) ||
  compareText(targetText(first.target), targetText(second.target)) ||
  CONFIDENCE_RANK[first.confidence] - CONFIDENCE_RANK[second.confidence] ||
  compareText(first.detail, second.detail);

/**
 * A member linked before its branch was first seen belongs to an earlier branch of that name: a
 * restarted name starts first seen again (docs/04 §2 rule 2). Unreadable times never count.
 */
export const isReusedName = (member: FeatureMember, branch: EvidenceBranch): boolean => {
  const linked = timeOf(member.linkedAt);
  const seen = timeOf(branch.firstSeenAt);
  return linked !== undefined && seen !== undefined && seen > linked;
};

const existing = (featureId: string): Destination => ({ type: "existing", featureId });

const isActive = (state: GroupState, key: string): boolean => {
  const branch = state.branches.get(key);
  const repository = branch === undefined ? undefined : state.repositories.get(branch.repositoryId);
  return (
    branch !== undefined &&
    repository !== undefined &&
    branch.deletedAt === null &&
    !repository.environments.some((mapping) => mapping.branch === branch.name)
  );
};

const isUnlinked = (state: GroupState, key: string, featureId: string): boolean =>
  state.unlinks.has(`${key}\u0000${featureId}`);

const hasManualMember = (state: GroupState, featureId: string): boolean =>
  (state.mergeMembersByFeature.get(featureId) ?? []).some((member) => member.source === "manual");

/** What decision 2 needs to know about two features' members, from the plan's input or the store. */
export interface MergeFacts {
  hasManual: (featureId: string) => boolean;
  /** Whether any member of `memberFeatureId` is unlinked from `otherFeatureId`. */
  hasUnlinkedMember: (memberFeatureId: string, otherFeatureId: string) => boolean;
}

/**
 * Decision 2: features merge automatically unless the newer one carries a choice of the user's
 * (title, kind, notes, a target restriction, a hold), either is archived, both hold a manual
 * member, or a member of either is unlinked from the other (a merge would erase that unlink).
 */
export const canMergeAutomatically = (
  first: Feature,
  second: Feature,
  facts: MergeFacts,
): boolean => {
  const [older, newer] =
    compareFeatureIds(first.id, second.id) < 0 ? [first, second] : [second, first];
  if (
    older.id === newer.id ||
    newer.titleManual ||
    newer.kindManual ||
    newer.notes.trim() !== "" ||
    newer.targetEnvironments !== "all" ||
    newer.holds.length > 0 ||
    older.state === "archived" ||
    newer.state === "archived"
  ) {
    return false;
  }
  return (
    !(facts.hasManual(older.id) && facts.hasManual(newer.id)) &&
    !facts.hasUnlinkedMember(older.id, newer.id) &&
    !facts.hasUnlinkedMember(newer.id, older.id)
  );
};

const mergeAllowed = (state: GroupState, firstId: string, secondId: string): boolean => {
  const first = state.features.get(firstId);
  const second = state.features.get(secondId);
  return (
    first !== undefined &&
    second !== undefined &&
    canMergeAutomatically(first, second, {
      hasManual: (id) => hasManualMember(state, id),
      hasUnlinkedMember: (memberFeatureId, otherFeatureId) =>
        (state.mergeMembersByFeature.get(memberFeatureId) ?? []).some((member) =>
          isUnlinked(state, keyOf(member), otherFeatureId),
        ),
    })
  );
};

const buildState = (input: GroupInput) => {
  const repositories = new Map(input.repositories.map((repository) => [repository.id, repository]));
  const branches = new Map(
    [...input.branches]
      .filter((branch) => repositories.has(branch.repositoryId))
      .map((branch) => [keyOfBranch(branch), branch] as const)
      .sort(([first], [second]) => compareText(first, second)),
  );
  const features = new Map(
    [...input.features]
      .sort((first, second) => compareFeatureIds(first.id, second.id))
      .map((feature) => [feature.id, feature]),
  );
  const members = new Map<string, FeatureMember>();
  const membersByFeature = new Map<string, FeatureMember[]>();
  const removals: BranchRef[] = [];
  const reusedManualMembers: GroupPlan["reusedManualMembers"] = [];
  const sortedMembers = [...input.members].sort((first, second) =>
    compareText(keyOf(first), keyOf(second)),
  );
  const mergeMembersByFeature = new Map<string, FeatureMember[]>();
  const addMergeMember = (member: FeatureMember) => {
    mergeMembersByFeature.set(member.featureId, [
      ...(mergeMembersByFeature.get(member.featureId) ?? []),
      member,
    ]);
  };
  for (const member of sortedMembers) {
    if (!repositories.has(member.repositoryId)) {
      addMergeMember(member);
      continue;
    }
    const key = keyOf(member);
    const branch = branches.get(key);
    const ref = { repositoryId: member.repositoryId, branchName: member.branchName };
    if (branch !== undefined && isReusedName(member, branch)) {
      if (member.source === "auto") {
        removals.push(ref);
        continue;
      }
      reusedManualMembers.push({ ...ref, featureId: member.featureId });
    }
    members.set(key, member);
    addMergeMember(member);
    membersByFeature.set(member.featureId, [
      ...(membersByFeature.get(member.featureId) ?? []),
      member,
    ]);
  }
  // A reused name's member is gone from `members`, so a newer branch of that name isn't a copy.
  const trackerCopies = new Set(
    input.trackerCopies.map(keyOf).filter((key) => members.get(key)?.role === "env-copy"),
  );
  const isTrackerCopy = (ref: BranchRef): boolean => trackerCopies.has(keyOf(ref));
  const findings = new Map<string, EvidenceFinding[]>();
  for (const found of [...input.findings].sort(byFindingOrder)) {
    const key = keyOf(found.branch);
    if (
      COPY_SILENT_KINDS.has(found.kind) &&
      (isTrackerCopy(found.branch) ||
        (found.target.type === "branch" && isTrackerCopy(found.target)))
    ) {
      continue;
    }
    findings.set(key, [...(findings.get(key) ?? []), found]);
  }
  const state: GroupState = {
    repositories,
    branches,
    branchNames: new Set([...branches.values()].map(({ name }) => name)),
    features,
    members,
    membersByFeature,
    mergeMembersByFeature,
    unlinks: new Set(input.unlinks.map((unlink) => `${keyOf(unlink)}\u0000${unlink.featureId}`)),
    // An unlink older than the branch's first sighting was of an earlier branch of that name.
    unlinkedBranches: new Set(
      input.unlinks
        .filter((unlink) => {
          const created = timeOf(unlink.createdAt);
          const seen = timeOf(branches.get(keyOf(unlink))?.firstSeenAt ?? "");
          return created === undefined || seen === undefined || created >= seen;
        })
        .map(keyOf),
    ),
    findings,
    pullRequests: [...input.pullRequests].sort(
      (first, second) =>
        compareText(first.repositoryId, second.repositoryId) || first.number - second.number,
    ),
    settings: input.settings,
  };
  return { state, removals, reusedManualMembers };
};

const linkRank = (found: EvidenceFinding): number => {
  const rank = LINK_PRIORITY.indexOf(found.kind);
  return rank === -1 ? LINK_PRIORITY.length : rank;
};

interface Linkable {
  finding: EvidenceFinding;
  /** The feature it points into now, or the unplaced target branch. */
  group: string;
  edge: Edge;
}

/**
 * Each branch's one strong link, if any. Strong findings into a feature the branch was unlinked
 * from are dropped; into an archived feature or an unplaced deleted branch they become
 * suggestions. Findings pointing into different features: a PR base into one feature wins over
 * copy evidence; otherwise none links and all become suggestions.
 */
const chooseEdges = (state: GroupState) => {
  const edges = new Map<string, Edge>();
  const unlinkedSuggestions: EvidenceFinding[] = [];
  for (const [key, found] of state.findings) {
    const member = state.members.get(key);
    if (!isActive(state, key) || member?.source === "manual") {
      continue;
    }
    const linkable: Linkable[] = [];
    for (const candidate of found) {
      if (candidate.confidence !== "strong") {
        unlinkedSuggestions.push(candidate);
        continue;
      }
      const { target } = candidate;
      const targetKey = target.type === "branch" ? keyOf(target) : undefined;
      if (targetKey === key || (targetKey !== undefined && !state.branches.has(targetKey))) {
        continue;
      }
      const featureId =
        target.type === "feature"
          ? target.featureId
          : state.members.get(targetKey ?? "")?.featureId;
      const edge: Edge =
        targetKey === undefined
          ? { finding: candidate, to: { type: "feature", featureId: featureId ?? "" } }
          : { finding: candidate, to: { type: "branch", key: targetKey } };
      if (featureId === undefined) {
        if (targetKey === undefined || !isActive(state, targetKey)) {
          unlinkedSuggestions.push(candidate);
        } else {
          linkable.push({ finding: candidate, group: `branch\u0000${targetKey}`, edge });
        }
        continue;
      }
      const feature = state.features.get(featureId);
      if (feature === undefined || isUnlinked(state, key, featureId)) {
        continue;
      }
      if (feature.state === "archived" && member?.featureId !== featureId) {
        unlinkedSuggestions.push(candidate);
        continue;
      }
      linkable.push({ finding: candidate, group: `feature\u0000${featureId}`, edge });
    }
    const groups = new Set(linkable.map(({ group: name }) => name));
    const baseGroups = new Set(
      linkable.filter(({ finding: f }) => f.kind === "pr-base").map(({ group: name }) => name),
    );
    const winningGroup =
      groups.size === 1 ? [...groups][0] : baseGroups.size === 1 ? [...baseGroups][0] : undefined;
    const winner = linkable
      .filter(({ group: name }) => name === winningGroup)
      .sort((first, second) => linkRank(first.finding) - linkRank(second.finding))[0];
    if (winner !== undefined) {
      edges.set(key, winner.edge);
    }
    for (const loser of linkable) {
      if (loser.group !== winningGroup) {
        unlinkedSuggestions.push(loser.finding);
      }
    }
  }
  return { edges, unlinkedSuggestions };
};

type CycleRank = [number, number, number, number, string];

/**
 * Which node of a cycle stays put: one already in a feature (the oldest), else one unlinked by
 * hand (so the loop can't make it a new feature), else the first seen.
 */
const cycleRank = (state: GroupState, key: string): CycleRank => {
  const member = state.members.get(key);
  const seen = timeOf(state.branches.get(key)?.firstSeenAt ?? "") ?? 0;
  return [
    member === undefined ? 1 : 0,
    member ? featureNumber(member.featureId) : 0,
    member === undefined && state.unlinkedBranches.has(key) ? 0 : 1,
    seen,
    key,
  ];
};

const compareRanks = (first: CycleRank, second: CycleRank): number =>
  first[0] - second[0] ||
  first[1] - second[1] ||
  first[2] - second[2] ||
  first[3] - second[3] ||
  compareText(first[4], second[4]);

/** Branches whose link would close a loop (two PRs linking each other): they stay roots. */
const cycleRoots = (state: GroupState, edges: ReadonlyMap<string, Edge>): Set<string> => {
  const roots = new Set<string>();
  const done = new Set<string>();
  for (const start of [...edges.keys()].sort(compareText)) {
    const path: string[] = [];
    const onPath = new Map<string, number>();
    let current: string | undefined = start;
    while (current !== undefined && !done.has(current) && !onPath.has(current)) {
      onPath.set(current, path.length);
      path.push(current);
      const edge = edges.get(current);
      current = edge?.to.type === "branch" ? edge.to.key : undefined;
    }
    const loopStart = current === undefined ? undefined : onPath.get(current);
    if (loopStart !== undefined) {
      const [root] = path
        .slice(loopStart)
        .sort((first, second) => compareRanks(cycleRank(state, first), cycleRank(state, second)));
      if (root !== undefined) {
        roots.add(root);
      }
    }
    for (const key of path) {
      done.add(key);
    }
  }
  return roots;
};

interface Resolution {
  destination: ReadonlyMap<string, Destination>;
  /** Links between a branch and the root it follows. */
  depth: ReadonlyMap<string, number>;
}

/** Where each branch ends up by following links to a root; acyclic `edges` only. */
const resolve = (state: GroupState, edges: ReadonlyMap<string, Edge>): Resolution => {
  const destination = new Map<string, Destination>();
  const depth = new Map<string, number>();
  const visit = (key: string): Destination => {
    const known = destination.get(key);
    if (known !== undefined) {
      return known;
    }
    const edge = edges.get(key);
    const member = state.members.get(key);
    let result: Destination;
    let level = 0;
    if (edge === undefined) {
      result = member
        ? existing(member.featureId)
        : isActive(state, key)
          ? { type: "new", key }
          : NOWHERE;
    } else if (edge.to.type === "feature") {
      result = existing(edge.to.featureId);
      level = 1;
    } else {
      result = visit(edge.to.key);
      level = (depth.get(edge.to.key) ?? 0) + 1;
    }
    destination.set(key, result);
    depth.set(key, level);
    return result;
  };
  for (const key of state.branches.keys()) {
    visit(key);
  }
  return { destination, depth };
};

/**
 * A new feature's root joins the oldest feature of an automatic main branch that follows it, rather
 * than making a feature only to merge it away. None that fits: those followers' links are refused.
 */
const adopt = (
  state: GroupState,
  edges: ReadonlyMap<string, Edge>,
  { destination }: Resolution,
) => {
  const groups = new Map<string, string[]>();
  for (const [key, where] of destination) {
    if (where.type === "new") {
      groups.set(where.key, [...(groups.get(where.key) ?? []), key]);
    }
  }
  const adopted = new Map<string, string>();
  const refused: string[] = [];
  for (const [root, keys] of groups) {
    const mains = keys.filter((key) => {
      const member = state.members.get(key);
      return edges.has(key) && member?.source === "auto" && member.role === "main";
    });
    const candidates = [
      ...new Set(mains.map((key) => state.members.get(key)?.featureId ?? "")),
    ].sort(compareFeatureIds);
    if (candidates.length === 0) {
      continue;
    }
    const chosen = candidates.find(
      (featureId) =>
        state.features.get(featureId)?.state !== "archived" &&
        keys.every(
          (key) =>
            state.members.get(key)?.featureId === featureId || !isUnlinked(state, key, featureId),
        ),
    );
    if (chosen === undefined) {
      refused.push(...mains);
    } else {
      adopted.set(root, chosen);
    }
  }
  return { adopted, refused };
};

/** The first link, nearest a root first, whose result breaks a rule; undefined when none does. */
const firstViolation = (
  state: GroupState,
  edges: ReadonlyMap<string, Edge>,
  destinationOf: (key: string) => Destination,
  depth: ReadonlyMap<string, number>,
): string | undefined => {
  const ordered = [...edges.keys()].sort(
    (first, second) =>
      (depth.get(first) ?? 0) - (depth.get(second) ?? 0) || compareText(first, second),
  );
  return ordered.find((key) => {
    const where = destinationOf(key);
    const member = state.members.get(key);
    const automaticMain = member?.source === "auto" && member.role === "main";
    if (where.type === "none") {
      return true;
    }
    // Kept: the follower waits, unassigned, until the user places the branch it follows.
    if (where.type === "unassigned") {
      return false;
    }
    if (where.type === "new") {
      return automaticMain;
    }
    const target = state.features.get(where.featureId);
    return (
      target === undefined ||
      isUnlinked(state, key, where.featureId) ||
      (target.state === "archived" && member?.featureId !== where.featureId) ||
      (automaticMain &&
        member.featureId !== where.featureId &&
        !mergeAllowed(state, member.featureId, where.featureId))
    );
  });
};

/**
 * Links until every one keeps the rules (unlinks, archived features, merge conditions): each round
 * refuses the link nearest a root that breaks one, so its followers then go where it stays.
 */
const settle = (state: GroupState, edges: ReadonlyMap<string, Edge>) => {
  const refused = new Set<string>();
  for (;;) {
    const live = new Map([...edges].filter(([key]) => !refused.has(key)));
    for (const root of cycleRoots(state, live)) {
      live.delete(root);
    }
    const resolution = resolve(state, live);
    const adoption = adopt(state, live, resolution);
    if (adoption.refused.length > 0) {
      for (const key of adoption.refused) {
        refused.add(key);
      }
      continue;
    }
    // A new root unlinked by hand that no feature adopts stays unassigned, with its followers.
    const destinationOf = (key: string): Destination => {
      const where = resolution.destination.get(key) ?? NOWHERE;
      if (where.type !== "new") {
        return where;
      }
      const adopter = adoption.adopted.get(where.key);
      return adopter !== undefined
        ? existing(adopter)
        : state.unlinkedBranches.has(where.key)
          ? UNASSIGNED
          : where;
    };
    const violation = firstViolation(state, live, destinationOf, resolution.depth);
    if (violation === undefined) {
      return { live, refused, destinationOf };
    }
    refused.add(violation);
  }
};

const placementFields = (found: EvidenceFinding): PlacementFields => {
  const { role } = found;
  const branchName = found.branch.branchName;
  if (role === "stack" && found.parentBranch !== null && found.parentBranch !== branchName) {
    return { role, forEnvironment: null, sourceBranch: null, parentBranch: found.parentBranch };
  }
  if (role === "env-copy") {
    return {
      role,
      forEnvironment: found.forEnvironment,
      sourceBranch: found.sourceBranch === branchName ? null : found.sourceBranch,
      parentBranch: null,
    };
  }
  return { role: "main", forEnvironment: null, sourceBranch: null, parentBranch: null };
};

const samePlacement = (member: FeatureMember, fields: PlacementFields): boolean =>
  member.role === fields.role &&
  member.forEnvironment === fields.forEnvironment &&
  member.sourceBranch === fields.sourceBranch &&
  member.parentBranch === fields.parentBranch;

const evidenceOf = (found: EvidenceFinding): PlannedEvidence => ({
  kind: found.kind,
  confidence: found.confidence,
  detail: found.detail,
});

/** The branch's own PRs: from this repo, not a fork, and open or holding its head (as evidence.ts). */
const ownPullRequests = (state: GroupState, branch: EvidenceBranch): PullRequest[] => {
  const repository = state.repositories.get(branch.repositoryId);
  if (repository === undefined) {
    return [];
  }
  const fullName = `${repository.owner}/${repository.name}`.toLowerCase();
  const shas = new Set((branch.commits ?? []).map(({ sha }) => sha));
  return state.pullRequests.filter(
    (pull) =>
      pull.repositoryId === branch.repositoryId &&
      pull.headRef === branch.name &&
      pull.headRepositoryFullName?.toLowerCase() === fullName &&
      (pull.state === "open" || pull.headSha === branch.headSha || shas.has(pull.headSha)),
  );
};

/** Title from its PR (open first, then the newest) or its name; kind guessed (docs/04 §3a). */
const describeBranch = (state: GroupState, branch: EvidenceBranch) => {
  const [pull] = ownPullRequests(state, branch).sort(
    (first, second) =>
      Number(second.state === "open") - Number(first.state === "open") ||
      compareText(second.createdAt, first.createdAt) ||
      second.number - first.number,
  );
  const repository = state.repositories.get(branch.repositoryId);
  const guess = guessKind(
    {
      branchName: branch.name,
      labels: pull?.labels ?? [],
      pullRequestBase: pull?.baseRef ?? null,
      forkedFrom: branch.forkedFrom,
      commitCount:
        branch.commits === null
          ? null
          : branch.commits.filter(({ origin }) => origin === "commit").length,
      // Environments come in promotion order, so the last is production.
      productionBranch: repository?.environments.at(-1)?.branch ?? null,
    },
    state.settings,
  );
  const titled = pull !== undefined && pull.title.trim() !== "";
  return {
    title: titled ? pull.title : branch.name,
    titleFromPullRequest: titled,
    kind: guess.kind,
    kindGuessed: guess.guessed,
  };
};

/**
 * The newest titled PR opened from the branch's name in its own repo, closed or moved past. Only
 * since the branch was first seen: an older one belongs to an earlier branch of that name.
 */
const lastPullRequestTitle = (state: GroupState, branch: EvidenceBranch): string | undefined => {
  const repository = state.repositories.get(branch.repositoryId);
  const fullName =
    repository === undefined ? undefined : `${repository.owner}/${repository.name}`.toLowerCase();
  const seen = timeOf(branch.firstSeenAt);
  const [pull] = state.pullRequests
    .filter((candidate) => {
      const created = timeOf(candidate.createdAt);
      return (
        candidate.repositoryId === branch.repositoryId &&
        candidate.headRef === branch.name &&
        candidate.headRepositoryFullName?.toLowerCase() === fullName &&
        candidate.title.trim() !== "" &&
        (seen === undefined || created === undefined || created >= seen)
      );
    })
    .sort(
      (first, second) =>
        compareText(second.createdAt, first.createdAt) || second.number - first.number,
    );
  return pull?.title;
};

/**
 * One title rule for creating and refreshing, so a second run changes nothing: the branch's own PR,
 * else the last PR of its name, else the current title unless that is a bare branch name.
 */
const automaticTitle = (
  state: GroupState,
  branch: EvidenceBranch,
  described: { title: string; titleFromPullRequest: boolean },
  current?: string,
): string => {
  if (described.titleFromPullRequest) {
    return described.title;
  }
  const last = lastPullRequestTitle(state, branch);
  if (last !== undefined) {
    return last;
  }
  return current === undefined || state.branchNames.has(current) ? described.title : current;
};

const newFeaturePlan = (state: GroupState, branch: EvidenceBranch): NewFeaturePlan => {
  const described = describeBranch(state, branch);
  const { kind, kindGuessed } = described;
  return {
    key: keyOfBranch(branch),
    main: { repositoryId: branch.repositoryId, branchName: branch.name },
    title: automaticTitle(state, branch, described),
    kind,
    kindGuessed,
    originBase: branch.forkedFrom,
  };
};

/** Feature ids after this plan's merges, each mapped to its survivor. */
const survivorsOf = (merges: readonly MergePlan[]) => {
  const mergedInto = new Map<string, string>();
  const survivorOf = (id: string): string => {
    let current = id;
    for (let next = mergedInto.get(current); next !== undefined; next = mergedInto.get(current)) {
      current = next;
    }
    return current;
  };
  for (const merge of merges) {
    const [survivor, merged] = [survivorOf(merge.survivorId), survivorOf(merge.mergedId)].sort(
      compareFeatureIds,
    );
    if (survivor !== undefined && merged !== undefined && survivor !== merged) {
      mergedInto.set(merged, survivor);
    }
  }
  return survivorOf;
};

const suggestionPlan = (found: EvidenceFinding): SuggestionPlan => ({
  ...found.branch,
  target: found.target,
  kind: found.kind,
  confidence: found.confidence,
  ...placementFields(found),
  detail: found.detail,
});

interface SuggestionContext {
  state: GroupState;
  destinationOf: (key: string) => Destination;
  survivorOf: (id: string) => string;
  decided: ReadonlySet<string>;
}

const destinationText = (where: Destination, survivorOf: (id: string) => string): string =>
  where.type === "existing"
    ? `feature\u0000${survivorOf(where.featureId)}`
    : where.type === "new"
      ? `new\u0000${where.key}`
      : where.type;

/** Worth asking: accepting would move the branch somewhere, wouldn't undo an unlink, wasn't decided. */
const worthSuggesting = (context: SuggestionContext, found: EvidenceFinding): boolean => {
  const { state, destinationOf, survivorOf, decided } = context;
  const key = keyOf(found.branch);
  const { target } = found;
  if (!isActive(state, key) || state.members.get(key)?.source === "manual") {
    return false;
  }
  if (
    target.type === "branch"
      ? !state.branches.has(keyOf(target))
      : !state.features.has(target.featureId)
  ) {
    return false;
  }
  const theirs =
    target.type === "feature" ? existing(target.featureId) : destinationOf(keyOf(target));
  // A target in no feature, staying in none (deleted or left unassigned), has nothing to accept into.
  if (
    theirs.type === "none" ||
    theirs.type === "unassigned" ||
    destinationText(theirs, survivorOf) === destinationText(destinationOf(key), survivorOf)
  ) {
    return false;
  }
  if (
    theirs.type === "existing" &&
    (isUnlinked(state, key, theirs.featureId) ||
      isUnlinked(state, key, survivorOf(theirs.featureId)))
  ) {
    return false;
  }
  const reverse =
    SYMMETRIC_KINDS.has(found.kind) && target.type === "branch"
      ? suggestionIdentity(target, { type: "branch", ...found.branch }, found.kind)
      : undefined;
  return (
    !decided.has(suggestionIdentity(found.branch, target, found.kind)) &&
    (reverse === undefined || !decided.has(reverse))
  );
};

// The newer branch of a symmetric pair asks about the older one.
const isNewerSource = (state: GroupState, found: EvidenceFinding): boolean => {
  const { target } = found;
  if (target.type !== "branch") {
    return true;
  }
  const mine = state.branches.get(keyOf(found.branch));
  const theirs = state.branches.get(keyOf(target));
  const mineSeen = timeOf(mine?.firstSeenAt ?? "") ?? 0;
  const theirSeen = timeOf(theirs?.firstSeenAt ?? "") ?? 0;
  return mineSeen !== theirSeen ? mineSeen > theirSeen : keyOf(found.branch) > keyOf(target);
};

const chooseSuggestions = (
  context: SuggestionContext,
  candidates: readonly EvidenceFinding[],
): SuggestionPlan[] => {
  const byIdentity = new Map<string, EvidenceFinding>();
  const worth = [...candidates]
    .filter((found) => worthSuggesting(context, found))
    .sort(
      (first, second) =>
        CONFIDENCE_RANK[first.confidence] - CONFIDENCE_RANK[second.confidence] ||
        byFindingOrder(first, second),
    );
  const pairs = new Map<string, EvidenceFinding[]>();
  for (const found of worth) {
    const identity = suggestionIdentity(found.branch, found.target, found.kind);
    if (byIdentity.has(identity)) {
      continue;
    }
    byIdentity.set(identity, found);
    if (SYMMETRIC_KINDS.has(found.kind) && found.target.type === "branch") {
      const pair = `${found.kind}\u0000${[keyOf(found.branch), keyOf(found.target)].sort(compareText).join("\u0000")}`;
      pairs.set(pair, [...(pairs.get(pair) ?? []), found]);
    }
  }
  for (const sides of pairs.values()) {
    if (sides.length > 1) {
      for (const side of sides.filter((found) => !isNewerSource(context.state, found))) {
        byIdentity.delete(suggestionIdentity(side.branch, side.target, side.kind));
      }
    }
  }
  return [...byIdentity.values()].sort(byFindingOrder).map(suggestionPlan);
};

interface PostMember {
  feature: string;
  role: MemberRole;
  linkedAt: number;
}

/**
 * Title and kind of each automatic feature from its main member as the plan leaves it (the
 * earliest linked `main`). A kind is only re-guessed when the branch's change set could be read.
 */
const refreshFeatures = (
  state: GroupState,
  placements: readonly PlacementPlan[],
  survivorOf: (id: string) => string,
): FeatureRefreshPlan[] => {
  const after = new Map<string, PostMember>();
  for (const [key, member] of state.members) {
    after.set(key, {
      feature: survivorOf(member.featureId),
      role: member.role,
      linkedAt: timeOf(member.linkedAt) ?? 0,
    });
  }
  for (const placement of placements) {
    const key = keyOf(placement);
    const feature =
      placement.feature.type === "existing"
        ? survivorOf(placement.feature.featureId)
        : `new\u0000${placement.feature.key}`;
    const current = after.get(key);
    after.set(key, {
      feature,
      role: placement.role,
      linkedAt: current?.feature === feature ? current.linkedAt : Number.POSITIVE_INFINITY,
    });
  }
  const refreshes: FeatureRefreshPlan[] = [];
  for (const feature of state.features.values()) {
    if (survivorOf(feature.id) !== feature.id || (feature.titleManual && feature.kindManual)) {
      continue;
    }
    const mains = [...after]
      .filter(([, placed]) => placed.feature === feature.id && placed.role === "main")
      .sort(([firstKey, first], [secondKey, second]) =>
        first.linkedAt !== second.linkedAt
          ? first.linkedAt - second.linkedAt
          : compareText(firstKey, secondKey),
      );
    const earliest = mains[0]?.[1].linkedAt;
    // Mains linked in the same run (two repos' halves) tie: keep the one the title came from.
    const tied = mains.flatMap(([key, placed]) => {
      const branch = placed.linkedAt === earliest ? state.branches.get(key) : undefined;
      return branch === undefined ? [] : [{ branch, described: describeBranch(state, branch) }];
    });
    const chosen =
      tied.find(({ described: candidate }) => candidate.title === feature.title) ?? tied[0];
    if (chosen === undefined) {
      continue;
    }
    const { branch: main, described } = chosen;
    const refresh: FeatureRefreshPlan = { featureId: feature.id };
    // A closed PR or a moved head keeps the last PR's title; only a bare name gives way to a name.
    const title = automaticTitle(state, main, described, feature.title);
    if (!feature.titleManual && title !== feature.title) {
      refresh.title = title;
    }
    if (
      !feature.kindManual &&
      main.commits !== null &&
      (described.kind !== feature.kind || described.kindGuessed !== feature.kindGuessed)
    ) {
      refresh.kind = described.kind;
      refresh.kindGuessed = described.kindGuessed;
    }
    if (Object.keys(refresh).length > 1) {
      refreshes.push(refresh);
    }
  }
  return refreshes;
};

/**
 * The grouping decision. Manual members never move; a branch never goes into a feature it was
 * unlinked from; a decided suggestion is never raised again. Strong findings link, others suggest.
 * An automatic member stays put without strong evidence elsewhere. An unplaced branch unlinked by
 * hand never becomes a new feature. The same input in any order gives the same plan.
 */
export const group = (input: GroupInput): GroupPlan => {
  const { state, removals, reusedManualMembers } = buildState(input);
  const { edges, unlinkedSuggestions } = chooseEdges(state);
  const { live, refused, destinationOf } = settle(state, edges);

  const newFeatures: NewFeaturePlan[] = [];
  const placements: PlacementPlan[] = [];
  const merges = new Map<string, MergePlan>();
  for (const [key, branch] of state.branches) {
    const member = state.members.get(key);
    const edge = live.get(key);
    const where = destinationOf(key);
    const ref = { repositoryId: branch.repositoryId, branchName: branch.name };
    if (edge === undefined) {
      if (member === undefined && where.type === "new" && where.key === key) {
        newFeatures.push(newFeaturePlan(state, branch));
      } else if (member === undefined && where.type === "existing") {
        placements.push({
          ...ref,
          feature: where,
          role: "main",
          forEnvironment: null,
          sourceBranch: null,
          parentBranch: null,
          evidence: null,
          mergedFrom: null,
        });
      }
      continue;
    }
    if (where.type === "none" || where.type === "unassigned") {
      continue;
    }
    const fields = placementFields(edge.finding);
    const placement = { ...ref, feature: where, ...fields, evidence: evidenceOf(edge.finding) };
    if (member === undefined) {
      placements.push({ ...placement, mergedFrom: null });
    } else if (where.type === "existing" && member.featureId === where.featureId) {
      // A finding that says nothing about the role leaves the member's role alone.
      if (edge.finding.role !== null && !samePlacement(member, fields)) {
        placements.push({ ...placement, mergedFrom: null });
      }
    } else if (member.role === "main" && where.type === "existing") {
      const [survivorId, mergedId] = [member.featureId, where.featureId].sort(compareFeatureIds);
      if (survivorId !== undefined && mergedId !== undefined) {
        merges.set(`${survivorId}\u0000${mergedId}`, { survivorId, mergedId, branch: ref });
      }
      placements.push({ ...placement, mergedFrom: member.featureId });
    } else {
      placements.push({ ...placement, mergedFrom: null });
    }
  }

  const mergeList = [...merges.values()];
  const survivorOf = survivorsOf(mergeList);
  const decided = new Set(
    input.suggestions
      .filter((suggestion) => suggestion.state !== "open")
      .map((suggestion) => suggestionIdentity(suggestion, suggestion.target, suggestion.kind)),
  );
  const refusedFindings = [...refused].flatMap((key) => {
    const edge = edges.get(key);
    return edge === undefined ? [] : [edge.finding];
  });
  const suggestions = chooseSuggestions({ state, destinationOf, survivorOf, decided }, [
    ...unlinkedSuggestions,
    ...refusedFindings,
  ]);
  const kept = new Set(
    suggestions.map((planned) => suggestionIdentity(planned, planned.target, planned.kind)),
  );
  const unread = new Set(input.unreadBranches.map(keyOf));
  // An untracked branch reads as deleted too: undefined isn't null.
  const isDeleted = (key: string): boolean => state.branches.get(key)?.deletedAt !== null;
  // Reasons a read failure can't explain: these withdraw even when a branch went unread.
  const isMoot = (suggestion: GroupingSuggestion): boolean => {
    const key = keyOf(suggestion);
    const { target } = suggestion;
    return (
      isDeleted(key) ||
      state.members.get(key)?.source === "manual" ||
      (target.type === "branch" && isDeleted(keyOf(target)) && !state.members.has(keyOf(target)))
    );
  };
  // The member a feature target's finding came from: its source branch, else any member.
  const targetMemberUnread = ({ target, repositoryId, sourceBranch }: GroupingSuggestion) =>
    target.type === "feature" &&
    (sourceBranch === null
      ? (state.membersByFeature.get(target.featureId) ?? []).some((member) =>
          unread.has(keyOf(member)),
        )
      : unread.has(branchKey(repositoryId, sourceBranch)));
  // A failed read can drop a finding for one run; withdrawing on that would make suggestions flap.
  const excusedByUnread = (suggestion: GroupingSuggestion): boolean =>
    !isMoot(suggestion) &&
    (unread.has(keyOf(suggestion)) ||
      (suggestion.target.type === "branch" && unread.has(keyOf(suggestion.target))) ||
      targetMemberUnread(suggestion));
  const withdrawals = input.suggestions
    .filter(
      (suggestion) =>
        suggestion.state === "open" &&
        state.repositories.has(suggestion.repositoryId) &&
        (suggestion.target.type === "feature" ||
          state.repositories.has(suggestion.target.repositoryId)) &&
        !excusedByUnread(suggestion) &&
        !kept.has(suggestionIdentity(suggestion, suggestion.target, suggestion.kind)),
    )
    .map(({ id }) => id)
    .sort((first, second) => first - second);

  return {
    removals,
    reusedManualMembers,
    newFeatures,
    merges: mergeList,
    placements,
    refreshes: refreshFeatures(state, placements, survivorOf),
    suggestions,
    withdrawals,
  };
};
