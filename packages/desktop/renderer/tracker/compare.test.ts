// @vitest-environment jsdom
//
// The Compare screen (P3 T5; catalog §4.8). Every case of PT views/compare/compare-view.test.ts,
// against the createElement screen. PT kept the picks and filters in the address; here they are
// the route's query (the view keeps the mounted screen off screen while the user is elsewhere):
// PT's "link" is the route the screen is made with, PT's router.replace is
// context.replaceRoute, PT's "reload the address" is leaving the screen and coming back, PT's
// refresh and local correction are the view's reload(). PT's store lives in the screen, so its
// cases drive the screen.
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { emptyActionHub } from "./__fixtures__/action-fixtures.js";
import { comparisonEntry, environmentComparison } from "./__fixtures__/compare-cleanup.js";
import { repository } from "./__fixtures__/fake-tracker.js";
import { type CompareApi, createCompareScreen, SEARCH_DEBOUNCE_MS } from "./compare.js";
import type { CompareQuery } from "./lib/compare/compare-display.js";
import type { ScreenContext, TrackerScreen, TrackerSettingsSnapshot } from "./screens.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (message: string, extra: Partial<Tracker.TrackerError> = {}): Result<never> => ({
  ok: false,
  error: { kind: "other", message, ...extra },
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const C = MESSAGES.trackerCompareUi("en");
const iso = (text: string): string => `⁨${text}⁩`;

const DEFAULT_WORKSPACE: Tracker.Workspace = { id: "workspace-default", name: "Default" };
const OTHER_WORKSPACE: Tracker.Workspace = { id: "workspace-other", name: "Other" };
const ENVIRONMENTS: Tracker.Environment[] = [
  { name: "dev", order: 0 },
  { name: "uat", order: 1 },
  { name: "master", order: 2 },
];
// Every comparison names the open workspace, the default one here.
const IN_DEFAULT = { workspace: DEFAULT_WORKSPACE.id };

type SettingsApi = Pick<
  TrackerViewApi,
  | "trackerGetSettings"
  | "trackerListWorkspaces"
  | "trackerListRepositories"
  | "trackerListEnvironments"
>;
type FakeApi = CompareApi & SettingsApi;

