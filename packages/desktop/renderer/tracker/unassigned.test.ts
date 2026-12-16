// @vitest-environment jsdom
//
// The Unassigned screen (P3 T4; catalog §4.7). Every case of PT views/unassigned/
// unassigned-view.test.ts and stores/unassigned/unassigned-store.test.ts, against the
// createElement screen. PT mounted the whole app; here the screen mounts alone with the view's
// side of its context faked as feature.test.ts does: `reloadSettings` is the view's reload
// (settings, the attention count, then every mounted screen, this one included), so PT's "reloads
// the list and what needs attention" reads as one list call more and one view reload more. PT's
// router moves are the context's (`openFeature`); its `?repo=&branch=` query is the route's
// highlight, given to the factory or to `show`. Link calls leave out the options PT passed as
// `undefined` (optional trailing arguments are omitted).
import { emptyActionHub } from "./__fixtures__/action-fixtures.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import type { TrackerViewApi } from "../tracker-view.js";
import {
  featureMember,
  matrixRow,
  repository,
  suggestion,
  unassignedBranch,
} from "./__fixtures__/fake-tracker.js";
import type {
  BranchHighlight,
  ScreenContext,
  TrackerScreen,
  TrackerSettingsSnapshot,
} from "./screens.js";
import { createUnassignedScreen, type UnassignedApi } from "./unassigned.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (
  message: string,
  error: Partial<Omit<Tracker.TrackerError, "message">> = {},
): Result<never> => ({ ok: false, error: { kind: "other", ...error, message } });

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const DEFAULT_WORKSPACE: Tracker.Workspace = { id: "workspace-default", name: "Default" };
const PORTAL = repository({ id: "repo-portal", owner: "acme", name: "portal", label: "Portal UI" });

const LOGIN = unassignedBranch(
  {
    name: "feature/login-page",
    headSha: "1234567890abcdef1234567890abcdef12345678",
    firstSeenAt: "2026-11-01T10:00:00.000Z",
    lastSeenAt: "2026-11-03T12:30:00.000Z",
  },
  [suggestion({ id: 7, branchName: "feature/login-page" })],
);
const CART = unassignedBranch({ repositoryId: "repo-portal", name: "feature/cart" });
const MENU = unassignedBranch({ name: "bug/menu" });

const formatDateTime = (iso: string): string =>
  new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

type SettingsApi = Pick<
  TrackerViewApi,
  | "trackerGetSettings"
  | "trackerListWorkspaces"
  | "trackerListRepositories"
  | "trackerListEnvironments"
>;
type FakeApi = UnassignedApi & SettingsApi;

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
      over.trackerListEnvironments ?? (async () => ok([])),
    ),
    trackerListUnassigned: vi.fn<FakeApi["trackerListUnassigned"]>(
      over.trackerListUnassigned ?? (async () => ok([LOGIN, CART, MENU])),
    ),
    trackerGetMatrix: vi.fn<FakeApi["trackerGetMatrix"]>(
      over.trackerGetMatrix ?? (async () => ok([])),
    ),
    // PT fake-tracker: writes answer plausibly unless a test says otherwise.
    trackerCreateFeature: vi.fn<FakeApi["trackerCreateFeature"]>(
      over.trackerCreateFeature ??
        (async (input) => ok(matrixRow({ id: "F-0042", title: input.title }).feature)),
    ),
    trackerLink: vi.fn<FakeApi["trackerLink"]>(
      over.trackerLink ??
        (async (member, feature, role) =>
          ok(
            featureMember({
              featureId: feature,
              role,
              branchName: member.slice(member.lastIndexOf(":") + 1),
            }),
          )),
    ),
    trackerAcceptSuggestion: vi.fn<FakeApi["trackerAcceptSuggestion"]>(
      over.trackerAcceptSuggestion ??
        (async (id) =>
          ok({
            suggestion: { ...suggestion({ id }), state: "accepted" },
            member: featureMember(),
          })),
    ),
    trackerDismissSuggestion: vi.fn<FakeApi["trackerDismissSuggestion"]>(
      over.trackerDismissSuggestion ??
        (async (id) => ok({ ...suggestion({ id }), state: "dismissed" })),
    ),
  };
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

/** The view's settings read (tracker-view.ts), as feature.test.ts fakes it. */
function fakeSettings(fake: Fake) {
  const state: { snapshot?: TrackerSettingsSnapshot } = {};
  async function read(): Promise<void> {
    const [settings, workspaces, repositories] = await Promise.all([
      fake.trackerGetSettings(),
      fake.trackerListWorkspaces(),
      fake.trackerListRepositories(),
    ]);
    if (!settings.ok || !workspaces.ok || !repositories.ok) return;
    const open =
      workspaces.value.find(({ id }) => id === settings.value.openWorkspaceId) ??
      workspaces.value[0];
    state.snapshot = {
      settings: settings.value,
      workspaces: workspaces.value,
      openWorkspaceId: open?.id,
      repositories: repositories.value,
      environments: [],
    };
  }
  return { state, read };
}

let mounted: TrackerScreen | undefined;

type MountOptions = { highlight?: BranchHighlight; language?: "ar" | "en" };

