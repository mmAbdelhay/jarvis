// @vitest-environment jsdom
//
// The feature page (P3 T3; catalog §4.5). Every in-scope case of PT views/feature/
// feature-view.test.ts, feature-corrections.test.ts and stores/feature/feature-store.test.ts,
// against the createElement screen. PT mounted the whole app; here the screen mounts alone with
// the view's side of its context faked as matrix.test.ts does: `reloadSettings` is the view's
// reload (settings, then every mounted screen, this one included), so PT's "reloads the feature
// and the matrix" reads as one getFeature call more and one view reload more. PT's router moves
// are the context's: `navigate`, and `replaceFeatureRef` for the address a write moved.
// Not here (P4): feature-send, feature-conflicts and feature-stack-actions.
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { emptyActionHub } from "./__fixtures__/action-fixtures.js";
import { featureSummary, repository, unassignedBranch } from "./__fixtures__/fake-tracker.js";
import {
  commit,
  detailMember,
  MOBILE,
  PORTAL,
  richDetail,
  richReport,
} from "./__fixtures__/feature-fixtures.js";
import { createFeatureScreen, type FeatureApi } from "./feature.js";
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

const DEFAULT_WORKSPACE: Tracker.Workspace = { id: "workspace-default", name: "Default" };
const ENVIRONMENTS: Tracker.Environment[] = [
  { name: "dev", order: 0 },
  { name: "uat", order: 1 },
  { name: "master", order: 2 },
];

type SettingsApi = Pick<
  TrackerViewApi,
  | "trackerGetSettings"
  | "trackerListWorkspaces"
  | "trackerListRepositories"
  | "trackerListEnvironments"
>;
type FakeApi = FeatureApi & SettingsApi;

function fakeApi(over: Partial<FakeApi> = {}) {
  return {
    trackerGetSettings: vi.fn<FakeApi["trackerGetSettings"]>(
      over.trackerGetSettings ?? (async () => ok({ openWorkspaceId: null } as Tracker.AppSettings)),
    ),
    trackerListWorkspaces: vi.fn<FakeApi["trackerListWorkspaces"]>(
      over.trackerListWorkspaces ?? (async () => ok([DEFAULT_WORKSPACE])),
    ),
    trackerListRepositories: vi.fn<FakeApi["trackerListRepositories"]>(
      over.trackerListRepositories ?? (async () => ok([repository(), PORTAL, MOBILE])),
    ),
    trackerListEnvironments: vi.fn<FakeApi["trackerListEnvironments"]>(
      over.trackerListEnvironments ?? (async () => ok(structuredClone(ENVIRONMENTS))),
    ),
    trackerGetFeature: vi.fn<FakeApi["trackerGetFeature"]>(
      over.trackerGetFeature ?? (async () => ok(richDetail())),
    ),
    trackerGetFeatureStatus: vi.fn<FakeApi["trackerGetFeatureStatus"]>(
      over.trackerGetFeatureStatus ?? (async () => ok(richReport())),
    ),
    // Writes succeed by default with a plausible answer (PT fake-tracker).
    trackerUpdateFeature: vi.fn<FakeApi["trackerUpdateFeature"]>(
      over.trackerUpdateFeature ?? (async (reference) => ok(featureSummary({ id: reference }))),
    ),
    trackerLink: vi.fn<FakeApi["trackerLink"]>(
      over.trackerLink ??
        (async (member, feature, role) =>
          ok({
            featureId: feature,
            repositoryId: "repo-backend",
            branchName: member.slice(member.lastIndexOf(":") + 1),
            role,
            forEnvironment: null,
            sourceBranch: null,
            parentBranch: null,
            source: "manual" as const,
            linkedAt: "2026-11-03T10:00:00.000Z",
          })),
    ),
    trackerUnlink: vi.fn<FakeApi["trackerUnlink"]>(
      over.trackerUnlink ??
        (async (_member, feature) =>
          ok({ feature: featureSummary({ id: feature }), removed: true })),
    ),
    trackerAcceptSuggestion: vi.fn<FakeApi["trackerAcceptSuggestion"]>(
      over.trackerAcceptSuggestion ??
        (async () =>
          failure("Not stubbed", { kind: "other" }) as Result<Tracker.AcceptedSuggestion>),
    ),
    trackerDismissSuggestion: vi.fn<FakeApi["trackerDismissSuggestion"]>(
      over.trackerDismissSuggestion ??
        (async () =>
          failure("Not stubbed", { kind: "other" }) as Result<Tracker.GroupingSuggestion>),
    ),
    trackerArchiveFeature: vi.fn<FakeApi["trackerArchiveFeature"]>(
      over.trackerArchiveFeature ??
        (async (reference) => ok(featureSummary({ id: reference, state: "archived" }))),
    ),
    trackerSetHold: vi.fn<FakeApi["trackerSetHold"]>(
      over.trackerSetHold ??
        (async (reference, environment, note = "") =>
          ok(
            featureSummary({
              id: reference,
              holds: [{ environment, note, createdAt: "2026-11-03T10:00:00.000Z" }],
            }),
          )),
    ),
    trackerReleaseHold: vi.fn<FakeApi["trackerReleaseHold"]>(
      over.trackerReleaseHold ??
        (async (reference) => ok({ feature: featureSummary({ id: reference }), released: true })),
    ),
    trackerListUnassigned: vi.fn<FakeApi["trackerListUnassigned"]>(
      over.trackerListUnassigned ?? (async () => ok([])),
    ),
  };
}

type Fake = ReturnType<typeof fakeApi>;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

/** The view's settings read (tracker-view.ts), as matrix.test.ts fakes it. */
function fakeSettings(fake: Fake) {
  const state: { snapshot?: TrackerSettingsSnapshot; error?: Tracker.TrackerError } = {};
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
    const environments = await (open === undefined
      ? fake.trackerListEnvironments()
      : fake.trackerListEnvironments(open.id));
    if (!environments.ok) return;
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

let mounted: (TrackerScreen & { context: ScreenContext }) | undefined;

type MountOptions = { language?: "ar" | "en" };

async function mountFeature(
  reference = "F-0001",
  over: Partial<FakeApi> = {},
  options: MountOptions = {},
) {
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
    settingsError: () => view.state.error,
    reloadSettings,
    replaceFeatureRef: vi.fn(),
    actions: emptyActionHub(),
    replaceRoute: vi.fn(),
    openSettings: vi.fn(),
  };
  raw = createFeatureScreen(context, { screen: "feature", ref: reference });
  mounted = { ...raw, context };
  document.body.append(raw.element);
  await flush();
  return { fake, raw, context, reloadSettings, root: raw.element };
}

/** PT feature-corrections.test.ts opened an active feature by default. */
const ACTIVE = (): Tracker.FeatureDetail => richDetail({ state: "active", doneAt: null });
const mountActive = (over: Partial<FakeApi> = {}, detail: Tracker.FeatureDetail = ACTIVE()) =>
  mountFeature("F-0001", { trackerGetFeature: async () => ok(detail), ...over });

afterEach(() => {
  mounted?.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
});

