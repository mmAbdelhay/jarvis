// PT lib/approvals/approval-display.ts. The plan readings (send and stack summaries, notes by
// role, guards, expiry, finished runs) are PT's as they were; the words moved to MESSAGES
// (trackerApprovalsUi), so every function that returns text takes the language last. PT's label
// tables (ACTION_STATE_LABELS, PLAN_STATE_LABELS, STEP_KIND_LABELS, REFUSAL_LABELS,
// SEND_ROUTE_LABELS, STACK_ACTION_LABELS, DECISION_FAILURE_TITLES) live in MESSAGES behind one
// function each. The kind names are Settings' (trackerSettingsUi.overrideKindName), and PT's
// override lists (OVERRIDABLE_ACTION_KINDS, USER_ONLY_ACTION_KINDS) and their hints and mode labels
// already live in Settings (settings-tracker-model.ts), which T4 ported.
import type {
  Action,
  ActionNoteRole,
  ActionPlan,
  ActionPlanState,
  ActionRequester,
  ActionState,
  ActionStep,
  ActionStepKind,
  ActivityEntry,
  ForcePushGuardResult,
  ForcePushRefusal,
  Repository,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

export {
  OVERRIDABLE_ACTION_KINDS,
  USER_ONLY_ACTION_KINDS,
} from "../../../settings-tracker-model.js";

type Language = "ar" | "en";

const A = (language: Language) => MESSAGES.trackerApprovalsUi(language);

/** Kinds shown by name, the raw kind for one this version does not know. */
export const describeKind = (kind: string, language: Language): string =>
  MESSAGES.trackerSettingsUi(language).overrideKindName(kind);

export const actionStateLabel = (state: ActionState, language: Language): string =>
  A(language).actionStateLabel(state);

export const planStateLabel = (state: ActionPlanState, language: Language): string =>
  A(language).planStateLabel(state);

export const stepKindLabel = (kind: ActionStepKind, language: Language): string =>
  A(language).stepLabel(kind);

export const refusalLabel = (refusal: ForcePushRefusal, language: Language): string =>
  A(language).refusalLabel(refusal);

export const describeRequester = (requester: ActionRequester, language: Language): string => {
  const T = A(language);
  if (requester.type === "user") {
    return T.requesterYou;
  }
  return requester.name === undefined ? T.requesterAgent : T.requesterNamed(requester.name);
};

/** "3 waiting" for the top bar; nothing when none wait. */
export const describeWaitingCount = (count: number, language: Language): string | null =>
  count > 0 ? A(language).waitingCount(count) : null;

/** The badge's name for screen readers: "3 approval requests waiting". */
export const describeWaitingLabel = (count: number, language: Language): string =>
  A(language).waitingLabel(count);

/** A same-state entry is a change inside the state, e.g. one conflicted part aborted, others open. */
export const describeTransition = (entry: ActivityEntry, language: Language): string => {
  const T = A(language);
  if (entry.fromState === null) {
    return T.transitionCreated(T.actionStateLabel(entry.toState));
  }
  return entry.fromState === entry.toState
    ? T.transitionStill(T.actionStateLabel(entry.toState))
    : T.transitionChange(T.actionStateLabel(entry.fromState), T.actionStateLabel(entry.toState));
};

/** "asked by agent claude-code, approved by you". */
export const describeActors = (entry: ActivityEntry, language: Language): string => {
  const T = A(language);
  const asked = T.askedBy(describeRequester(entry.requestedBy, language));
  if (entry.approvedBy === null) {
    return asked;
  }
  return T.approvedBy(asked, entry.approvedBy === "self");
};

export const shortSha = (sha: string | null, language: Language): string =>
  sha === null ? A(language).noSha : sha.slice(0, 7);

export const repositoryLabel = (
  repositories: ReadonlyMap<string, Repository>,
  repositoryId: string | undefined,
  language: Language,
): string => {
  if (repositoryId === undefined) {
    return A(language).allRepos;
  }
  return repositories.get(repositoryId)?.label ?? repositoryId;
};

/** Every repo a plan touches, target first, each once. */
export const planRepositoryIds = (plan: ActionPlan): string[] => {
  const ids = [
    plan.target.repositoryId,
    ...plan.steps.map((step) => step.repositoryId),
    ...plan.accounts.map((account) => account.repositoryId),
  ].filter((id): id is string => id !== undefined);
  return [...new Set(ids)];
};

export const teammateGuards = (plan: ActionPlan): ForcePushGuardResult[] =>
  plan.guard.filter((result) => result.verdict === "teammate-branch");

export const refusedGuards = (plan: ActionPlan): ForcePushGuardResult[] =>
  plan.guard.filter((result) => result.verdict === "refused");

/** "backend feature/shared (by sam@example.com, sam-dev)", one per teammate branch. */
export const describeTeammateBranches = (
  guards: readonly ForcePushGuardResult[],
  repositories: ReadonlyMap<string, Repository>,
  language: Language,
): string[] =>
  guards.map((result) =>
    A(language).teammateBranch(
      repositoryLabel(repositories, result.repositoryId, language),
      result.branch,
      result.teammateAuthors,
    ),
  );

/** Expired by core, or past its time even if core hasn't marked it yet. */
export const isPlanExpired = (plan: ActionPlan, now: number): boolean =>
  plan.state === "expired" || Date.parse(plan.expiresAt) <= now;

export interface ActionResultText {
  title: string;
  detail: string | null;
}

/** What the plan dialog says after Confirm, for the action's current state. */
export const describeActionResult = (action: Action, language: Language): ActionResultText => {
  const T = A(language);
  switch (action.state) {
    case "awaiting-approval": {
      return {
        title: action.needsGuardOverride ? T.resultWaitingOverride : T.resultWaitingApproval,
        detail: action.needsGuardOverride ? T.resultOverrideInApprovals : T.resultWaitsInApprovals,
      };
    }
    case "approved":
    case "running": {
      return { title: T.resultRunning, detail: null };
    }
    case "succeeded": {
      return { title: T.resultDone, detail: action.outcome?.summary ?? null };
    }
    case "failed": {
      // A failed send's error repeats its summary and the failed lines, which the details list.
      return { title: T.resultFailed, detail: action.outcome?.summary ?? action.error };
    }
    // The conflict panel beside it shows the files, the kept worktree, Continue and Abort.
    case "conflict": {
      return { title: T.resultConflict, detail: action.outcome?.summary ?? action.error };
    }
    case "aborted": {
      return { title: T.resultAborted, detail: action.outcome?.summary ?? null };
    }
    case "continued": {
      return { title: T.resultContinued, detail: action.outcome?.summary ?? null };
    }
    case "rejected": {
      return { title: T.resultRejected, detail: action.error };
    }
    case "expired": {
      return { title: T.resultExpired, detail: action.error };
    }
  }
};

export type ApprovalDecision = "approve" | "override" | "reject";

/** PT DECISION_FAILURE_TITLES. */
export const decisionFailureTitle = (decision: ApprovalDecision, language: Language): string =>
  A(language).decisionFailed(decision);

/** "it is an environment branch; it is protected on GitHub". */
export const describeRefusals = (result: ForcePushGuardResult, language: Language): string =>
  result.refusals
    .map((refusal) => refusalLabel(refusal, language))
    .join(A(language).refusalSeparator);

/**
 * "F-0012 → dev" for a plan that names a feature and an environment, "F-0012: feat-b" for one on a
 * feature's branch (a rebase), "continues <action id>" for a continue; null otherwise.
 */
export const describePlanTarget = (
  plan: Pick<ActionPlan, "target">,
  language: Language,
): string | null => {
  const T = A(language);
  const { featureId, environment, actionId, branch } = plan.target;
  if (featureId === undefined) {
    return actionId === undefined ? null : T.targetContinues(actionId);
  }
  if (environment !== undefined) {
    return T.targetEnvironment(featureId, environment);
  }
  return branch === undefined ? featureId : T.targetBranch(featureId, branch);
};

// By the note's role core sets, never its words; a plan stored without roles shows plain notes.
const hasRole = (step: ActionStep, role: ActionNoteRole): boolean =>
  step.kind === "note" && step.note === role;

/** A repo the send leaves out, with why. */
export const isNotSentStep = (step: ActionStep): boolean => hasRole(step, "not-sent");

/** Unrelated commits a PR would bring, or merge resolutions a copy can't carry. */
export const isWarningStep = (step: ActionStep): boolean => hasRole(step, "warning");

export type SendRoute = "direct-pr" | "copy";

/** PT SEND_ROUTE_LABELS. */
export const sendRouteLabel = (route: SendRoute, language: Language): string =>
  A(language).sendRoute(route);

export interface SendRepositoryPart {
  repositoryId: string;
  route: SendRoute;
  /** The PR's head: the copy branch, or the feature's own branch on a direct PR. */
  head: string | null;
  /** Why it goes by a copy branch, e.g. the trial merge's conflicting files. */
  reasons: string[];
  /** The cherry-pick step, which lists the commits to copy oldest first; null on a direct PR. */
  commits: string | null;
}

export interface SendPlanSummary {
  parts: SendRepositoryPart[];
  warnings: string[];
  notSent: string[];
}

/**
 * A send plan per repo, read from its steps alone (never `executorData`): the copy route is the
 * one that creates a branch. Null for any other kind.
 */
export const sendPlanSummary = (
  plan: Pick<ActionPlan, "kind" | "steps">,
): SendPlanSummary | null => {
  if (plan.kind !== "send-to-environment") {
    return null;
  }
  const byRepository = new Map<string, ActionStep[]>();
  for (const step of plan.steps) {
    if (step.repositoryId !== undefined && !isWarningStep(step)) {
      byRepository.set(step.repositoryId, [...(byRepository.get(step.repositoryId) ?? []), step]);
    }
  }
  const parts = [...byRepository].map(([repositoryId, steps]): SendRepositoryPart => {
    const copy = steps.find((step) => step.kind === "create-branch");
    return {
      repositoryId,
      route: copy === undefined ? "direct-pr" : "copy",
      head: (copy ?? steps.find((step) => step.kind === "open-pr"))?.branch ?? null,
      reasons: steps.filter((step) => hasRole(step, "reason")).map((step) => step.detail),
      commits: steps.find((step) => step.kind === "cherry-pick")?.detail ?? null,
    };
  });
  return {
    parts,
    ...planNotes(plan),
  };
};

/** A plan's warnings and "not sent" notes, by role, whatever its kind: they show apart. */
export const planNotes = (
  plan: Pick<ActionPlan, "steps">,
): Pick<SendPlanSummary, "warnings" | "notSent"> => ({
  warnings: plan.steps.filter(isWarningStep).map((step) => step.detail),
  notSent: plan.steps.filter(isNotSentStep).map((step) => step.detail),
});

/** The steps a plan lists; its warnings and "not sent" notes show apart, so not here. */
export const listedSteps = (plan: Pick<ActionPlan, "steps">): ActionStep[] =>
  plan.steps.filter((step) => !isWarningStep(step) && !isNotSentStep(step));

/** What a stack plan does in a repo: merge its next node, only retarget a PR, or rebase a node. */
export type StackPlanAction = "merge" | "retarget" | "rebase";

/** PT STACK_ACTION_LABELS. */
export const stackActionLabel = (action: StackPlanAction, language: Language): string =>
  A(language).stackAction(action);

export interface StackRepositoryPart {
  repositoryId: string;
  action: StackPlanAction;
  /** The stack node it acts on. */
  branch: string | null;
  /** Why: e.g. nodes skipped earlier in merge order, or what the parent did. */
  reasons: string[];
}

export interface StackPlanSummary {
  parts: StackRepositoryPart[];
  /** Nothing is merged by it: merge next is planned again once the retarget has run. */
  retargetOnly: boolean;
  /** The rewritten branches the force-push guard allows; refusals and teammates show apart. */
  allowedGuards: ForcePushGuardResult[];
}

const STACK_ACTION_STEPS: ReadonlyArray<[StackPlanAction, ActionStepKind]> = [
  ["merge", "merge-pr"],
  ["retarget", "retarget-pr"],
  ["rebase", "rebase"],
];

/**
 * A merge-next or rebase plan per repo, read from its steps' kinds and note roles alone (never
 * their words or `executorData`). Null for any other kind.
 */
export const stackPlanSummary = (
  plan: Pick<ActionPlan, "kind" | "steps" | "guard">,
): StackPlanSummary | null => {
  if (plan.kind !== "merge-stack-next" && plan.kind !== "rebase-stack-child") {
    return null;
  }
  const byRepository = new Map<string, ActionStep[]>();
  for (const step of plan.steps) {
    if (step.repositoryId !== undefined && !isWarningStep(step) && !isNotSentStep(step)) {
      byRepository.set(step.repositoryId, [...(byRepository.get(step.repositoryId) ?? []), step]);
    }
  }
  const parts = [...byRepository].flatMap(([repositoryId, steps]): StackRepositoryPart[] => {
    const found = STACK_ACTION_STEPS.find(([, kind]) => steps.some((step) => step.kind === kind));
    if (found === undefined) {
      return [];
    }
    const [action, kind] = found;
    return [
      {
        repositoryId,
        action,
        branch: steps.find((step) => step.kind === kind)?.branch ?? null,
        reasons: steps.filter((step) => hasRole(step, "reason")).map((step) => step.detail),
      },
    ];
  });
  return {
    parts,
    retargetOnly: parts.length > 0 && parts.every((part) => part.action === "retarget"),
    allowedGuards: plan.guard.filter(
      (result) => result.verdict === "allowed" && result.fastForward !== true,
    ),
  };
};

/**
 * The run reached its end, or stopped on a conflict: it may have pushed or opened PRs, even a
 * failed multi-repo send or one whose other parts ran beside a conflict.
 */
export const isRunFinished = (action: Pick<Action, "state">): boolean =>
  action.state === "succeeded" || action.state === "failed" || action.state === "conflict";

/** An activity entry's error, unless it only repeats the outcome's summary (a failed send's). */
export const activityError = (entry: Pick<ActivityEntry, "error" | "outcome">): string | null =>
  entry.error !== null && entry.outcome !== null && entry.error.startsWith(entry.outcome.summary)
    ? null
    : entry.error;
