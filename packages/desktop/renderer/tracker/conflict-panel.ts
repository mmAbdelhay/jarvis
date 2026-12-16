// One kept conflict (PT components/approvals/conflict/conflict-panel.vue and
// composables/approvals/use-conflict-actions.ts; catalog §4.10 Conflict panel): which pick
// conflicted, the files, the commits left, the kept worktree's path with Copy path, Continue…
// (plans a continue; the plan dialog shows it and nothing runs until its Confirm) and Abort… (asks
// first, then aborts as the user). One call at a time. Used on Approvals and inside the plan
// dialog here; T6 mounts it in the feature page's environment panel too. The path, branches and
// files come from git: textContent only, left to right.
import type { ActionConflictDetails } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import type { ActionHub } from "./action-hub.js";
import type { ConfirmOptions } from "./confirm-dialog.js";
import { el, ltr } from "./dom.js";
import { icon } from "./icons.js";
import { call } from "./ipc.js";
import { shortSha } from "./lib/approvals/approval-display.js";
import {
  describeAbortError,
  describeConflictedPick,
  describeContinueError,
  describeRemainingPicks,
} from "./lib/approvals/conflict-display.js";

export type ConflictPanelApi = Pick<TrackerViewApi, "trackerPlanAction" | "trackerAbortConflict">;

/** How long "Copied" shows after the path is copied. */
export const COPIED_MS = 2000;

export type ConflictPanelOptions = {
  conflict: ActionConflictDetails;
  api: ConflictPanelApi;
  language: "ar" | "en";
  actions: ActionHub;
  /** The conflict's repo, by its label. */
  repositoryLabel: string;
  /** Names the action, feature and environment, where the page around doesn't (Approvals). */
  showContext?: boolean;
  /** One below the heading around it, so no level is skipped. */
  headingLevel?: 3 | 4;
  /** Asks before the abort (a modal on a page, an in-dialog question in the plan dialog). */
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** The continue's plan, for the plan dialog the page around shows. */
  onPlanned(planId: string): void;
  /** Once the abort is done, before the list reloads: the panel is about to go. */
  onAborted(): void;
  /** Default navigator.clipboard.writeText. */
  writeText?(text: string): Promise<void>;
};

export type ConflictPanel = {
  readonly element: HTMLElement;
  /** The same conflict read again (or its repo relabelled): redrawn in place, a call kept going. */
  update(conflict: ActionConflictDetails, repositoryLabel: string): void;
  dispose(): void;
};

