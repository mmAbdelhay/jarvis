// PT lib/cleanup/branch-deletion.ts (spec 021). The rules are PT's as they were; the words moved
// to MESSAGES (trackerCleanupUi), so every function that returns text takes the language last
// (BRANCH_OUTCOME_LABELS → branchOutcomeLabel). The renderer imports only types from the core, so
// PT shared's MAX_DELETE_BRANCHES and manualRestoreCommand (core tracker/branch-cleanup.ts) are
// copied here; branch-deletion.test.ts holds them equal to core's.
import type {
  Action,
  ActionBranchResultKind,
  ActionPlan,
  BranchDeletionCheck,
  CleanupItem,
  CleanupReason,
  DeletedBranch,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";
import { cleanupRowId, reasonLabel } from "./cleanup-display.js";

type Language = "ar" | "en";

/** One delete plan's most branches (spec 021, decision 5): core's MAX_DELETE_BRANCHES. */
export const MAX_DELETE_BRANCHES = 50;

/** One POSIX shell word: single-quoted, each `'` inside written as `'\''` (core's shellQuote). */
const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * What to run by hand in a clone once the mirror no longer keeps a deleted branch's commit (core's
 * manualRestoreCommand): fetch the commit, then create the branch at it only while no branch has
 * that name (an empty lease). Every value is quoted, so a branch name can't run anything.
 */
export const manualRestoreCommand = (branch: string, sha: string): string =>
  [
    `git fetch origin ${shellQuote(sha)}`,
    `git push --force-with-lease=${shellQuote(`refs/heads/${branch}:`)} origin ${shellQuote(`${sha}:refs/heads/${branch}`)}`,
  ].join(" && ");

/**
 * The warnings a deletable branch carries, the same in the table and the delete dialog: its active
 * feature, and commits in no environment when there are any or nobody could count them. Pure.
 */
export const deletionWarnings = (
  activeFeatureMark: string | null,
  unmergedCommits: number | null,
  language: Language,
): string[] => {
  const L = MESSAGES.trackerCleanupUi(language);
  const warnings: string[] = [];
  if (activeFeatureMark !== null) {
    warnings.push(activeFeatureMark);
  }
  if (unmergedCommits === null) {
    warnings.push(L.unmergedUnknown);
  } else if (unmergedCommits > 0) {
    warnings.push(L.unmergedWarning(unmergedCommits));
  }
  return warnings;
};

/** What a row of the Cleanup table offers for deleting (spec 021, decisions 2, 3 and 7). */
export interface RowDeletion {
  /** False while its repo isn't checked yet, or when core refuses it. */
  selectable: boolean;
  /** Its default tick: merged everywhere, not refused and in no active feature. */
  preselected: boolean;
  /** Why it can't go in a delete plan, from `checkBranchDeletions`. */
  refusal: string | null;
  /** "in F-0042 (active)", "2 commits not in any environment": what to weigh before ticking. */
  warnings: string[];
}

/** `check` is undefined until its repo's check has answered. Pure. */
export const rowDeletion = (
  item: CleanupItem,
  check: BranchDeletionCheck | undefined,
  language: Language,
): RowDeletion => {
  if (check === undefined) {
    return { selectable: false, preselected: false, refusal: null, warnings: [] };
  }
  if (check.refusal !== null) {
    return { selectable: false, preselected: false, refusal: check.refusal, warnings: [] };
  }
  return {
    selectable: true,
    preselected: item.reasons.includes("merged-everywhere") && check.activeFeatureMark === null,
    refusal: null,
    warnings: deletionWarnings(check.activeFeatureMark, item.unmergedCommits, language),
  };
};

/**
 * What a row's default tick rests on: its head, reasons, active mark and refusal. When it changes
 * the row goes back to its default; while it holds, the user's own tick stays. Pure.
 */
