// The Matrix screen (P3 T2; catalog §4.4): PT views/matrix/matrix-view.vue with its filter bar
// (components/matrix/filters/*), table (matrix-table.vue), legend (matrix-legend.vue) and store
// (stores/matrix/matrix-store.ts, request-state.ts), plus the slice of PT's app-settings and
// attention stores it reads. The view keeps this screen mounted while it is off screen, so the
// filter, sort and open rows survive a visit to a feature; a workspace switch drops it.
//
// Loads: the settings come from the view (context.settings(), read before it reloads the screen;
// the open workspace scopes every read), then the attention list and the matrix side by side.
// Before the first matrix load lands, the stored snapshot (spec 023) shows, labelled "as of …".
// Only the latest matrix call writes, and only while the workspace it was asked for is still the
// open one; an error stays until the next call settles. A background reload leaves unchanged rows' nodes alone (the table's keyed rows),
// and every status cell is disposed when its row goes. No innerHTML: titles, branch names and
// repo labels come from git and GitHub.
import type {
  FeatureEnvironmentStatus,
  FeatureKind,
  FeatureState,
  MatrixFilter,
  MatrixRow,
  PrOpenFlag,
  Repository,
  RepositoryEnvironmentStatus,
  TrackerError,
  TrackerResult,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el, ltr } from "./dom.js";
import { createEmptyState, createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import {
  emptyMatrixFilterForm,
  filterRowsInView,
  isMatrixFilterActive,
  type MatrixFilterForm,
  toServiceFilter,
} from "./lib/matrix/matrix-filter.js";
import {
  environmentColumnId,
  withoutUnknownEnvironmentSorts,
} from "./lib/matrix/matrix-sorting.js";
import { shortRepositoryLabels } from "./lib/matrix/repository-labels.js";
import {
  driftDescription,
  flagDescription,
  kindLabel,
  STATUS_SEVERITY_ORDER,
  stateLabel,
  statusDescription,
  statusLabel,
  statusSeverity,
} from "./lib/matrix/status-display.js";
import type { ScreenFactory, TrackerScreen } from "./screens.js";
import { cellBadge, createStatusCell, type StatusCell, statusIcon } from "./status-cell.js";
import {
  compareAlphanumeric,
  compareText,
  createTable,
  type SortingState,
  type Table,
  type TableColumn,
  type TableFocus,
} from "./table.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type MatrixApi = Pick<
  TrackerViewApi,
  "trackerListNeedsAttention" | "trackerGetMatrix" | "trackerGetMatrixSnapshot"
>;

/** How long typing must pause before the search is sent (PT watchDebounced). */
export const SEARCH_DEBOUNCE_MS = 250;

const KINDS: readonly FeatureKind[] = ["feature", "bug", "hotfix"];
const STATES: readonly FeatureState[] = ["active", "done", "archived"];
const FLAGS: readonly PrOpenFlag[] = ["conflict", "checks-failing", "review-pending", "draft"];
const SKELETON_LINES = 5;

type RepoBox = { label: HTMLLabelElement; box: HTMLInputElement; name: HTMLElement };

/** A bridge call that rejected (IPC itself failed) reads as a failed TrackerResult. */
async function call<T>(run: () => Promise<TrackerResult<T>>): Promise<TrackerResult<T>> {
  try {
    return await run();
  } catch (caught) {
    return {
      ok: false,
      error: { kind: "other", message: caught instanceof Error ? caught.message : String(caught) },
    };
  }
}

/** Key order differs between filters built in different places (PT matrix-store sameFilter). */
function sameFilter(left: MatrixFilter, right: MatrixFilter): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every(
    (key) => left[key as keyof MatrixFilter] === right[key as keyof MatrixFilter],
  );
}

/** FSI … PDI: a name from git or GitHub can't reorder the text around it (an Arabic label). */
const isolate = (text: string): string => `\u2068${text}\u2069`;

const sameError = (left: TrackerError | undefined, right: TrackerError | undefined): boolean =>
  left?.kind === right?.kind && left?.message === right?.message;

const cellFor = (row: MatrixRow, environment: string): FeatureEnvironmentStatus | undefined =>
  row.status?.environments.find((cell) => cell.environment === environment);

const repositoryPart = (
  row: MatrixRow,
  environment: string,
  repositoryId: string,
): RepositoryEnvironmentStatus | undefined =>
  cellFor(row, environment)?.repositories.find((part) => part.repositoryId === repositoryId);

