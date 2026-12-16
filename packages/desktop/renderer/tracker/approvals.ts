// The Approvals screen (P4 T5; catalog §4.10): PT views/approvals/approvals-view.vue with its
// request card (components/approvals/queue/approval-request.vue), the activity log
// (components/approvals/activity/activity-log.vue), the kept conflicts and PT's decision and
// highlight composables (use-approval-decisions.ts, use-approval-highlight.ts). Three sections:
// "Waiting for you" (the queue, awaiting approval, each with its plan), "Conflicts" (only while
// one is kept or its read failed) and "Activity" (the log, newest first).
//
// The queue, the log and the conflicts live in the route's action hub (context.actions), which
// the view keeps for the badge and feeds the tracker:actionChanged pushes; this screen reads and
// redraws from it. A highlight comes from the route (PT `?action=<id>`: a notification click, the
// plan dialog's "Open it in Approvals"); an id that is not waiting (decided, expired, gone) says
// so once a fresh read shows it isn't there, never breaks. Only one decision runs at a time; the
// queue reloads after each, failed or not. Approve and Override need the plan to have shown;
// Reject asks first, Override asks with a box to tick.
//
// A finished delete's entry lists the branches it deleted (spec 021; PT activity-log.vue), each
// with Restore… (Cleanup's restore dialog, cleanup-dialogs.ts) or its command to run by hand; the
// deleted branches are read again with every activity load (PT approvals-view.vue:98-100).
//
// Keyed redraws: a card, an entry or a panel is rebuilt only when what it shows changed, so a
// background reload leaves focus and role="alert" boxes alone. No innerHTML: plans, branches and
// messages come from git, GitHub and core.
import type { ActivityEntry, DeletedBranch, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import type { ApprovalRequest } from "./action-hub.js";
import { openRestoreDialog } from "./cleanup-dialogs.js";
import { createConfirmDialog } from "./confirm-dialog.js";
import { createConflictPanel, type ConflictPanel } from "./conflict-panel.js";
import { syncDeletedBranches } from "./deleted-branches.js";
import { el, ltr } from "./dom.js";
import { createEmptyState, createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import { call, sameError } from "./ipc.js";
import {
  activityError,
  actionStateLabel,
  type ApprovalDecision,
  decisionFailureTitle,
  describeActors,
  describeKind,
  describePlanTarget,
  describeRequester,
  describeTeammateBranches,
  describeTransition,
  planRepositoryIds,
  repositoryLabel,
  stepKindLabel,
  teammateGuards,
} from "./lib/approvals/approval-display.js";
import { deletedByAction } from "./lib/cleanup/branch-deletion.js";
import { openPlanDialog, type PlanDialogHandle } from "./plan-dialog.js";
import { planTargetNode, renderPlanDetails } from "./plan-details.js";
import type { ScreenFactory, TrackerScreen } from "./screens.js";

/** The bridge calls this screen, its plan dialog and its conflict panels make. */
export type ApprovalsApi = Pick<
  TrackerViewApi,
  | "trackerListActions"
  | "trackerGetPlan"
  | "trackerListActivity"
  | "trackerListConflictDetails"
  | "trackerApproveAction"
  | "trackerOverrideGuard"
  | "trackerRejectAction"
  | "trackerPlanAction"
  | "trackerAbortConflict"
  | "trackerConfirmPlan"
  | "trackerGetAction"
  | "trackerListDeletedBranches"
>;

type DecisionFailure = { actionId: string; decision: ApprovalDecision; error: TrackerError };

type Card = {
  key: string;
  element: HTMLElement;
  approve: HTMLButtonElement;
  reject: HTMLButtonElement;
};

export const createApprovalsScreen: ScreenFactory = (context, route): TrackerScreen => {
  const api: ApprovalsApi = context.api;
  const { language, actions } = context;
  const { approvals, conflicts } = actions;
  const T = MESSAGES.trackerApprovalsUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };
  const repositoriesById = () =>
    new Map(
      (context.settings()?.repositories ?? []).map((repository) => [repository.id, repository]),
    );
  const labelsKey = (): string =>
    JSON.stringify((context.settings()?.repositories ?? []).map(({ id, label }) => [id, label]));

  // --- state ----------------------------------------------------------------------------------
  let highlight = route.screen === "approvals" ? route.highlight : undefined;
  let scrolledTo: string | undefined;
  let pending: { actionId: string; decision: ApprovalDecision } | undefined;
  let failure: DecisionFailure | undefined;
  let announcement = "";
  /** Requests decided here, so their leaving the queue isn't reported as news. */
  const decidedIds = new Set<string>();
  /** The request the open confirmation is about: it closes if the request leaves. */
  let confirmingFor: string | undefined;
  /** The aborted panel's key, until it is gone and focus has moved on. */
  let abortedPanel: string | undefined;
  let disposed = false;
  /** False once the route moved to another screen: a background reload then reads nothing. */
  let visible = true;

  // --- elements -------------------------------------------------------------------------------
  const root = el("section", "tracker-approvals");
  const title = el(
    "h1",
    "tracker-pane-title",
    MESSAGES.trackerRouteUi(language).section("approvals"),
  );

  const section = (
    headingId: string,
    text: string,
  ): { box: HTMLElement; heading: HTMLHeadingElement } => {
    const box = el("section", "tracker-approvals-section");
    const heading = el("h2", "tracker-approvals-heading", text);
    heading.id = headingId;
    heading.tabIndex = -1;
    box.setAttribute("aria-labelledby", headingId);
    box.append(heading);
    return { box, heading };
  };

  const queue = section("tracker-approvals-queue-heading", T.queueHeading);
  const goneSlot = el("div");
  const orphanSlot = el("div");
  const queueErrorSlot = el("div");
  const queueContent = el("div", "tracker-approvals-queue");
  const loadingBox = el("div", "tracker-approvals-loading");
  loadingBox.append(
    el("span", "sr-only", T.queueLoading),
    el("div", "tracker-skeleton tracker-skeleton--tall"),
  );
  const emptyBox = createEmptyState({ title: T.emptyTitle, description: T.emptyText });
  // The empty state's heading is an h2 in feedback.ts; under "Waiting for you" it is one deeper.
  const emptyTitle = emptyBox.querySelector("h2");
  if (emptyTitle !== null) {
    const h3 = el("h3", emptyTitle.className, emptyTitle.textContent ?? "");
    emptyTitle.replaceWith(h3);
  }
  const announcer = el("p", "sr-only");
  announcer.dataset.testid = "approvals-announcement";
  announcer.setAttribute("role", "status");
  queue.box.append(goneSlot, orphanSlot, queueErrorSlot, queueContent, announcer);

  const conflictsSection = section("tracker-approvals-conflicts-heading", T.conflictsHeading);
  conflictsSection.box.dataset.testid = "approvals-conflicts";
  const conflictsErrorSlot = el("div");
  const conflictsList = el("div", "tracker-approvals-conflicts");
  conflictsSection.box.append(
    el("p", "tracker-plan-muted", T.conflictsHint),
    conflictsErrorSlot,
    conflictsList,
  );

  const activitySection = section("tracker-approvals-activity-heading", T.activityHeading);
  const activityErrorSlot = el("div");
  const noActions = el("p", "tracker-plan-muted", T.noActions);
  const deletedErrorSlot = el("div");
  const activityList = el("ol", "tracker-activity-log");
  activityList.dataset.testid = "activity-log";
  activitySection.box.append(activityErrorSlot, noActions, deletedErrorSlot, activityList);

  // --- deleted branches (PT use-deleted-branches.ts) ------------------------------------------
  let deleted: DeletedBranch[] = [];
  let deletedError: TrackerError | undefined;
  let deletedTicket = 0;
  /** The activity read the deleted branches were last read after. */
  let deletedFor: string | undefined;
  async function loadDeleted(): Promise<void> {
    if (disposed) return;
    deletedTicket += 1;
    const ticket = deletedTicket;
    const answer = await call(() => api.trackerListDeletedBranches());
    if (ticket !== deletedTicket || disposed) return;
    if (answer.ok) {
      deleted = answer.value;
      deletedError = undefined;
    } else {
      deletedError = answer.error;
    }
    render();
  }
  /** The branches a finished delete deleted and nobody restored since; else none. */
  const deletedOf = (entry: ActivityEntry): DeletedBranch[] =>
    entry.kind === "delete-branches" &&
    (entry.toState === "succeeded" || entry.toState === "failed")
      ? deletedByAction(deleted, entry.actionId)
      : [];
  let restoreDialog: PlanDialogHandle | undefined;
  function showRestore(branch: DeletedBranch): void {
    if (disposed) return;
    // Its Restore… may be redrawn away meanwhile: focus then goes to the activity log's heading.
    const opened = openRestoreDialog(context, branch, {
      fallbackFocus: () => activitySection.heading,
    });
    restoreDialog = opened;
    void opened.closed.then(() => {
      if (restoreDialog === opened) restoreDialog = undefined;
    });
  }

  const confirmDialog = createConfirmDialog({
    language,
    hostKey: "tracker-approvals-confirm",
    fallbackFocus: () => queue.heading,
  });

  root.append(title, queue.box, activitySection.box, confirmDialog.element);

  // An error box is role="alert": the node stays while the same error stands.
  const slots = new Map<HTMLElement, { error?: TrackerError; title?: string }>();
  function showError(
    slot: HTMLElement,
    shownError: TrackerError | undefined,
    titleText: string,
    testid: string,
    onRetry?: () => void,
  ): void {
    const shown = slots.get(slot);
    if (sameError(shown?.error, shownError) && shown?.title === titleText) return;
    slots.set(slot, shownError === undefined ? {} : { error: shownError, title: titleText });
    if (shownError === undefined) {
      slot.replaceChildren();
      return;
    }
    const box = createErrorState({
      error: shownError,
      title: titleText,
      ...(onRetry === undefined ? {} : { onRetry }),
      language,
    });
    box.dataset.testid = testid;
    slot.replaceChildren(box);
  }

  // --- deciding (PT use-approval-decisions.ts) ------------------------------------------------
  const CALLS: Record<
    ApprovalDecision,
    (actionId: string) => ReturnType<ApprovalsApi["trackerApproveAction"]>
  > = {
    approve: (actionId) => api.trackerApproveAction(actionId),
    override: (actionId) => api.trackerOverrideGuard(actionId),
    reject: (actionId) => api.trackerRejectAction(actionId),
  };

  async function decide(actionId: string, decision: ApprovalDecision): Promise<void> {
    if (pending !== undefined || disposed) return;
    pending = { actionId, decision };
    decidedIds.add(actionId);
    failure = undefined;
    announcement = "";
    render();
    const answer = await call(() => CALLS[decision](actionId));
    if (disposed) return;
    if (answer.ok) {
      announcement = T.announcement(actionStateLabel(answer.value.state, language));
    } else {
      failure = { actionId, decision, error: answer.error };
    }
    // An expired request or a moved branch leaves the queue stale either way.
    await approvals.reloadAfterChange();
    pending = undefined;
    render();
  }

  async function askReject(request: ApprovalRequest): Promise<void> {
    confirmingFor = request.action.actionId;
    const yes = await confirmDialog.confirm({
      title: T.rejectTitle,
      body: [
        T.rejectBody(
          describeKind(request.action.kind, language),
          describeRequester(request.action.requestedBy, language),
        ),
      ],
      confirm: T.rejectConfirm,
      destructive: true,
    });
    confirmingFor = undefined;
    if (yes) await decide(request.action.actionId, "reject");
  }

  async function askOverride(request: ApprovalRequest): Promise<void> {
    const plan = request.plan;
    if (plan === null) return;
    confirmingFor = request.action.actionId;
    const branches = el("ul", "tracker-plan-list");
    branches.dataset.testid = "override-branches";
    for (const line of describeTeammateBranches(
      teammateGuards(plan),
      repositoriesById(),
      language,
    )) {
      branches.append(el("li", undefined, line));
    }
    const yes = await confirmDialog.confirm({
      title: T.overrideTitle,
      body: [T.overrideLead, branches, T.overrideAfter],
      confirm: T.overrideConfirm,
      destructive: true,
      // Unticked on every open (PT approval-request.vue:65-68).
      extra: (setEnabled) => {
        const label = el("label", "tracker-confirm-check");
        const box = el("input");
        box.type = "checkbox";
        box.dataset.testid = "override-understood";
        box.addEventListener("change", () => setEnabled(box.checked));
        label.append(box, el("span", undefined, T.overrideUnderstood));
        return label;
      },
    });
    confirmingFor = undefined;
    if (yes) await decide(request.action.actionId, "override");
  }

  // --- the queue ------------------------------------------------------------------------------
  const cards = new Map<string, Card>();
  /**
   * The rebuilt card's control that had focus (data-k), until it takes it back: a running
   * decision keeps its buttons disabled, so a failed one's redraw focuses it once it is enabled.
   */
  let refocus: string | undefined;

  function restoreFocus(): void {
    if (refocus === undefined) return;
    const active = document.activeElement;
    // The user moved on meanwhile.
    if (active !== null && active !== document.body && active.isConnected) {
      refocus = undefined;
      return;
    }
    const target = queueContent.querySelector<HTMLElement>(`[data-k="${CSS.escape(refocus)}"]`);
    if (target === null) {
      refocus = undefined;
      return;
    }
    target.focus();
    if (document.activeElement === target) refocus = undefined;
  }

  function buildCard(request: ApprovalRequest, cardFailure: DecisionFailure | undefined): Card {
    const { action, plan } = request;
    const labels = repositoriesById();
    const labelOf = (id: string | undefined): string => repositoryLabel(labels, id, language);
    const article = el("article", "tracker-approval");
    article.dataset.testid = "approval-request";
    article.dataset.actionId = action.actionId;
    const titleId = `tracker-approval-${action.actionId}`.replace(/[^\w-]/g, "_");
    article.setAttribute("aria-labelledby", titleId);

    const header = el("header", "tracker-approval-header");
    const heading = el("h3", "tracker-approval-title", describeKind(action.kind, language));
    heading.id = titleId;
    const target = plan === null ? null : describePlanTarget(plan, language);
    if (target !== null) {
      const span = el("span", "tracker-approval-target");
      span.dataset.testid = "approval-target";
      const text = planTargetNode(target, language);
      text.dataset.testid = "approval-target-text";
      span.append(document.createTextNode(" · "), text);
      heading.append(span);
    }
    header.append(heading);
    if (plan !== null) {
      for (const id of planRepositoryIds(plan)) {
        const badge = el("span", "tracker-badge tracker-badge--secondary");
        badge.append(ltr("tracker-approval-repo", labelOf(id)));
        header.append(badge);
      }
    }
    if (action.needsGuardOverride) {
      const badge = el("span", "tracker-badge tracker-badge--destructive", T.teammateBadge);
      badge.dataset.testid = "approval-needs-override";
      header.append(badge);
    }

    const facts = el("dl", "tracker-approval-facts");
    const fact = (term: string, value: string, testid?: string): void => {
      const dd = el("dd", undefined, value);
      if (testid !== undefined) dd.dataset.testid = testid;
      facts.append(el("dt", undefined, term), dd);
    };
    fact(T.askedByLabel, describeRequester(action.requestedBy, language), "approval-requester");
    fact(T.askedAt, formatDateTime(action.createdAt));
    if (action.approvalExpiresAt !== null) {
      fact(T.expires, formatDateTime(action.approvalExpiresAt), "approval-expires");
    }
    article.append(header, facts);

    if (plan !== null) {
      article.append(renderPlanDetails(plan, { language, repositoryLabel: labelOf }));
    } else if (request.planError !== null) {
      const box = createErrorState({
        error: request.planError,
        title: T.cardPlanFailed,
        onRetry: () => void approvals.reloadPlan(action.actionId),
        language,
      });
      box.dataset.testid = "approval-plan-error";
      article.append(box);
    }
    if (cardFailure !== undefined) {
      const box = createErrorState({
        error: cardFailure.error,
        title: decisionFailureTitle(cardFailure.decision, language),
        language,
      });
      box.dataset.testid = "approval-error";
      article.append(box);
    }

    const buttons = el("div", "tracker-feature-actions");
    // A teammate-branch plan runs only through the explicit override.
    const approve = el(
      "button",
      action.needsGuardOverride
        ? "tracker-btn tracker-btn--small tracker-btn--danger"
        : "tracker-btn tracker-btn--small tracker-btn--primary",
    );
    approve.type = "button";
    if (action.needsGuardOverride) {
      approve.dataset.testid = "approval-override";
      approve.dataset.k = `override-${action.actionId}`;
      approve.append(icon("shield-alert", 14), el("span", undefined, T.override));
      approve.addEventListener("click", () => void askOverride(request));
    } else {
      approve.dataset.testid = "approval-approve";
      approve.dataset.k = `approve-${action.actionId}`;
      approve.append(icon("check", 14), el("span", undefined, T.approve));
      approve.addEventListener("click", () => void decide(action.actionId, "approve"));
    }
    const reject = el("button", "tracker-btn tracker-btn--small");
    reject.type = "button";
    reject.dataset.testid = "approval-reject";
    reject.dataset.k = `reject-${action.actionId}`;
    reject.append(icon("x", 14), el("span", undefined, T.reject));
    reject.addEventListener("click", () => void askReject(request));
    buttons.append(approve, reject);
    article.append(buttons);
    return { key: "", element: article, approve, reject };
  }

  function renderQueue(): void {
    const state = approvals.queueState();
    const requests = approvals.queue();
    const ids = requests.map((request) => request.action.actionId);
    const inQueue = highlight !== undefined && ids.includes(highlight);

    // Only on a fresh, successful read: a reload in flight or a failed one proves nothing.
    const noLongerWaiting =
      highlight !== undefined &&
      state.lastLoadedAt !== undefined &&
      !state.loading &&
      state.error === undefined &&
      !inQueue &&
      !decidedIds.has(highlight);
    if (noLongerWaiting !== goneSlot.childElementCount > 0) {
      if (noLongerWaiting) {
        const alert = el("div", "tracker-alert tracker-alert--info");
        alert.dataset.testid = "approval-gone";
        alert.append(icon("info", 16, "tracker-alert-icon"), el("p", "tracker-alert-body", T.gone));
        goneSlot.replaceChildren(alert);
      } else goneSlot.replaceChildren();
    }

    // A failure on a request that has since left the queue still needs saying.
    const orphan = failure !== undefined && !ids.includes(failure.actionId) ? failure : undefined;
    showError(
      orphanSlot,
      orphan?.error,
      orphan === undefined ? "" : decisionFailureTitle(orphan.decision, language),
      "approval-error",
    );
    showError(
      queueErrorSlot,
      state.error,
      state.lastLoadedAt === undefined ? T.queueLoadFailed : T.queueReloadFailed,
      "approvals-error",
      () => void approvals.loadQueue(),
    );

    const labels = labelsKey();
    const wanted: HTMLElement[] = [];
    if (state.lastLoadedAt === undefined && state.error === undefined) wanted.push(loadingBox);
    else if (state.lastLoadedAt !== undefined && requests.length === 0) wanted.push(emptyBox);
    const keep = new Set<string>();
    for (const request of requests) {
      const id = request.action.actionId;
      const cardFailure = failure?.actionId === id ? failure : undefined;
      const key = JSON.stringify([request, cardFailure, labels]);
      keep.add(id);
      let card = cards.get(id);
      if (card === undefined || card.key !== key) {
        card = { ...buildCard(request, cardFailure), key };
        cards.set(id, card);
      }
      const highlighted = id === highlight;
      card.element.classList.toggle("tracker-approval--highlighted", highlighted);
      if (highlighted) card.element.setAttribute("aria-current", "true");
      else card.element.removeAttribute("aria-current");
      const busy = pending?.actionId === id;
      const locked = pending !== undefined;
      // Never approve blind: running a plan the user couldn't read defeats the approval.
      card.approve.disabled = busy || locked || request.plan === null;
      card.reject.disabled = busy || locked;
      wanted.push(card.element);
    }
    let left = false;
    for (const id of [...cards.keys()]) {
      if (!keep.has(id)) {
        cards.delete(id);
        left = true;
      }
    }
    const current = [...queueContent.children];
    if (current.length !== wanted.length || wanted.some((node, i) => current[i] !== node)) {
      const active = document.activeElement;
      const key =
        active instanceof HTMLElement && queueContent.contains(active)
          ? active.dataset.k
          : undefined;
      queueContent.replaceChildren(...wanted);
      if (key !== undefined && !queueContent.contains(document.activeElement)) refocus = key;
    }
    restoreFocus();
    // A request that left the queue takes its focused button or open confirmation with it.
    if (left) {
      const focused = document.activeElement;
      if (confirmingFor !== undefined && !keep.has(confirmingFor)) {
        // Its confirmation goes with it; the button that opened it is gone too.
        confirmDialog.close();
        refocus = undefined;
        queue.heading.focus();
      } else if (
        refocus === undefined &&
        (focused === null || focused === document.body || !focused.isConnected)
      ) {
        queue.heading.focus();
      }
    }
    if (announcer.textContent !== announcement) announcer.textContent = announcement;

    if (highlight !== undefined && inQueue && scrolledTo !== highlight) {
      scrolledTo = highlight;
      cards.get(highlight)?.element.scrollIntoView?.({ block: "center" });
    }
  }

  // --- conflicts ------------------------------------------------------------------------------
  const panels = new Map<string, ConflictPanel>();
  /** The plan dialog a panel's Continue… opened: closed with the screen. */
  let planDialog: PlanDialogHandle | undefined;

  function renderConflicts(): void {
    const list = conflicts.conflicts();
    const state = conflicts.state();
    const shown = list.length > 0 || state.error !== undefined;
    if (shown && conflictsSection.box.parentElement !== root) {
      root.insertBefore(conflictsSection.box, activitySection.box);
    } else if (!shown && conflictsSection.box.parentElement === root) {
      conflictsSection.box.remove();
    }
    showError(
      conflictsErrorSlot,
      state.error,
      T.conflictsLoadFailed,
      "conflicts-error",
      () => void conflicts.load(),
    );
    const labels = repositoriesById();
    const keep = new Set<string>();
    const nodes: HTMLElement[] = [];
    for (const conflict of list) {
      // By the conflict, not its read: a newer read (a reload mid-Continue…) updates the panel.
      const key = JSON.stringify([conflict.actionId, conflict.repositoryId]);
      const label = repositoryLabel(labels, conflict.repositoryId, language);
      keep.add(key);
      let panel = panels.get(key);
      if (panel === undefined) {
        panel = createConflictPanel({
          conflict,
          api,
          language,
          actions,
          repositoryLabel: label,
          showContext: true,
          headingLevel: 3,
          confirm: (options) => confirmDialog.confirm(options),
          onPlanned: (planId) => {
            if (disposed) return;
            planDialog?.close();
            const opened = openPlanDialog(context, planId);
            planDialog = opened;
            void opened.closed.then(() => {
              if (planDialog === opened) planDialog = undefined;
            });
          },
          onAborted: () => {
            abortedPanel = key;
          },
        });
        panels.set(key, panel);
      } else panel.update(conflict, label);
      nodes.push(panel.element);
    }
    for (const [key, panel] of panels) {
      if (!keep.has(key)) {
        panel.dispose();
        panels.delete(key);
      }
    }
    const current = [...conflictsList.children];
    if (current.length !== nodes.length || nodes.some((node, i) => current[i] !== node)) {
      conflictsList.replaceChildren(...nodes);
    }
    // The aborted panel takes its focused button with it: the Conflicts heading, or, when the
    // last one took the section too, the activity log, where the abort shows.
    if (abortedPanel !== undefined && !keep.has(abortedPanel)) {
      abortedPanel = undefined;
      (shown ? conflictsSection.heading : activitySection.heading).focus();
    }
  }

  // --- the activity log -----------------------------------------------------------------------
  const entries = new Map<number, { key: string; node: HTMLElement }>();

  function buildEntry(entry: ReturnType<typeof approvals.activity>[number]): HTMLElement {
    const labels = repositoriesById();
    const li = el("li", "tracker-activity-entry");
    li.dataset.testid = "activity-entry";
    li.dataset.actionId = entry.actionId;
    const top = el("div", "tracker-activity-top");
    const time = el("time", "tracker-plan-muted", formatDateTime(entry.at));
    time.dateTime = entry.at;
    const transition = el("span", undefined, describeTransition(entry, language));
    transition.dataset.testid = "activity-transition";
    top.append(
      time,
      el("span", "tracker-plan-strong", describeKind(entry.kind, language)),
      transition,
      el("span", "tracker-plan-muted", describeActors(entry, language)),
    );
    li.append(top);
    const shownError = activityError(entry);
    if (shownError !== null) {
      const line = el("p", "tracker-activity-error", shownError);
      line.dataset.testid = "activity-error";
      li.append(line);
    }
    if (entry.outcome !== null) {
      li.append(el("p", undefined, entry.outcome.summary));
      // One line per repo for a send: what was opened or pushed there, or why it failed.
      if (entry.outcome.details.length > 0) {
        const list = el("ul", "tracker-plan-list");
        list.dataset.testid = "activity-outcome-details";
        for (const line of entry.outcome.details) list.append(el("li", undefined, line));
        li.append(list);
      }
    }
    // Spec 021: each branch the delete took, with Restore while the mirror keeps it.
    const took = deletedOf(entry);
    if (took.length > 0) {
      const list = el("ul", "tracker-activity-deleted");
      list.dataset.testid = "activity-deleted-branches";
      list.setAttribute("aria-label", MESSAGES.trackerCleanupUi(language).deletedHeading);
      syncDeletedBranches(list, new Map(), took, {
        language,
        formatDateTime,
        compact: true,
        onRestore: showRestore,
      });
      li.append(list);
    }
    if (entry.steps.length > 0) {
      const steps = el("ol", "tracker-activity-steps");
      steps.dataset.testid = "activity-steps";
      for (const step of entry.steps) {
        steps.append(el("li", undefined, `${stepKindLabel(step.kind, language)}: ${step.detail}`));
      }
      li.append(steps);
    }
    if (entry.prePushShas.length > 0) {
      const list = el("ul", "tracker-activity-pre-push");
      list.dataset.testid = "activity-pre-push";
      for (const prePush of entry.prePushShas) {
        const line = el("li");
        line.append(
          ltr("tracker-mono", repositoryLabel(labels, prePush.repositoryId, language)),
          document.createTextNode(" "),
          ltr("tracker-mono", prePush.branch),
          document.createTextNode(" "),
        );
        if (prePush.sha === null) {
          line.append(document.createTextNode(T.prePushNone));
        } else {
          // In full and selectable in one click: it is what restores the branch.
          const sha = el("code", "tracker-mono select-all");
          sha.dir = "ltr";
          sha.dataset.testid = "activity-pre-push-sha";
          sha.textContent = prePush.sha;
          line.append(
            document.createTextNode(`${T.prePushWasAt} `),
            sha,
            document.createTextNode(` ${T.prePushBefore}`),
          );
        }
        list.append(line);
      }
      li.append(list);
    }
    return li;
  }

  function renderActivity(): void {
    const state = approvals.activityState();
    const list = approvals.activity();
    showError(
      activityErrorSlot,
      state.error,
      T.activityLoadFailed,
      "activity-error-state",
      () => void approvals.loadActivity(),
    );
    noActions.hidden = !(state.lastLoadedAt !== undefined && list.length === 0);
    // Every activity load reads what was deleted again.
    if (state.lastLoadedAt !== undefined && state.lastLoadedAt !== deletedFor) {
      deletedFor = state.lastLoadedAt;
      void loadDeleted();
    }
    showError(
      deletedErrorSlot,
      deletedError,
      T.deletedLoadFailed,
      "activity-deleted-error",
      () => void loadDeleted(),
    );
    const labels = labelsKey();
    const keep = new Set<number>();
    const nodes: HTMLElement[] = [];
    for (const entry of list) {
      const key = JSON.stringify([entry, labels, deletedOf(entry)]);
      keep.add(entry.id);
      let kept = entries.get(entry.id);
      if (kept === undefined || kept.key !== key) {
        kept = { key, node: buildEntry(entry) };
        entries.set(entry.id, kept);
      }
      nodes.push(kept.node);
    }
    for (const id of [...entries.keys()]) if (!keep.has(id)) entries.delete(id);
    activityList.hidden = nodes.length === 0;
    const current = [...activityList.children];
    if (current.length !== nodes.length || nodes.some((node, i) => current[i] !== node)) {
      activityList.replaceChildren(...nodes);
    }
  }

  function render(): void {
    if (disposed) return;
    renderQueue();
    renderConflicts();
    renderActivity();
  }

  const unsubscribe = actions.subscribe(render);

  async function reloadAll(): Promise<void> {
    // Off screen (PT unmounted it), a sync reads nothing here: the hub's action events keep the
    // queue (the badge) and the conflicts fresh, and the view reloads this screen when it is
    // shown again.
    if (disposed || !visible) return;
    render();
    await Promise.all([approvals.loadQueue(), approvals.loadActivity(), conflicts.load()]);
  }

  void reloadAll();

  return {
    element: root,
    reload: reloadAll,
    show(next) {
      if (next.screen !== "approvals") return;
      visible = true;
      highlight = next.highlight;
      // A jump is a fresh visit: its request is brought into view again.
      if (highlight !== undefined) scrolledTo = undefined;
      render();
    },
    // Other screens need only the queue on an action event.
    hide() {
      visible = false;
      approvals.releaseActivity();
    },
    dispose() {
      disposed = true;
      unsubscribe();
      approvals.releaseActivity();
      confirmDialog.close();
      planDialog?.close();
      planDialog = undefined;
      restoreDialog?.close();
      restoreDialog = undefined;
      for (const panel of panels.values()) panel.dispose();
      panels.clear();
    },
  };
};
