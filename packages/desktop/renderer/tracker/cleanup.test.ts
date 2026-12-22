// @vitest-environment jsdom
//
// The Cleanup screen (P3 T5, P4 T6; catalog §4.9). Every case of PT
// views/cleanup/cleanup-view.test.ts, against the createElement screen. PT's store lives in the
// screen (its repo filter and sort survive a visit elsewhere: the view keeps the screen mounted
// off screen); PT's refresh and local correction are the view's reload(). The delete and restore
// flows (PT cleanup-delete.test.ts) are in cleanup-delete.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { emptyActionHub } from "./__fixtures__/action-fixtures.js";
import { cleanupItem } from "./__fixtures__/compare-cleanup.js";
import { repository } from "./__fixtures__/fake-tracker.js";
import { type CleanupApi, createCleanupScreen } from "./cleanup.js";
import type {
  ScreenContext,
  TrackerRoute,
  TrackerScreen,
  TrackerSettingsSnapshot,
} from "./screens.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (message: string): Result<never> => ({
  ok: false,
  error: { kind: "other", message },
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dateTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const formatDateTime = (iso: string): string => dateTime.format(new Date(iso));

const DEFAULT_WORKSPACE: Tracker.Workspace = { id: "workspace-default", name: "Default" };
const OTHER_WORKSPACE: Tracker.Workspace = { id: "workspace-other", name: "Other" };
const PORTAL = repository({ id: "repo-portal", owner: "acme", name: "portal", label: "Portal UI" });

const OLD = cleanupItem({
  branchName: "feature/old",
  reasons: ["merged-everywhere", "inactive"],
  idleDays: 64,
  lastCommitAt: "2026-09-01T10:00:00.000Z",
  lastAuthor: "Jane Doe",
  unmergedCommits: 0,
  openPullRequestNumbers: [12],
  openPullRequestsInto: [14, 15],
  featureId: "F-0007",
  detail: "merged everywhere",
});
const BLANK = cleanupItem({
  repositoryId: "repo-portal",
  branchName: "bug/blank",
  idleDays: null,
  lastCommitAt: null,
  lastAuthor: null,
  unmergedCommits: null,
  detail: "no activity known",
});
const RECENT = cleanupItem({ branchName: "feature/recent", idleDays: 31 });
const ANCIENT = cleanupItem({ branchName: "feature/ancient", idleDays: 200 });

type SettingsApi = Pick<
  TrackerViewApi,
  | "trackerGetSettings"
  | "trackerListWorkspaces"
  | "trackerListRepositories"
  | "trackerListEnvironments"
>;
type FakeApi = CleanupApi & SettingsApi;

const listOf = (items: Tracker.CleanupItem[]) => async () => ok(structuredClone(items));