const q = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector<E>(selector);
const get = <E extends Element = HTMLElement>(selector: string, root: ParentNode = document): E => {
  const found = root.querySelector<E>(selector);
  if (found === null) throw new Error(`missing ${selector}`);
  return found;
};
const byTestId = (id: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const testid = (id: string, root: ParentNode = document): HTMLElement =>
  get(`[data-testid="${id}"]`, root);
const has = (id: string, root: ParentNode = document): boolean =>
  q(`[data-testid="${id}"]`, root) !== null;
const text = (node: Element): string => (node.textContent ?? "").replace(/\s+/g, " ").trim();

const article = (): HTMLElement => get("article");
const panel = (environment: string): HTMLElement =>
  get(`[data-testid="environment-panel"][data-environment="${environment}"]`);
const part = (environment: string, repositoryId: string): HTMLElement =>
  get(`[data-testid="repository-part"][data-repository-id="${repositoryId}"]`, panel(environment));
const section = (key: string, root: ParentNode = document): HTMLElement =>
  get(`[data-testid="counted-section"][data-panel-key="${key}"]`, root);
const toggleOf = (key: string, root: ParentNode = document): HTMLButtonElement =>
  get<HTMLButtonElement>('[data-testid="section-toggle"]', section(key, root));
const member = (repositoryId: string, branch: string): HTMLElement =>
  get(
    `[data-testid="member-group"][data-repository-id="${repositoryId}"] [data-testid="member"][data-branch="${CSS.escape(branch)}"]`,
  );
const holdRow = (environment: string): HTMLElement =>
  get(`[data-testid="hold-row"][data-environment="${environment}"]`);
const suggestionItem = (id: number): HTMLElement =>
  get(`[data-testid="suggestion"][data-suggestion-id="${id}"]`);
const announcement = (): string => text(testid("feature-announcement"));
const disabled = (node: HTMLElement): boolean => (node as HTMLButtonElement).disabled;

async function click(node: HTMLElement): Promise<void> {
  node.click();
  await flush();
}
async function submit(form: HTMLElement): Promise<void> {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
}
async function type(node: HTMLElement, value: string): Promise<void> {
  (node as HTMLInputElement).value = value;
  node.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
}
async function tick(node: HTMLElement, checked: boolean): Promise<void> {
  const box = node as HTMLInputElement;
  if (box.type === "radio" && checked) {
    box.click();
  } else {
    box.checked = checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }
  await flush();
}
async function choose(node: HTMLElement, value: string): Promise<void> {
  (node as HTMLSelectElement).value = value;
  node.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
}

// The confirmation is a createModal dialog beside the article.
const dialog = (): HTMLElement | null => {
  const found = q('[data-testid="confirm-dialog"]');
  return found?.closest("[hidden]") === null ? found : null;
};
async function clickInDialog(id: "confirm-action" | "confirm-cancel"): Promise<void> {
  const button = dialog()?.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (button === null || button === undefined) throw new Error(`no ${id} in an open dialog`);
  await click(button);
}

/** Counts the reloads a write triggers. */
const callCounts = (fake: Fake, reloadSettings: ReturnType<typeof vi.fn>) => ({
  feature: fake.trackerGetFeature.mock.calls.length,
  view: reloadSettings.mock.calls.length,
});
function expectReloaded(
  fake: Fake,
  reloadSettings: ReturnType<typeof vi.fn>,
  before: ReturnType<typeof callCounts>,
): void {
  expect(fake.trackerGetFeature.mock.calls.length).toBe(before.feature + 1);
  // The view's reload: the settings, the attention count and every screen, the matrix included.
  expect(reloadSettings.mock.calls.length).toBe(before.view + 1);
}

// --- feature-view.test.ts ----------------------------------------------------------------------

describe("the feature header", () => {
  it("shows id, title, kind with its guess, done state, targets, origin, holds and notes", async () => {
    await mountFeature();
    const header = testid("feature-header");

    expect(text(get("h1", header))).toContain("F-0001");
    expect(text(get("h1", header))).toContain("Login page");
    expect(text(testid("feature-kind", header))).toContain("Bug");
    expect(text(testid("feature-kind", header))).toContain("guessed");
    expect(text(testid("feature-state", header))).toMatch(/^Done since .+/);
    expect(text(testid("feature-targets", header))).toBe("dev, uat, staging, master");
    expect(text(testid("feature-origin", header))).toBe("dev");
    const hold = get('[data-testid="hold-row"][data-environment="master"]', header);
    expect(text(hold)).toContain("master");
    expect(text(hold)).toContain("Waiting for QA sign-off");
    expect(text(testid("feature-notes", header))).toBe("Ship with the mobile part.");
  });

  it("says all environments, no holds and no notes plainly", async () => {
    await mountFeature("F-0001", {
      trackerGetFeature: async () =>
        ok(
          richDetail({
            targetEnvironments: "all",
            holds: [],
            notes: "",
            state: "active",
            doneAt: null,
            kindGuessed: false,
          }),
        ),
    });
    const header = testid("feature-header");

    expect(text(testid("feature-targets", header))).toBe("All environments");
    expect(text(testid("feature-state", header))).toBe("Active");
    expect(text(testid("feature-kind", header))).not.toContain("guessed");
    expect(has("feature-hold", header)).toBe(false);
    expect(byTestId("hold-release", header)).toHaveLength(0);
    expect(text(header)).toContain("No notes");
  });

  it("shows an unknown origin as muted words, not as a branch name", async () => {
    await mountFeature("F-0001", {
      trackerGetFeature: async () => ok(richDetail({ originBase: null })),
    });
    const origin = testid("feature-origin");

    expect(text(origin)).toBe("Unknown");
    expect(origin.classList).toContain("tracker-feature-muted");
    expect(origin.querySelector('[dir="ltr"]')).toBeNull();
  });

  it("links back to the matrix", async () => {
    const { context } = await mountFeature();

    await click(testid("back-to-matrix"));

    expect(context.navigate).toHaveBeenCalledExactlyOnceWith("matrix");
  });

  it("shows the survivor of a merged ref and says so", async () => {
    await mountFeature("F-3");

    expect(text(get("h1"))).toContain("F-0001");
    expect(text(testid("feature-reference"))).toBe("F-3 was merged into F-0001.");
  });
});

describe("the members", () => {
  it("groups members by repo in the feature’s repo order, a repo with no branch included", async () => {
    await mountFeature();
    const groups = byTestId("member-group");

    expect(groups.map((group) => group.dataset.repositoryId)).toEqual([
      "repo-backend",
      "repo-portal",
      "repo-mobile",
    ]);
    expect(text(get("h3", groups[0]))).toContain("acme/backend");
    expect(text(groups[2] as HTMLElement)).toContain("No branch here yet");
  });

  it("says a feature with no members has none, and still offers to link a branch", async () => {
    const empty = richDetail({ members: [], repositoryIds: [], extraRepositoryIds: [] });
    await mountFeature("F-0001", { trackerGetFeature: async () => ok(empty) });

    expect(text(testid("members-empty"))).toBe(
      "No members: link a branch, or archive this feature.",
    );
    expect(byTestId("member-group")).toHaveLength(0);
    expect(has("link-branch-open")).toBe(true);
  });

  it("drops the archive advice for an archived feature with no members", async () => {
    const empty = richDetail({ state: "archived", members: [], repositoryIds: [] });
    await mountFeature("F-0001", { trackerGetFeature: async () => ok(empty) });

    expect(text(testid("members-empty"))).toBe("No members.");
    expect(has("link-branch-open")).toBe(false);
  });

  it("has no empty-members line when the feature has members", async () => {
    await mountFeature();

    expect(has("members-empty")).toBe(false);
  });

  it("shows each member’s branch, role and source", async () => {
    await mountFeature();
    const members = byTestId(
      "member",
      get('[data-testid="member-group"][data-repository-id="repo-backend"]'),
    );

    expect(members.map((each) => each.dataset.branch)).toEqual([
      "feature/login",
      "feature/login-uat",
      "feature/login-api",
    ]);
    expect(text(testid("member-role", members[0]))).toBe("Main");
    expect(text(testid("member-role", members[1]))).toBe("Copy for uat of feature/login");
    expect(text(testid("member-role", members[2]))).toBe("Stack on feature/login");
    expect(text(testid("member-source", members[0]))).toBe("Auto");
    expect(text(testid("member-source", members[1]))).toBe("Manual");
  });

  it("shows each member’s short head SHA and marks a deleted branch", async () => {
    await mountFeature();
    const main = member("repo-backend", "feature/login");
    const deleted = member("repo-backend", "feature/login-api");
    const untracked = member("repo-portal", "feature/login");

    expect(text(testid("member-head", main))).toBe("1234567");
    expect(testid("member-head", main).title).toBe("1234567890abcdef1234567890abcdef12345678");
    expect(has("member-deleted", main)).toBe(false);
    expect(text(testid("member-head", deleted))).toBe("fedcba9");
    expect(text(testid("member-deleted", deleted))).toBe("Deleted");
    expect(has("member-head", untracked)).toBe(false);
  });

  it("lists a member’s PRs with number, state, title, base, flags, head and the link as text", async () => {
    await mountFeature();
    const main = member("repo-backend", "feature/login");
    const pullRequests = byTestId("member-pull-request", main);

    expect(pullRequests).toHaveLength(2);
    const open = pullRequests[0] as HTMLElement;
    expect(text(open)).toContain("#12");
    expect(text(open)).toContain("Open");
    expect(text(open)).toContain("Login page");
    expect(text(open)).toContain("dev");
    expect(text(open)).toContain("abcdef0");
    expect(byTestId("pull-request-flag", open).map(text)).toEqual([
      "draft",
      "conflict",
      "checks failing",
      "changes requested",
    ]);
    expect(text(testid("pull-request-url", open))).toBe("https://github.com/acme/backend/pull/12");
    expect(open.querySelector("a")).toBeNull();
    expect(text(pullRequests[1] as HTMLElement)).toContain("Merged");
    expect(byTestId("pull-request-flag", pullRequests[1])).toHaveLength(0);
  });

  it("explains why each member is there, with kind, confidence, source, detail and date", async () => {
    await mountFeature();
    const evidence = section("evidence:repo-backend:feature/login-uat");

    expect(text(testid("section-count", evidence))).toBe("(2)");
    const items = byTestId("evidence", evidence);
    expect(items).toHaveLength(2);
    expect(text(items[0] as HTMLElement)).toContain("Environment suffix in the name");
    expect(text(items[0] as HTMLElement)).toContain("Strong");
    expect(text(items[0] as HTMLElement)).toContain("Auto");
    expect(text(items[0] as HTMLElement)).toContain(
      "feature/login-uat is feature/login with the uat suffix",
    );
    expect(items[0]?.querySelector("time")).not.toBeNull();
    expect(text(items[1] as HTMLElement)).toContain("Linked by hand");
    expect(text(items[1] as HTMLElement)).toContain("Manual");
  });
});

describe("the open suggestions", () => {
  it("shows each suggestion, into this feature or away from it, with accept and dismiss", async () => {
    await mountFeature();
    const items = byTestId("suggestion");

    expect(items).toHaveLength(2);
    const [first, second] = items as [HTMLElement, HTMLElement];
    expect(text(first)).toContain("acme/portal");
    expect(text(first)).toContain("feature/login-copy");
    expect(text(first)).toContain("into this feature");
    expect(text(first)).toContain("Same PR title in another repo");
    expect(text(first)).toContain("Medium");
    expect(text(first)).toContain("Same PR title as backend #12");
    expect(text(second)).toContain("into F-0009");
    expect(text(second)).toContain("Weak");
    expect(byTestId("accept-suggestion", first)).toHaveLength(1);
    expect(byTestId("dismiss-suggestion", second)).toHaveLength(1);
    expect(testid("accept-suggestion", first).getAttribute("aria-label")).toBe(
      "Accept: feature/login-copy into F-0001 as main",
    );
  });
});

describe("the environment panels", () => {
  it("has one panel per environment, in the report’s order, each with its rolled-up cell", async () => {
    await mountFeature();
    const panels = byTestId("environment-panel");

    expect(panels.map((each) => each.dataset.environment)).toEqual([
      "dev",
      "uat",
      "staging",
      "master",
      "sandbox",
    ]);
    expect(panels.map((each) => testid("status-badge", each).dataset.status)).toEqual([
      "partial",
      "unknown",
      "missing",
      "blocked-by-stack",
      "not-targeted",
    ]);
    expect(has("drift-badge", panel("uat"))).toBe(true);
  });

  it("breaks each environment down per repo, every status shown with its words", async () => {
    await mountFeature();
    const statuses = byTestId("repository-part").map(
      (each) => testid("status-badge", each).dataset.status,
    );

    expect(new Set(statuses)).toEqual(
      new Set([
        "in",
        "partial",
        "pr-open",
        "blocked-by-stack",
        "missing",
        "held",
        "not-targeted",
        "unknown",
      ]),
    );
    expect(text(part("master", "repo-backend"))).toContain("acme/backend");
    expect(text(part("master", "repo-backend"))).toContain("main");
    expect(text(testid("status-badge", part("dev", "repo-portal")))).toBe("In");
  });

  it("gives each repo part its reason, the unknown and hold ones included", async () => {
    await mountFeature();

    expect(text(testid("part-reason", part("dev", "repo-portal")))).toBe(
      "All of its changes are in the environment branch",
    );
    expect(text(testid("part-reason", part("uat", "repo-portal")))).toBe(
      "Couldn't read feature/login (no-boundary)",
    );
    expect(text(testid("part-hold", part("master", "repo-portal")))).toContain(
      "Waiting for QA sign-off",
    );
    expect(text(panel("sandbox"))).toContain("No repo of this feature has this environment");
  });

  it("lists the PRs into the environment with their flags", async () => {
    await mountFeature();
    const pullRequest = testid("part-pull-request", part("dev", "repo-backend"));

    expect(text(pullRequest)).toContain("#12");
    expect(text(pullRequest)).toContain("Login page");
    expect(text(pullRequest)).toContain("feature/login");
    expect(text(pullRequest)).toContain("draft");
    expect(text(pullRequest)).toContain("conflict");
    expect(text(pullRequest)).toContain("changes requested");
    expect(text(pullRequest)).toContain("https://github.com/acme/backend/pull/12");
  });

  it("says a PR on an `in` part was left open and shows none of its flags", async () => {
    const report = richReport();
    const portal = report.status.environments[0]?.repositories[1];
    if (portal === undefined) throw new Error("the rich report has a dev portal part");
    portal.pullRequests = [
      {
        number: 30,
        title: "Portal leftover",
        url: "https://github.com/acme/portal/pull/30",
        headRef: "feature/login",
        flags: ["draft", "conflict"],
      },
    ];
    await mountFeature("F-0001", { trackerGetFeatureStatus: async () => ok(report) });
    const pullRequest = testid("part-pull-request", part("dev", "repo-portal"));

    expect(text(pullRequest)).toContain("(left open)");
    expect(byTestId("part-pull-request-flag", pullRequest)).toHaveLength(0);
    expect(byTestId("part-pull-request-flag", part("dev", "repo-backend")).length).toBeGreaterThan(
      0,
    );
  });

  it("lists present commits with how each was matched", async () => {
    await mountFeature();
    const present = section("part:dev:repo-backend:present", part("dev", "repo-backend"));
    const matches = byTestId("commit-match", present).map(text);

    expect(text(testid("section-count", present))).toBe("(5)");
    expect(matches).toEqual([
      "same SHA",
      "patch-id, as e200000",
      "PR #12",
      "combined diff, as e400000",
      "patch-id, as e500000, paired through f500000",
    ]);
    expect(text(byTestId("commit-subject", present)[0] as HTMLElement)).toBe("Exact");
    expect(text(present)).toContain("p100000");
  });

  it("lists missing, unknown and carried commits", async () => {
    await mountFeature();
    const backend = part("dev", "repo-backend");

    expect(text(testid("section-count", section("part:dev:repo-backend:missing", backend)))).toBe(
      "(6)",
    );
    const unknown = section("part:dev:repo-backend:unknown", backend);
    expect(text(unknown)).toContain("Merge fix");
    expect(text(unknown)).toContain("merge resolution with no match");
    const carried = section("part:dev:repo-backend:carried", backend);
    expect(text(carried)).toContain("Unrelated dev work");
    expect(text(carried)).toContain("dev");
  });

  it("shows copy drift: behind, only on the copy and unknown commits", async () => {
    await mountFeature();
    const drift = testid("copy-drift", part("uat", "repo-backend"));

    expect(text(drift)).toContain("feature/login-uat");
    expect(text(drift)).toContain("feature/login");
    expect(text(section("drift:uat:repo-backend:feature/login-uat:behind", drift))).toContain(
      "Behind change",
    );
    expect(text(section("drift:uat:repo-backend:feature/login-uat:only-on-copy", drift))).toContain(
      "Copy-only fix",
    );
    expect(text(section("drift:uat:repo-backend:feature/login-uat:unknown", drift))).toContain(
      "empty commit",
    );
  });

  // P4: Send to, Sync copy and the kept-conflict panels are not drawn yet.
  it("draws none of the write actions that come with P4", async () => {
    await mountFeature();

    for (const id of ["send-to-environment", "sync-copy", "stack-merge-next", "stack-rebase"]) {
      expect(has(id)).toBe(false);
    }
  });

  // By their words too, so a P4 button under another test id still shows up here.
  it.each([
    ["en", /^(Send to|Sync copy|Merge next|Rebase)/i],
    ["ar", /^(أرسل إلى|إرسال إلى|زامن|مزامنة|ادمج التالي|دمج التالي|أعد التأسيس|إعادة التأسيس)/],
  ] as const)("draws no P4 button by its words in %s", async (language, words) => {
    await mountFeature("F-0001", {}, { language });
    const labels = [...article().querySelectorAll("button")].map(text);

    expect(labels.length).toBeGreaterThan(0);
    expect(labels.filter((label) => words.test(label))).toEqual([]);
  });
});

describe("other copies", () => {
  it("shows drift that no repo part shows under “Other copies”, and no more", async () => {
    const shown = richReport().copyDrift[0];
    if (shown === undefined) throw new Error("the rich report has a drift");
    const elsewhere = {
      ...shown,
      repositoryId: "repo-portal",
      environment: "qa",
      copyBranch: "feature/login-qa",
      behind: [commit("q1000000", "Not on the qa copy")],
    };
    await mountFeature("F-0001", {
      trackerGetFeatureStatus: async () => ok(richReport({ copyDrift: [shown, elsewhere] })),
    });
    const other = testid("other-copies");

    expect(text(get("h3", other))).toBe("Other copies");
    const copies = byTestId("copy-drift", other);
    expect(copies).toHaveLength(1);
    expect(text(copies[0] as HTMLElement)).toContain("feature/login-qa");
    expect(text(testid("other-copy-place", other))).toBe("acme/portal · qa");
    expect(testid("copy-drift-heading", copies[0]).tagName).toBe("H4");
    expect(
      text(section("drift:other:qa:repo-portal:feature/login-qa:behind", copies[0])),
    ).toContain("Not on the qa copy");
  });

  it("leaves the section out when every drift is in a part", async () => {
    await mountFeature();

    expect(has("other-copies")).toBe(false);
  });
});

describe("the stack panel", () => {
  const stackNode = (branch: string): HTMLElement =>
    get(
      `[data-testid="stack-panel"][data-repository-id="repo-backend"] [data-testid="stack-node"][data-branch="${branch}"]`,
    );

  it("shows the tree with every node’s flags", async () => {
    await mountFeature();
    const stack = get('[data-testid="stack-panel"][data-repository-id="repo-backend"]');

    expect(text(stack)).toContain("acme/backend");
    expect(text(stack)).toContain("feature/login");
    expect(text(stackNode("feature/login-api"))).toContain("Depth 1");
    expect(text(stackNode("feature/login-api"))).toContain("Merged: its commits are on its parent");
    expect(text(stackNode("feature/login-api"))).toContain("On main");
    expect(text(stackNode("feature/login-api"))).toContain("#20");
    expect(text(stackNode("feature/login-ui"))).toContain("Depth 2");
    expect(text(stackNode("feature/login-ui"))).toContain("on feature/login-api");
    expect(text(stackNode("feature/login-ui"))).toContain("Conflict");
    expect(text(stackNode("feature/login-ui"))).toContain(
      "Needs a rebase: the parent's PR #20 was squashed or rebased",
    );
    expect(text(stackNode("feature/login-ui"))).toContain("Not on main");
    expect(text(stackNode("feature/login-ok"))).toContain("Mergeable");
    expect(text(stackNode("feature/login-ok"))).toContain("Merged by PR #22");
    expect(text(stackNode("feature/login-old"))).toContain("Detached");
    expect(text(stackNode("feature/login-old"))).toContain("Abandoned");
    expect(text(stackNode("feature/login-old"))).toContain("Unknown whether on main");
    expect(text(stackNode("feature/login-old"))).toContain("the parent was rewritten");
    expect(text(stackNode("feature/login-old"))).toContain(
      "Couldn't read feature/login-old (no-boundary)",
    );
  });

  it("shows merge order, next mergeable, collapse, warnings and problems, and says the order is leaf-first", async () => {
    await mountFeature();
    const stack = testid("stack-panel");

    expect(byTestId("merge-order-item", stack).map(text)).toEqual([
      "feature/login-ui",
      "feature/login-ok",
    ]);
    expect(text(testid("merge-order-note", stack))).toContain("leaf-first");
    expect(text(testid("next-mergeable", stack))).toContain("feature/login-ok");
    expect(text(testid("stack-collapse", stack))).toContain("Incomplete");
    expect(byTestId("stack-warning", stack).map(text)).toEqual([
      "feature/login has PR #12 open into uat while the stack isn't complete",
    ]);
    expect(byTestId("stack-problem", stack).map(text)).toEqual([
      "feature/login-old builds on feature/gone, which is not a member",
      "Parent cycle: feature/a → feature/b → feature/a",
    ]);
  });

  it("lists nodes in the tree’s order, indented by depth, and names the roots exactly", async () => {
    await mountFeature();
    const stack = get('[data-testid="stack-panel"][data-repository-id="repo-backend"]');
    const nodes = byTestId("stack-node", stack);

    expect(text(testid("stack-root", stack))).toBe("Rooted at feature/login");
    expect(nodes.map((node) => node.dataset.branch)).toEqual([
      "feature/login-api",
      "feature/login-ui",
      "feature/login-ok",
      "feature/login-old",
    ]);
    // Logical, so the indent follows the reading direction in Arabic too.
    expect(nodes.map((node) => node.style.marginInlineStart)).toEqual([
      "1.25rem",
      "2.5rem",
      "1.25rem",
      "0rem",
    ]);
  });

  it("says when no repo has a stack", async () => {
    await mountFeature("F-0001", {
      trackerGetFeatureStatus: async () => ok(richReport({ stackTrees: [] })),
    });

    expect(text(testid("feature-stacks"))).toContain("No stacks");
  });
});

describe("the feature states", () => {
  it("shows a skeleton while the first load runs", async () => {
    const pending = deferred<Result<Tracker.FeatureDetail>>();
    await mountFeature("F-0001", { trackerGetFeature: () => pending.promise });

    expect(has("feature-loading")).toBe(true);
    expect(text(get("h1"))).toBe("Loading F-0001");
    pending.resolve(ok(richDetail()));
    await flush();
    expect(has("feature-loading")).toBe(false);
    expect(has("feature-header")).toBe(true);
  });

  it("says plainly that a feature ref matches nothing", async () => {
    await mountFeature("F-0404", {
      trackerGetFeature: async () =>
        failure("No feature F-0404.", { kind: "not-found", entity: "feature", id: "F-0404" }),
    });
    const alert = get('[role="alert"]', article());

    expect(text(alert)).toContain("No feature matches F-0404");
    expect(text(alert)).toContain("No feature F-0404.");
    expect(alert.querySelector("button")).toBeNull();
    expect(has("feature-header")).toBe(false);
  });

  it("names another missing thing by its entity", async () => {
    await mountFeature("nope:feature/x", {
      trackerGetFeature: async () =>
        failure("No repository nope.", { kind: "not-found", entity: "repository" }),
    });

    expect(text(get('[role="alert"]', article()))).toContain("No repository matches this ref");
  });

  it("names the missing thing in words in Arabic, not by core's token", async () => {
    await mountFeature(
      "nope:feature/x",
      {
        trackerGetFeature: async () =>
          failure("No tracked branch nope.", { kind: "not-found", entity: "tracked branch" }),
      },
      { language: "ar" },
    );
    // The title; core's own message, in English, follows it.
    const title = text(get('[role="alert"] .tracker-error-title', article()));

    expect(title).toContain("فرع متتبَّع");
    expect(title).not.toContain("tracked branch");
  });

  it("shows any other failure with a retry", async () => {
    const { fake } = await mountFeature("F-0001", {
      trackerGetFeature: async () => failure("The store is closed."),
    });
    const alert = get('[role="alert"]', article());
    expect(text(alert)).toContain("The store is closed.");
    fake.trackerGetFeature.mockResolvedValue(ok(richDetail()));

    await click(get("button", alert));

    expect(q('[role="alert"]', article())).toBeNull();
    expect(has("feature-header")).toBe(true);
  });

  it("shows an archived feature’s detail and says its status isn’t computed", async () => {
    await mountFeature("F-0001", {
      trackerGetFeature: async () => ok(richDetail({ state: "archived", doneAt: null })),
      trackerGetFeatureStatus: async () =>
        failure("F-0001 is archived; archived features have no status.", { kind: "conflict" }),
    });

    expect(text(testid("feature-state"))).toBe("Archived");
    expect(byTestId("member-group")).toHaveLength(3);
    expect(text(testid("status-unavailable"))).toContain(
      "Status isn't computed for archived features",
    );
    expect(byTestId("environment-panel")).toHaveLength(0);
    expect(has("stack-panel")).toBe(false);
  });

  it("drops the panels when the open feature reloads archived", async () => {
    const { fake, raw } = await mountFeature();
    expect(byTestId("environment-panel").length).toBeGreaterThan(0);
    fake.trackerGetFeature.mockResolvedValueOnce(
      ok(richDetail({ state: "archived", doneAt: null })),
    );
    fake.trackerGetFeatureStatus.mockResolvedValueOnce(
      failure("F-0001 is archived; archived features have no status.", { kind: "conflict" }),
    );

    await raw.reload?.();
    await flush();

    expect(text(testid("feature-state"))).toBe("Archived");
    expect(byTestId("environment-panel")).toHaveLength(0);
    expect(has("stack-panel")).toBe(false);
    expect(text(testid("status-unavailable"))).toContain(
      "Status isn't computed for archived features",
    );
  });

  it("shows new data when the open feature reloads, without a skeleton in between", async () => {
    const { fake, raw } = await mountFeature();
    const pending = deferred<Result<Tracker.FeatureDetail>>();
    fake.trackerGetFeature.mockReturnValueOnce(pending.promise);

    const reload = raw.reload?.();
    await flush();
    expect(has("feature-loading")).toBe(false);
    expect(text(get("h1"))).toContain("Login page");
    pending.resolve(ok(richDetail({ title: "Login page v2" })));
    await reload;
    await flush();

    expect(text(get("h1"))).toContain("Login page v2");
  });

  // Jarvis (notes.md P3 follow-up): a branch read's reason reaches the renderer with the error.
  it("says a status read found no change set yet, in words, with a retry", async () => {
    await mountFeature("F-0001", {
      trackerGetFeatureStatus: async () =>
        failure('No change set for branch "feature/login": no-boundary.', {
          kind: "other",
          reason: "no-boundary",
        }),
    });
    const alert = get('[role="alert"]', article());

    expect(text(alert)).toContain(
      "No change set yet: no fork point was found, so its own commits can't be told from the rest of its history.",
    );
    // Core's message names the branch the reason is about.
    expect(text(alert)).toContain('No change set for branch "feature/login"');
    expect(alert.querySelector("button")).not.toBeNull();
  });
});

describe("the feature store's loads", () => {
  it("loads the detail and the status report of one feature by ref, side by side", async () => {
    const detail = deferred<Result<Tracker.FeatureDetail>>();
    const { fake } = await mountFeature("acme/backend:feature/login", {
      trackerGetFeature: () => detail.promise,
    });

    expect(fake.trackerGetFeature).toHaveBeenCalledExactlyOnceWith("acme/backend:feature/login");
    expect(fake.trackerGetFeatureStatus).toHaveBeenCalledExactlyOnceWith(
      "acme/backend:feature/login",
    );
    // Loading until both answer.
    expect(has("feature-loading")).toBe(true);
    detail.resolve(ok(richDetail()));
    await flush();
    expect(has("feature-header")).toBe(true);
  });

  it("holds a not-found error and drops the feature it showed before", async () => {
    const { fake, raw } = await mountFeature();
    fake.trackerGetFeature.mockResolvedValueOnce(
      failure("No feature F-0001.", { kind: "not-found", entity: "feature" }),
    );

    await raw.reload?.();
    await flush();

    expect(has("feature-header")).toBe(false);
    expect(text(get('[role="alert"]', article()))).toContain("No feature matches F-0001");
  });

  it("clears the status error once the status reads again", async () => {
    const { fake, raw } = await mountFeature("F-0001", {
      trackerGetFeatureStatus: async () => failure("Changed under you.", { kind: "conflict" }),
    });
    expect(text(testid("status-unavailable"))).toBe("Status couldn't be read: Changed under you.");
    fake.trackerGetFeatureStatus.mockResolvedValue(ok(richReport()));

    await raw.reload?.();
    await flush();

    expect(has("status-unavailable")).toBe(false);
    expect(byTestId("environment-panel").length).toBeGreaterThan(0);
  });

  it("fails the whole load on any other status error", async () => {
    await mountFeature("F-0001", {
      trackerGetFeatureStatus: async () => failure("Disk full", { kind: "other" }),
    });

    expect(has("feature-header")).toBe(false);
    expect(text(get('[role="alert"]', article()))).toContain("Disk full");
  });

  it("keeps the latest feature when an older load answers last", async () => {
    const first = deferred<Result<Tracker.FeatureDetail>>();
    const { fake, raw } = await mountFeature("F-0001", {
      trackerGetFeature: () => first.promise,
    });
    fake.trackerGetFeature.mockResolvedValueOnce(ok(richDetail({ title: "Newer" })));

    await raw.reload?.();
    first.resolve(ok(richDetail({ title: "Older" })));
    await flush();

    expect(text(get("h1"))).toContain("Newer");
  });
});

describe("hostile text", () => {
  it("renders titles, branch names, commit subjects, details and notes from git and GitHub as text", async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const detail = richDetail({
      title: hostile,
      notes: hostile,
      members: [detailMember({ branchName: hostile })],
      evidence: [
        {
          id: 1,
          featureId: "F-0001",
          repositoryId: "repo-backend",
          branchName: hostile,
          source: "auto",
          kind: "pr-base",
          confidence: "strong",
          detail: hostile,
          createdAt: "2026-11-01T10:00:00.000Z",
        },
      ],
      suggestions: [],
      pullRequests: [],
    });
    const report = richReport();
    const backend = report.status.environments[0]?.repositories[0];
    if (backend === undefined) throw new Error("the rich report has a dev backend part");
    backend.missingCommits = [commit("aaaaaaa1", hostile, hostile)];
    await mountFeature("F-0001", {
      trackerGetFeature: async () => ok(detail),
      trackerGetFeatureStatus: async () => ok(report),
    });
    expect(text(get("h1"))).toContain(hostile);
    expect(testid("feature-notes").textContent).toBe(hostile);
    expect(testid("member").dataset.branch).toBe(hostile);
    expect(text(testid("evidence"))).toContain(hostile);
    // One missing commit: a short list, open from the start.
    const missing = section("part:dev:repo-backend:missing", part("dev", "repo-backend"));
    expect(testid("commit-subject", missing).textContent).toBe(hostile);
    expect(article().querySelector("img")).toBeNull();
  });
});

