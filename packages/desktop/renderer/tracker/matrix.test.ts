// @vitest-environment jsdom
//
// The Matrix screen (P3 T2; catalog §4.4). Every case of PT views/matrix/matrix-view.test.ts and
// stores/matrix/matrix-store.test.ts, against the createElement screen: PT's store lives inside
// the screen here, so its cases drive the screen (a filter change, reload(), Try again) and read
// what it shows and sends. PT's "visit to a feature" is the view keeping the mounted screen off
// screen (tracker-view.ts): here the element is taken out of the page and put back.
import { emptyActionHub } from "./__fixtures__/action-fixtures.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import {
  attentionItem,
  environmentCell,
  matrixRow,
  repository,
  repositoryStatus,
} from "./__fixtures__/fake-tracker.js";
import { createMatrixScreen, type MatrixApi } from "./matrix.js";
import type { TrackerScreen, TrackerSettingsSnapshot } from "./screens.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (message: string, kind: Tracker.TrackerErrorKind = "other"): Result<never> => ({
  ok: false,
  error: { kind, message },
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const M = MESSAGES.trackerMatrixUi("en");
const dateTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const formatDateTime = (iso: string): string => dateTime.format(new Date(iso));

const DEFAULT_WORKSPACE: Tracker.Workspace = { id: "workspace-default", name: "Default" };
const BACKEND = repository();
const PORTAL = repository({ id: "repo-portal", name: "portal", label: "portal" });
const ENVIRONMENTS: Tracker.Environment[] = [
  { name: "dev", order: 0 },
  { name: "uat", order: 1 },
  { name: "master", order: 2 },
];

/** A row with a status: its cells, and the repos they name. */
const statusRow = (
  feature: Partial<Tracker.FeatureSummary>,
  environments: Tracker.FeatureEnvironmentStatus[],
): Tracker.MatrixRow => {
  const row = matrixRow(feature);
  return {
    ...row,
    status: {
      featureId: row.feature.id,
      repositoryIds: row.feature.repositoryIds,
      environments,
    },
  };
};

/** The settings reads: the view's (tracker-view.ts), shared with the screen through its context. */
type SettingsApi = Pick<
  TrackerViewApi,
  | "trackerGetSettings"
  | "trackerListWorkspaces"
  | "trackerListRepositories"
  | "trackerListEnvironments"
>;
type FakeApi = MatrixApi & SettingsApi;

