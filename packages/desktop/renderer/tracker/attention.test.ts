// @vitest-environment jsdom
//
// The Needs attention screen (P3 T4; catalog §4.6). Every case of PT views/attention/
// attention-view.test.ts and stores/attention/attention-store.test.ts, against the createElement
// screen. PT mounted the whole app; here the screen mounts alone with the view's side of its
// context faked as feature.test.ts does: `reloadSettings` is the view's reload (settings, the
// attention count, then every mounted screen, this one included), so PT's "reloads the list and
// the matrix" / "reloads the open feature" read as one list call more and one view reload more.
// PT's router moves are the context's: `openFeature` and `navigate`. The top bar's count is the
// view's (tracker-view.test.ts).
import { emptyActionHub } from "./__fixtures__/action-fixtures.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import type { TrackerViewApi } from "../tracker-view.js";
import {
  attentionItem,
  commit,
  emptyFeatureAttention,
  repository,
  suggestion,
  trackedBranch,
} from "./__fixtures__/fake-tracker.js";
import { type AttentionApi, createAttentionScreen } from "./attention.js";
import type { ScreenContext, TrackerScreen, TrackerSettingsSnapshot } from "./screens.js";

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

const PORTAL = repository({ id: "repo-portal", name: "portal", label: "portal" });
const DEFAULT_WORKSPACE: Tracker.Workspace = { id: "workspace-default", name: "Default" };

const cleanupItem = (overrides: Partial<Tracker.CleanupItem> = {}): Tracker.CleanupItem => ({
  repositoryId: "repo-backend",
  branchName: "feature/old",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  reasons: ["inactive"],
  lastCommitAt: "2026-09-01T10:00:00.000Z",
  idleDays: 64,
  lastAuthor: "Jane Doe",
  featureId: null,
  unmergedCommits: 2,
  openPullRequestNumbers: [],
  openPullRequestsInto: [],
  detail: "no activity for 64 days, no open PR",
  ...overrides,
});

const base = attentionItem("");

const partial: Tracker.NeedsAttentionItem = {
  ...base,
  rank: 1,
  kind: "partial",
  featureId: "F-0002",
  environment: "uat",
  branchName: "feature/checkout",
  detail: "F-0002 is partly in uat in backend",
  missingCommits: [commit("a1", "Add totals", "feature/checkout")],
  presentCount: 2,
};

const pullRequestProblem: Tracker.NeedsAttentionItem = {
  ...base,
  rank: 2,
  kind: "pull-request-problem",
  featureId: "F-0003",
  repositoryId: "repo-portal",
  environment: "master",
  branchName: "release/1",
  detail: "PR #12 into master has conflicts",
  pullRequest: {
    number: 12,
    title: "Release 1",
    url: "https://example.invalid/12",
    headRef: "release/1",
    flags: ["conflict"],
  },
};

const openSuggestion = (id: number, branchName = "feature/orphan"): Tracker.GroupingSuggestion => {
  const { targetFeatureId: _ignored, ...plain } = suggestion({ id, branchName });
  return plain;
};

const suggestionItem = (id = 7): Tracker.NeedsAttentionItem => ({
  ...base,
  rank: 8,
  kind: "suggestion",
  featureId: "F-0001",
  branchName: "feature/orphan",
  detail: "feature/orphan may belong to F-0001",
  suggestion: openSuggestion(id),
});

const unassigned: Tracker.NeedsAttentionItem = {
  ...base,
  rank: 8,
  kind: "unassigned",
  featureId: null,
  branchName: "feature/lonely",
  detail: "feature/lonely is in no feature",
  branch: trackedBranch({ name: "feature/lonely" }),
  suggestions: [openSuggestion(21, "feature/lonely"), openSuggestion(22, "feature/lonely")],
};

const cleanup: Tracker.NeedsAttentionItem = {
  ...base,
  rank: 11,
  kind: "cleanup",
  featureId: null,
  repositoryId: null,
  branchName: null,
  detail: "2 stale branches ready for cleanup",
  branches: [cleanupItem(), cleanupItem({ branchName: "feature/older" })],
};