describe("collapsible lists", () => {
  it("shows counts, starts long lists closed and short ones open", async () => {
    await mountFeature();
    const backend = part("dev", "repo-backend");
    const missing = section("part:dev:repo-backend:missing", backend);
    const present = section("part:dev:repo-backend:present", backend);

    expect(toggleOf("part:dev:repo-backend:missing", backend).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(byTestId("commit", missing)).toHaveLength(0);
    expect(toggleOf("part:dev:repo-backend:present", backend).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(byTestId("commit", present)).toHaveLength(5);
  });

  it("toggles with a real button, reachable and usable from the keyboard", async () => {
    await mountFeature();
    const backend = part("dev", "repo-backend");
    const missing = section("part:dev:repo-backend:missing", backend);
    const toggle = toggleOf("part:dev:repo-backend:missing", backend);

    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.type).toBe("button");
    expect(toggle.tabIndex).toBe(0);
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    await click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(byTestId("commit", missing)).toHaveLength(6);
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).not.toBeNull();
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("disables the toggle of an empty list", async () => {
    await mountFeature();

    expect(toggleOf("part:dev:repo-portal:missing", part("dev", "repo-portal")).disabled).toBe(
      true,
    );
  });

  it("keeps panels as the user left them when the feature reloads", async () => {
    const { raw, fake } = await mountFeature();
    const backend = (): HTMLElement => part("dev", "repo-backend");
    await click(toggleOf("part:dev:repo-backend:missing", backend()));
    await click(toggleOf("part:dev:repo-backend:present", backend()));
    // A reload with changed data redraws the panel; its lists stay as they were.
    const report = richReport();
    const changed = report.status.environments[0]?.repositories[0];
    if (changed !== undefined) changed.flags = ["draft"];
    fake.trackerGetFeatureStatus.mockResolvedValue(ok(report));

    await raw.reload?.();
    await flush();

    expect(toggleOf("part:dev:repo-backend:missing", backend()).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(toggleOf("part:dev:repo-backend:present", backend()).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("keeps focus on a toggle whose panel a reload redrew", async () => {
    const { raw, fake } = await mountFeature();
    toggleOf("part:dev:repo-backend:missing", part("dev", "repo-backend")).focus();
    const report = richReport();
    const changed = report.status.environments[0]?.repositories[0];
    if (changed !== undefined) changed.flags = ["draft"];
    fake.trackerGetFeatureStatus.mockResolvedValue(ok(report));

    await raw.reload?.();
    await flush();

    expect(document.activeElement).toBe(
      toggleOf("part:dev:repo-backend:missing", part("dev", "repo-backend")),
    );
  });

  it("leaves an unchanged panel's nodes alone on a background reload", async () => {
    const { raw } = await mountFeature();
    const before = panel("dev");
    const header = get("h1");

    await raw.reload?.();
    await flush();

    expect(panel("dev")).toBe(before);
    expect(get("h1")).toBe(header);
  });

  it("keeps panels across a visit to the matrix and back", async () => {
    const { raw, root } = await mountFeature();
    await click(toggleOf("part:dev:repo-backend:missing", part("dev", "repo-backend")));

    // The view takes the screen out of the pane and puts it back, then reloads it.
    root.remove();
    document.body.append(root);
    await raw.reload?.();
    await flush();

    expect(
      toggleOf("part:dev:repo-backend:missing", part("dev", "repo-backend")).getAttribute(
        "aria-expanded",
      ),
    ).toBe("true");
  });
});

describe("accessibility", () => {
  it("has one h1, labelled sections and a back link in a navigation landmark", async () => {
    await mountFeature();

    expect(article().querySelectorAll("h1")).toHaveLength(1);
    for (const id of [
      "feature-members",
      "feature-suggestions",
      "feature-environments",
      "feature-stacks",
    ]) {
      const region = testid(id);
      expect(region.tagName).toBe("SECTION");
      const labelledBy = region.getAttribute("aria-labelledby") ?? "";
      expect(document.getElementById(labelledBy)?.tagName).toBe("H2");
    }
    expect(testid("back-to-matrix").closest("nav")).not.toBeNull();
  });

  it("never skips a heading level below h2, other copies included", async () => {
    const shown = richReport().copyDrift[0];
    if (shown === undefined) throw new Error("the rich report has a drift");
    await mountFeature("F-0001", {
      trackerGetFeatureStatus: async () =>
        ok(richReport({ copyDrift: [shown, { ...shown, environment: "qa" }] })),
    });
    expect(has("other-copies")).toBe(true);
    const levels = [...article().querySelectorAll("h1, h2, h3, h4, h5, h6")].map((heading) =>
      Number(heading.tagName.slice(1)),
    );

    expect(levels).toContain(6);
    const skips = levels.flatMap((level, i) =>
      i > 0 && level > (levels[i - 1] ?? 0) + 1 ? [`h${levels[i - 1]} → h${level}`] : [],
    );
    expect(skips).toEqual([]);
  });

  it("heads a member’s evidence at h4 under its repo’s h3", async () => {
    await mountFeature();

    expect(section("evidence:repo-backend:feature/login-uat").querySelector("h4")).not.toBeNull();
  });

  it("heads a copy at h5 with its lists at h6 inside a repo part", async () => {
    await mountFeature();
    const drift = testid("copy-drift", part("uat", "repo-backend"));

    expect(testid("copy-drift-heading", drift).tagName).toBe("H5");
    expect(
      section("drift:uat:repo-backend:feature/login-uat:behind", drift).querySelector("h6"),
    ).not.toBeNull();
  });

  it("sets branches, SHAs and repo names left to right", async () => {
    await mountFeature();
    const main = member("repo-backend", "feature/login");

    expect(get('[data-testid="member-branch"]', main).dir).toBe("ltr");
    expect(testid("member-head", main).dir).toBe("ltr");
    expect(get("h3 bdi", get('[data-testid="member-group"]')).dir).toBe("ltr");
  });
});

describe("in Arabic", () => {
  it("words the page in Arabic, keeping names left to right", async () => {
    await mountFeature("F-0001", {}, { language: "ar" });
    const F = MESSAGES.trackerFeatureScreenUi("ar");

    expect(text(testid("back-to-matrix"))).toBe(F.back);
    expect(text(get('[data-testid="feature-members"] h2'))).toBe(F.members);
    expect(text(testid("member-role", member("repo-backend", "feature/login")))).toBe(
      MESSAGES.trackerFeatureUi("ar").roleMain,
    );
    expect(text(testid("status-badge", panel("dev")))).toContain(
      MESSAGES.trackerStatusUi("ar").statusLabel("partial"),
    );
    expect(article().textContent).not.toContain("Members");
  });

  it("writes PR numbers in Arabic digits: members, environment parts and stacks", async () => {
    await mountFeature("F-0001", {}, { language: "ar" });
    const numbers = (nodes: HTMLElement[]): string[] =>
      nodes.flatMap((node) =>
        [...text(node).matchAll(/#[0-9\u0660-\u0669]+/gu)].map(([match]) => match),
      );

    const members = numbers(byTestId("member-pull-request"));
    const parts = numbers(byTestId("part-pull-request"));
    const stacks = numbers(byTestId("stack-node"));
    expect(members).toContain("#١٢");
    expect(parts.length).toBeGreaterThan(0);
    expect(stacks).toContain("#٢٠");
    for (const shown of [...members, ...parts, ...stacks]) expect(shown).not.toMatch(/[0-9]/);
  });
});

// --- feature-corrections.test.ts ---------------------------------------------------------------

describe("editing the header", () => {
  it("sends only the changed fields in one update, then closes, reloads and announces", async () => {
    const { fake, reloadSettings } = await mountActive();
    await click(testid("edit-open"));
    const before = callCounts(fake, reloadSettings);

    await type(testid("edit-title"), "Login screen");
    await tick(testid("edit-kind-hotfix"), true);
    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", {
      title: "Login screen",
      kind: "hotfix",
    });
    expect(has("edit-feature-form")).toBe(false);
    expect(document.activeElement).toBe(testid("edit-open"));
    expect(announcement()).toBe("Saved the changes.");
    // Read out, not shown, so a success doesn't push the page down.
    expect(testid("feature-announcement").classList).toContain("sr-only");
    expect(testid("feature-results").classList).toContain("sr-only");
    expectReloaded(fake, reloadSettings, before);
  });

  it("hides the kind, targets and notes lines while the form edits them", async () => {
    await mountActive();
    expect(has("feature-kind")).toBe(true);

    await click(testid("edit-open"));

    expect(has("feature-kind")).toBe(false);
    expect(has("feature-targets")).toBe(false);
    expect(has("feature-state")).toBe(true);

    await click(testid("edit-cancel"));

    expect(has("feature-kind")).toBe(true);
    expect(has("feature-targets")).toBe(true);
  });

  const untickAll = async (): Promise<void> => {
    await tick(testid("edit-targets-some"), true);
    for (const name of ["dev", "uat", "master"]) {
      await tick(testid(`edit-target-${name}`), false);
    }
  };

  it("narrows the targets in promotion order", async () => {
    const { fake } = await mountActive(
      {},
      richDetail({ state: "active", doneAt: null, targetEnvironments: "all" }),
    );
    await click(testid("edit-open"));

    await untickAll();
    await tick(testid("edit-target-master"), true);
    await tick(testid("edit-target-dev"), true);
    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", {
      targetEnvironments: ["dev", "master"],
    });
  });

  it("can target no environment, and says what that means", async () => {
    const { fake } = await mountActive(
      {},
      richDetail({ state: "active", doneAt: null, targetEnvironments: "all" }),
    );
    await click(testid("edit-open"));

    await untickAll();
    expect(text(testid("edit-targets-none"))).toBe(
      "Targets no environment: status shows not targeted in every environment.",
    );
    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", {
      targetEnvironments: [],
    });
  });

  it("changes the title of a feature that targets no environment", async () => {
    const { fake } = await mountActive(
      {},
      richDetail({ state: "active", doneAt: null, targetEnvironments: [] }),
    );
    await click(testid("edit-open"));

    await type(testid("edit-title"), "Login screen");
    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", {
      title: "Login screen",
    });
  });

  it("sends only what the user changed, even after a reload changed another field", async () => {
    let detail = ACTIVE();
    const { fake } = await mountActive({ trackerGetFeature: async () => ok(detail) });
    await click(testid("edit-open"));
    await type(testid("edit-notes"), "New notes");

    // Grouping renames the feature; a hold set meanwhile reloads it under the open form.
    detail = richDetail({ state: "active", doneAt: null, title: "Auto title" });
    await click(testid("hold-open", holdRow("dev")));
    await submit(testid("hold-form", holdRow("dev")));
    expect(text(get("h1"))).toContain("Auto title");
    expect(has("edit-changed-meanwhile")).toBe(false);

    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", {
      notes: "New notes",
    });
  });

  it("notes a field the user changed that also changed since the form opened, and still saves", async () => {
    let detail = ACTIVE();
    const { fake } = await mountActive({ trackerGetFeature: async () => ok(detail) });
    await click(testid("edit-open"));
    await type(testid("edit-title"), "My title");

    detail = richDetail({ state: "active", doneAt: null, title: "Auto title" });
    await click(testid("hold-open", holdRow("dev")));
    await submit(testid("hold-form", holdRow("dev")));

    expect(text(testid("edit-changed-meanwhile"))).toBe(
      "Changed since you opened this: title. Saving replaces it.",
    );
    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", {
      title: "My title",
    });
  });

  it("confirms a guessed kind when the user picks the same kind again", async () => {
    const { fake } = await mountActive();
    await click(testid("edit-open"));
    expect(has("edit-kind-guessed")).toBe(true);

    await click(testid("edit-kind-bug"));
    await submit(testid("edit-feature-form"));

    expect(fake.trackerUpdateFeature).toHaveBeenCalledExactlyOnceWith("F-0001", { kind: "bug" });
  });

  it("shows a missing title and core’s refusal next to the field they name", async () => {
    const { fake } = await mountActive({
      trackerUpdateFeature: async () =>
        failure("Notes are at most 10000 characters", { kind: "validation", field: "notes" }),
    });
    await click(testid("edit-open"));

    await type(testid("edit-title"), "  ");
    testid("edit-notes").focus();
    await submit(testid("edit-feature-form"));
    expect(text(testid("edit-title-error"))).toBe("Enter a title.");
    expect(document.activeElement).toBe(testid("edit-title"));
    expect(testid("edit-title").getAttribute("aria-describedby")).toBe(
      testid("edit-title-error").id,
    );
    expect(fake.trackerUpdateFeature).not.toHaveBeenCalled();

    await type(testid("edit-title"), "Login page");
    await type(testid("edit-notes"), "very long");
    await submit(testid("edit-feature-form"));

    expect(text(testid("edit-notes-error"))).toBe(
      "Couldn't save the changes: Notes are at most 10000 characters",
    );
    expect(document.activeElement).toBe(testid("edit-notes"));
    expect(testid("edit-notes").getAttribute("aria-invalid")).toBe("true");
    // The form stays open with what the user typed; nothing reads as saved.
    expect((testid("edit-notes") as HTMLTextAreaElement).value).toBe("very long");
    expect(has("feature-announcement")).toBe(false);
  });

  it("cancels without a call, restores the values and returns focus to Edit", async () => {
    const { fake } = await mountActive();
    await click(testid("edit-open"));
    await type(testid("edit-title"), "Something else");

    await click(testid("edit-cancel"));

    expect(document.activeElement).toBe(testid("edit-open"));
    await click(testid("edit-open"));
    expect((testid("edit-title") as HTMLInputElement).value).toBe("Login page");
    expect(fake.trackerUpdateFeature).not.toHaveBeenCalled();
  });

  it("says nothing changed instead of sending an empty edit", async () => {
    const { fake } = await mountActive();
    await click(testid("edit-open"));

    await submit(testid("edit-feature-form"));

    expect(text(testid("edit-error"))).toBe("Nothing changed.");
    expect(fake.trackerUpdateFeature).not.toHaveBeenCalled();
  });

  it("disables Save while saving, and a second submit sends nothing more", async () => {
    const pending = deferred<Result<Tracker.Feature>>();
    const { fake } = await mountActive({ trackerUpdateFeature: () => pending.promise });
    await click(testid("edit-open"));
    await type(testid("edit-title"), "Login screen");

    await submit(testid("edit-feature-form"));
    await submit(testid("edit-feature-form"));

    expect(disabled(testid("edit-save"))).toBe(true);
    expect(text(testid("edit-save"))).toBe("Saving…");
    expect(disabled(testid("archive-open"))).toBe(true);
    expect(fake.trackerUpdateFeature).toHaveBeenCalledOnce();
    pending.resolve(ok(featureSummary()));
    await flush();
    expect(has("edit-feature-form")).toBe(false);
  });
});