function fakeApi(over: Partial<FakeApi> = {}) {
  return {
    trackerGetSettings: vi.fn<FakeApi["trackerGetSettings"]>(
      over.trackerGetSettings ?? (async () => ok({ openWorkspaceId: null } as Tracker.AppSettings)),
    ),
    trackerListWorkspaces: vi.fn<FakeApi["trackerListWorkspaces"]>(
      over.trackerListWorkspaces ?? (async () => ok([DEFAULT_WORKSPACE])),
    ),
    trackerListRepositories: vi.fn<FakeApi["trackerListRepositories"]>(
      over.trackerListRepositories ?? (async () => ok([BACKEND, PORTAL])),
    ),
    trackerListEnvironments: vi.fn<FakeApi["trackerListEnvironments"]>(
      over.trackerListEnvironments ?? (async () => ok(structuredClone(ENVIRONMENTS))),
    ),
    trackerListNeedsAttention: vi.fn<FakeApi["trackerListNeedsAttention"]>(
      over.trackerListNeedsAttention ?? (async () => ok([])),
    ),
    trackerGetMatrix: vi.fn<FakeApi["trackerGetMatrix"]>(
      over.trackerGetMatrix ?? (async () => ok([])),
    ),
    trackerGetMatrixSnapshot: vi.fn<FakeApi["trackerGetMatrixSnapshot"]>(
      over.trackerGetMatrixSnapshot ?? (async () => ok(null)),
    ),
  };
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

/**
 * The view's side of the context: it reads the settings as tracker-view.ts does (taken whole, or
 * the last good read kept with the error), and reloads the screen after each read.
 */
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

async function mountMatrix(over: Partial<FakeApi> = {}, language: "ar" | "en" = "en") {
  const fake = fakeApi(over);
  const openFeature = vi.fn();
  const view = fakeSettings(fake);
  await view.read();
  let raw: TrackerScreen | undefined;
  /** The view's reload: the settings, then the screen (tracker-view.ts reload). */
  const reload = async (): Promise<void> => {
    await view.read();
    await raw?.reload?.();
  };
  raw = createMatrixScreen(
    {
      api: fake as unknown as TrackerViewApi,
      language,
      openFeature,
      navigate: vi.fn(),
      replaceFeatureRef: vi.fn(),
      actions: emptyActionHub(),
      replaceRoute: vi.fn(),
      openSettings: vi.fn(),
      settings: () => view.state.snapshot,
      settingsError: () => view.state.error,
      reloadSettings: reload,
    },
    { screen: "matrix" },
  );
  const screen: TrackerScreen = { ...raw, reload };
  mounted = screen;
  document.body.append(screen.element);
  await flush();
  return { fake, screen, raw, view, openFeature, root: screen.element };
}

const rowsAnswer = (rows: Tracker.MatrixRow[]) => async () => ok(structuredClone(rows));

const q = <E extends Element = HTMLElement>(selector: string): E | null =>
  document.querySelector<E>(selector);
const get = <E extends Element = HTMLElement>(selector: string): E => {
  const found = q<E>(selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
};
const all = (selector: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(selector),
];
const rootText = (): string => mounted?.element.textContent ?? "";

const featureIds = (): string[] =>
  all('tr[data-testid="feature-row"]').map((row) => row.dataset.featureId ?? "");
const sortButton = (id: string): HTMLButtonElement =>
  get<HTMLButtonElement>(`th[data-column="${id}"] button`);
const ariaSort = (id: string): string | null =>
  get(`th[data-column="${id}"]`).getAttribute("aria-sort");
const expandButton = (id: string): HTMLButtonElement | null =>
  q<HTMLButtonElement>(`tr[data-feature-id="${id}"] .tracker-table-expand`);
const statuses = (row: Element): string[] =>
  [...row.querySelectorAll<HTMLElement>(".tracker-cell")].map((cell) => cell.dataset.status ?? "");
const statusLine = (): HTMLElement => get('[data-testid="matrix-updating"]');
const rowsBox = (): HTMLElement => get('[data-testid="matrix-rows"]');

async function choose(testid: string, value: string): Promise<void> {
  const select = get<HTMLSelectElement>(`[data-testid="${testid}"]`);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
}
async function tick(testid: string, checked: boolean): Promise<void> {
  const box = get<HTMLInputElement>(`[data-testid="${testid}"]`);
  box.checked = checked;
  box.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
}
function type(value: string): void {
  const input = get<HTMLInputElement>('[data-testid="filter-text"]');
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Every request names the open workspace, the default here; the rest is the filter. */
function lastRequest(fake: Fake): Tracker.MatrixFilter {
  const { workspace, ...filter } = fake.trackerGetMatrix.mock.calls.at(-1)?.[0] ?? {};
  expect(workspace).toBe(DEFAULT_WORKSPACE.id);
  return filter;
}

/** PT's "visit to a feature": the view takes the screen out of the pane and puts it back. */
async function visitAndReturn(between?: () => Promise<void>): Promise<void> {
  const element = mounted?.element as HTMLElement;
  element.remove();
  await between?.();
  document.body.append(element);
  await flush();
}

afterEach(() => {
  mounted?.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the matrix view", () => {
  it("shows the rows whenever there are any, even with a stale empty repo list", async () => {
    await mountMatrix({
      trackerListRepositories: async () => ok([]),
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001", title: "Login page" })]),
    });

    expect(rootText()).toContain("Login page");
    expect(rootText()).not.toContain(M.noReposTitle);
  });

  it("shows a failed settings load as an error, never as no repositories, and retries", async () => {
    const { fake } = await mountMatrix({
      trackerListRepositories: async () => failure("Settings are unreadable."),
    });

    const alert = get('[role="alert"]');
    expect(alert.textContent).toContain(M.settingsFailed);
    expect(alert.textContent).toContain("Settings are unreadable.");
    expect(rootText()).not.toContain(M.noReposTitle);
    fake.trackerListRepositories.mockResolvedValue(ok([BACKEND]));
    (alert.querySelector("button") as HTMLButtonElement).click();
    await flush();

    expect(q('[role="alert"]')).toBeNull();
    expect(fake.trackerListRepositories).toHaveBeenCalledTimes(2);
  });

  it("reads no settings itself: the view's, through its context", async () => {
    const { fake, raw } = await mountMatrix();
    const reads = [
      fake.trackerGetSettings,
      fake.trackerListWorkspaces,
      fake.trackerListRepositories,
      fake.trackerListEnvironments,
    ].map((read) => read.mock.calls.length);

    await raw.reload?.();
    await flush();

    expect(
      [
        fake.trackerGetSettings,
        fake.trackerListWorkspaces,
        fake.trackerListRepositories,
        fake.trackerListEnvironments,
      ].map((read) => read.mock.calls.length),
    ).toEqual(reads);
    expect(fake.trackerGetMatrix).toHaveBeenCalledTimes(2);
  });

  it("loads unscoped when the view's settings never read, saying the settings failed", async () => {
    const { fake } = await mountMatrix({
      trackerGetSettings: async () => failure("Settings are unreadable."),
    });

    expect(get('[role="alert"]').textContent).toContain(M.settingsFailed);
    expect(fake.trackerGetMatrix).toHaveBeenLastCalledWith();
    expect(fake.trackerListNeedsAttention).toHaveBeenLastCalledWith();
  });

  it("reads the open workspace's environments, repos and attention", async () => {
    const shop: Tracker.Workspace = { id: "ws-shop", name: "Shop" };
    const { fake } = await mountMatrix({
      trackerGetSettings: async () => ok({ openWorkspaceId: "ws-shop" } as Tracker.AppSettings),
      trackerListWorkspaces: async () => ok([DEFAULT_WORKSPACE, shop]),
      trackerListRepositories: async () => ok([BACKEND, { ...PORTAL, workspaceId: "ws-shop" }]),
    });

    expect(fake.trackerListEnvironments).toHaveBeenCalledWith("ws-shop");
    expect(fake.trackerListNeedsAttention).toHaveBeenCalledWith({ workspace: "ws-shop" });
    expect(fake.trackerGetMatrix).toHaveBeenLastCalledWith({ workspace: "ws-shop" });
    // Only the open workspace's repos are offered in the filter.
    expect(q('[data-testid="filter-repo-repo-portal"]')).not.toBeNull();
    expect(q('[data-testid="filter-repo-repo-backend"]')).toBeNull();
  });
});

describe("the matrix columns", () => {
  it("has one column per environment, in promotion order as listed", async () => {
    await mountMatrix({
      trackerListEnvironments: async () =>
        ok([
          { name: "dev", order: 0 },
          { name: "qa", order: 1 },
          { name: "uat", order: 2 },
          { name: "master", order: 3 },
        ]),
      trackerGetMatrix: rowsAnswer([matrixRow()]),
    });

    expect(all('th[data-column^="env:"]').map((th) => th.textContent)).toEqual([
      "dev",
      "qa",
      "uat",
      "master",
    ]);
    // Branch names read left to right, in an Arabic page too.
    expect(get('th[data-column="env:dev"] bdi').dir).toBe("ltr");
  });

  it("shows id, kind with a guess mark, a title linking to the feature and repo chips", async () => {
    const { openFeature } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([
        matrixRow({
          id: "F-0007",
          title: "Fix totals",
          kind: "bug",
          kindGuessed: true,
          repositoryIds: ["repo-backend", "repo-portal"],
        }),
      ]),
    });

    const row = get('tr[data-testid="feature-row"]');
    expect(row.textContent).toContain("F-0007");
    expect(get('[data-testid="kind"]').textContent).toContain("Bug");
    const guessed = get('[data-testid="kind-guessed"]');
    expect(guessed.title).toBe(M.guessedTitle);
    expect(guessed.querySelector(".sr-only")?.textContent).toBe(M.guessed);
    const chips = all('[data-testid="repo-chip"]');
    expect(chips.map((chip) => chip.querySelector('[aria-hidden="true"]')?.textContent)).toEqual([
      "BA",
      "PO",
    ]);
    expect(chips[0]?.textContent).toContain("acme/backend");
    // Isolated, so an Arabic label can't reorder the name around it.
    expect(chips[0]?.title).toBe("\u2068acme/backend\u2069 (\u2068backend\u2069)");
    const title = get<HTMLAnchorElement>('[data-testid="feature-title"]');
    expect(title.getAttribute("href")).toContain("feature/F-0007");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    title.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(openFeature).toHaveBeenCalledWith("F-0007");
  });

  it("shows each environment cell of a row, each opening the feature", async () => {
    const { openFeature } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([
        statusRow({ id: "F-0001" }, [
          environmentCell("dev", "in"),
          environmentCell("uat", "pr-open"),
          environmentCell("master", "missing"),
        ]),
      ]),
    });

    expect(statuses(get('tr[data-testid="feature-row"]'))).toEqual(["in", "pr-open", "missing"]);
    get<HTMLAnchorElement>(".tracker-cell").click();
    expect(openFeature).toHaveBeenCalledWith("F-0001");
  });

  it("says an archived row has no status instead of drawing cells", async () => {
    await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0009", state: "archived" })]),
    });

    const row = get('tr[data-testid="feature-row"]');
    expect(row.querySelector(".tracker-cell")).toBeNull();
    expect(row.querySelectorAll('[data-testid="no-status"]')).toHaveLength(3);
    expect(row.querySelector('[data-testid="no-status"]')?.textContent).toBe(M.notComputed);
  });
});

describe("sorting the matrix", () => {
  const rows = [
    statusRow({ id: "F-0001", title: "Charlie" }, [environmentCell("dev", "in")]),
    statusRow({ id: "F-0003", title: "alpha" }, [environmentCell("dev", "unknown")]),
    statusRow({ id: "F-0002", title: "Bravo" }, [environmentCell("dev", "missing")]),
    matrixRow({ id: "F-0004", title: "Delta", state: "archived" }),
  ];

  it("sorts an environment column by status severity, worst first, unknown status last", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer(rows) });

    sortButton("env:dev").click();
    expect(featureIds()).toEqual(["F-0003", "F-0002", "F-0001", "F-0004"]);
    expect(ariaSort("env:dev")).toBe("ascending");

    sortButton("env:dev").click();
    expect(featureIds()).toEqual(["F-0001", "F-0002", "F-0003", "F-0004"]);
    expect(ariaSort("env:dev")).toBe("descending");
  });

  it("sorts by id and by title", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer(rows) });

    sortButton("id").click();
    expect(featureIds()).toEqual(["F-0001", "F-0002", "F-0003", "F-0004"]);

    sortButton("title").click();
    expect(featureIds()).toEqual(["F-0003", "F-0002", "F-0001", "F-0004"]);
  });
});

