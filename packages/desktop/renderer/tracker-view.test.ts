// @vitest-environment jsdom
//
// The Tracker route (PR Tracker port, Task 11): PT's top bar, left rail and first-run empty state.
// The harness lays down the route's own markup straight out of index.html — the region between
// its "Tracker view" markers plus the nav button — so the ids this module looks up and the ids the
// page ships with can never drift apart, then drives the module through a fake of the tracker*
// bridge members it uses.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { MESSAGES } from "../src/messages.js";
import type { TrackerActionChange } from "../src/tracker-action-events.js";
import { action, actionPlan } from "./tracker/__fixtures__/action-fixtures.js";
import { matrixRow } from "./tracker/__fixtures__/fake-tracker.js";
import {
  placeholderScreen,
  type ScreenContext,
  type ScreenFactory,
  type TrackerRoute,
  type TrackerScreen,
} from "./tracker/screens.js";
import {
  initTracker,
  SYNC_POLL_INTERVAL_MS,
  type TrackerViewApi,
  type TrackerViewDeps,
} from "./tracker-view.js";

const html = readFileSync("packages/desktop/renderer/index.html", "utf8");

function region(start: string, end: string): string {
  const from = html.indexOf(start);
  const to = html.indexOf(end);
  if (from === -1 || to === -1) throw new Error(`index.html has no ${start} … ${end} region`);
  return html.slice(from, to + end.length);
}

function navButton(): string {
  const match = /<button id="nav-tracker"[\s\S]*?<\/button>/.exec(html);
  if (match === null) throw new Error("index.html has no #nav-tracker button");
  return match[0];
}

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (message: string): Result<never> => ({ ok: false, error: { kind: "other", message } });

const T = MESSAGES.trackerRouteUi("en");
const dateTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const when = (iso: string): string => dateTime.format(new Date(iso));

const WS_MAIN: Tracker.Workspace = { id: "ws-main", name: "Main" };
const WS_SHOP: Tracker.Workspace = { id: "ws-shop", name: "Shop" };

function repository(over: Partial<Tracker.Repository> = {}): Tracker.Repository {
  return {
    id: "r1",
    owner: "acme",
    name: "api",
    label: "api",
    accountProfileId: "p1",
    enabled: true,
    order: 0,
    environments: [],
    workspaceId: WS_MAIN.id,
    ...over,
  } as Tracker.Repository;
}

function overview(
  over: Partial<Tracker.RepositorySyncOverview> = {},
): Tracker.RepositorySyncOverview {
  return {
    repositoryId: "r1",
    label: "api",
    owner: "acme",
    name: "api",
    enabled: true,
    ...over,
  };
}

const SETTINGS = { openWorkspaceId: null } as Tracker.AppSettings;

type State = {
  sync: Result<Tracker.RepositorySyncOverview[]>;
  workspaces: Result<Tracker.Workspace[]>;
  settings: Result<Tracker.AppSettings>;
  repositories: Result<Tracker.Repository[]>;
  counts: Result<Tracker.WorkspaceAttentionCount[]>;
};

const failed = (message: string, kind: Tracker.TrackerErrorKind = "other"): Result<never> => ({
  ok: false,
  error: { kind, message },
});
const unstubbed = (): Result<never> => failed("Not stubbed");

function fakeApi(over: Partial<State> = {}) {
  const state: State = {
    sync: ok([overview()]),
    workspaces: ok([WS_MAIN]),
    settings: ok(SETTINGS),
    repositories: ok([repository()]),
    counts: ok([{ workspaceId: WS_MAIN.id, count: 0 }]),
    ...over,
  };
  let changed: () => void = () => {};
  let actionChanged: (change: TrackerActionChange) => void = () => {};
  let openApproval: (actionId: string) => void = () => {};
  const api = {
    state,
    trackerGetAllSyncStatus: vi.fn<TrackerViewApi["trackerGetAllSyncStatus"]>(
      async () => state.sync,
    ),
    trackerListWorkspaces: vi.fn<TrackerViewApi["trackerListWorkspaces"]>(
      async () => state.workspaces,
    ),
    trackerGetSettings: vi.fn<TrackerViewApi["trackerGetSettings"]>(async () => state.settings),
    trackerUpdateSettings: vi.fn<TrackerViewApi["trackerUpdateSettings"]>(async (partial) => {
      if (state.settings.ok) state.settings = ok({ ...state.settings.value, ...partial });
      return state.settings;
    }),
    trackerListRepositories: vi.fn<TrackerViewApi["trackerListRepositories"]>(
      async () => state.repositories,
    ),
    trackerCountNeedsAttention: vi.fn<TrackerViewApi["trackerCountNeedsAttention"]>(
      async () => state.counts,
    ),
    trackerRefresh: vi.fn<TrackerViewApi["trackerRefresh"]>(async () =>
      ok({ outcome: "synced" as const, runs: [] }),
    ),
    // The Matrix screen's reads (most tests here mount the placeholder in its place).
    trackerListEnvironments: vi.fn<TrackerViewApi["trackerListEnvironments"]>(async () =>
      ok([{ name: "dev", order: 0 }]),
    ),
    trackerListNeedsAttention: vi.fn<TrackerViewApi["trackerListNeedsAttention"]>(async () =>
      ok([]),
    ),
    trackerGetMatrix: vi.fn<TrackerViewApi["trackerGetMatrix"]>(async () => ok([])),
    trackerGetMatrixSnapshot: vi.fn<TrackerViewApi["trackerGetMatrixSnapshot"]>(async () =>
      ok(null),
    ),
    // The feature page's calls: no feature by default (PT fake-tracker), writes not stubbed.
    trackerGetFeature: vi.fn<TrackerViewApi["trackerGetFeature"]>(async (reference) =>
      failed(`No feature ${reference}.`, "not-found"),
    ),
    trackerGetFeatureStatus: vi.fn<TrackerViewApi["trackerGetFeatureStatus"]>(async (reference) =>
      failed(`No feature ${reference}.`, "not-found"),
    ),
    trackerUpdateFeature: vi.fn<TrackerViewApi["trackerUpdateFeature"]>(async () => unstubbed()),
    trackerLink: vi.fn<TrackerViewApi["trackerLink"]>(async () => unstubbed()),
    trackerUnlink: vi.fn<TrackerViewApi["trackerUnlink"]>(async () => unstubbed()),
    trackerAcceptSuggestion: vi.fn<TrackerViewApi["trackerAcceptSuggestion"]>(async () =>
      unstubbed(),
    ),
    trackerDismissSuggestion: vi.fn<TrackerViewApi["trackerDismissSuggestion"]>(async () =>
      unstubbed(),
    ),
    trackerArchiveFeature: vi.fn<TrackerViewApi["trackerArchiveFeature"]>(async () => unstubbed()),
    trackerSetHold: vi.fn<TrackerViewApi["trackerSetHold"]>(async () => unstubbed()),
    trackerReleaseHold: vi.fn<TrackerViewApi["trackerReleaseHold"]>(async () => unstubbed()),
    trackerListUnassigned: vi.fn<TrackerViewApi["trackerListUnassigned"]>(async () => ok([])),
    trackerCreateFeature: vi.fn<TrackerViewApi["trackerCreateFeature"]>(async () => unstubbed()),
    // The Compare and Cleanup screens' reads: nothing to compare, nothing stale.
    trackerCompareEnvironments: vi.fn<TrackerViewApi["trackerCompareEnvironments"]>(
      async (environmentA, environmentB) =>
        ok({
          environmentA,
          environmentB,
          inANotB: [],
          inBNotA: [],
          heldOrNotTargeted: [],
          unknown: [],
        }),
    ),
    trackerListCleanup: vi.fn<TrackerViewApi["trackerListCleanup"]>(async () => ok([])),
    collabProjects: vi.fn<NonNullable<TrackerViewApi["collabProjects"]>>(async () => []),
    onTrackerChanged: vi.fn<TrackerViewApi["onTrackerChanged"]>((cb) => {
      changed = cb;
    }),
    changed: () => changed(),
    // P4: the approval queue (none waiting by default), its plans, the log and the conflicts.
    trackerListActions: vi.fn<TrackerViewApi["trackerListActions"]>(async () => ok([])),
    trackerGetPlan: vi.fn<TrackerViewApi["trackerGetPlan"]>(async (planId) =>
      ok(actionPlan({ planId })),
    ),
    trackerListActivity: vi.fn<TrackerViewApi["trackerListActivity"]>(async () => ok([])),
    trackerListConflictDetails: vi.fn<TrackerViewApi["trackerListConflictDetails"]>(async () =>
      ok([]),
    ),
    trackerGetAction: vi.fn<TrackerViewApi["trackerGetAction"]>(async () => unstubbed()),
    trackerPlanAction: vi.fn<TrackerViewApi["trackerPlanAction"]>(async () => unstubbed()),
    trackerConfirmPlan: vi.fn<TrackerViewApi["trackerConfirmPlan"]>(async () => unstubbed()),
    trackerApproveAction: vi.fn<TrackerViewApi["trackerApproveAction"]>(async () => unstubbed()),
    trackerOverrideGuard: vi.fn<TrackerViewApi["trackerOverrideGuard"]>(async () => unstubbed()),
    trackerRejectAction: vi.fn<TrackerViewApi["trackerRejectAction"]>(async () => unstubbed()),
    trackerAbortConflict: vi.fn<TrackerViewApi["trackerAbortConflict"]>(async () => unstubbed()),
    // P4 T6: no repo checked for deleting, nothing deleted.
    trackerCheckBranchDeletions: vi.fn<TrackerViewApi["trackerCheckBranchDeletions"]>(async () =>
      ok([]),
    ),
    trackerListDeletedBranches: vi.fn<TrackerViewApi["trackerListDeletedBranches"]>(async () =>
      ok([]),
    ),
    trackerTakeOpenApproval: vi.fn<TrackerViewApi["trackerTakeOpenApproval"]>(async () => null),
    onTrackerActionChanged: vi.fn<TrackerViewApi["onTrackerActionChanged"]>((cb) => {
      actionChanged = cb;
    }),
    onTrackerOpenApproval: vi.fn<TrackerViewApi["onTrackerOpenApproval"]>((cb) => {
      openApproval = cb;
    }),
    emitActionChanged: (change: TrackerActionChange) => actionChanged(change),
    emitOpenApproval: (actionId: string) => openApproval(actionId),
  };
  return api;
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

async function start(
  api: Fake,
  openSettings = vi.fn(),
  isShown: () => boolean = () => true,
  over: Partial<TrackerViewDeps> = {},
) {
  // The shell's own reads are counted below: the real Matrix screen (tracker/matrix.test.ts) reads
  // too, so these tests mount the placeholder in its place unless they pass screens.
  const view = initTracker({
    api,
    openSettings,
    isShown,
    language: "en",
    screens: { matrix: placeholderScreen },
    ...over,
  });
  await view.refresh();
  await flush();
  return { view, openSettings };
}

const $ = (id: string): HTMLElement => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`missing #${id}`);
  return found;
};
const text = (id: string): string => $(id).textContent ?? "";