describe("holds", () => {
  it("sets a hold with a note, then reloads and announces", async () => {
    const { fake, reloadSettings } = await mountActive();
    const before = callCounts(fake, reloadSettings);

    await click(testid("hold-open", holdRow("dev")));
    expect(document.activeElement).toBe(testid("hold-note", holdRow("dev")));
    await type(testid("hold-note", holdRow("dev")), "  Waiting for QA ");
    await submit(testid("hold-form", holdRow("dev")));

    expect(fake.trackerSetHold).toHaveBeenCalledExactlyOnceWith("F-0001", "dev", "Waiting for QA");
    expect(announcement()).toBe("Held dev.");
    expectReloaded(fake, reloadSettings, before);
  });

  it("shows each hold with its note and since when, and releases it", async () => {
    const { fake, reloadSettings } = await mountActive();
    const row = holdRow("master");
    expect(text(row)).toContain("Held: Waiting for QA sign-off");
    expect(text(row)).toContain("since");
    expect(testid("hold-release", row).getAttribute("aria-label")).toBe(
      "Release the hold on master",
    );
    const before = callCounts(fake, reloadSettings);

    await click(testid("hold-release", row));

    expect(fake.trackerReleaseHold).toHaveBeenCalledExactlyOnceWith("F-0001", "master");
    expect(announcement()).toBe("Released the hold on master.");
    expectReloaded(fake, reloadSettings, before);
  });

  it("says plainly when there was no hold left to release", async () => {
    await mountActive({
      trackerReleaseHold: async () => ok({ feature: featureSummary(), released: false }),
    });

    await click(testid("hold-release", holdRow("master")));

    expect(announcement()).toBe("There was no hold on master any more.");
  });

  it("shows a failed hold next to its environment, keeps the form and does not reload", async () => {
    const { fake } = await mountActive({
      trackerSetHold: async () =>
        failure("Notes are at most 2000 characters", { kind: "validation", field: "note" }),
    });
    await click(testid("hold-open", holdRow("uat")));
    await type(testid("hold-note", holdRow("uat")), "long");
    const before = fake.trackerGetFeature.mock.calls.length;

    await submit(testid("hold-form", holdRow("uat")));

    expect(text(testid("hold-error", holdRow("uat")))).toBe(
      "Couldn't set the hold: Notes are at most 2000 characters",
    );
    expect(has("hold-form", holdRow("uat"))).toBe(true);
    expect(fake.trackerGetFeature.mock.calls.length).toBe(before);
  });

  it("disables Release while it runs", async () => {
    const pending = deferred<Result<Tracker.HoldReleaseResult>>();
    const { fake } = await mountActive({ trackerReleaseHold: () => pending.promise });

    await click(testid("hold-release", holdRow("master")));
    const release = testid("hold-release", holdRow("master"));
    expect(disabled(release)).toBe(true);
    expect(text(release)).toContain("Releasing…");
    await click(release);
    expect(fake.trackerReleaseHold).toHaveBeenCalledOnce();

    pending.resolve(ok({ feature: featureSummary(), released: true }));
    await flush();
  });

  it("returns focus to Hold after a cancel, and to Release after a hold", async () => {
    let detail = ACTIVE();
    await mountActive({
      trackerGetFeature: async () => ok(detail),
      trackerSetHold: async () => {
        detail = richDetail({
          state: "active",
          doneAt: null,
          holds: [
            ...ACTIVE().holds,
            { environment: "dev", note: "", createdAt: "2026-11-03T10:00:00.000Z" },
          ],
        });
        return ok(featureSummary());
      },
    });

    await click(testid("hold-open", holdRow("dev")));
    await click(testid("hold-cancel", holdRow("dev")));
    expect(document.activeElement).toBe(testid("hold-open", holdRow("dev")));

    await click(testid("hold-open", holdRow("dev")));
    await submit(testid("hold-form", holdRow("dev")));
    expect(document.activeElement).toBe(testid("hold-release", holdRow("dev")));
  });
});