function fakeApi(over: Partial<FakeApi> = {}) {
  return {
    trackerGetSettings: vi.fn<FakeApi["trackerGetSettings"]>(
      over.trackerGetSettings ?? (async () => ok({ openWorkspaceId: null } as Tracker.AppSettings)),
    ),
    trackerListWorkspaces: vi.fn<FakeApi["trackerListWorkspaces"]>(
      over.trackerListWorkspaces ?? (async () => ok([DEFAULT_WORKSPACE])),
    ),
    trackerListRepositories: vi.fn<FakeApi["trackerListRepositories"]>(
      over.trackerListRepositories ?? (async () => ok([repository(), PORTAL])),
    ),
    trackerListEnvironments: vi.fn<FakeApi["trackerListEnvironments"]>(
      over.trackerListEnvironments ?? (async () => ok([{ name: "dev", order: 0 }])),
    ),
    trackerListCleanup: vi.fn<FakeApi["trackerListCleanup"]>(
      over.trackerListCleanup ?? listOf([RECENT, OLD, BLANK, ANCIENT]),
    ),
    // No repo checked yet and nothing deleted (PT fake-tracker); no plan is ever made here.
    trackerCheckBranchDeletions: vi.fn<FakeApi["trackerCheckBranchDeletions"]>(
      over.trackerCheckBranchDeletions ?? (async () => ok([])),
    ),
    trackerListDeletedBranches: vi.fn<FakeApi["trackerListDeletedBranches"]>(
      over.trackerListDeletedBranches ?? (async () => ok([])),
    ),
    trackerPlanAction: vi.fn<FakeApi["trackerPlanAction"]>(async () => failure("Not stubbed")),
    trackerGetPlan: vi.fn<FakeApi["trackerGetPlan"]>(async () => failure("Not stubbed")),
    trackerConfirmPlan: vi.fn<FakeApi["trackerConfirmPlan"]>(async () => failure("Not stubbed")),
    trackerGetAction: vi.fn<FakeApi["trackerGetAction"]>(async () => failure("Not stubbed")),
    trackerAbortConflict: vi.fn<FakeApi["trackerAbortConflict"]>(async () =>
      failure("Not stubbed"),
    ),
  };
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

/** The view's side of the context: it reads the settings as tracker-view.ts does. */
function fakeSettings(fake: Fake) {
  const state: { snapshot?: TrackerSettingsSnapshot; error?: Tracker.TrackerError } = {};
  async function read(): Promise<void> {
    const [settings, workspaces, repositories] = await Promise.all([
      fake.trackerGetSettings(),
      fake.trackerListWorkspaces(),
      fake.trackerListRepositories(),
    ]);
    if (!settings.ok || !workspaces.ok || !repositories.ok) {
      const failed = [settings, workspaces, repositories].find((each) => !each.ok);
      if (failed !== undefined && !failed.ok) state.error = failed.error;
      return;
    }
    const open =
      workspaces.value.find(({ id }) => id === settings.value.openWorkspaceId) ??
      workspaces.value[0];
    const environments = await (open === undefined
      ? fake.trackerListEnvironments()
      : fake.trackerListEnvironments(open.id));
    if (!environments.ok) {
      state.error = environments.error;
      return;
    }
    state.error = undefined;
    state.snapshot = {
      settings: settings.value,
      workspaces: workspaces.value,
      openWorkspaceId: open?.id,
      repositories: repositories.value,
      environments: environments.value,
    };
  }
  return { state, read };
}

let mounted: TrackerScreen | undefined;

async function mountCleanup(
  over: Partial<FakeApi> = {},
  language: "ar" | "en" = "en",
  route: TrackerRoute = { screen: "cleanup" },
) {
  const fake = fakeApi(over);
  const view = fakeSettings(fake);
  await view.read();
  let raw: TrackerScreen | undefined;
  const reload = async (): Promise<void> => {
    await view.read();
    await raw?.reload?.();
  };
  const context: ScreenContext = {
    api: fake as unknown as TrackerViewApi,
    language,
    openFeature: vi.fn(),
    navigate: vi.fn(),
    replaceFeatureRef: vi.fn(),
    actions: emptyActionHub(),
    replaceRoute: vi.fn(),
    openSettings: vi.fn(),
    settings: () => view.state.snapshot,
    settingsError: () => view.state.error,
    reloadSettings: vi.fn(reload),
  };
  raw = createCleanupScreen(context, route);
  const screen: TrackerScreen = { ...raw, reload };
  mounted = screen;
  document.body.append(screen.element);
  await flush();
  return { fake, screen, view, context };
}

const q = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector<E>(selector);
const get = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E => {
  const found = q<E>(selector, root);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
};
const exists = (testid: string): boolean => q(`[data-testid="${testid}"]`) !== null;
const byTestId = <E extends Element = HTMLElement>(testid: string, root: ParentNode = document) =>
  get<E>(`[data-testid="${testid}"]`, root);
const text = (testid: string, root: ParentNode = document): string =>
  (byTestId(testid, root).textContent ?? "").replace(/\s+/gu, " ").trim();

const branchNames = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="cleanup-row"]')].map(
    (row) => row.dataset.branchName ?? "",
  );
const row = (name: string): HTMLElement =>
  get(`[data-testid="cleanup-row"][data-branch-name="${CSS.escape(name)}"]`);
