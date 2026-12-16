// Cleanup's own dialogs (P4 T6; spec 021; catalog §4.9): PT components/cleanup/dialogs/
// delete-branches-dialog.vue and restore-branch-dialog.vue with composables/cleanup/
// use-restore-branch.ts. Both are the plan dialog (plan-dialog.ts) with their own view, so its
// plan reads, Confirm, expiry clock and action following are the same ones; nothing runs until
// the user's own Confirm click.
//
// Delete: the plan's branches (full SHA, author, reasons, warnings) and what it leaves out, a
// typed count that must match the branches it deletes before Confirm opens (the count goes to
// confirmPlan), then each branch's outcome from core's structured results, never its lines.
// Restore: made inside the dialog (planAction restore-branch), its branch and commit, its steps,
// then Confirm with no count. Branches, SHAs and messages come from git and core: textContent only.
import type { Action, ActionPlan, DeletedBranch } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { repositoryLabel } from "./lib/approvals/approval-display.js";
import {
  branchOutcomeLabel,
  deletionCount,
  deletionOutcome,
  notDeletedNotes,
  parseTypedCount,
  plannedDeletions,
} from "./lib/cleanup/branch-deletion.js";
import { describeAuthor } from "./lib/cleanup/cleanup-display.js";
import { openPlanDialog, type PlanDialogHandle, type PlanDialogOptions } from "./plan-dialog.js";
import type { ScreenContext } from "./screens.js";

type DialogContext = Pick<ScreenContext, "api" | "language" | "actions" | "navigate" | "settings">;
/** The screen's part: where focus goes on close once the control that opened it is gone. */
type DialogOptions = Pick<PlanDialogOptions, "fallbackFocus">;

let opened = 0;

const tagged = <T extends HTMLElement>(node: T, testid: string): T => {
  node.dataset.testid = testid;
  return node;
};

/** A full SHA, selectable in one click: it is what restores the branch. */
function fullSha(sha: string, testid: string): HTMLElement {
  const code = tagged(el("code", "tracker-mono select-all"), testid);
  code.dir = "ltr";
  code.textContent = sha;
  return code;
}

/** PT DeleteBranchesDialog: the delete plan, the typed count and each branch's outcome. */
export function openDeleteDialog(
  context: DialogContext,
  planId: string,
  options: DialogOptions = {},
): PlanDialogHandle {
  const { language } = context;
  const L = MESSAGES.trackerCleanupUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };
  const repositories = new Map(
    (context.settings()?.repositories ?? []).map((repository) => [repository.id, repository]),
  );
  const countOf = (plan: ActionPlan | null): number => (plan === null ? 0 : deletionCount(plan));

  // The typed count: the caller's own part of the dialog, kept across its redraws.
  opened += 1;
  const inputId = `tracker-delete-count-${opened}`;
  const field = el("div", "tracker-delete-count");
  const label = el("label", "tracker-delete-count-label");
  label.htmlFor = inputId;
  const input = tagged(el("input", "tracker-input tracker-delete-count-input"), "delete-count");
  input.id = inputId;
  input.type = "text";
  input.inputMode = "numeric";
  input.autocomplete = "off";
  const hint = tagged(el("p", "tracker-plan-muted"), "delete-count-hint");
  hint.id = `${inputId}-hint`;
  input.setAttribute("aria-describedby", hint.id);
  label.append(el("span", "tracker-plan-strong", L.typeCount), input);
  field.append(label, hint);
  field.hidden = true;

  let shownPlan: ActionPlan | null = null;
  const markMismatch = (): void => {
    const typed = input.value.trim();
    const mismatch = typed !== "" && parseTypedCount(typed) !== countOf(shownPlan);
    if (mismatch) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  };

  const handle = openPlanDialog(context, planId, {
    ...options,
    typedCount: () => parseTypedCount(input.value),
    extra: field,
    view: {
      testid: "delete",
      className: "tracker-plan-dialog--wide",
      title: (plan) =>
        plan === null
          ? L.deleteTitleLoading
          : L.deleteTitle(
              deletionCount(plan),
              repositoryLabel(repositories, plan.target.repositoryId, language),
            ),
      description: L.deleteWarning,
      details: (plan) => deleteDetails(plan),
      expired: {
        title: MESSAGES.trackerApprovalsUi(language).planExpiredTitle,
        text: L.deleteExpired,
      },
      alreadyState: L.deleteAlready,
      expiryLine: false,
      confirmLabel: (plan) => L.deleteConfirm(countOf(plan)),
      confirmingLabel: L.deleting,
      destructive: true,
      confirmErrorTitle: L.deleteFailed,
      resultDetails: (plan, action) => deleteOutcome(plan, action),
      onRender: ({ plan, result, expired }) => {
        shownPlan = plan;
        // A refused plan can't be confirmed, so it asks for no count.
        const asking =
          plan !== null && plan.state === "planned" && !plan.refused && !expired && result === null;
        if (field.hidden === asking) field.hidden = !asking;
        if (plan !== null) {
          const text = L.countHint(deletionCount(plan), formatDateTime(plan.expiresAt));
          if (hint.textContent !== text) hint.textContent = text;
        }
        markMismatch();
      },
    },
  });
  input.addEventListener("input", () => {
    markMismatch();
    handle.refresh();
  });

  function deleteDetails(plan: ActionPlan): Node[] {
    const list = tagged(el("ol", "tracker-delete-branches"), "delete-branches");
    for (const deletion of plannedDeletions(plan, language)) {
      const item = tagged(el("li", "tracker-delete-branch"), "delete-branch");
      item.dataset.branchName = deletion.branch;
      const top = el("div", "tracker-delete-branch-top");
      top.append(
        tagged(ltr("tracker-mono tracker-plan-strong", deletion.branch), "delete-branch-name"),
      );
      for (const reason of deletion.reasons) {
        top.append(
          tagged(
            el("span", "tracker-badge tracker-badge--secondary", reason),
            "delete-branch-reason",
          ),
        );
      }
      const commit = el("p", "tracker-plan-small tracker-plan-muted");
      commit.append(
        document.createTextNode(`${L.lastCommit} `),
        fullSha(deletion.sha, "delete-branch-sha"),
        document.createTextNode(` ${L.by} `),
        tagged(
          el("span", undefined, describeAuthor(deletion.lastAuthor, language)),
          "delete-branch-author",
        ),
      );
      item.append(top, commit);
      for (const warning of deletion.warnings) {
        item.append(
          tagged(el("p", "tracker-plan-small tracker-plan-bad", warning), "delete-branch-warning"),
        );
      }
      list.append(item);
    }
    const nodes: Node[] = [list];
    const notes = notDeletedNotes(plan);
    if (notes.length > 0) {
      const section = tagged(el("section", "tracker-plan-block"), "delete-not-deleted");
      section.setAttribute("aria-label", L.notDeleted);
      const notesList = el("ul", "tracker-plan-list tracker-plan-muted");
      for (const note of notes) notesList.append(el("li", undefined, note));
      section.append(el("h3", "tracker-plan-heading", L.notDeleted), notesList);
      nodes.push(section);
    }
    return nodes;
  }

  function deleteOutcome(plan: ActionPlan | null, action: Action): Node[] {
    if (plan === null || (action.state !== "succeeded" && action.state !== "failed")) return [];
    const outcome = deletionOutcome(plan, action, language);
    const nodes: Node[] = [];
    if (outcome.runNote !== null) {
      nodes.push(tagged(el("p", undefined, outcome.runNote), "delete-run-note"));
    }
    const list = tagged(el("ul", "tracker-delete-outcomes"), "delete-outcomes");
    for (const branch of outcome.branches) {
      const item = tagged(el("li"), "delete-outcome");
      item.dataset.branchName = branch.branch;
      item.dataset.outcome = branch.kind;
      item.append(
        ltr("tracker-mono", `${branch.branch}:`),
        document.createTextNode(" "),
        el("strong", "tracker-plan-strong", branchOutcomeLabel(branch.kind, language)),
      );
      if (branch.reason !== null) {
        item.append(
          el("span", "tracker-plan-small tracker-plan-muted tracker-delete-reason", branch.reason),
        );
      }
      list.append(item);
    }
    nodes.push(list);
    return nodes;
  }

  return handle;
}