export const rowBasis = (item: CleanupItem, check: BranchDeletionCheck): string =>
  JSON.stringify([item.headSha, item.reasons, check.activeFeatureMark, check.refusal]);

/** The checks by row id (`cleanupRowId`). */
export const checksByRow = (
  checks: readonly BranchDeletionCheck[],
): Map<string, BranchDeletionCheck> =>
  new Map(
    checks.map((check) => [
      cleanupRowId({ repositoryId: check.repositoryId, branchName: check.branchName }),
      check,
    ]),
  );

/** One repo's ticked branches, in table order, for its own "Delete selected…". */
export interface RepositorySelection {
  repositoryId: string;
  branches: string[];
  /** More than one plan takes: the button is held and says so. */
  overLimit: boolean;
}

/** The ticked rows grouped by repo, repos in the order they first appear. Pure. */
export const selectionByRepository = (
  items: readonly CleanupItem[],
  selected: ReadonlySet<string>,
): RepositorySelection[] => {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    if (!selected.has(cleanupRowId(item))) {
      continue;
    }
    groups.set(item.repositoryId, [...(groups.get(item.repositoryId) ?? []), item.branchName]);
  }
  return [...groups].map(([repositoryId, branches]) => ({
    repositoryId,
    branches,
    overLimit: branches.length > MAX_DELETE_BRANCHES,
  }));
};

export const describeOverLimit = (count: number, language: Language): string =>
  MESSAGES.trackerCleanupUi(language).overLimit(count, MAX_DELETE_BRANCHES);

// --- The delete plan --------------------------------------------------------------------------

/** One branch a delete plan deletes, as the dialog lists it. */
export interface PlannedDeletion {
  branch: string;
  /** The full SHA it is deleted at, which a restore re-creates it at. */
  sha: string;
  lastAuthor: string | null;
  reasons: string[];
  warnings: string[];
  /** Core's own words for the step. */
  detail: string;
}

interface DeletionData {
  branch: string;
  lastAuthor: string | null;
  reasons: CleanupReason[];
  unmergedCommits: number | null;
  activeFeatureMark: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const asStringOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/** The plan's per-branch facts, read defensively: `executorData` is core's own shape. */
const deletionData = (plan: ActionPlan): Map<string, DeletionData> => {
  const data = plan.executorData;
  if (!isRecord(data) || !Array.isArray(data.branches)) {
    return new Map();
  }
  const found = new Map<string, DeletionData>();
  for (const entry of data.branches as unknown[]) {
    if (!isRecord(entry) || typeof entry.branch !== "string") {
      continue;
    }
    found.set(entry.branch, {
      branch: entry.branch,
      lastAuthor: asStringOrNull(entry.lastAuthor),
      reasons: Array.isArray(entry.reasons)
        ? (entry.reasons as unknown[]).filter(
            (reason): reason is CleanupReason =>
              reason === "merged-everywhere" || reason === "inactive",
          )
        : [],
      unmergedCommits: typeof entry.unmergedCommits === "number" ? entry.unmergedCommits : null,
      activeFeatureMark: asStringOrNull(entry.activeFeatureMark),
    });
  }
  return found;
};

/** Each branch the plan deletes, in plan order. Pure. */
export const plannedDeletions = (plan: ActionPlan, language: Language): PlannedDeletion[] => {
  const data = deletionData(plan);
  return plan.steps.flatMap((step) => {
    if (step.kind !== "delete-branch" || step.branch === undefined) {
      return [];
    }
    const facts = data.get(step.branch);
    return [
      {
        branch: step.branch,
        sha: step.leaseSha ?? "",
        lastAuthor: facts?.lastAuthor ?? null,
        reasons: (facts?.reasons ?? []).map((reason) => reasonLabel(reason, language)),
        // Nothing read, nothing claimed: no "unknown" warning without the plan's facts.
        warnings:
          facts === undefined
            ? []
            : deletionWarnings(facts.activeFeatureMark, facts.unmergedCommits, language),
        detail: step.detail,
      },
    ];
  });
};

/** The branches the plan leaves out, each with why: core's "Not deleted" notes. Pure. */
export const notDeletedNotes = (plan: ActionPlan): string[] =>
  plan.steps.flatMap((step) =>
    step.kind === "note" && step.note === "not-sent" ? [step.detail] : [],
  );

/** The number the user types: the branches the plan deletes. Pure. */
export const deletionCount = (plan: Pick<ActionPlan, "steps">): number =>
  plan.steps.filter((step) => step.kind === "delete-branch").length;

/**
 * Whole digits only, e.g. "12" or " 3 "; anything else is no count. Jarvis also reads Arabic-Indic
 * digits ("٢"), which the Arabic hint asks for.
 */
export const parseTypedCount = (text: string): number | null => {
  const trimmed = text
    .trim()
    .replace(/[\u0660-\u0669]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0));
  return /^\d+$/u.test(trimmed) ? Number(trimmed) : null;
};