describe("expanding a row", () => {
  it("shows one sub-row per repo with that repo’s cells, behind an accessible toggle", async () => {
    await mountMatrix({
      trackerGetMatrix: rowsAnswer([
        statusRow({ id: "F-0001", repositoryIds: ["repo-backend", "repo-portal"] }, [
          environmentCell("dev", "partial", {
            repositories: [
              repositoryStatus({ environment: "dev", status: "in" }),
              repositoryStatus({
                repositoryId: "repo-portal",
                environment: "dev",
                status: "missing",
              }),
            ],
          }),
          environmentCell("uat", "missing", {
            repositories: [
              repositoryStatus({
                repositoryId: "repo-portal",
                environment: "uat",
                status: "missing",
              }),
            ],
          }),
          environmentCell("master", "not-targeted", { repositories: [] }),
        ]),
      ]),
    });
    const toggle = expandButton("F-0001") as HTMLButtonElement;
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe(M.expandRepos("F-0001", false));
    expect(q('tr[data-testid="repo-row"]')).toBeNull();

    toggle.click();

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-label")).toBe(M.expandRepos("F-0001", true));
    const repoRows = all('tr[data-testid="repo-row"]');
    expect(repoRows.map((row) => row.dataset.repositoryId)).toEqual([
      "repo-backend",
      "repo-portal",
    ]);
    const [backend, portal] = repoRows as [HTMLElement, HTMLElement];
    expect(backend.textContent).toContain("acme/backend");
    expect(statuses(backend)).toEqual(["in"]);
    // Backend has no uat or master part: said, not drawn as a status.
    const gaps = backend.querySelectorAll('[data-testid="no-repository-part"]');
    expect(gaps).toHaveLength(2);
    expect(gaps[0]?.querySelector(".sr-only")?.textContent).toBe(M.noPart("uat"));
    expect(statuses(portal)).toEqual(["missing", "missing"]);

    toggle.click();
    expect(q('tr[data-testid="repo-row"]')).toBeNull();
  });

  it("offers no toggle for a row without a status", async () => {
    await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0009", state: "archived" })]),
    });

    expect(expandButton("F-0009")).toBeNull();
  });
});

describe("filtering the matrix", () => {
  it("asks for every non-archived feature first", async () => {
    const { fake } = await mountMatrix();

    expect(lastRequest(fake)).toEqual({});
  });

  it("draws native controls inside a labelled search region", async () => {
    await mountMatrix();

    const region = get('[role="search"]');
    expect(region.getAttribute("aria-label")).toBe(M.filterLabel);
    const text = get<HTMLInputElement>('[data-testid="filter-text"]');
    expect(text.type).toBe("search");
    expect(text.spellcheck).toBe(false);
    expect(text.placeholder).toBe(M.searchPlaceholder);
    expect(get<HTMLLabelElement>(`label[for="${text.id}"]`).textContent).toContain(M.search);
    const kind = get<HTMLSelectElement>('[data-testid="filter-kind"]');
    expect([...kind.options].map((option) => [option.value, option.text])).toEqual([
      ["", M.anyKind],
      ["feature", "Feature"],
      ["bug", "Bug"],
      ["hotfix", "Hotfix"],
    ]);
    expect(
      [...get<HTMLSelectElement>('[data-testid="filter-state"]').options].map((o) => o.text),
    ).toEqual([M.anyState, "Active", "Done", "Archived"]);
    expect(
      [...get<HTMLSelectElement>('[data-testid="filter-status"]').options].map((o) => o.value),
    ).toEqual([
      "",
      "unknown",
      "blocked-by-stack",
      "partial",
      "pr-open",
      "missing",
      "held",
      "in",
      "not-targeted",
    ]);
    expect(get("fieldset legend").textContent).toBe(M.repos);
    expect(get<HTMLButtonElement>('[data-testid="clear-filters"]').disabled).toBe(true);
  });

  it("says None when there are no repos to pick", async () => {
    await mountMatrix({ trackerListRepositories: async () => ok([]) });

    expect(get("fieldset").textContent).toContain(M.noRepositories);
  });

  it("sends kind, state and environment status to the service", async () => {
    const { fake } = await mountMatrix();

    await choose("filter-kind", "hotfix");
    expect(lastRequest(fake)).toEqual({ kind: "hotfix" });

    await choose("filter-state", "archived");
    expect(lastRequest(fake)).toEqual({ kind: "hotfix", state: "archived" });

    await choose("filter-status", "unknown");
    expect(lastRequest(fake)).toEqual({ kind: "hotfix", state: "archived", status: "unknown" });
  });

  it("sends the search text once typing pauses", async () => {
    const { fake } = await mountMatrix();

    type("login");

    await vi.waitFor(() => {
      expect(lastRequest(fake)).toEqual({ text: "login" });
    });
  });

  it("sends one selected repo to the service and filters several in the view", async () => {
    const rows = [
      matrixRow({ id: "F-0001", repositoryIds: ["repo-backend"] }),
      matrixRow({ id: "F-0002", repositoryIds: ["repo-portal"] }),
      matrixRow({ id: "F-0003", repositoryIds: ["repo-other"] }),
    ];
    const { fake } = await mountMatrix({ trackerGetMatrix: rowsAnswer(rows) });

    await tick("filter-repo-repo-portal", true);
    expect(lastRequest(fake)).toEqual({ repo: "acme/portal" });

    await tick("filter-repo-repo-backend", true);
    expect(lastRequest(fake)).toEqual({});
    expect(featureIds()).toEqual(["F-0001", "F-0002"]);
  });

  it("keeps only features in the attention list when asked, in the view", async () => {
    const { fake } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001" }), matrixRow({ id: "F-0002" })]),
      trackerListNeedsAttention: async () =>
        ok([{ ...attentionItem("Partly in uat"), featureId: "F-0002" }]),
    });
    const callsBefore = fake.trackerGetMatrix.mock.calls.length;

    await tick("filter-attention", true);

    expect(featureIds()).toEqual(["F-0002"]);
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore);
  });

  it("says when no feature matches, and clears every filter", async () => {
    const { fake } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001" })]),
    });
    await choose("filter-kind", "bug");
    await tick("filter-attention", true);
    expect(rootText()).toContain(M.noMatchTitle);
    expect(rootText()).not.toContain(M.noFeaturesTitle);
    expect(get<HTMLButtonElement>('[data-testid="clear-filters"]').disabled).toBe(false);

    // The empty state's own button clears too; this is the bar's.
    get<HTMLButtonElement>('[data-testid="clear-filters"]').click();
    await flush();

    expect(lastRequest(fake)).toEqual({});
    expect(get<HTMLSelectElement>('[data-testid="filter-kind"]').value).toBe("");
    expect(get<HTMLInputElement>('[data-testid="filter-attention"]').checked).toBe(false);
    expect(featureIds()).toEqual(["F-0001"]);
    // The button just went disabled: focus goes to the search, not to the page.
    expect(document.activeElement).toBe(get('[data-testid="filter-text"]'));
  });

  it("clears the filters from the no-match state's own button", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001" })]) });
    await tick("filter-attention", true);

    get<HTMLButtonElement>('[data-testid="matrix-no-match"] button').click();
    await flush();

    expect(featureIds()).toEqual(["F-0001"]);
    // Its button went with the block: focus goes to the search.
    expect(document.activeElement).toBe(get('[data-testid="filter-text"]'));
  });

  it("keeps the repo checkboxes, and focus on one, across a reload that adds a repo", async () => {
    const { fake, screen } = await mountMatrix();
    const portal = get<HTMLInputElement>('[data-testid="filter-repo-repo-portal"]');
    portal.focus();
    fake.trackerListRepositories.mockResolvedValue(
      ok([BACKEND, repository({ id: "repo-admin", name: "admin", label: "admin" }), PORTAL]),
    );

    await screen.reload?.();
    await flush();

    expect(get('[data-testid="filter-repo-repo-portal"]')).toBe(portal);
    expect(q('[data-testid="filter-repo-repo-admin"]')).not.toBeNull();
    expect(
      all('[data-testid^="filter-repo-"]').map((box) => (box as HTMLInputElement).value),
    ).toEqual(["repo-backend", "repo-admin", "repo-portal"]);
    expect(document.activeElement).toBe(portal);
  });

  it("relabels a kept repo checkbox when its label changes", async () => {
    const { fake, screen } = await mountMatrix();
    const portal = get<HTMLInputElement>('[data-testid="filter-repo-repo-portal"]');
    fake.trackerListRepositories.mockResolvedValue(ok([BACKEND, { ...PORTAL, label: "web" }]));

    await screen.reload?.();
    await flush();

    expect(get('[data-testid="filter-repo-repo-portal"]')).toBe(portal);
    expect(portal.closest("label")?.textContent).toBe("web");
  });
});