beforeEach(() => {
  document.body.innerHTML = `<div class="nav">${navButton()}</div>${region(
    "<!-- Tracker view -->",
    "<!-- /Tracker view -->",
  )}`;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Tracker route — shell", () => {
  it("draws the title, PT's six rail entries with placeholders and the settings link", async () => {
    const api = fakeApi();
    // Every screen as the placeholder, so this checks the shell alone (the real screens are
    // checked under "Tracker route — screens").
    const { openSettings } = await start(api, vi.fn(), () => true, {
      screens: {
        matrix: placeholderScreen,
        attention: placeholderScreen,
        unassigned: placeholderScreen,
        compare: placeholderScreen,
        cleanup: placeholderScreen,
        approvals: placeholderScreen,
        feature: placeholderScreen,
      },
    });

    expect(text("tracker-title")).toBe(T.title);
    const entries = [...$("tracker-rail").querySelectorAll(".tracker-rail-item")];
    expect(entries.map((entry) => entry.textContent)).toEqual([
      T.section("matrix"),
      T.section("attention"),
      T.section("unassigned"),
      T.section("compare"),
      T.section("cleanup"),
      T.section("approvals"),
    ]);
    // "true", not "page": the top bar's Tracker tile owns "page".
    expect(entries[0]?.getAttribute("aria-current")).toBe("true");
    expect(text("tracker-pane")).toContain(T.section("matrix"));
    expect(text("tracker-pane")).toContain(T.comingLater);

    (entries[3] as HTMLElement).click();
    expect(entries[3]?.getAttribute("aria-current")).toBe("true");
    expect(entries[0]?.hasAttribute("aria-current")).toBe(false);
    expect(text("tracker-pane")).toContain(T.section("compare"));
    expect(text("tracker-pane")).toContain(T.comingLater);

    const link = $("tracker-rail").querySelector(".tracker-settings-link") as HTMLElement;
    expect(link.textContent).toBe(T.settingsLink);
    link.click();
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("shows the first-run empty state with zero repos, its button opening Settings → Tracker", async () => {
    const api = fakeApi({ repositories: ok([]), sync: ok([]) });
    const { openSettings } = await start(api);

    expect($("tracker-empty").hidden).toBe(false);
    expect($("tracker-body").hidden).toBe(true);
    expect(text("tracker-empty")).toContain(T.setupTitle);
    expect(text("tracker-empty")).toContain(T.stepTitle("profile"));
    expect(text("tracker-empty")).toContain(T.stepTitle("sync"));
    expect(text("tracker-empty")).not.toMatch(/tray|MCP/i);
    const button = $("tracker-empty").querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toBe(T.openSettings);
    button.click();
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("hides the empty state once a repo exists", async () => {
    const api = fakeApi();
    await start(api);
    expect($("tracker-empty").hidden).toBe(true);
    expect($("tracker-body").hidden).toBe(false);
  });
});

describe("Tracker route — Last sync", () => {
  it('says "Never synced" when no repo has succeeded yet', async () => {
    const api = fakeApi();
    await start(api);
    expect(text("tracker-last-sync")).toBe(T.neverSynced);
  });

  it("says the latest success over every repo", async () => {
    const api = fakeApi({
      sync: ok([
        overview({ status: { repositoryId: "r1", lastSuccessAt: "2026-12-01T09:00:00.000Z" } }),
        overview({
          repositoryId: "r2",
          label: "web",
          status: { repositoryId: "r2", lastSuccessAt: "2026-12-02T10:30:00.000Z" },
        }),
      ]),
    });
    await start(api);
    expect(text("tracker-last-sync")).toBe(T.lastSync(when("2026-12-02T10:30:00.000Z")));
  });

  it("says the status is unknown when the read failed and never succeeded", async () => {
    const api = fakeApi({ sync: fail("store locked") });
    await start(api);
    expect(text("tracker-last-sync")).toBe(T.statusUnknown);
    expect(text("tracker-sync-tip")).toContain(T.statusUnknown);
    expect(text("tracker-errors")).toContain(T.statusFailed);
    expect(text("tracker-errors")).toContain("store locked");
  });

  it("keeps the last good status when a later read fails", async () => {
    const api = fakeApi({
      sync: ok([
        overview({ status: { repositoryId: "r1", lastSuccessAt: "2026-12-01T09:00:00.000Z" } }),
      ]),
    });
    const { view } = await start(api);
    api.state.sync = fail("store locked");
    await view.refresh();
    await flush();
    expect(text("tracker-last-sync")).toBe(T.lastSync(when("2026-12-01T09:00:00.000Z")));
    expect(text("tracker-errors")).toContain(T.statusFailed);
  });

  it("lists every repo in the tooltip, with its workspace when there are several", async () => {
    const api = fakeApi({
      workspaces: ok([WS_MAIN, WS_SHOP]),
      repositories: ok([
        repository(),
        repository({ id: "r2", label: "web", workspaceId: WS_SHOP.id }),
      ]),
      sync: ok([
        overview({ status: { repositoryId: "r1", lastSuccessAt: "2026-12-01T09:00:00.000Z" } }),
        overview({ repositoryId: "r2", label: "web" }),
      ]),
    });
    await start(api);

    const tip = $("tracker-sync-tip");
    expect($("tracker-last-sync").getAttribute("aria-describedby")).toBe("tracker-sync-tip");
    const rows = [...tip.querySelectorAll("li")];
    expect(rows.length).toBe(2);
    expect(rows[0]?.textContent).toContain("Main ·");
    expect(rows[0]?.textContent).toContain("api");
    expect(rows[0]?.textContent).toContain(when("2026-12-01T09:00:00.000Z"));
    expect(rows[1]?.textContent).toContain("Shop ·");
    expect(rows[1]?.textContent).toContain(T.repoNeverSynced);
    expect(rows[0]?.querySelector(".tracker-tip-repo")?.getAttribute("dir")).toBe("ltr");
  });

  it("marks a removed project in the tooltip as the switcher does", async () => {
    const linked: Tracker.Workspace = {
      id: "ws-api",
      name: "api",
      projectKey: "github.com/acme/api",
    };
    const api = fakeApi({
      workspaces: ok([WS_MAIN, linked]),
      repositories: ok([repository({ id: "r2", label: "web", workspaceId: linked.id })]),
      sync: ok([overview({ repositoryId: "r2", label: "web" })]),
    });
    await start(api);
    expect([...$("tracker-sync-tip").querySelectorAll("li")][0]?.textContent).toContain(
      `${T.projectRemoved("api")} ·`,
    );
  });

  it("leaves the workspace out of the tooltip with one workspace", async () => {
    const api = fakeApi();
    await start(api);
    expect(text("tracker-sync-tip")).not.toContain("Main ·");
  });

  it('says "No repositories yet" in the tooltip with none', async () => {
    const api = fakeApi({ repositories: ok([]), sync: ok([]) });
    await start(api);
    expect(text("tracker-sync-tip")).toBe(T.noRepositories);
  });

  it("dismisses the tooltip with Escape until focus or the pointer leaves", async () => {
    const api = fakeApi();
    await start(api);
    const button = $("tracker-last-sync") as HTMLButtonElement;
    const sync = button.parentElement as HTMLElement;
    button.focus();
    expect(sync.classList.contains("tracker-sync--dismissed")).toBe(false);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sync.classList.contains("tracker-sync--dismissed")).toBe(true);

    button.blur();
    expect(sync.classList.contains("tracker-sync--dismissed")).toBe(false);
    button.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    sync.dispatchEvent(new Event("pointerleave"));
    expect(sync.classList.contains("tracker-sync--dismissed")).toBe(false);
  });

  it("ignores Escape while the tooltip is not showing", async () => {
    const api = fakeApi();
    await start(api);
    const sync = ($("tracker-last-sync") as HTMLElement).parentElement as HTMLElement;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sync.classList.contains("tracker-sync--dismissed")).toBe(false);
  });
});

describe("Tracker route — Refresh", () => {
  it('disables the button and says "Refreshing…" while it runs, then reloads', async () => {
    const api = fakeApi();
    let finish: (value: Result<Tracker.RefreshResult>) => void = () => {};
    api.trackerRefresh.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await start(api);
    const button = $("tracker-refresh") as HTMLButtonElement;
    expect(button.textContent).toBe(T.refresh);
    const reads = api.trackerGetAllSyncStatus.mock.calls.length;

    button.click();
    await flush();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe(T.refreshing);
    // A second click while it runs joins it (the button is disabled anyway).
    button.click();
    await flush();
    expect(api.trackerRefresh).toHaveBeenCalledTimes(1);

    api.state.sync = ok([
      overview({ status: { repositoryId: "r1", lastSuccessAt: "2026-12-03T08:00:00.000Z" } }),
    ]);
    finish(ok({ outcome: "synced", runs: [] }));
    await flush();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe(T.refresh);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBeGreaterThan(reads);
    expect(text("tracker-last-sync")).toBe(T.lastSync(when("2026-12-03T08:00:00.000Z")));
  });

  it("reloads once after a refresh, not again when its tracker:changed push already did", async () => {
    const api = fakeApi();
    await start(api);
    let before = api.trackerListRepositories.mock.calls.length;
    $("tracker-refresh").click();
    await flush();
    await flush();
    expect(api.trackerListRepositories.mock.calls.length - before).toBe(1);

    // The sync's own push lands while the refresh is still running.
    api.trackerRefresh.mockImplementation(async () => {
      api.changed();
      await flush();
      return ok({ outcome: "synced" as const, runs: [] });
    });
    before = api.trackerListRepositories.mock.calls.length;
    $("tracker-refresh").click();
    await flush();
    await flush();
    await flush();
    expect(api.trackerListRepositories.mock.calls.length - before).toBe(1);
    expect(api.trackerGetAllSyncStatus).toHaveBeenCalledTimes(3);
  });

  it("shows a failed refresh in the error row and does not reload", async () => {
    const api = fakeApi();
    api.trackerRefresh.mockResolvedValue({
      ok: false,
      error: { kind: "service-closed", message: "The tracker is closed." },
    });
    await start(api);
    const reads = api.trackerGetAllSyncStatus.mock.calls.length;

    $("tracker-refresh").click();
    await flush();
    expect($("tracker-errors").hidden).toBe(false);
    expect(text("tracker-errors")).toContain(T.syncFailed);
    expect(text("tracker-errors")).toContain("The tracker is closed.");
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBe(reads);
    expect(($("tracker-refresh") as HTMLButtonElement).disabled).toBe(false);
  });

  it("clears the error row once a refresh succeeds", async () => {
    const api = fakeApi();
    api.trackerRefresh.mockResolvedValueOnce(fail("boom"));
    await start(api);
    $("tracker-refresh").click();
    await flush();
    expect(text("tracker-errors")).toContain("boom");
    $("tracker-refresh").click();
    await flush();
    expect($("tracker-errors").hidden).toBe(true);
  });
});

describe("Tracker route — error rows", () => {
  it("says the repositories and workspaces couldn't be read", async () => {
    const api = fakeApi({ workspaces: fail("workspaces table locked") });
    await start(api);
    expect($("tracker-errors").hidden).toBe(false);
    const rows = $("tracker-errors").querySelectorAll('[role="alert"]');
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain(T.loadFailed);
    expect(rows[0]?.textContent).toContain("workspaces table locked");
  });

  it("says a store-wide failure once, as the sync-status error", async () => {
    const down = fail("The Tracker could not open its data.");
    const api = fakeApi({ sync: down, workspaces: down, settings: down, repositories: down });
    await start(api);
    const rows = $("tracker-errors").querySelectorAll('[role="alert"]');
    expect(rows.length).toBe(1);
    expect(rows[0]?.textContent).toContain(T.statusFailed);
    expect(text("tracker-errors")).not.toContain(T.loadFailed);
  });

  it("keeps the same alert node while a failing poll runs again (no re-announcement)", async () => {
    vi.useFakeTimers();
    const api = fakeApi({ sync: fail("store locked") });
    const { view } = await start(api);
    const alert = $("tracker-errors").querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("store locked");

    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBeGreaterThan(1);
    expect($("tracker-errors").querySelector('[role="alert"]')).toBe(alert);

    await view.refresh();
    await flush();
    expect($("tracker-errors").querySelector('[role="alert"]')).toBe(alert);
  });

  it("replaces the alert when its message changes", async () => {
    const api = fakeApi({ sync: fail("store locked") });
    const { view } = await start(api);
    const alert = $("tracker-errors").querySelector('[role="alert"]');
    api.state.sync = fail("disk full");
    await view.refresh();
    await flush();
    const next = $("tracker-errors").querySelector('[role="alert"]');
    expect(next).not.toBe(alert);
    expect(next?.textContent).toContain("disk full");
  });
});

describe("Tracker route — sync problems", () => {
  it("keeps the same problems node after a poll and a reload with identical data", async () => {
    vi.useFakeTimers();
    const api = fakeApi({
      sync: ok([
        overview({
          status: { repositoryId: "r1", lastError: { kind: "github", message: "502" } },
        }),
      ]),
    });
    const { view } = await start(api);
    const box = $("tracker-status").firstElementChild;
    expect(box).not.toBeNull();

    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect($("tracker-status").firstElementChild).toBe(box);
    await view.refresh();
    await flush();
    expect($("tracker-status").firstElementChild).toBe(box);

    api.state.sync = ok([
      overview({
        status: { repositoryId: "r1", lastError: { kind: "github", message: "503" } },
      }),
    ]);
    await view.refresh();
    await flush();
    expect($("tracker-status").firstElementChild).not.toBe(box);
    expect(text("tracker-status")).toContain("503");
  });

  it("lists each problem once, prefixed with its repo, under the failed summary", async () => {
    const api = fakeApi({
      repositories: ok([
        repository(),
        repository({ id: "r2", label: "web" }),
        repository({ id: "r3", label: "off", enabled: false }),
      ]),
      sync: ok([
        overview({
          status: {
            repositoryId: "r1",
            lastError: { kind: "github", message: "GitHub answered 502" },
          },
          mirrorProblem: { kind: "fetch", message: "fetch failed" } as Tracker.MirrorFailure,
          trackingProblem: { message: "fetch failed", at: "2026-12-01T09:00:00.000Z" },
          groupingProblem: { message: "grouping broke", at: "2026-12-01T09:00:00.000Z" },
        }),
        overview({
          repositoryId: "r2",
          label: "web",
          status: {
            repositoryId: "r2",
            lastError: { kind: "account-problem", message: "token expired" },
          },
          accountProblem: { message: "token expired; check it in Settings" },
          rateLimitedUntil: "2026-12-01T12:00:00.000Z",
          groupingProblem: { message: "grouping broke", at: "2026-12-01T09:00:00.000Z" },
        }),
        overview({ repositoryId: "r3", label: "off", enabled: false }),
      ]),
    });
    await start(api);

    const status = $("tracker-status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.querySelector(".tracker-problems-title")?.textContent).toBe(
      T.failedSummary(2, 2),
    );
    const items = [...status.querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual([
      "api: GitHub answered 502",
      "api: fetch failed",
      "web: token expired; check it in Settings",
      `web: ${T.rateLimited(when("2026-12-01T12:00:00.000Z"))}`,
      "grouping broke",
    ]);
    // The account-problem run error is said by accountProblem instead.
    expect(items.join("\n")).not.toContain("web: token expired\n");
    expect(status.querySelector("li .tracker-problem-repo")?.getAttribute("dir")).toBe("ltr");
  });

  it('titles problems with no failed run "The last sync left problems"', async () => {
    const api = fakeApi({
      sync: ok([
        overview({ mirrorProblem: { kind: "fetch", message: "x" } as Tracker.MirrorFailure }),
      ]),
    });
    await start(api);
    expect($("tracker-status").querySelector(".tracker-problems-title")?.textContent).toBe(
      T.problemsTitle,
    );
  });

  it("prefixes a problem with its workspace when there are several", async () => {
    const api = fakeApi({
      workspaces: ok([WS_MAIN, WS_SHOP]),
      repositories: ok([repository({ workspaceId: WS_SHOP.id })]),
      sync: ok([
        overview({ status: { repositoryId: "r1", lastError: { kind: "github", message: "502" } } }),
      ]),
    });
    await start(api);
    expect($("tracker-status").querySelector("li")?.textContent).toBe("Shop · api: 502");
  });

  it("leaves the status region empty with no problems", async () => {
    const api = fakeApi();
    await start(api);
    expect(text("tracker-status")).toBe("");
  });
});

describe("Tracker route — workspace switcher", () => {
  it("is hidden with no workspaces", async () => {
    const api = fakeApi({ workspaces: ok([]) });
    await start(api);
    expect($("tracker-switcher").hidden).toBe(true);
  });

  it("shows one option per workspace, on the open one", async () => {
    const api = fakeApi({
      workspaces: ok([WS_MAIN, WS_SHOP]),
      settings: ok({ ...SETTINGS, openWorkspaceId: WS_SHOP.id }),
    });
    await start(api);
    expect($("tracker-switcher").hidden).toBe(false);
    const select = $("tracker-workspace") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["Main", "Shop"]);
    expect(select.value).toBe(WS_SHOP.id);
  });

  describe("project switcher", () => {
    const LINKED: Tracker.Workspace = {
      id: "ws-api",
      name: "api",
      projectKey: "github.com/acme/api",
    };
    const DEFAULT: Tracker.Workspace = { id: "ws-default", name: "Default" };
    const project = (name: string) => [{ name, key: "github.com/acme/api" }] as never;
    const optionTexts = (): (string | null)[] =>
      [...($("tracker-workspace") as HTMLSelectElement).options].map((o) => o.textContent);

    it("labels the switcher Project and names linked trackers by project, Other last", async () => {
      const api = fakeApi({ workspaces: ok([DEFAULT, LINKED]) });
      api.collabProjects.mockResolvedValue(project("API Server"));
      await start(api);
      expect(text("tracker-workspace-label")).toBe("Project");
      const select = $("tracker-workspace") as HTMLSelectElement;
      expect([...select.querySelectorAll("optgroup")].map((g) => g.label)).toEqual([
        "Projects",
        "Other",
      ]);
      expect(optionTexts()).toEqual(["API Server", "Default"]);
    });

    it("keeps stored names, unmarked, when the projects can't be read", async () => {
      const api = fakeApi({ workspaces: ok([DEFAULT, LINKED]) });
      api.collabProjects.mockRejectedValue(new Error("no git"));
      await start(api);
      expect(optionTexts()).toEqual(["api", "Default"]);
    });

    it("marks a linked tracker whose project is gone, once the projects loaded", async () => {
      const api = fakeApi({ workspaces: ok([DEFAULT, LINKED]) });
      await start(api);
      expect(optionTexts()).toEqual([T.projectRemoved("api"), "Default"]);
    });

    it("reads the projects once per workspace change, not per poll", async () => {
      vi.useFakeTimers();
      const api = fakeApi({ workspaces: ok([DEFAULT, LINKED]) });
      await start(api);
      expect(api.collabProjects).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 2; i += 1) {
        api.state.sync = ok([
          overview({ status: { lastAttemptAt: `2026-12-0${i + 1}T00:00:00Z` } } as never),
        ]);
        await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
      }
      expect(api.collabProjects).toHaveBeenCalledTimes(1);
    });

    it("re-reads the projects when a workspace gains a link", async () => {
      vi.useFakeTimers();
      const api = fakeApi({ workspaces: ok([DEFAULT, { id: "ws-api", name: "api" }]) });
      await start(api);
      expect(api.collabProjects).toHaveBeenCalledTimes(1);
      api.state.workspaces = ok([DEFAULT, LINKED]);
      api.state.sync = ok([
        overview({ status: { lastAttemptAt: "2026-12-09T00:00:00Z" } } as never),
      ]);
      await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
      expect(api.collabProjects).toHaveBeenCalledTimes(2);
    });

    it("doesn't re-read the projects on a tracker:changed push", async () => {
      const api = fakeApi({ workspaces: ok([DEFAULT, LINKED]) });
      await start(api);
      api.changed();
      await flush();
      expect(api.trackerListWorkspaces.mock.calls.length).toBeGreaterThan(1);
      expect(api.collabProjects).toHaveBeenCalledTimes(1);
    });

    it("lets a newer load's results stand when an older projects read finishes last", async () => {
      vi.useFakeTimers();
      const api = fakeApi({ workspaces: ok([DEFAULT, { id: "ws-api", name: "api" }]) });
      const { view } = await start(api);
      let finishOld: (v: never) => void = () => {};
      api.collabProjects.mockImplementationOnce(() => new Promise((r) => (finishOld = r)));
      // A: a poll that sees a sync and a new link, stuck on the projects read.
      api.state.workspaces = ok([DEFAULT, LINKED]);
      api.state.sync = ok([
        overview({ status: { lastAttemptAt: "2026-12-09T00:00:00Z" } } as never),
      ]);
      await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
      // B: the route shown again, with a newer workspace list and a renamed project.
      api.state.workspaces = ok([DEFAULT, LINKED, { id: "ws-new", name: "New" }]);
      api.collabProjects.mockResolvedValue(project("Newer"));
      await view.refresh();
      await flush();
      finishOld([] as never);
      await flush();
      expect(optionTexts()).toEqual(["Newer", "Default", "New"]);
    });

    it("shows a renamed project's new name after the route is shown again", async () => {
      const api = fakeApi({ workspaces: ok([DEFAULT, LINKED]) });
      api.collabProjects.mockResolvedValueOnce(project("API Server"));
      const { view } = await start(api);
      expect(optionTexts()).toEqual(["API Server", "Default"]);
      api.collabProjects.mockResolvedValue(project("API"));
      await view.refresh();
      await flush();
      expect(optionTexts()).toEqual(["API", "Default"]);
    });
  });

  it("keeps its option nodes across a reload with the same workspaces", async () => {
    const api = fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) });
    const { view } = await start(api);
    const select = $("tracker-workspace") as HTMLSelectElement;
    const first = select.options[0];
    await view.refresh();
    await flush();
    expect(select.options[0]).toBe(first);

    api.state.workspaces = ok([WS_MAIN, { ...WS_SHOP, name: "Store" }]);
    await view.refresh();
    await flush();
    expect([...select.options].map((o) => o.textContent)).toEqual(["Main", "Store"]);
  });

  it("saves the pick, disabled while it runs, then reloads", async () => {
    const api = fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) });
    let finish: () => void = () => {};
    api.trackerUpdateSettings.mockImplementation(
      (partial) =>
        new Promise((resolve) => {
          finish = () => {
            if (api.state.settings.ok) {
              api.state.settings = ok({ ...api.state.settings.value, ...partial });
            }
            resolve(api.state.settings);
          };
        }),
    );
    await start(api);
    const select = $("tracker-workspace") as HTMLSelectElement;
    const reads = api.trackerGetAllSyncStatus.mock.calls.length;

    select.value = WS_SHOP.id;
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(select.disabled).toBe(true);
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({ openWorkspaceId: WS_SHOP.id });

    finish();
    await flush();
    expect(select.disabled).toBe(false);
    expect(select.value).toBe(WS_SHOP.id);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBeGreaterThan(reads);
  });

  it("stores null when the default (first) workspace is picked", async () => {
    const api = fakeApi({
      workspaces: ok([WS_MAIN, WS_SHOP]),
      settings: ok({ ...SETTINGS, openWorkspaceId: WS_SHOP.id }),
    });
    await start(api);
    const select = $("tracker-workspace") as HTMLSelectElement;
    select.value = WS_MAIN.id;
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({ openWorkspaceId: null });
  });

  it("goes back to the open workspace and says why when the switch is refused", async () => {
    const api = fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) });
    api.trackerUpdateSettings.mockResolvedValue(fail("Workspace not found"));
    await start(api);
    const select = $("tracker-workspace") as HTMLSelectElement;

    select.value = WS_SHOP.id;
    select.dispatchEvent(new Event("change"));
    await flush();
    expect(select.value).toBe(WS_MAIN.id);
    expect(select.disabled).toBe(false);
    const error = $("tracker-switch-error");
    expect(error.hidden).toBe(false);
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toBe(T.switchFailed("Workspace not found"));
    expect(select.getAttribute("aria-describedby")).toBe("tracker-switch-error");
  });
});