describe("unlinking a member", () => {
  const openUnlink = async (repositoryId: string, branch: string): Promise<void> => {
    await click(testid("member-unlink", member(repositoryId, branch)));
  };

  it("confirms first, saying the unlink is remembered and GitHub is untouched, then unlinks", async () => {
    const { fake, reloadSettings } = await mountActive();
    const before = callCounts(fake, reloadSettings);

    await openUnlink("repo-backend", "feature/login");

    expect(dialog()?.textContent).toContain("won't link this branch to this feature");
    expect(dialog()?.textContent).toContain("stays on Unassigned until you place it");
    expect(dialog()?.textContent).toContain("Nothing changes on GitHub");
    expect(fake.trackerUnlink).not.toHaveBeenCalled();

    await clickInDialog("confirm-action");

    expect(fake.trackerUnlink).toHaveBeenCalledExactlyOnceWith(
      "acme/backend:feature/login",
      "F-0001",
    );
    expect(announcement()).toMatch(/^Unlinked feature\/login from F-0001\./u);
    expect(document.activeElement).toBe(get('[data-testid="feature-members"] h2'));
    expectReloaded(fake, reloadSettings, before);
  });

  // PT AlertDialog: an alert dialog, described by its body, that opens on the safe choice.
  it("asks in an alert dialog described by its body, with Cancel focused", async () => {
    await mountActive();

    await openUnlink("repo-backend", "feature/login");
    const open = dialog();
    if (open === null) throw new Error("no open dialog");

    expect(open.getAttribute("role")).toBe("alertdialog");
    expect(open.getAttribute("aria-modal")).toBe("true");
    const describedBy = open.getAttribute("aria-describedby") ?? "";
    const body = document.getElementById(describedBy);
    expect(body).not.toBeNull();
    expect(open.contains(body)).toBe(true);
    expect(body?.textContent).toContain("Nothing changes on GitHub");
    expect(document.activeElement).toBe(testid("confirm-cancel", open));
  });

  it("calls nothing when cancelled", async () => {
    const { fake } = await mountActive();

    await openUnlink("repo-portal", "feature/login");
    await clickInDialog("confirm-cancel");

    expect(dialog()).toBeNull();
    expect(fake.trackerUnlink).not.toHaveBeenCalled();
  });

  it("says plainly when the branch was no longer in the feature", async () => {
    await mountActive({
      trackerUnlink: async () => ok({ feature: featureSummary(), removed: false }),
    });

    await openUnlink("repo-backend", "feature/login");
    await clickInDialog("confirm-action");

    expect(announcement()).toContain(
      "feature/login wasn't in F-0001 any more; the unlink is still remembered",
    );
  });

  it("shows a conflict next to the member and reloads the page", async () => {
    const { fake, reloadSettings } = await mountActive({
      trackerUnlink: async () => failure("F-0001 changed under you.", { kind: "conflict" }),
    });
    const before = callCounts(fake, reloadSettings);

    await openUnlink("repo-backend", "feature/login");
    await clickInDialog("confirm-action");

    const error = testid("member-unlink-error", member("repo-backend", "feature/login"));
    expect(text(error)).toBe("Couldn't unlink: F-0001 changed under you. The page was reloaded.");
    // Focus goes to the error, so it reads out where it shows.
    expect(document.activeElement).toBe(error);
    expect(has("feature-announcement")).toBe(false);
    expectReloaded(fake, reloadSettings, before);
  });

  it("unlinks a deleted member too, after the same confirmation", async () => {
    const { fake } = await mountActive();

    await openUnlink("repo-backend", "feature/login-api");
    expect(dialog()?.textContent).toContain("won't link this branch to this feature");
    // Unassigned lists live branches only, so the dialog doesn't send a deleted one there.
    expect(dialog()?.textContent).not.toContain("Unassigned");
    expect(fake.trackerUnlink).not.toHaveBeenCalled();
    await clickInDialog("confirm-action");

    expect(fake.trackerUnlink).toHaveBeenCalledExactlyOnceWith(
      "acme/backend:feature/login-api",
      "F-0001",
    );
  });

  it("unlinks the member in the right repo when two repos share the branch name", async () => {
    const { fake } = await mountActive();

    await openUnlink("repo-portal", "feature/login");
    await clickInDialog("confirm-action");

    expect(fake.trackerUnlink).toHaveBeenCalledExactlyOnceWith(
      "acme/portal:feature/login",
      "F-0001",
    );
  });

  it("names the unlink button by its branch, and says Unlinking… while it runs", async () => {
    const pending = deferred<Result<Tracker.UnlinkResult>>();
    await mountActive({ trackerUnlink: () => pending.promise });
    const button = testid("member-unlink", member("repo-backend", "feature/login"));
    expect(button.getAttribute("aria-label")).toBe("Unlink feature/login");

    await openUnlink("repo-backend", "feature/login");
    await clickInDialog("confirm-action");

    expect(text(testid("member-unlink", member("repo-backend", "feature/login")))).toBe(
      "Unlinking…",
    );
    pending.resolve(ok({ feature: featureSummary(), removed: true }));
    await flush();
  });

  it("moves the address to the feature id when the unlinked branch was the address", async () => {
    const reference = "acme/backend:feature/login";
    let unlinked = false;
    const { fake, context } = await mountFeature(reference, {
      trackerGetFeature: async (asked) =>
        unlinked && asked !== "F-0001"
          ? failure("No feature has that branch.", { kind: "not-found", entity: "feature" })
          : ok(ACTIVE()),
      trackerUnlink: async () => {
        unlinked = true;
        return ok({ feature: featureSummary(), removed: true });
      },
    });
    expect(text(testid("feature-reference"))).toBe(`Opened from ${reference}.`);
    const before = fake.trackerGetFeature.mock.calls.length;

    await openUnlink("repo-backend", "feature/login");
    await clickInDialog("confirm-action");

    expect(fake.trackerUnlink).toHaveBeenCalledExactlyOnceWith(reference, "F-0001");
    expect(context.replaceFeatureRef).toHaveBeenCalledExactlyOnceWith("F-0001");
    expect(fake.trackerGetFeature.mock.calls.slice(before)).toEqual([["F-0001"]]);
    expect(text(get("h1"))).toContain("Login page");
    expect(has("feature-reference")).toBe(false);
  });

  it("closes open forms when a reload shows another feature under the same address", async () => {
    let shown = ACTIVE();
    const { raw } = await mountFeature("acme/backend:feature/login", {
      trackerGetFeature: async () => ok(shown),
    });
    await click(testid("edit-open"));
    await click(testid("link-branch-open"));
    expect(has("edit-feature-form")).toBe(true);
    expect(has("link-branch-form")).toBe(true);

    shown = richDetail({ id: "F-0009", title: "Regrouped", state: "active", doneAt: null });
    await raw.reload?.();
    await flush();

    expect(text(get("h1"))).toContain("Regrouped");
    expect(has("edit-feature-form")).toBe(false);
    expect(has("link-branch-form")).toBe(false);
  });
});

