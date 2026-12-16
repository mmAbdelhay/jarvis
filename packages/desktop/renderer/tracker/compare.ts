// The Compare screen (P3 T5; catalog §4.8): PT views/compare/compare-view.vue with its pickers
// (components/compare/environment-picker.vue), sections (comparison-section.vue) and store
// (stores/compare/compare-store.ts). PT kept the picks and filters in the address
// (`?a&b&kind&repo&text`); here they are the route's query: the screen starts from it, takes a
// new one in show(), and writes every change back (context.replaceRoute, PT router.replace). The
// view keeps the screen mounted while the user is elsewhere, so returning finds the same
// comparison, and keeps the query through a workspace switch, which drops the screen (PT's
// clear(), which left the address alone). Read only: no write calls.
//
// Loads: the settings come from the view (context.settings(); the open workspace scopes every
// call, its environments are the pickers, its repos the Repo filter). Only the latest call
// writes, and only while the workspace it was asked for is still the open one. A background
// reload leaves unchanged rows' nodes alone (the table's keyed rows), and every status cell is
// disposed when its row goes. No innerHTML: titles and names come from git and GitHub.
import type {
  EnvironmentComparison,
  EnvironmentComparisonEntry,
  EnvironmentComparisonFilter,
  EnvironmentComparisonSide,
  FeatureKind,
  Repository,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el, ltr, setText } from "./dom.js";
import { call, sameError } from "./ipc.js";
import { createEmptyState, createErrorState } from "./feedback.js";
import { icon } from "./icons.js";
import {
  COMPARISON_SECTIONS,
  type CompareQuery,
  type ComparisonSection,
  describeComparisonError,
  describeSide,
  type EnvironmentPicks,
  promotionHint,
  resolvePicks,
  sectionEmptyLine,
  sectionTitle,
  toComparisonFilter,
} from "./lib/compare/compare-display.js";
import { kindLabel } from "./lib/matrix/status-display.js";
import type { ScreenContext, TrackerRoute, TrackerScreen } from "./screens.js";
import { createStatusCell, type StatusCell } from "./status-cell.js";
import { createTable, type Table, type TableColumn } from "./table.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type CompareApi = Pick<TrackerViewApi, "trackerCompareEnvironments">;

/** How long typing must pause before the search is applied (PT useDebounceFn). */
export const SEARCH_DEBOUNCE_MS = 250;

const KINDS: readonly FeatureKind[] = ["feature", "bug", "hotfix"];
const SKELETON_LINES = 4;

type Entry = EnvironmentComparisonEntry & { side?: EnvironmentComparisonSide };

interface ComparisonRequest {
  environmentA: string;
  environmentB: string;
  filter: EnvironmentComparisonFilter;
}

// Key order differs between filters built in different places (PT compare-store requestKey).
const requestKey = (request: ComparisonRequest | null): string =>
  request === null
    ? "null"
    : JSON.stringify([
        request.environmentA,
        request.environmentB,
        request.filter.kind,
        request.filter.repo,
        request.filter.text,
      ]);

const emptyQuery = (): CompareQuery => ({ a: null, b: null, kind: null, repo: null, text: null });

/** A route's query in full: what it leaves out is unset, as in PT's address. */
const queryOf = (route: TrackerRoute): CompareQuery => ({
  ...emptyQuery(),
  ...(route.screen === "compare" ? route.query : undefined),
});

/** The query as the route carries it: only what is set (PT toCompareQuery). */
function routeQuery(query: CompareQuery): Partial<CompareQuery> {
  const set: Partial<CompareQuery> = {};
  if (query.a !== null) set.a = query.a;
  if (query.b !== null) set.b = query.b;
  if (query.kind !== null) set.kind = query.kind;
  if (query.repo !== null) set.repo = query.repo;
  if (query.text !== null) set.text = query.text;
  return set;
}

const sameQuery = (left: CompareQuery, right: CompareQuery): boolean =>
  left.a === right.a &&
  left.b === right.b &&
  left.kind === right.kind &&
  left.repo === right.repo &&
  left.text === right.text;