function fakeApi(over: Partial<FakeApi> = {}) {
  return {
    trackerGetSettings: vi.fn<FakeApi["trackerGetSettings"]>(
      over.trackerGetSettings ?? (async () => ok({ openWorkspaceId: null } as Tracker.AppSettings)),
    ),
    trackerListWorkspaces: vi.fn<FakeApi["trackerListWorkspaces"]>(
      over.trackerListWorkspaces ?? (async () => ok([DEFAULT_WORKSPACE])),
    ),
    trackerListRepositories: vi.fn<FakeApi["trackerListRepositories"]>(
      over.trackerListRepositories ?? (async () => ok([])),
    ),
    trackerListEnvironments: vi.fn<FakeApi["trackerListEnvironments"]>(
      over.trackerListEnvironments ?? (async () => ok(structuredClone(ENVIRONMENTS))),
    ),
    trackerCompareEnvironments: vi.fn<FakeApi["trackerCompareEnvironments"]>(
      over.trackerCompareEnvironments ??
        (async (environmentA, environmentB) =>
          ok(environmentComparison(environmentA, environmentB))),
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

async function mountCompare(
  over: Partial<FakeApi> = {},
  initial: Partial<CompareQuery> = {},
  language: "ar" | "en" = "en",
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
  // PT's address query on arrival: the route's.
  raw = createCompareScreen(context, { screen: "compare", query: initial });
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
  (byTestId(testid, root).textContent ?? "").trim();

const picker = (side: "a" | "b") => byTestId<HTMLSelectElement>(`compare-${side}`);
const optionStates = (side: "a" | "b") =>
  [...picker(side).options].map((option) => `${option.text}${option.disabled ? " x" : ""}`);
const section = (name: string) => byTestId(`compare-section-${name}`);

async function choose(testid: string, value: string): Promise<void> {
  const select = byTestId<HTMLSelectElement>(testid);
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
}
async function click(testid: string, root: ParentNode = document): Promise<void> {
  byTestId(testid, root).click();
  await flush();
}
function type(value: string): void {
  const input = byTestId<HTMLInputElement>("compare-text");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** PT's "visit elsewhere": the view takes the screen out of the pane and puts it back. */
async function visitAndReturn(screen: TrackerScreen, between?: () => Promise<void>) {
  screen.element.remove();
  await between?.();
  document.body.append(screen.element);
  await screen.reload?.();
  await flush();
}

const answer = (comparison: Tracker.EnvironmentComparison) => async () =>
  ok(structuredClone(comparison));

afterEach(() => {
  mounted?.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the environment pickers", () => {
  it("compare the last promotion step by default", async () => {
    const { fake } = await mountCompare();

    expect(picker("a").value).toBe("uat");
    expect(picker("b").value).toBe("master");
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledExactlyOnceWith(
      "uat",
      "master",
      IN_DEFAULT,
    );
    expect(text("compare-hint")).toMatch(/^What reaches master if uat is promoted/u);
  });

  it("label both pickers", async () => {
    await mountCompare();

    expect(get(`label[for="${picker("a").id}"]`).textContent).toContain("Environment A");
    expect(get(`label[for="${picker("b").id}"]`).textContent).toContain("Environment B");
    expect(byTestId("compare-swap").getAttribute("aria-label")).toBe("Swap the environments");
    expect(byTestId("compare-swap").title).toBe("Swap the environments");
  });

  it("swap the two picks", async () => {
    const { fake } = await mountCompare();

    await click("compare-swap");

    expect(picker("a").value).toBe("master");
    expect(picker("b").value).toBe("uat");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("master", "uat", IN_DEFAULT);
  });

  it("can't pick the same environment on both sides", async () => {
    await mountCompare();

    expect(optionStates("a")).toEqual(["dev", "uat", "master x"]);
    expect(optionStates("b")).toEqual(["dev", "uat x", "master"]);
  });

  it("refuse two equal picks from a link, without asking the service", async () => {
    const { fake } = await mountCompare({}, { a: "uat", b: "uat" });

    const same = byTestId("compare-same");
    expect(same.textContent).toBe("Pick two different environments.");
    expect(same.getAttribute("role")).toBe("alert");
    expect(fake.trackerCompareEnvironments).not.toHaveBeenCalled();
  });

  it("keep the picks while the user is elsewhere, and read again on return", async () => {
    const { fake, screen } = await mountCompare();

    await choose("compare-a", "dev");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "master", IN_DEFAULT);
    await choose("compare-kind", "hotfix");

    await visitAndReturn(screen);

    expect(picker("a").value).toBe("dev");
    expect(picker("b").value).toBe("master");
    expect(byTestId<HTMLSelectElement>("compare-kind").value).toBe("hotfix");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "master", {
      kind: "hotfix",
      ...IN_DEFAULT,
    });
  });

  it("write every pick and filter back to the route, as PT's router.replace", async () => {
    const { context } = await mountCompare();
    expect(context.replaceRoute).not.toHaveBeenCalled();

    await choose("compare-a", "dev");
    expect(context.replaceRoute).toHaveBeenLastCalledWith({
      screen: "compare",
      query: { a: "dev", b: "master" },
    });
    await choose("compare-kind", "hotfix");
    expect(context.replaceRoute).toHaveBeenLastCalledWith({
      screen: "compare",
      query: { a: "dev", b: "master", kind: "hotfix" },
    });
    await click("compare-swap");
    expect(context.replaceRoute).toHaveBeenLastCalledWith({
      screen: "compare",
      query: { a: "master", b: "dev", kind: "hotfix" },
    });

    vi.useFakeTimers();
    type("login");
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 50);
    vi.useRealTimers();
    await flush();
    expect(context.replaceRoute).toHaveBeenLastCalledWith({
      screen: "compare",
      query: { a: "master", b: "dev", kind: "hotfix", text: "login" },
    });
  });

  it("take a new route's query on a kept screen, and keep their own for a plain visit", async () => {
    const { fake, screen } = await mountCompare();
    await choose("compare-kind", "bug");

    screen.show?.({ screen: "compare" });
    await flush();
    expect(byTestId<HTMLSelectElement>("compare-kind").value).toBe("bug");

    screen.show?.({ screen: "compare", query: { a: "dev", b: "uat", text: "cart" } });
    await flush();

    expect(picker("a").value).toBe("dev");
    expect(picker("b").value).toBe("uat");
    expect(byTestId<HTMLSelectElement>("compare-kind").value).toBe("");
    expect(byTestId<HTMLInputElement>("compare-text").value).toBe("cart");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "uat", {
      text: "cart",
      ...IN_DEFAULT,
    });
  });

  it("keep the query when the open workspace changes, as PT's address did", async () => {
    const { fake, screen } = await mountCompare({
      trackerListWorkspaces: async () => ok([DEFAULT_WORKSPACE, OTHER_WORKSPACE]),
    });
    await choose("compare-a", "dev");
    await choose("compare-kind", "hotfix");
    fake.trackerGetSettings.mockResolvedValue(
      ok({ openWorkspaceId: OTHER_WORKSPACE.id } as Tracker.AppSettings),
    );

    await screen.reload?.();
    await flush();

    expect(picker("a").value).toBe("dev");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "master", {
      kind: "hotfix",
      workspace: OTHER_WORKSPACE.id,
    });
  });

  it("start from a given query", async () => {
    const { fake } = await mountCompare({}, { a: "dev", b: "uat", kind: "hotfix" });

    expect(picker("a").value).toBe("dev");
    expect(picker("b").value).toBe("uat");
    expect(byTestId<HTMLSelectElement>("compare-kind").value).toBe("hotfix");
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledExactlyOnceWith("dev", "uat", {
      kind: "hotfix",
      ...IN_DEFAULT,
    });
  });

  it("show a plain empty state with fewer than two environments, pointing to Settings", async () => {
    const { fake } = await mountCompare({
      trackerListEnvironments: async () => ok([{ name: "master", order: 0 }]),
    });

    const empty = text("compare-too-few");
    expect(empty).toContain("Compare needs two environments");
    expect(empty).toContain("Add another environment under Settings → Tracker → Environments");
    expect(empty).not.toContain("CLI");
    expect(exists("compare-a")).toBe(false);
    expect(fake.trackerCompareEnvironments).not.toHaveBeenCalled();
  });

  it("open Settings → Tracker → Environments from the empty state", async () => {
    const { context } = await mountCompare({
      trackerListEnvironments: async () => ok([{ name: "master", order: 0 }]),
    });

    const open = byTestId<HTMLButtonElement>("compare-add-environment");
    expect(open.textContent).toBe(C.openEnvironments);
    open.click();

    expect(context.openSettings).toHaveBeenCalledExactlyOnceWith("environments");
  });

  it("show the same empty state with no environments at all", async () => {
    const { fake } = await mountCompare({ trackerListEnvironments: async () => ok([]) });

    expect(text("compare-too-few")).toContain("Compare needs two environments");
    expect(exists("compare-a")).toBe(false);
    expect(exists("compare-loading")).toBe(false);
    expect(fake.trackerCompareEnvironments).not.toHaveBeenCalled();
  });

  it("default A to the environment just before B in a link", async () => {
    const { fake } = await mountCompare({}, { b: "uat" });

    expect(picker("a").value).toBe("dev");
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledExactlyOnceWith(
      "dev",
      "uat",
      IN_DEFAULT,
    );
  });

  it("keep a pick whose environment left the settings, shown as gone", async () => {
    const { fake, screen } = await mountCompare();
    await choose("compare-a", "dev");
    fake.trackerListEnvironments.mockResolvedValue(
      ok([
        { name: "uat", order: 0 },
        { name: "master", order: 1 },
      ]),
    );

    await screen.reload?.();
    await flush();

    expect(picker("a").value).toBe("dev");
    expect(optionStates("a")[0]).toBe("dev (gone) x");
  });
});

