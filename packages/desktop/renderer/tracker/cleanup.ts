// The Cleanup screen, read only (P3 T5; catalog §4.9): PT views/cleanup/cleanup-view.vue with its
// table (components/cleanup/cleanup-table.vue) and store (stores/cleanup/cleanup-store.ts). The
// store's repo filter and sort live in the screen, which the view keeps mounted while the user
// is elsewhere, so both survive a visit. A workspace switch drops the screen and with it the repo
// filter (PT's clear()); the sort, which PT's clear() left alone, is written to the route
// (context.replaceRoute), so the screen made after the switch starts from it.
// Deleting and restoring branches (spec 021: the Select column, the delete selection bar, the
// deletion checks, the Deleted branches section and both dialogs) are P4; each has a `P4:` mark
// where it mounts.
//
// Loads: the settings come from the view (context.settings(); the open workspace scopes the
// list, its repos fill the filter). The whole workspace list is read and the repo filter applied
// here, so a repo removed from the settings can't fail the load. Only the latest call writes, and
// only while the workspace it was asked for is still the open one. A background reload leaves
// unchanged rows' nodes alone (the table's keyed rows). No innerHTML: branch names, authors and
// details come from git and GitHub.
import type { CleanupItem, Repository, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el, ltr } from "./dom.js";
import { call, sameError } from "./ipc.js";
import { createEmptyState, createErrorState } from "./feedback.js";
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
import type { ScreenFactory, TrackerScreen } from "./screens.js";
import { createTable, type SortingState, type TableColumn } from "./table.js";

/** The bridge calls this screen makes; the settings come from the view (context.settings()). */
export type CleanupApi = Pick<TrackerViewApi, "trackerListCleanup">;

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

  const repositoryLabel = (id: string): string => repositoriesById.get(id)?.label ?? id;

  // --- loading --------------------------------------------------------------------------------
  /** On a workspace switch: the old workspace's branches and repo filter go. */
  function clear(): void {
    items = [];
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
    } else {
      // The error stays until the next call settles, so a repeated failure doesn't flicker.
      error = answer.error;
    }
    render();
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
  // P4: the per-repo deletion check errors ("Could not check which branches of <repo> can be
  // deleted") and the delete selection bar mount here, above the table.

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

  section.append(
    title,
    hint,
    settingsSlot,
    repoField,
    statusLine,
    reloadErrorSlot,
    loadErrorSlot,
    content,
  );
  // P4: the Deleted branches section and the delete and restore dialogs mount after `content`.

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

  const columns: TableColumn<CleanupItem>[] = [
    // P4: PT's first column, Select (a checkbox per row, ticked by default when merged
    // everywhere), comes with the delete flow.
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
      // P4: under the name, the deletion check's refusal ("Can't delete: …") or its warnings.
      cell: (item) => tagged(ltr("tracker-cleanup-branch", item.branchName), "cleanup-branch"),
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
    rowKey: (item) => `${JSON.stringify(item)}|${outsideVersion}`,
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
  rowsBox.append(table.element);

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
    },
  };
};