/** Puts `nodes` in `box` unless it holds exactly those already, so focus inside stays put. */
function place(box: HTMLElement, nodes: readonly Node[]): void {
  const current = [...box.childNodes];
  if (current.length !== nodes.length || nodes.some((node, i) => current[i] !== node)) {
    box.replaceChildren(...nodes);
  }
}

/** PT's `/compare`: the route's query is PT's address query on arrival. */
export function createCompareScreen(context: ScreenContext, route: TrackerRoute): TrackerScreen {
  const api: CompareApi = context.api;
  const { language, openFeature } = context;
  const C = MESSAGES.trackerCompareUi(language);

  // --- settings (the view's): taken in at each reload ------------------------------------------
  let workspaceId: string | undefined;
  let repositories: readonly Repository[] = [];
  let names: readonly string[] = [];
  let settingsLoaded = false;
  let settingsError: TrackerError | undefined;

  // --- the query (PT's address) and the comparison (PT compare store) --------------------------
  let query: CompareQuery = queryOf(route);
  let comparison: EnvironmentComparison | null = null;
  let latestRequest: ComparisonRequest | null = null;
  let shownRequest: ComparisonRequest | null = null;
  /** The request `error` belongs to, so an old pick's error never stands for a new one. */
  let failedRequest: ComparisonRequest | null = null;
  let loading = false;
  let error: TrackerError | undefined;
  let loaded = false;
  let latestCall = 0;
  /** The request last seen (PT's watch on the serialised request). */
  let watchedKey = "";
  let disposed = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const inScope = (asked: string | undefined): boolean => !disposed && asked === workspaceId;

  const picks = (): EnvironmentPicks => resolvePicks(names, query.a, query.b);
  const tooFew = (): boolean => settingsLoaded && names.length < 2;
  const isLatest = (request: ComparisonRequest | null): boolean =>
    latestRequest !== null && request !== null && requestKey(latestRequest) === requestKey(request);

  function currentRequest(): ComparisonRequest | null {
    const { a, b } = picks();
    if (a === null || b === null || a === b || tooFew()) return null;
    return { environmentA: a, environmentB: b, filter: toComparisonFilter(query) };
  }

  // --- loading --------------------------------------------------------------------------------
  /**
   * On a workspace switch: the old workspace's comparison goes. The query stays, as PT's address
   * did; a pick the new workspace lacks shows as gone, with its "Use the defaults".
   */
  function clear(): void {
    comparison = null;
    latestRequest = null;
    shownRequest = null;
    failedRequest = null;
    loading = false;
    error = undefined;
    loaded = false;
    latestCall += 1;
    watchedKey = "";
  }

  function applySettings(): void {
    settingsError = context.settingsError();
    const read = context.settings();
    if (read === undefined) return;
    if (settingsLoaded && read.openWorkspaceId !== workspaceId) clear();
    workspaceId = read.openWorkspaceId;
    repositories = read.repositories.filter((repository) => repository.workspaceId === workspaceId);
    names = read.environments.map(({ name }) => name);
    settingsLoaded = true;
    applyOutside();
  }

  /** The filter with the open workspace; left out when it is empty. */
  const scoped = (
    filter: EnvironmentComparisonFilter,
    workspace: string | undefined,
  ): [EnvironmentComparisonFilter] | [] => {
    const withScope = { ...filter, ...(workspace === undefined ? {} : { workspace }) };
    return Object.keys(withScope).length === 0 ? [] : [withScope];
  };

  /** Loads `next`, or the latest pick again. */
  async function load(next: ComparisonRequest | null = latestRequest): Promise<void> {
    if (next === null || disposed) return;
    latestRequest = next;
    latestCall += 1;
    const ticket = latestCall;
    const workspace = workspaceId;
    loading = true;
    render();
    const answer = await call(() =>
      api.trackerCompareEnvironments(
        next.environmentA,
        next.environmentB,
        ...scoped(next.filter, workspace),
      ),
    );
    if (ticket !== latestCall || !inScope(workspace)) return;
    loading = false;
    if (answer.ok) {
      comparison = answer.value;
      shownRequest = next;
      error = undefined;
      failedRequest = null;
      loaded = true;
    } else {
      // The error stays until the next call settles, so a repeated failure doesn't flicker.
      error = answer.error;
      failedRequest = next;
    }
    render();
  }

  /** PT's watch on the request: a new request loads at once. */
  function syncRequest(): void {
    const next = currentRequest();
    const key = requestKey(next);
    if (key === watchedKey) return;
    watchedKey = key;
    if (next !== null) void load(next);
  }

  /** Every pick and filter change (PT router.replace): the resolved picks go in with it. */
  function setQuery(change: Partial<CompareQuery>): void {
    query = { ...query, ...picks(), ...change };
    context.replaceRoute({ screen: "compare", query: routeQuery(query) });
    render();
    syncRequest();
  }

  /**
   * Mount, Refresh, a push, a poll or a return from the rail: the view's settings (it read them
   * first), then the comparison asked for now, read again.
   */
  async function reloadAll(): Promise<void> {
    if (disposed) return;
    applySettings();
    const next = currentRequest();
    watchedKey = requestKey(next);
    if (next === null) {
      render();
      return;
    }
    await load(next);
  }

  // --- elements -------------------------------------------------------------------------------
  const section = el("section", "tracker-compare");
  const title = el("h1", "tracker-pane-title", C.title);
  const settingsSlot = el("div", "tracker-compare-alert");

  const tooFewBox = el("div");
  tooFewBox.dataset.testid = "compare-too-few";
  const addEnvironment = el("button", "tracker-btn tracker-btn--small", C.openEnvironments);
  addEnvironment.type = "button";
  addEnvironment.dataset.testid = "compare-add-environment";
  addEnvironment.addEventListener("click", () => context.openSettings("environments"));
  tooFewBox.append(
    createEmptyState({
      title: C.tooFewTitle,
      description: C.tooFewText,
      actions: [addEnvironment],
    }),
  );

  const toolbar = el("div", "tracker-compare-toolbar");

  function field(label: string, control: HTMLElement): HTMLLabelElement {
    const wrap = el("label", "tracker-filter");
    wrap.htmlFor = control.id;
    wrap.append(el("span", "tracker-filter-label", label), control);
    return wrap;
  }

  type Picker = { select: HTMLSelectElement; key: string };
  function makePicker(side: "a" | "b"): Picker {
    const select = el("select", "tracker-select tracker-compare-picker");
    select.id = `tracker-compare-${side}`;
    select.dataset.testid = `compare-${side}`;
    select.addEventListener("change", () => setQuery({ [side]: select.value }));
    return { select, key: "" };
  }
  const pickerA = makePicker("a");
  const pickerB = makePicker("b");

  const swapButton = el("button", "tracker-btn tracker-btn--icon");
  swapButton.type = "button";
  swapButton.dataset.testid = "compare-swap";
  swapButton.setAttribute("aria-label", C.swap);
  swapButton.title = C.swap;
  swapButton.append(icon("arrow-left-right", 16));
  swapButton.addEventListener("click", () => {
    const { a, b } = picks();
    setQuery({ a: b, b: a });
  });

  const kindSelect = el("select", "tracker-select");
  kindSelect.id = "tracker-compare-kind";
  kindSelect.dataset.testid = "compare-kind";
  for (const [value, text] of [
    ["", C.anyKind] as const,
    ...KINDS.map((kind) => [kind, kindLabel(kind, language)] as const),
  ]) {
    const option = el("option", undefined, text);
    option.value = value;
    kindSelect.append(option);
  }
  kindSelect.addEventListener("change", () =>
    setQuery({ kind: kindSelect.value === "" ? null : (kindSelect.value as FeatureKind) }),
  );

  const repoSelect = el("select", "tracker-select tracker-compare-repo");
  repoSelect.id = "tracker-compare-repo";
  repoSelect.dataset.testid = "compare-repo";
  repoSelect.addEventListener("change", () =>
    setQuery({ repo: repoSelect.value === "" ? null : repoSelect.value }),
  );
  let repoOptionsKey: string | undefined;

  const textInput = el("input", "tracker-input tracker-compare-search");
  textInput.id = "tracker-compare-text";
  textInput.type = "search";
  textInput.placeholder = C.searchPlaceholder;
  textInput.dataset.testid = "compare-text";
  textInput.value = query.text ?? "";
  // Typing is applied once it pauses; the query then reloads the comparison.
  textInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      if (disposed) return;
      const next = textInput.value;
      if (next.trim() !== (query.text ?? "").trim()) {
        setQuery({ text: next.trim() === "" ? null : next });
      }
    }, SEARCH_DEBOUNCE_MS);
  });

  toolbar.append(
    field(C.environmentA, pickerA.select),
    swapButton,
    field(C.environmentB, pickerB.select),
    field(C.kind, kindSelect),
    field(C.repo, repoSelect),
    field(C.search, textInput),
  );

  const hint = el("p", "tracker-compare-hint");
  hint.dataset.testid = "compare-hint";

  // Always present so screen readers announce the text changing, not a node appearing.
  const statusLine = el("p", "tracker-compare-status");
  statusLine.setAttribute("role", "status");
  statusLine.dataset.testid = "compare-updating";

  const upper = el("div", "tracker-compare-upper");
  const lower = el("div", "tracker-compare-lower");

  // An alert announces when it is put in the page: it goes in when the picks become equal.
  const sameLine = el("p", "tracker-compare-same", C.samePicks);
  sameLine.setAttribute("role", "alert");
  sameLine.dataset.testid = "compare-same";

  const failedBox = el("div", "tracker-compare-failed");
  const failedSlot = el("div");
  const useDefaultsButton = el("button", "tracker-btn tracker-btn--small", C.useDefaults);
  useDefaultsButton.type = "button";
  useDefaultsButton.dataset.testid = "compare-use-defaults";
  useDefaultsButton.addEventListener("click", () => setQuery({ a: null, b: null }));
  const allReposButton = el("button", "tracker-btn tracker-btn--small", C.allRepos);
  allReposButton.type = "button";
  allReposButton.dataset.testid = "compare-all-repos";
  allReposButton.addEventListener("click", () => setQuery({ repo: null }));

  const shownBox = el("div", "tracker-compare-shown");
  const reloadErrorSlot = el("div");
  const sectionsBox = el("div", "tracker-compare-sections");
  sectionsBox.dataset.testid = "compare-sections";
  shownBox.append(reloadErrorSlot, sectionsBox);

  const loadingBox = el("div", "tracker-compare-loading");
  loadingBox.dataset.testid = "compare-loading";
  loadingBox.append(el("span", "sr-only", C.loading));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton tracker-compare-skeleton"));
  }

  section.append(title, settingsSlot, upper, statusLine, lower);

  // An error box is role="alert": the node stays while the same error stands.
  const slots = new Map<HTMLElement, { error?: TrackerError; title?: string }>();
  function showError(
    slot: HTMLElement,
    shownError: TrackerError | undefined,
    titleText: string,
    onRetry: (() => void) | undefined,
    testid: string,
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
      language,
      ...(onRetry === undefined ? {} : { onRetry }),
    });
    box.dataset.testid = testid;
    slot.replaceChildren(box);
  }

  // --- the sections ---------------------------------------------------------------------------
  /** Each drawn cell's disposer, by its node: released when the table lets go of its row. */
  const cells = new Map<HTMLElement, StatusCell>();
  function releaseCells(root: HTMLElement | undefined): void {
    const nodes =
      root === undefined
        ? [...cells.keys()]
        : root.querySelectorAll<HTMLElement>("[data-compare-cell]");
    for (const node of nodes) {
      cells.get(node)?.dispose();
      cells.delete(node);
    }
  }

  // Display names by repo id, for the cells' reasons. A change bumps the version in every row's
  // key, so each row redraws.
  let repositoryNames = new Map<string, string>();
  let outsideKey = "";
  let outsideVersion = 0;
  function applyOutside(): void {
    const next = new Map(repositories.map(({ id, owner, name }) => [id, `${owner}/${name}`]));
    const key = JSON.stringify([...next]);
    if (key === outsideKey) return;
    outsideKey = key;
    outsideVersion += 1;
    repositoryNames = next;
  }

  type SectionView = {
    element: HTMLElement;
    titleText: HTMLElement;
    count: HTMLElement;
    emptyLine: HTMLElement;
    holder: HTMLElement;
    table?: { a: string; b: string; table: Table<Entry> };
  };

  let headingIds = 0;
  function makeSection(name: ComparisonSection): SectionView {
    const element = el("section", "tracker-compare-section");
    element.dataset.testid = `compare-section-${name}`;
    const heading = el("h2", "tracker-compare-section-heading");
    headingIds += 1;
    heading.id = `tracker-compare-heading-${name}-${headingIds}`;
    element.setAttribute("aria-labelledby", heading.id);
    const titleText = el("span");
    titleText.dataset.testid = "compare-section-title";
    const count = el("span", "tracker-compare-section-count");
    count.dataset.testid = "compare-section-count";
    heading.append(titleText, count);
    const emptyLine = el("p", "tracker-compare-section-empty");
    emptyLine.dataset.testid = "compare-section-empty";
    const holder = el("div", "tracker-compare-section-table");
    element.append(heading, holder);
    return { element, titleText, count, emptyLine, holder };
  }
  const sectionViews = new Map(COMPARISON_SECTIONS.map((name) => [name, makeSection(name)]));
  sectionsBox.append(...[...sectionViews.values()].map((view) => view.element));

  const showsSide = (name: ComparisonSection): boolean =>
    name === "heldOrNotTargeted" || name === "unknown";

  function statusCellFor(entry: Entry, side: "a" | "b"): HTMLElement {
    const made = createStatusCell({
      featureId: entry.feature.id,
      cell: side === "a" ? entry.cellA : entry.cellB,
      repositoryNames,
      holds: entry.feature.holds,
      language,
      onOpen: openFeature,
    });
    made.element.dataset.compareCell = "";
    cells.set(made.element, made);
    const wrap = el("span", "tracker-compare-cell");
    wrap.dataset.testid = `compare-cell-${side}`;
    wrap.append(made.element);
    return wrap;
  }

  function columns(name: ComparisonSection, a: string, b: string): TableColumn<Entry>[] {
    const list: TableColumn<Entry>[] = [
      {
        id: "id",
        header: C.columnId,
        cell: (entry) => {
          const link = el("a", "tracker-compare-id");
          link.dir = "ltr";
          link.textContent = entry.feature.id;
          link.href = `#tracker/feature/${encodeURIComponent(entry.feature.id)}`;
          link.dataset.testid = "compare-feature-link";
          link.dataset.focusKey = "id";
          link.addEventListener("click", (event) => {
            event.preventDefault();
            openFeature(entry.feature.id);
          });
          return link;
        },
      },
      {
        id: "kind",
        header: C.columnKind,
        className: "tracker-compare-truncate",
        cell: (entry) => {
          const kind = el("span", undefined, kindLabel(entry.feature.kind, language));
          kind.dataset.testid = "compare-row-kind";
          return kind;
        },
      },
      {
        id: "title",
        header: C.columnTitle,
        className: "tracker-compare-truncate",
        cell: (entry) => {
          const text = el("span", "tracker-compare-title", entry.feature.title);
          text.dataset.testid = "compare-title";
          text.title = entry.feature.title;
          return text;
        },
      },
      {
        id: "a",
        header: ltr("tracker-compare-env", a),
        className: "tracker-compare-env-cell",
        cell: (entry) => statusCellFor(entry, "a"),
      },
      {
        id: "b",
        header: ltr("tracker-compare-env", b),
        className: "tracker-compare-env-cell",
        cell: (entry) => statusCellFor(entry, "b"),
      },
    ];
    if (showsSide(name)) {
      list.push({
        id: "side",
        header: name === "unknown" ? C.sideUnknown : C.sideHeld,
        className: "tracker-compare-side-cell",
        cell: (entry) => {
          if (entry.side === undefined) return null;
          const side = el("span", undefined, describeSide(entry.side, a, b, language));
          side.dataset.testid = "compare-side";
          return side;
        },
      });
    }
    return list;
  }

  /** The same widths in every section, so the columns line up from one table to the next. */
  function colgroup(): HTMLTableColElement {
    const group = el("colgroup");
    for (const width of ["id", "kind", "title", "env", "env", "side"]) {
      group.append(el("col", `tracker-compare-col-${width}`));
    }
    return group;
  }

  function sectionTable(name: ComparisonSection, view: SectionView, a: string, b: string) {
    if (view.table !== undefined && view.table.a === a && view.table.b === b) {
      return view.table.table;
    }
    // New environment names, new headers: the old table's cells go with it.
    if (view.table !== undefined) releaseCells(view.table.table.element);
    const table = createTable<Entry>({
      columns: columns(name, a, b),
      className: "tracker-compare-table",
      rowId: (entry) => entry.feature.id,
      rowKey: (entry) => `${JSON.stringify(entry)}|${outsideVersion}`,
      decorateRow: (tr, entry) => {
        tr.dataset.testid = "compare-row";
        tr.dataset.featureId = entry.feature.id;
      },
      onDrop: (tr) => releaseCells(tr),
    });
    table.element.prepend(colgroup());
    view.table = { a, b, table };
    return table;
  }

  function renderSections(shown: EnvironmentComparison): void {
    const a = shown.environmentA;
    const b = shown.environmentB;
    for (const [name, view] of sectionViews) {
      const entries: Entry[] = shown[name];
      const titleText = sectionTitle(name, a, b, language);
      if (view.titleText.textContent !== titleText) setText(view.titleText, titleText);
      const count = C.sectionCount(entries.length);
      if (view.count.textContent !== count) view.count.textContent = count;
      const table = sectionTable(name, view, a, b);
      table.setRows(entries);
      if (entries.length === 0) {
        const line = sectionEmptyLine(name, a, b, language);
        if (view.emptyLine.textContent !== line) setText(view.emptyLine, line);
        place(view.holder, [view.emptyLine]);
      } else {
        place(view.holder, [table.element]);
      }
    }
  }

  // --- drawing --------------------------------------------------------------------------------
  function renderPicker(picker: Picker, value: string | null, taken: string | null): void {
    const current = value ?? "";
    // A pick that's no longer an environment stays visible instead of a blank box.
    const gone = current !== "" && !names.includes(current);
    const key = JSON.stringify([names, current, taken, gone]);
    if (key !== picker.key) {
      picker.key = key;
      const options: HTMLOptionElement[] = [];
      if (gone) {
        const option = el("option", undefined, C.gone(current));
        option.value = current;
        option.disabled = true;
        options.push(option);
      }
      for (const name of names) {
        const option = el("option", undefined, name);
        option.value = name;
        option.dir = "ltr";
        option.disabled = name === taken;
        options.push(option);
      }
      picker.select.replaceChildren(...options);
    }
    if (picker.select.value !== current) picker.select.value = current;
  }

  function renderRepoOptions(): void {
    const key = JSON.stringify(repositories.map(({ owner, name, label }) => [owner, name, label]));
    if (key !== repoOptionsKey) {
      repoOptionsKey = key;
      const any = el("option", undefined, C.anyRepo);
      any.value = "";
      const options = repositories.map((repository) => {
        const option = el("option", undefined, repository.label);
        option.value = `${repository.owner}/${repository.name}`;
        return option;
      });
      repoSelect.replaceChildren(any, ...options);
    }
    const wanted = query.repo ?? "";
    if (repoSelect.value !== wanted) repoSelect.value = wanted;
  }

  function renderToolbar(current: EnvironmentPicks): void {
    renderPicker(pickerA, current.a, current.b);
    renderPicker(pickerB, current.b, current.a);
    swapButton.disabled = current.a === null || current.b === null;
    const kind = query.kind ?? "";
    if (kindSelect.value !== kind) kindSelect.value = kind;
    renderRepoOptions();
    // The query's text changed elsewhere (a workspace switch): the box follows.
    if (searchTimer === undefined && textInput.value.trim() !== (query.text ?? "").trim()) {
      textInput.value = query.text ?? "";
    }
  }

  function render(): void {
    if (disposed) return;
    showError(
      settingsSlot,
      settingsError,
      C.settingsFailed,
      () => void context.reloadSettings(),
      "compare-settings-error",
    );

    const current = picks();
    const samePicks = current.a !== null && current.a === current.b;
    const failedLatest = error !== undefined && isLatest(failedRequest);
    const showingLatest = isLatest(shownRequest);
    // A failed load of another pick never shows the old comparison under the new pickers, and an
    // older pick's error never shows while a new pick loads.
    const failedOver = failedLatest && showingLatest;
    const failedFresh = failedLatest && !showingLatest;
    const updating = loading && comparison !== null;

    const line = updating ? C.updating : "";
    if (statusLine.textContent !== line) statusLine.textContent = line;

    if (tooFew()) {
      place(upper, [tooFewBox]);
      place(lower, []);
      return;
    }
    renderToolbar(current);
    const showHint = comparison !== null && !failedFresh;
    if (comparison !== null && showHint) {
      const text = promotionHint(comparison.environmentA, comparison.environmentB, language);
      if (hint.textContent !== text) setText(hint, text);
    }
    place(upper, showHint ? [toolbar, hint] : [toolbar]);

    if (samePicks) {
      place(lower, [sameLine]);
      return;
    }
    if (failedFresh && error !== undefined) {
      const notFound = describeComparisonError(error, language);
      showError(
        failedSlot,
        error,
        notFound ?? C.compareFailed,
        notFound === null ? () => void load() : undefined,
        "compare-error",
      );
      const recovery: HTMLElement[] = [];
      if (notFound !== null && error.entity === "environment") recovery.push(useDefaultsButton);
      if (notFound !== null && error.entity === "repository") recovery.push(allReposButton);
      place(failedBox, [failedSlot, ...recovery]);
      place(lower, [failedBox]);
      return;
    }
    if (comparison !== null) {
      showError(
        reloadErrorSlot,
        failedOver ? error : undefined,
        C.reloadFailed,
        () => void load(),
        "compare-reload-error",
      );
      renderSections(comparison);
      sectionsBox.setAttribute("aria-busy", updating ? "true" : "false");
      sectionsBox.classList.toggle("tracker-compare-sections--dim", updating);
      place(lower, [shownBox]);
      return;
    }
    const waiting =
      loading || (currentRequest() === null && !loaded && settingsError === undefined);
    place(lower, waiting ? [loadingBox] : []);
  }

  void reloadAll();

  return {
    element: section,
    reload: reloadAll,
    show(next) {
      // A plain rail move brings no query: the screen keeps its own.
      if (next.screen !== "compare" || next.query === undefined) return;
      const wanted = queryOf(next);
      if (sameQuery(wanted, query)) return;
      // The address changed under the box: what was being typed gives way to it, as in PT.
      clearTimeout(searchTimer);
      searchTimer = undefined;
      query = wanted;
      render();
      syncRequest();
    },
    dispose() {
      disposed = true;
      clearTimeout(searchTimer);
      releaseCells(undefined);
    },
  };
}