describe("Tracker route — live updates", () => {
  it("reloads on onTrackerChanged", async () => {
    const api = fakeApi();
    await start(api);
    api.state.sync = ok([
      overview({ status: { repositoryId: "r1", lastSuccessAt: "2026-12-04T08:00:00.000Z" } }),
    ]);
    api.changed();
    await flush();
    expect(text("tracker-last-sync")).toBe(T.lastSync(when("2026-12-04T08:00:00.000Z")));
  });

  it("coalesces changes that land during a reload into one more pass", async () => {
    const api = fakeApi();
    await start(api);
    const before = api.trackerListRepositories.mock.calls.length;
    api.changed();
    api.changed();
    api.changed();
    await flush();
    await flush();
    expect(api.trackerListRepositories.mock.calls.length - before).toBe(2);
  });

  it("polls the sync status every 60 s and reloads only when the sync times changed", async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    await start(api);
    expect(SYNC_POLL_INTERVAL_MS).toBe(60_000);
    const statusReads = api.trackerGetAllSyncStatus.mock.calls.length;
    const repoReads = api.trackerListRepositories.mock.calls.length;

    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBe(statusReads + 1);
    expect(api.trackerListRepositories.mock.calls.length).toBe(repoReads);

    api.state.sync = ok([
      overview({
        status: {
          repositoryId: "r1",
          lastAttemptAt: "2026-12-05T08:00:00.000Z",
          lastSuccessAt: "2026-12-05T08:00:00.000Z",
        },
      }),
    ]);
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBe(statusReads + 2);
    expect(api.trackerListRepositories.mock.calls.length).toBe(repoReads + 1);
    expect(text("tracker-last-sync")).toBe(T.lastSync(when("2026-12-05T08:00:00.000Z")));
  });

  it("skips a poll tick while a refresh runs", async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    api.trackerRefresh.mockImplementation(() => new Promise(() => {}));
    await start(api);
    $("tracker-refresh").click();
    await flush();
    const reads = api.trackerGetAllSyncStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBe(reads);
  });

  it("lets a newer reload win over an older poll read that answers later", async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    await start(api);
    let answerPoll: (value: Result<Tracker.RepositorySyncOverview[]>) => void = () => {};
    api.trackerGetAllSyncStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerPoll = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);

    const fresh = "2026-12-06T08:00:00.000Z";
    api.state.sync = ok([
      overview({ status: { repositoryId: "r1", lastAttemptAt: fresh, lastSuccessAt: fresh } }),
    ]);
    api.changed();
    await flush();
    expect(text("tracker-last-sync")).toBe(T.lastSync(when(fresh)));

    answerPoll(ok([overview()]));
    await flush();
    expect(text("tracker-last-sync")).toBe(T.lastSync(when(fresh)));
  });

  it("skips the poll tick while the Tracker route is not on screen", async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    let shown = false;
    await start(api, vi.fn(), () => shown);
    const reads = api.trackerGetAllSyncStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBe(reads);
    shown = true;
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(api.trackerGetAllSyncStatus.mock.calls.length).toBe(reads + 1);
  });

  it("stops the previous poller and listener when initialised again", async () => {
    vi.useFakeTimers();
    const first = fakeApi();
    await start(first);
    const second = fakeApi();
    await start(second);
    const firstReads = first.trackerGetAllSyncStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(first.trackerGetAllSyncStatus.mock.calls.length).toBe(firstReads);
    first.changed();
    await flush();
    expect(first.trackerGetAllSyncStatus.mock.calls.length).toBe(firstReads);
  });
});

