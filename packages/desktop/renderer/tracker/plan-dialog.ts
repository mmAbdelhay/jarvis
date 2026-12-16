// The plan dialog (P4 T5; PT components/approvals/plan/plan-dialog.vue and composables/approvals/
// use-plan-dialog.ts; catalog §4.10): one plan's steps and who they run as, its expiry (a 15 s
// clock re-checks it), Confirm (never by itself; a delete needs the typed count only Cleanup's
// dialog passes), then the action it became, followed through the route's action events until it
// settles. A run stopped on a conflict shows that action's kept conflicts; a panel's Continue…
// swaps the dialog over to the continue plan. Cancel or closing leaves the plan to expire.
//
// API, for the screens' action buttons (T6): `openPlanDialog(context, planId, options)` mounts and
// opens it at once and returns a handle: `closed` settles with the action Confirm made (its last
// read state) or null when nothing was confirmed; `refresh()` re-checks Confirm after the caller's
// `extra` content (the typed count) changed; `close()` closes it as Cancel would. Cleanup's delete
// and restore dialogs (cleanup-dialogs.ts) are this dialog with their own `view` (title, words,
// the plan's rows in place of its details, the result's rows); the restore opens it with no plan
// id and its `makePlan`, so the plan is made inside it (PT use-restore-branch.ts).
//
// Stale answers are dropped with tickets (the open, each plan read, each action read). No
// innerHTML: steps, branches and messages come from git, GitHub and core.
import type {
  Action,
  ActionPlan,
  ActionState,
  TrackerError,
  TrackerResult,
} from "@jarvis/core/tracker";
import { createModal } from "../collab-modal.js";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerActionChange } from "../../src/tracker-action-events.js";
import type { TrackerViewApi } from "../tracker-view.js";
import type { ConfirmOptions } from "./confirm-dialog.js";
import { createConflictPanel, type ConflictPanel } from "./conflict-panel.js";
import { el } from "./dom.js";
import { createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import { call, sameError } from "./ipc.js";
import {
  describeActionResult,
  describeKind,
  describePlanTarget,
  isPlanExpired,
  planStateLabel,
  repositoryLabel,
} from "./lib/approvals/approval-display.js";
import { conflictsOfAction } from "./lib/approvals/conflict-display.js";
import { deletionCount } from "./lib/cleanup/branch-deletion.js";
import { planTargetNode, renderPlanDetails } from "./plan-details.js";
import type { ScreenContext } from "./screens.js";

/** The bridge calls the dialog and its conflict panels make. */
export type PlanDialogApi = Pick<
  TrackerViewApi,
  | "trackerGetPlan"
  | "trackerConfirmPlan"
  | "trackerGetAction"
  | "trackerPlanAction"
  | "trackerAbortConflict"
>;

/** How often the expiry is checked again while the dialog is open. */
export const CLOCK_TICK_MS = 15_000;

export type PlanDialogOptions = {
  /**
   * The number of branches the user typed, which a `delete-branches` plan needs (spec 021); null
   * while it isn't a number. Only the delete dialog passes it, so no other dialog confirms a delete.
   */
  typedCount?: () => number | null;
  /** The caller's own content above the buttons (the typed-count field); refresh() after it changes. */
  extra?: HTMLElement;
  /** Where the dialog mounts; default document.body. */
  host?: HTMLElement;
  /** A dialog of its own over the same flow (Cleanup's delete and restore). */
  view?: PlanDialogView;
  /** With no plan id: makes the plan inside the dialog first (the restore's planAction). */
  makePlan?: () => Promise<TrackerResult<ActionPlan>>;
  /** Where focus goes on close when the control that opened it is gone (the screen's heading). */
  fallbackFocus?: () => HTMLElement | null;
};

/** What the dialog shows, for a view's own parts (its `extra`) to follow. */
export type PlanDialogState = {
  plan: ActionPlan | null;
  result: Action | null;
  expired: boolean;
};

/**
 * Cleanup's own dialogs (PT delete-branches-dialog.vue, restore-branch-dialog.vue) over this
 * dialog's plan reads, Confirm, expiry clock and action following.
 */
export type PlanDialogView = {
  /** Prefix of every test id ("delete" → delete-dialog, delete-confirm, …); default "plan". */
  testid: string;
  className?: string;
  title(plan: ActionPlan | null): string | Node;
  description: string;
  /** Under the description, whatever the plan's state (the restore's branch and commit). */
  lead?: HTMLElement;
  /** In place of the plan's details. */
  details(plan: ActionPlan): readonly Node[];
  /** The expired notice: an alert with a title, or a line without one. */
  expired: { title?: string; text: string };
  alreadyState?(state: string): string;
  /** False: no "Expires …" line, the view's own extra says it (the delete's count hint). */
  expiryLine?: boolean;
  confirmLabel(plan: ActionPlan | null): string;
  confirmingLabel: string;
  destructive?: boolean;
  confirmErrorTitle: string;
  /** With `makePlan`: the words while it plans and its failure's title. */
  planning?: string;
  planErrorTitle?: string;
  /** In place of the outcome's lines under the result. */
  resultDetails?(plan: ActionPlan | null, action: Action): readonly Node[];
  /** After each redraw, with what it shows. */
  onRender?(state: PlanDialogState): void;
};

export type PlanDialogHandle = {
  /** The action Confirm made, as last read, once the dialog closes; null when none was made. */
  readonly closed: Promise<Action | null>;
  /** Re-checks whether Confirm may run (the caller's typed count changed). */
  refresh(): void;
  /** Closes it as Cancel would. */
  close(): void;
};

let opened = 0;

export function openPlanDialog(
  context: Pick<ScreenContext, "api" | "language" | "actions" | "navigate" | "settings">,
  planId: string | null,
  options: PlanDialogOptions = {},
): PlanDialogHandle {
  const { view } = options;
  const prefix = view?.testid ?? "plan";
  const tid = (name: string): string => `${prefix}-${name}`;
  const api: PlanDialogApi = context.api;
  const { language, actions } = context;
  const T = MESSAGES.trackerApprovalsUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };
  const repositoriesById = new Map(
    (context.settings()?.repositories ?? []).map((repository) => [repository.id, repository]),
  );
  const labelOf = (id: string | undefined): string =>
    repositoryLabel(repositoriesById, id, language);

  // --- state (PT use-plan-dialog.ts) ----------------------------------------------------------
  let shownPlanId = planId;
  /** The makePlan call runs; `planError` is its failure (no plan was made). */
  let making = false;
  let planError: TrackerError | undefined;
  let plan: ActionPlan | null = null;
  let error: TrackerError | undefined;
  let result: Action | null = null;
  let confirming = false;
  let confirmError: TrackerError | undefined;
  let now = Date.now();
  /** An abort from a panel here is read out inside the dialog too: outside it is hidden. */
  let abortedHere = false;
  /** The aborted panel's key, until it is gone and focus has moved to the result. */
  let abortedPanel: string | undefined;
  let isClosed = false;
  // Each counter drops answers to calls a newer call (or the continue's plan) overtook.
  let opening = 0;
  let planRead = 0;
  let actionRead = 0;

  const expired = (): boolean => plan !== null && isPlanExpired(plan, now);
  /** A delete's typed count, once it matches the plan; undefined for any other kind. */
  const confirmedCount = (): number | null | undefined => {
    if (plan?.kind !== "delete-branches") return undefined;
    const typed = options.typedCount?.() ?? null;
    return typed !== null && typed === deletionCount(plan) ? typed : null;
  };
  const canConfirm = (): boolean =>
    plan !== null &&
    plan.state === "planned" &&
    !plan.refused &&
    // A delete needs its typed count, which only the Cleanup screen asks for (spec 021).
    confirmedCount() !== null &&
    !expired() &&
    !confirming &&
    result === null;

  // --- elements -------------------------------------------------------------------------------
  opened += 1;
  const id = `tracker-plan-dialog-${opened}`;
  const scrim = el("div", "tracker-feature-scrim tracker-plan-scrim");
  scrim.hidden = true;
  const box = el(
    "div",
    `tracker-feature-dialog tracker-plan-dialog ${view?.className ?? ""}`.trim(),
  );
  box.dataset.testid = tid("dialog");
  const title = el("h2", "tracker-feature-dialog-title");
  title.id = `${id}-title`;
  box.setAttribute("aria-labelledby", title.id);
  const description = el("p", "tracker-plan-muted", view?.description ?? T.planDescription);
  if (view !== undefined) description.dataset.testid = tid("warning");
  description.id = `${id}-description`;
  box.setAttribute("aria-describedby", description.id);

  const main = el("div", "tracker-plan-main");
  const bodySlot = el("div", "tracker-plan-body");
  const confirmErrorSlot = el("div");
  // Always present, so screen readers announce the result appearing.
  const resultRegion = el("div", "tracker-plan-result-region");
  resultRegion.dataset.testid = tid("result-region");
  resultRegion.setAttribute("role", "status");
  resultRegion.tabIndex = -1;
  const resultSlot = el("div");
  const announcement = el("p", "sr-only");
  announcement.dataset.testid = tid("conflict-announcement");
  resultRegion.append(resultSlot, announcement);
  // Outside the live region: its buttons and path aren't announced on every change.
  const conflictsSlot = el("div", "tracker-plan-conflicts");
  const conflictsErrorSlot = el("div");
  const footer = el("div", "tracker-feature-actions");
  const cancelButton = el("button", "tracker-btn tracker-btn--ghost");
  cancelButton.type = "button";
  cancelButton.dataset.testid = tid("cancel");
  cancelButton.addEventListener("click", () => modal.hide());
  const confirmButton = el(
    "button",
    view?.destructive === true
      ? "tracker-btn tracker-btn--danger"
      : "tracker-btn tracker-btn--primary",
  );
  confirmButton.type = "button";
  confirmButton.dataset.testid = tid("confirm");
  confirmButton.addEventListener("click", () => void confirm());
  footer.append(cancelButton, confirmButton);
  main.append(
    ...(view?.lead === undefined ? [] : [view.lead]),
    bodySlot,
    confirmErrorSlot,
    resultRegion,
    conflictsSlot,
    conflictsErrorSlot,
    ...(options.extra === undefined ? [] : [options.extra]),
    footer,
  );

  // A panel's Abort… asks here, inside this dialog: a second modal would close this one.
  const question = el("div", "tracker-plan-question");
  question.dataset.testid = tid("question");
  question.setAttribute("role", "group");
  question.hidden = true;
  box.append(title, description, main, question);
  scrim.append(box);

  let resolveClosed: (action: Action | null) => void = () => {};
  const closed = new Promise<Action | null>((resolve) => {
    resolveClosed = resolve;
  });

  const modal = createModal({
    host: scrim,
    dialog: box,
    hostKey: "tracker-plan-dialog",
    onClose: () => finish(),
    ...(options.fallbackFocus === undefined ? {} : { fallbackFocus: options.fallbackFocus }),
  });
  // PT AlertDialog: nothing runs until the user confirms (createModal sets "dialog").
  box.setAttribute("role", "alertdialog");

  let answerQuestion: ((yes: boolean) => void) | undefined;
  function ask(asked: ConfirmOptions): Promise<boolean> {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const heading = el("h3", "tracker-feature-dialog-title", asked.title);
    heading.id = `${id}-question`;
    question.setAttribute("aria-labelledby", heading.id);
    const no = el("button", "tracker-btn tracker-btn--ghost", T.cancel);
    no.type = "button";
    no.dataset.testid = tid("question-cancel");
    const yes = el(
      "button",
      asked.destructive === true
        ? "tracker-btn tracker-btn--danger"
        : "tracker-btn tracker-btn--primary",
      asked.confirm,
    );
    yes.type = "button";
    yes.dataset.testid = tid("question-confirm");
    const buttons = el("div", "tracker-feature-actions");
    buttons.append(no, yes);
    question.replaceChildren(
      heading,
      ...asked.body.map((part) => (typeof part === "string" ? el("p", undefined, part) : part)),
      buttons,
    );
    main.hidden = true;
    question.hidden = false;
    return new Promise((resolve) => {
      const settle = (answer: boolean): void => {
        answerQuestion = undefined;
        question.hidden = true;
        question.replaceChildren();
        main.hidden = false;
        // Back on the control that asked, while it is still there; the abort then moves it on.
        if (opener?.isConnected === true) opener.focus();
        resolve(answer);
      };
      answerQuestion = settle;
      no.addEventListener("click", () => settle(false));
      yes.addEventListener("click", () => settle(true));
      no.focus();
    });
  }

  // --- loading --------------------------------------------------------------------------------
  /** PT use-restore-branch.ts: the plan is made here, then read like any other. */
  async function makeThenLoad(make: () => Promise<TrackerResult<ActionPlan>>): Promise<void> {
    const openedAt = opening;
    making = true;
    planError = undefined;
    render();
    const made = await call(make);
    if (openedAt !== opening || isClosed) return;
    making = false;
    if (made.ok) {
      shownPlanId = made.value.planId;
      await load();
      return;
    }
    planError = made.error;
    render();
  }

  async function load(): Promise<void> {
    const asked = shownPlanId;
    if (asked === null) return;
    planRead += 1;
    const ticket = planRead;
    now = Date.now();
    render();
    const read = await call(() => api.trackerGetPlan(asked));
    if (ticket !== planRead || isClosed) return;
    if (read.ok) {
      plan = read.value;
      error = undefined;
    } else {
      error = read.error;
    }
    render();
  }

  /** A continue's plan in place of this one: every answer meant for the old one is dropped. */
  function showPlan(next: string): void {
    making = false;
    planError = undefined;
    opening += 1;
    planRead += 1;
    actionRead += 1;
    shownPlanId = next;
    plan = null;
    result = null;
    error = undefined;
    confirming = false;
    confirmError = undefined;
    abortedHere = false;
    void load();
  }

  /** Reads the action again; `fallback` is shown when the read fails. */
  async function refreshAction(actionId: string, fallback: ActionState | null): Promise<void> {
    actionRead += 1;
    const ticket = actionRead;
    const read = await call(() => api.trackerGetAction(actionId));
    if (ticket !== actionRead || isClosed) return;
    if (read.ok) {
      if (result?.actionId === read.value.actionId) setResult(read.value);
    } else if (fallback !== null && result?.actionId === actionId) {
      setResult({ ...result, state: fallback });
    }
    render();
  }

  function setResult(next: Action): void {
    const wasConflict = result?.state === "conflict";
    result = next;
    // The run stopped on a conflict while the dialog shows it: read its kept parts.
    if (next.state === "conflict" && !wasConflict) void actions.conflicts.load();
  }

  async function confirm(): Promise<void> {
    const asked = shownPlanId;
    if (!canConfirm() || asked === null) return;
    const openedAt = opening;
    const count = confirmedCount();
    confirming = true;
    confirmError = undefined;
    render();
    const answer = await call(() =>
      count === undefined || count === null
        ? api.trackerConfirmPlan(asked)
        : api.trackerConfirmPlan(asked, count),
    );
    if (openedAt !== opening || isClosed) return;
    if (answer.ok) {
      setResult(answer.value);
      confirming = false;
      // Confirm goes with the result (and a disabled one may have dropped focus already): focus
      // moves to the result first, so it never falls to the page behind the dialog.
      const active = document.activeElement;
      if (active === confirmButton || !box.contains(active)) resultRegion.focus();
      render();
      // A completion event may have come before this reply, while nothing was followed yet.
      if (answer.value.state === "approved" || answer.value.state === "running") {
        await refreshAction(answer.value.actionId, null);
      }
      return;
    }
    confirmError = answer.error;
    // Core may have just marked it expired; show that instead of a stale plan. Confirm stays
    // locked until the plan read settles (PT use-plan-dialog.ts:152-163).
    await load();
    if (openedAt !== opening || isClosed) return;
    confirming = false;
    render();
  }

  // --- drawing --------------------------------------------------------------------------------
  let bodyKey: string | undefined;
  let shownConfirmError: TrackerError | undefined;
  let resultKey: string | undefined;
  let conflictsKey: string | undefined;
  let shownConflictsError: TrackerError | undefined;
  const panels = new Map<string, ConflictPanel>();

  function renderBody(): void {
    const isExpired = expired();
    // Keyed by what it shows: the role="alert" error box stays while the same error stands.
    const key = JSON.stringify(
      plan === null
        ? (planError ?? error ?? (making ? "making" : "loading"))
        : [plan, isExpired, result === null],
    );
    if (key === bodyKey) return;
    bodyKey = key;
    if (plan === null && planError !== undefined) {
      const box2 = createErrorState({
        error: planError,
        title: view?.planErrorTitle ?? T.planLoadFailed,
        language,
      });
      box2.dataset.testid = tid("plan-error");
      bodySlot.replaceChildren(box2);
      return;
    }
    if (plan === null && making && view?.planning !== undefined) {
      const line = el("p", "tracker-plan-muted", view.planning);
      line.dataset.testid = tid("planning");
      bodySlot.replaceChildren(line);
      return;
    }
    if (plan === null && error !== undefined) {
      const box2 = createErrorState({
        error,
        title: T.planLoadFailed,
        onRetry: () => void load(),
        language,
      });
      box2.dataset.testid = tid("load-error");
      bodySlot.replaceChildren(box2);
      return;
    }
    if (plan === null) {
      const loading = el("div", "tracker-plan-loading");
      loading.append(
        el("span", "sr-only", T.planLoading),
        el("div", "tracker-skeleton tracker-skeleton--block"),
      );
      bodySlot.replaceChildren(loading);
      return;
    }
    const nodes: Node[] =
      view === undefined
        ? [renderPlanDetails(plan, { language, repositoryLabel: labelOf, headingLevel: 3 })]
        : [...view.details(plan)];
    const expiredTitle = view === undefined ? T.planExpiredTitle : view.expired.title;
    if (isExpired && expiredTitle === undefined) {
      const line = el("p", "tracker-plan-bad", view?.expired.text ?? T.planExpiredText);
      line.dataset.testid = tid("expired");
      nodes.push(line);
    } else if (isExpired) {
      const alert = el("div", "tracker-alert tracker-alert--bad");
      alert.dataset.testid = tid("expired");
      const text = el("div", "tracker-alert-body");
      text.append(
        el("strong", "tracker-alert-title", expiredTitle ?? T.planExpiredTitle),
        el("p", undefined, view?.expired.text ?? T.planExpiredText),
      );
      alert.append(icon("clock", 16, "tracker-alert-icon"), text);
      nodes.push(alert);
    } else if (result === null && plan.state !== "planned") {
      const label = planStateLabel(plan.state, language);
      const line = el(
        "p",
        "tracker-plan-muted",
        view?.alreadyState?.(label) ?? T.planAlready(label),
      );
      line.dataset.testid = tid("state");
      nodes.push(line);
    } else if (result === null && view?.expiryLine !== false) {
      const line = el("p", "tracker-plan-muted", T.planExpires(formatDateTime(plan.expiresAt)));
      line.dataset.testid = tid("expiry");
      nodes.push(line);
    }
    bodySlot.replaceChildren(...nodes);
  }

  function renderResult(): void {
    // The plan too: a view's result rows are the plan's branches.
    const key = JSON.stringify([result, view?.resultDetails === undefined ? null : plan]);
    if (key === resultKey) return;
    resultKey = key;
    if (result === null) {
      resultSlot.replaceChildren();
      return;
    }
    const shown = result;
    const text = describeActionResult(shown, language);
    const alert = el(
      "div",
      `tracker-alert ${shown.state === "failed" ? "tracker-alert--bad" : "tracker-alert--info"}`,
    );
    alert.dataset.testid = tid("result");
    alert.dataset.state = shown.state;
    const content = el("div", "tracker-alert-body");
    content.append(el("strong", "tracker-alert-title", text.title));
    if (text.detail !== null && text.detail !== "") content.append(el("p", undefined, text.detail));
    if (view?.resultDetails !== undefined) {
      content.append(...view.resultDetails(plan, shown));
    } else if (shown.outcome !== null && shown.outcome.details.length > 0) {
      const list = el("ul", "tracker-plan-list");
      list.dataset.testid = tid("result-details");
      for (const line of shown.outcome.details) list.append(el("li", undefined, line));
      content.append(list);
    }
    if (shown.state === "awaiting-approval") {
      const link = el("a", "tracker-plan-link", T.openInApprovals);
      link.href = "#tracker/approvals";
      link.dataset.testid = tid("result-approvals");
      link.addEventListener("click", (event) => {
        event.preventDefault();
        modal.hide();
        context.navigate("approvals", { highlight: shown.actionId });
      });
      content.append(link);
    }
    alert.append(content);
    resultSlot.replaceChildren(alert);
  }

  function renderConflicts(): void {
    const shownConflicts =
      result?.state === "conflict"
        ? conflictsOfAction(actions.conflicts.conflicts(), result.actionId)
        : [];
    const key = JSON.stringify(shownConflicts);
    if (key !== conflictsKey) {
      conflictsKey = key;
      const keep = new Set<string>();
      const nodes: HTMLElement[] = [];
      for (const conflict of shownConflicts) {
        // By the conflict, not its read: a newer read (a reload mid-Continue…) updates the panel.
        const panelKey = JSON.stringify([conflict.actionId, conflict.repositoryId]);
        keep.add(panelKey);
        let panel = panels.get(panelKey);
        if (panel === undefined) {
          const made: ConflictPanel = createConflictPanel({
            conflict,
            api,
            language,
            actions,
            repositoryLabel: labelOf(conflict.repositoryId),
            headingLevel: 3,
            confirm: ask,
            onPlanned: (next) => showPlan(next),
            onAborted: () => {
              abortedHere = true;
              // A reload may have taken the panel first: its button went with it.
              if (panels.get(panelKey) === made) abortedPanel = panelKey;
              else if (!isClosed) resultRegion.focus();
            },
          });
          panel = made;
          panels.set(panelKey, panel);
        } else panel.update(conflict, labelOf(conflict.repositoryId));
        nodes.push(panel.element);
      }
      for (const [panelKey, panel] of panels) {
        if (!keep.has(panelKey)) {
          panel.dispose();
          panels.delete(panelKey);
        }
      }
      const current = [...conflictsSlot.children];
      if (current.length !== nodes.length || nodes.some((node, i) => current[i] !== node)) {
        conflictsSlot.replaceChildren(...nodes);
      }
      // An aborted panel takes its focused button with it: the result, which stays, gets focus.
      if (abortedPanel !== undefined && !keep.has(abortedPanel)) {
        abortedPanel = undefined;
        resultRegion.focus();
      }
    }
    const conflictsError =
      result?.state === "conflict" ? actions.conflicts.state().error : undefined;
    if (!sameError(conflictsError, shownConflictsError)) {
      shownConflictsError = conflictsError;
      if (conflictsError === undefined) conflictsErrorSlot.replaceChildren();
      else {
        const box2 = createErrorState({
          error: conflictsError,
          title: T.conflictsLoadFailed,
          onRetry: () => void actions.conflicts.load(),
          language,
        });
        box2.dataset.testid = tid("conflicts-error");
        conflictsErrorSlot.replaceChildren(box2);
      }
    }
    const said = abortedHere ? actions.conflicts.announcement() : "";
    if (announcement.textContent !== said) announcement.textContent = said;
  }

  function render(): void {
    if (isClosed) return;
    if (view !== undefined) {
      const shownTitle = view.title(plan);
      if (typeof shownTitle === "string") {
        if (title.textContent !== shownTitle) title.textContent = shownTitle;
      } else title.replaceChildren(shownTitle);
    } else {
      title.replaceChildren(
        document.createTextNode(
          plan === null ? T.planTitleLoading : T.planTitle(describeKind(plan.kind, language)),
        ),
      );
      const target = plan === null ? null : describePlanTarget(plan, language);
      if (target !== null) {
        const span = planTargetNode(target, language);
        span.dataset.testid = tid("target");
        title.append(document.createTextNode(" · "), span);
      }
    }
    renderBody();
    if (!sameError(confirmError, shownConfirmError)) {
      shownConfirmError = confirmError;
      if (confirmError === undefined) confirmErrorSlot.replaceChildren();
      else {
        const box2 = createErrorState({
          error: confirmError,
          title: view?.confirmErrorTitle ?? T.confirmFailed,
          language,
        });
        box2.dataset.testid = tid("confirm-error");
        confirmErrorSlot.replaceChildren(box2);
      }
    }
    renderResult();
    renderConflicts();
    cancelButton.textContent = result === null ? T.cancel : T.close;
    // Gone once there is a result (PT v-if).
    if (result === null && confirmButton.parentElement !== footer) footer.append(confirmButton);
    else if (result !== null) confirmButton.remove();
    const confirmText = confirming
      ? (view?.confirmingLabel ?? T.confirming)
      : (view?.confirmLabel(plan) ?? T.confirm);
    if (confirmButton.textContent !== confirmText) confirmButton.textContent = confirmText;
    confirmButton.disabled = !canConfirm();
    view?.onRender?.({ plan, result, expired: expired() });
  }

  // --- live -----------------------------------------------------------------------------------
  const clock = setInterval(() => {
    now = Date.now();
    render();
  }, CLOCK_TICK_MS);
  // A running action finishes later; follow it while the dialog shows it.
  const stopFollowing = actions.onActionChanged((change: TrackerActionChange) => {
    if (result?.actionId === change.actionId) void refreshAction(change.actionId, change.state);
  });
  const stopStore = actions.subscribe(() => renderConflicts());

  function finish(): void {
    if (isClosed) return;
    isClosed = true;
    clearInterval(clock);
    stopFollowing();
    stopStore();
    answerQuestion?.(false);
    for (const panel of panels.values()) panel.dispose();
    panels.clear();
    scrim.remove();
    resolveClosed(result);
  }

  (options.host ?? document.body).append(scrim);
  render();
  // PT AlertDialog opens on Cancel, so a stray Enter never confirms.
  modal.show(cancelButton);
  if (shownPlanId !== null) void load();
  else if (options.makePlan !== undefined) void makeThenLoad(options.makePlan);

  return {
    closed,
    refresh: () => render(),
    close: () => {
      if (modal.isOpen()) modal.hide();
      else finish();
    },
  };
}