type SettingsApi = Pick<
  TrackerViewApi,
  | "trackerGetSettings"
  | "trackerListWorkspaces"
  | "trackerListRepositories"
  | "trackerListEnvironments"
>;
type FakeApi = AttentionApi & SettingsApi;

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
    trackerListNeedsAttention: vi.fn<FakeApi["trackerListNeedsAttention"]>(
      over.trackerListNeedsAttention ?? (async () => ok([])),
    ),
    // PT fake-tracker: writes answer plausibly unless a test says otherwise.
    trackerAcceptSuggestion: vi.fn<FakeApi["trackerAcceptSuggestion"]>(
      over.trackerAcceptSuggestion ??
        (async (id) =>
          ok({
            suggestion: { ...openSuggestion(id), state: "accepted" },
          } as unknown as Tracker.AcceptedSuggestion)),
    ),
    trackerDismissSuggestion: vi.fn<FakeApi["trackerDismissSuggestion"]>(
      over.trackerDismissSuggestion ??
        (async (id) => ok({ ...openSuggestion(id), state: "dismissed" })),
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

async function mountAttention(over: Partial<FakeApi> = {}, options: { settings?: boolean } = {}) {
  const fake = fakeApi(over);
  const view = fakeSettings(fake);
  if (options.settings !== false) await view.read();
  let raw: TrackerScreen | undefined;
  const reloadSettings = vi.fn(async (): Promise<void> => {
    await view.read();
    await raw?.reload?.();
  });
  const context: ScreenContext = {
    api: fake as unknown as TrackerViewApi,
    language: "en",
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
  raw = createAttentionScreen(context, { screen: "attention" });
  mounted = raw;
  document.body.append(raw.element);
  await flush();
  return { fake, raw, context, reloadSettings, view };
}

afterEach(() => {
  mounted?.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
});

const listOf = (items: Tracker.NeedsAttentionItem[]) => async () => ok(items);

const q = (selector: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(selector);
const get = (selector: string, root: ParentNode = document): HTMLElement => {
  const found = root.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
};
const all = (selector: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const testid = (id: string, root: ParentNode = document): HTMLElement =>
  get(`[data-testid="${id}"]`, root);
const has = (id: string, root: ParentNode = document): boolean =>
  q(`[data-testid="${id}"]`, root) !== null;
const text = (node: Element | null | undefined): string =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const items = (): HTMLElement[] => all('[data-testid="attention-item"]');
const placeParts = (item: HTMLElement | undefined): string[] | undefined =>
  item === undefined
    ? undefined
    : all('[data-testid="attention-place"] > *', item).map((part) => text(part));
const suggestionRow = (id: number): HTMLElement =>
  get(`[data-testid="attention-suggestion"][data-suggestion-id="${id}"]`);
const buttonIn = (row: HTMLElement, id: string): HTMLButtonElement =>
  get(`[data-testid="${id}"]`, row) as HTMLButtonElement;

async function click(node: HTMLElement): Promise<void> {
  node.click();
  await flush();
}

describe("the needs-attention list", () => {
  it("groups items by rank under plain headings, in the order core gave", async () => {
    await mountAttention({
      trackerListNeedsAttention: listOf([partial, pullRequestProblem, suggestionItem(), cleanup]),
    });

    const groups = all('[data-testid="attention-group"]');
    expect(groups.map((group) => group.dataset.rank)).toEqual(["1", "2", "8", "11"]);
    expect(groups.map((group) => text(get("h2", group)))).toEqual([
      "Partly in an environment 1",
      "PR problems 1",
      "Suggestions, unassigned branches, reused members and empty features 1",
      "Ready for cleanup 1",
    ]);
    // Each group is labelled by its heading.
    for (const group of groups) {
      expect(group.getAttribute("aria-labelledby")).toBe(get("h2", group).id);
    }
    expect(items().map((item) => item.dataset.kind)).toEqual([
      "partial",
      "pull-request-problem",
      "suggestion",
      "cleanup",
    ]);
  });

  it("shows the place by repo label, environment and branch, and per-kind facts", async () => {
    await mountAttention({ trackerListNeedsAttention: listOf([partial, pullRequestProblem]) });

    const [first, second] = items();
    expect(placeParts(first)).toEqual(["backend", "uat", "feature/checkout"]);
    expect(has("attention-facts", first)).toBe(false);
    expect(placeParts(second)).toEqual(["portal", "master", "release/1"]);
    expect(text(testid("attention-facts", second))).toBe("Release 1");
  });

  it("shows cleanup as one line with its count and a link to Cleanup", async () => {
    const { context } = await mountAttention({ trackerListNeedsAttention: listOf([cleanup]) });

    const [item] = items();
    expect(items()).toHaveLength(1);
    expect(text(testid("attention-detail", item))).toBe("2 stale branches ready for cleanup");
    expect(all("a", item)).toHaveLength(1);
    expect(has("attention-place", item)).toBe(false);

    const link = testid("attention-cleanup-link");
    expect(text(link)).toBe("Cleanup");
    expect(link.getAttribute("aria-label")).toBe("Show the stale branches in Cleanup");
    await click(link);
    expect(context.navigate).toHaveBeenCalledExactlyOnceWith("cleanup");
  });

  it("jumps to the feature of an item", async () => {
    const { context } = await mountAttention({ trackerListNeedsAttention: listOf([partial]) });

    const link = testid("attention-feature-link");
    expect(text(link)).toBe("F-0002");
    await click(link);

    expect(context.openFeature).toHaveBeenCalledExactlyOnceWith("F-0002");
  });

  it("shows an empty feature under rank 8 with only a jump to it: no place, facts or actions", async () => {
    const { context } = await mountAttention({
      trackerListNeedsAttention: listOf([emptyFeatureAttention("F-0010")]),
    });

    const groups = all('[data-testid="attention-group"]');
    expect(groups.map((group) => text(get("h2", group)))).toEqual([
      "Suggestions, unassigned branches, reused members and empty features 1",
    ]);
    const [item] = items();
    expect(item?.dataset.kind).toBe("empty-feature");
    expect(text(testid("attention-detail", item))).toBe(
      "F-0010 has no members: link a branch or archive it",
    );
    expect(has("attention-place", item)).toBe(false);
    expect(has("attention-facts", item)).toBe(false);
    expect(has("attention-suggestion", item)).toBe(false);
    expect(all("button", item)).toHaveLength(0);
    expect(all("a", item)).toHaveLength(1);

    const link = testid("attention-feature-link", item);
    expect(text(link)).toBe("F-0010");
    await click(link);
    expect(context.openFeature).toHaveBeenCalledExactlyOnceWith("F-0010");
  });

  it("has no feature jump for an item without a feature", async () => {
    await mountAttention({ trackerListNeedsAttention: listOf([unassigned, cleanup]) });

    expect(has("attention-feature-link")).toBe(false);
  });

  it("jumps from an unassigned branch to the Unassigned screen, highlighting it", async () => {
    // PT checked the Unassigned screen it landed on; unassigned.test.ts covers the highlight and
    // tracker-view.test.ts the route that carries it.
    const { context } = await mountAttention({ trackerListNeedsAttention: listOf([unassigned]) });

    const link = testid("attention-unassigned-link");
    expect(link.getAttribute("aria-label")).toBe("Show feature/lonely in Unassigned");
    expect(text(link)).toBe("Unassigned");
    await click(link);

    expect(context.navigate).toHaveBeenCalledExactlyOnceWith("unassigned", {
      highlight: { repositoryId: "repo-backend", branchName: "feature/lonely" },
    });
  });

  it("shows the detail as text, never as HTML", async () => {
    await mountAttention({
      trackerListNeedsAttention: listOf([{ ...partial, detail: "<b>bold</b> branch" }]),
    });

    const detail = testid("attention-detail");
    expect(text(detail)).toBe("<b>bold</b> branch");
    expect(q("b", detail)).toBeNull();
  });

  it("keeps an unchanged item's nodes on a background reload", async () => {
    const { raw } = await mountAttention({
      trackerListNeedsAttention: listOf([partial, suggestionItem(7)]),
    });
    const [first, second] = items();
    const accept = buttonIn(suggestionRow(7), "accept-suggestion");
    accept.focus();

    await raw.reload?.();
    await flush();

    expect(items()[0]).toBe(first);
    expect(items()[1]).toBe(second);
    expect(document.activeElement).toBe(accept);
  });
});

describe("the states", () => {
  it("shows a loading state, then the list", async () => {
    const answer = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    await mountAttention({ trackerListNeedsAttention: () => answer.promise });

    const loading = testid("attention-loading");
    expect(text(loading)).toContain("Loading what needs attention");
    answer.resolve(ok([partial]));
    await flush();

    expect(has("attention-loading")).toBe(false);
    expect(items()).toHaveLength(1);
  });

  it("shows a failed load as an error, never as an empty list, and retries", async () => {
    const { fake } = await mountAttention({
      trackerListNeedsAttention: async () => failure("Store is closed."),
    });

    const error = testid("attention-error");
    expect(text(error)).toContain("Could not load what needs attention");
    expect(text(error)).toContain("Store is closed.");
    expect(has("attention-empty")).toBe(false);

    fake.trackerListNeedsAttention.mockResolvedValue(ok([partial]));
    await click(get("button", error));
    expect(items()).toHaveLength(1);
    expect(has("attention-error")).toBe(false);
  });

  it("keeps the last list under a banner when a reload fails", async () => {
    const { fake, raw } = await mountAttention({ trackerListNeedsAttention: listOf([partial]) });
    fake.trackerListNeedsAttention.mockResolvedValue(failure("Store is closed."));

    await raw.reload?.();
    await flush();

    expect(text(testid("attention-reload-error"))).toContain(
      "Could not reload what needs attention; showing the last list loaded",
    );
    expect(items()).toHaveLength(1);
  });

  it("says nothing needs attention when the list is empty", async () => {
    await mountAttention();

    expect(text(testid("attention-empty"))).toContain("Nothing needs attention");
    expect(text(testid("attention-empty"))).toContain(
      "No problems, suggestions or gaps right now.",
    );
  });
});

// PT stores/attention/attention-store.test.ts: the list half (the count is the view's).
describe("loading the list", () => {
  it("loads the open workspace's items", async () => {
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([attentionItem("one"), attentionItem("two")]),
    });

    expect(fake.trackerListNeedsAttention).toHaveBeenCalledExactlyOnceWith({
      workspace: "workspace-default",
    });
    expect(all('[data-testid="attention-detail"]').map((node) => text(node))).toEqual([
      "one",
      "two",
    ]);
  });

  it("loads every workspace's items, unscoped, while the settings are unread", async () => {
    const { fake } = await mountAttention({}, { settings: false });

    expect(fake.trackerListNeedsAttention).toHaveBeenCalledExactlyOnceWith();
  });

  it("drops an answer still on its way once the screen is dropped for a workspace switch", async () => {
    const answer = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    const { raw } = await mountAttention({ trackerListNeedsAttention: () => answer.promise });

    raw.dispose?.();
    answer.resolve(ok([attentionItem("old workspace")]));
    await flush();

    expect(items()).toEqual([]);
  });

  it("drops an answer asked for in a workspace that is no longer open", async () => {
    const answer = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    const { fake, view } = await mountAttention({
      trackerListNeedsAttention: () => answer.promise,
    });
    fake.trackerGetSettings.mockResolvedValue(
      ok({ openWorkspaceId: "workspace-other" } as Tracker.AppSettings),
    );
    fake.trackerListWorkspaces.mockResolvedValue(
      ok([DEFAULT_WORKSPACE, { id: "workspace-other", name: "Other" }]),
    );
    await view.read();

    answer.resolve(ok([attentionItem("old workspace")]));
    await flush();

    expect(items()).toEqual([]);
  });

  it("writes only the latest load's answer", async () => {
    const first = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    const second = deferred<Result<Tracker.NeedsAttentionItem[]>>();
    const answers = [first.promise, second.promise];
    const { raw } = await mountAttention({
      trackerListNeedsAttention: () => answers.shift() ?? Promise.resolve(ok([])),
    });
    void raw.reload?.();
    second.resolve(ok([attentionItem("new")]));
    await flush();
    first.resolve(ok([attentionItem("old")]));
    await flush();

    expect(all('[data-testid="attention-detail"]').map((node) => text(node))).toEqual(["new"]);
  });
});

describe("suggestions in place", () => {
  it("offers accept and dismiss on suggestions and on an unassigned branch’s suggestions", async () => {
    await mountAttention({ trackerListNeedsAttention: listOf([suggestionItem(7), unassigned]) });

    const rows = all('[data-testid="attention-suggestion"]');
    expect(rows.map((row) => row.dataset.suggestionId)).toEqual(["7", "21", "22"]);
    for (const row of rows) {
      expect(has("accept-suggestion", row)).toBe(true);
      expect(has("dismiss-suggestion", row)).toBe(true);
    }
    // A suggestion item shows its evidence once, under its detail, without a card that repeats it.
    expect(text(testid("suggestion-evidence", rows[0]))).toBe("Same PR title · Medium");
    expect(text(rows[0])).not.toContain("into F-0001 as main");
    expect(rows[0]?.classList.contains("tracker-suggestion--card")).toBe(false);
    expect(buttonIn(rows[0] as HTMLElement, "accept-suggestion").getAttribute("aria-label")).toBe(
      "Accept: feature/orphan into F-0001 as main",
    );
    // Rows of an unassigned branch keep their card and their own evidence detail.
    expect(rows[1]?.classList.contains("tracker-suggestion--card")).toBe(true);
    expect(text(rows[1])).toContain("Link into F-0001 as main");
    expect(text(testid("suggestion-evidence", rows[1]))).toContain(
      "Same PR title as feature/login",
    );
    expect(buttonIn(rows[1] as HTMLElement, "accept-suggestion").getAttribute("aria-label")).toBe(
      "Accept: feature/lonely into F-0001 as main",
    );
    expect(buttonIn(rows[1] as HTMLElement, "dismiss-suggestion").getAttribute("aria-label")).toBe(
      "Dismiss: feature/lonely into F-0001 as main",
    );
  });

  it("accepts, then reloads the list and the view (count, matrix, open feature)", async () => {
    const { fake, reloadSettings } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7)]),
    });
    const attentionCalls = fake.trackerListNeedsAttention.mock.calls.length;
    fake.trackerListNeedsAttention.mockResolvedValue(ok([]));

    await click(buttonIn(suggestionRow(7), "accept-suggestion"));

    expect(fake.trackerAcceptSuggestion).toHaveBeenCalledExactlyOnceWith(7);
    expect(fake.trackerListNeedsAttention.mock.calls.length).toBe(attentionCalls + 1);
    expect(reloadSettings).toHaveBeenCalledOnce();
    expect(has("attention-empty")).toBe(true);
    const announcement = testid("attention-announcement");
    expect(text(announcement)).toBe("Suggestion accepted.");
    // Read out, not shown, so a success doesn't push the list down.
    expect(announcement.classList.contains("sr-only")).toBe(true);
    expect(announcement.getAttribute("role")).toBe("status");
  });

  it("dismisses, then has the view reload every screen", async () => {
    const { fake, reloadSettings } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7)]),
    });

    await click(buttonIn(suggestionRow(7), "dismiss-suggestion"));

    expect(fake.trackerDismissSuggestion).toHaveBeenCalledExactlyOnceWith(7);
    expect(reloadSettings).toHaveBeenCalledOnce();
    expect(text(testid("attention-announcement"))).toBe("Suggestion dismissed.");
  });

  it("shows a failed dismiss next to its item, keeps the item and does not reload", async () => {
    const { fake, reloadSettings } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7), unassigned]),
      trackerDismissSuggestion: async () => failure("disk full"),
    });
    const attentionCalls = fake.trackerListNeedsAttention.mock.calls.length;

    await click(buttonIn(suggestionRow(21), "dismiss-suggestion"));

    expect(text(testid("suggestion-error", suggestionRow(21)))).toBe("Couldn't dismiss: disk full");
    expect(testid("suggestion-error", suggestionRow(21)).getAttribute("role")).toBe("status");
    expect(text(testid("suggestion-error", suggestionRow(7)))).toBe("");
    expect(all('[data-testid="attention-suggestion"]')).toHaveLength(3);
    expect(fake.trackerListNeedsAttention.mock.calls.length).toBe(attentionCalls);
    expect(reloadSettings).not.toHaveBeenCalled();
    expect(text(testid("attention-announcement"))).toBe("");
  });

  it("says a vanished suggestion is gone and reloads the list", async () => {
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7)]),
      trackerAcceptSuggestion: async () =>
        failure("No suggestion 7.", { kind: "not-found", entity: "suggestion", id: "7" }),
    });
    const attentionCalls = fake.trackerListNeedsAttention.mock.calls.length;

    await click(buttonIn(suggestionRow(7), "accept-suggestion"));

    expect(fake.trackerListNeedsAttention.mock.calls.length).toBe(attentionCalls + 1);
    expect(text(testid("suggestion-error", suggestionRow(7)))).toBe(
      "This suggestion is gone; the list was reloaded.",
    );
    expect(text(testid("attention-announcement"))).toBe("");
  });

  it("keeps the error on screen when the reload took the item away, and moves focus to the heading", async () => {
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7)]),
      trackerDismissSuggestion: async () =>
        failure("Suggestion 7 was already accepted.", { kind: "conflict" }),
    });
    fake.trackerListNeedsAttention.mockResolvedValue(ok([]));

    const dismiss = buttonIn(suggestionRow(7), "dismiss-suggestion");
    dismiss.focus();
    expect(document.activeElement).toBe(dismiss);
    await click(dismiss);

    expect(has("attention-suggestion")).toBe(false);
    const region = testid("attention-orphaned-region");
    expect(region.getAttribute("role")).toBe("status");
    expect(text(testid("attention-orphaned-errors", region))).toBe(
      "Couldn't dismiss: Suggestion 7 was already accepted. The list was reloaded.",
    );
    expect(document.activeElement).toBe(testid("attention-heading"));
  });

  it("keeps the live region for removed items rendered while it is empty", async () => {
    await mountAttention({ trackerListNeedsAttention: listOf([suggestionItem(7)]) });

    const region = testid("attention-orphaned-region");
    expect(region.getAttribute("role")).toBe("status");
    expect(text(region)).toBe("");
    expect(testid("attention-heading").getAttribute("tabindex")).toBe("-1");
  });

  it("drops errors of suggestions a later reload no longer lists", async () => {
    const { fake, raw } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7), unassigned]),
      trackerDismissSuggestion: async () => failure("disk full"),
    });
    await click(buttonIn(suggestionRow(21), "dismiss-suggestion"));
    expect(text(testid("suggestion-error", suggestionRow(21)))).toBe("Couldn't dismiss: disk full");

    // A poll or refresh reload that no longer lists 21.
    fake.trackerListNeedsAttention.mockResolvedValue(ok([suggestionItem(7)]));
    await raw.reload?.();
    await flush();

    expect(has("attention-orphaned-errors")).toBe(false);
  });

  it("clears errors of removed items when another action starts", async () => {
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7), unassigned]),
      trackerDismissSuggestion: async () =>
        failure("Suggestion 7 was already accepted.", { kind: "conflict" }),
    });
    fake.trackerListNeedsAttention.mockResolvedValue(ok([unassigned]));
    await click(buttonIn(suggestionRow(7), "dismiss-suggestion"));
    expect(has("attention-orphaned-errors")).toBe(true);

    await click(buttonIn(suggestionRow(21), "accept-suggestion"));

    expect(has("attention-orphaned-errors")).toBe(false);
  });

  it("sends one write for a double accept on the same suggestion", async () => {
    const answer = deferred<Result<Tracker.AcceptedSuggestion>>();
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7)]),
      trackerAcceptSuggestion: () => answer.promise,
    });

    // The second click lands before any redraw could disable the button: only the guard stops it.
    const accept = buttonIn(suggestionRow(7), "accept-suggestion");
    accept.click();
    accept.disabled = false;
    accept.click();
    answer.resolve(failure("disk full"));
    await flush();

    expect(fake.trackerAcceptSuggestion).toHaveBeenCalledExactlyOnceWith(7);
  });

  it("announces a write that worked even when the reload after it fails", async () => {
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7)]),
    });
    fake.trackerListNeedsAttention.mockResolvedValue(failure("Store is closed."));

    await click(buttonIn(suggestionRow(7), "accept-suggestion"));

    expect(text(testid("attention-announcement"))).toBe("Suggestion accepted.");
    expect(text(testid("attention-reload-error"))).toContain("Store is closed.");
    expect(buttonIn(suggestionRow(7), "accept-suggestion").disabled).toBe(false);
  });

  it("disables the buttons while a write runs", async () => {
    const answer = deferred<Result<Tracker.GroupingSuggestion>>();
    await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7), unassigned]),
      trackerDismissSuggestion: () => answer.promise,
    });

    await click(buttonIn(suggestionRow(7), "dismiss-suggestion"));

    const row = suggestionRow(7);
    expect(buttonIn(row, "accept-suggestion").disabled).toBe(true);
    expect(buttonIn(row, "dismiss-suggestion").disabled).toBe(true);
    expect(buttonIn(suggestionRow(21), "accept-suggestion").disabled).toBe(false);

    answer.resolve(failure("disk full"));
    await flush();

    expect(buttonIn(suggestionRow(7), "accept-suggestion").disabled).toBe(false);
  });

  it("disables the other suggestions of the same branch while a write runs", async () => {
    const answer = deferred<Result<Tracker.AcceptedSuggestion>>();
    const { fake } = await mountAttention({
      trackerListNeedsAttention: listOf([suggestionItem(7), unassigned]),
      trackerAcceptSuggestion: () => answer.promise,
    });

    await click(buttonIn(suggestionRow(21), "accept-suggestion"));

    const sibling = suggestionRow(22);
    expect(buttonIn(sibling, "accept-suggestion").disabled).toBe(true);
    expect(buttonIn(sibling, "dismiss-suggestion").disabled).toBe(true);
    expect(buttonIn(suggestionRow(7), "accept-suggestion").disabled).toBe(false);
    const accept = buttonIn(sibling, "accept-suggestion");
    accept.disabled = false;
    await click(accept);
    expect(fake.trackerAcceptSuggestion).toHaveBeenCalledExactlyOnceWith(21);

    answer.resolve(failure("disk full"));
    await flush();

    expect(buttonIn(suggestionRow(22), "accept-suggestion").disabled).toBe(false);
  });
});

