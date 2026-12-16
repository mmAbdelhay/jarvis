// PT lib/matrix/status-display.ts. The severity order is PT's as it was; the words moved to
// MESSAGES (trackerStatusUi) so they are bilingual, and each table PT exported as a constant is
// now a function of the language with the same name in camel case (STATUS_LABELS → statusLabel).
import type {
  EnvironmentStatus,
  EnvironmentStatusUnknown,
  FeatureKind,
  FeatureState,
  PrOpenFlag,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** The docs/03 roll-up, worst first: how environment columns sort. */
export const STATUS_SEVERITY_ORDER: readonly EnvironmentStatus[] = [
  "unknown",
  "blocked-by-stack",
  "partial",
  "pr-open",
  "missing",
  "held",
  "in",
  "not-targeted",
];

/** 0 for the worst status. */
export const statusSeverity = (status: EnvironmentStatus): number =>
  STATUS_SEVERITY_ORDER.indexOf(status);

export const compareStatusSeverity = (left: EnvironmentStatus, right: EnvironmentStatus): number =>
  statusSeverity(left) - statusSeverity(right);

/** Words for each status, so colour is never the only signal. */
export const statusLabel = (status: EnvironmentStatus, language: Language): string =>
  MESSAGES.trackerStatusUi(language).statusLabel(status);

export const statusDescription = (status: EnvironmentStatus, language: Language): string =>
  MESSAGES.trackerStatusUi(language).statusDescription(status);

export const flagLabel = (flag: PrOpenFlag, language: Language): string =>
  MESSAGES.trackerStatusUi(language).flagLabel(flag);

export const flagDescription = (flag: PrOpenFlag, language: Language): string =>
  MESSAGES.trackerStatusUi(language).flagDescription(flag);

export const driftLabel = (language: Language): string =>
  MESSAGES.trackerStatusUi(language).driftLabel;

export const driftDescription = (language: Language): string =>
  MESSAGES.trackerStatusUi(language).driftDescription;

export const kindLabel = (kind: FeatureKind, language: Language): string =>
  MESSAGES.trackerStatusUi(language).kindLabel(kind);

export const stateLabel = (state: FeatureState, language: Language): string =>
  MESSAGES.trackerStatusUi(language).stateLabel(state);

/** Why a status reads `unknown`, in words. */
export const describeUnknown = (unknown: EnvironmentStatusUnknown, language: Language): string => {
  const T = MESSAGES.trackerStatusUi(language);
  switch (unknown.reason) {
    case "unreadable":
      return unknown.detail === undefined
        ? T.unreadable(unknown.branchName)
        : T.unreadableWithDetail(unknown.branchName, unknown.detail);
    case "no-commits":
      return T.noCommits(unknown.branchName);
    case "unknown-commits":
      return T.unknownCommits(unknown.branchName);
  }
};

/** "1 commit" or "3 commits". */
export const countCommits = (count: number, language: Language): string =>
  MESSAGES.trackerStatusUi(language).commits(count);