// P3 T1: each rail entry mounts its screen module into the pane, and the route state (screen,
// feature ref) lives in the view, as PT's router kept it, so leaving and coming back restores it.
describe("Tracker route — screens", () => {
  type Made = {
    route: TrackerRoute;
    context: ScreenContext;
    screen: TrackerScreen & { reload: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> };
  };

  function fakeScreens() {
    const made: Made[] = [];
    const factory: ScreenFactory = (context, route) => {
      const element = document.createElement("div");
      element.className = "fake-screen";
      element.dataset.screen = route.screen === "feature" ? `feature:${route.ref}` : route.screen;
      element.append(document.createElement("input"));
      const screen = { element, reload: vi.fn(), show: vi.fn(), dispose: vi.fn() };
      made.push({ route, context, screen });
      return screen;
    };
    const screens = {
      matrix: factory,
      attention: factory,
      unassigned: factory,
      compare: factory,
      cleanup: factory,
      approvals: factory,
      feature: factory,
    };
    return { made, screens };
  }

  const shown = (): string | undefined =>
    $("tracker-pane").querySelector<HTMLElement>(".fake-screen")?.dataset.screen;
  const railItem = (index: number): HTMLElement =>
    [...$("tracker-rail").querySelectorAll<HTMLElement>(".tracker-rail-item")][
      index
    ] as HTMLElement;
  const lit = (): number[] =>
    [...$("tracker-rail").querySelectorAll(".tracker-rail-item")].flatMap((item, i) =>
      item.getAttribute("aria-current") === "true" ? [i] : [],
    );

  it("mounts Matrix first, and each rail entry's screen once, into the pane", async () => {
    const { made, screens } = fakeScreens();
    await start(fakeApi(), vi.fn(), () => true, { screens });

    expect(shown()).toBe("matrix");
    railItem(1).click();
    expect(shown()).toBe("attention");
    railItem(0).click();
    expect(shown()).toBe("matrix");
    expect(made.map((each) => each.route.screen)).toEqual(["matrix", "attention"]);
    expect($("tracker-pane").querySelectorAll(".fake-screen")).toHaveLength(1);
  });

  it("keeps a screen's nodes and state across leaving it and the route, and a reload", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });
    railItem(3).click();
    const compare = $("tracker-pane").querySelector(".fake-screen") as HTMLElement;
    (compare.querySelector("input") as HTMLInputElement).value = "typed";

    // Away to Matrix, then the Tracker tile again (app.ts calls refresh), then back to Compare.
    railItem(0).click();
    await view.refresh();
    await flush();
    expect(shown()).toBe("matrix");
    railItem(3).click();

    expect($("tracker-pane").querySelector(".fake-screen")).toBe(compare);
    expect((compare.querySelector("input") as HTMLInputElement).value).toBe("typed");
    expect(made.filter((each) => each.route.screen === "compare")).toHaveLength(1);
  });

  it("stays on the screen it was on after a reload", async () => {
    const { screens } = fakeScreens();
    const api = fakeApi();
    const { view } = await start(api, vi.fn(), () => true, { screens });
    railItem(4).click();
    await view.refresh();
    api.changed();
    await flush();
    expect(shown()).toBe("cleanup");
    expect(lit()).toEqual([4]);
  });

  it("does not rebuild the shown screen when its rail entry is clicked again", async () => {
    const { made, screens } = fakeScreens();
    await start(fakeApi(), vi.fn(), () => true, { screens });
    const matrix = $("tracker-pane").querySelector(".fake-screen");
    railItem(0).click();
    expect($("tracker-pane").querySelector(".fake-screen")).toBe(matrix);
    expect(made).toHaveLength(1);
  });

  it("opens a feature with Matrix still lit, and keeps it until another ref is shown", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });

    view.showFeature("F-0042");
    expect(shown()).toBe("feature:F-0042");
    expect(lit()).toEqual([0]);
    expect(view.route()).toEqual({ screen: "feature", ref: "F-0042" });

    view.showFeature("F-0042");
    expect(made.filter((each) => each.route.screen === "feature")).toHaveLength(1);

    view.showFeature("F-0007");
    expect(shown()).toBe("feature:F-0007");
    const [first] = made.filter((each) => each.route.screen === "feature");
    expect(first?.screen.dispose).toHaveBeenCalledTimes(1);

    // Matrix from the rail goes back to the matrix; the open feature is kept for later.
    railItem(0).click();
    expect(shown()).toBe("matrix");
    view.showFeature("F-0007");
    expect(made.filter((each) => each.route.screen === "feature")).toHaveLength(2);
  });

  it("lets a screen open a feature and move to another screen", async () => {
    const { made, screens } = fakeScreens();
    await start(fakeApi(), vi.fn(), () => true, { screens });
    const context = made[0]?.context as ScreenContext;

    context.openFeature("F-0003");
    expect(shown()).toBe("feature:F-0003");
    context.navigate("unassigned");
    expect(shown()).toBe("unassigned");
    expect(lit()).toEqual([2]);
    expect(context.language).toBe("en");
  });

  it("keeps Unassigned's highlight in the route and hands it to the kept screen", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });
    const context = made[0]?.context as ScreenContext;
    const highlight = { repositoryId: "r1", branchName: "feature/lonely" };

    // PT `/unassigned?repo=r1&branch=feature/lonely`: a new screen gets it from the factory.
    context.navigate("unassigned", { highlight });
    expect(shown()).toBe("unassigned");
    expect(view.route()).toEqual({ screen: "unassigned", highlight });
    const unassigned = made.find((each) => each.route.screen === "unassigned");
    expect(unassigned?.route).toEqual({ screen: "unassigned", highlight });

    // The rail's plain `/unassigned` drops it; the kept screen is told before it reads again.
    railItem(0).click();
    railItem(2).click();
    expect(view.route()).toEqual({ screen: "unassigned" });
    expect(unassigned?.screen.show).toHaveBeenLastCalledWith({ screen: "unassigned" });
    expect(unassigned?.screen.reload).toHaveBeenCalledTimes(1);
    const show = unassigned?.screen.show as ReturnType<typeof vi.fn>;
    expect(show.mock.invocationCallOrder.at(-1)).toBeLessThan(
      unassigned?.screen.reload.mock.invocationCallOrder.at(-1) ?? 0,
    );

    // Another jump while Unassigned shows: the new highlight, no extra read.
    context.navigate("unassigned", { highlight });
    expect(unassigned?.screen.show).toHaveBeenLastCalledWith({ screen: "unassigned", highlight });
    expect(unassigned?.screen.reload).toHaveBeenCalledTimes(1);
    expect(made.filter((each) => each.route.screen === "unassigned")).toHaveLength(1);

    // A highlight means nothing elsewhere: another screen's route carries none.
    context.navigate("cleanup", { highlight });
    expect(view.route()).toEqual({ screen: "cleanup" });
  });

  it("keeps Compare's query in the route, through a visit and a workspace switch", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) });
    const { view } = await start(api, vi.fn(), () => true, { screens });
    const context = made[0]?.context as ScreenContext;

    // PT `/compare?a=dev`: a new screen gets the query from the factory.
    context.navigate("compare", { query: { a: "dev" } });
    expect(view.route()).toEqual({ screen: "compare", query: { a: "dev" } });
    expect(made.at(-1)?.route).toEqual({ screen: "compare", query: { a: "dev" } });

    // A pick (PT router.replace): the route reports it, nothing is mounted again.
    const query = { a: "uat", b: "master", kind: "hotfix" as const };
    context.replaceRoute({ screen: "compare", query });
    expect(view.route()).toEqual({ screen: "compare", query });
    expect(made).toHaveLength(2);

    // The rail's plain `/compare` comes back to the same query; the kept screen is told.
    railItem(0).click();
    expect(view.route()).toEqual({ screen: "matrix" });
    railItem(3).click();
    expect(view.route()).toEqual({ screen: "compare", query });
    expect(made[1]?.screen.show).toHaveBeenLastCalledWith({ screen: "compare", query });

    // A late write while another screen shows leaves the route there, but is kept for Compare.
    railItem(0).click();
    context.replaceRoute({ screen: "compare", query: { ...query, text: "cart" } });
    expect(view.route()).toEqual({ screen: "matrix" });

    // A workspace switch drops the screens; the new Compare starts from the same query.
    const select = $("tracker-workspace") as HTMLSelectElement;
    select.value = WS_SHOP.id;
    select.dispatchEvent(new Event("change"));
    await flush();
    railItem(3).click();
    expect(made.at(-1)?.route).toEqual({ screen: "compare", query: { ...query, text: "cart" } });
    expect(view.route()).toEqual({ screen: "compare", query: { ...query, text: "cart" } });
  });

  it("keeps Cleanup's sort in the route, so a workspace switch keeps it", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) });
    const { view } = await start(api, vi.fn(), () => true, { screens });
    const context = made[0]?.context as ScreenContext;
    railItem(4).click();
    const sorting = [{ id: "lastCommit", desc: true }];

    context.replaceRoute({ screen: "cleanup", sorting });
    expect(view.route()).toEqual({ screen: "cleanup", sorting });

    const select = $("tracker-workspace") as HTMLSelectElement;
    select.value = WS_SHOP.id;
    select.dispatchEvent(new Event("change"));
    await flush();

    expect(made.at(-1)?.route).toEqual({ screen: "cleanup", sorting });
    expect(made.filter((each) => each.route.screen === "cleanup")).toHaveLength(2);
  });

  it("opens Settings → Tracker, at a section a screen asks for", async () => {
    const { made, screens } = fakeScreens();
    const openSettings = vi.fn();
    await start(fakeApi(), openSettings, () => true, { screens });
    const context = made[0]?.context as ScreenContext;

    context.openSettings("environments");
    context.openSettings();

    expect(openSettings.mock.calls).toEqual([["environments"], [undefined]]);
  });

  it("reloads every mounted screen when the view reloads", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi();
    const { view } = await start(api, vi.fn(), () => true, { screens });
    railItem(1).click();
    for (const each of made) each.screen.reload.mockClear();

    await view.refresh();
    expect(made.map((each) => each.screen.reload.mock.calls.length)).toEqual([1, 1]);
    api.changed();
    await flush();
    expect(made.map((each) => each.screen.reload.mock.calls.length)).toEqual([2, 2]);
  });

  it("has the screens read again when a poll finds a sync ran, not on a quiet poll", async () => {
    vi.useFakeTimers();
    const { made, screens } = fakeScreens();
    const api = fakeApi();
    await start(api, vi.fn(), () => true, { screens });
    const matrix = made[0]?.screen;
    matrix?.reload.mockClear();

    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(matrix?.reload).not.toHaveBeenCalled();

    api.state.sync = ok([
      overview({ status: { repositoryId: "r1", lastSuccessAt: "2026-12-05T08:00:00.000Z" } }),
    ]);
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(matrix?.reload).toHaveBeenCalledTimes(1);
  });

  it("mounts the screens afresh after a workspace switch", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) });
    await start(api, vi.fn(), () => true, { screens });
    railItem(1).click();
    const select = $("tracker-workspace") as HTMLSelectElement;

    select.value = WS_SHOP.id;
    select.dispatchEvent(new Event("change"));
    await flush();

    expect(made.slice(0, 2).map((each) => each.screen.dispose.mock.calls.length)).toEqual([1, 1]);
    expect(shown()).toBe("attention");
    expect(made.map((each) => each.route.screen)).toEqual(["matrix", "attention", "attention"]);
  });

  it("mounts no screen while the first-run empty state shows", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi({ repositories: ok([]), sync: ok([]) });
    const { view } = await start(api, vi.fn(), () => true, { screens });
    expect(made).toHaveLength(0);

    api.state.repositories = ok([repository()]);
    await view.refresh();
    expect(shown()).toBe("matrix");
  });

  it("mounts and loads no screen until the route has been shown", async () => {
    const api = fakeApi();
    const { trackerGetMatrix } = api;
    const made: string[] = [];
    const matrix: ScreenFactory = (context) => {
      made.push("matrix");
      void context.api.trackerGetMatrix();
      return { element: document.createElement("div"), reload: vi.fn() };
    };
    let shownNow = false;
    // app.ts's boot refresh, a push and a poll, all while the user is on another route.
    vi.useFakeTimers();
    const { view } = await start(api, vi.fn(), () => shownNow, { screens: { matrix } });
    api.changed();
    await flush();
    await vi.advanceTimersByTimeAsync(SYNC_POLL_INTERVAL_MS);
    expect(made).toEqual([]);
    expect(trackerGetMatrix).not.toHaveBeenCalled();
    expect($("tracker-pane").childNodes).toHaveLength(0);

    // The Tracker tile: showView("tracker"), then refresh.
    shownNow = true;
    await view.refresh();
    expect(made).toEqual(["matrix"]);
    expect(trackerGetMatrix).toHaveBeenCalledTimes(1);
  });

  it("mounts the feature page shown from elsewhere even while the route is hidden", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => false, { screens });
    expect(made).toHaveLength(0);
    view.showFeature("F-0042");
    expect(shown()).toBe("feature:F-0042");
  });

  it("reloads a screen shown again from the rail, keeping it mounted", async () => {
    const { made, screens } = fakeScreens();
    await start(fakeApi(), vi.fn(), () => true, { screens });
    railItem(1).click();
    for (const each of made) each.screen.reload.mockClear();

    // The shown screen's own entry again: nothing to do.
    railItem(1).click();
    expect(made[1]?.screen.reload).not.toHaveBeenCalled();

    railItem(0).click();
    expect(made[0]?.screen.reload).toHaveBeenCalledTimes(1);
    expect(made[1]?.screen.reload).not.toHaveBeenCalled();
    railItem(1).click();
    expect(made[1]?.screen.reload).toHaveBeenCalledTimes(1);
    expect(made).toHaveLength(2);
  });

  it("reloads Matrix shown from the rail after a feature's page", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });
    view.showFeature("F-0001");
    made[0]?.screen.reload.mockClear();

    railItem(0).click();

    expect(made[0]?.screen.reload).toHaveBeenCalledTimes(1);
  });

  it("shares the settings it read with the screens: the open workspace's environments", async () => {
    const { made, screens } = fakeScreens();
    const shopRepo = repository({ id: "r2", workspaceId: WS_SHOP.id });
    const api = fakeApi({
      workspaces: ok([WS_MAIN, WS_SHOP]),
      settings: ok({ openWorkspaceId: WS_SHOP.id } as Tracker.AppSettings),
      repositories: ok([repository(), shopRepo]),
    });
    await start(api, vi.fn(), () => true, { screens });
    const context = made[0]?.context as ScreenContext;

    expect(api.trackerListEnvironments).toHaveBeenLastCalledWith(WS_SHOP.id);
    expect(context.settings()).toEqual({
      settings: { openWorkspaceId: WS_SHOP.id },
      workspaces: [WS_MAIN, WS_SHOP],
      openWorkspaceId: WS_SHOP.id,
      repositories: [repository(), shopRepo],
      environments: [{ name: "dev", order: 0 }],
    });
    expect(context.settingsError()).toBeUndefined();
  });

  it("opens the first workspace when none is saved", async () => {
    const { made, screens } = fakeScreens();
    await start(fakeApi({ workspaces: ok([WS_MAIN, WS_SHOP]) }), vi.fn(), () => true, {
      screens,
    });
    expect(made[0]?.context.settings()?.openWorkspaceId).toBe(WS_MAIN.id);
  });

  it("has no settings for the screens until a read worked, then keeps the last good one", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi({ repositories: fail("Settings are unreadable.") });
    const { view } = await start(api, vi.fn(), () => true, { screens });
    // The repos are unknown, not none: the screens mount and say the settings failed.
    const context = made[0]?.context as ScreenContext;
    expect(context.settings()).toBeUndefined();
    expect(context.settingsError()).toEqual({ kind: "other", message: "Settings are unreadable." });

    api.state.repositories = ok([repository()]);
    await view.refresh();
    expect(context.settings()?.repositories).toEqual([repository()]);
    expect(context.settingsError()).toBeUndefined();

    api.trackerListEnvironments.mockResolvedValue(fail("Environments are unreadable."));
    await view.refresh();
    expect(context.settings()?.environments).toEqual([{ name: "dev", order: 0 }]);
    expect(context.settingsError()?.message).toBe("Environments are unreadable.");
  });

  it("reads the settings again for a screen's Try again, then reloads the screens", async () => {
    const { made, screens } = fakeScreens();
    const api = fakeApi();
    await start(api, vi.fn(), () => true, { screens });
    const context = made[0]?.context as ScreenContext;
    const reads = api.trackerGetSettings.mock.calls.length;
    made[0]?.screen.reload.mockClear();

    await context.reloadSettings();

    expect(api.trackerGetSettings.mock.calls.length).toBe(reads + 1);
    expect(made[0]?.screen.reload).toHaveBeenCalledTimes(1);
  });

  it("mounts every real screen, and the feature page", async () => {
    const { view } = await start(fakeApi());
    expect(text("tracker-pane")).toContain(T.section("matrix"));
    // P4 T5: Approvals has landed too.
    railItem(5).click();
    await flush();
    expect(text("tracker-pane")).toContain(T.section("approvals"));
    expect(text("tracker-pane")).toContain(MESSAGES.trackerApprovalsUi("en").emptyTitle);
    expect(text("tracker-pane")).not.toContain(T.comingLater);
    railItem(1).click();
    expect(text("tracker-pane")).toContain(MESSAGES.trackerAttentionScreenUi("en").title);
    expect(text("tracker-pane")).not.toContain(T.comingLater);
    railItem(2).click();
    expect(text("tracker-pane")).toContain(MESSAGES.trackerUnassignedUi("en").title);
    expect(text("tracker-pane")).not.toContain(T.comingLater);
    railItem(3).click();
    expect(text("tracker-pane")).toContain(MESSAGES.trackerCompareUi("en").title);
    expect(text("tracker-pane")).not.toContain(T.comingLater);
    railItem(4).click();
    expect(text("tracker-pane")).toContain(MESSAGES.trackerCleanupUi("en").title);
    expect(text("tracker-pane")).not.toContain(T.comingLater);
    view.showFeature("F-0042");
    await flush();
    // P3 T3: the real feature page, here with the fake's "no feature" answer.
    expect(text("tracker-pane")).toContain(
      MESSAGES.trackerFeatureScreenUi("en").noFeatureMatches("F-0042"),
    );
    expect(text("tracker-pane")).not.toContain(T.comingLater);
  });

  it("keeps the feature page under the id a write moved its address to", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });
    view.showFeature("acme/api:feature/login");
    const page = made.find((each) => each.route.screen === "feature");

    page?.context.replaceFeatureRef("F-0001");

    expect(view.route()).toEqual({ screen: "feature", ref: "F-0001" });
    view.showFeature("F-0001");
    expect(made.filter((each) => each.route.screen === "feature")).toHaveLength(1);
    expect(page?.screen.dispose).not.toHaveBeenCalled();
  });

  it("reloads the kept feature page shown again after another screen", async () => {
    const { made, screens } = fakeScreens();
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });
    view.showFeature("F-0001");
    const page = made.find((each) => each.route.screen === "feature");
    railItem(0).click();
    page?.screen.reload.mockClear();

    view.showFeature("F-0001");

    expect(page?.screen.reload).toHaveBeenCalledTimes(1);
    expect(made.filter((each) => each.route.screen === "feature")).toHaveLength(1);
  });
});