describe("the filters", () => {
  it("pass a kind filter to the service, for hotfixes missing from dev", async () => {
    const { fake } = await mountCompare({}, { a: "master", b: "dev" });

    await choose("compare-kind", "hotfix");

    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("master", "dev", {
      kind: "hotfix",
      ...IN_DEFAULT,
    });
  });

  it("offer the kinds and the open workspace's repos, labelled", async () => {
    await mountCompare({
      trackerListRepositories: async () =>
        ok([
          repository({ label: "Backend API" }),
          repository({ id: "repo-other", workspaceId: OTHER_WORKSPACE.id, name: "other" }),
        ]),
    });

    const kinds = [...byTestId<HTMLSelectElement>("compare-kind").options].map((o) => o.text);
    expect(kinds).toEqual(["Any kind", "Feature", "Bug", "Hotfix"]);
    const repos = [...byTestId<HTMLSelectElement>("compare-repo").options].map((o) => [
      o.value,
      o.text,
    ]);
    expect(repos).toEqual([
      ["", "Any repo"],
      ["acme/backend", "Backend API"],
    ]);
  });

  it("pass a repo as owner/name", async () => {
    const { fake } = await mountCompare({
      trackerListRepositories: async () => ok([repository()]),
    });

    await choose("compare-repo", "acme/backend");

    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("uat", "master", {
      repo: "acme/backend",
      ...IN_DEFAULT,
    });
  });

  it("pass the search once typing pauses", async () => {
    const { fake } = await mountCompare();
    vi.useFakeTimers();

    type("login");
    await flush();
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 50);
    vi.useRealTimers();
    await flush();

    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("uat", "master", {
      text: "login",
      ...IN_DEFAULT,
    });
  });

  it("has a search box without PT's icon, placeholder as PT's", async () => {
    await mountCompare();

    const input = byTestId<HTMLInputElement>("compare-text");
    expect(input.type).toBe("search");
    expect(input.placeholder).toBe("ID, title or branch");
    expect(get(`label[for="${input.id}"]`).textContent).toContain("Search");
  });

  it("never pulls the user back after they leave mid-typing, and keeps what they typed", async () => {
    const { fake, screen, context } = await mountCompare();
    vi.useFakeTimers();

    type("login");
    screen.element.remove();
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 50);
    vi.useRealTimers();
    await flush();

    expect(context.navigate).not.toHaveBeenCalled();
    expect(context.openFeature).not.toHaveBeenCalled();
    document.body.append(screen.element);
    await screen.reload?.();
    await flush();
    expect(byTestId<HTMLInputElement>("compare-text").value).toBe("login");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("uat", "master", {
      text: "login",
      ...IN_DEFAULT,
    });
  });

  it("offers all repos when the picked repo is no longer tracked", async () => {
    const { fake } = await mountCompare(
      {
        trackerCompareEnvironments: async (environmentA, environmentB, filter) =>
          filter?.repo === "acme/gone"
            ? failure("Repository not found: acme/gone", {
                kind: "not-found",
                entity: "repository",
                id: "acme/gone",
              })
            : ok(environmentComparison(environmentA, environmentB)),
      },
      { repo: "acme/gone" },
    );

    expect(text("compare-error")).toContain("The repo “acme/gone” is no longer tracked");
    expect(exists("compare-use-defaults")).toBe(false);
    // A missing repo has no Try again: the same request would fail the same way.
    expect(q('[data-testid="compare-error"] button')).toBeNull();

    await click("compare-all-repos");

    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("uat", "master", IN_DEFAULT);
    expect(byTestId<HTMLSelectElement>("compare-repo").value).toBe("");
    expect(exists("compare-error")).toBe(false);
    expect(exists("compare-sections")).toBe(true);
  });
});

