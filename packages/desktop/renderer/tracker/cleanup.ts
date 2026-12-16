// The Cleanup screen, read only (P3 T5; catalog §4.9): PT views/cleanup/cleanup-view.vue with its
// table (components/cleanup/cleanup-table.vue) and store (stores/cleanup/cleanup-store.ts). The
// store's repo filter and sort live in the screen, which the view keeps mounted while the user
// is elsewhere, so both survive a visit. A workspace switch drops the screen and with it the repo
// filter (PT's clear()); the sort, which PT's clear() left alone, is written to the route
// (context.replaceRoute), so the screen made after the switch starts from it.
// Deleting and restoring branches (P4 T6, spec 021; PT composables/cleanup/
// use-cleanup-deletion.ts, use-deleted-branches.ts, components/cleanup/delete-selection-bar.vue
// and deleted/*): each repo on the list is checked (checkBranchDeletions) with every list load; a
// row takes its default tick when first checked and whenever what the default rests on changes
// (rowBasis), the user's own tick holding otherwise; a refused or unchecked row can't be ticked.
// "Delete selected in <repo> (N)…" plans one repo's ticked branches and opens the delete dialog
// (cleanup-dialogs.ts), which needs the typed count before its Confirm; nothing is deleted before
// that click. Deleted branches are read again with every list load, each with Restore… (its own
// dialog) or the command to run by hand. Once a run ends the view reloads this screen.
//
// Loads: the settings come from the view (context.settings(); the open workspace scopes the
// list, its repos fill the filter). The whole workspace list is read and the repo filter applied
// here, so a repo removed from the settings can't fail the load. Only the latest call writes, and
// only while the workspace it was asked for is still the open one. A background reload leaves
// unchanged rows' nodes alone (the table's keyed rows). No innerHTML: branch names, authors and
// details come from git and GitHub.
import type {
  BranchDeletionCheck,
  CleanupItem,
  DeletedBranch,
  Repository,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { hasOpenModal } from "../collab-modal.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el, ltr } from "./dom.js";
import { call, sameError } from "./ipc.js";
import { openDeleteDialog, openRestoreDialog } from "./cleanup-dialogs.js";
import { createDeletedBranchesSection } from "./deleted-branches.js";
import { createEmptyState, createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import {
  checksByRow,
  describeOverLimit,
  type RepositorySelection,
  type RowDeletion,
  rowBasis,
  rowDeletion,
  selectionByRepository,
} from "./lib/cleanup/branch-deletion.js";
import {
  cleanupRowId,
  describeAuthor,
  describeIdleDays,
  describePullRequestNumbers,
  describeUnmergedCommits,
  filterByRepository,
  reasonDescription,
  reasonLabel,
  unknownValue,
} from "./lib/cleanup/cleanup-display.js";
import type { PlanDialogHandle, PlanDialogApi } from "./plan-dialog.js";
import type { ScreenFactory, TrackerScreen } from "./screens.js";
import { createTable, type SortingState, type TableColumn } from "./table.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type CleanupApi = Pick<
  TrackerViewApi,
  "trackerListCleanup" | "trackerCheckBranchDeletions" | "trackerListDeletedBranches"
> &
  PlanDialogApi;

/** Most idle first (PT DEFAULT_CLEANUP_SORTING). */
export const DEFAULT_CLEANUP_SORTING: SortingState = [{ id: "idleDays", desc: true }];

const SKELETON_LINES = 4;

const copySorting = (sorting: SortingState): SortingState => sorting.map((entry) => ({ ...entry }));

export const createCleanupScreen: ScreenFactory = (context, route): TrackerScreen => {
  const api: CleanupApi = context.api;
  const { language, openFeature } = context;
  const L = MESSAGES.trackerCleanupUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };

  // --- settings (the view's): taken in at each reload ------------------------------------------
  let workspaceId: string | undefined;
  let settingsLoaded = false;
  let settingsError: TrackerError | undefined;
  /** Every workspace's repos by id, for the labels; the filter lists the open workspace's. */
  let repositoriesById = new Map<string, Repository>();
  let workspaceRepositories: readonly Repository[] = [];

  // --- the list (PT cleanup store + request state) ---------------------------------------------
  let items: CleanupItem[] = [];
  let loading = false;
  let error: TrackerError | undefined;
  let loaded = false;
  let latest = 0;
  /** The repo filter (a repo id, empty for all) and the sort, kept while the screen lives. */
  let repositoryId = "";
  let sorting: SortingState = copySorting(
    (route.screen === "cleanup" ? route.sorting : undefined) ?? DEFAULT_CLEANUP_SORTING,
  );
  let disposed = false;
  const inScope = (asked: string | undefined): boolean => !disposed && asked === workspaceId;

  // --- deleting (PT use-cleanup-deletion.ts) ---------------------------------------------------
  let checks = new Map<string, BranchDeletionCheck>();
  let checkErrors = new Map<string, TrackerError>();
  let selected = new Set<string>();
  /** Each checked row's basis when its default was last applied: the user's tick holds while it does. */
  const basisByRow = new Map<string, string>();
  let checking = 0;
  /** The repo whose delete is being planned, or null. */
  let planning: string | null = null;
  let planErrors = new Map<string, TrackerError>();
  let dialog: PlanDialogHandle | undefined;

  // --- deleted branches (PT use-deleted-branches.ts) ------------------------------------------
  let deleted: DeletedBranch[] = [];
  let deletedError: TrackerError | undefined;
  let deletedTicket = 0;

  const repositoryLabel = (id: string): string => repositoriesById.get(id)?.label ?? id;

  // --- loading --------------------------------------------------------------------------------
  /** On a workspace switch: the old workspace's branches and repo filter go. */
  function clear(): void {
    items = [];
    checks = new Map();
    checkErrors = new Map();
    selected = new Set();
    basisByRow.clear();
    checking += 1;
    planErrors = new Map();
    deleted = [];
    deletedError = undefined;
    deletedTicket += 1;
    repositoryId = "";
    loading = false;
    error = undefined;
    loaded = false;
    latest += 1;
  }

  function applySettings(): void {
    settingsError = context.settingsError();
    const read = context.settings();
    if (read === undefined) return;
    if (settingsLoaded && read.openWorkspaceId !== workspaceId) clear();
    workspaceId = read.openWorkspaceId;
    repositoriesById = new Map(read.repositories.map((repository) => [repository.id, repository]));
    workspaceRepositories = read.repositories.filter(
      (repository) => repository.workspaceId === workspaceId,
    );
    settingsLoaded = true;
    // A repo removed from the settings can't stay selected, unseen, in the filter.
    if (repositoryId !== "" && !workspaceRepositories.some(({ id }) => id === repositoryId)) {
      repositoryId = "";
    }
    applyOutside();
  }

  async function load(): Promise<void> {
    if (disposed) return;
    latest += 1;
    const ticket = latest;
    const workspace = workspaceId;
    loading = true;
    render();
    const answer = await call(() =>
      workspace === undefined ? api.trackerListCleanup() : api.trackerListCleanup({ workspace }),
    );
    if (ticket !== latest || !inScope(workspace)) return;
    loading = false;
    if (answer.ok) {
      items = answer.value;
      error = undefined;
      loaded = true;
      // The rows already drawn keep their old check until the new one answers.
      applyDefaults();
    } else {
      // The error stays until the next call settles, so a repeated failure doesn't flicker.
      error = answer.error;
    }
    render();
    // Every list load checks again and reads what was deleted again, even for the same list.
    if (answer.ok) await Promise.all([loadChecks(), loadDeleted()]);
  }

  const deletionOf = (item: CleanupItem): RowDeletion =>
    rowDeletion(item, checks.get(cleanupRowId(item)), language);

  /** Applies the default to rows checked for the first time or whose basis changed. */
  function applyDefaults(): void {
    const next = new Set(selected);
    const listed = new Set<string>();
    for (const item of items) {
      const id = cleanupRowId(item);
      listed.add(id);
      const check = checks.get(id);
      if (check === undefined) {
        // Not checked (or its check failed): held, and its default comes back with the next check.
        basisByRow.delete(id);
        next.delete(id);
        continue;
      }
      const basis = rowBasis(item, check);
      const deletion = deletionOf(item);
      if (basisByRow.get(id) !== basis) {
        basisByRow.set(id, basis);
        if (deletion.preselected) next.add(id);
        else next.delete(id);
      }
      if (!deletion.selectable) next.delete(id);
    }
    for (const id of next) if (!listed.has(id)) next.delete(id);
    for (const id of [...basisByRow.keys()]) if (!listed.has(id)) basisByRow.delete(id);
    selected = next;
  }

  /** Checks every repo on the list again; answers to an older call are dropped. */
  async function loadChecks(): Promise<void> {
    if (disposed) return;
    checking += 1;
    const ticket = checking;
    const repositoryIds = [...new Set(items.map((item) => item.repositoryId))];
    const answers = await Promise.all(
      repositoryIds.map(async (id) => {
        const repository = repositoriesById.get(id);
        if (repository === undefined) return { id, checks: [], error: undefined };
        // Core reads a label or owner/name here, not an id.
        const answer = await call(() =>
          api.trackerCheckBranchDeletions(`${repository.owner}/${repository.name}`),
        );
        return answer.ok
          ? { id, checks: answer.value, error: undefined }
          : { id, checks: [], error: answer.error };
      }),
    );
    if (ticket !== checking || disposed) return;
    checks = checksByRow(answers.flatMap((answer) => answer.checks));
    checkErrors = new Map(
      answers.flatMap(({ id, error: failed }) => (failed === undefined ? [] : [[id, failed]])),
    );
    applyDefaults();
    render();
  }

  function toggle(item: CleanupItem, ticked: boolean): void {
    // The plan being made is of the ticks as they were: they hold until it answers.
    if (!deletionOf(item).selectable || planning !== null) return;
    const next = new Set(selected);
    if (ticked) next.add(cleanupRowId(item));
    else next.delete(cleanupRowId(item));
    selected = next;
    render();
  }

  /** Plans deleting the repo's ticked branches, then opens the delete dialog on the plan. */
  async function planDelete(repository: string): Promise<void> {
    const selection = selectionByRepository(items, selected).find(
      (each) => each.repositoryId === repository,
    );
    if (selection === undefined || selection.overLimit || planning !== null || disposed) return;
    planning = repository;
    planErrors = new Map();
    render();
    // By id, which core resolves for a plan: never widened to another repo of the same label.
    const plan = await call(() =>
      api.trackerPlanAction("delete-branches", {
        repository,
        branches: selection.branches,
      }),
    );
    planning = null;
    if (disposed) return;
    // Another dialog opened meanwhile (a modal over it would close that one): the plan is left
    // to expire and nothing opens over the user's way.
    if (hasOpenModal()) {
      render();
      return;
    }
    if (plan.ok) {
      render();
      const opened = openDeleteDialog(context, plan.value.planId, { fallbackFocus: () => title });
      dialog = opened;
      void opened.closed.then(() => {
        if (dialog === opened) dialog = undefined;
      });
      return;
    }
    planErrors = new Map([[repository, plan.error]]);
    render();
  }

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

  function showRestore(branch: DeletedBranch): void {
    // Restore… holds while a delete is planned: its dialog would open under the delete's.
    if (disposed || planning !== null) return;
    const opened = openRestoreDialog(context, branch, {
      fallbackFocus: () => deletedSection.heading,
    });
    dialog = opened;
    void opened.closed.then(() => {
      if (dialog === opened) dialog = undefined;
    });
  }

  /** Mount, Refresh, a push, a poll or a return from the rail: the view's settings, then the list. */
  async function reloadAll(): Promise<void> {
    if (disposed) return;
    applySettings();
    await load();
  }

  // --- elements -------------------------------------------------------------------------------
  const section = el("section", "tracker-cleanup");
  const title = el("h1", "tracker-pane-title", L.title);
  // Where a dialog's close puts focus once its opener was redrawn away.
  title.tabIndex = -1;
  const hint = el("p", "tracker-cleanup-hint", L.hint);
  hint.dataset.testid = "cleanup-hint";
  const settingsSlot = el("div");

  const repoSelect = el("select", "tracker-select tracker-cleanup-repo");
  repoSelect.id = "tracker-cleanup-repo";
  repoSelect.dataset.testid = "cleanup-repo";
  repoSelect.addEventListener("change", () => {
    repositoryId = repoSelect.value;
    render();
  });
  const repoField = el("label", "tracker-filter");
  repoField.htmlFor = repoSelect.id;
  repoField.append(el("span", "tracker-filter-label", L.repo), repoSelect);
  let repoOptionsKey: string | undefined;

  // Always present so screen readers announce the text changing, not a node appearing.
  const statusLine = el("p", "tracker-cleanup-status");
  statusLine.setAttribute("role", "status");
  statusLine.dataset.testid = "cleanup-updating";

  const reloadErrorSlot = el("div");
  const loadErrorSlot = el("div");

  const rowsBox = el("div", "tracker-cleanup-rows");
  rowsBox.dataset.testid = "cleanup-rows";
  const checkErrorsBox = el("div", "tracker-cleanup-check-errors");
  const checkErrorNodes = new Map<
    string,
    { error: TrackerError; label: string; node: HTMLElement }
  >();
  // One plan per repo (spec 021, decision 5): each repo gets its own button.
  const deleteBar = el("div", "tracker-cleanup-delete-bar");
  deleteBar.dataset.testid = "cleanup-delete-bar";
  const deleteNone = el("p", "tracker-cleanup-muted", L.deleteNone);
  deleteNone.dataset.testid = "cleanup-delete-none";
  const barRows = new Map<string, BarRow>();

  const loadingBox = el("div", "tracker-cleanup-loading");
  loadingBox.dataset.testid = "cleanup-loading";
  loadingBox.append(el("span", "sr-only", L.loading));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton tracker-cleanup-skeleton"));
  }

  const noMatchBox = el("div");
  noMatchBox.dataset.testid = "cleanup-no-match";
  let noMatchFor: string | undefined;
  const emptyBox = el("div");
  emptyBox.dataset.testid = "cleanup-empty";
  emptyBox.append(createEmptyState({ title: L.emptyTitle, description: L.emptyText }));

  /** Holds the one block the state calls for (PT's v-if chain). */
  const content = el("div", "tracker-cleanup-content");

  const deletedSection = createDeletedBranchesSection({
    language,
    formatDateTime,
    onRestore: showRestore,
    onRetry: () => void loadDeleted(),
  });

  section.append(
    title,
    hint,
    settingsSlot,
    repoField,
    statusLine,
    reloadErrorSlot,
    loadErrorSlot,
    content,
    deletedSection.element,
  );

  // An error box is role="alert": the node stays while the same error stands.
  const slots = new Map<HTMLElement, { error?: TrackerError; title?: string }>();
  function showError(
    slot: HTMLElement,
    shownError: TrackerError | undefined,
    titleText: string,
    onRetry: () => void,
    testid: string,
  ): void {
    const shown = slots.get(slot);
    if (sameError(shown?.error, shownError) && shown?.title === titleText) return;
    slots.set(slot, shownError === undefined ? {} : { error: shownError, title: titleText });
    if (shownError === undefined) {
      slot.replaceChildren();
      return;
    }
    const box = createErrorState({ error: shownError, title: titleText, onRetry, language });
    box.dataset.testid = testid;
    slot.replaceChildren(box);
  }

  // --- the table ------------------------------------------------------------------------------
  // The repo labels every row reads beside itself: a change bumps the version in every row's key.
  let outsideKey = "";
  let outsideVersion = 0;
  function applyOutside(): void {
    const key = JSON.stringify([...repositoriesById].map(([id, { label }]) => [id, label]));
    if (key === outsideKey) return;
    outsideKey = key;
    outsideVersion += 1;
  }

  const muted = (text: string): HTMLElement => el("span", "tracker-cleanup-muted", text);
  function tagged(node: HTMLElement, testid: string): HTMLElement {
    node.dataset.testid = testid;
    return node;
  }

  /** The id of a row's refusal or warning note, for its box's aria-describedby. */
  const noteIds = new Map<string, string>();
  let notes = 0;
  const noteIdOf = (rowId: string): string => {
    let found = noteIds.get(rowId);
    if (found === undefined) {
      notes += 1;
      found = `tracker-cleanup-note-${notes}`;
      noteIds.set(rowId, found);
    }
    return found;
  };

  const columns: TableColumn<CleanupItem>[] = [
    {
      id: "select",
      header: L.columnSelect,
      cell: (item) => {
        const id = cleanupRowId(item);
        const deletion = deletionOf(item);
        const box = el("input", "tracker-cleanup-select");
        box.type = "checkbox";
        box.dataset.testid = "cleanup-select-box";
        box.dataset.focusKey = "select";
        box.checked = selected.has(id);
        box.disabled = !deletion.selectable || planning !== null;
        box.setAttribute(
          "aria-label",
          L.selectLabel(repositoryLabel(item.repositoryId), item.branchName),
        );
        if (deletion.refusal !== null || deletion.warnings.length > 0) {
          box.setAttribute("aria-describedby", noteIdOf(id));
        }
        box.addEventListener("change", () => toggle(item, box.checked));
        return box;
      },
    },
    {
      id: "repository",
      header: L.columnRepo,
      cell: (item) =>
        tagged(
          ltr("tracker-cleanup-repo-label", repositoryLabel(item.repositoryId)),
          "cleanup-repository",
        ),
    },
    {
      id: "branch",
      header: L.columnBranch,
      className: "tracker-cleanup-branch-cell",
      cell: (item) => {
        const cell = el("span", "tracker-cleanup-branch-box");
        cell.append(tagged(ltr("tracker-cleanup-branch", item.branchName), "cleanup-branch"));
        // Under the name, the deletion check's refusal or its warnings.
        const deletion = deletionOf(item);
        if (deletion.refusal !== null) {
          const note = el(
            "span",
            "tracker-cleanup-note tracker-cleanup-muted",
            L.cantDelete(deletion.refusal),
          );
          note.id = noteIdOf(cleanupRowId(item));
          cell.append(tagged(note, "cleanup-deletion-refusal"));
        } else if (deletion.warnings.length > 0) {
          const note = el(
            "span",
            "tracker-cleanup-note tracker-cleanup-warning",
            deletion.warnings.join(L.warningSeparator),
          );
          note.id = noteIdOf(cleanupRowId(item));
          cell.append(tagged(note, "cleanup-deletion-warning"));
        }
        return cell;
      },
    },
    {
      id: "reasons",
      header: L.columnReasons,
      cell: (item) => {
        const list = el("span", "tracker-cleanup-reasons");
        list.dataset.testid = "cleanup-reasons";
        for (const reason of item.reasons) {
          const description = reasonDescription(reason, language);
          const badge = el(
            "span",
            "tracker-badge tracker-badge--secondary",
            reasonLabel(reason, language),
          );
          badge.dataset.testid = "cleanup-reason";
          badge.title = description;
          // The title only shows on hover; this reaches keyboard and screen reader users.
          const spoken = el("span", "sr-only", `: ${description}.`);
          spoken.dataset.testid = "cleanup-reason-description";
          list.append(badge, spoken);
        }
        return list;
      },
    },
    {
      id: "idleDays",
      header: L.columnIdle,
      className: "tracker-cleanup-nowrap",
      cell: (item) => {
        const text = describeIdleDays(item.idleDays, language);
        return tagged(
          item.idleDays === null ? muted(text) : el("span", undefined, text),
          "cleanup-idle",
        );
      },
      // Unknown values sort last in either direction, so they never pass for the most or least idle.
      sort: { value: (item) => item.idleDays ?? undefined, descFirst: true },
    },
    {
      id: "lastCommit",
      header: L.columnLastCommit,
      className: "tracker-cleanup-nowrap tracker-cleanup-small",
      cell: (item) => {
        const box = el("span");
        box.dataset.testid = "cleanup-last-commit";
        if (item.lastCommitAt === null) {
          box.append(muted(unknownValue(language)));
        } else {
          const time = el("time", undefined, formatDateTime(item.lastCommitAt));
          time.dateTime = item.lastCommitAt;
          box.append(time);
        }
        return box;
      },
      sort: {
        value: (item) => (item.lastCommitAt === null ? undefined : Date.parse(item.lastCommitAt)),
        descFirst: true,
      },
    },
    {
      id: "lastAuthor",
      header: L.columnLastAuthor,
      cell: (item) => {
        const text = describeAuthor(item.lastAuthor, language);
        return tagged(
          item.lastAuthor === null || item.lastAuthor.trim() === ""
            ? muted(text)
            : el("span", undefined, text),
          "cleanup-author",
        );
      },
    },
    {
      id: "unmergedCommits",
      header: L.columnUnmerged,
      cell: (item) => {
        const text = describeUnmergedCommits(item.unmergedCommits, language);
        return tagged(
          item.unmergedCommits === null ? muted(text) : el("span", undefined, text),
          "cleanup-unmerged",
        );
      },
    },
    {
      id: "pullRequests",
      header: L.columnOpenPrs,
      className: "tracker-cleanup-nowrap tracker-cleanup-small",
      cell: (item) => {
        const box = el("span");
        box.dataset.testid = "cleanup-pull-requests";
        box.append(
          el(
            "span",
            "tracker-cleanup-line",
            L.fromIt(describePullRequestNumbers(item.openPullRequestNumbers, language)),
          ),
          document.createTextNode(" "),
          el(
            "span",
            "tracker-cleanup-line",
            L.intoIt(describePullRequestNumbers(item.openPullRequestsInto, language)),
          ),
        );
        return box;
      },
    },
    {
      id: "feature",
      header: L.columnFeature,
      cell: (item) => {
        const box = el("span");
        box.dataset.testid = "cleanup-feature";
        const featureId = item.featureId;
        if (featureId === null) {
          box.append(muted(L.noFeature));
          return box;
        }
        const link = el("a", "tracker-cleanup-feature");
        link.dir = "ltr";
        link.textContent = featureId;
        link.href = `#tracker/feature/${encodeURIComponent(featureId)}`;
        link.dataset.testid = "cleanup-feature-link";
        link.dataset.focusKey = "feature";
        link.addEventListener("click", (event) => {
          event.preventDefault();
          openFeature(featureId);
        });
        box.append(link);
        return box;
      },
    },
    {
      id: "detail",
      header: L.columnDetail,
      className: "tracker-cleanup-detail",
      cell: (item) => tagged(el("span", undefined, item.detail), "cleanup-detail"),
    },
  ];

  const table = createTable<CleanupItem>({
    columns,
    className: "tracker-cleanup-table",
    rowId: cleanupRowId,
    // What a row's box and notes show is part of it: a tick or a new check rebuilds it (focus
    // goes back to the same control).
    rowKey: (item) =>
      `${JSON.stringify(item)}|${outsideVersion}|${JSON.stringify(deletionOf(item))}|${selected.has(cleanupRowId(item))}|${planning !== null}`,
    decorateRow: (tr, item) => {
      tr.dataset.testid = "cleanup-row";
      tr.dataset.repositoryId = item.repositoryId;
      tr.dataset.branchName = item.branchName;
    },
    sorting,
    onSortingChange: (next) => {
      sorting = next;
      context.replaceRoute({ screen: "cleanup", sorting: copySorting(next) });
    },
  });
  rowsBox.append(checkErrorsBox, deleteBar, table.element);

  type BarRow = {
    node: HTMLElement;
    button: HTMLButtonElement;
    label: HTMLElement;
    limit: HTMLElement;
    errorSlot: HTMLElement;
    shownError: TrackerError | undefined;
  };

  function barRow(id: string): BarRow {
    const node = el("div", "tracker-cleanup-delete-repo");
    node.dataset.testid = "cleanup-delete-repository";
    node.dataset.repositoryId = id;
    const button = el("button", "tracker-btn tracker-btn--danger");
    button.type = "button";
    button.dataset.testid = "cleanup-delete";
    const label = el("span");
    button.append(icon("trash", 14), label);
    button.addEventListener("click", () => void planDelete(id));
    const limit = el("p", "tracker-cleanup-warning");
    limit.dataset.testid = "cleanup-delete-limit";
    const errorSlot = el("div");
    node.append(button, limit, errorSlot);
    return { node, button, label, limit, errorSlot, shownError: undefined };
  }

  function renderDeleteBar(selections: readonly RepositorySelection[]): void {
    const nodes: HTMLElement[] = [];
    const keep = new Set<string>();
    for (const selection of selections) {
      keep.add(selection.repositoryId);
      let shown = barRows.get(selection.repositoryId);
      if (shown === undefined) {
        shown = barRow(selection.repositoryId);
        barRows.set(selection.repositoryId, shown);
      }
      const text =
        planning === selection.repositoryId
          ? L.planning
          : L.deleteSelected(repositoryLabel(selection.repositoryId), selection.branches.length);
      if (shown.label.textContent !== text) shown.label.textContent = text;
      shown.button.disabled = selection.overLimit || planning !== null;
      const limit = selection.overLimit
        ? describeOverLimit(selection.branches.length, language)
        : "";
      if (shown.limit.textContent !== limit) shown.limit.textContent = limit;
      shown.limit.hidden = !selection.overLimit;
      const failed = planErrors.get(selection.repositoryId);
      if (!sameError(failed, shown.shownError)) {
        shown.shownError = failed;
        if (failed === undefined) shown.errorSlot.replaceChildren();
        else {
          const box = createErrorState({ error: failed, title: L.planDeleteFailed, language });
          box.dataset.testid = "cleanup-delete-error";
          shown.errorSlot.replaceChildren(box);
        }
      }
      nodes.push(shown.node);
    }
    for (const id of [...barRows.keys()]) if (!keep.has(id)) barRows.delete(id);
    const wanted = nodes.length === 0 ? [deleteNone] : nodes;
    const current = [...deleteBar.children];
    if (current.length !== wanted.length || wanted.some((node, i) => current[i] !== node)) {
      deleteBar.replaceChildren(...wanted);
    }
  }

  function renderCheckErrors(): void {
    const nodes: HTMLElement[] = [];
    for (const [id, failed] of checkErrors) {
      if (repositoryId !== "" && id !== repositoryId) continue;
      const label = repositoryLabel(id);
      let shown = checkErrorNodes.get(id);
      // role="alert": the node stays while the same error stands.
      if (shown === undefined || !sameError(shown.error, failed) || shown.label !== label) {
        const box = createErrorState({
          error: failed,
          title: L.checkFailed(label),
          onRetry: () => void loadChecks(),
          language,
        });
        box.dataset.testid = "cleanup-check-error";
        shown = { error: failed, label, node: box };
        checkErrorNodes.set(id, shown);
      }
      nodes.push(shown.node);
    }
    for (const id of [...checkErrorNodes.keys()])
      if (!checkErrors.has(id)) checkErrorNodes.delete(id);
    const current = [...checkErrorsBox.children];
    if (current.length !== nodes.length || nodes.some((node, i) => current[i] !== node)) {
      checkErrorsBox.replaceChildren(...nodes);
    }
  }

  // --- drawing --------------------------------------------------------------------------------
  function renderFilter(): void {
    const key = JSON.stringify(workspaceRepositories.map(({ id, label }) => [id, label]));
    if (key !== repoOptionsKey) {
      repoOptionsKey = key;
      const all = el("option", undefined, L.allRepos);
      all.value = "";
      repoSelect.replaceChildren(
        all,
        ...workspaceRepositories.map((repository) => {
          const option = el("option", undefined, repository.label);
          option.value = repository.id;
          return option;
        }),
      );
    }
    if (repoSelect.value !== repositoryId) repoSelect.value = repositoryId;
  }

  function render(): void {
    if (disposed) return;
    showError(
      settingsSlot,
      settingsError,
      L.settingsFailed,
      () => void context.reloadSettings(),
      "cleanup-settings-error",
    );
    renderFilter();

    // A reload after the first answer keeps the list on screen.
    const updating = loading && loaded;
    const line = updating ? L.updating : "";
    if (statusLine.textContent !== line) statusLine.textContent = line;

    const retry = (): void => void load();
    showError(
      reloadErrorSlot,
      loaded ? error : undefined,
      L.reloadFailed,
      retry,
      "cleanup-reload-error",
    );
    showError(loadErrorSlot, loaded ? undefined : error, L.loadFailed, retry, "cleanup-error");

    const visible = filterByRepository(items, repositoryId);
    renderCheckErrors();
    renderDeleteBar(
      selectionByRepository(items, selected).filter(
        (selection) => repositoryId === "" || selection.repositoryId === repositoryId,
      ),
    );
    deletedSection.update(
      deleted.filter((branch) => repositoryId === "" || branch.repositoryId === repositoryId),
      deletedError,
      planning !== null,
    );
    const failedEmpty = error !== undefined && !loaded;
    const showRows = !failedEmpty && visible.length > 0;
    table.setRows(showRows ? visible : []);
    let block: HTMLElement | undefined;
    if (failedEmpty) block = undefined;
    else if (showRows) block = rowsBox;
    else if (loading && !loaded) block = loadingBox;
    else if (loaded && items.length > 0) {
      const label = repositoryLabel(repositoryId);
      if (noMatchFor !== label) {
        noMatchFor = label;
        noMatchBox.replaceChildren(
          createEmptyState({ title: L.noMatchTitle(label), description: L.noMatchText }),
        );
      }
      block = noMatchBox;
    } else if (loaded) block = emptyBox;
    const current = [...content.children];
    const wanted = block === undefined ? [] : [block];
    if (current.length !== wanted.length || wanted.some((node, i) => current[i] !== node)) {
      content.replaceChildren(...wanted);
    }
  }

  void reloadAll();

  return {
    element: section,
    reload: reloadAll,
    show(next) {
      // The route's sort is the one this screen wrote, unless it names another.
      if (next.screen !== "cleanup" || next.sorting === undefined) return;
      if (JSON.stringify(next.sorting) === JSON.stringify(sorting)) return;
      sorting = copySorting(next.sorting);
      table.setSorting(sorting);
      render();
    },
    dispose() {
      disposed = true;
      dialog?.close();
      dialog = undefined;
    },
  };
};