describe("the matrix states", () => {
  it("shows a skeleton while the first load runs", async () => {
    const pending = deferred<Result<Tracker.MatrixRow[]>>();
    await mountMatrix({ trackerGetMatrix: () => pending.promise });

    const loading = get('[data-testid="matrix-loading"]');
    expect(loading.querySelector(".sr-only")?.textContent).toBe(M.loading);
    expect(loading.querySelectorAll(".tracker-skeleton")).toHaveLength(5);
    pending.resolve(ok([matrixRow()]));
    await flush();
    expect(q('[data-testid="matrix-loading"]')).toBeNull();
  });

  it("after a relaunch, shows the stored rows labelled as refreshing, not a skeleton, until the current ones land", async () => {
    const current = deferred<Result<Tracker.MatrixRow[]>>();
    const asOf = "2026-11-03T18:00:00.000Z";
    const { fake } = await mountMatrix({
      trackerGetMatrix: () => current.promise,
      trackerGetMatrixSnapshot: async () =>
        ok({ rows: [matrixRow({ id: "F-0001", title: "Stored row" })], asOf }),
    });

    expect(fake.trackerGetMatrixSnapshot).toHaveBeenCalledWith({
      workspace: DEFAULT_WORKSPACE.id,
    });
    expect(q('[data-testid="matrix-loading"]')).toBeNull();
    expect(featureIds()).toEqual(["F-0001"]);
    const status = statusLine();
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe(M.refreshingAsOf(formatDateTime(asOf)));
    expect(rowsBox().getAttribute("aria-busy")).toBe("true");

    current.resolve(ok([matrixRow({ id: "F-0002", title: "Current row" })]));
    await flush();

    expect(featureIds()).toEqual(["F-0002"]);
    expect(statusLine()).toBe(status);
    expect(status.textContent).toBe("");
    expect(rowsBox().getAttribute("aria-busy")).toBe("false");
  });

  it("keeps the stored rows under a banner, still labelled, when the first load fails", async () => {
    const current = deferred<Result<Tracker.MatrixRow[]>>();
    const asOf = "2026-11-03T18:00:00.000Z";
    await mountMatrix({
      trackerGetMatrix: () => current.promise,
      trackerGetMatrixSnapshot: async () => ok({ rows: [matrixRow({ id: "F-0001" })], asOf }),
    });

    current.resolve(failure("Status broke."));
    await flush();

    expect(featureIds()).toEqual(["F-0001"]);
    const banner = get('[data-testid="matrix-reload-error"]');
    expect(banner.textContent).toContain(M.reloadFailed);
    expect(banner.textContent).toContain("Status broke.");
    expect(statusLine().textContent).toBe(M.showingAsOf(formatDateTime(asOf)));
  });

  it("shows a failed load with a retry", async () => {
    const { fake } = await mountMatrix({
      trackerGetMatrix: async () => failure("The store is closed."),
    });
    const alert = get('[role="alert"]');
    expect(alert.textContent).toContain(M.loadFailed);
    expect(alert.textContent).toContain("The store is closed.");
    expect(q('tr[data-testid="feature-row"]')).toBeNull();

    fake.trackerGetMatrix.mockResolvedValue(ok([matrixRow({ id: "F-0001" })]));
    (alert.querySelector("button") as HTMLButtonElement).click();
    await flush();

    expect(featureIds()).toEqual(["F-0001"]);
    expect(q('[role="alert"]')).toBeNull();
  });

  it("says there are no repositories yet", async () => {
    await mountMatrix({ trackerListRepositories: async () => ok([]) });

    expect(rootText()).toContain(M.noReposTitle);
    expect(rootText()).toContain(M.noReposText);
  });

  it("says there are no features yet", async () => {
    await mountMatrix();

    expect(rootText()).toContain(M.noFeaturesTitle);
    expect(rootText()).toContain(M.noFeaturesText);
  });

  it('says "Updating…" and marks the rows busy while a filter change loads over them', async () => {
    const pending = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001" })]),
    });
    const status = statusLine();
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("");
    expect(rowsBox().getAttribute("aria-busy")).toBe("false");
    fake.trackerGetMatrix.mockReturnValueOnce(pending.promise);

    await choose("filter-kind", "bug");

    // The same live region throughout: screen readers announce a change, not a new node.
    expect(statusLine()).toBe(status);
    expect(status.textContent).toBe(M.updating);
    expect(rowsBox().getAttribute("aria-busy")).toBe("true");
    expect(rowsBox().classList.contains("tracker-matrix-rows--dim")).toBe(true);
    expect(featureIds()).toEqual(["F-0001"]);
    pending.resolve(ok([matrixRow({ id: "F-0002", kind: "bug" })]));
    await flush();
    expect(statusLine()).toBe(status);
    expect(status.textContent).toBe("");
    expect(rowsBox().getAttribute("aria-busy")).toBe("false");
    expect(featureIds()).toEqual(["F-0002"]);
  });

  it('says "Updating…" over the "no features match" state while another filter loads', async () => {
    const pending = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake } = await mountMatrix();
    await choose("filter-kind", "bug");
    expect(rootText()).toContain(M.noMatchTitle);
    const noMatch = get('[data-testid="matrix-no-match"]');
    expect(noMatch.getAttribute("aria-busy")).toBe("false");
    fake.trackerGetMatrix.mockReturnValueOnce(pending.promise);

    await choose("filter-kind", "hotfix");

    expect(statusLine().textContent).toBe(M.updating);
    expect(noMatch.getAttribute("aria-busy")).toBe("true");
    pending.resolve(ok([]));
    await flush();
    expect(statusLine().textContent).toBe("");
    expect(noMatch.getAttribute("aria-busy")).toBe("false");
  });

  it('does not say "Updating…" when the same filter reloads', async () => {
    const pending = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake, screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001" })]),
    });
    fake.trackerGetMatrix.mockReturnValueOnce(pending.promise);

    const reload = screen.reload?.();
    await flush();

    expect(statusLine().textContent).toBe("");
    pending.resolve(ok([matrixRow({ id: "F-0001" })]));
    await reload;
  });

  it("renders hostile titles and repo labels as text", async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    await mountMatrix({
      trackerListRepositories: async () => ok([repository({ label: hostile })]),
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001", title: hostile })]),
    });

    expect(get('[data-testid="feature-title"]').textContent).toBe(hostile);
    expect(document.body.querySelector("img")).toBeNull();
  });
});