export function createConflictPanel(options: ConflictPanelOptions): ConflictPanel {
  const { language, api } = options;
  const T = MESSAGES.trackerApprovalsUi(language);
  // The same conflict (action and repo) as the list reloads: update() swaps in its newer read.
  let conflict = options.conflict;
  let repository = options.repositoryLabel;
  const writeText =
    options.writeText ?? ((text: string): Promise<void> => navigator.clipboard.writeText(text));

  let planning = false;
  let aborting = false;
  let error: string | undefined;
  let copyState: "idle" | "copied" | "failed" = "idle";
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const root = el("section", "tracker-conflict");
  root.dataset.testid = "conflict-panel";
  root.dataset.actionId = conflict.actionId;
  root.dataset.repositoryId = conflict.repositoryId;
  const titleId = `tracker-conflict-${conflict.actionId}-${conflict.repositoryId}`.replace(
    /[^\w-]/g,
    "_",
  );
  root.setAttribute("aria-labelledby", titleId);

  // What the read says (the pick, files, commits left, path) is redrawn on update(); the buttons,
  // the copy line and the error stay, with their focus and state.
  const copyButton = el("button", "tracker-btn tracker-btn--small");
  copyButton.type = "button";
  copyButton.dataset.testid = "conflict-copy-path";
  copyButton.addEventListener("click", () => {
    if (conflict.worktreePath !== null) void copyPath(conflict.worktreePath);
  });
  const copyFailed = el("p", "tracker-conflict-error", T.copyFailed);
  copyFailed.dataset.testid = "conflict-copy-failed";
  copyFailed.setAttribute("role", "alert");
  copyFailed.hidden = true;
  const worktreeBox = el("div", "tracker-conflict-worktree");
  const pathRow = el("div", "tracker-conflict-path-row");
  // In full and selectable, so it can still be copied by hand.
  const path = el("code", "tracker-conflict-path select-all");
  path.dir = "ltr";
  path.dataset.testid = "conflict-path";
  pathRow.append(path, copyButton);
  worktreeBox.append(el("p", "tracker-plan-muted", T.worktreeKept), pathRow, copyFailed);

  let drawnKey: string | undefined;
  let drawn: HTMLElement[] = [];
  function drawConflict(): void {
    const key = JSON.stringify([conflict, repository]);
    if (key === drawnKey) return;
    drawnKey = key;
    const header = el("header", "tracker-conflict-header");
    const heading = el(
      options.headingLevel === 3 ? "h3" : "h4",
      "tracker-conflict-heading",
      T.conflictIn(repository),
    );
    heading.id = titleId;
    heading.dataset.testid = "conflict-heading";
    header.append(icon("triangle-alert", 16, "tracker-conflict-icon"), heading);
    if (options.showContext === true) {
      const context = el("span", "tracker-conflict-context");
      context.dataset.testid = "conflict-context";
      context.append(
        el("span", undefined, T.conflictContext(conflict.featureId, conflict.environment)),
        document.createTextNode(" "),
        ltr("tracker-mono", conflict.actionId),
      );
      header.append(context);
    }

    const pick = el(
      "p",
      undefined,
      `${describeConflictedPick(conflict, language)} ${T.nothingPushed}`,
    );
    pick.dataset.testid = "conflict-pick";

    const filesBox = el("div");
    const files = el("ul", "tracker-conflict-files");
    files.dataset.testid = "conflict-files";
    for (const file of conflict.conflictingFiles) {
      const li = el("li");
      li.append(ltr("tracker-mono", file));
      files.append(li);
    }
    filesBox.append(el("p", "tracker-plan-muted", T.conflictingFiles), files);
    const next: HTMLElement[] = [header, pick, filesBox];

    const remaining = describeRemainingPicks(conflict, language);
    if (remaining !== null) {
      const line = el("p", "tracker-plan-muted");
      line.dataset.testid = "conflict-remaining";
      line.append(
        document.createTextNode(`${remaining}: `),
        ltr(
          "tracker-mono tracker-plan-small",
          conflict.remainingPicks.map((each) => shortSha(each.sha, language)).join(", "),
        ),
      );
      next.push(line);
    }
    for (const node of drawn) node.remove();
    drawn = next;
    root.prepend(...next);

    if (conflict.worktreePath === null) worktreeBox.remove();
    else {
      if (path.textContent !== conflict.worktreePath) path.textContent = conflict.worktreePath;
      if (worktreeBox.parentElement !== root) root.insertBefore(worktreeBox, errorLine);
    }
  }

  const errorLine = el("p", "tracker-conflict-error");
  errorLine.dataset.testid = "conflict-error";
  errorLine.setAttribute("role", "alert");
  errorLine.hidden = true;

  const continueButton = el("button", "tracker-btn tracker-btn--small tracker-btn--primary");
  continueButton.type = "button";
  continueButton.dataset.testid = "conflict-continue";
  continueButton.addEventListener("click", () => void planContinue());
  const abortButton = el("button", "tracker-btn tracker-btn--small");
  abortButton.type = "button";
  abortButton.dataset.testid = "conflict-abort";
  abortButton.addEventListener("click", () => void askAbort());
  const buttons = el("div", "tracker-feature-actions");
  buttons.append(continueButton, abortButton);
  root.append(errorLine, buttons);
  drawConflict();

  function render(): void {
    if (disposed) return;
    const busy = planning || aborting;
    // Each panel's buttons say which repo they act on; each starts with its visible words.
    copyButton.replaceChildren(
      icon(copyState === "copied" ? "check" : "copy", 14),
      el("span", undefined, copyState === "copied" ? T.copied : T.copyPath),
    );
    copyButton.setAttribute(
      "aria-label",
      copyState === "copied" ? T.copiedLabel(repository) : T.copyLabel(repository),
    );
    copyFailed.hidden = copyState !== "failed";
    continueButton.replaceChildren(
      icon("play", 14),
      el("span", undefined, planning ? T.planning : T.continueConflict),
    );
    continueButton.setAttribute(
      "aria-label",
      planning ? T.planningLabel(repository) : T.continueLabel(repository),
    );
    abortButton.replaceChildren(
      icon("x", 14),
      el("span", undefined, aborting ? T.aborting : T.abortConflict),
    );
    abortButton.setAttribute(
      "aria-label",
      aborting ? T.abortingLabel(repository) : T.abortLabel(repository),
    );
    continueButton.disabled = busy;
    abortButton.disabled = busy;
    errorLine.hidden = error === undefined;
    if (errorLine.textContent !== (error ?? "")) errorLine.textContent = error ?? "";
  }

  async function planContinue(): Promise<void> {
    if (planning || aborting) return;
    planning = true;
    error = undefined;
    render();
    // By id, which core resolves: never left out, so the plan can't pick another repo's.
    const plan = await call(() =>
      api.trackerPlanAction("continue-conflict", {
        action: conflict.actionId,
        repository: conflict.repositoryId,
      }),
    );
    planning = false;
    if (disposed) return;
    if (plan.ok) {
      render();
      options.onPlanned(plan.value.planId);
      return;
    }
    error = describeContinueError(plan.error, language);
    render();
  }

  async function askAbort(): Promise<void> {
    if (planning || aborting) return;
    const body = el("p");
    body.append(
      document.createTextNode(`${T.abortBodyBefore} `),
      ltr("tracker-mono", conflict.copyBranch),
      document.createTextNode(` ${T.abortBodyAfter}`),
    );
    const yes = await options.confirm({
      title: T.abortTitle(repository),
      body: [body],
      confirm: T.abortConfirm,
      destructive: true,
    });
    if (!yes || disposed) return;
    aborting = true;
    error = undefined;
    render();
    const done = await call(() =>
      api.trackerAbortConflict(conflict.actionId, conflict.repositoryId),
    );
    aborting = false;
    if (done.ok) {
      options.actions.conflicts.setAnnouncement(T.aborted(repository));
      options.onAborted();
      render();
      // The action event reloads it too; this one doesn't wait for it.
      await options.actions.conflicts.load();
      return;
    }
    error = describeAbortError(done.error, language);
    render();
  }

  async function copyPath(path: string): Promise<void> {
    clearTimeout(copiedTimer);
    copyState = "idle";
    render();
    try {
      await writeText(path);
    } catch {
      // Stays until the next click: the hint to copy by hand mustn't vanish while it's read.
      copyState = "failed";
      render();
      return;
    }
    copyState = "copied";
    render();
    copiedTimer = setTimeout(() => {
      copyState = "idle";
      render();
    }, COPIED_MS);
  }

  render();
  return {
    element: root,
    update(next, label) {
      if (disposed) return;
      conflict = next;
      repository = label;
      drawConflict();
      render();
    },
    dispose() {
      disposed = true;
      clearTimeout(copiedTimer);
    },
  };
}
