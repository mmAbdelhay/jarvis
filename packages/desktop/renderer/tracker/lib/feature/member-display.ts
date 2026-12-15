// PT lib/feature/member-display.ts, the part P3 T1 needs (`describeRole`, used by
// attention-display); the rest comes with the feature screen (T3). The words moved to MESSAGES
// (trackerFeatureUi).
import type { FeatureMember } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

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