// As the feature page: the screen's title is its one h1, and its sections sit under it at h2.
describe("the matrix's headings", () => {
  it("has one h1, its title, with the legend at h2", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer([matrixRow()]) });

    const titles = document.querySelectorAll("h1");
    expect(titles).toHaveLength(1);
    expect(titles[0]?.textContent).toBe(M.title);
    const levels = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((heading) =>
      Number(heading.tagName.slice(1)),
    );
    expect(levels.slice(1).every((level) => level === 2)).toBe(true);
  });
});

describe("the legend", () => {
  it("explains every status and badge", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer([matrixRow()]) });

    const legend = get('[data-testid="matrix-legend"]');
    const heading = legend.querySelector("h2") as HTMLElement;
    expect(heading.textContent).toBe(M.legend);
    expect(legend.getAttribute("aria-labelledby")).toBe(heading.id);
    for (const word of [
      "In",
      "Partly in",
      "PR open",
      "Blocked by stack",
      "Missing",
      "Held",
      "Not targeted",
      "Unknown",
      "conflict",
      "checks failing",
      "review pending",
      "draft",
      "drift",
      "All of its changes are in the environment branch",
      "An environment copy is behind the branch it copies",
    ]) {
      expect(legend.textContent).toContain(word);
    }
  });

  it("shows only while rows are shown", async () => {
    await mountMatrix();

    expect(q('[data-testid="matrix-legend"]')).toBeNull();
  });
});

describe("the last activity column", () => {
  const rows = [
    matrixRow({ id: "F-0001" }, "2026-10-01T10:00:00.000Z"),
    matrixRow({ id: "F-0002" }, null),
    matrixRow({ id: "F-0003" }, "2026-11-02T10:00:00.000Z"),
  ];

  it("shows each row’s last activity, or says it is unknown", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer(rows) });

    expect(sortButton("lastActivity").textContent).toContain(M.columnLastActivity);
    const cells = all('[data-testid="last-activity"]');
    const time = cells[0]?.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe("2026-10-01T10:00:00.000Z");
    expect(time?.textContent).toBe(formatDateTime("2026-10-01T10:00:00.000Z"));
    expect(cells[1]?.querySelector("time")).toBeNull();
    expect(cells[1]?.textContent).toContain(M.unknownActivity);
  });

  it("sorts newest first, then oldest first, unknown last either way", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer(rows) });

    sortButton("lastActivity").click();
    expect(featureIds()).toEqual(["F-0003", "F-0001", "F-0002"]);

    sortButton("lastActivity").click();
    expect(featureIds()).toEqual(["F-0001", "F-0003", "F-0002"]);
  });
});