export const createMatrixScreen: ScreenFactory = (context): TrackerScreen => {
  const api: MatrixApi = context.api;
  const { language, openFeature } = context;
  const M = MESSAGES.trackerMatrixUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };

  // --- settings (the view's, PT app-settings store): taken in at each reload ------------------
  let workspaceId: string | undefined;
  /** Every workspace's repos, so a filter's repo resolves; the bar lists the open one's. */
  let allRepositories: readonly Repository[] = [];
  let environments: readonly { name: string }[] = [];
  let settingsLoaded = false;
  let settingsError: TrackerError | undefined;

  const workspaceRepositories = (): Repository[] =>
    allRepositories.filter((repository) => repository.workspaceId === workspaceId);
  const repositoriesById = (): Map<string, Repository> =>
    new Map(allRepositories.map((repository) => [repository.id, repository]));

  // --- attention (PT attention store: the open workspace's items) -----------------------------
  let attentionIds = new Set<string>();
  let attentionLoaded = false;
  let attentionError: TrackerError | undefined;
  let attentionSeq = 0;

  // --- matrix (PT matrix store + request state) -----------------------------------------------
  let rows: MatrixRow[] = [];
  /** The filter of the rows shown. */
  let shownFilter: MatrixFilter = {};
  /** Set when a call starts, so a reload during a filtered load keeps that filter. */
  let requestedFilter: MatrixFilter = {};
  /** When the rows shown are the stored snapshot, its time; undefined once a load landed. */
  let snapshotAsOf: string | undefined;
  let loading = false;
  let matrixError: TrackerError | undefined;
  let loaded = false;
  let latest = 0;

  // --- what the user set, kept while the screen lives -----------------------------------------
  let form: MatrixFilterForm = emptyMatrixFilterForm();
  let sorting: SortingState = [];
  let expanded = new Set<string>();
  let disposed = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** An answer asked for in another workspace (none, before the settings read) is dropped. */
  const inScope = (asked: string | undefined): boolean => !disposed && asked === workspaceId;

  const serviceFilter = (): MatrixFilter => toServiceFilter(form, repositoriesById());
  /** Everything the service filters on but the text: a change reloads at once. */
  const choicesKey = (): string => JSON.stringify({ ...serviceFilter(), text: undefined });
  let lastChoices = choicesKey();
  /** The trimmed search last seen: a change reloads once typing pauses. */
  let lastText = "";

  // --- loading --------------------------------------------------------------------------------
  /** Takes in the view's settings; the matrix's filter form and sort follow what they hold. */
  function applySettings(): void {
    settingsError = context.settingsError();
    const read = context.settings();
    if (read === undefined) return;
    workspaceId = read.openWorkspaceId;
    allRepositories = read.repositories;
    environments = read.environments;
    settingsLoaded = true;
    // A repo removed from the settings can't stay selected, unseen, in the filter.
    const known = repositoriesById();
    const kept = form.repositoryIds.filter((id) => known.has(id));
    if (kept.length < form.repositoryIds.length) form = { ...form, repositoryIds: kept };
    // A sort on an environment that's gone would sort by a column nobody can see or clear.
    sorting = withoutUnknownEnvironmentSorts(
      sorting,
      environments.map(({ name }) => name),
    );
    applyOutside();
  }

  async function loadAttention(): Promise<void> {
    const seq = ++attentionSeq;
    const workspace = workspaceId;
    const result = await call(() =>
      workspace === undefined
        ? api.trackerListNeedsAttention()
        : api.trackerListNeedsAttention({ workspace }),
    );
    if (seq !== attentionSeq || !inScope(workspace)) return;
    if (result.ok) {
      attentionIds = new Set(
        result.value.flatMap((item) => (item.featureId === null ? [] : [item.featureId])),
      );
      attentionLoaded = true;
      attentionError = undefined;
    } else {
      attentionError = result.error;
    }
    render();
  }

  /** The filter with the open workspace; left out when it is empty. */
  const scoped = (filter: MatrixFilter, workspace: string | undefined): [MatrixFilter] | [] => {
    const withScope = { ...filter, ...(workspace === undefined ? {} : { workspace }) };
    return Object.keys(withScope).length === 0 ? [] : [withScope];
  };

  /**
   * Before the first load lands (after a relaunch), shows the last computed matrix while status
   * runs again, which can take minutes on a big repo. Dropped if anything newer landed.
   */
  async function showSnapshot(next: MatrixFilter, workspace: string | undefined): Promise<void> {
    const result = await call(() => api.trackerGetMatrixSnapshot(...scoped(next, workspace)));
    // Only a head start: a failed or missing snapshot leaves the load to show the matrix.
    if (!inScope(workspace) || !result.ok || result.value === null) return;
    if (!loaded && loading && sameFilter(requestedFilter, next)) {
      rows = result.value.rows;
      shownFilter = next;
      snapshotAsOf = result.value.asOf;
      render();
    }
  }

  /** Loads with `wanted`, or again with the filter asked for last. */
  async function loadMatrix(wanted: MatrixFilter = requestedFilter): Promise<void> {
    const next: MatrixFilter = { ...wanted };
    requestedFilter = next;
    // Snapshot rows of another filter would pass for this one's; this filter's snapshot follows.
    if (!loaded && snapshotAsOf !== undefined && !sameFilter(next, shownFilter)) {
      rows = [];
      snapshotAsOf = undefined;
    }
    latest += 1;
    const ticket = latest;
    const workspace = workspaceId;
    loading = true;
    const result = call(() => api.trackerGetMatrix(...scoped(next, workspace)));
    if (!loaded) void showSnapshot(next, workspace);
    render();
    const answer = await result;
    if (ticket !== latest || !inScope(workspace)) return;
    loading = false;
    if (answer.ok) {
      rows = answer.value;
      shownFilter = next;
      snapshotAsOf = undefined;
      matrixError = undefined;
      loaded = true;
    } else {
      // The error stays until the next call settles, so a repeated failure doesn't flicker.
      matrixError = answer.error;
    }
    render();
  }

  /** Loads what the form says now: a search still waiting on its pause is in it, so it is off. */
  function loadCurrent(): Promise<void> {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    lastText = form.text.trim();
    lastChoices = choicesKey();
    return loadMatrix(serviceFilter());
  }

  /**
   * Mount, Refresh, a push, a poll or a return from the rail: the view's settings (it read them
   * first), then the attention list and the matrix.
   */
  async function reloadAll(): Promise<void> {
    if (disposed) return;
    const before = JSON.stringify(serviceFilter());
    applySettings();
    // The settings may have changed the filter (a repo gone): load that one.
    const changed = JSON.stringify(serviceFilter()) !== before;
    lastChoices = choicesKey();
    await Promise.all([loadAttention(), changed ? loadCurrent() : loadMatrix()]);
  }

  function onFormChange(): void {
    const text = form.text.trim();
    if (choicesKey() !== lastChoices) {
      void loadCurrent();
    } else if (text !== lastText) {
      lastText = text;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = undefined;
        if (!disposed) void loadMatrix(serviceFilter());
      }, SEARCH_DEBOUNCE_MS);
    }
    render();
  }

  function setForm(next: MatrixFilterForm): void {
    form = next;
    onFormChange();
  }

  /** Both Clear buttons go (disabled, or with their block): focus goes to the search. */
  const clearFilters = (): void => {
    setForm(emptyMatrixFilterForm());
    textInput.focus();
  };

  // --- elements -------------------------------------------------------------------------------
  const section = el("section", "tracker-matrix");
  const title = el("h2", "tracker-pane-title", M.title);

  const settingsSlot = el("div", "tracker-matrix-alert");

  // The filter bar (PT matrix-filters.vue): native controls, PT's order.
  const bar = el("div", "tracker-matrix-filters");
  bar.setAttribute("role", "search");
  bar.setAttribute("aria-label", M.filterLabel);

  const textInput = el("input", "tracker-input tracker-filter-search-input");
  textInput.id = "tracker-matrix-filter-text";
  textInput.type = "search";
  textInput.spellcheck = false;
  textInput.placeholder = M.searchPlaceholder;
  textInput.dataset.testid = "filter-text";
  textInput.addEventListener("input", () => setForm({ ...form, text: textInput.value }));
  const searchLabel = el("label", "tracker-filter");
  searchLabel.htmlFor = textInput.id;
  const searchBox = el("span", "tracker-filter-search");
  searchBox.append(icon("search", 16, "tracker-filter-search-icon"), textInput);
  searchLabel.append(el("span", "tracker-filter-label", M.search), searchBox);

  const reposField = el("fieldset", "tracker-filter tracker-filter-repos");
  const reposList = el("div", "tracker-filter-checks");
  reposField.append(el("legend", "tracker-filter-label", M.repos), reposList);
  let reposKey: string | undefined;
  /** Each repo's checkbox by repo id, kept across reloads so focus on one stays. */
  const repoBoxes = new Map<string, RepoBox>();

  function selectField(
    name: "kind" | "state" | "status",
    label: string,
    anyLabel: string,
    options: ReadonlyArray<readonly [string, string]>,
  ): { label: HTMLLabelElement; select: HTMLSelectElement } {
    const select = el("select", "tracker-select");
    select.id = `tracker-matrix-filter-${name}`;
    select.dataset.testid = `filter-${name}`;
    for (const [value, text] of [["", anyLabel] as const, ...options]) {
      const option = el("option", undefined, text);
      option.value = value;
      select.append(option);
    }
    // Native selects hold "" for "any"; the form holds null.
    select.addEventListener("change", () =>
      setForm({ ...form, [name]: select.value === "" ? null : select.value }),
    );
    const wrap = el("label", "tracker-filter");
    wrap.htmlFor = select.id;
    wrap.append(el("span", "tracker-filter-label", label), select);
    return { label: wrap, select };
  }
  const kindField = selectField(
    "kind",
    M.kind,
    M.anyKind,
    KINDS.map((kind) => [kind, kindLabel(kind, language)] as const),
  );
  const stateField = selectField(
    "state",
    M.state,
    M.anyState,
    STATES.map((state) => [state, stateLabel(state, language)] as const),
  );
  const statusField = selectField(
    "status",
    M.environmentStatus,
    M.anyStatus,
    STATUS_SEVERITY_ORDER.map((status) => [status, statusLabel(status, language)] as const),
  );

  const attentionBox = el("input", "tracker-filter-checkbox");
  attentionBox.type = "checkbox";
  attentionBox.id = "tracker-matrix-filter-attention";
  attentionBox.dataset.testid = "filter-attention";
  attentionBox.addEventListener("change", () =>
    setForm({ ...form, attentionOnly: attentionBox.checked }),
  );
  const attentionLabel = el("label", "tracker-filter-check");
  attentionLabel.htmlFor = attentionBox.id;
  attentionLabel.append(attentionBox, document.createTextNode(M.attentionOnly));
  const attentionHint = el("span", "tracker-filter-hint", M.attentionUnavailable);
  attentionHint.id = "tracker-matrix-filter-attention-hint";
  const attentionField = el("div", "tracker-filter tracker-filter-attention");
  attentionField.append(attentionLabel, attentionHint);

  const clearButton = el("button", "tracker-btn tracker-btn--ghost");
  clearButton.type = "button";
  clearButton.dataset.testid = "clear-filters";
  clearButton.append(icon("filter-x", 16), el("span", undefined, M.clearFilters));
  clearButton.addEventListener("click", clearFilters);

  bar.append(
    searchLabel,
    reposField,
    kindField.label,
    stateField.label,
    statusField.label,
    attentionField,
    clearButton,
  );

  // Always present so screen readers announce the text changing, not a node appearing.
  const statusLine = el("p", "tracker-matrix-status");
  statusLine.setAttribute("role", "status");
  statusLine.dataset.testid = "matrix-updating";

  const reloadErrorSlot = el("div", "tracker-matrix-alert");
  const loadErrorSlot = el("div", "tracker-matrix-alert");

  const rowsBox = el("div", "tracker-matrix-rows");
  rowsBox.dataset.testid = "matrix-rows";

  const legend = buildLegend();

  const loadingBox = el("div", "tracker-matrix-loading");
  loadingBox.dataset.testid = "matrix-loading";
  loadingBox.append(el("span", "sr-only", M.loading));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton"));
  }

  const noMatchClear = el("button", "tracker-btn tracker-btn--small", M.clearFilters);
  noMatchClear.type = "button";
  noMatchClear.addEventListener("click", clearFilters);
  const noMatchBox = el("div", "tracker-matrix-no-match");
  noMatchBox.dataset.testid = "matrix-no-match";
  noMatchBox.append(
    createEmptyState({
      title: M.noMatchTitle,
      description: M.noMatchText,
      actions: [noMatchClear],
    }),
  );
  const noReposBox = el("div");
  noReposBox.append(createEmptyState({ title: M.noReposTitle, description: M.noReposText }));
  const noFeaturesBox = el("div");
  noFeaturesBox.append(
    createEmptyState({ title: M.noFeaturesTitle, description: M.noFeaturesText }),
  );

  /** Holds the one block the state calls for (PT's v-if chain): rows and legend, or a fallback. */
  const content = el("div", "tracker-matrix-content");

  section.append(title, settingsSlot, bar, statusLine, reloadErrorSlot, loadErrorSlot, content);

  function buildLegend(): HTMLElement {
    const box = el("section", "tracker-matrix-legend");
    box.dataset.testid = "matrix-legend";
    const heading = el("h3", "tracker-matrix-legend-title", M.legend);
    heading.id = "tracker-matrix-legend-heading";
    box.setAttribute("aria-labelledby", heading.id);
    const list = el("dl", "tracker-matrix-legend-list");
    const entry = (term: Node[], description: string): void => {
      const item = el("div", "tracker-matrix-legend-item");
      const dt = el("dt");
      dt.append(...term);
      item.append(dt, el("dd", undefined, description));
      list.append(item);
    };
    // Worst first, the order cells roll up in.
    for (const status of STATUS_SEVERITY_ORDER) {
      entry(
        [statusIcon(status), el("span", undefined, statusLabel(status, language))],
        statusDescription(status, language),
      );
    }
    for (const flag of FLAGS) entry([cellBadge(flag, language)], flagDescription(flag, language));
    entry([cellBadge("drift", language)], driftDescription(language));
    box.append(heading, list);
    return box;
  }

  // An error banner is role="alert": the node stays while the same error stands.
  type Slot = { error?: TrackerError; title?: string };
  const slots = new Map<HTMLElement, Slot>();
  function showError(
    slot: HTMLElement,
    error: TrackerError | undefined,
    titleText: string,
    onRetry: () => void,
    testid?: string,
  ): void {
    const shown = slots.get(slot);
    if (sameError(shown?.error, error) && shown?.title === titleText) return;
    slots.set(slot, error === undefined ? {} : { error, title: titleText });
    if (error === undefined) {
      slot.replaceChildren();
      return;
    }
    const box = createErrorState({ error, title: titleText, onRetry, language });
    if (testid !== undefined) box.dataset.testid = testid;
    slot.replaceChildren(box);
  }

  // --- the table ------------------------------------------------------------------------------
  /** Each drawn cell's disposer, by its node: released when the table lets go of its row. */
  const cells = new Map<HTMLElement, StatusCell>();

  function statusCell(
    featureId: string,
    cell: FeatureEnvironmentStatus | RepositoryEnvironmentStatus,
    extra: { repositoryNames?: ReadonlyMap<string, string>; holds?: MatrixRow["feature"]["holds"] },
  ): HTMLElement {
    const made = createStatusCell({ featureId, cell, language, onOpen: openFeature, ...extra });
    made.element.dataset.matrixCell = "";
    cells.set(made.element, made);
    return made.element;
  }

  /** The cells inside a dropped row, or every cell (the table or the screen goes). */
  function releaseCells(row: HTMLElement | undefined): void {
    const nodes =
      row === undefined
        ? [...cells.keys()]
        : row.querySelectorAll<HTMLElement>("[data-matrix-cell]");
    for (const node of nodes) {
      cells.get(node)?.dispose();
      cells.delete(node);
    }
  }

  // What every row reads beside itself: the repos' names and labels. A change bumps the version,
  // which is in every row's key, so each row redraws.
  let repositoryNames = new Map<string, string>();
  let repositoryLabels = new Map<string, string>();
  let shortLabels = new Map<string, string>();
  let outsideKey = "";
  let outsideVersion = 0;
  const repositoryName = (id: string): string => repositoryNames.get(id) ?? id;

  function applyOutside(): void {
    const listed = workspaceRepositories();
    const names = new Map(listed.map(({ id, owner, name }) => [id, `${owner}/${name}`]));
    const labels = new Map(listed.map(({ id, label }) => [id, label]));
    const shorts = shortRepositoryLabels(listed);
    const key = JSON.stringify([...names, ...labels, ...shorts]);
    if (key === outsideKey) return;
    outsideKey = key;
    outsideVersion += 1;
    repositoryNames = names;
    repositoryLabels = labels;
    shortLabels = shorts;
  }

  /** Each row object's JSON, made once: a redraw with the same rows doesn't stringify them again. */
  const rowJson = new WeakMap<MatrixRow, string>();
  const rowKey = (row: MatrixRow): string => {
    let json = rowJson.get(row);
    if (json === undefined) {
      json = JSON.stringify(row);
      rowJson.set(row, json);
    }
    return `${json}|${outsideVersion}`;
  };

  function chip(repositoryId: string): HTMLElement {
    return ltr("tracker-matrix-chip", shortLabels.get(repositoryId) ?? repositoryId);
  }

  function columns(): TableColumn<MatrixRow, string>[] {
    return [
      {
        id: "expand",
        header: M.columnExpand,
        headerHidden: true,
        className: "tracker-matrix-expand",
        expander: { label: (row, open) => M.expandRepos(row.feature.id, open) },
      },
      {
        id: "id",
        header: M.columnId,
        cell: (row) => ltr("tracker-matrix-id", row.feature.id),
        sort: { value: (row) => row.feature.id, compare: compareAlphanumeric },
      },
      {
        id: "kind",
        header: M.columnKind,
        cell: (row) => {
          const kind = el("span", "tracker-matrix-kind");
          kind.dataset.testid = "kind";
          kind.append(el("span", undefined, kindLabel(row.feature.kind, language)));
          if (row.feature.kindGuessed) {
            const guess = el("span", "tracker-matrix-muted");
            guess.dataset.testid = "kind-guessed";
            guess.title = M.guessedTitle;
            const mark = el("span", undefined, "?");
            mark.setAttribute("aria-hidden", "true");
            guess.append(document.createTextNode(" "), mark, el("span", "sr-only", M.guessed));
            kind.append(guess);
          }
          return kind;
        },
      },
      {
        id: "title",
        header: M.columnTitle,
        className: "tracker-matrix-title-cell",
        cell: (row) => {
          const link = el("a", "tracker-matrix-title", row.feature.title);
          link.href = `#tracker/feature/${encodeURIComponent(row.feature.id)}`;
          link.dataset.testid = "feature-title";
          link.dataset.focusKey = "title";
          link.addEventListener("click", (event) => {
            event.preventDefault();
            openFeature(row.feature.id);
          });
          return link;
        },
        subCell: (repositoryId) => ltr("tracker-matrix-muted", repositoryName(repositoryId)),
        sort: { value: (row) => row.feature.title, compare: compareText },
      },
      {
        id: "repositories",
        header: M.columnRepos,
        cell: (row) => {
          const list = el("span", "tracker-matrix-chips");
          for (const id of row.feature.repositoryIds) {
            const item = el("span", "tracker-matrix-chip-wrap");
            item.dataset.testid = "repo-chip";
            item.title = `${isolate(repositoryName(id))} (${isolate(repositoryLabels.get(id) ?? id)})`;
            const short = chip(id);
            short.setAttribute("aria-hidden", "true");
            item.append(short, ltr("sr-only", repositoryName(id)));
            list.append(item);
          }
          return list;
        },
        subCell: (repositoryId) => {
          const short = chip(repositoryId);
          short.setAttribute("aria-hidden", "true");
          return short;
        },
      },
      ...environments.map(
        ({ name }): TableColumn<MatrixRow, string> => ({
          id: environmentColumnId(name),
          header: ltr("tracker-matrix-env-name", name),
          cell: (row) => {
            const cell = cellFor(row, name);
            if (cell === undefined) {
              const none = el("span", "tracker-matrix-muted", M.notComputed);
              none.dataset.testid = "no-status";
              return none;
            }
            return statusCell(row.feature.id, cell, {
              repositoryNames,
              holds: row.feature.holds,
            });
          },
          subCell: (repositoryId, row) => {
            const part = repositoryPart(row, name, repositoryId);
            if (part !== undefined) return statusCell(row.feature.id, part, {});
            const none = el("span", "tracker-matrix-muted");
            none.dataset.testid = "no-repository-part";
            const dash = el("span", undefined, "—");
            dash.setAttribute("aria-hidden", "true");
            none.append(dash, el("span", "sr-only", M.noPart(name)));
            return none;
          },
          // Ascending is worst first; rows without a status (archived) go last either way.
          sort: {
            value: (row) => {
              const cell = cellFor(row, name);
              return cell === undefined ? undefined : statusSeverity(cell.status);
            },
          },
        }),
      ),
      {
        id: "lastActivity",
        header: M.columnLastActivity,
        className: "tracker-matrix-activity",
        cell: (row) => {
          const box = el("span");
          box.dataset.testid = "last-activity";
          if (row.lastActivityAt === null) {
            box.append(el("span", "tracker-matrix-muted", M.unknownActivity));
          } else {
            const time = el("time", undefined, formatDateTime(row.lastActivityAt));
            time.dateTime = row.lastActivityAt;
            box.append(time);
          }
          return box;
        },
        sort: {
          value: (row) =>
            row.lastActivityAt === null ? undefined : Date.parse(row.lastActivityAt),
          descFirst: true,
        },
      },
    ];
  }

  function makeTable(): Table<MatrixRow> {
    return createTable<MatrixRow, string>({
      columns: columns(),
      className: "tracker-matrix-table",
      rowId: (row) => row.feature.id,
      // The row's own data and what its cells read from outside it: either changing redraws it.
      rowKey,
      subRows: (row) => row.status?.repositoryIds ?? [],
      decorateRow: (tr, row) => {
        tr.dataset.testid = "feature-row";
        tr.dataset.featureId = row.feature.id;
      },
      decorateSubRow: (tr, repositoryId) => {
        tr.dataset.testid = "repo-row";
        tr.dataset.repositoryId = repositoryId;
      },
      onDrop: (tr) => releaseCells(tr),
      sorting,
      onSortingChange: (next) => {
        sorting = next;
      },
      expanded,
      onExpandedChange: (next) => {
        expanded = new Set(next);
      },
    });
  }

  // The settings the view holds now, so the first table has their columns.
  applySettings();
  let tableColumnsKey = JSON.stringify(environments.map(({ name }) => name));
  let table = makeTable();
  rowsBox.append(table.element);
  /** The rows last given to the table, and the outside version they were drawn with. */
  let tableRows: readonly MatrixRow[] = [];
  let tableVersion = outsideVersion;
  /** Focus in a table replaced (new columns), put back once the new one has its rows. */
  let pendingFocus: TableFocus | null = null;

  // --- drawing --------------------------------------------------------------------------------
  function repoBox(repository: Repository): RepoBox {
    const box = el("input", "tracker-filter-checkbox");
    box.type = "checkbox";
    box.id = `tracker-matrix-filter-repo-${repository.id}`;
    box.value = repository.id;
    box.dataset.testid = `filter-repo-${repository.id}`;
    box.addEventListener("change", () => {
      const others = form.repositoryIds.filter((id) => id !== repository.id);
      setForm({ ...form, repositoryIds: box.checked ? [...others, repository.id] : others });
    });
    const name = ltr("tracker-filter-repo-label", repository.label);
    const label = el("label", "tracker-filter-check");
    label.htmlFor = box.id;
    label.append(box, name);
    return { label, box, name };
  }

  function renderRepositoryFilter(): void {
    const listed = workspaceRepositories();
    const key = JSON.stringify(listed.map(({ id, label }) => [id, label]));
    if (key !== reposKey) {
      reposKey = key;
      const focused = document.activeElement;
      const wanted: HTMLElement[] = [];
      const seen = new Set<string>();
      for (const repository of listed) {
        seen.add(repository.id);
        let entry = repoBoxes.get(repository.id);
        if (entry === undefined) {
          entry = repoBox(repository);
          repoBoxes.set(repository.id, entry);
        } else if (entry.name.textContent !== repository.label) {
          entry.name.textContent = repository.label;
        }
        wanted.push(entry.label);
      }
      for (const id of [...repoBoxes.keys()]) if (!seen.has(id)) repoBoxes.delete(id);
      if (wanted.length === 0) wanted.push(el("span", "tracker-matrix-muted", M.noRepositories));
      // Move only what is out of place, so a kept checkbox isn't taken out and put back.
      let cursor: ChildNode | null = reposList.firstChild;
      for (const node of wanted) {
        if (node === cursor) cursor = cursor.nextSibling;
        else reposList.insertBefore(node, cursor);
      }
      while (cursor !== null) {
        const next: ChildNode | null = cursor.nextSibling;
        cursor.remove();
        cursor = next;
      }
      if (
        focused instanceof HTMLElement &&
        focused.isConnected &&
        document.activeElement !== focused
      ) {
        focused.focus();
      }
    }
    for (const [id, { box }] of repoBoxes) box.checked = form.repositoryIds.includes(id);
  }

  function renderFilters(attentionAvailable: boolean): void {
    if (textInput.value !== form.text) textInput.value = form.text;
    renderRepositoryFilter();
    kindField.select.value = form.kind ?? "";
    stateField.select.value = form.state ?? "";
    statusField.select.value = form.status ?? "";
    attentionBox.checked = form.attentionOnly;
    attentionBox.disabled = !attentionAvailable;
    attentionField.classList.toggle("tracker-filter--off", !attentionAvailable);
    attentionHint.hidden = attentionAvailable;
    if (attentionAvailable) attentionBox.removeAttribute("aria-describedby");
    else attentionBox.setAttribute("aria-describedby", attentionHint.id);
    clearButton.disabled = !isMatrixFilterActive(form);
  }

  function renderOutside(): void {
    const columnsKey = JSON.stringify(environments.map(({ name }) => name));
    if (columnsKey !== tableColumnsKey) {
      // New columns, new table; the old one's cells go with it, and focus moves to the new one.
      tableColumnsKey = columnsKey;
      pendingFocus = table.focusSpot();
      releaseCells(undefined);
      table = makeTable();
      tableRows = [];
      rowsBox.replaceChildren(table.element);
    } else if (JSON.stringify(table.sorting()) !== JSON.stringify(sorting)) {
      table.setSorting(sorting);
    }
  }

  /** Gives the table its rows, unless they are the very rows it has, drawn with the same names. */
  function setTableRows(next: readonly MatrixRow[]): void {
    const same =
      tableVersion === outsideVersion &&
      next.length === tableRows.length &&
      next.every((row, i) => row === tableRows[i]);
    if (!same) {
      tableRows = next;
      tableVersion = outsideVersion;
      table.setRows(next);
    }
    if (pendingFocus !== null) {
      table.restoreFocus(pendingFocus);
      pendingFocus = null;
    }
  }

  function render(): void {
    if (disposed) return;
    const attentionAvailable = attentionLoaded && attentionError === undefined;
    renderFilters(attentionAvailable);
    renderOutside();

    showError(settingsSlot, settingsError, M.settingsFailed, () => void context.reloadSettings());

    const visible = filterRowsInView(
      rows,
      { ...form, attentionOnly: form.attentionOnly && attentionAvailable },
      attentionIds,
    );
    const filterActive = isMatrixFilterActive(form);
    const showsNoMatch = loaded && visible.length === 0 && filterActive;
    /** Another filter is loading over rows already shown, so those rows are about to change. */
    const updating = loading && loaded && !sameFilter(requestedFilter, shownFilter);
    // Said only over what the load will replace: the rows, or the "no features match" state.
    const busy = updating && (visible.length > 0 || showsNoMatch);
    // Rows are on screen, current or from the stored snapshot, so a failed load keeps them.
    const rowsShown = loaded || snapshotAsOf !== undefined;

    const line = busy
      ? M.updating
      : snapshotAsOf !== undefined
        ? loading
          ? M.refreshingAsOf(formatDateTime(snapshotAsOf))
          : M.showingAsOf(formatDateTime(snapshotAsOf))
        : "";
    if (statusLine.textContent !== line) statusLine.textContent = line;

    const retry = (): void => void loadMatrix();
    showError(
      reloadErrorSlot,
      rowsShown ? matrixError : undefined,
      M.reloadFailed,
      retry,
      "matrix-reload-error",
    );
    showError(loadErrorSlot, rowsShown ? undefined : matrixError, M.loadFailed, retry);

    const failedEmpty = matrixError !== undefined && !rowsShown;
    const showRows = !failedEmpty && visible.length > 0;
    const showLoading = !failedEmpty && !showRows && !loaded && loading;
    const showNoMatch = !failedEmpty && !showRows && !showLoading && showsNoMatch;
    const showNoRepos =
      !failedEmpty &&
      !showRows &&
      !showLoading &&
      !showNoMatch &&
      settingsError === undefined &&
      settingsLoaded &&
      workspaceRepositories().length === 0;
    const showNoFeatures =
      !failedEmpty && !showRows && !showLoading && !showNoMatch && !showNoRepos && loaded;

    setTableRows(showRows ? visible : []);
    rowsBox.setAttribute(
      "aria-busy",
      updating || (snapshotAsOf !== undefined && loading) ? "true" : "false",
    );
    rowsBox.classList.toggle("tracker-matrix-rows--dim", updating);
    noMatchBox.setAttribute("aria-busy", updating ? "true" : "false");
    noMatchBox.classList.toggle("tracker-matrix-rows--dim", updating);
    const blocks = showRows
      ? [rowsBox, legend]
      : showLoading
        ? [loadingBox]
        : showNoMatch
          ? [noMatchBox]
          : showNoRepos
            ? [noReposBox]
            : showNoFeatures
              ? [noFeaturesBox]
              : [];
    // Moved only when the block changes, so focus inside the rows stays put.
    const current = [...content.children];
    if (current.length !== blocks.length || blocks.some((block, i) => current[i] !== block)) {
      content.replaceChildren(...blocks);
    }
  }

  void reloadAll();

  return {
    element: section,
    reload: reloadAll,
    dispose() {
      disposed = true;
      clearTimeout(searchTimer);
      releaseCells(undefined);
    },
  };
};
