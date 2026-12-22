// The Unassigned screen (P3 T4; catalog §4.7): PT views/unassigned/unassigned-view.vue with its
// store (stores/unassigned/unassigned-store.ts) and its selection composable
// (composables/unassigned/use-unassigned-selection.ts). The row is unassigned-row.ts, the bar with
// its create form and link picker unassigned-selection-bar.ts, the suggestion writes
// suggestion-actions.ts (shared with Needs attention).
//
// Select many branches, then create one feature from them (one atomic createFeature, every branch
// as main) or link them to an active feature one after another (the failed ones stay selected,
// each with its error). A suggestion write can't start beside a bulk write, and a bulk write waits
// for a suggestion write on a selected branch. After any write the view reloads (settings, the
// attention count and every mounted screen, this one included). A Needs attention jump highlights
// its branch (the route's `highlight`): scrolled into view and its box focused the first time it
// shows. Only the latest load writes, and only while the workspace it was asked in is still open.
// No innerHTML: branch names and core's messages come from git.
import type {
  FeatureKind,
  FeatureMemberInput,
  FeatureSummary,
  TrackedBranch,
  TrackerError,
  UnassignedBranch,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el } from "./dom.js";
import { call, sameError } from "./ipc.js";
import { type Keyed, placeChildren, syncKeyed } from "./feature-parts.js";
import { createEmptyState, createErrorState } from "./feedback.js";
import { RELOAD_ON_ERROR } from "./lib/attention/attention-display.js";
import {
  branchKey,
  describeCreateError,
  describeLinkError,
  describeLinkOutcome,
  type LinkOutcome,
  memberReference,
  summariseLinks,
  titleFromBranch,
} from "./lib/unassigned/unassigned-display.js";
import type { BranchHighlight, ScreenFactory, TrackerRoute, TrackerScreen } from "./screens.js";
import { createSuggestionController, type SuggestionActions } from "./suggestion-actions.js";
import { drawUnassignedRow, type RowContext, unassignedUid } from "./unassigned-row.js";
import { createSelectionBar } from "./unassigned-selection-bar.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type UnassignedApi = Pick<
  TrackerViewApi,
  | "trackerListUnassigned"
  | "trackerGetMatrix"
  | "trackerCreateFeature"
  | "trackerLink"
  | "trackerAcceptSuggestion"
  | "trackerDismissSuggestion"
>;

const SKELETON_LINES = 4;

const highlightOf = (route: TrackerRoute): string | null => {
  const highlight: BranchHighlight | undefined =
    route.screen === "unassigned" ? route.highlight : undefined;
  return highlight === undefined
    ? null
    : branchKey({ repositoryId: highlight.repositoryId, name: highlight.branchName });
};