async function mountUnassigned(over: Partial<FakeApi> = {}, options: MountOptions = {}) {
  const fake = fakeApi(over);
  const view = fakeSettings(fake);
  await view.read();
  let raw: TrackerScreen | undefined;
  const reloadSettings = vi.fn(async (): Promise<void> => {
    await view.read();
    await raw?.reload?.();
  });
  const context: ScreenContext = {
    api: fake as unknown as TrackerViewApi,
    language: options.language ?? "en",
    openFeature: vi.fn(),
    navigate: vi.fn(),
    settings: () => view.state.snapshot,
    settingsError: () => undefined,
    reloadSettings,
    replaceFeatureRef: vi.fn(),
    actions: emptyActionHub(),
    replaceRoute: vi.fn(),
    openSettings: vi.fn(),
  };
  raw = createUnassignedScreen(
    context,
    options.highlight === undefined
      ? { screen: "unassigned" }
      : { screen: "unassigned", highlight: options.highlight },
  );
  mounted = raw;
  document.body.append(raw.element);
  await flush();
  return { fake, raw, context, reloadSettings };
}

afterEach(() => {
  mounted?.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
});

const listOf = (branches: Tracker.UnassignedBranch[]) => async () => ok(branches);

const q = (selector: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(selector);
const get = <E extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): E => {
  const found = root.querySelector<E>(selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
};
const all = (selector: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const testid = <E extends HTMLElement = HTMLElement>(id: string, root: ParentNode = document): E =>
  get<E>(`[data-testid="${id}"]`, root);
const has = (id: string, root: ParentNode = document): boolean =>
  q(`[data-testid="${id}"]`, root) !== null;
const text = (node: Element | null | undefined): string =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();

const rows = (): HTMLElement[] => all('[data-testid="unassigned-row"]');
const row = (name: string): HTMLElement =>
  get(`[data-testid="unassigned-row"][data-branch-name="${CSS.escape(name)}"]`);
const checkbox = (name: string): HTMLInputElement =>
  testid<HTMLInputElement>("unassigned-select", row(name));
const selectAll = (): HTMLInputElement => testid<HTMLInputElement>("unassigned-select-all");
const disabled = (id: string): boolean =>
  (testid(id) as HTMLButtonElement | HTMLInputElement).disabled;

async function click(node: HTMLElement): Promise<void> {
  node.click();
  await flush();
}
async function setChecked(box: HTMLInputElement, checked: boolean): Promise<void> {
  if (box.type === "radio") {
    box.click();
  } else {
    box.checked = checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }
  await flush();
}
async function type(node: HTMLElement, value: string): Promise<void> {
  (node as HTMLInputElement).value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
}
async function submit(id: string): Promise<void> {
  testid(id).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
}
/** A submit that doesn't wait for anything after it (PT's trigger without flushPromises). */
function submitNow(id: string): void {
  testid(id).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}
async function select(...names: string[]): Promise<void> {
  for (const name of names) await setChecked(checkbox(name), true);
}
const openCreate = (): Promise<void> => click(testid("open-create-feature"));
const openLink = (): Promise<void> => click(testid("open-link-feature"));

describe("the unassigned list", () => {
  it("shows one row per branch with its repo label, name, short head and times", async () => {
    await mountUnassigned();

    expect(rows().map((item) => item.dataset.branchName)).toEqual([
      "feature/login-page",
      "feature/cart",
      "bug/menu",
    ]);
    const login = row("feature/login-page");
    expect(text(testid("unassigned-repository", login))).toBe("backend");
    expect(text(testid("unassigned-branch", login))).toBe("feature/login-page");
    expect(text(testid("unassigned-sha", login))).toBe("1234567");
    expect(testid("unassigned-sha", login).title).toBe("1234567890abcdef1234567890abcdef12345678");
    expect(text(testid("unassigned-first-seen", login))).toBe(
      `First seen ${formatDateTime("2026-11-01T10:00:00.000Z")}`,
    );
    expect(text(testid("unassigned-last-seen", login))).toBe(
      `Last seen ${formatDateTime("2026-11-03T12:30:00.000Z")}`,
    );
    expect(text(testid("unassigned-repository", row("feature/cart")))).toBe("Portal UI");
    expect(text(testid("unassigned-heading"))).toBe("Unassigned");
    expect(testid("unassigned-heading").getAttribute("tabindex")).toBe("-1");
  });

  it("labels each checkbox with its repo and branch", async () => {
    await mountUnassigned();

    const input = checkbox("feature/cart");
    expect(input.getAttribute("aria-label")).toBe("Select Portal UI feature/cart");
    expect(input.closest("label")).not.toBeNull();
  });

  it("shows the suggestions of a row with accept and dismiss, and says when there are none", async () => {
    await mountUnassigned();

    const suggestions = all('[data-testid="attention-suggestion"]', row("feature/login-page"));
    expect(suggestions.map((item) => item.dataset.suggestionId)).toEqual(["7"]);
    expect(has("accept-suggestion", suggestions[0])).toBe(true);
    expect(has("dismiss-suggestion", suggestions[0])).toBe(true);
    expect(text(row("feature/cart"))).toContain("No suggestions");
  });

  it("shows branch names as text, never as HTML", async () => {
    await mountUnassigned({
      trackerListUnassigned: listOf([unassignedBranch({ name: "feature/<b>bold</b>" })]),
    });

    const name = testid("unassigned-branch");
    expect(text(name)).toBe("feature/<b>bold</b>");
    expect(q("b", name)).toBeNull();
  });

  it("keeps an unchanged row's nodes and focus on a background reload", async () => {
    const { raw } = await mountUnassigned();
    const cart = row("feature/cart");
    checkbox("feature/cart").focus();

    await raw.reload?.();
    await flush();

    expect(row("feature/cart")).toBe(cart);
    expect(document.activeElement).toBe(checkbox("feature/cart"));
  });

  describe("highlighting", () => {
    const HIGHLIGHT: BranchHighlight = { repositoryId: "repo-portal", branchName: "feature/cart" };
    const scrollIntoView = vi.fn();
    const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

    beforeEach(() => {
      scrollIntoView.mockClear();
      Element.prototype.scrollIntoView = scrollIntoView;
    });

    afterEach(() => {
      if (original === undefined) {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      } else {
        Object.defineProperty(Element.prototype, "scrollIntoView", original);
      }
    });

    it("highlights the branch named in the query, marks it current, scrolls to it and focuses its box", async () => {
      await mountUnassigned({}, { highlight: HIGHLIGHT });

      const highlighted = all('[data-highlighted="true"]');
      expect(highlighted.map((item) => item.dataset.branchName)).toEqual(["feature/cart"]);
      const cart = row("feature/cart");
      expect(cart.getAttribute("aria-current")).toBe("true");
      expect(row("bug/menu").hasAttribute("aria-current")).toBe(false);
      const note = testid("unassigned-highlight-note", cart);
      expect(text(note)).toBe("(from Needs attention)");
      expect(note.classList.contains("sr-only")).toBe(true);
      expect(checkbox("feature/cart").getAttribute("aria-describedby")).toBe(note.id);
      expect(scrollIntoView).toHaveBeenCalledOnce();
      expect(scrollIntoView.mock.contexts[0]).toBe(cart);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
      expect(document.activeElement).toBe(checkbox("feature/cart"));
    });

    it("scrolls to the highlighted row once, not again on a later reload", async () => {
      const { fake } = await mountUnassigned({}, { highlight: HIGHLIGHT });
      expect(scrollIntoView).toHaveBeenCalledOnce();
      const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;
      fake.trackerListUnassigned.mockResolvedValue(ok([CART, MENU]));

      await click(testid("accept-suggestion", row("feature/login-page")));

      expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls + 1);
      expect(rows()).toHaveLength(2);
      expect(scrollIntoView).toHaveBeenCalledOnce();
    });

    it("takes a new jump's highlight on a kept screen, and drops it for a plain visit", async () => {
      const { raw } = await mountUnassigned();
      expect(all('[data-highlighted="true"]')).toHaveLength(0);

      raw.show?.({ screen: "unassigned", highlight: HIGHLIGHT });
      await raw.reload?.();
      await flush();
      expect(all('[data-highlighted="true"]').map((item) => item.dataset.branchName)).toEqual([
        "feature/cart",
      ]);
      expect(scrollIntoView).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(checkbox("feature/cart"));

      raw.show?.({ screen: "unassigned" });
      await flush();
      expect(all('[data-highlighted="true"]')).toHaveLength(0);
      expect(checkbox("feature/cart").hasAttribute("aria-describedby")).toBe(false);
      expect(has("unassigned-highlight-note")).toBe(false);

      // The same jump again scrolls again, as PT's fresh mount did.
      raw.show?.({ screen: "unassigned", highlight: HIGHLIGHT });
      await flush();
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    });
  });
});

describe("the states", () => {
  it("shows a loading state, then the list", async () => {
    const answer = deferred<Result<Tracker.UnassignedBranch[]>>();
    await mountUnassigned({ trackerListUnassigned: () => answer.promise });

    expect(text(testid("unassigned-loading"))).toContain("Loading the unassigned branches");
    answer.resolve(ok([LOGIN]));
    await flush();

    expect(has("unassigned-loading")).toBe(false);
    expect(rows()).toHaveLength(1);
  });

  it("shows a failed load as an error, never as an empty list, and retries", async () => {
    const { fake } = await mountUnassigned({
      trackerListUnassigned: async () => failure("Store is closed."),
    });

    const error = testid("unassigned-error");
    expect(text(error)).toContain("Could not load the unassigned branches");
    expect(text(error)).toContain("Store is closed.");
    expect(has("unassigned-empty")).toBe(false);

    fake.trackerListUnassigned.mockResolvedValue(ok([LOGIN]));
    await click(get("button", error));
    expect(rows()).toHaveLength(1);
  });

  it("keeps the last list under a banner when a reload fails", async () => {
    const { fake, raw } = await mountUnassigned();
    fake.trackerListUnassigned.mockResolvedValue(failure("Store is closed."));

    await raw.reload?.();
    await flush();

    expect(text(testid("unassigned-reload-error"))).toContain(
      "Could not reload the unassigned branches; showing the last list loaded",
    );
    expect(rows()).toHaveLength(3);
  });

  it("says every branch is in a feature when the list is empty", async () => {
    await mountUnassigned({ trackerListUnassigned: listOf([]) });

    expect(text(testid("unassigned-empty"))).toContain("Every branch is in a feature");
    expect(has("unassigned-select-all")).toBe(false);
  });
});

// PT stores/unassigned/unassigned-store.test.ts.
describe("loading", () => {
  it("loads the open workspace's branches on mount and again on each reload", async () => {
    const { fake, raw } = await mountUnassigned();
    expect(fake.trackerListUnassigned).toHaveBeenCalledExactlyOnceWith({
      workspace: "workspace-default",
    });

    await raw.reload?.();
    expect(fake.trackerListUnassigned).toHaveBeenCalledTimes(2);
  });

  it("holds the error of a failed call and still reloads", async () => {
    const { fake, raw } = await mountUnassigned({
      trackerListUnassigned: async () => failure("closed"),
    });
    expect(text(testid("unassigned-error"))).toContain("closed");

    await raw.reload?.();
    expect(fake.trackerListUnassigned).toHaveBeenCalledTimes(2);
  });

  it("reads the active features for the picker only when it opens", async () => {
    const { fake } = await mountUnassigned({
      trackerGetMatrix: async () => ok([matrixRow({ id: "F-0003", title: "Cart" })]),
    });
    expect(fake.trackerGetMatrix).not.toHaveBeenCalled();
    await select("feature/cart");
    await openLink();

    expect(fake.trackerGetMatrix).toHaveBeenCalledExactlyOnceWith({
      state: "active",
      workspace: "workspace-default",
    });
    expect(
      all('[data-testid="link-feature-option"]').map((option) => option.dataset.featureId),
    ).toEqual(["F-0003"]);
  });

  it("drops an answer still on its way once the screen is dropped for a workspace switch", async () => {
    const answer = deferred<Result<Tracker.UnassignedBranch[]>>();
    const { raw } = await mountUnassigned({ trackerListUnassigned: () => answer.promise });

    raw.dispose?.();
    answer.resolve(ok([LOGIN]));
    await flush();

    expect(rows()).toEqual([]);
  });
});

describe("selecting", () => {
  it("shows the selection bar with the count only while something is selected", async () => {
    await mountUnassigned();
    expect(has("selection-bar")).toBe(false);

    await select("feature/cart");
    expect(text(testid("selection-count"))).toBe("1 selected");
    expect(testid("selection-bar").getAttribute("aria-label")).toBe("Selected branches");
    await select("bug/menu");
    expect(text(testid("selection-count"))).toBe("2 selected");

    await setChecked(checkbox("feature/cart"), false);
    await setChecked(checkbox("bug/menu"), false);
    expect(has("selection-bar")).toBe(false);
  });

  it("selects all, shows a partial selection as indeterminate, and clears all", async () => {
    await mountUnassigned();
    const box = selectAll();
    expect(box.checked).toBe(false);
    expect(box.indeterminate).toBe(false);
    expect(text(box.closest("label"))).toBe("Select all (3)");

    await select("feature/cart");
    expect(box.checked).toBe(false);
    expect(box.indeterminate).toBe(true);

    await setChecked(box, true);
    expect(rows().every((item) => get<HTMLInputElement>("input", item).checked)).toBe(true);
    expect(box.indeterminate).toBe(false);
    expect(text(testid("selection-count"))).toBe("3 selected");

    await setChecked(box, false);
    expect(rows().some((item) => get<HTMLInputElement>("input", item).checked)).toBe(false);
    expect(has("selection-bar")).toBe(false);
  });

  it("closes the open panel when a reload empties the list", async () => {
    const { fake, raw } = await mountUnassigned();
    await select("feature/cart");
    await openCreate();
    expect(has("create-feature-form")).toBe(true);
    const bar = testid("selection-bar");

    fake.trackerListUnassigned.mockResolvedValue(ok([]));
    await raw.reload?.();
    await flush();
    expect(has("selection-bar")).toBe(false);
    // The bar left with the selection: its panel closed then, not only once a list came back.
    expect(has("create-feature-form", bar)).toBe(false);
    fake.trackerListUnassigned.mockResolvedValue(ok([LOGIN, CART, MENU]));
    await raw.reload?.();
    await flush();
    await select("feature/cart");

    expect(has("selection-bar")).toBe(true);
    expect(has("create-feature-form")).toBe(false);
    expect(testid("open-create-feature").getAttribute("aria-expanded")).toBe("false");
  });

  it("drops branches a reload no longer lists from the selection", async () => {
    const { fake, raw } = await mountUnassigned();
    await select("feature/cart", "bug/menu");
    fake.trackerListUnassigned.mockResolvedValue(ok([LOGIN, MENU]));

    await raw.reload?.();
    await flush();

    expect(text(testid("selection-count"))).toBe("1 selected");
  });
});

describe("creating a feature", () => {
  it("prefills the title from the first selected branch and defaults the kind to feature", async () => {
    await mountUnassigned();
    await select("bug/menu", "feature/login-page");
    await openCreate();

    // List order, not click order: the login branch comes first.
    expect(testid<HTMLInputElement>("create-feature-title").value).toBe("Login page");
    expect(testid<HTMLInputElement>("create-feature-kind-feature").checked).toBe(true);
    expect(testid("open-create-feature").getAttribute("aria-expanded")).toBe("true");
    expect(testid("create-feature-form").getAttribute("aria-label")).toBe(
      "Create a feature from the selected branches",
    );
    expect(text(testid("create-feature-form"))).toContain(
      "The 2 branches join as main branches; other roles are set on the feature's page.",
    );
  });

  it("sends one call with every selected branch as main, then opens the new feature", async () => {
    const { fake, context, reloadSettings } = await mountUnassigned();
    const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;
    await select("feature/login-page", "feature/cart");
    await openCreate();
    await type(testid("create-feature-title"), "  Login flow  ");
    await setChecked(testid<HTMLInputElement>("create-feature-kind-bug"), true);

    await submit("create-feature-form");

    expect(fake.trackerCreateFeature).toHaveBeenCalledExactlyOnceWith({
      title: "Login flow",
      kind: "bug",
      members: [
        { member: "acme/backend:feature/login-page", role: "main" },
        { member: "acme/portal:feature/cart", role: "main" },
      ],
    });
    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls + 1);
    expect(reloadSettings).toHaveBeenCalledOnce();
    expect(context.openFeature).toHaveBeenCalledExactlyOnceWith("F-0042");
    expect(text(testid("unassigned-announcement"))).toBe("Created F-0042.");
  });

  it("refuses an empty title without calling the tracker", async () => {
    const { fake } = await mountUnassigned();
    await select("feature/cart");
    await openCreate();
    await type(testid("create-feature-title"), "   ");

    await submit("create-feature-form");

    expect(fake.trackerCreateFeature).not.toHaveBeenCalled();
    expect(text(testid("create-feature-title-error"))).toBe("Enter a title.");
    const title = testid("create-feature-title");
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(title.getAttribute("aria-describedby")).toBe(testid("create-feature-title-error").id);
  });

  it("shows a failure in the form and keeps the selection", async () => {
    const { fake, context } = await mountUnassigned({
      trackerCreateFeature: async () =>
        failure('backend has no tracked branch "feature/cart".', {
          kind: "not-found",
          entity: "tracked branch",
        }),
    });
    await select("feature/login-page", "feature/cart");
    await openCreate();

    await submit("create-feature-form");

    expect(fake.trackerCreateFeature).toHaveBeenCalledOnce();
    const error = testid("create-feature-error");
    expect(error.getAttribute("role")).toBe("status");
    expect(text(error)).toBe(
      'Couldn\'t create the feature: backend has no tracked branch "feature/cart". The list was reloaded.',
    );
    expect(context.openFeature).not.toHaveBeenCalled();
    expect(checkbox("feature/login-page").checked).toBe(true);
    expect(checkbox("feature/cart").checked).toBe(true);
    expect(text(testid("selection-count"))).toBe("2 selected");
  });

  it("shows no old error when the form opens again after a failed create", async () => {
    await mountUnassigned({ trackerCreateFeature: async () => failure("The store is locked") });
    await select("feature/cart");
    await openCreate();
    await submit("create-feature-form");
    expect(text(testid("create-feature-error"))).toContain("The store is locked");

    await openCreate();
    expect(has("create-feature-form")).toBe(false);
    await openCreate();

    expect(text(testid("create-feature-error"))).toBe("");
  });

  it("reloads after a create fails on a changed store, keeping the rows still listed selected", async () => {
    const { fake, reloadSettings } = await mountUnassigned({
      trackerCreateFeature: async () =>
        failure("feature/cart is already in F-0003.", { kind: "conflict" }),
    });
    await select("feature/login-page", "feature/cart");
    await openCreate();
    const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;
    // Someone else grouped the cart branch meanwhile.
    fake.trackerListUnassigned.mockResolvedValue(ok([LOGIN, MENU]));

    await submit("create-feature-form");

    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls + 1);
    // The view's reload: what needs attention reloads with it.
    expect(reloadSettings).toHaveBeenCalledOnce();
    expect(text(testid("create-feature-error"))).toBe(
      "Couldn't create the feature: feature/cart is already in F-0003. The list was reloaded.",
    );
    expect(q('[data-branch-name="feature/cart"]')).toBeNull();
    expect(checkbox("feature/login-page").checked).toBe(true);
    expect(text(testid("selection-count"))).toBe("1 selected");
  });

  it("doesn't reload after a create fails for another reason", async () => {
    const { fake, reloadSettings } = await mountUnassigned({
      trackerCreateFeature: async () => failure("disk full"),
    });
    await select("feature/cart");
    await openCreate();
    const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;

    await submit("create-feature-form");

    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls);
    expect(reloadSettings).not.toHaveBeenCalled();
    expect(text(testid("create-feature-error"))).toBe("Couldn't create the feature: disk full");
  });

  it("says why when a selected branch's repo isn't loaded, without calling the tracker", async () => {
    const { fake } = await mountUnassigned({
      trackerListRepositories: async () => ok([repository()]),
    });
    await select("feature/cart");
    await openCreate();

    await submit("create-feature-form");

    expect(fake.trackerCreateFeature).not.toHaveBeenCalled();
    expect(text(testid("create-feature-error"))).toBe(
      "Couldn't create the feature: for feature/cart, its repository isn't loaded; refresh and try again.",
    );
  });

  it("stays where the user went when a create finishes after they've left", async () => {
    const answer = deferred<Result<Tracker.FeatureSummary>>();
    const { fake, raw, context } = await mountUnassigned({
      trackerCreateFeature: () => answer.promise,
    });
    await select("feature/cart");
    await openCreate();
    await submit("create-feature-form");
    expect(fake.trackerCreateFeature).toHaveBeenCalledOnce();

    // The view shows another screen in the pane: this one is taken off the page.
    raw.element.remove();
    answer.resolve(ok(matrixRow({ id: "F-0042" }).feature));
    await flush();

    expect(context.openFeature).not.toHaveBeenCalled();
  });

  it("returns focus to the create button when the form is cancelled", async () => {
    await mountUnassigned();
    await select("feature/cart");
    await openCreate();
    const cancel = testid("create-feature-cancel");
    cancel.focus();

    await click(cancel);

    expect(has("create-feature-form")).toBe(false);
    expect(document.activeElement).toBe(testid("open-create-feature"));
    expect(testid("open-create-feature").getAttribute("aria-expanded")).toBe("false");
  });

  it("disables the actions and the selection while the create runs", async () => {
    const answer = deferred<Result<Tracker.FeatureSummary>>();
    const { fake } = await mountUnassigned({ trackerCreateFeature: () => answer.promise });
    await select("feature/cart");
    await openCreate();

    await submit("create-feature-form");
    await submit("create-feature-form");

    expect(disabled("create-feature-submit")).toBe(true);
    expect(disabled("open-create-feature")).toBe(true);
    expect(disabled("open-link-feature")).toBe(true);
    expect(disabled("unassigned-select-all")).toBe(true);
    expect(checkbox("bug/menu").disabled).toBe(true);
    expect(fake.trackerCreateFeature).toHaveBeenCalledOnce();

    answer.resolve(failure("disk full"));
    await flush();

    expect(disabled("create-feature-submit")).toBe(false);
    expect(checkbox("bug/menu").disabled).toBe(false);
  });
});

