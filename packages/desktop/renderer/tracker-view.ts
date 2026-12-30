import { action, t } from "./context-ui.js";
import type * as Tracker from "@jarvis/core/tracker";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { trackerOptions, type ProjectRef } from "./project-trackers.js";
import { detectLanguage } from "./format.js";
import { createActionHub } from "./tracker/action-hub.js";
import { icon } from "./tracker/icons.js";
import {
  describeWaitingCount,
  describeWaitingLabel,
  isRunFinished,
} from "./tracker/lib/approvals/approval-display.js";
import { describeAttentionCount } from "./tracker/lib/attention/attention-display.js";
import {
  DEFAULT_SCREENS,
  RAIL_SCREENS,
  type RailScreen,
  type NavigateQuery,
  type ScreenContext,
  type ScreenFactory,
  type ScreenName,
  type TrackerRoute,
  type TrackerScreen,
  type TrackerSettingsSection,
  type TrackerSettingsSnapshot,
} from "./tracker/screens.js";
import { currentView, onViewChange, type ViewName } from "./views.js";

// The Tracker route (PR Tracker port, Task 11; design.md §5, D1, D12): PR Tracker's app shell —
// the top bar (title, workspace switcher, Last sync with its per-repo tooltip, Refresh, error row,
// sync problems, the approvals and attention badges), the left rail, and the first-run guide as the
// empty state with no repos. Each rail entry mounts its screen module (tracker/screens.ts) into the
// pane. P4: the route's action hub (tracker/action-hub.ts) keeps the approval queue for the
// "{n} waiting" badge and the Approvals screen; the view feeds it each tracker:actionChanged push,
// reloads the screens once a run finished, and opens Approvals on a clicked notification's
// request (taken once at start and on each tracker:openApproval push). Repo labels and
// core's messages come from the store and GitHub: no innerHTML anywhere in this file — every
// string goes in through textContent.

export type TrackerViewApi = Partial<Pick<RendererApi, "collabProjects">> &
  Pick<
    RendererApi,
    | "trackerGetAllSyncStatus"
    | "trackerListWorkspaces"
    | "trackerGetSettings"
    | "trackerUpdateSettings"
    | "trackerListRepositories"
    | "trackerCountNeedsAttention"
    | "trackerRefresh"
    // The screens' reads (tracker/*.ts).
    | "trackerListEnvironments"
    | "trackerListNeedsAttention"
    | "trackerGetMatrix"
    | "trackerGetMatrixSnapshot"
    // The feature page's reads and writes (tracker/feature.ts).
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
    // Needs attention and Unassigned (tracker/attention.ts, tracker/unassigned.ts).
    | "trackerCreateFeature"
    // Compare and Cleanup (tracker/compare.ts, tracker/cleanup.ts).
    | "trackerCompareEnvironments"
    | "trackerListCleanup"
    | "onTrackerChanged"
    // P4: the approval queue, the plan dialog, the conflicts and the notification click.
    | "trackerListActions"
    | "trackerGetAction"
    | "trackerGetPlan"
    | "trackerPlanAction"
    | "trackerConfirmPlan"
    | "trackerApproveAction"
    | "trackerOverrideGuard"
    | "trackerRejectAction"
    | "trackerListConflictDetails"
    | "trackerAbortConflict"
    | "trackerListActivity"
    // P4 T6: Cleanup's deletion checks and the deleted branches (Cleanup, the activity log).
    | "trackerCheckBranchDeletions"
    | "trackerListDeletedBranches"
    | "trackerTakeOpenApproval"
    | "onTrackerActionChanged"
    | "onTrackerOpenApproval"
  >;

export type TrackerViewDeps = {
  api: TrackerViewApi;
  /** Opens Jarvis Settings on its Tracker section, at `section` when a screen asks for one. */
  openSettings(section?: TrackerSettingsSection): void;
  /** Whether the route is on screen: the 60 s poll skips its tick otherwise. Default: views.ts. */
  isShown?(): boolean;
  language?: "ar" | "en";
  /** Each screen's module; default tracker/screens.ts DEFAULT_SCREENS. Tests pass fakes. */
  screens?: Partial<Record<ScreenName, ScreenFactory>>;
  /** A notification click is opening Approvals: show the Tracker route (app.ts's showView). */
  onOpenApproval?(): void;
  /** Jarvis's route changes, so the shown screen hides off the Tracker view. Default: views.ts. */
  onViewChange?(listener: (name: ViewName) => void): () => void;
};

export type TrackerView = {
  /**
   * Re-reads the sync status, workspaces, settings, repositories, the open workspace's
   * environments and the attention count (never a sync), then has every mounted screen read
   * again: the screens take the settings from it (ScreenContext.settings()).
   */
  refresh(project?: string): Promise<void>;
  /** PT `/feature/:ref`: the feature's page, with Matrix still lit in the rail. */
  showFeature(ref: string): void;
  /** Where the route is: kept while the user is elsewhere in the app. */
  route(): TrackerRoute;
};

/** How often the route re-reads the sync status, to notice syncs the scheduler ran (PT). */
export const SYNC_POLL_INTERVAL_MS = 60_000;