describe("the comparison", () => {
  const comparison = environmentComparison("uat", "master", {
    inANotB: [
      comparisonEntry({ id: "F-0001", title: "Login page" }, "in", "missing"),
      comparisonEntry({ id: "F-0002", title: "Cart", kind: "bug" }, "in", "pr-open"),
    ],
    heldOrNotTargeted: [
      { ...comparisonEntry({ id: "F-0003", title: "Promo" }, "in", "held"), side: "b" },
    ],
    unknown: [
      { ...comparisonEntry({ id: "F-0004", title: "Search" }, "unknown", "in"), side: "a" },
    ],
  });

  it("shows the four sections named after the environments, with counts", async () => {
    await mountCompare({ trackerCompareEnvironments: answer(comparison) });

    const summary = ["inANotB", "inBNotA", "heldOrNotTargeted", "unknown"].map((name) => [
      text("compare-section-title", section(name)),
      text("compare-section-count", section(name)),
    ]);
    expect(summary).toEqual([
      ["In uat, not in master", "(2)"],
      ["In master, not in uat", "(0)"],
      ["Held or not targeted", "(1)"],
      ["Couldn’t tell", "(1)"],
    ]);
    expect(text("compare-section-empty", section("inBNotA"))).toBe(
      "Nothing in master is missing from uat.",
    );
    expect(q('[data-testid="compare-section-empty"]', section("inANotB"))).toBeNull();
    expect(section("inANotB").querySelectorAll("h2")).toHaveLength(1);
    // Each section is labelled by its heading.
    const heading = get("h2", section("inANotB"));
    expect(section("inANotB").getAttribute("aria-labelledby")).toBe(heading.id);
  });

  it("lines the columns up between sections, the side column only where it says something", async () => {
    await mountCompare({ trackerCompareEnvironments: answer(comparison) });

    for (const name of ["inANotB", "heldOrNotTargeted", "unknown"]) {
      expect(section(name).querySelectorAll("colgroup col")).toHaveLength(6);
    }
    const headers = (name: string) =>
      [...section(name).querySelectorAll("th")].map((th) => (th.textContent ?? "").trim());
    expect(headers("inANotB")).toEqual(["ID", "Kind", "Title", "uat", "master"]);
    expect(headers("heldOrNotTargeted")).toEqual([
      "ID",
      "Kind",
      "Title",
      "uat",
      "master",
      "Set aside on",
    ]);
    expect(headers("unknown").at(-1)).toBe("Unknown on");
  });

  it("shows each row with a feature link, kind, title and both status cells", async () => {
    const { context } = await mountCompare({ trackerCompareEnvironments: answer(comparison) });

    const cart = get('[data-feature-id="F-0002"]', section("inANotB"));
    expect(text("compare-row-kind", cart)).toBe("Bug");
    expect(text("compare-title", cart)).toBe("Cart");
    expect(byTestId("compare-title", cart).title).toBe("Cart");
    expect(get('[data-testid="compare-cell-a"] .tracker-cell', cart).dataset.status).toBe("in");
    expect(get('[data-testid="compare-cell-b"] .tracker-cell', cart).dataset.status).toBe(
      "pr-open",
    );
    expect(text("compare-side", section("heldOrNotTargeted"))).toBe("master");
    expect(text("compare-side", section("unknown"))).toBe("uat");
    expect(q('[data-testid="compare-side"]', section("inANotB"))).toBeNull();

    await click("compare-feature-link", cart);
    expect(context.openFeature).toHaveBeenCalledExactlyOnceWith("F-0002");
  });

  it("escapes text from git and GitHub", async () => {
    await mountCompare({
      trackerCompareEnvironments: answer(
        environmentComparison("uat", "master", {
          inANotB: [comparisonEntry({ title: "<img src=x onerror=alert(1)>" }, "in", "missing")],
        }),
      ),
    });

    expect(q('[data-testid="compare-title"] img')).toBeNull();
    expect(text("compare-title")).toBe("<img src=x onerror=alert(1)>");
  });

  it("shows loading until the first answer", async () => {
    const pending = deferred<Result<Tracker.EnvironmentComparison>>();
    await mountCompare({ trackerCompareEnvironments: () => pending.promise });

    expect(exists("compare-loading")).toBe(true);
    expect(text("compare-loading")).toContain("Loading the comparison");
    pending.resolve(ok(comparison));
    await flush();
    expect(exists("compare-loading")).toBe(false);
    expect(exists("compare-sections")).toBe(true);
  });

  it("shows an error, never an empty comparison, with a retry", async () => {
    const compareEnvironments = vi
      .fn<FakeApi["trackerCompareEnvironments"]>()
      .mockResolvedValueOnce(failure("The store is locked"))
      .mockResolvedValue(ok(structuredClone(comparison)));
    const { fake } = await mountCompare({ trackerCompareEnvironments: compareEnvironments });

    const error = byTestId("compare-error");
    expect(error.textContent).toContain("Could not compare the environments");
    expect(error.textContent).toContain("The store is locked");
    expect(exists("compare-sections")).toBe(false);

    get("button", error).click();
    await flush();
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledTimes(2);
    expect(exists("compare-error")).toBe(false);
    expect(exists("compare-sections")).toBe(true);
  });

  it("says plainly when an environment no longer exists, and offers the defaults", async () => {
    const { fake } = await mountCompare(
      {
        trackerCompareEnvironments: async (environmentA, environmentB) =>
          environmentA === "staging"
            ? failure("Environment not found: staging", {
                kind: "not-found",
                entity: "environment",
                id: "staging",
              })
            : ok(environmentComparison(environmentA, environmentB)),
      },
      { a: "staging", b: "master" },
    );

    expect(text("compare-error")).toContain("The environment “staging” no longer exists");
    expect(picker("a").value).toBe("staging");
    expect(optionStates("a")[0]).toBe("staging (gone) x");

    await click("compare-use-defaults");

    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("uat", "master", IN_DEFAULT);
    expect(picker("a").value).toBe("uat");
    expect(exists("compare-error")).toBe(false);
  });

  it("never lets an older answer overwrite a newer pick", async () => {
    const slow = deferred<Result<Tracker.EnvironmentComparison>>();
    await mountCompare({
      trackerCompareEnvironments: (environmentA, environmentB) =>
        environmentA === "uat"
          ? slow.promise
          : Promise.resolve(ok(environmentComparison(environmentA, environmentB))),
    });

    await choose("compare-a", "dev");
    slow.resolve(
      ok(
        environmentComparison("uat", "master", {
          inANotB: [comparisonEntry({ id: "F-0009" }, "in", "missing")],
        }),
      ),
    );
    await flush();

    expect(text("compare-section-title", section("inANotB"))).toBe("In dev, not in master");
    expect(q('[data-feature-id="F-0009"]')).toBeNull();
  });

  it("reloads the same pick on refresh", async () => {
    const { fake, screen } = await mountCompare({}, { a: "dev", b: "uat", kind: "bug" });
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledOnce();

    await screen.reload?.();
    await flush();

    expect(fake.trackerCompareEnvironments).toHaveBeenCalledTimes(2);
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "uat", {
      kind: "bug",
      ...IN_DEFAULT,
    });
  });

  it("keeps the last comparison under a banner when a reload fails", async () => {
    const { fake, screen } = await mountCompare({ trackerCompareEnvironments: answer(comparison) });
    fake.trackerCompareEnvironments.mockResolvedValue(failure("The store is locked"));

    await screen.reload?.();
    await flush();

    expect(exists("compare-reload-error")).toBe(true);
    expect(text("compare-reload-error")).toContain(
      "Could not reload the comparison; showing the last one loaded",
    );
    expect(q('[data-feature-id="F-0001"]')).not.toBeNull();
  });

  it("reloads after a local correction (a tracker:changed push)", async () => {
    const { fake, screen } = await mountCompare({}, { a: "dev", b: "uat" });
    expect(fake.trackerCompareEnvironments).toHaveBeenCalledOnce();

    await screen.reload?.();
    await flush();

    expect(fake.trackerCompareEnvironments).toHaveBeenCalledTimes(2);
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "uat", IN_DEFAULT);
  });

  it("hides the old comparison when a different pick fails", async () => {
    await mountCompare({
      trackerCompareEnvironments: async (environmentA) =>
        environmentA === "uat" ? ok(structuredClone(comparison)) : failure("The store is locked"),
    });
    expect(q('[data-feature-id="F-0001"]')).not.toBeNull();

    await choose("compare-a", "dev");

    expect(text("compare-error")).toContain("The store is locked");
    expect(exists("compare-sections")).toBe(false);
    expect(exists("compare-hint")).toBe(false);
    expect(exists("compare-reload-error")).toBe(false);
  });

  it("never shows an old pick’s error while a new pick loads", async () => {
    const held = deferred<Result<Tracker.EnvironmentComparison>>();
    await mountCompare({
      trackerCompareEnvironments: (environmentA) =>
        environmentA === "dev" ? held.promise : Promise.resolve(failure("The store is locked")),
    });
    expect(exists("compare-error")).toBe(true);

    await choose("compare-a", "dev");
    expect(exists("compare-error")).toBe(false);
    expect(exists("compare-loading")).toBe(true);

    held.resolve(ok(environmentComparison("dev", "master")));
    await flush();
    expect(exists("compare-loading")).toBe(false);
    expect(text("compare-section-title", section("inANotB"))).toBe("In dev, not in master");
  });

  it("drops a reload error banner, with no error card, while a new pick loads", async () => {
    const held = deferred<Result<Tracker.EnvironmentComparison>>();
    const { fake, screen } = await mountCompare({ trackerCompareEnvironments: answer(comparison) });
    fake.trackerCompareEnvironments
      .mockResolvedValueOnce(failure("The store is locked"))
      .mockReturnValueOnce(held.promise);
    await screen.reload?.();
    await flush();
    expect(exists("compare-reload-error")).toBe(true);

    await choose("compare-a", "dev");
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("dev", "master", IN_DEFAULT);
    expect(exists("compare-error")).toBe(false);
    expect(exists("compare-reload-error")).toBe(false);
    expect(text("compare-updating")).toBe("Updating…");
    expect(byTestId("compare-sections").getAttribute("aria-busy")).toBe("true");

    held.resolve(ok(environmentComparison("dev", "master")));
    await flush();
    expect(text("compare-updating")).toBe("");
    expect(byTestId("compare-sections").getAttribute("aria-busy")).toBe("false");
    expect(text("compare-section-title", section("inANotB"))).toBe("In dev, not in master");
  });
});