describe("linking to a feature", () => {
  const FEATURES = [
    matrixRow({ id: "F-0001", title: "Login page" }),
    matrixRow({ id: "F-0012", title: "Checkout" }),
  ];

  const chooseFeature = (id: string): Promise<void> =>
    setChecked(
      get<HTMLInputElement>(`[data-testid="link-feature-option"][data-feature-id="${id}"] input`),
      true,
    );
  const options = (): Array<string | undefined> =>
    all('[data-testid="link-feature-option"]').map((option) => option.dataset.featureId);

  it("lists the active features and searches them by id or title", async () => {
    const { fake } = await mountUnassigned({ trackerGetMatrix: async () => ok(FEATURES) });
    await select("feature/cart");
    await openLink();

    expect(fake.trackerGetMatrix).toHaveBeenCalledWith({
      state: "active",
      workspace: "workspace-default",
    });
    expect(options()).toEqual(["F-0001", "F-0012"]);
    expect(testid("link-feature-picker").getAttribute("aria-label")).toBe(
      "Link the selected branches to a feature",
    );

    await type(testid("link-feature-search"), "check");
    expect(options()).toEqual(["F-0012"]);
    await type(testid("link-feature-search"), "f-0001");
    expect(options()).toEqual(["F-0001"]);
  });

  it("says when there are no active features, or none matches", async () => {
    const { fake } = await mountUnassigned({ trackerGetMatrix: async () => ok([]) });
    await select("feature/cart");
    await openLink();
    expect(text(testid("link-feature-none"))).toBe("There are no active features.");

    fake.trackerGetMatrix.mockResolvedValue(ok(FEATURES));
    await click(testid("open-link-feature"));
    await openLink();
    await type(testid("link-feature-search"), "nothing like it");
    expect(text(testid("link-feature-none"))).toBe("No feature matches.");
  });

  it("shows a loading state while the features are read", async () => {
    const answer = deferred<Result<Tracker.MatrixRow[]>>();
    await mountUnassigned({ trackerGetMatrix: () => answer.promise });
    await select("feature/cart");
    await openLink();

    expect(text(testid("link-feature-loading"))).toContain("Loading the features");
    answer.resolve(ok(FEATURES));
    await flush();
    expect(has("link-feature-loading")).toBe(false);
    expect(options()).toEqual(["F-0001", "F-0012"]);
  });

  /** Link answers held until the test settles them, one per call, in call order. */
  const heldLinks = () => {
    const answers: Array<ReturnType<typeof deferred<Result<Tracker.FeatureMember>>>> = [];
    const link: UnassignedApi["trackerLink"] = () => {
      const answer = deferred<Result<Tracker.FeatureMember>>();
      answers.push(answer);
      return answer.promise;
    };
    return { answers, link };
  };

  const linked = (member: string, featureId: string) =>
    ok(
      featureMember({
        featureId,
        role: "main",
        branchName: member.slice(member.lastIndexOf(":") + 1),
      }),
    );

  it("links each branch as main in turn, reports each one, keeps the failed selected and reloads once", async () => {
    const held = heldLinks();
    const { fake, reloadSettings } = await mountUnassigned({
      trackerGetMatrix: async () => ok(FEATURES),
      trackerLink: held.link,
    });
    await select("feature/login-page", "feature/cart", "bug/menu");
    await openLink();
    await chooseFeature("F-0012");
    const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;
    // The reload no longer lists the two that linked.
    fake.trackerListUnassigned.mockResolvedValue(ok([CART]));

    await submit("link-feature-picker");
    // Each link waits for the one before it.
    expect(fake.trackerLink).toHaveBeenCalledOnce();
    held.answers[0]?.resolve(linked("acme/backend:feature/login-page", "F-0012"));
    await flush();
    expect(fake.trackerLink).toHaveBeenCalledTimes(2);
    held.answers[1]?.resolve(
      failure("F-0012 is archived; nothing is linked to an archived feature.", {
        kind: "conflict",
      }),
    );
    await flush();
    expect(fake.trackerLink).toHaveBeenCalledTimes(3);
    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls);
    held.answers[2]?.resolve(linked("acme/backend:bug/menu", "F-0012"));
    await flush();

    expect(fake.trackerLink.mock.calls).toEqual([
      ["acme/backend:feature/login-page", "F-0012", "main"],
      ["acme/portal:feature/cart", "F-0012", "main"],
      ["acme/backend:bug/menu", "F-0012", "main"],
    ]);
    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls + 1);
    expect(reloadSettings).toHaveBeenCalledOnce();

    const results = testid("unassigned-results");
    expect(results.getAttribute("role")).toBe("status");
    expect(text(testid("unassigned-announcement"))).toBe(
      "Linked 2 of 3 branches to F-0012; 1 failed.",
    );
    // The link summary and its per-branch outcomes stay on screen.
    expect(testid("unassigned-announcement").classList.contains("sr-only")).toBe(false);
    expect(results.classList.contains("sr-only")).toBe(false);
    expect(all('[data-testid="unassigned-link-outcomes"] li').map((item) => text(item))).toEqual([
      "backend feature/login-page: linked",
      "Portal UI feature/cart: Couldn't link: F-0012 is archived; nothing is linked to an archived feature.",
      "backend bug/menu: linked",
    ]);
    expect(text(testid("unassigned-row-error", row("feature/cart")))).toBe(
      "Couldn't link: F-0012 is archived; nothing is linked to an archived feature.",
    );
    expect(checkbox("feature/cart").checked).toBe(true);
    expect(text(testid("selection-count"))).toBe("1 selected");
  });

  it("says all linked only when none failed, and clears the selection", async () => {
    const { fake } = await mountUnassigned({ trackerGetMatrix: async () => ok(FEATURES) });
    await select("feature/cart", "bug/menu");
    await openLink();
    await chooseFeature("F-0001");
    fake.trackerListUnassigned.mockResolvedValue(ok([LOGIN]));

    await submit("link-feature-picker");

    expect(fake.trackerLink).toHaveBeenCalledTimes(2);
    expect(text(testid("unassigned-announcement"))).toBe("Linked 2 branches to F-0001.");
    expect(has("selection-bar")).toBe(false);
  });

  it("disables the link while no feature is chosen and while the links run", async () => {
    const held = heldLinks();
    const { fake } = await mountUnassigned({
      trackerGetMatrix: async () => ok(FEATURES),
      trackerLink: held.link,
    });
    await select("feature/cart", "bug/menu");
    await openLink();
    expect(disabled("link-feature-submit")).toBe(true);
    expect(text(testid("link-feature-submit"))).toBe("Link 2 branches");
    await chooseFeature("F-0001");
    expect(disabled("link-feature-submit")).toBe(false);

    submitNow("link-feature-picker");
    await submit("link-feature-picker");

    expect(disabled("link-feature-submit")).toBe(true);
    expect(disabled("open-create-feature")).toBe(true);
    expect(checkbox("feature/login-page").disabled).toBe(true);
    expect(fake.trackerLink).toHaveBeenCalledOnce();

    // Settle every link that starts; a second run would add calls beyond one per branch.
    for (let i = 0; i < 4 && i < held.answers.length; i += 1) {
      held.answers[i]?.resolve(failure("disk full"));
      await flush();
    }

    expect(fake.trackerLink.mock.calls.map(([member]) => member)).toEqual([
      "acme/portal:feature/cart",
      "acme/backend:bug/menu",
    ]);
    expect(disabled("open-create-feature")).toBe(false);
  });

  it("won't link to a chosen feature the search hides", async () => {
    const { fake } = await mountUnassigned({ trackerGetMatrix: async () => ok(FEATURES) });
    await select("feature/cart");
    await openLink();
    await chooseFeature("F-0001");
    await type(testid("link-feature-search"), "check");

    expect(disabled("link-feature-submit")).toBe(true);
    await submit("link-feature-picker");
    expect(fake.trackerLink).not.toHaveBeenCalled();
  });

  it("returns focus to the link button when the picker is cancelled", async () => {
    await mountUnassigned({ trackerGetMatrix: async () => ok(FEATURES) });
    await select("feature/cart");
    await openLink();
    const cancel = testid("link-feature-cancel");
    cancel.focus();

    await click(cancel);

    expect(has("link-feature-picker")).toBe(false);
    expect(document.activeElement).toBe(testid("open-link-feature"));
  });

  it("moves focus to the heading when a link clears the selection and the bar goes", async () => {
    const { fake } = await mountUnassigned({ trackerGetMatrix: async () => ok(FEATURES) });
    await select("feature/cart", "bug/menu");
    await openLink();
    await chooseFeature("F-0001");
    fake.trackerListUnassigned.mockResolvedValue(ok([LOGIN]));
    const button = testid("link-feature-submit");
    button.focus();
    expect(document.activeElement).toBe(button);

    await submit("link-feature-picker");

    expect(has("selection-bar")).toBe(false);
    expect(document.activeElement).toBe(testid("unassigned-heading"));
  });

  it("shows a failed feature list as an error with a retry", async () => {
    const { fake } = await mountUnassigned({ trackerGetMatrix: async () => failure("closed") });
    await select("feature/cart");
    await openLink();

    expect(text(testid("link-feature-load-error"))).toContain("Could not load the features");
    fake.trackerGetMatrix.mockResolvedValue(ok(FEATURES));
    await click(get('[data-testid="link-feature-load-error"] button'));

    expect(all('[data-testid="link-feature-option"]')).toHaveLength(2);
  });
});