describe("in Arabic", () => {
  it("draws the words in Arabic, counts in Arabic digits and keeps names left to right", async () => {
    const fake = fakeApi({ trackerListNeedsAttention: listOf([unassigned]) });
    const view = fakeSettings(fake);
    await view.read();
    const screen = createAttentionScreen(
      {
        api: fake as unknown as TrackerViewApi,
        language: "ar",
        openFeature: vi.fn(),
        navigate: vi.fn(),
        settings: () => view.state.snapshot,
        settingsError: () => undefined,
        reloadSettings: vi.fn(async () => {}),
        replaceFeatureRef: vi.fn(),
        actions: emptyActionHub(),
        replaceRoute: vi.fn(),
        openSettings: vi.fn(),
      },
      { screen: "attention" },
    );
    mounted = screen;
    document.body.append(screen.element);
    await flush();

    expect(text(testid("attention-heading"))).toBe("يحتاج إلى انتباه");
    const heading = get('[data-testid="attention-group"] h2');
    expect(text(heading)).toContain("١");
    expect(text(heading)).not.toMatch(/[0-9]/);
    const place = all('[data-testid="attention-place"] > *');
    expect(place.map((part) => [text(part), part.dir])).toEqual([
      ["backend", "ltr"],
      ["feature/lonely", "ltr"],
    ]);
  });
});