// P3 T1: the top bar's attention badge (PT top-bar.vue; catalog §4.1).
describe("Tracker route — attention badge", () => {
  const badge = (): HTMLAnchorElement => $("tracker-attention") as HTMLAnchorElement;

  it("counts the needs-attention items over every workspace, in words", async () => {
    const api = fakeApi({
      workspaces: ok([WS_MAIN, WS_SHOP]),
      counts: ok([
        { workspaceId: WS_MAIN.id, count: 2 },
        { workspaceId: WS_SHOP.id, count: 1 },
      ]),
    });
    await start(api);

    expect(badge().textContent).toBe("3 items need attention");
    expect(badge().classList.contains("tracker-badge--destructive")).toBe(true);
    expect(badge().title).toBe(T.acrossWorkspaces);
    expect(api.trackerCountNeedsAttention).toHaveBeenCalledWith();
  });

  it("says one item, with no title for a single workspace", async () => {
    await start(fakeApi({ counts: ok([{ workspaceId: WS_MAIN.id, count: 1 }]) }));
    expect(badge().textContent).toBe("1 item needs attention");
    expect(badge().hasAttribute("title")).toBe(false);
  });

  it("is secondary at zero", async () => {
    await start(fakeApi());
    expect(badge().textContent).toBe("0 items need attention");
    expect(badge().classList.contains("tracker-badge--secondary")).toBe(true);
    expect(badge().classList.contains("tracker-badge--destructive")).toBe(false);
  });

  it("shows a dash, an outline and the error, not zero, when the count fails to load", async () => {
    await start(fakeApi({ counts: fail("channel closed") }));

    expect(badge().textContent).toBe("– items need attention");
    expect(badge().classList.contains("tracker-badge--outline")).toBe(true);
    const rows = [...$("tracker-errors").querySelectorAll(".tracker-error")];
    expect(rows.map((row) => row.textContent)).toEqual([`${T.attentionFailed}channel closed`]);
  });

  it("links to Needs attention", async () => {
    await start(fakeApi());
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    badge().dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    const items = [...$("tracker-rail").querySelectorAll(".tracker-rail-item")];
    expect(items[1]?.getAttribute("aria-current")).toBe("true");
    expect(text("tracker-pane")).toContain(T.section("attention"));
  });

  it("is the current page while Needs attention shows, and only then", async () => {
    await start(fakeApi());
    expect(badge().hasAttribute("aria-current")).toBe(false);

    badge().click();
    expect(badge().getAttribute("aria-current")).toBe("page");

    (
      [...$("tracker-rail").querySelectorAll<HTMLElement>(".tracker-rail-item")][0] as HTMLElement
    ).click();
    expect(badge().hasAttribute("aria-current")).toBe(false);
  });

  it("reloads with the rest of the top bar", async () => {
    const api = fakeApi();
    const { view } = await start(api);
    api.state.counts = ok([{ workspaceId: WS_MAIN.id, count: 4 }]);

    await view.refresh();
    expect(badge().textContent).toBe("4 items need attention");

    api.state.counts = ok([{ workspaceId: WS_MAIN.id, count: 5 }]);
    api.changed();
    await flush();
    expect(badge().textContent).toBe("5 items need attention");
  });

  it("speaks Arabic in Arabic", async () => {
    const api = fakeApi({ counts: ok([{ workspaceId: WS_MAIN.id, count: 2 }]) });
    const view = initTracker({ api, openSettings: vi.fn(), isShown: () => true, language: "ar" });
    await view.refresh();
    expect(badge().textContent).toBe("عنصران يحتاجان إلى انتباه");
  });
});