const STEPS = ["profile", "repository", "connection", "environments", "sync"] as const;

type Result<T> = Tracker.TrackerResult<T>;

type SyncProblem = {
  /** What dedupes it: the whole message, as PT's sync-status store keys it. */
  key: string;
  /** The repo label the message starts with; none for grouping and status problems. */
  repo?: string;
  text: string;
  /** The repo's workspace by name, only when there are several. */
  workspace?: string;
};

/** The previous init's poller and listener: a second init must not leave them running. */
let stopPrevious: (() => void) | undefined;

const $ = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`Missing element #${id}`);
  return element;
};

/** Text and direction together, so an Arabic name or message reads RTL. */
function setText(node: HTMLElement, text: string): void {
  const language = detectLanguage(text);
  node.dir = language === "ar" ? "rtl" : "ltr";
  node.classList.toggle("arabic", language === "ar");
  node.textContent = text;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) setText(node, text);
  return node;
}

/** A repo label: always left to right, whatever the sentence around it. */
function ltr(className: string, text: string): HTMLElement {
  const node = el("bdi", className);
  node.dir = "ltr";
  node.textContent = text;
  return node;
}

/** A bridge call that rejected (IPC itself failed) reads as a failed TrackerResult. */
async function call<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch (caught) {
    return {
      ok: false,
      error: { kind: "other", message: caught instanceof Error ? caught.message : String(caught) },
    };
  }
}

/** A route's copy, its query too, so no caller can change the view's. */
function cloneRoute(route: TrackerRoute): TrackerRoute {
  return structuredClone(route);
}