describe("the compare screen in Jarvis", () => {
  it("shows a failed settings read as an error, and retries through the view", async () => {
    const { context } = await mountCompare({
      trackerListWorkspaces: async () => failure("The store is locked"),
    });

    const error = byTestId("compare-settings-error");
    expect(error.textContent).toContain("Couldn't load the settings");
    get("button", error).click();
    await flush();
    expect(context.reloadSettings).toHaveBeenCalledOnce();
  });

  it("asks unscoped, with no trailing filter, before any settings read worked", async () => {
    const { fake } = await mountCompare(
      { trackerListWorkspaces: async () => failure("The store is locked") },
      { a: "uat", b: "master" },
    );

    expect(fake.trackerCompareEnvironments).toHaveBeenCalledExactlyOnceWith("uat", "master");
  });

  it("drops an answer asked for in a workspace that is no longer open", async () => {
    const held = deferred<Result<Tracker.EnvironmentComparison>>();
    const { fake, screen } = await mountCompare({
      trackerListWorkspaces: async () => ok([DEFAULT_WORKSPACE, OTHER_WORKSPACE]),
      trackerCompareEnvironments: () => held.promise,
    });
    fake.trackerGetSettings.mockResolvedValue(
      ok({ openWorkspaceId: OTHER_WORKSPACE.id } as Tracker.AppSettings),
    );
    fake.trackerCompareEnvironments.mockResolvedValue(ok(environmentComparison("uat", "master")));
    await screen.reload?.();
    await flush();
    expect(fake.trackerCompareEnvironments).toHaveBeenLastCalledWith("uat", "master", {
      workspace: OTHER_WORKSPACE.id,
    });

    held.resolve(ok(comparison()));
    await flush();

    expect(q('[data-feature-id="F-0042"]')).toBeNull();

    function comparison() {
      return environmentComparison("uat", "master", {
        inANotB: [comparisonEntry({ id: "F-0042" }, "in", "missing")],
      });
    }
  });

  it("leaves an unchanged row's nodes alone on a reload, focus kept", async () => {
    const lists = environmentComparison("uat", "master", {
      inANotB: [
        comparisonEntry({ id: "F-0001", title: "Login page" }, "in", "missing"),
        comparisonEntry({ id: "F-0002", title: "Cart" }, "in", "missing"),
      ],
    });
    const { fake, screen } = await mountCompare({ trackerCompareEnvironments: answer(lists) });
    const kept = get('tr[data-feature-id="F-0001"]');
    const changed = get('tr[data-feature-id="F-0002"]');
    const link = byTestId<HTMLAnchorElement>("compare-feature-link", kept);
    const title = byTestId("compare-section-title", section("inANotB"));
    link.focus();
    fake.trackerCompareEnvironments.mockImplementation(
      answer(
        environmentComparison("uat", "master", {
          inANotB: [
            comparisonEntry({ id: "F-0001", title: "Login page" }, "in", "missing"),
            comparisonEntry({ id: "F-0002", title: "Cart, renamed" }, "in", "missing"),
          ],
        }),
      ),
    );

    await screen.reload?.();
    await flush();

    expect(get('tr[data-feature-id="F-0001"]')).toBe(kept);
    expect(get('tr[data-feature-id="F-0002"]')).not.toBe(changed);
    expect(document.activeElement).toBe(link);
    expect(byTestId("compare-section-title", section("inANotB"))).toBe(title);
  });

  it("keeps the live Updating line and the hint the same nodes across loads", async () => {
    const { screen } = await mountCompare();
    const status = byTestId("compare-updating");
    expect(status.getAttribute("role")).toBe("status");

    await choose("compare-a", "dev");
    await screen.reload?.();
    await flush();

    expect(byTestId("compare-updating")).toBe(status);
  });

  it("reads in Arabic, with Arabic digits and the names isolated", async () => {
    await mountCompare(
      {
        trackerCompareEnvironments: answer(
          environmentComparison("uat", "master", {
            inANotB: [comparisonEntry({ id: "F-0001" }, "in", "missing")],
            heldOrNotTargeted: [
              { ...comparisonEntry({ id: "F-0003" }, "held", "held"), side: "both" },
            ],
          }),
        ),
      },
      {},
      "ar",
    );

    const A = MESSAGES.trackerCompareUi("ar");
    expect(text("compare-section-count", section("inANotB"))).toBe("(١)");
    expect(text("compare-section-title", section("inANotB"))).toBe(
      `في ${iso("uat")}، وليس في ${iso("master")}`,
    );
    expect(byTestId("compare-side").textContent).toBe(`${iso("uat")} و${iso("master")}`);
    expect(byTestId("compare-swap").getAttribute("aria-label")).toBe(A.swap);
    expect(document.body.textContent).not.toContain(C.title);
  });
});
