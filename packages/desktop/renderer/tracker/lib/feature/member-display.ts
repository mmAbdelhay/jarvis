// PT lib/feature/member-display.ts. The words moved to MESSAGES (trackerFeatureUi):
// SOURCE_LABELS → sourceLabel, PULL_REQUEST_STATE_LABELS → pullRequestStateLabel.
import type {
  EvidenceSource,
  FeatureMember,
  LinkEvidence,
  PullRequest,
  PullRequestState,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

export interface RepositoryMembers<Member extends FeatureMember = FeatureMember> {
  repositoryId: string;
  members: Member[];
}

export const sourceLabel = (source: EvidenceSource, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).sourceLabel(source);

export const pullRequestStateLabel = (state: PullRequestState, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).pullRequestState(state);

/** A member's role, or the role a suggestion would give its branch. */
export const describeRole = (
  member: Pick<FeatureMember, "role" | "forEnvironment" | "sourceBranch" | "parentBranch">,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  switch (member.role) {
    case "main":
      return T.roleMain;
    case "env-copy":
      return T.roleCopy(member.forEnvironment, member.sourceBranch);
    case "stack":
      return T.roleStack(member.parentBranch);
  }
};

/** One group per repo in `repositoryIds` order, empty ones too; repos not listed come last. */
export const groupMembersByRepository = <Member extends FeatureMember>(
  members: readonly Member[],
  repositoryIds: readonly string[],
): Array<RepositoryMembers<Member>> => {
  const order = [...repositoryIds];
  for (const member of members) {
    if (!order.includes(member.repositoryId)) {
      order.push(member.repositoryId);
    }
  }
  return order.map((repositoryId) => ({
    repositoryId,
    members: members.filter((member) => member.repositoryId === repositoryId),
  }));
};

export const pullRequestsOf = (
  member: FeatureMember,
  pullRequests: readonly PullRequest[],
): PullRequest[] =>
  pullRequests.filter(
    (pullRequest) =>
      pullRequest.repositoryId === member.repositoryId && pullRequest.headRef === member.branchName,
  );

export const evidenceOf = (
  member: FeatureMember,
  evidence: readonly LinkEvidence[],
): LinkEvidence[] =>
  evidence.filter(
    (each) => each.repositoryId === member.repositoryId && each.branchName === member.branchName,
  );

/** What stands in an open PR's way, in words; a merged or closed PR has none. */
export const pullRequestFlags = (pullRequest: PullRequest, language: Language): string[] => {
  if (pullRequest.state !== "open") {
    return [];
  }
  const T = MESSAGES.trackerFeatureUi(language);
  const flags: string[] = [];
  if (pullRequest.draft) {
    flags.push(T.memberPrFlag("draft"));
  }
  if (pullRequest.mergeableState === "dirty") {
    flags.push(T.memberPrFlag("conflict"));
  }
  if (pullRequest.checksState === "failing") {
    flags.push(T.memberPrFlag("checks-failing"));
  } else if (pullRequest.checksState === "pending") {
    flags.push(T.memberPrFlag("checks-pending"));
  }
  if (pullRequest.reviewState === "changes-requested") {
    flags.push(T.memberPrFlag("changes-requested"));
  } else if (pullRequest.reviewState === "pending") {
    flags.push(T.memberPrFlag("review-pending"));
  }
  return flags;
};