describe("linking a branch", () => {
  const unassigned = [
    unassignedBranch({ name: "feature/login-extra" }),
    unassignedBranch({ repositoryId: "repo-mobile", name: "feature/mobile-login" }),
  ];

  const openLink = async (over: Partial<FakeApi> = {}) => {
    const mountedFeature = await mountActive({
      trackerListUnassigned: async () => ok(unassigned),
      ...over,
    });
    await click(testid("link-branch-open"));
    return mountedFeature;
  };

  const pick = async (branch: string): Promise<void> => {
    await tick(get(`[data-testid="link-branch-option"][data-branch="${branch}"] input`), true);
  };

  const submitLink = (): Promise<void> => submit(testid("link-branch-form"));

  it("lists unassigned branches with a search, and links one as main", async () => {
    const { fake, reloadSettings } = await openLink();
    expect(fake.trackerListUnassigned).toHaveBeenCalledExactlyOnceWith({
      workspace: "workspace-default",
    });
    expect(byTestId("link-branch-option")).toHaveLength(2);
    await type(testid("link-branch-search"), "mobile");
    expect(byTestId("link-branch-option")).toHaveLength(1);
    await type(testid("link-branch-search"), "");
    const before = callCounts(fake, reloadSettings);

    await pick("feature/login-extra");
    await submitLink();

    expect(fake.trackerLink).toHaveBeenCalledExactlyOnceWith(
      "acme/backend:feature/login-extra",
      "F-0001",
      "main",
      {},
    );
    expect(announcement()).toBe("Linked feature/login-extra to F-0001.");
    expect(has("link-branch-form")).toBe(false);
    expect(document.activeElement).toBe(testid("link-branch-open"));
    expectReloaded(fake, reloadSettings, before);
  });

  it("wants a branch picked", async () => {
    const { fake } = await openLink();

    await submitLink();

    expect(text(testid("link-branch-error-branch"))).toBe("Pick a branch.");
    expect(document.activeElement).toBe(
      get('[data-testid="link-branch-option"][data-branch="feature/login-extra"] input'),
    );
    expect(fake.trackerLink).not.toHaveBeenCalled();
  });

  it("needs a parent from the same repo for a stack", async () => {
    const { fake } = await openLink();
    await pick("feature/login-extra");
    await tick(testid("link-role-stack"), true);

    await submitLink();
    expect(text(testid("link-branch-error-parent"))).toBe("Pick the branch it builds on.");
    expect(document.activeElement).toBe(testid("link-parent"));
    expect(fake.trackerLink).not.toHaveBeenCalled();

    // Only live branches of this feature in backend: the deleted stack member isn't offered.
    const parents = [...(testid("link-parent") as HTMLSelectElement).options].map(
      (option) => option.value,
    );
    expect(parents).toEqual(["", "feature/login", "feature/login-uat"]);
    await choose(testid("link-parent"), "feature/login");
    await submitLink();

    expect(fake.trackerLink).toHaveBeenCalledExactlyOnceWith(
      "acme/backend:feature/login-extra",
      "F-0001",
      "stack",
      { parent: "feature/login" },
    );
  });

  it("links an env copy with its environment and source, or with neither", async () => {
    const { fake } = await openLink();
    await pick("feature/login-extra");
    await tick(testid("link-role-env-copy"), true);
    await choose(testid("link-environment"), "uat");
    await choose(testid("link-source"), "feature/login");
    await submitLink();

    expect(fake.trackerLink).toHaveBeenLastCalledWith(
      "acme/backend:feature/login-extra",
      "F-0001",
      "env-copy",
      { forEnvironment: "uat", source: "feature/login" },
    );

    await click(testid("link-branch-open"));
    await pick("feature/login-extra");
    await tick(testid("link-role-env-copy"), true);
    await submitLink();

    expect(fake.trackerLink).toHaveBeenLastCalledWith(
      "acme/backend:feature/login-extra",
      "F-0001",
      "env-copy",
      {},
    );
  });

  it("offers main and env copy, but no stack, in a repo where the feature has no branch yet", async () => {
    const { fake } = await openLink();

    await pick("feature/mobile-login");

    expect(disabled(testid("link-role-main"))).toBe(false);
    expect(disabled(testid("link-role-env-copy"))).toBe(false);
    expect(disabled(testid("link-role-stack"))).toBe(true);
    // The reason is text a screen reader reaches, not only a tooltip.
    expect(byTestId("link-role-unavailable").map(text)).toEqual([
      "(unavailable: This feature has no other live branch in that repo to build on.)",
    ]);

    // An env copy here has only its environment to pick: there's no branch to copy.
    await tick(testid("link-role-env-copy"), true);
    expect(has("link-source")).toBe(false);
    await choose(testid("link-environment"), "uat");
    await submitLink();

    expect(fake.trackerLink).toHaveBeenCalledExactlyOnceWith(
      "acme/mobile:feature/mobile-login",
      "F-0001",
      "env-copy",
      { forEnvironment: "uat" },
    );
  });

  it("drops a parent that a reload took out of the feature", async () => {
    let detail = ACTIVE();
    const { fake } = await openLink({
      trackerGetFeature: async () => ok(detail),
      trackerLink: async () => failure("F-0001 changed under you.", { kind: "conflict" }),
    });
    await pick("feature/login-extra");
    await tick(testid("link-role-stack"), true);
    await choose(testid("link-parent"), "feature/login");

    // The conflict reloads the feature, and feature/login is no longer in it.
    detail = richDetail({
      state: "active",
      doneAt: null,
      members: richDetail().members.filter(
        (each) => !(each.repositoryId === "repo-backend" && each.branchName === "feature/login"),
      ),
    });
    await submitLink();
    expect(fake.trackerLink).toHaveBeenCalledOnce();
    expect((testid("link-parent") as HTMLSelectElement).value).toBe("");

    await submitLink();
    expect(text(testid("link-branch-error-parent"))).toBe("Pick the branch it builds on.");
    expect(fake.trackerLink).toHaveBeenCalledOnce();
  });

  it("shows core’s refusal next to the field it names, and a conflict next to Link", async () => {
    const { fake } = await openLink({
      trackerLink: async () =>
        failure("A branch can't build on or copy itself", { kind: "validation", field: "source" }),
    });
    await pick("feature/login-extra");
    await tick(testid("link-role-env-copy"), true);
    await choose(testid("link-environment"), "uat");
    await choose(testid("link-source"), "feature/login");

    await submitLink();
    expect(text(testid("link-branch-error-source"))).toBe(
      "Couldn't link: A branch can't build on or copy itself",
    );
    expect(document.activeElement).toBe(testid("link-source"));
    expect(has("link-branch-form")).toBe(true);

    fake.trackerLink.mockResolvedValue(
      failure("F-0001 is archived; nothing is linked to an archived feature.", {
        kind: "conflict",
      }),
    );
    await submitLink();
    expect(text(testid("link-branch-error"))).toContain("Couldn't link: F-0001 is archived");
  });

  it("disables Link while linking", async () => {
    const pending = deferred<Result<Tracker.FeatureMember>>();
    const { fake } = await openLink({ trackerLink: () => pending.promise });
    await pick("feature/login-extra");

    await submitLink();
    await submitLink();

    expect(disabled(testid("link-branch-submit"))).toBe(true);
    expect(text(testid("link-branch-submit"))).toBe("Linking…");
    expect(fake.trackerLink).toHaveBeenCalledOnce();
    pending.resolve(failure("Gone", { kind: "other" }));
    await flush();
  });

  it("says when every branch is in a feature, and when none matches the search", async () => {
    await openLink({ trackerListUnassigned: async () => ok([]) });
    expect(text(testid("link-branch-none"))).toBe("Every tracked branch is in a feature.");
  });

  it("shows a failed first load of the unassigned branches with a retry", async () => {
    const { fake } = await openLink({
      trackerListUnassigned: async () => failure("Disk full", { kind: "other" }),
    });
    const error = testid("link-branch-load-error");
    expect(text(error)).toContain("Could not load the unassigned branches");
    fake.trackerListUnassigned.mockResolvedValue(ok(unassigned));

    await click(get("button", error));

    expect(byTestId("link-branch-option")).toHaveLength(2);
  });
});