export function initTracker(deps: TrackerViewDeps): TrackerView {
  stopPrevious?.();
  const { api } = deps;
  const isShown = deps.isShown ?? ((): boolean => currentView() === "tracker");
  const language = deps.language ?? PRIMARY_LANGUAGE;
  const T = MESSAGES.trackerRouteUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };

  // --- state ----------------------------------------------------------------------------------
  let overviews: Tracker.RepositorySyncOverview[] = [];
  /** Why the last sync status read failed; it stays until the next read settles. */
  let syncError: string | undefined;
  let syncLoaded = false;
  let workspaces: Tracker.Workspace[] = [];
  /** Undefined until read: trackers then keep their stored names and are never "removed". */
  let projects: ProjectRef[] | undefined;
  /** The workspaces' ids and links when the projects were last read. */
  let projectsSignature: string | undefined;
  /** Set by a reload (the route shown again): the next loadRest reads the projects. */
  let projectsStale = false;
  let settings: Tracker.AppSettings | undefined;
  /** Undefined until read: an unread list is not "no repos". */
  let repositories: Tracker.Repository[] | undefined;
  let loadError: string | undefined;
  let refreshing = false;
  let refreshError: string | undefined;
  let refreshRun: Promise<void> | undefined;
  let switching = false;
  let switchError: string | undefined;
  /** Sum over every workspace (PT attention-store `count`, spec 025 scenario 5). */
  let attentionCount = 0;
  /** A failed count is unknown, never zero; it stays until the next read settles. */
  let attentionError: string | undefined;
  /** False until the first read of the repositories settled: no screen mounts before that. */
  let restLoaded = false;
  /** What the screens read as the settings (screens.ts TrackerSettingsSnapshot). */
  let snapshot: TrackerSettingsSnapshot | undefined;
  let settingsError: Tracker.TrackerError | undefined;
  let route: TrackerRoute = { screen: "matrix" };
  /**
   * False until the route is first on screen (the Tracker tile, or a feature shown from
   * elsewhere): app.ts's boot refresh, pushes and polls must not mount and load screens nobody
   * has opened yet. After that the mounted screens stay, and only they reload.
   */
  let everShown = false;
  let disposed = false;

  // --- elements -------------------------------------------------------------------------------
  const switcher = $("tracker-switcher");
  const select = $("tracker-workspace") as HTMLSelectElement;
  const switchErrorLine = $("tracker-switch-error");
  const lastSyncText = $("tracker-last-sync-text");
  const tip = $("tracker-sync-tip");
  const refreshButton = $("tracker-refresh") as HTMLButtonElement;
  const refreshLabel = $("tracker-refresh-label");
  const refreshIcon = $("tracker-refresh-icon");
  const attentionBadge = $("tracker-attention") as HTMLAnchorElement;
  const approvalsBadge = $("tracker-approvals") as HTMLAnchorElement;
  const conflictAnnouncement = $("tracker-conflict-announcement");
  const errors = $("tracker-errors");
  const status = $("tracker-status");
  const empty = $("tracker-empty");
  const body = $("tracker-body");
  const scopeNotice = el("section", "tracker-empty");
  scopeNotice.hidden = true;
  body.before(scopeNotice);
  let requestedProject: string | undefined;
  let scopePending = false;
  let scopeRevision = 0;
  let switchingScope = Promise.resolve();

  function linkedWorkspace() {
    const key = projects?.find((p) => p.name === requestedProject)?.key;
    if (!key) return undefined;
    const matching = workspaces.filter((w) => w.projectKey === key);
    return matching.length === 1 ? matching[0] : undefined;
  }

  function browseAll() {
    requestedProject = undefined;
    ++scopeRevision;
    scopePending = false;
    render();
  }

  function followProject(project?: string) {
    projectsStale = true;
    if (!project) return reload();
    const revision = ++scopeRevision;
    requestedProject = project;
    scopePending = true;
    render();
    // Tracker keeps one local workspace preference. Serialize changes so
    // a slow save cannot replace the latest selection after a rapid switch.
    switchingScope = switchingScope
      .catch(() => undefined)
      .then(async () => {
        if (disposed || revision !== scopeRevision) return;
        try {
          projects = undefined;
          projectsStale = true;
          await reload();
          if (disposed || revision !== scopeRevision || loadError) return;
          const target = linkedWorkspace();
          if (target && target.id !== openWorkspace()?.id) {
            route = { screen: "matrix" };
            await switchTo(target.id);
          }
        } finally {
          if (!disposed && revision === scopeRevision) {
            scopePending = false;
            render();
          }
        }
      });
    return switchingScope;
  }

  const rail = $("tracker-rail");
  const pane = $("tracker-pane");

  // --- derived (PT stores/sync-status/sync-status-store.ts) -----------------------------------
  const openWorkspace = (): Tracker.Workspace | undefined =>
    workspaces.find(({ id }) => id === settings?.openWorkspaceId) ?? workspaces[0];

  /** A tracker's name as the switcher shows it, "(project removed)" marker included. */
  const trackerLabelOf = (workspaceId: string | undefined): string | undefined => {
    const option = trackerOptions(workspaces, projects).find(
      (candidate) => candidate.workspaceId === workspaceId,
    );
    if (option === undefined) return undefined;
    return option.projectRemoved ? T.projectRemoved(option.label) : option.label;
  };

  const workspaceOf = (repositoryId: string): string | undefined => {
    if (workspaces.length < 2) return undefined;
    return trackerLabelOf(repositories?.find(({ id }) => id === repositoryId)?.workspaceId);
  };

  // ISO 8601 strings in UTC compare correctly as text.
  const lastSyncAt = (): string | undefined =>
    overviews.reduce<string | undefined>((latest, repository) => {
      const success = repository.status?.lastSuccessAt;
      return success !== undefined && (latest === undefined || success > latest) ? success : latest;
    }, undefined);

  /** Changes whenever any repo's sync ran, so polling can tell a background sync happened. */
  const syncTimes = (): string =>
    overviews
      .map(
        (repository) =>
          `${repository.repositoryId}:${repository.status?.lastAttemptAt ?? ""}:${repository.status?.lastSuccessAt ?? ""}`,
      )
      .join("|");

  const enabled = (): Tracker.RepositorySyncOverview[] =>
    overviews.filter((repository) => repository.enabled);
  const failed = (): Tracker.RepositorySyncOverview[] =>
    enabled().filter((repository) => repository.status?.lastError !== undefined);

  // Deduped by message: grouping and status runs span every repo, so each repo carries the same one.
  const problems = (): SyncProblem[] => {
    const seen = new Map<string, SyncProblem>();
    const add = (problem: SyncProblem): void => {
      if (!seen.has(problem.key)) seen.set(problem.key, problem);
    };
    const named = (repository: Tracker.RepositorySyncOverview, text: string): SyncProblem => {
      const workspace = workspaceOf(repository.repositoryId);
      return {
        key: `${repository.label}: ${text}`,
        repo: repository.label,
        text,
        ...(workspace === undefined ? {} : { workspace }),
      };
    };
    for (const repository of failed()) {
      const lastError = repository.status?.lastError;
      // `accountProblem` already says it, pointing at Settings.
      if (lastError !== undefined && lastError.kind !== "account-problem") {
        add(named(repository, lastError.message));
      }
    }
    for (const repository of overviews) {
      if (repository.accountProblem) add(named(repository, repository.accountProblem.message));
      if (repository.mirrorProblem) add(named(repository, repository.mirrorProblem.message));
      if (repository.trackingProblem) add(named(repository, repository.trackingProblem.message));
      if (repository.rateLimitedUntil) {
        add(named(repository, T.rateLimited(formatDateTime(repository.rateLimitedUntil))));
      }
    }
    for (const repository of overviews) {
      for (const problem of [repository.groupingProblem, repository.statusProblem]) {
        if (problem) add({ key: problem.message, text: problem.message });
      }
    }
    return [...seen.values()];
  };

  // --- loading --------------------------------------------------------------------------------
  // Each loader numbers its calls and only the latest one writes: a poll read that answers after
  // a newer reload's read must not put the older status back.
  let syncSeq = 0;
  let restSeq = 0;

  /** False when a newer read overtook this one, which then wrote nothing. */
  async function loadSync(): Promise<boolean> {
    const seq = ++syncSeq;
    const result = await call(() => api.trackerGetAllSyncStatus());
    if (seq !== syncSeq) return false;
    if (result.ok) {
      overviews = result.value;
      syncLoaded = true;
      syncError = undefined;
    } else {
      syncError = result.error.message;
    }
    return true;
  }

  /** Not per poll: collabProjects runs git for every project. A failure keeps the last list. */
  async function readProjects(): Promise<ProjectRef[] | undefined> {
    if (api.collabProjects === undefined) return undefined;
    try {
      return await api.collabProjects();
    } catch {
      return undefined; // The list read last stands.
    }
  }

  /** What a sync or a write can change beside the sync status. */
  async function loadRest(): Promise<void> {
    const seq = ++restSeq;
    const [listed, read, repos, counts] = await Promise.all([
      call(() => api.trackerListWorkspaces()),
      call(() => api.trackerGetSettings()),
      call(() => api.trackerListRepositories()),
      call(() => api.trackerCountNeedsAttention()),
    ]);
    // The screens' settings: the open workspace's environments, once that workspace is known.
    const open =
      listed.ok && read.ok
        ? (listed.value.find(({ id }) => id === read.value.openWorkspaceId) ?? listed.value[0])
        : undefined;
    const envs =
      listed.ok && read.ok
        ? await call(() =>
            open === undefined
              ? api.trackerListEnvironments()
              : api.trackerListEnvironments(open.id),
          )
        : undefined;
    // Read before the seq check, committed after it: an overtaken pass leaves the flag and the
    // signature for the newer one.
    const signature = listed.ok
      ? JSON.stringify(listed.value.map(({ id, projectKey }) => [id, projectKey]))
      : undefined;
    const wantProjects =
      signature !== undefined && (projectsStale || signature !== projectsSignature);
    const readList = wantProjects ? await readProjects() : undefined;
    if (seq !== restSeq) return;
    restLoaded = true;
    if (listed.ok) workspaces = listed.value;
    if (wantProjects) {
      projectsStale = false;
      projectsSignature = signature;
      if (readList !== undefined) projects = readList;
    }
    if (read.ok) settings = read.value;
    if (repos.ok) repositories = repos.value;
    const failure = [listed, read, repos].find((result) => !result.ok);
    loadError = failure === undefined || failure.ok ? undefined : failure.error.message;
    // Taken whole or not at all, so a screen never mixes one read's repos with another's scope.
    const settingsFailure = [listed, read, repos, envs].find(
      (result) => result !== undefined && !result.ok,
    );
    if (settingsFailure !== undefined && !settingsFailure.ok) {
      settingsError = settingsFailure.error;
    } else if (listed.ok && read.ok && repos.ok && envs?.ok) {
      settingsError = undefined;
      snapshot = {
        settings: read.value,
        workspaces: listed.value,
        openWorkspaceId: open?.id,
        repositories: repos.value,
        environments: envs.value,
      };
    }
    if (counts.ok) {
      attentionCount = counts.value.reduce((total, each) => total + each.count, 0);
      attentionError = undefined;
    } else {
      attentionError = counts.error.message;
    }
  }

  let reloading: Promise<void> | undefined;
  let again = false;
  /** Counts reloads started, so a refresh can tell its sync's push already reloaded. */
  let reloadsStarted = 0;
  /** Whether a caller of the coming pass wants Approvals read again, not only the hub's reads. */
  let approvalsAgain = false;
  /**
   * Reads everything, then draws. A call during a reload runs one more pass after it.
   * `actionsRead`: the hub has just read the queue, the log and the conflicts (an action event),
   * so Approvals, which shows only those, isn't read twice.
   */
  function reload(options: { actionsRead?: boolean } = {}): Promise<void> {
    if (options.actionsRead !== true) approvalsAgain = true;
    if (reloading !== undefined) {
      again = true;
      return reloading;
    }
    reloadsStarted += 1;
    reloading = (async () => {
      // Screens mounted by this pass's render read on their own when they are made.
      const before = [...mountedScreens()];
      do {
        again = false;
        await Promise.all([loadSync(), loadRest()]);
      } while (again && !disposed);
      render();
      const skip = approvalsAgain ? undefined : railScreens.get("approvals");
      approvalsAgain = false;
      if (!disposed) {
        for (const screen of before) {
          if (screen !== skip && mountedScreens().includes(screen)) void screen.reload?.();
        }
      }
    })().finally(() => {
      reloading = undefined;
    });
    return reloading;
  }

  /** The top bar's refresh: a sync through the scheduler (a running cycle is joined), then a reload. */
  function runRefresh(): Promise<void> {
    if (refreshRun !== undefined) return refreshRun;
    refreshRun = (async () => {
      refreshing = true;
      refreshError = undefined;
      render();
      try {
        const started = reloadsStarted;
        const result = await call(() => api.trackerRefresh());
        if (!result.ok) refreshError = result.error.message;
        // The sync's tracker:changed push usually reloads while the refresh still runs (the
        // scheduler emits it after its writes): join that one rather than read everything twice.
        else if (reloadsStarted !== started) await reloading;
        else await reload();
      } finally {
        refreshing = false;
        refreshRun = undefined;
        render();
      }
    })();
    return refreshRun;
  }

  let polling = false;
  /** A local read, never a sync; reloads the rest only when a sync ran meanwhile. */
  async function poll(): Promise<void> {
    // A manual refresh or a reload reads everything itself; off screen, the nav click re-reads.
    if (disposed || polling || refreshing || reloading !== undefined || !isShown()) return;
    polling = true;
    try {
      const before = syncTimes();
      const errorBefore = syncError;
      // Overtaken by a reload, which draws what it read.
      if (!(await loadSync())) return;
      const ran = syncTimes() !== before;
      if (syncError === undefined && ran) await loadRest();
      if (ran || syncError !== errorBefore) render();
      // PT reloadAfterSync: what the screens show may have changed with the sync.
      if (syncError === undefined && ran && !disposed) {
        for (const screen of mountedScreens()) void screen.reload?.();
      }
    } finally {
      polling = false;
    }
  }

  /** PT use-workspace-switch: save `openWorkspaceId` (null for the default), then reload. */
  async function switchTo(id: string): Promise<void> {
    const open = openWorkspace()?.id;
    if (switching || id === open) {
      select.value = open ?? "";
      return;
    }
    switching = true;
    switchError = undefined;
    renderSwitcher();
    const saved = await call(() =>
      api.trackerUpdateSettings({ openWorkspaceId: id === workspaces[0]?.id ? null : id }),
    );
    if (saved.ok) {
      settings = saved.value;
      // PT keys the routed screen on the workspace: every screen loads the new one from scratch.
      dropScreens();
      await reload();
    } else {
      switchError = T.switchFailed(saved.error.message);
      select.value = openWorkspace()?.id ?? "";
    }
    switching = false;
    render();
  }

  // --- drawing --------------------------------------------------------------------------------
  // Each block below is keyed by its content and left alone while that is unchanged: rebuilding
  // a role="alert" or role="status" node makes a screen reader say it again on every poll.
  let optionsKey: string | undefined;
  let openKey: string | undefined;
  let errorsKey: string | undefined;
  let problemsKey: string | undefined;

  function renderSwitcher(): void {
    switcher.hidden = !!requestedProject || workspaces.length === 0;
    const choices = trackerOptions(workspaces, projects);
    const nextOptions = JSON.stringify(
      choices.map(({ workspaceId, label, group, projectRemoved }) => [
        workspaceId,
        label,
        group,
        projectRemoved,
      ]),
    );
    const open = openWorkspace()?.id ?? "";
    if (nextOptions !== optionsKey) {
      optionsKey = nextOptions;
      openKey = undefined;
      const groups = (["projects", "other"] as const).flatMap((group) => {
        const members = choices.filter((choice) => choice.group === group);
        if (members.length === 0) return [];
        const optgroup = document.createElement("optgroup");
        optgroup.label = group === "projects" ? T.projectsGroup : T.otherGroup;
        optgroup.append(
          ...members.map((choice) => {
            const option = el(
              "option",
              undefined,
              choice.projectRemoved ? T.projectRemoved(choice.label) : choice.label,
            );
            option.value = choice.workspaceId;
            return option;
          }),
        );
        return [optgroup];
      });
      select.replaceChildren(...groups);
    }
    if (open !== openKey) {
      openKey = open;
      select.value = open;
    }
    select.disabled = switching;
    switchErrorLine.hidden = switchError === undefined;
    switchErrorLine.textContent = switchError ?? "";
    if (switchError === undefined) select.removeAttribute("aria-describedby");
    else select.setAttribute("aria-describedby", switchErrorLine.id);
  }

  function renderLastSync(): void {
    // An empty list from a read that never worked is unknown, not "never synced".
    const unknown = syncError !== undefined && !syncLoaded;
    const latest = lastSyncAt();
    lastSyncText.textContent = unknown
      ? T.statusUnknown
      : latest !== undefined
        ? T.lastSync(formatDateTime(latest))
        : T.neverSynced;
    const rows = overviews.map((repository) => {
      const row = el("li", "tracker-tip-row");
      const workspace = workspaceOf(repository.repositoryId);
      if (workspace !== undefined) row.append(el("span", "tracker-tip-ws", `${workspace} ·`));
      row.append(ltr("tracker-tip-repo", repository.label));
      const success = repository.status?.lastSuccessAt;
      row.append(
        el("span", undefined, success === undefined ? T.repoNeverSynced : formatDateTime(success)),
      );
      return row;
    });
    if (unknown) rows.push(el("li", undefined, T.statusUnknown));
    else if (overviews.length === 0) rows.push(el("li", undefined, T.noRepositories));
    tip.replaceChildren(...rows);
  }

  function renderRefresh(): void {
    refreshButton.disabled = refreshing;
    refreshLabel.textContent = refreshing ? T.refreshing : T.refresh;
    refreshIcon.classList.toggle("tracker-refresh-icon--spin", refreshing);
  }

  function renderErrors(): void {
    const shown = (
      [
        [T.syncFailed, refreshError],
        [T.statusFailed, syncError],
        // A store that won't open fails every read alike: say it once, as the status error.
        [T.loadFailed, loadError === syncError ? undefined : loadError],
        [
          T.attentionFailed,
          attentionError === syncError || attentionError === loadError ? undefined : attentionError,
        ],
      ] as const
    ).filter((entry): entry is readonly [string, string] => entry[1] !== undefined);
    const key = JSON.stringify(shown);
    if (key === errorsKey) return;
    errorsKey = key;
    const rows: HTMLElement[] = [];
    for (const [title, message] of shown) {
      const row = el("div", "tracker-error");
      row.setAttribute("role", "alert");
      row.append(
        el("strong", "tracker-error-title", title),
        el("span", "tracker-error-message", message),
      );
      rows.push(row);
    }
    errors.replaceChildren(...rows);
    errors.hidden = rows.length === 0;
  }

  function renderProblems(): void {
    const list = problems();
    const failedCount = failed().length;
    const title =
      failedCount === 0 && list.length === 0
        ? undefined
        : failedCount === 0
          ? T.problemsTitle
          : T.failedSummary(failedCount, enabled().length);
    const key = JSON.stringify([title, list]);
    if (key === problemsKey) return;
    problemsKey = key;
    if (title === undefined) {
      status.replaceChildren();
      return;
    }
    const box = el("div", "tracker-problems");
    box.append(el("div", "tracker-problems-title", title));
    if (list.length > 0) {
      const ul = el("ul", "tracker-problems-list");
      for (const problem of list) {
        const li = el("li");
        if (problem.workspace !== undefined) {
          li.append(el("span", "tracker-problem-ws", `${problem.workspace} · `));
        }
        if (problem.repo !== undefined) {
          li.append(ltr("tracker-problem-repo", problem.repo), document.createTextNode(": "));
        }
        li.append(el("span", "tracker-problem-text", problem.text));
        ul.append(li);
      }
      box.append(ul);
    }
    status.replaceChildren(box);
  }

  // --- screens --------------------------------------------------------------------------------
  const hub = createActionHub(api);
  const factories: Record<ScreenName, ScreenFactory> = { ...DEFAULT_SCREENS, ...deps.screens };
  const context: ScreenContext = {
    api,
    language,
    openFeature: (ref) => showRoute({ screen: "feature", ref }),
    navigate: (screen, query = {}) => showRoute(railRoute(screen, query)),
    replaceRoute: (next) => {
      if (next.screen !== "compare" && next.screen !== "cleanup") return;
      lastRoutes.set(next.screen, cloneRoute(next));
      // A late write after the user left (a search that paused) never moves the route back.
      if (route.screen === next.screen) route = cloneRoute(next);
    },
    openSettings: (section) => deps.openSettings(section),
    actions: hub,
    replaceFeatureRef: (ref) => {
      // The same page, under its id now: kept, not made again (PT router.replace).
      if (featureScreen === undefined) return;
      const wasShown = route.screen === "feature" && route.ref === featureScreen.ref;
      featureScreen = { ref, screen: featureScreen.screen };
      if (wasShown) route = { screen: "feature", ref };
    },
    settings: () => snapshot,
    settingsError: () => settingsError,
    trackerLabel: ({ id, name }) => trackerLabelOf(id) ?? name,
    reloadSettings: () => reload(),
  };
  /**
   * Compare's query and Cleanup's sort as their screens last wrote them (PT's address and cleanup
   * store): a plain rail move and the screen made after a workspace switch start from them.
   */
  const lastRoutes = new Map<"compare" | "cleanup", TrackerRoute>();
  function railRoute(screen: RailScreen, query: NavigateQuery): TrackerRoute {
    if (screen === "unassigned") {
      return query.highlight === undefined || typeof query.highlight === "string"
        ? { screen }
        : { screen, highlight: { ...query.highlight } };
    }
    if (screen === "approvals") {
      return typeof query.highlight === "string"
        ? { screen, highlight: query.highlight }
        : { screen };
    }
    if (screen === "compare" && query.query !== undefined) {
      const next: TrackerRoute = { screen, query: { ...query.query } };
      lastRoutes.set(screen, cloneRoute(next));
      return next;
    }
    if (screen === "compare" || screen === "cleanup") {
      const last = lastRoutes.get(screen);
      return last === undefined ? { screen } : cloneRoute(last);
    }
    return { screen };
  }
  /** One per rail screen ever shown, and the last feature page; kept off screen for their state. */
  const railScreens = new Map<RailScreen, TrackerScreen>();
  let featureScreen: { ref: string; screen: TrackerScreen } | undefined;
  const mountedScreens = (): TrackerScreen[] => [
    ...railScreens.values(),
    ...(featureScreen === undefined ? [] : [featureScreen.screen]),
  ];

  function dropScreens(): void {
    for (const screen of mountedScreens()) screen.dispose?.();
    railScreens.clear();
    featureScreen = undefined;
  }

  function screenFor(next: TrackerRoute): TrackerScreen {
    if (next.screen === "feature") {
      if (featureScreen?.ref !== next.ref) {
        featureScreen?.screen.dispose?.();
        featureScreen = { ref: next.ref, screen: factories.feature(context, next) };
      }
      return featureScreen.screen;
    }
    let screen = railScreens.get(next.screen);
    if (screen === undefined) {
      screen = factories[next.screen](context, next);
      railScreens.set(next.screen, screen);
    }
    return screen;
  }

  function showRoute(next: TrackerRoute): void {
    const previous = route;
    const left = mountedScreenOf(previous);
    route = next;
    everShown = true;
    // PT remounted a screen shown again: this one is kept, so it only reads again. The feature
    // page kept for the same ref counts too, coming back from another screen.
    const kept =
      next.screen === "feature"
        ? featureScreen?.ref === next.ref
          ? featureScreen.screen
          : undefined
        : railScreens.get(next.screen);
    // A kept screen takes its route's query (Unassigned's highlight) before it reads again.
    if (kept !== undefined && !disposed) kept.show?.(next);
    // PT unmounted the screen it left (Approvals then stops reloading its log).
    if (left !== undefined && left !== kept && !disposed) left.hide?.();
    renderBody();
    if (kept !== undefined && previous.screen !== next.screen && !disposed) void kept.reload?.();
  }

  /** The kept screen a route shows, if it was made. */
  function mountedScreenOf(at: TrackerRoute): TrackerScreen | undefined {
    if (at.screen === "feature") {
      return featureScreen?.ref === at.ref ? featureScreen.screen : undefined;
    }
    return railScreens.get(at.screen);
  }

  const railItems = new Map<RailScreen, HTMLButtonElement>();
  function renderBody(): void {
    const linked = linkedWorkspace();
    const blocked =
      !!requestedProject &&
      (scopePending || (workspaces.length > 0 && (!linked || linked.id !== openWorkspace()?.id)));
    scopeNotice.hidden = !blocked;
    if (blocked) {
      empty.hidden = true;
      body.hidden = true;
      scopeNotice.replaceChildren(
        el(
          "p",
          "tracker-empty-lead",
          scopePending
            ? t("Opening tracker…", "جارٍ فتح المتتبع…")
            : (switchError ??
                loadError ??
                t("No tracker is linked to this project.", "لا يوجد متتبع مرتبط بهذا المشروع.")),
        ),
      );
      if (!scopePending)
        scopeNotice.append(
          action(T.openSettings, () => deps.openSettings(), "tracker-btn"),
          action(t("Browse all trackers", "استعراض كل المتتبعات"), browseAll, "tracker-btn"),
        );
      return;
    }
    const none = repositories !== undefined && repositories.length === 0;
    empty.hidden = !none;
    body.hidden = none;
    // A feature's page keeps Matrix lit (PT app-navigation.vue).
    const lit: RailScreen = route.screen === "feature" ? "matrix" : route.screen;
    for (const [name, item] of railItems) {
      item.classList.toggle("tracker-rail-item--on", name === lit);
      if (name === lit) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    }
    // The badge links to Needs attention: it is the current page while that shows.
    if (route.screen === "attention") attentionBadge.setAttribute("aria-current", "page");
    else attentionBadge.removeAttribute("aria-current");
    if (route.screen === "approvals") approvalsBadge.setAttribute("aria-current", "page");
    else approvalsBadge.removeAttribute("aria-current");
    if (!everShown && isShown()) everShown = true;
    // Nothing mounts before the repos are known, nor behind the first-run guide, nor before the
    // route was first shown.
    if (!restLoaded || none || !everShown) return;
    const element = screenFor(route).element;
    if (pane.firstChild !== element || pane.childNodes.length !== 1) pane.replaceChildren(element);
  }

  function renderAttention(): void {
    // A failed load is unknown, never zero (PT top-bar.vue).
    const text = describeAttentionCount(
      attentionError === undefined ? attentionCount : null,
      language,
    );
    if (attentionBadge.textContent !== text) attentionBadge.textContent = text;
    const variant =
      attentionError !== undefined ? "outline" : attentionCount > 0 ? "destructive" : "secondary";
    for (const each of ["outline", "destructive", "secondary"]) {
      attentionBadge.classList.toggle(`tracker-badge--${each}`, each === variant);
    }
    if (workspaces.length > 1) attentionBadge.title = T.acrossWorkspaces;
    else attentionBadge.removeAttribute("title");
  }

  // PT top-bar.vue: only when something waits; a failed read shows on Approvals, not here.
  let waitingKey: string | undefined;
  function renderApprovals(): void {
    if (disposed) return;
    const count = hub.approvals.count();
    const waiting = describeWaitingCount(count, language);
    approvalsBadge.hidden = waiting === null;
    if (waiting !== null && waiting !== waitingKey) {
      approvalsBadge.replaceChildren(
        icon("shield-check", 14, "tracker-badge-icon"),
        document.createTextNode(waiting),
      );
      approvalsBadge.setAttribute("aria-label", describeWaitingLabel(count, language));
    }
    waitingKey = waiting ?? undefined;
    // PT's shell line: an aborted conflict's panel is gone by the time it is read out.
    const said = hub.conflicts.announcement();
    if (conflictAnnouncement.textContent !== said) conflictAnnouncement.textContent = said;
  }

  function render(): void {
    if (disposed) return;
    renderSwitcher();
    renderLastSync();
    renderAttention();
    renderApprovals();
    renderRefresh();
    renderErrors();
    renderProblems();
    renderBody();
  }

  // --- static chrome --------------------------------------------------------------------------
  setText($("tracker-title"), T.title);
  setText($("tracker-workspace-label"), T.workspace);
  rail.setAttribute("aria-label", T.railLabel);
  const railList = el("div", "tracker-rail-items");
  for (const name of RAIL_SCREENS) {
    const item = el("button", "tracker-rail-item", T.section(name));
    item.type = "button";
    item.addEventListener("click", () => showRoute(railRoute(name, {})));
    railItems.set(name, item);
    railList.append(item);
  }
  const settingsLink = el("button", "tracker-settings-link", T.settingsLink);
  settingsLink.type = "button";
  settingsLink.addEventListener("click", () => deps.openSettings());
  rail.replaceChildren(railList, settingsLink);

  // The first-run guide (PT §4.17) as the empty state: its five steps, all done in Settings.
  const steps = el("ol", "tracker-empty-steps");
  for (const step of STEPS) {
    const li = el("li", "tracker-empty-step");
    li.append(
      el("strong", "tracker-empty-step-title", T.stepTitle(step)),
      el("span", "tracker-empty-step-text", T.stepDescription(step)),
    );
    steps.append(li);
  }
  const openButton = el("button", "tracker-btn tracker-btn--primary", T.openSettings);
  openButton.type = "button";
  openButton.addEventListener("click", () => deps.openSettings());
  empty.replaceChildren(
    el("h2", "tracker-empty-title", T.setupTitle),
    el("p", "tracker-empty-lead", T.setupLead),
    steps,
    el("p", "tracker-empty-lead", T.setupAfter),
    openButton,
  );

  // Listeners on the static skeleton are replaced, not stacked, on a second init.
  select.onchange = () => void switchTo(select.value);
  refreshButton.onclick = () => void runRefresh();
  attentionBadge.onclick = (event) => {
    event.preventDefault();
    showRoute({ screen: "attention" });
  };
  approvalsBadge.onclick = (event) => {
    event.preventDefault();
    showRoute({ screen: "approvals" });
  };

  // The Last sync tooltip (WCAG 1.4.13): Escape hides it without moving the pointer or focus; it
  // comes back once both have left. Hover and focus themselves are CSS.
  const lastSyncButton = $("tracker-last-sync");
  const sync = lastSyncButton.parentElement ?? lastSyncButton;
  const tipShowing = (): boolean => sync.matches(":hover") || sync.contains(document.activeElement);
  const undismiss = (): void => sync.classList.remove("tracker-sync--dismissed");
  sync.addEventListener("pointerleave", undismiss);
  sync.addEventListener("focusout", undismiss);
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && tipShowing()) sync.classList.add("tracker-sync--dismissed");
  };
  document.addEventListener("keydown", onKey);

  render();

  // --- live updates ---------------------------------------------------------------------------
  // onTrackerChanged has no unsubscribe: a disposed view's listener just does nothing.
  api.onTrackerChanged(() => {
    if (!disposed) void reload();
  });
  // P4 (PT use-approval-events.ts). These pushes have no unsubscribe either.
  const stopHub = hub.subscribe(renderApprovals);
  api.onTrackerActionChanged((change) => {
    if (disposed) return;
    hub.actionChanged(change);
    // Wherever it was confirmed, a run that ended may have opened PRs or linked a copy, even a
    // failed multi-repo send: the screens that show status read it again.
    if (isRunFinished(change)) void reload({ actionsRead: true });
  });
  /** Main holds the clicked request until asked, so a click before the window listened isn't lost. */
  async function openRequested(): Promise<void> {
    let actionId: string | null;
    try {
      actionId = await api.trackerTakeOpenApproval();
    } catch {
      return;
    }
    if (actionId === null || disposed) return;
    // Loading before the route changes, so "no longer waiting" can't show for a stale queue.
    const loaded = hub.approvals.loadQueue();
    if (requestedProject) browseAll();
    deps.onOpenApproval?.();
    showRoute({ screen: "approvals", highlight: actionId });
    await loaded;
  }
  api.onTrackerOpenApproval(() => {
    if (!disposed) void openRequested();
  });
  // Off the Tracker view the shown screen is as good as left (Approvals stops reading its log);
  // back on it, it is shown again, and the nav click's refresh reads it.
  let onView = isShown();
  const stopViews = (deps.onViewChange ?? onViewChange)((name) => {
    if (disposed) return;
    const now = name === "tracker";
    if (now === onView) return;
    onView = now;
    const screen = mountedScreenOf(route);
    if (screen === undefined) return;
    if (now) screen.show?.(cloneRoute(route));
    else screen.hide?.();
  });
  void hub.approvals.loadQueue();
  void openRequested();
  const timer = setInterval(() => void poll(), SYNC_POLL_INTERVAL_MS);
  stopPrevious = () => {
    disposed = true;
    stopViews();
    dropScreens();
    stopHub();
    hub.dispose();
    clearInterval(timer);
    document.removeEventListener("keydown", onKey);
    sync.removeEventListener("pointerleave", undismiss);
    sync.removeEventListener("focusout", undismiss);
  };

  return {
    // The route shown again: the one reload that re-reads the projects (a push or a write doesn't).
    refresh: followProject,
    showFeature: (ref) => showRoute({ screen: "feature", ref }),
    route: () => cloneRoute(route),
  };
}
