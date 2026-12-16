// The branches the tracker deleted (P4 T6; spec 021; catalog §4.9): PT components/cleanup/deleted/
// deleted-branch-item.vue, shared by Cleanup's "Deleted branches" and the Approvals activity log
// (compact there: the entry already says the repo, who and when), and
// deleted-branches-section.vue for Cleanup. A branch the app can restore offers Restore…; any other
// shows why not and the command to run by hand, as selectable text, never copied for the user.
// Items are keyed by what they show, so a reload keeps the nodes (and focus) of unchanged ones.
import type { DeletedBranch, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { createErrorState } from "./feedback.js";
import { sameError } from "./ipc.js";
import { describeRequester } from "./lib/approvals/approval-display.js";
import {
  canRestoreInApp,
  deletedBranchKey,
  deletedOutsideTracker,
  manualRestoreCommand,
} from "./lib/cleanup/branch-deletion.js";

export type DeletedBranchOptions = {
  language: "ar" | "en";
  formatDateTime(iso: string): string;
  /** In the activity log: no repo, no who and when. */
  compact?: boolean;
  onRestore(branch: DeletedBranch): void;
};

const tagged = <T extends HTMLElement>(node: T, testid: string): T => {
  node.dataset.testid = testid;
  return node;
};

/** PT DeletedBranchItem. */
export function deletedBranchItem(
  branch: DeletedBranch,
  options: DeletedBranchOptions,
): HTMLElement {
  const { language } = options;
  const L = MESSAGES.trackerCleanupUi(language);
  const outside = deletedOutsideTracker(branch);
  const restorable = canRestoreInApp(branch);
  const item = tagged(el("li", "tracker-deleted-branch"), "deleted-branch");
  item.dataset.branchName = branch.branch;
  item.dataset.repositoryId = branch.repositoryId;
  if (outside) item.dataset.outside = "true";

  const top = el("div", "tracker-deleted-branch-top");
  if (options.compact !== true)
    top.append(ltr("tracker-deleted-branch-repo", branch.repositoryLabel));
  top.append(ltr("tracker-mono tracker-plan-strong", branch.branch));
  const at = el("span", "tracker-plan-small tracker-plan-muted");
  const sha = tagged(
    el("code", "tracker-mono select-all tracker-deleted-branch-sha"),
    "deleted-branch-sha",
  );
  sha.dir = "ltr";
  sha.textContent = branch.sha;
  at.append(document.createTextNode(`${L.at} `), sha);
  top.append(at);
  if (outside) {
    top.append(
      tagged(
        el("span", "tracker-plan-small tracker-plan-muted", L.deletedOutside),
        "deleted-branch-outside",
      ),
    );
  } else if (options.compact !== true && branch.deletedAt !== null) {
    top.append(
      el(
        "span",
        "tracker-plan-small tracker-plan-muted",
        L.deletedOn(
          options.formatDateTime(branch.deletedAt),
          branch.deletedBy === null ? null : describeRequester(branch.deletedBy, language),
        ),
      ),
    );
  }
  if (restorable) {
    const button = tagged(
      el("button", "tracker-btn tracker-btn--small", L.restore),
      "deleted-branch-restore",
    );
    button.type = "button";
    button.setAttribute("aria-label", L.restoreLabel(branch.repositoryLabel, branch.branch));
    button.addEventListener("click", () => options.onRestore(branch));
    top.append(button);
  }
  item.append(top);
  if (!restorable) {
    const manual = tagged(
      el("p", "tracker-plan-small tracker-plan-muted"),
      "deleted-branch-manual",
    );
    const command = tagged(
      el("code", "tracker-deleted-branch-command select-all"),
      "deleted-branch-manual-command",
    );
    command.dir = "ltr";
    command.textContent = manualRestoreCommand(branch.branch, branch.sha);
    manual.append(
      document.createTextNode(
        `${outside ? L.outsideOnly : L.mirrorLost} ${L.manualHint(branch.repositoryLabel)}`,
      ),
      command,
    );
    item.append(manual);
  }
  return item;
}

/** Draws `branches` into `list` by key: an unchanged one keeps its node. */
export function syncDeletedBranches(
  list: HTMLElement,
  drawn: Map<string, { key: string; node: HTMLElement }>,
  branches: readonly DeletedBranch[],
  options: DeletedBranchOptions,
): void {
  const keep = new Set<string>();
  const nodes: HTMLElement[] = [];
  for (const branch of branches) {
    const id = deletedBranchKey(branch);
    keep.add(id);
    const key = JSON.stringify(branch);
    let shown = drawn.get(id);
    if (shown === undefined || shown.key !== key) {
      shown = { key, node: deletedBranchItem(branch, options) };
      drawn.set(id, shown);
    }
    nodes.push(shown.node);
  }
  for (const id of [...drawn.keys()]) if (!keep.has(id)) drawn.delete(id);
  const current = [...list.children];
  if (current.length !== nodes.length || nodes.some((node, i) => current[i] !== node)) {
    list.replaceChildren(...nodes);
  }
}

export type DeletedBranchesSection = {
  readonly element: HTMLElement;
  /** Focusable, for a dialog's close once its Restore… was redrawn away. */
  readonly heading: HTMLElement;
  /** `held`: every Restore… is disabled (a delete is being planned). */
  update(branches: readonly DeletedBranch[], error: TrackerError | undefined, held?: boolean): void;
};

/** PT DeletedBranchesSection: Cleanup's list, its load error with a retry, or "None". */
export function createDeletedBranchesSection(
  options: DeletedBranchOptions & { onRetry(): void },
): DeletedBranchesSection {
  const L = MESSAGES.trackerCleanupUi(options.language);
  const element = tagged(el("section", "tracker-deleted-branches"), "deleted-branches");
  const heading = el("h2", "tracker-cleanup-heading", L.deletedHeading);
  heading.id = "tracker-cleanup-deleted-heading";
  heading.tabIndex = -1;
  element.setAttribute("aria-labelledby", heading.id);
  const errorSlot = el("div");
  const empty = tagged(el("p", "tracker-cleanup-muted", L.deletedNone), "deleted-branches-empty");
  const list = el("ul", "tracker-deleted-branch-list");
  const drawn = new Map<string, { key: string; node: HTMLElement }>();
  let shownError: TrackerError | undefined;
  element.append(heading, errorSlot);

  return {
    element,
    heading,
    update(branches, error, held = false) {
      // role="alert": the node stays while the same error stands.
      if (!sameError(error, shownError)) {
        shownError = error;
        if (error === undefined) errorSlot.replaceChildren();
        else {
          const box = createErrorState({
            error,
            title: L.deletedLoadFailed,
            onRetry: options.onRetry,
            language: options.language,
          });
          box.dataset.testid = "deleted-branches-error";
          errorSlot.replaceChildren(box);
        }
      }
      syncDeletedBranches(list, drawn, branches, options);
      for (const button of list.querySelectorAll<HTMLButtonElement>(
        '[data-testid="deleted-branch-restore"]',
      )) {
        if (button.disabled !== held) button.disabled = held;
      }
      const wanted: HTMLElement[] = [heading, errorSlot];
      if (error === undefined && branches.length === 0) wanted.push(empty);
      if (branches.length > 0) wanted.push(list);
      const current = [...element.children];
      if (current.length !== wanted.length || wanted.some((node, i) => current[i] !== node)) {
        element.replaceChildren(...wanted);
      }
    },
  };
}