const cellText = (name: string, cell: string): string => text(`cleanup-${cell}`, row(name));
const sortButton = (id: string): HTMLButtonElement =>
  get<HTMLButtonElement>(`th[data-column="${id}"] button`);

async function chooseRepo(value: string): Promise<void> {
  const select = byTestId<HTMLSelectElement>("cleanup-repo");
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
}

afterEach(() => {
  mounted?.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("the cleanup table", () => {
  it("has a column per fact", async () => {
    await mountCleanup();

    expect(
      [...document.querySelectorAll("th")].map((head) => (head.textContent ?? "").trim()),
    ).toEqual([
      "Select",
      "Repo",
      "Branch",
      "Reasons",
      "Idle",
      "Last commit",
      "Last author",
      "Unmerged",
      "Open PRs",
      "Feature",
      "Detail",
    ]);
  });

  it("shows each fact of a branch", async () => {
    await mountCleanup();

    expect(cellText("feature/old", "repository")).toBe("backend");
    expect(cellText("feature/old", "branch")).toBe("feature/old");
    expect(cellText("feature/old", "idle")).toBe("64 days");
    expect(cellText("feature/old", "last-commit")).toBe(formatDateTime("2026-09-01T10:00:00.000Z"));
    expect(get<HTMLTimeElement>("time", row("feature/old")).dateTime).toBe(
      "2026-09-01T10:00:00.000Z",
    );
    expect(cellText("feature/old", "author")).toBe("Jane Doe");
    expect(cellText("feature/old", "unmerged")).toBe("0");
    expect(cellText("feature/old", "pull-requests")).toMatch(/^From it: #12\s+Into it: #14, #15$/u);
    expect(cellText("feature/old", "detail")).toBe("merged everywhere");
    expect(cellText("bug/blank", "repository")).toBe("Portal UI");
    expect(cellText("feature/recent", "pull-requests")).toMatch(/^From it: none\s+Into it: none$/u);
  });

  it("says unknown for what couldn’t be read, never 0", async () => {
    await mountCleanup();

    for (const cell of ["idle", "last-commit", "author", "unmerged"]) {
      expect(cellText("bug/blank", cell)).toBe("unknown");
    }
  });

  it("shows the reasons as badges in plain words", async () => {
    await mountCleanup();

    const badges = (name: string) =>
      [...row(name).querySelectorAll('[data-testid="cleanup-reason"]')].map((badge) =>
        (badge.textContent ?? "").trim(),
      );
    expect(badges("feature/old")).toEqual(["Merged everywhere", "Inactive"]);
    expect(badges("feature/recent")).toEqual(["Inactive"]);
    expect(byTestId("cleanup-reason", row("feature/recent")).title).toBe(
      MESSAGES.trackerCleanupUi("en").reasonDescription("inactive"),
    );
  });

  it("gives each reason’s description in text, not only on hover", async () => {
    await mountCleanup();

    const descriptions = [
      ...row("feature/old").querySelectorAll<HTMLElement>(
        '[data-testid="cleanup-reason-description"]',
      ),
    ];
    expect(descriptions.map((description) => description.classList.contains("sr-only"))).toEqual([
      true,
      true,
    ]);
    expect(descriptions[1]?.textContent).toContain("not part of an active feature");
  });

  it("sorts the most idle first, unknown last, and sorts the other way on a click", async () => {
    await mountCleanup();

    expect(branchNames()).toEqual([
      "feature/ancient",
      "feature/old",
      "feature/recent",
      "bug/blank",
    ]);
    expect(get('th[data-column="idleDays"]').getAttribute("aria-sort")).toBe("descending");

    sortButton("idleDays").click();
    await flush();

    expect(branchNames()).toEqual([
      "feature/recent",
      "feature/old",
      "feature/ancient",
      "bug/blank",
    ]);
    expect(get('th[data-column="idleDays"]').getAttribute("aria-sort")).toBe("ascending");
  });

  it("sorts by last commit, newest first, unknown last", async () => {
    await mountCleanup({
      trackerListCleanup: listOf([
        cleanupItem({ branchName: "a", lastCommitAt: "2026-01-01T00:00:00.000Z" }),
        cleanupItem({ branchName: "b", lastCommitAt: null }),
        cleanupItem({ branchName: "c", lastCommitAt: "2026-06-01T00:00:00.000Z" }),
      ]),
    });

    sortButton("lastCommit").click();
    await flush();

    expect(branchNames()).toEqual(["c", "a", "b"]);
    // Only Idle and Last commit sort.
    expect(q('th[data-column="lastAuthor"] button')).toBeNull();
  });

  it("links a branch’s feature", async () => {
    const { context } = await mountCleanup();

    expect(q('[data-testid="cleanup-feature-link"]', row("feature/recent"))).toBeNull();
    expect(cellText("feature/recent", "feature")).toBe("none");
    const link = byTestId<HTMLAnchorElement>("cleanup-feature-link", row("feature/old"));
    expect(link.textContent).toBe("F-0007");

    link.click();
    expect(context.openFeature).toHaveBeenCalledExactlyOnceWith("F-0007");
  });

  it("escapes text from git and GitHub", async () => {
    await mountCleanup({
      trackerListCleanup: listOf([
        cleanupItem({
          branchName: "<b>bold</b>",
          lastAuthor: "<img src=x onerror=alert(1)>",
          detail: "<script>alert(1)</script>",
        }),
      ]),
    });

    const only = byTestId("cleanup-row");
    expect(q("b", only)).toBeNull();
    expect(q("img", only)).toBeNull();
    expect(q("script", only)).toBeNull();
    expect(text("cleanup-branch", only)).toBe("<b>bold</b>");
    expect(text("cleanup-author", only)).toBe("<img src=x onerror=alert(1)>");
  });

  it("holds every box until its repo is checked, so nothing is ticked unchecked", async () => {
    await mountCleanup();

    const boxes = [
      ...document.querySelectorAll<HTMLInputElement>('[data-testid="cleanup-select-box"]'),
    ];
    expect(boxes).toHaveLength(4);
    expect(boxes.every((box) => box.disabled && !box.checked)).toBe(true);
    expect(exists("cleanup-delete")).toBe(false);
  });
});

describe("the repo filter", () => {
  it("filters the list in the view, without another request", async () => {
    const { fake } = await mountCleanup();

    const select = byTestId<HTMLSelectElement>("cleanup-repo");
    expect(get(`label[for="${select.id}"]`).textContent).toContain("Repo");
    expect([...select.options].map((option) => option.text)).toEqual([
      "All repos",
      "backend",
      "Portal UI",
    ]);
    await chooseRepo("repo-portal");

    expect(branchNames()).toEqual(["bug/blank"]);
    expect(fake.trackerListCleanup).toHaveBeenCalledExactlyOnceWith({
      workspace: "workspace-default",
    });
  });

  it("says so when a repo has no stale branches", async () => {
    await mountCleanup({ trackerListCleanup: listOf([OLD]) });

    await chooseRepo("repo-portal");

    expect(text("cleanup-no-match")).toContain("No stale branches in Portal UI");
    expect(text("cleanup-no-match")).toContain("Pick another repo, or all repos.");
  });

  it("goes back to all repos when the picked repo leaves the settings", async () => {
    const { fake, screen } = await mountCleanup();
    await chooseRepo("repo-portal");
    expect(branchNames()).toEqual(["bug/blank"]);

    fake.trackerListRepositories.mockResolvedValue(ok([repository()]));
    await screen.reload?.();
    await flush();

    expect(byTestId<HTMLSelectElement>("cleanup-repo").value).toBe("");
    expect(branchNames()).toHaveLength(4);
  });

  it("keeps the filter and the sort while the user is elsewhere", async () => {
    const { screen } = await mountCleanup();
    await chooseRepo("repo-backend");
    sortButton("idleDays").click();
    await flush();
    expect(branchNames()).toEqual(["feature/recent", "feature/old", "feature/ancient"]);

    screen.element.remove();
    document.body.append(screen.element);
    await screen.reload?.();
    await flush();

    expect(byTestId<HTMLSelectElement>("cleanup-repo").value).toBe("repo-backend");
    expect(branchNames()).toEqual(["feature/recent", "feature/old", "feature/ancient"]);
  });
});

describe("the cleanup sort in the route", () => {
  it("writes each sort change back to the route", async () => {
    const { context } = await mountCleanup();
    expect(context.replaceRoute).not.toHaveBeenCalled();

    sortButton("idleDays").click();
    await flush();

    expect(context.replaceRoute).toHaveBeenLastCalledWith({
      screen: "cleanup",
      sorting: [{ id: "idleDays", desc: false }],
    });
  });

  it("starts from the route's sort, so it survives a workspace switch", async () => {
    await mountCleanup({}, "en", { screen: "cleanup", sorting: [{ id: "idleDays", desc: false }] });

    expect(get('th[data-column="idleDays"]').getAttribute("aria-sort")).toBe("ascending");
  });
});

describe("the cleanup states", () => {
  it("shows loading until the first answer", async () => {
    const pending = deferred<Result<Tracker.CleanupItem[]>>();
    await mountCleanup({ trackerListCleanup: () => pending.promise });

    expect(exists("cleanup-loading")).toBe(true);
    expect(text("cleanup-loading")).toContain("Loading the stale branches");
    pending.resolve(ok([OLD]));
    await flush();
    expect(exists("cleanup-loading")).toBe(false);
    expect(branchNames()).toEqual(["feature/old"]);
  });

  it("shows an error, never an empty list, with a retry", async () => {
    const listCleanup = vi
      .fn<FakeApi["trackerListCleanup"]>()
      .mockResolvedValueOnce(failure("The store is locked"))
      .mockResolvedValue(ok([OLD]));
    await mountCleanup({ trackerListCleanup: listCleanup });

    const error = byTestId("cleanup-error");
    expect(error.textContent).toContain("Could not load the stale branches");
    expect(error.textContent).toContain("The store is locked");
    expect(exists("cleanup-empty")).toBe(false);

    get("button", error).click();
    await flush();
    expect(branchNames()).toEqual(["feature/old"]);
    expect(exists("cleanup-error")).toBe(false);
  });

  it("says plainly when nothing is stale", async () => {
    await mountCleanup({ trackerListCleanup: listOf([]) });

    expect(text("cleanup-empty")).toContain("No stale branches");
    expect(text("cleanup-empty")).toContain("Branches show up here once they're merged");
  });

  it("reloads on refresh", async () => {
    const { fake, screen } = await mountCleanup();
    expect(fake.trackerListCleanup).toHaveBeenCalledOnce();

    await screen.reload?.();
    await flush();

    expect(fake.trackerListCleanup).toHaveBeenCalledTimes(2);
  });

  it("says it is updating during a reload, keeping the list", async () => {
    const pending = deferred<Result<Tracker.CleanupItem[]>>();
    const listCleanup = vi
      .fn<FakeApi["trackerListCleanup"]>()
      .mockResolvedValueOnce(ok([OLD]))
      .mockReturnValueOnce(pending.promise);
    const { screen } = await mountCleanup({ trackerListCleanup: listCleanup });
    const status = byTestId("cleanup-updating");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("");

    const reloading = screen.reload?.();
    await flush();
    expect(byTestId("cleanup-updating")).toBe(status);
    expect(status.textContent).toBe("Updating…");
    expect(branchNames()).toEqual(["feature/old"]);

    pending.resolve(ok([OLD]));
    await reloading;
    await flush();
    expect(status.textContent).toBe("");
  });

  it("keeps the last list under a banner when a reload fails", async () => {
    const listCleanup = vi
      .fn<FakeApi["trackerListCleanup"]>()
      .mockResolvedValueOnce(ok([OLD]))
      .mockResolvedValue(failure("The store is locked"));
    const { screen } = await mountCleanup({ trackerListCleanup: listCleanup });

    await screen.reload?.();
    await flush();

    expect(text("cleanup-reload-error")).toContain(
      "Could not reload the stale branches; showing the last list loaded",
    );
    expect(exists("cleanup-error")).toBe(false);
    expect(branchNames()).toEqual(["feature/old"]);
  });
});

describe("the cleanup screen in Jarvis", () => {
  it("starts with PT's hint, its delete sentences included", async () => {
    await mountCleanup();

    expect(text("cleanup-hint")).toBe(
      "Tracked branches that look stale: merged everywhere, or idle with no open PR. Branches merged everywhere start ticked; deleting them on GitHub always asks first, and each can be restored from the activity log.",
    );
  });

  it("shows a failed settings read as an error, and retries through the view", async () => {
    const { context } = await mountCleanup({
      trackerListWorkspaces: async () => failure("The store is locked"),
    });

    const error = byTestId("cleanup-settings-error");
    expect(error.textContent).toContain("Couldn't load the settings");
    get("button", error).click();
    await flush();
    expect(context.reloadSettings).toHaveBeenCalledOnce();
  });

  it("asks unscoped, with no argument, before any settings read worked", async () => {
    const { fake } = await mountCleanup({
      trackerListWorkspaces: async () => failure("The store is locked"),
    });

    expect(fake.trackerListCleanup).toHaveBeenCalledExactlyOnceWith();
  });

  it("lists only the open workspace's repos in the filter", async () => {
    await mountCleanup({
      trackerListRepositories: async () =>
        ok([repository(), repository({ id: "repo-x", workspaceId: OTHER_WORKSPACE.id })]),
    });

    expect(
      [...byTestId<HTMLSelectElement>("cleanup-repo").options].map((option) => option.value),
    ).toEqual(["", "repo-backend"]);
  });

  it("drops an answer asked for in a workspace that is no longer open", async () => {
    const held = deferred<Result<Tracker.CleanupItem[]>>();
    const { fake, screen } = await mountCleanup({
      trackerListWorkspaces: async () => ok([DEFAULT_WORKSPACE, OTHER_WORKSPACE]),
      trackerListCleanup: () => held.promise,
    });
    fake.trackerGetSettings.mockResolvedValue(
      ok({ openWorkspaceId: OTHER_WORKSPACE.id } as Tracker.AppSettings),
    );
    fake.trackerListCleanup.mockImplementation(listOf([]));
    await screen.reload?.();
    await flush();
    expect(fake.trackerListCleanup).toHaveBeenLastCalledWith({ workspace: OTHER_WORKSPACE.id });

    held.resolve(ok([OLD]));
    await flush();

    expect(branchNames()).toEqual([]);
    expect(exists("cleanup-empty")).toBe(true);
  });

  it("leaves an unchanged row's nodes alone on a reload, focus kept", async () => {
    const { fake, screen } = await mountCleanup({ trackerListCleanup: listOf([OLD, RECENT]) });
    const kept = row("feature/old");
    const changed = row("feature/recent");
    const link = byTestId<HTMLAnchorElement>("cleanup-feature-link", kept);
    link.focus();
    fake.trackerListCleanup.mockImplementation(listOf([OLD, { ...RECENT, idleDays: 32 }]));

    await screen.reload?.();
    await flush();

    expect(row("feature/old")).toBe(kept);
    expect(row("feature/recent")).not.toBe(changed);
    expect(document.activeElement).toBe(link);
  });

  it("reads in Arabic, with Arabic digits", async () => {
    await mountCleanup({}, "ar");

    const A = MESSAGES.trackerCleanupUi("ar");
    expect(cellText("feature/old", "idle")).toBe("٦٤ يومًا");
    expect(cellText("feature/old", "pull-requests")).toContain("#١٢");
    expect(cellText("bug/blank", "unmerged")).toBe(A.unknown);
    expect(text("cleanup-hint")).toBe(A.hint);
    expect(get("h1").textContent).toBe(A.title);
  });
});