export const createUnassignedScreen: ScreenFactory = (context, route): TrackerScreen => {
  const api: UnassignedApi = context.api;
  const { language } = context;
  const U = MESSAGES.trackerUnassignedUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };

  const workspaceNow = (): string | undefined => context.settings()?.openWorkspaceId;
  const repositoryOf = (id: string) =>
    context.settings()?.repositories.find((repository) => repository.id === id);
  const repositoryLabel = (id: string): string => repositoryOf(id)?.label ?? id;
  const referenceFor = (branch: TrackedBranch): string | null =>
    memberReference(repositoryOf(branch.repositoryId), branch.name);

  // --- the list (PT unassigned store + request state) ---------------------------------------
  let branches: UnassignedBranch[] = [];
  let loading = false;
  let error: TrackerError | undefined;
  let loaded = false;
  let loadSeq = 0;
  let lastLoad: Promise<void> = Promise.resolve();
  let disposed = false;

  // --- the picker's features (read when it opens, not on every reload) -----------------------
  let features: FeatureSummary[] = [];
  let featuresLoading = false;
  let featuresError: TrackerError | undefined;
  let featuresSeq = 0;

  // --- the selection (PT use-unassigned-selection) ------------------------------------------
  let selected = new Set<string>();
  let pending: "create" | "link" | null = null;
  let createError: string | null = null;
  /** Failed links by branch key, shown next to their rows. */
  let rowErrors = new Map<string, string>();
  /** Every branch of the last link run, so the linked ones are reported after they leave. */
  let linkOutcomes: LinkOutcome[] = [];
  let announcement = "";
  /** A wait notice or a link summary is read on screen; a plain success is only read out. */
  let announcementShown = false;

  // --- the highlight (PT's ?repo=&branch= props) --------------------------------------------
  let highlightKey = highlightOf(route);
  /** The highlight already brought into view; later reloads leave the user's scroll alone. */
  let scrolledTo: string | null = null;

  const listedKeys = (): string[] => branches.map(({ branch }) => branchKey(branch));
  const selectedBranches = (): TrackedBranch[] =>
    branches.map(({ branch }) => branch).filter((branch) => selected.has(branchKey(branch)));

  /** A reload can take branches off the list; they can't stay selected or keep a row error. */
  function pruneToListed(): void {
    const listed = new Set(listedKeys());
    selected = new Set([...selected].filter((key) => listed.has(key)));
    rowErrors = new Map([...rowErrors].filter(([key]) => listed.has(key)));
  }

  async function load(): Promise<void> {
    if (disposed) return;
    const seq = ++loadSeq;
    const workspace = workspaceNow();
    loading = true;
    render();
    const result = await call(() =>
      workspace === undefined
        ? api.trackerListUnassigned()
        : api.trackerListUnassigned({ workspace }),
    );
    if (disposed || seq !== loadSeq || workspace !== workspaceNow()) return;
    loading = false;
    if (result.ok) {
      branches = result.value;
      loaded = true;
      error = undefined;
      pruneToListed();
      suggestions.listChanged();
    } else {
      // The error stays until the next call settles, so a repeated failure doesn't flicker.
      error = result.error;
    }
    render();
  }

  function reload(): Promise<void> {
    lastLoad = load();
    return lastLoad;
  }

  // The open workspace's only: a branch can't join a feature of another workspace.
  async function loadFeatures(): Promise<void> {
    if (disposed) return;
    const seq = ++featuresSeq;
    const workspace = workspaceNow();
    featuresLoading = true;
    render();
    const result = await call(() =>
      api.trackerGetMatrix({ state: "active", ...(workspace === undefined ? {} : { workspace }) }),
    );
    if (disposed || seq !== featuresSeq || workspace !== workspaceNow()) return;
    featuresLoading = false;
    if (result.ok) {
      features = result.value.map(({ feature }) => feature);
      featuresError = undefined;
    } else {
      featuresError = result.error;
    }
    render();
  }

  /** The view's reload (settings, the count and every screen, this one), else this list alone. */
  async function reloadAfterWrite(): Promise<void> {
    const mark = loadSeq;
    await context.reloadSettings();
    if (disposed) return;
    if (loadSeq === mark) await reload();
    else await lastLoad;
  }

  /** For when a suggestion write reports, so an older run's result doesn't linger. */
  function clearResults(): void {
    announcement = "";
    announcementShown = false;
    linkOutcomes = [];
  }

  const suggestions = createSuggestionController({
    api,
    language,
    shown: () => branches.flatMap((entry) => entry.suggestions),
    loadedWithoutError: () => error === undefined,
    reloadAfterWrite,
    render: () => render(),
    isDisposed: () => disposed,
    onAnnounce: clearResults,
  });

  // A suggestion write can't start beside a bulk create or link: both move the same branches.
  const actions: SuggestionActions = {
    errorFor: suggestions.actions.errorFor,
    isBusy: (suggestion) => pending !== null || suggestions.actions.isBusy(suggestion),
    accept: (suggestion) => {
      if (pending === null) suggestions.actions.accept(suggestion);
    },
    dismiss: (suggestion) => {
      if (pending === null) suggestions.actions.dismiss(suggestion);
    },
  };

  function startWrite(write: "create" | "link"): void {
    pending = write;
    createError = null;
    rowErrors = new Map();
    linkOutcomes = [];
    announcement = "";
    announcementShown = false;
    // One region for both kinds of write; each clears the other's result.
    suggestions.clearAnnouncement();
  }

  const waitMessage = (chosen: readonly TrackedBranch[]): string | null => {
    const busy = chosen.find((branch) =>
      suggestions.isBranchBusy(branch.repositoryId, branch.name),
    );
    return busy === undefined ? null : U.waitForSuggestion(busy.name);
  };

  /** One atomic `createFeature` with every selected branch as `main`; opens the feature after. */
  async function createFeature(title: string, kind: FeatureKind): Promise<void> {
    const chosen = selectedBranches();
    if (pending !== null || chosen.length === 0) return;
    const wait = waitMessage(chosen);
    if (wait !== null) {
      createError = wait;
      render();
      return;
    }
    const members: FeatureMemberInput[] = [];
    for (const branch of chosen) {
      const member = referenceFor(branch);
      if (member === null) {
        createError = U.createRepositoryMissing(branch.name);
        render();
        return;
      }
      members.push({ member, role: "main" });
    }
    startWrite("create");
    render();
    const result = await call(() => api.trackerCreateFeature({ title, kind, members }));
    if (disposed) return;
    if (!result.ok) {
      let reloaded = false;
      // The store changed under us; the reload drops rows that left, the rest stay selected.
      if (RELOAD_ON_ERROR.has(result.error.kind)) {
        await reloadAfterWrite();
        reloaded = error === undefined;
      }
      createError = describeCreateError(result.error, reloaded, language);
    } else {
      const featureId = result.value.id;
      selected = new Set();
      announcement = U.created(featureId);
      announcementShown = false;
      render();
      await reloadAfterWrite();
      // A create that answers after the user left must not pull them back to the new feature.
      if (!disposed && root.isConnected) context.openFeature(featureId);
    }
    if (disposed) return;
    pending = null;
    render();
  }

  /** Links each selected branch as `main`, one after another; the failed ones stay selected. */
  async function linkToFeature(featureId: string): Promise<void> {
    const chosen = selectedBranches();
    if (pending !== null || chosen.length === 0) return;
    const wait = waitMessage(chosen);
    if (wait !== null) {
      linkOutcomes = [];
      announcement = wait;
      announcementShown = true;
      render();
      return;
    }
    startWrite("link");
    render();
    const failed = new Map<string, string>();
    const outcomes: LinkOutcome[] = [];
    for (const branch of chosen) {
      const member = referenceFor(branch);
      let failure: string | null = null;
      if (member === null) {
        failure = U.linkRepositoryMissing;
      } else {
        // One after another: each link writes the store in its own transaction.
        const result = await call(() => api.trackerLink(member, featureId, "main"));
        if (disposed) return;
        if (!result.ok) failure = describeLinkError(result.error, language);
      }
      if (failure !== null) failed.set(branchKey(branch), failure);
      outcomes.push({
        repositoryLabel: repositoryLabel(branch.repositoryId),
        branchName: branch.name,
        error: failure,
      });
    }
    selected = new Set(failed.keys());
    rowErrors = failed;
    linkOutcomes = outcomes;
    announcement = summariseLinks(outcomes, featureId, language);
    announcementShown = true;
    render();
    await reloadAfterWrite();
    if (disposed) return;
    pending = null;
    render();
  }

  // --- elements -----------------------------------------------------------------------------
  const root = el("section", "tracker-unassigned");
  const heading = el("h1", "tracker-pane-title tracker-unassigned-title", U.title);
  heading.tabIndex = -1;
  heading.dataset.testid = "unassigned-heading";
  const subtitle = el("p", "tracker-unassigned-subtitle", U.subtitle);

  // Always present so screen readers announce the text changing, not a node appearing.
  const results = el("div", "tracker-unassigned-results");
  results.dataset.testid = "unassigned-results";
  results.setAttribute("role", "status");
  const announced = el("p");
  announced.dataset.testid = "unassigned-announcement";
  const outcomesList = el("ul", "tracker-unassigned-outcomes");
  outcomesList.dataset.testid = "unassigned-link-outcomes";
  let outcomesKey = "[]";
  const orphanedList = el("ul", "tracker-unassigned-orphaned");
  orphanedList.dataset.testid = "unassigned-orphaned-errors";
  let orphanedKey = "[]";

  const reloadErrorSlot = el("div");
  const loadErrorSlot = el("div");

  const bar = createSelectionBar(language, {
    create: (title, kind) => void createFeature(title, kind),
    link: (featureId) => void linkToFeature(featureId),
    openCreate: () => {
      createError = null;
    },
    loadFeatures: () => void loadFeatures(),
  });

  const selectAllId = unassignedUid("select-all");
  const selectAllLabel = el("label", "tracker-unassigned-select-all");
  selectAllLabel.htmlFor = selectAllId;
  const selectAll = el("input", "tracker-filter-checkbox");
  selectAll.type = "checkbox";
  selectAll.id = selectAllId;
  selectAll.dataset.testid = "unassigned-select-all";
  const total = el("span", "tracker-feature-muted");
  selectAllLabel.append(
    selectAll,
    el("span", undefined, U.selectAll),
    document.createTextNode(" "),
    total,
  );
  selectAll.addEventListener("change", () => {
    selected = selectAll.checked ? new Set(listedKeys()) : new Set();
    render();
  });

  const list = el("ul", "tracker-unassigned-list");
  list.dataset.testid = "unassigned-list";
  const listBlock = el("div", "tracker-unassigned-list-block");

  const loadingBox = el("div", "tracker-unassigned-loading");
  loadingBox.dataset.testid = "unassigned-loading";
  loadingBox.append(el("span", "sr-only", U.loading));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton tracker-unassigned-skeleton"));
  }
  const emptyBox = createEmptyState({ title: U.emptyTitle, description: U.emptyText });
  emptyBox.dataset.testid = "unassigned-empty";
  const content = el("div", "tracker-unassigned-content");

  root.append(heading, subtitle, results, reloadErrorSlot, loadErrorSlot, content);

  // An error banner is role="alert": the node stays while the same error stands.
  const slots = new Map<HTMLElement, TrackerError | undefined>();
  function showError(
    slot: HTMLElement,
    shown: TrackerError | undefined,
    title: string,
    testid: string,
  ): void {
    if (slots.has(slot) && sameError(slots.get(slot), shown)) return;
    slots.set(slot, shown);
    if (shown === undefined) {
      slot.replaceChildren();
      return;
    }
    const box = createErrorState({ error: shown, title, onRetry: () => void reload(), language });
    box.dataset.testid = testid;
    slot.replaceChildren(box);
  }

  // --- rows -----------------------------------------------------------------------------------
  const rows = new Map<string, Keyed>();
  const rowContext: RowContext = {
    language,
    U,
    noSuggestions: MESSAGES.trackerAttentionUi(language).noSuggestions,
    formatDateTime,
    repositoryLabel,
    actions,
    isSelected: (branch) => selected.has(branchKey(branch)),
    setSelected: (branch, on) => {
      const next = new Set(selected);
      if (on) next.add(branchKey(branch));
      else next.delete(branchKey(branch));
      selected = next;
      render();
    },
    isDisabled: () => pending !== null,
    isHighlighted: (branch) => highlightKey !== null && branchKey(branch) === highlightKey,
    errorFor: (branch) => rowErrors.get(branchKey(branch)) ?? null,
  };

  // --- drawing ------------------------------------------------------------------------------
  function renderResults(): void {
    const text = announcement !== "" ? announcement : suggestions.announcement();
    // Only the selection's notices show; a created feature or a suggestion write is only read out.
    const shown = announcement !== "" && announcementShown;
    if (announced.textContent !== text) announced.textContent = text;
    announced.className = shown ? "tracker-unassigned-announcement" : "sr-only";
    const outcomes = JSON.stringify(linkOutcomes);
    if (outcomes !== outcomesKey) {
      outcomesKey = outcomes;
      outcomesList.replaceChildren(
        ...linkOutcomes.map((outcome) =>
          el(
            "li",
            outcome.error === null ? undefined : "tracker-unassigned-outcome--failed",
            describeLinkOutcome(outcome, language),
          ),
        ),
      );
    }
    const orphans = suggestions.orphanedErrors();
    const orphanKey = JSON.stringify(orphans);
    if (orphanKey !== orphanedKey) {
      orphanedKey = orphanKey;
      orphanedList.replaceChildren(...orphans.map((orphan) => el("li", undefined, orphan.message)));
    }
    placeChildren(results, [
      ...(text === "" ? [] : [announced]),
      ...(linkOutcomes.length > 0 ? [outcomesList] : []),
      ...(orphans.length > 0 ? [orphanedList] : []),
    ]);
    results.classList.toggle("sr-only", !(shown || linkOutcomes.length > 0 || orphans.length > 0));
  }

  let shownCount = 0;

  function render(): void {
    if (disposed) return;
    const focused = document.activeElement;
    const hadFocus = focused instanceof HTMLElement && root.contains(focused);
    const count = selectedBranches().length;
    const barWent = shownCount > 0 && count === 0;
    shownCount = count;

    renderResults();
    showError(
      reloadErrorSlot,
      loaded ? error : undefined,
      U.reloadFailed,
      "unassigned-reload-error",
    );
    showError(loadErrorSlot, loaded ? undefined : error, U.loadFailed, "unassigned-error");

    // The bar leaves with the selection, whatever took it (an uncheck, a write, a list that
    // emptied): its panel closes then, as PT's unmount did.
    if (count === 0) bar.reset();
    const blocks: HTMLElement[] = [];
    if (error !== undefined && !loaded) {
      // The error says it; never an empty list.
    } else if (branches.length > 0) {
      if (count > 0) {
        const [first] = selectedBranches();
        bar.update({
          count,
          pending: pending !== null,
          suggestedTitle: first === undefined ? "" : titleFromBranch(first.name),
          createError,
          features,
          featuresLoading,
          featuresError,
        });
      }
      const listed = branches.length;
      if (total.textContent !== U.total(listed)) total.textContent = U.total(listed);
      const allOn = listed > 0 && count === listed;
      if (selectAll.checked !== allOn) selectAll.checked = allOn;
      selectAll.indeterminate = count > 0 && !allOn;
      selectAll.disabled = pending !== null;
      syncKeyed(list, rows, branches, {
        id: (entry) => branchKey(entry.branch),
        key: (entry) => JSON.stringify([entry, repositoryLabel(entry.branch.repositoryId)]),
        make: (entry) => drawUnassignedRow(rowContext, entry),
      });
      placeChildren(listBlock, [...(count > 0 ? [bar.element] : []), selectAllLabel, list]);
      blocks.push(listBlock);
    } else if (loading && !loaded) {
      blocks.push(loadingBox);
    } else if (loaded) {
      blocks.push(emptyBox);
    }
    placeChildren(content, blocks);

    // A reload can remove the row that had focus, and a write that clears the selection takes
    // the bar with it: focus goes to the heading so it isn't lost.
    const active = document.activeElement;
    const lost =
      (hadFocus &&
        !focused.isConnected &&
        !(active instanceof HTMLElement && root.contains(active))) ||
      (barWent && (active === null || active === document.body));
    if (lost) heading.focus();

    // Scroll the branch a jump asked for into view, and focus its box, the first time it shows.
    if (highlightKey !== null && highlightKey !== scrolledTo) {
      const row = list.querySelector<HTMLElement>('[data-highlighted="true"]');
      if (row?.isConnected) {
        scrolledTo = highlightKey;
        row.scrollIntoView?.({ block: "center" });
        row
          .querySelector<HTMLElement>('[data-testid="unassigned-select"]')
          ?.focus({ preventScroll: true });
      }
    }
  }

  void reload();

  return {
    element: root,
    reload,
    show(next) {
      // A jump is a fresh visit (PT remounted the screen): its branch is brought into view again.
      highlightKey = highlightOf(next);
      scrolledTo = null;
      render();
    },
    dispose() {
      disposed = true;
    },
  };
};