describe("suggestions in place", () => {
  it("accepts a suggestion on a row, then reloads the list", async () => {
    const { fake, reloadSettings } = await mountUnassigned();
    const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;
    fake.trackerListUnassigned.mockResolvedValue(ok([CART, MENU]));

    await click(testid("accept-suggestion", row("feature/login-page")));

    expect(fake.trackerAcceptSuggestion).toHaveBeenCalledExactlyOnceWith(7);
    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls + 1);
    expect(reloadSettings).toHaveBeenCalledOnce();
    expect(rows()).toHaveLength(2);
    const announcement = testid("unassigned-announcement");
    expect(text(announcement)).toBe("Suggestion accepted.");
    // A plain success is read out, not shown, so it doesn't push the list down.
    expect(announcement.classList.contains("sr-only")).toBe(true);
    expect(testid("unassigned-results").classList.contains("sr-only")).toBe(true);
  });

  it("shows a failed dismiss next to the suggestion", async () => {
    const { fake } = await mountUnassigned({
      trackerDismissSuggestion: async () => failure("disk full"),
    });
    const unassignedCalls = fake.trackerListUnassigned.mock.calls.length;

    await click(testid("dismiss-suggestion", row("feature/login-page")));

    expect(fake.trackerDismissSuggestion).toHaveBeenCalledExactlyOnceWith(7);
    expect(text(testid("suggestion-error", row("feature/login-page")))).toBe(
      "Couldn't dismiss: disk full",
    );
    expect(fake.trackerListUnassigned.mock.calls.length).toBe(unassignedCalls);
  });

  it("lists the error of a suggestion a reload took away", async () => {
    const { fake } = await mountUnassigned({
      trackerDismissSuggestion: async () =>
        failure("Suggestion 7 was already accepted.", { kind: "conflict" }),
    });
    fake.trackerListUnassigned.mockResolvedValue(ok([CART, MENU]));

    await click(testid("dismiss-suggestion", row("feature/login-page")));

    expect(text(testid("unassigned-orphaned-errors"))).toBe(
      "Couldn't dismiss: Suggestion 7 was already accepted. The list was reloaded.",
    );
    expect(testid("unassigned-results").classList.contains("sr-only")).toBe(false);
  });
});

