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
import { initTracker, SYNC_POLL_INTERVAL_MS, type TrackerViewApi } from "./tracker-view.js";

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
};

function fakeApi(over: Partial<State> = {}) {
  const state: State = {
    sync: ok([overview()]),
    workspaces: ok([WS_MAIN]),
    settings: ok(SETTINGS),
    repositories: ok([repository()]),
    ...over,
  };
  let changed: () => void = () => {};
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
    trackerRefresh: vi.fn<TrackerViewApi["trackerRefresh"]>(async () =>
      ok({ outcome: "synced" as const, runs: [] }),
    ),
    onTrackerChanged: vi.fn<TrackerViewApi["onTrackerChanged"]>((cb) => {
      changed = cb;
    }),
    changed: () => changed(),
  };
  return api;
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

async function start(api: Fake, openSettings = vi.fn(), isShown: () => boolean = () => true) {
  const view = initTracker({ api, openSettings, isShown, language: "en" });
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
    const { openSettings } = await start(api);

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