// P3 T2: the real Matrix screen in the view (tracker/matrix.test.ts covers the screen itself).
describe("Tracker route — Matrix screen", () => {
  it("is the default screen, and keeps its filter across a visit to a feature", async () => {
    const api = fakeApi();
    const { view } = await start(api, vi.fn(), () => true, { screens: {} });
    await flush();
    expect(text("tracker-pane")).toContain(MESSAGES.trackerMatrixUi("en").title);
    expect(api.trackerGetMatrix).toHaveBeenLastCalledWith({ workspace: WS_MAIN.id });
    const kind = $("tracker-pane").querySelector<HTMLSelectElement>('[data-testid="filter-kind"]');
    if (kind === null) throw new Error("no kind filter");
    kind.value = "bug";
    kind.dispatchEvent(new Event("change"));
    await flush();

    view.showFeature("F-0001");
    expect(kind.isConnected).toBe(false);
    ($("tracker-rail").querySelector(".tracker-rail-item") as HTMLElement).click();

    expect(kind.isConnected).toBe(true);
    expect(kind.value).toBe("bug");
    expect(api.trackerGetMatrix).toHaveBeenLastCalledWith({ kind: "bug", workspace: WS_MAIN.id });
  });

  it("opens a feature's page from a row's title", async () => {
    const api = fakeApi();
    api.trackerGetMatrix.mockResolvedValue(ok([matrixRow({ id: "F-0042", title: "Login" })]));
    const { view } = await start(api, vi.fn(), () => true, { screens: {} });
    await flush();

    ($("tracker-pane").querySelector('[data-testid="feature-title"]') as HTMLElement).click();

    expect(view.route()).toEqual({ screen: "feature", ref: "F-0042" });
  });
});

