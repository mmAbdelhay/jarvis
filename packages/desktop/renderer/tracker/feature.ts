// The feature page (P3 T3; catalog §4.5): PT views/feature/feature-view.vue with its store
// (stores/feature/feature-store.ts) and write composables (composables/feature/
// use-feature-writes.ts, use-feature-corrections.ts; composables/attention/
// use-suggestion-actions.ts). The parts live beside it: feature-header.ts (with the edit form and
// the holds), feature-members.ts (with the link form), feature-suggestions.ts,
// feature-environments.ts and feature-stack.ts.
//
// Loads: the detail and the status report side by side; an archived feature's status answers
// `conflict` and the detail still shows, any other failure fails the load. Only the latest load
// writes, and only while the workspace it was asked in is still open. A background reload keeps
// every unchanged node (the parts are keyed), focus and the open lists.
//
// Writes: one local correction at a time (an accept or dismiss counts); its error shows by its
// control, a success is announced in the page's live region; after either, the view reloads
// (settings, the attention count and every mounted screen, this one included). A `not-found` or
// `conflict` failure reloads first and says so. A write on a page opened by a branch or PR ref
// moves the address to the feature's id (context.replaceFeatureRef).
//
// Plans (P4 T6; PT composables/feature/use-send-to-environment.ts): Send to {env}, Sync copy, a
// kept conflict's Continue…, Merge next and Rebase each plan through core by the feature's id,
// then open the plan dialog (plan-dialog.ts); planning runs nothing, only the dialog's Confirm
// does. One plan at a time; a failed plan says why next to its button (role="alert"). The kept
// conflicts are the route's (context.actions), read on mount and kept current by the action
// events; once a run ends the view reloads this page. No innerHTML: titles, branch names and
// commit subjects come from git.
import type {
  ActionTarget,
  FeatureDetail,
  FeatureMember,
  FeatureStatusReport,
  OpenSuggestion,
  TrackerError,
  TrackerResult,
  UnlinkResult,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { createModal } from "../collab-modal.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el, ltr } from "./dom.js";
import { call } from "./ipc.js";
import { createEnvironments } from "./feature-environments.js";
import { createHeader } from "./feature-header.js";
import type { UnassignedState } from "./feature-link-form.js";
import { createMembers } from "./feature-members.js";
import {
  ARCHIVE_KEY,
  type ConfirmOptions,
  EDIT_KEY,
  type FeatureCorrections,
  type FeatureWriteError,
  holdKey,
  LINK_KEY,
  type PartContext,
  placeChildren,
  releaseKey,
  uid,
  unlinkKey,
} from "./feature-parts.js";
import { createStacks } from "./feature-stack.js";
import { createSuggestions, type SuggestionActions } from "./feature-suggestions.js";
import { createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import { repositoryLabel } from "./lib/approvals/approval-display.js";
import { describeSuggestionError, RELOAD_ON_ERROR } from "./lib/attention/attention-display.js";
import {
  type CorrectionAction,
  describeCorrectionError,
  describeRelease,
  describeUnlink,
} from "./lib/feature/correction-display.js";
import { linkOptions } from "./lib/feature/member-link.js";
import { describeSendError, describeSyncError, syncKey } from "./lib/feature/send-display.js";
import { describeStackPlanError, mergeNextKey, rebaseKey } from "./lib/feature/stack-display.js";
import { describeStatusReadError } from "./lib/feature/status-detail-display.js";
import { openPlanDialog, type PlanDialogApi, type PlanDialogHandle } from "./plan-dialog.js";
import type { ScreenFactory, TrackerScreen } from "./screens.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type FeatureApi = Pick<
  TrackerViewApi,
  | "trackerGetFeature"
  | "trackerGetFeatureStatus"
  | "trackerUpdateFeature"
  | "trackerLink"
  | "trackerUnlink"
  | "trackerAcceptSuggestion"
  | "trackerDismissSuggestion"
  | "trackerArchiveFeature"
  | "trackerSetHold"
  | "trackerReleaseHold"
  | "trackerListUnassigned"
> &
  PlanDialogApi;

const SKELETONS = ["tracker-skeleton--title", "tracker-skeleton--block", "tracker-skeleton--tall"];

const branchOf = (suggestion: OpenSuggestion): string =>
  JSON.stringify([suggestion.repositoryId, suggestion.branchName]);

export const createFeatureScreen: ScreenFactory = (context, route): TrackerScreen => {
  const api: FeatureApi = context.api;
  const { language } = context;
  const F = MESSAGES.trackerFeatureScreenUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };
  /** The ref in the address; a write moves it to the feature's id. */
  let reference = route.screen === "feature" ? route.ref : "";

  // --- the view's settings ------------------------------------------------------------------
  const workspaceNow = (): string | undefined => context.settings()?.openWorkspaceId;
  const repositoryName = (id: string): string => {
    const found = context.settings()?.repositories.find((repository) => repository.id === id);
    return found === undefined ? id : `${found.owner}/${found.name}`;
  };
  /** The `owner/name:branch` core's link and unlink take; null without the repo loaded. */
  const memberReference = (repositoryId: string, branchName: string): string | null => {
    const found = context.settings()?.repositories.find(({ id }) => id === repositoryId);
    return found === undefined ? null : `${found.owner}/${found.name}:${branchName}`;
  };

  // --- the feature (PT feature store) -------------------------------------------------------
  let detail: FeatureDetail | undefined;
  let report: FeatureStatusReport | undefined;
  /** Why the status is missing while the detail shows, e.g. an archived feature. */
  let statusError: TrackerError | undefined;
  let error: TrackerError | undefined;
  let loading = false;
  let loadSeq = 0;
  let lastLoad: Promise<void> = Promise.resolve();
  let disposed = false;
  /** Open lists by panel key, kept across reloads (a new ref is a new screen). */
  const panels = new Map<string, boolean>();

  // A feature of another workspace uses its own workspace's environments, which its status
  // lists in promotion order.
  const environmentNames = (): string[] => {
    const read = context.settings();
    if (report !== undefined && detail?.workspaceId !== read?.openWorkspaceId) {
      return report.status.environments.map(({ environment }) => environment);
    }
    return (read?.environments ?? []).map(({ name }) => name);
  };

  // --- the writes (PT use-feature-writes + use-suggestion-actions) ---------------------------
  let pending: string | null = null;
  let errors = new Map<string, FeatureWriteError>();
  let announcement = "";
  /** Moves when the page shows another feature, so an old write can't report on the new one. */
  let generation = 0;
  let shownId: string | undefined;
  /** Suggestion id to its branch key, for every accept or dismiss in flight. */
  const suggestionPending = new Map<number, string>();
  const suggestionErrors = new Map<number, string>();
  let shownSuggestions = "";

  const isBusy = (): boolean => pending !== null || suggestionPending.size > 0;

  /** The view's reload (settings, attention, every screen, this one), then this page's load. */
  async function reloadAfterWrite(): Promise<void> {
    const mark = loadSeq;
    await context.reloadSettings();
    if (disposed) return;
    if (loadSeq === mark) await reloadAll();
    else await lastLoad;
  }

  async function run<Value>(
    key: string,
    action: CorrectionAction,
    write: (featureId: string) => Promise<TrackerResult<Value>>,
    announce: (value: Value) => string,
  ): Promise<boolean> {
    const id = detail?.id;
    if (id === undefined || isBusy()) return false;
    const address = reference;
    const started = generation;
    const current = (): boolean => !disposed && generation === started;
    pending = key;
    // One write at a time, so an older error is stale once another starts.
    errors = new Map();
    announcement = "";
    render();
    const result = await call(() => write(id));
    if (!current()) return false;
    if (!result.ok) {
      let reloaded = false;
      // The store changed under us (gone, archived, unlinked): show what it holds now.
      if (RELOAD_ON_ERROR.has(result.error.kind)) {
        await reloadAfterWrite();
        reloaded = error === undefined;
      }
      if (current()) {
        errors.set(key, {
          message: describeCorrectionError(action, result.error, reloaded, language),
          error: result.error,
        });
        pending = null;
        render();
      }
      return false;
    }
    announcement = announce(result.value);
    // A branch or PR in the address can stop naming the feature after a write; its id never does.
    if (address !== id && reference === address) {
      reference = id;
      context.replaceFeatureRef(id);
    }
    await reloadAfterWrite();
    if (!current()) return false;
    pending = null;
    render();
    return true;
  }

  const missingRepository = <Value>(branchName: string): Promise<TrackerResult<Value>> =>
    Promise.resolve({
      ok: false,
      error: { kind: "other", message: F.repositoryNotLoaded(branchName) },
    });

  const corrections: FeatureCorrections = {
    isBusy,
    isPending: (key) => pending === key,
    errorFor: (key) => errors.get(key) ?? null,
    clearError: (key) => {
      errors.delete(key);
    },
    saveEdit: (edit) =>
      run(
        EDIT_KEY,
        "edit",
        (id) => api.trackerUpdateFeature(id, edit),
        () => F.saved,
      ),
    setHold: (environment, note) =>
      run(
        holdKey(environment),
        "hold",
        (id) => api.trackerSetHold(id, environment, note),
        () => F.heldEnvironment(environment),
      ),
    releaseHold: (environment) =>
      run(
        releaseKey(environment),
        "release",
        (id) => api.trackerReleaseHold(id, environment),
        (result) => describeRelease(environment, result, language),
      ),
    unlink: (member) =>
      run<UnlinkResult>(
        unlinkKey(member),
        "unlink",
        (id) => {
          const ref = memberReference(member.repositoryId, member.branchName);
          return ref === null ? missingRepository(member.branchName) : api.trackerUnlink(ref, id);
        },
        (result) => describeUnlink(member.branchName, result.feature.id, result, language),
      ),
    link: (branch, choice) =>
      run<FeatureMember>(
        LINK_KEY,
        "link",
        (id) => {
          const ref = memberReference(branch.repositoryId, branch.name);
          return ref === null
            ? missingRepository(branch.name)
            : api.trackerLink(ref, id, choice.role, linkOptions(choice));
        },
        (member) => F.linked(branch.name, member.featureId),
      ),
    archive: () =>
      run(
        ARCHIVE_KEY,
        "archive",
        (id) => api.trackerArchiveFeature(id),
        (feature) => F.archived(feature.id),
      ),
  };

  async function runSuggestion(
    action: "accept" | "dismiss",
    suggestion: OpenSuggestion,
  ): Promise<void> {
    // PT use-suggestion-actions: an accept or dismiss waits for a local correction (both move the
    // same members) and for a write on its own branch; one on another branch runs beside it.
    if (suggestionBusy(suggestion)) return;
    const { id } = suggestion;
    suggestionPending.set(id, branchOf(suggestion));
    suggestionErrors.delete(id);
    announcement = "";
    render();
    const result: TrackerResult<unknown> = await (action === "accept"
      ? call(() => api.trackerAcceptSuggestion(id))
      : call(() => api.trackerDismissSuggestion(id)));
    if (disposed) return;
    if (result.ok) {
      announcement = action === "accept" ? F.accepted : F.dismissed;
      await reloadAfterWrite();
    } else {
      let reloaded = false;
      if (RELOAD_ON_ERROR.has(result.error.kind)) {
        await reloadAfterWrite();
        reloaded = error === undefined;
      }
      // Set after its own reload, so the error outlives that reload even if the item went.
      suggestionErrors.set(id, describeSuggestionError(action, result.error, reloaded, language));
    }
    suggestionPending.delete(id);
    render();
  }

  function suggestionBusy(suggestion: OpenSuggestion): boolean {
    return pending !== null || [...suggestionPending.values()].includes(branchOf(suggestion));
  }

  const suggestionActions: SuggestionActions = {
    isBusy: suggestionBusy,
    errorFor: (id) => suggestionErrors.get(id) ?? null,
    accept: (suggestion) => void runSuggestion("accept", suggestion),
    dismiss: (suggestion) => void runSuggestion("dismiss", suggestion),
  };

  // --- the plans (PT use-send-to-environment.ts) -------------------------------------------
  /** What is being planned: an environment for a send, else its key; or null. */
  let planning: string | null = null;
  let planErrors = new Map<string, string>();
  let planDialog: PlanDialogHandle | undefined;

  /** Opens the plan dialog on a plan made here or elsewhere (a conflict's continue). */
  function showPlan(planId: string): void {
    if (disposed) return;
    planDialog?.close();
    const opened = openPlanDialog(context, planId);
    planDialog = opened;
    void opened.closed.then(() => {
      if (planDialog === opened) planDialog = undefined;
    });
  }

  async function planThenShow(
    key: string,
    kind: string,
    target: (featureId: string) => ActionTarget,
    describe: (error: TrackerError) => string,
  ): Promise<void> {
    const id = detail?.id;
    if (id === undefined || planning !== null || disposed) return;
    const started = generation;
    planning = key;
    planErrors = new Map();
    render();
    const plan = await call(() => api.trackerPlanAction(kind, target(id)));
    // Another feature shows now: an old plan never opens over it.
    if (disposed || started !== generation) return;
    planning = null;
    if (plan.ok) showPlan(plan.value.planId);
    else planErrors = new Map([[key, describe(plan.error)]]);
    render();
  }

  const plans: PartContext["plans"] = {
    planning: () => planning,
    errorFor: (key) => planErrors.get(key) ?? null,
    send: (environment) =>
      void planThenShow(
        environment,
        "send-to-environment",
        (feature) => ({ feature, environment }),
        (failed) => describeSendError(environment, failed, language),
      ),
    // Always by id, which core resolves: the plan never widens to every drifted copy there.
    syncCopy: (environment, repositoryId) =>
      void planThenShow(
        syncKey(environment, repositoryId),
        "sync-copy",
        (feature) => ({ feature, environment, repositories: [repositoryId] }),
        (failed) => describeSyncError(failed, language),
      ),
    // Core picks the node, or says why none can go.
    mergeNext: (repositoryId) =>
      void planThenShow(
        mergeNextKey(repositoryId),
        "merge-stack-next",
        (feature) => ({ feature, repositories: [repositoryId] }),
        (failed) => describeStackPlanError("merge", failed, language),
      ),
    rebase: (repositoryId, branch) =>
      void planThenShow(
        rebaseKey(repositoryId, branch),
        "rebase-stack-child",
        (feature) => ({ feature, repository: repositoryId, branch }),
        (failed) => describeStackPlanError("rebase", failed, language),
      ),
  };

  // --- the unassigned branches for the link form (PT unassigned store) ----------------------
  let unassignedRequested = false;
  let unassignedBranches: Awaited<ReturnType<FeatureApi["trackerListUnassigned"]>> | undefined;
  let unassignedLoading = false;
  let unassignedError: TrackerError | undefined;
  let unassignedSeq = 0;
  const unassigned: UnassignedState = {
    branches: () => (unassignedBranches?.ok === true ? unassignedBranches.value : []),
    loading: () => unassignedLoading,
    error: () => unassignedError,
    loaded: () => unassignedBranches?.ok === true,
    load: loadUnassigned,
  };

  async function loadUnassigned(): Promise<void> {
    unassignedRequested = true;
    const seq = ++unassignedSeq;
    const workspace = workspaceNow();
    unassignedLoading = true;
    render();
    const result = await call(() =>
      workspace === undefined
        ? api.trackerListUnassigned()
        : api.trackerListUnassigned({ workspace }),
    );
    if (disposed || seq !== unassignedSeq || workspace !== workspaceNow()) return;
    unassignedLoading = false;
    if (result.ok) {
      unassignedBranches = result;
      unassignedError = undefined;
    } else {
      unassignedError = result.error;
    }
    render();
  }

  // --- loading ------------------------------------------------------------------------------
  function takeShown(next: FeatureDetail): void {
    // A failed reload empties the page for a moment; only another feature counts as a change.
    if (shownId !== undefined && next.id !== shownId) {
      generation += 1;
      pending = null;
      errors = new Map();
      announcement = "";
      planning = null;
      planErrors = new Map();
      planDialog?.close();
    }
    shownId = next.id;
    // Errors of suggestions a reload took away stay only until the next change of the list.
    const ids = JSON.stringify(next.suggestions.map(({ id }) => id));
    if (ids !== shownSuggestions) {
      shownSuggestions = ids;
      const shown = new Set(next.suggestions.map(({ id }) => id));
      for (const id of [...suggestionErrors.keys()]) {
        if (!shown.has(id)) suggestionErrors.delete(id);
      }
    }
  }

  async function loadFeature(): Promise<void> {
    const seq = ++loadSeq;
    const asked = reference;
    const workspace = workspaceNow();
    loading = true;
    render();
    const [read, status] = await Promise.all([
      call(() => api.trackerGetFeature(asked)),
      call(() => api.trackerGetFeatureStatus(asked)),
    ]);
    if (disposed || seq !== loadSeq || workspace !== workspaceNow()) return;
    loading = false;
    // An archived feature has no status (core answers conflict); its detail still shows.
    const failed = !read.ok
      ? read.error
      : !status.ok && status.error.kind !== "conflict"
        ? status.error
        : undefined;
    if (failed !== undefined || !read.ok) {
      error = failed;
      detail = undefined;
      report = undefined;
      statusError = undefined;
    } else {
      takeShown(read.value);
      detail = read.value;
      report = status.ok ? status.value : undefined;
      statusError = status.ok ? undefined : status.error;
      error = undefined;
    }
    render();
  }

  /** Mount, a write, a push, a poll or a return to the page: the feature, and the link list. */
  function reloadAll(): Promise<void> {
    if (disposed) return Promise.resolve();
    lastLoad = Promise.all([
      loadFeature(),
      unassignedRequested ? loadUnassigned() : undefined,
    ]).then(() => undefined);
    return lastLoad;
  }

  // --- the confirmation dialog (PT ConfirmDialog) -------------------------------------------
  const scrim = el("div", "tracker-feature-scrim");
  scrim.hidden = true;
  const box = el("div", "tracker-feature-dialog");
  box.dataset.testid = "confirm-dialog";
  const boxTitle = el("h2", "tracker-feature-dialog-title");
  boxTitle.id = uid("dialog-title");
  box.setAttribute("aria-labelledby", boxTitle.id);
  const boxBody = el("div", "tracker-feature-dialog-body");
  boxBody.id = uid("dialog-body");
  box.setAttribute("aria-describedby", boxBody.id);
  const boxActions = el("div", "tracker-feature-actions");
  box.append(boxTitle, boxBody, boxActions);
  scrim.append(box);
  let answer: ((yes: boolean) => void) | undefined;
  const modal = createModal({
    host: scrim,
    dialog: box,
    hostKey: "tracker-feature-confirm",
    onClose: () => {
      const waiting = answer;
      answer = undefined;
      waiting?.(false);
    },
  });
  // PT AlertDialog: it interrupts to ask, so it's an alert dialog (createModal sets "dialog").
  box.setAttribute("role", "alertdialog");
  function confirm(options: ConfirmOptions): Promise<boolean> {
    boxTitle.textContent = options.title;
    boxBody.replaceChildren(
      ...options.body.map((line) => (typeof line === "string" ? el("p", undefined, line) : line)),
    );
    const yes = el(
      "button",
      options.destructive === true
        ? "tracker-btn tracker-btn--danger"
        : "tracker-btn tracker-btn--primary",
      options.confirm,
    );
    yes.type = "button";
    yes.dataset.testid = "confirm-action";
    yes.addEventListener("click", () => {
      const waiting = answer;
      answer = undefined;
      // Closing first hands focus back to the opener; the write then moves it where it belongs.
      modal.hide();
      waiting?.(true);
    });
    const no = el("button", "tracker-btn tracker-btn--ghost", F.cancel);
    no.type = "button";
    no.dataset.testid = "confirm-cancel";
    no.addEventListener("click", () => modal.hide());
    boxActions.replaceChildren(no, yes);
    return new Promise((resolve) => {
      answer = resolve;
      // PT AlertDialog opens on Cancel, so a stray Enter never confirms.
      modal.show(no);
    });
  }

  // --- the parts ----------------------------------------------------------------------------
  const parts: PartContext = {
    language,
    F,
    formatDateTime,
    repositoryName,
    corrections,
    panels,
    confirm,
    plans,
  };
  const header = createHeader(parts);
  const members = createMembers(parts, unassigned);
  const suggestions = createSuggestions(parts, suggestionActions);
  const environments = createEnvironments(parts, {
    api,
    actions: context.actions,
    repositoryLabel: (id) =>
      repositoryLabel(
        new Map(
          (context.settings()?.repositories ?? []).map((repository) => [repository.id, repository]),
        ),
        id,
        language,
      ),
    showPlan,
  });
  const stacks = createStacks(parts);

  // --- elements -----------------------------------------------------------------------------
  const root = el("div", "tracker-feature-screen");
  const article = el("article", "tracker-feature");
  const nav = el("nav", "tracker-feature-nav");
  nav.setAttribute("aria-label", F.breadcrumb);
  const back = el("a", "tracker-feature-back");
  back.href = "#tracker/matrix";
  back.dataset.testid = "back-to-matrix";
  back.append(icon("arrow-left", 16, "tracker-feature-back-icon"), el("span", undefined, F.back));
  back.addEventListener("click", (event) => {
    event.preventDefault();
    context.navigate("matrix");
  });
  nav.append(back);

  // Always present so screen readers announce the text changing, not a node appearing.
  // Successes are read out, not shown, so they don't push the page down; errors stay visible.
  const results = el("div", "tracker-feature-results");
  results.dataset.testid = "feature-results";
  results.setAttribute("role", "status");
  const announced = el("p", "sr-only");
  announced.dataset.testid = "feature-announcement";
  const orphaned = el("ul", "tracker-feature-orphaned");
  orphaned.dataset.testid = "feature-orphaned-errors";

  const body = el("div", "tracker-feature-body");
  article.append(nav, results, body);
  // The plan dialog mounts on the body, over the route (openPlanDialog).
  root.append(article, scrim);

  const errorBlock = el("div", "tracker-feature-failed");
  const errorTitle = el("h1", "tracker-feature-title");
  const errorSlot = el("div");
  errorBlock.append(errorTitle, errorSlot);
  let errorKey: string | undefined;

  const loadingBlock = el("div", "tracker-feature-loading");
  loadingBlock.dataset.testid = "feature-loading";
  const loadingTitle = el("h1", "sr-only");
  loadingBlock.append(loadingTitle);
  for (const size of SKELETONS) loadingBlock.append(el("div", `tracker-skeleton ${size}`));

  const workspaceLine = el("p", "tracker-feature-muted");
  workspaceLine.dataset.testid = "feature-workspace";
  let workspaceKey: string | undefined;
  const unavailable = el("p", "tracker-feature-unavailable");
  unavailable.dataset.testid = "status-unavailable";

  // --- drawing ------------------------------------------------------------------------------
  function renderResults(): void {
    const orphans = [...suggestionErrors].filter(
      ([id]) => !(detail?.suggestions ?? []).some((suggestion) => suggestion.id === id),
    );
    const key = JSON.stringify(orphans);
    if (orphaned.dataset.key !== key) {
      orphaned.dataset.key = key;
      orphaned.replaceChildren(...orphans.map(([, message]) => el("li", undefined, message)));
    }
    if (announced.textContent !== announcement) announced.textContent = announcement;
    placeChildren(results, [
      ...(announcement === "" ? [] : [announced]),
      ...(orphans.length > 0 ? [orphaned] : []),
    ]);
    results.classList.toggle("sr-only", orphans.length === 0);
  }

  function renderError(failure: TrackerError): void {
    // Not found names what wasn't found: a feature, or the repo or PR a ref named.
    const title =
      failure.kind !== "not-found"
        ? undefined
        : failure.entity === undefined || failure.entity === "feature"
          ? F.noFeatureMatches(reference)
          : F.noEntityMatches(failure.entity);
    const key = JSON.stringify([failure, title, reference]);
    if (key === errorKey) return;
    errorKey = key;
    errorTitle.replaceChildren(ltr("tracker-feature-mono", reference));
    errorSlot.replaceChildren(
      createErrorState({
        error: { ...failure, message: describeStatusReadError(failure, language) },
        ...(title === undefined ? {} : { title }),
        ...(failure.kind === "not-found" ? {} : { onRetry: () => void loadFeature() }),
        language,
      }),
    );
  }

  function renderWorkspace(shown: FeatureDetail): HTMLElement | undefined {
    const read = context.settings();
    const workspace = read?.workspaces.find(({ id }) => id === shown.workspaceId);
    if (read === undefined || workspace === undefined || read.workspaces.length < 2) {
      return undefined;
    }
    const open = workspace.id === read.openWorkspaceId;
    const label = context.trackerLabel?.(workspace) ?? workspace.name;
    const key = JSON.stringify([workspace, open, label]);
    if (key !== workspaceKey) {
      workspaceKey = key;
      workspaceLine.replaceChildren(
        document.createTextNode(`${F.workspace} `),
        strongName(label),
        ...(open ? [] : [document.createTextNode(` ${F.notOpenWorkspace}`)]),
      );
    }
    return workspaceLine;
  }

  /** A workspace name is the user's own text, in either script: isolated, its direction its own. */
  function strongName(name: string): HTMLElement {
    const strong = el("strong", "tracker-feature-strong");
    const isolated = el("bdi", undefined, name);
    isolated.dir = "auto";
    strong.append(isolated);
    return strong;
  }

  function render(): void {
    if (disposed) return;
    renderResults();
    const shown = detail;
    if (error !== undefined && shown === undefined) {
      renderError(error);
      placeChildren(body, [errorBlock]);
      return;
    }
    errorKey = undefined;
    if (shown === undefined) {
      if (loadingTitle.textContent !== F.loading(reference)) {
        loadingTitle.textContent = F.loading(reference);
      }
      placeChildren(body, loading ? [loadingBlock] : []);
      return;
    }
    const names = environmentNames();
    header.update(shown, reference, names);
    members.update(shown, names);
    suggestions.update(shown.id, shown.state, shown.suggestions);
    const blocks: HTMLElement[] = [];
    const line = renderWorkspace(shown);
    if (line !== undefined) blocks.push(line);
    blocks.push(header.element, members.element, suggestions.element);
    if (report !== undefined) {
      environments.update(report, shown.holds, shown.id);
      stacks.update(report.stackTrees);
      blocks.push(environments.element, stacks.element);
    } else if (statusError !== undefined) {
      const text =
        shown.state === "archived"
          ? F.statusArchived
          : F.statusFailed(describeStatusReadError(statusError, language));
      if (unavailable.textContent !== text) unavailable.textContent = text;
      blocks.push(unavailable);
    }
    placeChildren(body, blocks);
  }

  // Kept conflicts show on their environment's panel; the action events keep the list current.
  const stopConflicts = context.actions.subscribe(() => render());
  void context.actions.conflicts.load();
  void reloadAll();

  return {
    element: root,
    reload: reloadAll,
    dispose() {
      disposed = true;
      stopConflicts();
      environments.dispose();
      planDialog?.close();
      planDialog = undefined;
      if (modal.isOpen()) modal.hide();
    },
  };
};