describe("suggestions on the feature page", () => {
  it("accepts in place, then reloads the feature and the matrix", async () => {
    const { fake, reloadSettings } = await mountActive({
      trackerAcceptSuggestion: async (id) =>
        ok({
          suggestion: {
            ...richDetail().suggestions[0],
            id,
            state: "accepted",
          } as Tracker.GroupingSuggestion,
          member: detailMember({ branchName: "feature/login-copy", source: "manual" }),
        }),
    });
    const before = callCounts(fake, reloadSettings);

    await click(testid("accept-suggestion", suggestionItem(7)));

    expect(fake.trackerAcceptSuggestion).toHaveBeenCalledExactlyOnceWith(7);
    expect(announcement()).toBe("Suggestion accepted.");
    expectReloaded(fake, reloadSettings, before);
  });

  it("dismisses, and shows a failure next to the suggestion", async () => {
    const { fake } = await mountActive({
      trackerDismissSuggestion: async () => failure("Disk full", { kind: "other" }),
    });

    await click(testid("dismiss-suggestion", suggestionItem(8)));

    expect(fake.trackerDismissSuggestion).toHaveBeenCalledExactlyOnceWith(8);
    expect(text(testid("suggestion-error", suggestionItem(8)))).toBe("Couldn't dismiss: Disk full");
  });

  it("keeps the error of a suggestion a reload took away, visibly, in the results", async () => {
    let detail = ACTIVE();
    await mountActive({
      trackerGetFeature: async () => ok(detail),
      trackerDismissSuggestion: async () => {
        detail = richDetail({
          state: "active",
          doneAt: null,
          suggestions: richDetail().suggestions.filter((each) => each.id !== 8),
        });
        return failure("Already decided", { kind: "conflict" });
      },
    });

    await click(testid("dismiss-suggestion", suggestionItem(8)));

    expect(q('[data-suggestion-id="8"]')).toBeNull();
    expect(byTestId("feature-orphaned-errors").map(text)).toEqual([
      "Couldn't dismiss: Already decided The list was reloaded.",
    ]);
    expect(testid("feature-results").classList).not.toContain("sr-only");
  });
});