// P4 T5: the top bar's "{n} waiting" badge and PT's app-wide approval events (PT top-bar.vue,
// composables/approvals/use-approval-events.ts and its test; catalog §4.1, §4.10).
describe("Tracker route — approvals badge and events", () => {
  const badge = (): HTMLAnchorElement => $("tracker-approvals") as HTMLAnchorElement;
  const litName = (): string | undefined =>
    $("tracker-rail").querySelector<HTMLElement>('[aria-current="true"]')?.textContent ?? undefined;

  it("shows how many requests wait and links to Approvals", async () => {
    const api = fakeApi();
    api.trackerListActions.mockResolvedValue(
      ok([action(), action({ actionId: "action-2" }), action({ actionId: "action-3" })]),
    );
    const { view } = await start(api);

    expect(badge().hidden).toBe(false);
    expect(badge().textContent).toBe("3 waiting");
    expect(badge().getAttribute("aria-label")).toBe("3 approval requests waiting");
    expect(badge().querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    badge().dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(view.route()).toEqual({ screen: "approvals" });
    expect(litName()).toBe(T.section("approvals"));
    expect(badge().getAttribute("aria-current")).toBe("page");
  });

  it("is hidden while nothing waits", async () => {
    await start(fakeApi());

    expect(badge().hidden).toBe(true);
  });

  it("follows action events live, appearing and disappearing", async () => {
    const api = fakeApi();
    await start(api);
    expect(badge().hidden).toBe(true);

    api.trackerListActions.mockResolvedValue(ok([action()]));
    api.emitActionChanged({ actionId: "action-1", state: "awaiting-approval" });
    await flush();
    expect(badge().hidden).toBe(false);
    expect(badge().textContent).toBe("1 waiting");

    api.trackerListActions.mockResolvedValue(ok([]));
    api.emitActionChanged({ actionId: "action-1", state: "approved" });
    await flush();
    expect(badge().hidden).toBe(true);
  });

  it("keeps the badge as it was when the queue read fails", async () => {
    const api = fakeApi();
    api.trackerListActions.mockResolvedValue(ok([action()]));
    await start(api);

    api.trackerListActions.mockResolvedValue(fail("The store is busy."));
    api.emitActionChanged({ actionId: "action-1", state: "running" });
    await flush();

    // A failed queue read shows on the Approvals screen, not here.
    expect(badge().textContent).toBe("1 waiting");
    expect($("tracker-errors").textContent).not.toContain("The store is busy.");
  });

  it("drops a request when its approval time runs out", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-11T10:04:00.000Z"),
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    const api = fakeApi();
    api.trackerListActions.mockResolvedValue(ok([action()]));
    await start(api);
    expect(badge().textContent).toBe("1 waiting");
    const calls = api.trackerListActions.mock.calls.length;
    api.trackerListActions.mockResolvedValue(ok([]));

    vi.advanceTimersByTime(59_000);
    await flush();
    expect(api.trackerListActions.mock.calls.length).toBe(calls);

    vi.advanceTimersByTime(2000);
    await flush();
    expect(api.trackerListActions.mock.calls.length).toBe(calls + 1);
    expect(badge().hidden).toBe(true);
  });

  it("stops its expiry timer and its listeners when a second init replaces it", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-11T10:04:00.000Z"),
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    const first = fakeApi();
    first.trackerListActions.mockResolvedValue(ok([action()]));
    await start(first);
    const calls = first.trackerListActions.mock.calls.length;

    await start(fakeApi());
    vi.advanceTimersByTime(120_000);
    first.emitActionChanged({ actionId: "action-1", state: "approved" });
    first.emitOpenApproval("action-1");
    await flush();

    expect(first.trackerListActions.mock.calls.length).toBe(calls);
    expect(first.trackerTakeOpenApproval).toHaveBeenCalledTimes(1);
  });

  it("subscribes once", async () => {
    const api = fakeApi();
    await start(api);

    expect(api.onTrackerActionChanged).toHaveBeenCalledOnce();
    expect(api.onTrackerOpenApproval).toHaveBeenCalledOnce();
  });

  it("reloads the shown screens once a run finished, and not for other changes", async () => {
    const api = fakeApi();
    const reload = vi.fn();
    const screens = {
      matrix: (): TrackerScreen => ({ element: document.createElement("div"), reload }),
    };
    await start(api, vi.fn(), () => true, { screens });
    reload.mockClear();

    api.emitActionChanged({ actionId: "action-1", state: "running" });
    await flush();
    expect(reload).not.toHaveBeenCalled();

    api.emitActionChanged({ actionId: "action-1", state: "conflict" });
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reads Approvals once after a finished run: the hub's reads, not the screen's again", async () => {
    const api = fakeApi();
    api.trackerListActions.mockResolvedValue(ok([action()]));
    await start(api);
    badge().click();
    await flush();
    const counts = () => [
      api.trackerListActions.mock.calls.length,
      api.trackerListActivity.mock.calls.length,
      api.trackerListConflictDetails.mock.calls.length,
    ];
    const before = counts();

    api.emitActionChanged({ actionId: "action-1", state: "succeeded" });
    await flush();

    expect(counts()).toEqual(before.map((count) => count + 1));
  });

  it("reads out a conflict abort in its own sr-only line", async () => {
    const api = fakeApi();
    api.trackerListConflictDetails.mockResolvedValue(ok([]));
    const screens: Partial<Record<string, ScreenFactory>> = {};
    let context: ScreenContext | undefined;
    screens.matrix = (made) => {
      context = made;
      return { element: document.createElement("div") };
    };
    await start(api, vi.fn(), () => true, { screens });
    const line = $("tracker-conflict-announcement");
    expect(line.getAttribute("role")).toBe("status");
    expect(line.textContent).toBe("");

    context?.actions.conflicts.setAnnouncement("Conflict in backend aborted");
    expect(line.textContent).toBe("Conflict in backend aborted");
  });

  it("hides the screen it leaves, so Approvals stops reloading its log", async () => {
    const hide = vi.fn();
    const screens = {
      approvals: (): TrackerScreen => ({ element: document.createElement("div"), hide }),
    };
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens });
    badge().hidden = false;
    badge().click();
    expect(view.route().screen).toBe("approvals");
    expect(hide).not.toHaveBeenCalled();

    [...$("tracker-rail").querySelectorAll<HTMLElement>(".tracker-rail-item")][0]?.click();

    expect(hide).toHaveBeenCalledTimes(1);
  });

  it("hides the shown screen when Jarvis leaves the Tracker view, and shows it on return", async () => {
    const hide = vi.fn();
    const show = vi.fn();
    const screens = {
      approvals: (): TrackerScreen => ({ element: document.createElement("div"), hide, show }),
    };
    let viewChanged: (name: string) => void = () => {};
    const stop = vi.fn();
    const onViewChange = vi.fn((listener: (name: string) => void) => {
      viewChanged = listener;
      return stop;
    });
    const { view } = await start(fakeApi(), vi.fn(), () => true, { screens, onViewChange });
    badge().hidden = false;
    badge().click();
    show.mockClear();

    viewChanged("dashboard");
    viewChanged("people");
    expect(hide).toHaveBeenCalledTimes(1);

    viewChanged("tracker");
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(view.route());

    // A second init drops the first one's listener.
    await start(fakeApi(), vi.fn(), () => true, { onViewChange });
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe("Tracker route — opening a request from a notification", () => {
  const request = (actionId: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(
      `[data-testid="approval-request"][data-action-id="${actionId}"]`,
    );

  it("takes the clicked request on start and routes to it", async () => {
    const api = fakeApi();
    api.trackerListActions.mockResolvedValue(ok([action()]));
    api.trackerTakeOpenApproval.mockResolvedValueOnce("action-1");
    const onOpenApproval = vi.fn();

    const { view } = await start(api, vi.fn(), () => true, { onOpenApproval });

    expect(api.trackerTakeOpenApproval).toHaveBeenCalledOnce();
    expect(onOpenApproval).toHaveBeenCalledOnce();
    expect(view.route()).toEqual({ screen: "approvals", highlight: "action-1" });
    expect(request("action-1")?.getAttribute("aria-current")).toBe("true");
  });

  it("stays put on start when no click is waiting", async () => {
    const api = fakeApi();
    const onOpenApproval = vi.fn();
    const { view } = await start(api, vi.fn(), () => true, { onOpenApproval });

    expect(api.trackerTakeOpenApproval).toHaveBeenCalledOnce();
    expect(onOpenApproval).not.toHaveBeenCalled();
    expect(view.route()).toEqual({ screen: "matrix" });
  });

  it("takes again on each open-approval push and routes to the request", async () => {
    const api = fakeApi();
    const { view } = await start(api);
    api.trackerListActions.mockResolvedValue(ok([action({ actionId: "action-7" })]));
    api.trackerTakeOpenApproval.mockResolvedValueOnce("action-7");

    api.emitOpenApproval("action-7");
    await flush();

    expect(api.trackerTakeOpenApproval).toHaveBeenCalledTimes(2);
    expect(view.route()).toEqual({ screen: "approvals", highlight: "action-7" });
    expect(request("action-7")?.getAttribute("aria-current")).toBe("true");
  });

  it("ignores a push whose request was already taken", async () => {
    const api = fakeApi();
    const { view } = await start(api);

    api.emitOpenApproval("action-7");
    await flush();

    expect(view.route()).toEqual({ screen: "matrix" });
  });

  it("says so, without breaking, when the clicked request no longer waits", async () => {
    const api = fakeApi();
    api.trackerTakeOpenApproval.mockResolvedValueOnce("action-9");

    const { view } = await start(api);

    expect(view.route()).toEqual({ screen: "approvals", highlight: "action-9" });
    expect(document.querySelector('[data-testid="approval-gone"]')?.textContent).toContain(
      "no longer waiting",
    );
  });

  it("ignores a take that fails", async () => {
    const api = fakeApi();
    api.trackerTakeOpenApproval.mockRejectedValueOnce(new Error("channel closed"));

    const { view } = await start(api);

    expect(view.route()).toEqual({ screen: "matrix" });
  });
});

describe("the global project selection", () => {
  it("uses an explicitly linked tracker and hides the previous workspace for an unmapped project", async () => {
    const key = "github.com/example/shop";
    const api = fakeApi({ workspaces: ok([WS_MAIN, { ...WS_SHOP, projectKey: key }]) });
    api.collabProjects.mockResolvedValue([{ name: "Shop QA", key }, { name: "unmapped" }]);
    const { view } = await start(api);
    await view.refresh("Shop QA");
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({ openWorkspaceId: WS_SHOP.id });
    expect($("tracker-body").hidden).toBe(false);
    expect($("tracker-switcher").hidden).toBe(true);
    await view.refresh("unmapped");
    expect(api.trackerUpdateSettings).toHaveBeenCalledTimes(1);
    expect($("tracker-body").hidden).toBe(true);
    expect(document.body.textContent).toContain("No tracker is linked to this project");
  });
});