/**
 * PT RestoreBranchDialog: plans the restore once it opens (restore-branch at the SHA it was
 * deleted at), then confirms it as any plan, with no typed count. Only for a branch the app can
 * restore (canRestoreInApp): the others show their command to run by hand and no Restore….
 */
export function openRestoreDialog(
  context: DialogContext,
  branch: DeletedBranch,
  options: DialogOptions = {},
): PlanDialogHandle {
  const { language } = context;
  const L = MESSAGES.trackerCleanupUi(language);
  // A copy taken on the click, so a reload of the list doesn't change what it restores.
  const target = { ...branch };

  const lead = el("dl", "tracker-restore-facts");
  const name = tagged(ltr("tracker-mono", target.branch), "restore-branch");
  const branchValue = el("dd");
  branchValue.append(name);
  const shaValue = el("dd");
  shaValue.append(fullSha(target.sha, "restore-sha"));
  lead.append(
    el("dt", "tracker-plan-muted", L.branch),
    branchValue,
    el("dt", "tracker-plan-muted", L.commit),
    shaValue,
  );

  return openPlanDialog(context, null, {
    ...options,
    makePlan: () =>
      context.api.trackerPlanAction("restore-branch", {
        repository: target.repositoryId,
        branch: target.branch,
        sha: target.sha,
      }),
    view: {
      testid: "restore",
      title: () => {
        const title = document.createDocumentFragment();
        title.append(
          document.createTextNode(`${L.restoreTitle} `),
          ltr("tracker-mono", target.branch),
        );
        return title;
      },
      description: L.restoreDescription(target.repositoryLabel),
      lead,
      details: (plan) => {
        const steps = tagged(el("ul", "tracker-plan-list"), "restore-steps");
        for (const step of plan.steps) steps.append(el("li", undefined, step.detail));
        return [steps];
      },
      expired: { text: L.restoreExpired },
      confirmLabel: () => L.restoreConfirm,
      confirmingLabel: L.restoring,
      confirmErrorTitle: L.restoreFailed,
      planning: L.restorePlanning,
      planErrorTitle: L.restorePlanFailed,
      resultDetails: () => [],
    },
  });
}