describe("archiving", () => {
  it("confirms, archives, then shows the archived state without the controls core refuses", async () => {
    let detail = ACTIVE();
    const { fake, reloadSettings } = await mountActive({
      trackerGetFeature: async () => ok(detail),
      trackerGetFeatureStatus: async () =>
        detail.state === "archived"
          ? failure("F-0001 is archived.", { kind: "conflict" })
          : ok(richReport()),
      trackerArchiveFeature: async () => {
        detail = richDetail({ state: "archived", doneAt: null });
        return ok(featureSummary({ state: "archived" }));
      },
    });
    const before = callCounts(fake, reloadSettings);

    await click(testid("archive-open"));
    expect(dialog()?.textContent).toContain("Archive F-0001?");
    expect(dialog()?.textContent).toContain("leaves the matrix");
    expect(dialog()?.textContent).toContain("nothing changes on GitHub");
    await clickInDialog("confirm-action");

    expect(fake.trackerArchiveFeature).toHaveBeenCalledExactlyOnceWith("F-0001");
    expectReloaded(fake, reloadSettings, before);
    expect(text(testid("feature-state"))).toBe("Archived");
    expect(text(testid("status-unavailable"))).toBe("Status isn't computed for archived features.");
    expect(announcement()).toContain("Archived F-0001");
    expect(has("archive-open")).toBe(false);
    expect(has("link-branch-open")).toBe(false);
    // The suggestion into this feature can't be accepted any more; the one elsewhere still can.
    expect(has("accept-suggestion", suggestionItem(7))).toBe(false);
    expect(has("accept-suggestion", suggestionItem(8))).toBe(true);
    expect(document.activeElement).toBe(get("h1"));
  });

  it("calls nothing when cancelled, and shows a failure next to Archive", async () => {
    const { fake } = await mountActive({
      trackerArchiveFeature: async () => failure("Disk full", { kind: "other" }),
    });

    await click(testid("archive-open"));
    await clickInDialog("confirm-cancel");
    expect(fake.trackerArchiveFeature).not.toHaveBeenCalled();

    await click(testid("archive-open"));
    await clickInDialog("confirm-action");

    expect(text(testid("archive-error"))).toBe("Couldn't archive: Disk full");
    expect(document.activeElement).toBe(testid("archive-error"));
    expect(text(testid("feature-state"))).toBe("Active");
  });
});

describe("one write at a time", () => {
  it("disables the other write controls while one runs", async () => {
    const pending = deferred<Result<Tracker.Feature>>();
    const { fake } = await mountActive({ trackerSetHold: () => pending.promise });

    await click(testid("hold-open", holdRow("dev")));
    await submit(testid("hold-form", holdRow("dev")));

    expect(disabled(testid("edit-open"))).toBe(true);
    expect(disabled(testid("link-branch-open"))).toBe(true);
    expect(disabled(testid("member-unlink", member("repo-backend", "feature/login")))).toBe(true);
    expect(disabled(testid("accept-suggestion", suggestionItem(7)))).toBe(true);
    testid("accept-suggestion", suggestionItem(7)).click();
    await flush();
    expect(fake.trackerAcceptSuggestion).not.toHaveBeenCalled();

    pending.resolve(ok(featureSummary()));
    await flush();
    expect(disabled(testid("edit-open"))).toBe(false);
  });

  it("stays busy while an accept runs, even after a reload took its suggestion off the page", async () => {
    const pending = deferred<Result<Tracker.AcceptedSuggestion>>();
    let detail = ACTIVE();
    const { raw } = await mountActive({
      trackerGetFeature: async () => ok(detail),
      trackerAcceptSuggestion: () => pending.promise,
    });
    await click(testid("accept-suggestion", suggestionItem(7)));

    // A refresh from the top bar reloads the page without suggestion 7.
    detail = richDetail({
      state: "active",
      doneAt: null,
      suggestions: richDetail().suggestions.filter((each) => each.id !== 7),
    });
    await raw.reload?.();
    await flush();
    expect(q('[data-suggestion-id="7"]')).toBeNull();

    expect(disabled(testid("edit-open"))).toBe(true);
    expect(disabled(testid("hold-open", holdRow("dev")))).toBe(true);

    pending.resolve(failure("Gone", { kind: "other" }));
    await flush();
    expect(disabled(testid("edit-open"))).toBe(false);
  });

  // PT use-suggestion-actions: a suggestion waits only for a write on its own branch, or for a
  // local correction; the local corrections wait for every suggestion write.
  it("lets a suggestion on another branch run beside an accept, but not one on the same branch", async () => {
    const accepting = deferred<Result<Tracker.AcceptedSuggestion>>();
    const dismissing = deferred<Result<Tracker.GroupingSuggestion>>();
    const second = {
      ...richDetail().suggestions[0],
      id: 9,
      kind: "same-author-files",
    } as Tracker.OpenSuggestion;
    const { fake } = await mountActive(
      {
        trackerAcceptSuggestion: () => accepting.promise,
        trackerDismissSuggestion: () => dismissing.promise,
      },
      richDetail({
        state: "active",
        doneAt: null,
        suggestions: [...richDetail().suggestions, second],
      }),
    );

    await click(testid("accept-suggestion", suggestionItem(7)));

    // 9 is on 7's branch (repo-portal feature/login-copy); 8 is on another.
    expect(disabled(testid("dismiss-suggestion", suggestionItem(9)))).toBe(true);
    expect(disabled(testid("dismiss-suggestion", suggestionItem(8)))).toBe(false);
    expect(disabled(testid("edit-open"))).toBe(true);
    testid("dismiss-suggestion", suggestionItem(9)).click();
    await flush();
    expect(fake.trackerDismissSuggestion).not.toHaveBeenCalled();

    await click(testid("dismiss-suggestion", suggestionItem(8)));
    expect(fake.trackerDismissSuggestion).toHaveBeenCalledExactlyOnceWith(8);

    accepting.resolve(failure("Gone", { kind: "other" }));
    await flush();
    // 8's dismiss still runs: the corrections still wait.
    expect(disabled(testid("edit-open"))).toBe(true);
    expect(disabled(testid("dismiss-suggestion", suggestionItem(9)))).toBe(false);

    dismissing.resolve(failure("Gone", { kind: "other" }));
    await flush();
    expect(disabled(testid("edit-open"))).toBe(false);
  });

  // PT opened another feature through the router; here the view drops this screen for a new one.
  it("drops the result of a write that finishes after the screen was dropped", async () => {
    const pending = deferred<Result<Tracker.Feature>>();
    const { fake, raw, reloadSettings } = await mountActive({
      trackerSetHold: () => pending.promise,
    });
    await click(testid("hold-open", holdRow("dev")));
    await submit(testid("hold-form", holdRow("dev")));
    const reloads = reloadSettings.mock.calls.length;

    raw.dispose?.();
    pending.resolve(failure("Disk full", { kind: "other" }));
    await flush();

    expect(byTestId("hold-error").every((error) => text(error) === "")).toBe(true);
    expect(reloadSettings.mock.calls.length).toBe(reloads);
    expect(fake.trackerSetHold).toHaveBeenCalledOnce();
  });

  it("drops a write's result once the page shows another feature under the same address", async () => {
    const pending = deferred<Result<Tracker.Feature>>();
    let shown = ACTIVE();
    const { raw } = await mountFeature("acme/backend:feature/login", {
      trackerGetFeature: async () => ok(shown),
      trackerSetHold: () => pending.promise,
    });
    await click(testid("hold-open", holdRow("dev")));
    await submit(testid("hold-form", holdRow("dev")));

    shown = richDetail({ id: "F-0002", title: "Other", state: "active", doneAt: null });
    await raw.reload?.();
    await flush();
    pending.resolve(failure("Disk full", { kind: "other" }));
    await flush();

    expect(text(get("h1"))).toContain("Other");
    expect(byTestId("hold-error").every((error) => text(error) === "")).toBe(true);
    expect(disabled(testid("edit-open"))).toBe(false);
  });
});

describe("the workspace line", () => {
  it("names a feature's workspace when there are several, and says when it isn't the open one", async () => {
    const shop: Tracker.Workspace = { id: "workspace-shop", name: "Shop" };
    await mountFeature("F-0001", {
      trackerListWorkspaces: async () => ok([DEFAULT_WORKSPACE, shop]),
      trackerGetFeature: async () => ok(richDetail({ workspaceId: "workspace-shop" })),
    });

    expect(text(testid("feature-workspace"))).toBe(
      "Workspace Shop (not the one open; the switcher in the top bar opens it)",
    );
    // A feature of another workspace lists its own workspace's environments, from its status.
    expect(byTestId("hold-row").map((row) => row.dataset.environment)).toEqual([
      "dev",
      "uat",
      "staging",
      "master",
      "sandbox",
    ]);
  });

  // A workspace name is the user's own text, in either script: isolated, with its own direction.
  it("isolates the workspace name with its own direction", async () => {
    const shop: Tracker.Workspace = { id: "workspace-shop", name: "متجر Shop" };
    await mountFeature(
      "F-0001",
      {
        trackerListWorkspaces: async () => ok([DEFAULT_WORKSPACE, shop]),
        trackerGetFeature: async () => ok(richDetail({ workspaceId: "workspace-shop" })),
      },
      { language: "ar" },
    );
    const name = get("bdi", testid("feature-workspace"));

    expect(name.dir).toBe("auto");
    expect(text(name)).toBe("متجر Shop");
  });

  it("says nothing with one workspace", async () => {
    await mountFeature();

    expect(has("feature-workspace")).toBe(false);
  });
});