describe("a bulk write beside a suggestion write", () => {
  const FEATURES = [matrixRow({ id: "F-0001", title: "Login page" })];
  const OTHER = unassignedBranch({ name: "feature/other" }, [
    suggestion({ id: 9, branchName: "feature/other" }),
  ]);

  const suggestionButtonsDisabled = (): boolean[] =>
    all('[data-testid="accept-suggestion"], [data-testid="dismiss-suggestion"]').map(
      (button) => (button as HTMLButtonElement).disabled,
    );

  it("disables accept and dismiss on every row while a link runs", async () => {
    const answer = deferred<Result<Tracker.FeatureMember>>();
    const { fake } = await mountUnassigned({
      trackerListUnassigned: listOf([LOGIN, CART, OTHER]),
      trackerGetMatrix: async () => ok(FEATURES),
      trackerLink: () => answer.promise,
    });
    expect(suggestionButtonsDisabled()).toEqual([false, false, false, false]);
    await select("feature/cart");
    await openLink();
    await setChecked(
      get<HTMLInputElement>('[data-testid="link-feature-option"][data-feature-id="F-0001"] input'),
      true,
    );

    await submit("link-feature-picker");

    // Rows outside the selection too: their reload would race the bulk write's.
    expect(suggestionButtonsDisabled()).toEqual([true, true, true, true]);
    const accept = testid<HTMLButtonElement>("accept-suggestion", row("feature/other"));
    accept.disabled = false;
    await click(accept);
    expect(fake.trackerAcceptSuggestion).not.toHaveBeenCalled();

    answer.resolve(failure("disk full"));
    await flush();
    expect(suggestionButtonsDisabled()).toEqual([false, false, false, false]);
  });

  it("disables accept and dismiss while a create runs", async () => {
    const answer = deferred<Result<Tracker.FeatureSummary>>();
    await mountUnassigned({ trackerCreateFeature: () => answer.promise });
    await select("feature/cart");
    await openCreate();

    await submit("create-feature-form");

    expect(suggestionButtonsDisabled()).toEqual([true, true]);
    answer.resolve(failure("disk full"));
    await flush();
    expect(suggestionButtonsDisabled()).toEqual([false, false]);
  });

  it("won't create while a suggestion on a selected branch is being accepted, and says why", async () => {
    const answer = deferred<Result<Tracker.AcceptedSuggestion>>();
    const { fake } = await mountUnassigned({ trackerAcceptSuggestion: () => answer.promise });
    await click(testid("accept-suggestion", row("feature/login-page")));
    await select("feature/login-page", "feature/cart");
    await openCreate();

    await submit("create-feature-form");

    expect(fake.trackerCreateFeature).not.toHaveBeenCalled();
    expect(text(testid("create-feature-error"))).toBe(
      "Wait for the suggestion on feature/login-page to finish.",
    );

    answer.resolve(failure("disk full"));
    await flush();
    await submit("create-feature-form");
    expect(fake.trackerCreateFeature).toHaveBeenCalledOnce();
  });

  it("won't link while a suggestion on a selected branch is being dismissed, and says why", async () => {
    const answer = deferred<Result<Tracker.GroupingSuggestion>>();
    const { fake } = await mountUnassigned({
      trackerGetMatrix: async () => ok(FEATURES),
      trackerDismissSuggestion: () => answer.promise,
    });
    await click(testid("dismiss-suggestion", row("feature/login-page")));
    await select("feature/login-page");
    await openLink();
    await setChecked(
      get<HTMLInputElement>('[data-testid="link-feature-option"][data-feature-id="F-0001"] input'),
      true,
    );

    await submit("link-feature-picker");

    expect(fake.trackerLink).not.toHaveBeenCalled();
    expect(text(testid("unassigned-announcement"))).toBe(
      "Wait for the suggestion on feature/login-page to finish.",
    );
    expect(testid("unassigned-announcement").classList.contains("sr-only")).toBe(false);
  });

  it("creates while a suggestion runs on a branch outside the selection", async () => {
    const answer = deferred<Result<Tracker.AcceptedSuggestion>>();
    const { fake } = await mountUnassigned({
      trackerAcceptSuggestion: () => answer.promise,
      trackerCreateFeature: async () => failure("disk full"),
    });
    await click(testid("accept-suggestion", row("feature/login-page")));
    await select("feature/cart");
    await openCreate();

    await submit("create-feature-form");

    expect(fake.trackerCreateFeature).toHaveBeenCalledOnce();
  });
});

describe("in Arabic", () => {
  it("draws the words in Arabic, counts in Arabic digits and keeps names left to right", async () => {
    await mountUnassigned({}, { language: "ar" });

    expect(text(testid("unassigned-heading"))).toBe("غير المُسندة");
    expect(text(selectAll().closest("label"))).toContain("(٣)");
    await select("feature/cart");
    expect(text(testid("selection-count"))).toContain("١");
    expect(text(testid("selection-count"))).not.toMatch(/[0-9]/);
    expect(testid("unassigned-branch", row("feature/cart")).dir).toBe("ltr");
    expect(testid("unassigned-repository", row("feature/cart")).dir).toBe("ltr");
  });
});