// --- The outcome ------------------------------------------------------------------------------

export const branchOutcomeLabel = (kind: ActionBranchResultKind, language: Language): string =>
  MESSAGES.trackerCleanupUi(language).branchOutcome(kind);

export interface BranchOutcome {
  branch: string;
  kind: ActionBranchResultKind;
  /** Why it was skipped or failed, or what is unknown; null when it went as planned. */
  reason: string | null;
}

export interface DeletionOutcome {
  /** Said once for the whole run when no branch has its own result; null otherwise. */
  runNote: string | null;
  branches: BranchOutcome[];
}

/**
 * Each planned branch's result, from core's structured `outcome.branches`, never its lines. A run
 * that stopped before any branch (an empty list) deleted nothing; a run with no list at all says
 * so, and each branch reads as unknown, never as deleted. Pure.
 */
export const deletionOutcome = (
  plan: ActionPlan,
  action: Action,
  language: Language,
): DeletionOutcome => {
  const L = MESSAGES.trackerCleanupUi(language);
  const planned = plannedDeletions(plan, language);
  const results = action.outcome?.branches;
  if (results?.length === 0) {
    return {
      runNote: L.runStoppedFirst(action.outcome?.summary ?? action.error ?? ""),
      branches: planned.map(({ branch }) => ({
        branch,
        kind: "skipped",
        reason: L.stoppedFirstReason,
      })),
    };
  }
  if (results === undefined) {
    return {
      runNote: L.noResults(action.error),
      branches: planned.map(({ branch }) => ({ branch, kind: "unknown", reason: null })),
    };
  }
  return {
    runNote: null,
    branches: planned.map(({ branch }) => {
      const found = results.find((result) => result.branch === branch);
      return found === undefined
        ? { branch, kind: "unknown", reason: L.noResultForIt }
        : { branch, kind: found.result, reason: found.reason };
    }),
  };
};

// --- Restore ----------------------------------------------------------------------------------

/** The deleted branches one delete action deleted, for its activity log entry. Pure. */
export const deletedByAction = (
  deleted: readonly DeletedBranch[],
  actionId: string,
): DeletedBranch[] => deleted.filter((branch) => branch.actionId === actionId);

/**
 * A restore point the activity log doesn't explain: found already gone, so deleted outside the
 * tracker. The app restores only what it deleted itself; these get the command to run by hand.
 */
export const deletedOutsideTracker = (branch: DeletedBranch): boolean => branch.actionId === null;

/** Whether the app offers Restore: the tracker deleted it and the mirror keeps the commit. */
export const canRestoreInApp = (branch: DeletedBranch): boolean =>
  branch.restorable && !deletedOutsideTracker(branch);

/** One per deleted branch and SHA. */
export const deletedBranchKey = (
  branch: Pick<DeletedBranch, "repositoryId" | "branch" | "sha">,
): string => `${branch.repositoryId}\u0000${branch.branch}\u0000${branch.sha}`;