describe("keeping the view across reloads and visits", () => {
  const sortRows = [
    statusRow({ id: "F-0001", title: "Charlie" }, [environmentCell("dev", "in")]),
    statusRow({ id: "F-0002", title: "alpha" }, [environmentCell("dev", "missing")]),
    statusRow({ id: "F-0003", title: "Bravo" }, [environmentCell("dev", "unknown")]),
  ];

  it("keeps an expanded row expanded when the same rows reload", async () => {
    const { screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    expandButton("F-0002")?.click();

    await screen.reload?.();
    await flush();

    expect(expandButton("F-0002")?.getAttribute("aria-expanded")).toBe("true");
    expect(all('tr[data-testid="repo-row"]')).toHaveLength(1);
  });

  it("keeps the sort and the expanded rows across a visit to a feature", async () => {
    const { screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    sortButton("title").click();
    expandButton("F-0003")?.click();

    await visitAndReturn(async () => {
      await screen.reload?.();
    });

    expect(featureIds()).toEqual(["F-0002", "F-0003", "F-0001"]);
    expect(ariaSort("title")).toBe("ascending");
    expect(expandButton("F-0003")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps the rows and the sort under a banner when a reload fails", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    sortButton("title").click();
    fake.trackerGetMatrix.mockResolvedValue(failure("The store is busy."));

    await screen.reload?.();
    await flush();

    const banner = get('[data-testid="matrix-reload-error"]');
    expect(banner.getAttribute("role")).toBe("alert");
    expect(banner.textContent).toContain("The store is busy.");
    expect(featureIds()).toEqual(["F-0002", "F-0003", "F-0001"]);
    expect(ariaSort("title")).toBe("ascending");

    fake.trackerGetMatrix.mockImplementation(rowsAnswer(sortRows));
    (banner.querySelector("button") as HTMLButtonElement).click();
    await flush();
    expect(q('[data-testid="matrix-reload-error"]')).toBeNull();
  });

  it("keeps the same banner node while the same error stands", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    fake.trackerGetMatrix.mockResolvedValue(failure("The store is busy."));
    await screen.reload?.();
    const banner = get('[data-testid="matrix-reload-error"]');

    await screen.reload?.();

    expect(get('[data-testid="matrix-reload-error"]')).toBe(banner);
  });

  it("keeps the filter across a visit to a feature", async () => {
    const { fake, screen } = await mountMatrix();
    await choose("filter-kind", "bug");

    await visitAndReturn(async () => {
      await screen.reload?.();
    });

    expect(get<HTMLSelectElement>('[data-testid="filter-kind"]').value).toBe("bug");
    expect(fake.trackerGetMatrix.mock.calls.at(-1)?.[0]).toEqual({
      kind: "bug",
      workspace: DEFAULT_WORKSPACE.id,
    });
  });

  it("drops sorts on environments no longer in the settings when the settings reload", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    sortButton("env:uat").click();
    sortButton("title").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    expect(ariaSort("env:uat")).toBe("ascending");
    fake.trackerListEnvironments.mockResolvedValue(
      ok([
        { name: "dev", order: 0 },
        { name: "master", order: 1 },
      ]),
    );

    await screen.reload?.();
    await flush();

    expect(q('th[data-column="env:uat"]')).toBeNull();
    // Title was second; it is the only sort now.
    expect(ariaSort("title")).toBe("ascending");
    expect(featureIds()).toEqual(["F-0002", "F-0003", "F-0001"]);
  });

  it("drops a sort on an environment removed while the feature screen was open", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    sortButton("env:uat").click();
    sortButton("title").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));

    await visitAndReturn(async () => {
      fake.trackerListEnvironments.mockResolvedValue(
        ok([
          { name: "dev", order: 0 },
          { name: "master", order: 1 },
        ]),
      );
      await screen.reload?.();
    });

    expect(q('th[data-column="env:uat"]')).toBeNull();
    expect(ariaSort("title")).toBe("ascending");
  });

  it("keeps an environment sort while the environments could not be read", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    sortButton("env:uat").click();
    fake.trackerListEnvironments.mockResolvedValue(failure("Environments are unreadable."));

    await screen.reload?.();
    await flush();

    expect(ariaSort("env:uat")).toBe("ascending");
    expect(rootText()).toContain(M.settingsFailed);
  });

  it("drops repos no longer in the settings from the filter when the settings reload", async () => {
    const { fake, screen } = await mountMatrix();
    await tick("filter-repo-repo-portal", true);
    await tick("filter-repo-repo-backend", true);
    fake.trackerListRepositories.mockResolvedValue(ok([BACKEND]));

    await screen.reload?.();
    await flush();

    expect(q('[data-testid="filter-repo-repo-portal"]')).toBeNull();
    expect(get<HTMLInputElement>('[data-testid="filter-repo-repo-backend"]').checked).toBe(true);
    expect(fake.trackerGetMatrix.mock.calls.at(-1)?.[0]).toEqual({
      repo: "acme/backend",
      workspace: DEFAULT_WORKSPACE.id,
    });
  });

  it("leaves an unchanged row's nodes alone on a reload and rebuilds a changed one", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    const kept = get('tr[data-feature-id="F-0001"]');
    const changed = get('tr[data-feature-id="F-0002"]');
    const link = get<HTMLAnchorElement>(
      'tr[data-feature-id="F-0001"] [data-testid="feature-title"]',
    );
    link.focus();
    fake.trackerGetMatrix.mockImplementation(
      rowsAnswer([
        sortRows[0] as Tracker.MatrixRow,
        statusRow({ id: "F-0002", title: "alpha" }, [environmentCell("dev", "in")]),
        sortRows[2] as Tracker.MatrixRow,
      ]),
    );

    await screen.reload?.();
    await flush();

    expect(get('tr[data-feature-id="F-0001"]')).toBe(kept);
    expect(get('tr[data-feature-id="F-0002"]')).not.toBe(changed);
    expect(document.activeElement).toBe(link);
  });

  it("puts focus back on the same control when the environment columns change", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    get<HTMLAnchorElement>('tr[data-feature-id="F-0002"] [data-testid="feature-title"]').focus();
    fake.trackerListEnvironments.mockResolvedValue(ok([{ name: "dev", order: 0 }]));

    await screen.reload?.();
    await flush();

    expect(all('th[data-column^="env:"]')).toHaveLength(1);
    const focused = document.activeElement as HTMLElement;
    expect(focused.dataset.testid).toBe("feature-title");
    expect(focused.isConnected).toBe(true);
    expect(focused.closest("tr")?.dataset.featureId).toBe("F-0002");
  });

  it("keeps focus on a sort button when the environment columns change", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    sortButton("title").focus();
    fake.trackerListEnvironments.mockResolvedValue(ok([{ name: "dev", order: 0 }]));

    await screen.reload?.();
    await flush();

    expect(document.activeElement).toBe(sortButton("title"));
  });

  it("does not stringify the rows again when nothing they show changed", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    // The same rows reloaded: new objects, keyed once each.
    fake.trackerGetMatrix.mockImplementation(rowsAnswer(sortRows));
    await screen.reload?.();
    await flush();
    const stringify = vi.spyOn(JSON, "stringify");

    // Typing redraws the bar; the rows shown are the same objects.
    type("x");
    await flush();

    const rowCalls = stringify.mock.calls.filter(
      ([value]) => typeof value === "object" && value !== null && "feature" in value,
    );
    expect(rowCalls).toHaveLength(0);
  });

  it("redraws a row when a repo's name changes, though the row did not", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: rowsAnswer(sortRows) });
    const before = get('tr[data-feature-id="F-0001"]');
    fake.trackerListRepositories.mockResolvedValue(ok([{ ...BACKEND, label: "api" }, PORTAL]));

    await screen.reload?.();
    await flush();

    expect(get('tr[data-feature-id="F-0001"]')).not.toBe(before);
    expect(get('tr[data-feature-id="F-0001"] [data-testid="repo-chip"]').title).toBe(
      "\u2068acme/backend\u2069 (\u2068api\u2069)",
    );
  });
});

describe("releasing the status cells", () => {
  /** The document keydown listeners the cells hold (their tooltip's Escape). */
  function trackKeydown() {
    const live = new Set<unknown>();
    const add = document.addEventListener.bind(document);
    const remove = document.removeEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "keydown") live.add(listener);
      add(type, listener, options);
    });
    vi.spyOn(document, "removeEventListener").mockImplementation((type, listener, options) => {
      if (type === "keydown") live.delete(listener);
      remove(type, listener, options);
    });
    return live;
  }

  const row = (id: string, status: Tracker.EnvironmentStatus) =>
    statusRow({ id }, [environmentCell("dev", status)]);

  it("disposes the cells of rows that go or change, and of closed sub-rows", async () => {
    const live = trackKeydown();
    const { fake, screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([row("F-0001", "in"), row("F-0002", "missing")]),
    });
    expect(live.size).toBe(2);

    expandButton("F-0001")?.click();
    expect(live.size).toBe(3);
    expandButton("F-0001")?.click();
    expect(live.size).toBe(2);

    fake.trackerGetMatrix.mockImplementation(rowsAnswer([row("F-0001", "pr-open")]));
    await screen.reload?.();
    await flush();
    expect(live.size).toBe(1);
  });

  it("disposes every cell when the screen is dropped", async () => {
    const live = trackKeydown();
    const { screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([row("F-0001", "in"), row("F-0002", "missing")]),
    });
    expect(live.size).toBe(2);

    screen.dispose?.();
    mounted = undefined;

    expect(live.size).toBe(0);
  });

  it("disposes the old table's cells when the environment columns change", async () => {
    const live = trackKeydown();
    const { fake, screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([row("F-0001", "in")]),
    });
    expect(live.size).toBe(1);
    fake.trackerListEnvironments.mockResolvedValue(ok([{ name: "dev", order: 0 }]));

    await screen.reload?.();
    await flush();

    expect(all('th[data-column^="env:"]')).toHaveLength(1);
    expect(live.size).toBe(1);
  });
});

describe("the search debounce", () => {
  it("sends nothing before typing has paused 250 ms, then exactly one request", async () => {
    const { fake } = await mountMatrix();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const callsBefore = fake.trackerGetMatrix.mock.calls.length;

    type("lo");
    vi.advanceTimersByTime(200);
    type("login");
    vi.advanceTimersByTime(249);
    await flush();
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore);

    vi.advanceTimersByTime(1);
    await flush();
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore + 1);
    expect(fake.trackerGetMatrix.mock.calls.at(-1)?.[0]).toEqual({
      text: "login",
      workspace: DEFAULT_WORKSPACE.id,
    });

    vi.advanceTimersByTime(1000);
    await flush();
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore + 1);
  });

  it("sends no second request for text a filter change already sent", async () => {
    const { fake } = await mountMatrix();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const callsBefore = fake.trackerGetMatrix.mock.calls.length;

    type("login");
    await choose("filter-kind", "bug");
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore + 1);
    expect(lastRequest(fake)).toEqual({ kind: "bug", text: "login" });

    vi.advanceTimersByTime(1000);
    await flush();
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore + 1);
  });

  it("sends no search after Clear filters already loaded without it", async () => {
    const { fake } = await mountMatrix();
    await choose("filter-kind", "bug");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    type("login");
    get<HTMLButtonElement>('[data-testid="clear-filters"]').click();
    await flush();
    const calls = fake.trackerGetMatrix.mock.calls.length;
    expect(lastRequest(fake)).toEqual({});

    vi.advanceTimersByTime(1000);
    await flush();
    expect(fake.trackerGetMatrix.mock.calls.length).toBe(calls);
  });

  it("sends nothing after the screen is dropped", async () => {
    const { fake, screen } = await mountMatrix();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const callsBefore = fake.trackerGetMatrix.mock.calls.length;

    type("login");
    screen.dispose?.();
    mounted = undefined;
    vi.advanceTimersByTime(300);
    await flush();

    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore);
  });
});

describe("the attention filter before the attention list is usable", () => {
  const rows = [matrixRow({ id: "F-0001" }), matrixRow({ id: "F-0002" })];

  it("is disabled and ignored while the attention list loads", async () => {
    const pending = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    await mountMatrix({
      trackerGetMatrix: rowsAnswer(rows),
      trackerListNeedsAttention: () => pending.promise,
    });
    const box = get<HTMLInputElement>('[data-testid="filter-attention"]');
    expect(box.disabled).toBe(true);
    const hint = get(`#${box.getAttribute("aria-describedby")}`);
    expect(hint.textContent).toBe(M.attentionUnavailable);

    await tick("filter-attention", true);

    expect(featureIds()).toEqual(["F-0001", "F-0002"]);
  });

  it("is disabled and ignored when the attention list failed, even after an earlier load", async () => {
    const { fake, screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer(rows),
      trackerListNeedsAttention: async () =>
        ok([{ ...attentionItem("Partly in uat"), featureId: "F-0002" }]),
    });
    const box = get<HTMLInputElement>('[data-testid="filter-attention"]');
    expect(box.hasAttribute("aria-describedby")).toBe(false);
    await tick("filter-attention", true);
    expect(featureIds()).toEqual(["F-0002"]);
    fake.trackerListNeedsAttention.mockResolvedValue(failure("Attention is unreadable."));

    await screen.reload?.();
    await flush();

    expect(box.disabled).toBe(true);
    expect(featureIds()).toEqual(["F-0001", "F-0002"]);
  });
});

describe("the workspace scope of each answer", () => {
  /** The view's first settings read failed; the next one finds the open workspace. */
  async function mountUnscoped(over: Partial<FakeApi> = {}) {
    const mountedNow = await mountMatrix({
      ...over,
      trackerGetSettings: async () => failure("Settings are unreadable."),
    });
    mountedNow.fake.trackerGetSettings.mockImplementation(async () =>
      ok({ openWorkspaceId: null } as Tracker.AppSettings),
    );
    return mountedNow;
  }

  it("drops an unscoped load's snapshot, rows and attention once a workspace is open", async () => {
    const unscoped = deferred<Result<Tracker.MatrixRow[]>>();
    const scoped = deferred<Result<Tracker.MatrixRow[]>>();
    const unscopedSnapshot = deferred<Result<Tracker.MatrixSnapshot | null>>();
    const unscopedAttention = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    const fake = fakeApi();
    fake.trackerGetMatrix.mockReturnValueOnce(unscoped.promise).mockReturnValueOnce(scoped.promise);
    fake.trackerGetMatrixSnapshot
      .mockReturnValueOnce(unscopedSnapshot.promise)
      .mockResolvedValueOnce(ok(null));
    fake.trackerListNeedsAttention.mockReturnValueOnce(unscopedAttention.promise);
    const { screen } = await mountUnscoped(fake);
    expect(fake.trackerGetMatrix).toHaveBeenLastCalledWith();

    // The view reads again and finds the workspace while the unscoped loads still run.
    const again = screen.reload?.();
    await flush();
    expect(fake.trackerGetMatrix).toHaveBeenLastCalledWith({ workspace: DEFAULT_WORKSPACE.id });
    unscopedSnapshot.resolve(
      ok({ rows: [matrixRow({ id: "F-UNSCOPED" })], asOf: "2026-11-03T18:00:00.000Z" }),
    );
    unscoped.resolve(ok([matrixRow({ id: "F-UNSCOPED" })]));
    unscopedAttention.resolve(ok([{ ...attentionItem("x"), featureId: "F-UNSCOPED" }]));
    await flush();
    expect(featureIds()).toEqual([]);
    expect(statusLine().textContent).toBe("");

    scoped.resolve(ok([matrixRow({ id: "F-SCOPED" })]));
    await again;
    await flush();
    expect(featureIds()).toEqual(["F-SCOPED"]);
  });

  it("drops a filter change's unscoped answers made before the settings arrived", async () => {
    const unscoped = deferred<Result<Tracker.MatrixRow[]>>();
    const unscopedSnapshot = deferred<Result<Tracker.MatrixSnapshot | null>>();
    const scoped = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake, screen } = await mountUnscoped({
      trackerGetMatrix: async () => failure("Status broke."),
    });
    fake.trackerGetMatrix.mockReturnValueOnce(unscoped.promise).mockReturnValueOnce(scoped.promise);
    fake.trackerGetMatrixSnapshot
      .mockReturnValueOnce(unscopedSnapshot.promise)
      .mockResolvedValueOnce(ok(null));

    await choose("filter-kind", "bug");
    expect(fake.trackerGetMatrix).toHaveBeenLastCalledWith({ kind: "bug" });
    const again = screen.reload?.();
    await flush();
    expect(fake.trackerGetMatrix).toHaveBeenLastCalledWith({
      kind: "bug",
      workspace: DEFAULT_WORKSPACE.id,
    });

    unscopedSnapshot.resolve(
      ok({ rows: [matrixRow({ id: "F-UNSCOPED", kind: "bug" })], asOf: "2026-11-03T18:00:00Z" }),
    );
    unscoped.resolve(ok([matrixRow({ id: "F-UNSCOPED", kind: "bug" })]));
    await flush();
    expect(featureIds()).toEqual([]);

    scoped.resolve(ok([matrixRow({ id: "F-SCOPED", kind: "bug" })]));
    await again;
    await flush();
    expect(featureIds()).toEqual(["F-SCOPED"]);
  });
});

// PT stores/matrix/matrix-store.test.ts: the store is the screen's own state here.
describe("the matrix loads", () => {
  it("sends a plain filter on Try again, never a live object IPC cannot clone", async () => {
    const { fake } = await mountMatrix({ trackerGetMatrix: async () => failure("unavailable") });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    type("login");
    vi.advanceTimersByTime(250);
    vi.useRealTimers();
    await flush();

    get<HTMLButtonElement>('[role="alert"] button').click();
    await flush();

    const sent = fake.trackerGetMatrix.mock.calls.at(-1)?.[0];
    expect(sent).toEqual({ text: "login", workspace: DEFAULT_WORKSPACE.id });
    expect(() => structuredClone(sent)).not.toThrow();
  });

  it("reloads with the filter asked for last, even before that load answered", async () => {
    const filtered = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake, screen } = await mountMatrix();
    fake.trackerGetMatrix
      .mockReturnValueOnce(filtered.promise)
      .mockResolvedValueOnce(ok([matrixRow({ id: "F-BUG-2" })]));

    await choose("filter-kind", "bug");
    const refresh = screen.reload?.();
    filtered.resolve(ok([matrixRow({ id: "F-BUG-1" })]));
    await refresh;
    await flush();

    expect(fake.trackerGetMatrix.mock.calls.at(-1)?.[0]).toEqual({
      kind: "bug",
      workspace: DEFAULT_WORKSPACE.id,
    });
    expect(featureIds()).toEqual(["F-BUG-2"]);
  });

  it("loads again on a reload after a failed load", async () => {
    const { fake, screen } = await mountMatrix({ trackerGetMatrix: async () => failure("down") });
    const callsBefore = fake.trackerGetMatrix.mock.calls.length;

    await screen.reload?.();

    expect(fake.trackerGetMatrix.mock.calls.length).toBe(callsBefore + 1);
  });

  it("titles an error by its kind and keeps the rows it had", async () => {
    const { fake, screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-0001" })]),
    });
    fake.trackerGetMatrix.mockResolvedValueOnce(failure("Unknown status.", "validation"));

    await screen.reload?.();

    const banner = get('[data-testid="matrix-reload-error"]');
    expect(banner.textContent).toContain("Unknown status.");
    expect(featureIds()).toEqual(["F-0001"]);
  });

  it("keeps the answer of the latest call when an older one comes back last", async () => {
    const first = deferred<Result<Tracker.MatrixRow[]>>();
    const second = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake } = await mountMatrix();
    fake.trackerGetMatrix.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await choose("filter-kind", "bug");
    await choose("filter-kind", "hotfix");
    second.resolve(ok([matrixRow({ id: "F-NEW" })]));
    await flush();
    first.resolve(ok([matrixRow({ id: "F-OLD" })]));
    await flush();

    expect(featureIds()).toEqual(["F-NEW"]);
    expect(statusLine().textContent).toBe("");
  });

  it("ignores answers that land after the screen is dropped", async () => {
    const pending = deferred<Result<Tracker.MatrixRow[]>>();
    const { screen } = await mountMatrix({ trackerGetMatrix: () => pending.promise });
    const element = screen.element;

    screen.dispose?.();
    mounted = undefined;
    pending.resolve(ok([matrixRow({ id: "F-0001" })]));
    await flush();

    expect(element.querySelector('tr[data-testid="feature-row"]')).toBeNull();
  });
});

describe("the stored snapshot on a first load", () => {
  const asOf = "2026-11-03T18:00:00.000Z";

  it("drops a snapshot that answers after the current rows, and asks for none on a reload", async () => {
    const stored = deferred<Result<Tracker.MatrixSnapshot | null>>();
    const { fake, screen } = await mountMatrix({
      trackerGetMatrix: rowsAnswer([matrixRow({ id: "F-CURRENT" })]),
      trackerGetMatrixSnapshot: () => stored.promise,
    });

    stored.resolve(ok({ rows: [matrixRow({ id: "F-STORED" })], asOf }));
    await flush();
    await screen.reload?.();
    await flush();

    expect(featureIds()).toEqual(["F-CURRENT"]);
    expect(statusLine().textContent).toBe("");
    expect(fake.trackerGetMatrixSnapshot).toHaveBeenCalledTimes(1);
  });

  it("clears the snapshot rows when another filter loads before any current load landed", async () => {
    const first = deferred<Result<Tracker.MatrixRow[]>>();
    const second = deferred<Result<Tracker.MatrixRow[]>>();
    const otherSnapshot = deferred<Result<Tracker.MatrixSnapshot | null>>();
    const fake = fakeApi({
      trackerGetMatrixSnapshot: async () => ok({ rows: [matrixRow({ id: "F-STORED" })], asOf }),
    });
    fake.trackerGetMatrix.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { fake: used } = await mountMatrix(fake);
    expect(featureIds()).toEqual(["F-STORED"]);
    used.trackerGetMatrixSnapshot.mockReturnValueOnce(otherSnapshot.promise);

    await choose("filter-kind", "hotfix");

    expect(featureIds()).toEqual([]);
    expect(statusLine().textContent).toBe("");
    expect(used.trackerGetMatrixSnapshot).toHaveBeenLastCalledWith({
      kind: "hotfix",
      workspace: DEFAULT_WORKSPACE.id,
    });
    otherSnapshot.resolve(ok(null));
    second.resolve(ok([matrixRow({ id: "F-HOTFIX" })]));
    first.resolve(ok([matrixRow({ id: "F-BUG" })]));
    await flush();
    expect(featureIds()).toEqual(["F-HOTFIX"]);
  });

  it("clears the snapshot rows on a filter change after the first load failed", async () => {
    const first = deferred<Result<Tracker.MatrixRow[]>>();
    const second = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake } = await mountMatrix({
      trackerGetMatrix: () => first.promise,
      trackerGetMatrixSnapshot: async () => ok({ rows: [matrixRow({ id: "F-STORED" })], asOf }),
    });
    expect(featureIds()).toEqual(["F-STORED"]);
    first.resolve(failure("status broke"));
    await flush();
    expect(featureIds()).toEqual(["F-STORED"]);
    fake.trackerGetMatrix.mockReturnValueOnce(second.promise);
    fake.trackerGetMatrixSnapshot.mockResolvedValueOnce(ok(null));

    await choose("filter-kind", "hotfix");

    expect(featureIds()).toEqual([]);
    second.resolve(ok([]));
    await flush();
    expect(featureIds()).toEqual([]);
    expect(q('[role="alert"]')).toBeNull();
  });

  it("keeps the snapshot rows when the same filter loads again", async () => {
    const pending = deferred<Result<Tracker.MatrixRow[]>>();
    const { screen } = await mountMatrix({
      trackerGetMatrix: () => pending.promise,
      trackerGetMatrixSnapshot: async () => ok({ rows: [matrixRow({ id: "F-STORED" })], asOf }),
    });
    expect(featureIds()).toEqual(["F-STORED"]);

    const again = screen.reload?.();
    await flush();

    expect(featureIds()).toEqual(["F-STORED"]);
    pending.resolve(ok([]));
    await again;
  });

  it("ignores a missing or failed snapshot", async () => {
    const current = deferred<Result<Tracker.MatrixRow[]>>();
    const { fake } = await mountMatrix({
      trackerGetMatrix: () => current.promise,
      trackerGetMatrixSnapshot: async () => failure("unreadable"),
    });

    expect(fake.trackerGetMatrixSnapshot).toHaveBeenCalled();
    expect(featureIds()).toEqual([]);
    expect(q('[role="alert"]')).toBeNull();
    expect(q('[data-testid="matrix-loading"]')).not.toBeNull();
    current.resolve(ok([]));
    await flush();
    expect(statusLine().textContent).toBe("");
  });
});

describe("the matrix in Arabic", () => {
  it("draws its words in Arabic", async () => {
    await mountMatrix({ trackerGetMatrix: rowsAnswer([matrixRow()]) }, "ar");
    const A = MESSAGES.trackerMatrixUi("ar");

    expect(get("h1").textContent).toBe(A.title);
    expect(sortButton("title").textContent).toContain(A.columnTitle);
    expect(get('[data-testid="kind"]').textContent).toContain("ميزة");
    expect(get('[role="search"]').getAttribute("aria-label")).toBe(A.filterLabel);
  });
});
