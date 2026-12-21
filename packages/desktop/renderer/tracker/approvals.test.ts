// @vitest-environment jsdom
//
// The Approvals screen (P4 T5, T6; catalog §4.10): every case of PT views/approvals/
// approvals-view.test.ts and approvals-restore.test.ts (the activity log's Restore… on a delete,
// with Cleanup's restore dialog) against the createElement screen. PT's app-wide parts (the badge, takeOpenApproval, the expiry timer) are
// the view's and the action hub's: tracker-view.test.ts has those. Here the screen gets the
// route's hub directly, and the view's pushes are hub.actionChanged().
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import {
  action,
  actionPlan,
  activityEntry,
  conflictDetails,
  continuePlan,
  deferred,
  deletedBranch,
  rebasePlan,
  restorePlan,
  sendPlan,
  teammateGuard,
} from "./__fixtures__/action-fixtures.js";
import { repository } from "./__fixtures__/fake-tracker.js";
import { createActionHub } from "./action-hub.js";
import { type ApprovalsApi, createApprovalsScreen } from "./approvals.js";
import type {
  ScreenContext,
  TrackerRoute,
  TrackerScreen,
  TrackerSettingsSnapshot,
} from "./screens.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (message: string, extra: Partial<Tracker.TrackerError> = {}): Result<never> => ({
  ok: false,
  error: { kind: "other", message, ...extra },
});

const teammateAction = (): Tracker.Action =>
  action({ actionId: "action-2", planId: "plan-2", needsGuardOverride: true });

const teammatePlan = (): Tracker.ActionPlan =>
  actionPlan({
    planId: "plan-2",
    target: { repositoryId: "repo-backend", branch: "feature/shared" },
    guard: [teammateGuard()],
    needsGuardOverride: true,
  });

/** The fake's plans by id, as core would answer `getPlan`. */
const plansById =
  (...plans: Tracker.ActionPlan[]) =>
  async (planId: string): Promise<Result<Tracker.ActionPlan>> => {
    const plan = plans.find((candidate) => candidate.planId === planId);
    return plan === undefined
      ? failure("No such plan.", { kind: "not-found", entity: "plan" })
      : ok(plan);
  };

function fakeApi(over: Partial<ApprovalsApi> = {}) {
  const unstubbed = async (): Promise<Result<never>> => failure("Not stubbed");
  return {
    trackerListActions: vi.fn<ApprovalsApi["trackerListActions"]>(
      over.trackerListActions ?? (async () => ok([action()])),
    ),
    trackerGetPlan: vi.fn<ApprovalsApi["trackerGetPlan"]>(
      over.trackerGetPlan ?? plansById(actionPlan()),
    ),
    trackerListActivity: vi.fn<ApprovalsApi["trackerListActivity"]>(
      over.trackerListActivity ?? (async () => ok([])),
    ),
    trackerListConflictDetails: vi.fn<ApprovalsApi["trackerListConflictDetails"]>(
      over.trackerListConflictDetails ?? (async () => ok([])),
    ),
    trackerApproveAction: vi.fn<ApprovalsApi["trackerApproveAction"]>(
      over.trackerApproveAction ?? unstubbed,
    ),
    trackerOverrideGuard: vi.fn<ApprovalsApi["trackerOverrideGuard"]>(
      over.trackerOverrideGuard ?? unstubbed,
    ),
    trackerRejectAction: vi.fn<ApprovalsApi["trackerRejectAction"]>(
      over.trackerRejectAction ?? unstubbed,
    ),
    trackerPlanAction: vi.fn<ApprovalsApi["trackerPlanAction"]>(
      over.trackerPlanAction ?? unstubbed,
    ),
    trackerAbortConflict: vi.fn<ApprovalsApi["trackerAbortConflict"]>(
      over.trackerAbortConflict ?? unstubbed,
    ),
    trackerConfirmPlan: vi.fn<ApprovalsApi["trackerConfirmPlan"]>(
      over.trackerConfirmPlan ?? unstubbed,
    ),
    trackerGetAction: vi.fn<ApprovalsApi["trackerGetAction"]>(over.trackerGetAction ?? unstubbed),
    trackerListDeletedBranches: vi.fn<ApprovalsApi["trackerListDeletedBranches"]>(
      over.trackerListDeletedBranches ?? (async () => ok([])),
    ),
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

let mounted: { screen: TrackerScreen; host: HTMLElement } | undefined;

afterEach(() => {
  mounted?.screen.dispose?.();
  mounted = undefined;
  document.body.replaceChildren();
});

async function mountApprovals(over: Partial<ApprovalsApi> = {}, highlight?: string) {
  const fake = fakeApi(over);
  const hub = createActionHub(fake);
  const snapshot: TrackerSettingsSnapshot = {
    settings: { openWorkspaceId: null } as Tracker.AppSettings,
    workspaces: [],
    openWorkspaceId: undefined,
    repositories: [repository()],
    environments: [],
  };
  const context: ScreenContext = {
    api: fake as unknown as ScreenContext["api"],
    language: "en",
    actions: hub,
    openFeature: vi.fn(),
    navigate: vi.fn(),
    replaceRoute: vi.fn(),
    openSettings: vi.fn(),
    replaceFeatureRef: vi.fn(),
    settings: () => snapshot,
    settingsError: () => undefined,
    reloadSettings: vi.fn(async () => {}),
  };
  const route: TrackerRoute =
    highlight === undefined ? { screen: "approvals" } : { screen: "approvals", highlight };
  const screen = createApprovalsScreen(context, route);
  const host = document.createElement("main");
  host.append(screen.element);
  document.body.append(host);
  mounted = { screen, host };
  await flush();
  return { fake, hub, context, screen, host };
}

const requestItem = (actionId = "action-1"): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    `[data-testid="approval-request"][data-action-id="${actionId}"]`,
  );
  if (found === null) throw new Error(`No request ${actionId}`);
  return found;
};
const get = (root: ParentNode, testid: string): HTMLElement => {
  const found = root.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  if (found === null) throw new Error(`No [data-testid="${testid}"]`);
  return found;
};
const find = (root: ParentNode, testid: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const text = (node: Element | null | undefined): string =>
  (node?.textContent ?? "").replaceAll(/\s+/gu, " ").trim();

// The confirmations are modals beside the screen's content.
const dialog = (): HTMLElement | null => {
  const box = document.querySelector<HTMLElement>('[data-testid="confirm-dialog"]');
  return box !== null && box.closest("[hidden]") === null ? box : null;
};
const clickInDialog = async (testid: string): Promise<void> => {
  dialog()?.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.click();
  await flush();
};

describe("the approvals queue", () => {
  it("lists each waiting request with its kind, repo, requester, steps and expiry", async () => {
    const { fake } = await mountApprovals();

    expect(document.querySelectorAll("h1")).toHaveLength(1);
    expect(text(document.querySelector("main h1"))).toBe("Approvals");
    expect(fake.trackerListActions).toHaveBeenCalledWith("awaiting-approval");
    const item = requestItem();
    expect(text(item.querySelector("h3"))).toBe("Test action");
    expect(item.textContent).toContain("backend");
    expect(text(get(item, "approval-requester"))).toBe("agent claude-code");
    expect(get(item, "plan-steps").textContent).toContain("Push feature/login");
    expect(get(item, "plan-accounts").textContent).toContain("jane-work");
    expect(find(item, "approval-expires")).not.toBeNull();
    expect(find(item, "approval-approve")).not.toBeNull();
    expect(find(item, "approval-override")).toBeNull();
  });

  it("says nothing waits when the queue is empty", async () => {
    await mountApprovals({ trackerListActions: async () => ok([]) });

    expect(document.body.textContent).toContain("Nothing waiting");
    expect(document.querySelector('[data-testid="approval-request"]')).toBeNull();
  });

  it("shows a teammate-branch request with its warning, and hides Approve for the override", async () => {
    await mountApprovals({
      trackerListActions: async () => ok([teammateAction()]),
      trackerGetPlan: plansById(teammatePlan()),
    });

    const item = requestItem("action-2");
    expect(find(item, "approval-needs-override")).not.toBeNull();
    expect(get(item, "plan-teammate-warning").textContent).toContain("sam@example.com");
    expect(find(item, "approval-approve")).toBeNull();
    expect(get(item, "approval-override").textContent).toContain("Override the guard");
  });

  it("shows an agent's rebase of a teammate's stack branch with its commits, and only the override", async () => {
    const rebase = rebasePlan({
      planId: "plan-3",
      requestedBy: { type: "agent", name: "claude-code" },
      guard: [{ ...teammateGuard(), branch: "feature/login-ui" }],
      needsGuardOverride: true,
    });
    await mountApprovals({
      trackerListActions: async () =>
        ok([
          action({
            actionId: "action-3",
            planId: "plan-3",
            kind: "rebase-stack-child",
            needsGuardOverride: true,
          }),
        ]),
      trackerGetPlan: plansById(rebase),
    });

    const item = requestItem("action-3");
    expect(text(item.querySelector("h3"))).toMatch(
      /^Rebase a stack branch · F-0001: feature\/login-ui$/u,
    );
    const part = get(item, "plan-stack-part");
    expect(part.dataset.action).toBe("rebase");
    expect(part.textContent).toContain("squash-merged");
    expect(get(item, "plan-steps").textContent).toContain("Left out, as feature/login holds them");
    expect(find(item, "plan-guard-allowed")).toBeNull();
    expect(get(item, "plan-teammate-warning").textContent).toContain("feature/login-ui");
    expect(find(item, "approval-approve")).toBeNull();
    expect(get(item, "approval-override").textContent).toContain("Override the guard");
  });

  it("approves a request, then reloads the queue and the activity log", async () => {
    const { fake } = await mountApprovals({
      trackerApproveAction: async (actionId) =>
        ok(action({ actionId, state: "approved", approvedBy: "user" })),
    });
    const queueCalls = fake.trackerListActions.mock.calls.length;
    const activityCalls = fake.trackerListActivity.mock.calls.length;
    fake.trackerListActions.mockResolvedValue(ok([]));

    get(requestItem(), "approval-approve").click();
    await flush();

    expect(fake.trackerApproveAction).toHaveBeenCalledWith("action-1");
    expect(fake.trackerListActions.mock.calls.length).toBeGreaterThan(queueCalls);
    expect(fake.trackerListActivity.mock.calls.length).toBeGreaterThan(activityCalls);
    expect(document.querySelector('[data-testid="approval-request"]')).toBeNull();
    expect(text(get(document, "approvals-announcement"))).toBe("Request approved.");
  });

  it("asks before rejecting, and rejects only on confirm", async () => {
    const { fake } = await mountApprovals({
      trackerRejectAction: async (actionId) => ok(action({ actionId, state: "rejected" })),
    });

    get(requestItem(), "approval-reject").click();
    await flush();
    expect(dialog()?.textContent).toContain("Reject this request?");
    expect(dialog()?.getAttribute("role")).toBe("alertdialog");
    expect(document.activeElement).toBe(find(dialog() ?? document, "confirm-cancel"));
    expect(dialog()?.textContent).toContain(
      "Test action from agent claude-code won't run. The agent sees it as rejected.",
    );
    await clickInDialog("confirm-cancel");
    expect(fake.trackerRejectAction).not.toHaveBeenCalled();

    get(requestItem(), "approval-reject").click();
    await flush();
    await clickInDialog("confirm-action");

    expect(fake.trackerRejectAction).toHaveBeenCalledWith("action-1");
    expect(fake.trackerApproveAction).not.toHaveBeenCalled();
  });

  it("overrides the guard only after a confirmation naming the branch and its authors is ticked", async () => {
    const { fake } = await mountApprovals({
      trackerListActions: async () => ok([teammateAction()]),
      trackerGetPlan: plansById(teammatePlan()),
      trackerOverrideGuard: async (actionId) =>
        ok(action({ actionId, state: "running", approvedBy: "user" })),
    });

    get(requestItem("action-2"), "approval-override").click();
    await flush();
    const confirmation = dialog();
    expect(confirmation?.textContent).toContain("Override the force-push guard?");
    const branches = confirmation?.querySelector('[data-testid="override-branches"]');
    expect(branches?.textContent).toContain("backend feature/shared (by sam@example.com, sam-dev)");
    const confirmButton = confirmation?.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-action"]',
    );
    expect(confirmButton?.disabled).toBe(true);
    confirmButton?.click();
    await flush();
    expect(fake.trackerOverrideGuard).not.toHaveBeenCalled();

    const understood = confirmation?.querySelector<HTMLInputElement>(
      '[data-testid="override-understood"]',
    );
    understood?.click();
    await flush();
    expect(confirmButton?.disabled).toBe(false);
    await clickInDialog("confirm-action");

    expect(fake.trackerOverrideGuard).toHaveBeenCalledWith("action-2");
    expect(fake.trackerApproveAction).not.toHaveBeenCalled();
  });

  // Jarvis only: PT reset the box on every open (approval-request.vue:65-68).
  it("unticks the override box each time the confirmation opens", async () => {
    await mountApprovals({
      trackerListActions: async () => ok([teammateAction()]),
      trackerGetPlan: plansById(teammatePlan()),
    });
    get(requestItem("action-2"), "approval-override").click();
    await flush();
    dialog()?.querySelector<HTMLInputElement>('[data-testid="override-understood"]')?.click();
    await clickInDialog("confirm-cancel");

    get(requestItem("action-2"), "approval-override").click();
    await flush();

    const box = dialog()?.querySelector<HTMLInputElement>('[data-testid="override-understood"]');
    expect(box?.checked).toBe(false);
    expect(
      dialog()?.querySelector<HTMLButtonElement>('[data-testid="confirm-action"]')?.disabled,
    ).toBe(true);
  });

  it("shows a failed decision inline and reloads the queue", async () => {
    const { fake } = await mountApprovals({
      trackerApproveAction: async () =>
        failure("A branch the plan was made from moved; make a new plan.", { kind: "conflict" }),
    });
    const queueCalls = fake.trackerListActions.mock.calls.length;

    get(requestItem(), "approval-approve").click();
    await flush();

    const error = get(requestItem(), "approval-error");
    expect(error.textContent).toContain("Could not approve the request");
    expect(error.textContent).toContain("A branch the plan was made from moved");
    expect(fake.trackerListActions.mock.calls.length).toBeGreaterThan(queueCalls);
  });

  it.each([
    ["approval-approve", "trackerApproveAction"],
    ["approval-reject", "trackerRejectAction"],
  ] as const)("keeps focus on %s when a failed decision redraws its card", async (testid, call) => {
    await mountApprovals({ [call]: async () => failure("The store is busy.") });
    const button = get(requestItem(), testid);
    button.focus();
    button.click();
    await flush();
    if (testid === "approval-reject") {
      // The confirmation hands focus back to Reject before the decision runs.
      await clickInDialog("confirm-action");
    }

    expect(find(requestItem(), "approval-error")).not.toBeNull();
    expect(document.activeElement).toBe(get(requestItem(), testid));
  });

  it("keeps the error on screen when the failed request left the queue on reload", async () => {
    const { fake } = await mountApprovals({
      trackerApproveAction: async () =>
        failure("The approval request expired.", { kind: "conflict" }),
    });
    fake.trackerListActions.mockResolvedValue(ok([]));

    get(requestItem(), "approval-approve").click();
    await flush();

    expect(document.querySelector('[data-testid="approval-request"]')).toBeNull();
    expect(get(document, "approval-error").textContent).toContain("The approval request expired.");
  });

  it("reloads the queue when main says an action changed", async () => {
    const { fake, hub } = await mountApprovals();
    fake.trackerListActions.mockResolvedValue(ok([]));

    hub.actionChanged({ actionId: "action-1", state: "expired" });
    await flush();

    expect(document.querySelector('[data-testid="approval-request"]')).toBeNull();
  });

  it("highlights the request named in the route", async () => {
    await mountApprovals({}, "action-1");

    expect(requestItem().getAttribute("aria-current")).toBe("true");
    expect(requestItem().classList).toContain("tracker-approval--highlighted");
  });

  // Jarvis only: PT scrolled to it once per id (use-approval-highlight.ts:39-52).
  it("scrolls the highlighted request into view once", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { hub } = await mountApprovals({}, "action-1");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "center" });

    hub.actionChanged({ actionId: "action-9", state: "running" });
    await flush();
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it("scrolls to the highlighted request again when shown again with it", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { screen } = await mountApprovals({}, "action-1");
    expect(scroll).toHaveBeenCalledTimes(1);

    screen.hide?.();
    screen.show?.({ screen: "approvals", highlight: "action-1" });
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it("says when the request named in the route no longer waits", async () => {
    await mountApprovals({}, "action-9");

    expect(get(document, "approval-gone").textContent).toContain("no longer waiting");
  });

  // Jarvis only: a kept screen shown again with another highlight, or none (a rail click).
  it("follows the route's highlight when shown again, and drops it on a plain visit", async () => {
    const { screen } = await mountApprovals();
    expect(requestItem().hasAttribute("aria-current")).toBe(false);

    screen.show?.({ screen: "approvals", highlight: "action-1" });
    expect(requestItem().getAttribute("aria-current")).toBe("true");

    screen.show?.({ screen: "approvals" });
    expect(requestItem().hasAttribute("aria-current")).toBe(false);
    expect(find(document, "approval-gone")).toBeNull();
  });
});

describe("a request whose plan could not be read", () => {
  const planFails = async (): Promise<Result<never>> => failure("The store is busy.");

  it.each([
    ["Approve", action(), "approval-approve"],
    ["the override", teammateAction(), "approval-override"],
  ])("disables %s until a retry shows the plan", async (_case, request, testid) => {
    const { fake } = await mountApprovals({
      trackerListActions: async () => ok([request]),
      trackerGetPlan: planFails,
    });
    const item = (): HTMLElement => requestItem(request.actionId);

    expect(get(item(), "approval-plan-error").textContent).toContain("The store is busy.");
    expect((get(item(), testid) as HTMLButtonElement).disabled).toBe(true);
    expect((get(item(), "approval-reject") as HTMLButtonElement).disabled).toBe(false);

    fake.trackerGetPlan.mockImplementation(async (planId) =>
      ok(planId === "plan-2" ? teammatePlan() : actionPlan()),
    );
    get(item(), "approval-plan-error").querySelector("button")?.click();
    await flush();

    expect(find(item(), "approval-plan-error")).toBeNull();
    expect(find(item(), "plan-steps")).not.toBeNull();
    expect((get(item(), testid) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("deciding", () => {
  it("sends one approval for a double click", async () => {
    const reply = deferred<Result<Tracker.Action>>();
    const { fake } = await mountApprovals({ trackerApproveAction: () => reply.promise });

    const approve = get(requestItem(), "approval-approve");
    approve.click();
    approve.click();
    reply.resolve(ok(action({ state: "approved", approvedBy: "user" })));
    await flush();

    expect(fake.trackerApproveAction).toHaveBeenCalledOnce();
  });

  it("moves focus to the queue heading when a request leaves with its confirmation open", async () => {
    const { fake, hub } = await mountApprovals();
    get(requestItem(), "approval-reject").click();
    await flush();
    expect(dialog()).not.toBeNull();

    fake.trackerListActions.mockResolvedValue(ok([]));
    hub.actionChanged({ actionId: "action-1", state: "expired" });
    await flush();

    expect(document.querySelector('[data-testid="approval-request"]')).toBeNull();
    expect(dialog()).toBeNull();
    expect(document.activeElement?.id).toBe("tracker-approvals-queue-heading");
  });
});

describe('the "no longer waiting" notice', () => {
  it("does not show for the user's own decision on the highlighted request", async () => {
    const { fake } = await mountApprovals(
      {
        trackerApproveAction: async (actionId) =>
          ok(action({ actionId, state: "approved", approvedBy: "user" })),
      },
      "action-1",
    );
    fake.trackerListActions.mockResolvedValue(ok([]));

    get(requestItem(), "approval-approve").click();
    await flush();

    expect(document.querySelector('[data-testid="approval-request"]')).toBeNull();
    expect(find(document, "approval-gone")).toBeNull();
  });

  it("waits for the queue read a notification click starts", async () => {
    const { fake, hub, screen } = await mountApprovals();
    const reload = deferred<Result<Tracker.Action[]>>();
    fake.trackerListActions.mockReturnValue(reload.promise);

    // The view's open-approval: the queue read starts, then the route moves to the request.
    void hub.approvals.loadQueue();
    screen.show?.({ screen: "approvals", highlight: "action-7" });
    await flush();
    expect(find(document, "approval-gone")).toBeNull();

    reload.resolve(ok([action(), action({ actionId: "action-7" })]));
    await flush();
    expect(find(document, "approval-gone")).toBeNull();
    expect(requestItem("action-7").getAttribute("aria-current")).toBe("true");
  });

  it("does not show when the queue read failed", async () => {
    const { fake, hub, screen } = await mountApprovals();
    fake.trackerListActions.mockResolvedValue(failure("The store is busy."));

    void hub.approvals.loadQueue();
    screen.show?.({ screen: "approvals", highlight: "action-7" });
    await flush();

    expect(find(document, "approvals-error")).not.toBeNull();
    expect(find(document, "approval-gone")).toBeNull();
  });

  // Jarvis only: the first load failed, so the title says nothing has loaded yet.
  it("titles a failed first load and a failed reload apart", async () => {
    const { fake, hub } = await mountApprovals({
      trackerListActions: async () => failure("The store is busy."),
    });
    expect(get(document, "approvals-error").textContent).toContain(
      "Could not load the approval queue",
    );

    fake.trackerListActions.mockResolvedValue(ok([action()]));
    await hub.approvals.loadQueue();
    await flush();
    fake.trackerListActions.mockResolvedValue(failure("The store is busy."));
    await hub.approvals.loadQueue();
    await flush();

    expect(get(document, "approvals-error").textContent).toContain(
      "Could not reload the approval queue; showing the last one loaded",
    );
    expect(find(document, "approval-request")).not.toBeNull();
  });
});

describe("the activity log", () => {
  it("lists entries newest first with the time, action, state change and error", async () => {
    await mountApprovals({
      trackerListActivity: async () =>
        ok([
          activityEntry({ id: 1, at: "2026-11-10T10:05:00.000Z" }),
          activityEntry({
            id: 2,
            at: "2026-11-10T10:06:00.000Z",
            fromState: "awaiting-approval",
            toState: "expired",
            error: "The repo changed since the request.",
          }),
        ]),
    });

    const entries = [...document.querySelectorAll<HTMLElement>('[data-testid="activity-entry"]')];
    expect(entries).toHaveLength(2);
    expect(text(entries[0]?.querySelector('[data-testid="activity-transition"]'))).toBe(
      "waiting for approval → expired",
    );
    expect(text(entries[0]?.querySelector('[data-testid="activity-error"]'))).toBe(
      "The repo changed since the request.",
    );
    expect(entries[0]?.textContent).toContain("Test action");
    expect(entries[0]?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-11-10T10:06:00.000Z",
    );
    expect(text(entries[1]?.querySelector('[data-testid="activity-transition"]'))).toBe(
      "created, waiting for approval",
    );
  });

  it("reloads on an action change once shown", async () => {
    const { fake, hub } = await mountApprovals();
    const before = fake.trackerListActivity.mock.calls.length;

    hub.actionChanged({ actionId: "action-1", state: "rejected" });
    await flush();

    expect(fake.trackerListActivity.mock.calls.length).toBe(before + 1);
  });

  it("stops reloading on action events once the screen is left", async () => {
    const { fake, hub, screen } = await mountApprovals();
    screen.hide?.();
    const before = fake.trackerListActivity.mock.calls.length;
    const queueBefore = fake.trackerListActions.mock.calls.length;

    hub.actionChanged({ actionId: "action-1", state: "rejected" });
    await flush();

    expect(fake.trackerListActions.mock.calls.length).toBe(queueBefore + 1);
    expect(fake.trackerListActivity.mock.calls.length).toBe(before);
  });

  // Jarvis only: the view keeps the screen; a sync or a write reloads it while it is off screen.
  // The hub's action events keep the queue (the badge) and the conflicts fresh meanwhile.
  it("reads nothing on a background reload once the screen is left, and again once shown", async () => {
    const { fake, screen } = await mountApprovals();
    screen.hide?.();
    const counts = () => [
      fake.trackerListActions.mock.calls.length,
      fake.trackerListActivity.mock.calls.length,
      fake.trackerListConflictDetails.mock.calls.length,
    ];
    const before = counts();

    await screen.reload?.();
    expect(counts()).toEqual(before);

    screen.show?.({ screen: "approvals" });
    await screen.reload?.();
    expect(counts()).toEqual(before.map((count) => count + 1));
  });

  it("shows the steps and the full pre-push SHA, selectable", async () => {
    const sha = "abcdef0123456789abcdef0123456789abcdef01";
    await mountApprovals({
      trackerListActivity: async () =>
        ok([
          activityEntry({
            fromState: "running",
            toState: "succeeded",
            steps: [
              {
                kind: "push",
                repositoryId: "repo-backend",
                branch: "feature/login",
                detail: "Push feature/login",
              },
            ],
            prePushShas: [
              { repositoryId: "repo-backend", branch: "feature/login", sha },
              { repositoryId: "repo-backend", branch: "feature/new", sha: null },
            ],
          }),
        ]),
    });

    const entry = get(document, "activity-entry");
    expect(get(entry, "activity-steps").textContent).toContain("Push: Push feature/login");
    const shown = get(entry, "activity-pre-push-sha");
    expect(shown.textContent).toBe(sha);
    expect(shown.classList).toContain("select-all");
    expect(text(get(entry, "activity-pre-push"))).toContain(
      "feature/new didn't exist before the push",
    );
  });

  it("lists a send's outcome per repo", async () => {
    await mountApprovals({
      trackerListActivity: async () =>
        ok([
          activityEntry({
            kind: "send-to-environment",
            fromState: "running",
            toState: "failed",
            error:
              "Sending F-0001 to dev failed in 1 of 2 repos. mobile: failed: GitHub refused the PR.",
            outcome: {
              summary: "Sending F-0001 to dev failed in 1 of 2 repos.",
              details: [
                "backend: opened PR #31 feature/login--dev → dev.",
                "mobile: failed: GitHub refused the PR.",
              ],
            },
          }),
        ]),
    });

    const entry = get(document, "activity-entry");
    expect(entry.textContent).toContain("Send to environment");
    // The error only repeats the summary, so it isn't shown twice.
    expect(find(entry, "activity-error")).toBeNull();
    expect((entry.textContent ?? "").split("failed in 1 of 2 repos.")).toHaveLength(2);
    const details = [...get(entry, "activity-outcome-details").querySelectorAll("li")];
    expect(details.map((line) => text(line))).toEqual([
      "backend: opened PR #31 feature/login--dev → dev.",
      "mobile: failed: GitHub refused the PR.",
    ]);
  });

  // Jarvis only: PT's empty and error states of the log (approvals-view.vue:235-248).
  it("says no actions yet, and shows a failed read with a retry", async () => {
    const { fake } = await mountApprovals({
      trackerListActivity: async () => failure("The store is busy."),
    });
    expect(get(document, "activity-error-state").textContent).toContain(
      "Could not load the activity log",
    );

    fake.trackerListActivity.mockResolvedValue(ok([]));
    get(document, "activity-error-state").querySelector("button")?.click();
    await flush();

    expect(find(document, "activity-error-state")).toBeNull();
    expect(document.body.textContent).toContain("No actions yet.");
  });
});

describe("a send waiting for approval", () => {
  it("names the feature and environment, and shows each repo with its route", async () => {
    await mountApprovals({
      trackerListActions: async () => ok([action({ kind: "send-to-environment" })]),
      trackerGetPlan: plansById(sendPlan()),
    });

    const item = requestItem();
    expect(text(item.querySelector("h3"))).toBe("Send to environment · F-0001 → dev");
    const parts = [...item.querySelectorAll<HTMLElement>('[data-testid="plan-send-part"]')];
    expect(parts.map((part) => part.dataset.route)).toEqual(["copy", "direct-pr"]);
    expect(get(item, "plan-send-warnings").textContent).toContain("would also bring 1 commit");
    expect(get(item, "plan-not-sent").textContent).toContain("portal: already in dev.");
    expect(find(item, "approval-approve")).not.toBeNull();
  });
});

describe("kept conflicts on Approvals", () => {
  it("lists none while no conflict is kept", async () => {
    await mountApprovals();

    expect(find(document, "approvals-conflicts")).toBeNull();
  });

  it("lists each kept conflict with its feature, environment and action, until continued or aborted", async () => {
    const { fake, hub } = await mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListConflictDetails: async () =>
        ok([
          conflictDetails(),
          conflictDetails({
            actionId: "action-2",
            featureId: "F-0002",
            environment: "uat",
            conflictingFiles: ["api/routes.ts"],
          }),
        ]),
    });

    const section = get(document, "approvals-conflicts");
    expect(section.textContent).toContain("Conflicts");
    const panels = [...section.querySelectorAll<HTMLElement>('[data-testid="conflict-panel"]')];
    expect(panels.map((panel) => panel.dataset.actionId)).toEqual(["action-1", "action-2"]);
    expect(panels[0]?.querySelector('[data-testid="conflict-context"]')?.textContent).toContain(
      "F-0001 → dev",
    );
    expect(panels[1]?.querySelector('[data-testid="conflict-files"]')?.textContent).toContain(
      "api/routes.ts",
    );
    expect(panels[0]?.querySelector('[data-testid="conflict-path"]')?.textContent).toBe(
      conflictDetails().worktreePath,
    );

    // An abort elsewhere (or an agent's) ends one: the event reloads the list.
    fake.trackerListConflictDetails.mockResolvedValue(ok([conflictDetails()]));
    hub.actionChanged({ actionId: "action-2", state: "aborted" });
    await flush();
    expect(document.querySelectorAll('[data-testid="conflict-panel"]')).toHaveLength(1);
  });

  it("opens the plan dialog on Continue… with the continue plan", async () => {
    const { fake } = await mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerPlanAction: async () => ok(continuePlan()),
      trackerGetPlan: plansById(continuePlan()),
    });

    get(document, "conflict-continue").click();
    await flush();

    expect(fake.trackerPlanAction).toHaveBeenCalledWith("continue-conflict", {
      action: "action-1",
      repository: "repo-backend",
    });
    expect(
      document.body.querySelector('[data-testid="plan-dialog"] [data-testid="plan-target"]')
        ?.textContent,
    ).toContain("continues action-1");
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  it("closes the plan dialog its Continue… opened when the screen goes", async () => {
    const { screen } = await mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerPlanAction: async () => ok(continuePlan()),
      trackerGetPlan: plansById(continuePlan()),
    });
    get(document, "conflict-continue").click();
    await flush();
    expect(find(document.body, "plan-dialog")).not.toBeNull();

    screen.dispose?.();
    mounted = undefined;
    expect(find(document.body, "plan-dialog")).toBeNull();
  });

  it("keeps a panel and its Continue… plan when the conflict changes meanwhile", async () => {
    const planned = deferred<Result<Tracker.ActionPlan>>();
    const { fake, hub } = await mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerPlanAction: () => planned.promise,
      trackerGetPlan: plansById(continuePlan()),
    });
    const panel = get(document, "conflict-panel");
    get(panel, "conflict-continue").click();
    await flush();

    fake.trackerListConflictDetails.mockResolvedValue(
      ok([conflictDetails({ conflictingFiles: ["src/login.ts", "src/router.ts"] })]),
    );
    hub.actionChanged({ actionId: "action-1", state: "conflict" });
    await flush();
    expect(get(document, "conflict-panel")).toBe(panel);
    expect(get(panel, "conflict-files").textContent).toContain("src/router.ts");

    planned.resolve(ok(continuePlan()));
    await flush();
    expect(
      document.body.querySelector('[data-testid="plan-dialog"] [data-testid="plan-target"]')
        ?.textContent,
    ).toContain("continues action-1");
  });

  it("reads a partial abort in the activity log as a change inside the conflict", async () => {
    await mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListActivity: async () =>
        ok([
          activityEntry({
            kind: "send-to-environment",
            fromState: "conflict",
            toState: "conflict",
            outcome: { summary: "backend: the conflict was aborted by the user.", details: [] },
          }),
        ]),
    });

    const entry = get(document, "activity-entry");
    expect(text(get(entry, "activity-transition"))).toBe("still stopped on a conflict");
    expect(entry.textContent).toContain("backend: the conflict was aborted by the user.");
  });

  it("nests each panel heading under Conflicts, and focuses the log after the last abort", async () => {
    const { fake, hub } = await mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerAbortConflict: async () => ok(action({ state: "aborted" })),
    });
    const panel = get(document, "conflict-panel");
    expect(get(panel, "conflict-heading").tagName).toBe("H3");

    fake.trackerListConflictDetails.mockResolvedValue(ok([]));
    get(panel, "conflict-abort").click();
    await flush();
    expect(dialog()?.textContent).toContain("Abort the conflict in backend?");
    await clickInDialog("confirm-action");

    expect(fake.trackerAbortConflict).toHaveBeenCalledWith("action-1", "repo-backend");
    expect(find(document, "approvals-conflicts")).toBeNull();
    expect(document.activeElement?.id).toBe("tracker-approvals-activity-heading");
    // The view's sr-only line reads it out (tracker-view.test.ts); the hub holds it.
    expect(hub.conflicts.announcement()).toBe("Conflict in backend aborted");
  });
});

// Jarvis only: the screen in Arabic: one h1, Arabic words, names left to right.
describe("in Arabic", () => {
  it("draws the queue in Arabic with the branch isolated", async () => {
    const fake = fakeApi({
      trackerListActions: async () => ok([teammateAction()]),
      trackerGetPlan: plansById(teammatePlan()),
    });
    const context = {
      api: fake as unknown as ScreenContext["api"],
      language: "ar" as const,
      actions: createActionHub(fake),
      openFeature: vi.fn(),
      navigate: vi.fn(),
      replaceRoute: vi.fn(),
      openSettings: vi.fn(),
      replaceFeatureRef: vi.fn(),
      settings: () => undefined,
      settingsError: () => undefined,
      reloadSettings: vi.fn(async () => {}),
    } satisfies ScreenContext;
    const screen = createApprovalsScreen(context, { screen: "approvals" });
    document.body.append(screen.element);
    mounted = { screen, host: screen.element };
    await flush();

    expect(document.querySelectorAll("h1")).toHaveLength(1);
    expect(document.body.textContent).toContain("بانتظارك");
    expect(document.body.textContent).toContain("فرع زميل");
    const branch = [...document.querySelectorAll<HTMLElement>("bdi")].find(
      (node) => node.textContent === "feature/shared",
    );
    expect(branch?.dir).toBe("ltr");
  });

  it("draws a send's target right to left with the ids isolated", async () => {
    const fake = fakeApi({
      trackerListActions: async () => ok([action({ kind: "send-to-environment" })]),
      trackerGetPlan: plansById(sendPlan()),
    });
    const context = {
      api: fake as unknown as ScreenContext["api"],
      language: "ar" as const,
      actions: createActionHub(fake),
      openFeature: vi.fn(),
      navigate: vi.fn(),
      replaceRoute: vi.fn(),
      openSettings: vi.fn(),
      replaceFeatureRef: vi.fn(),
      settings: () => undefined,
      settingsError: () => undefined,
      reloadSettings: vi.fn(async () => {}),
    } satisfies ScreenContext;
    const screen = createApprovalsScreen(context, { screen: "approvals" });
    document.body.append(screen.element);
    mounted = { screen, host: screen.element };
    await flush();

    const target = get(get(document, "approval-target"), "approval-target-text");
    expect(target.dir).toBe("rtl");
    expect(target.textContent).toBe("\u2068F-0001\u2069 ← \u2068dev\u2069");
  });
});

// PT views/approvals/approvals-restore.test.ts (spec 021): a delete's activity log entry restores
// each branch it deleted.
describe("restore in the activity log", () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  const DELETED = activityEntry({
    id: 2,
    actionId: "action-9",
    kind: "delete-branches",
    fromState: "running",
    toState: "succeeded",
    requestedBy: { type: "user" },
    confirmedBy: { type: "user" },
    outcome: { summary: "backend: deleted 2 of 2 branches.", details: [] },
  });
  const GONE = deletedBranch({
    branch: "feature/recloned",
    sha: "fedcba9876543210fedcba9876543210fedcba98",
    restorable: false,
  });
  const running = action({ actionId: "action-10", kind: "restore-branch", state: "running" });

  const mountRestore = (over: Partial<ApprovalsApi> = {}) =>
    mountApprovals({
      trackerListActions: async () => ok([]),
      trackerListActivity: async () =>
        ok([
          // Only the finished entry offers Restore, not the one that started the run.
          activityEntry({
            id: 1,
            actionId: "action-9",
            kind: "delete-branches",
            toState: "running",
            requestedBy: { type: "user" },
            confirmedBy: { type: "user" },
          }),
          DELETED,
        ]),
      trackerListDeletedBranches: async () =>
        ok([deletedBranch(), GONE, deletedBranch({ actionId: "action-3", branch: "other" })]),
      trackerGetPlan: async () => ok(restorePlan()),
      trackerPlanAction: async () => ok(restorePlan()),
      trackerConfirmPlan: async () => ok(running),
      trackerGetAction: async () => ok(running),
      ...over,
    });

  const entries = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="activity-entry"]'),
  ];
  const restoreDialog = (): HTMLElement | null =>
    document.body.querySelector<HTMLElement>('[data-testid="restore-dialog"]');
  const inRestore = (testid: string): HTMLElement | null =>
    restoreDialog()?.querySelector<HTMLElement>(`[data-testid="${testid}"]`) ?? null;

  it("lists the delete's branches on its finished entry, Restore on those the mirror keeps", async () => {
    await mountRestore();

    // Newest first: the finished entry, then the one that started it.
    const [finished, started] = entries();
    expect(started?.querySelector('[data-testid="activity-deleted-branches"]')).toBeNull();
    const list = finished?.querySelector('[data-testid="activity-deleted-branches"]');
    expect(list?.getAttribute("aria-label")).toBe("Deleted branches");
    const branches = [
      ...(finished?.querySelectorAll<HTMLElement>('[data-testid="deleted-branch"]') ?? []),
    ];
    expect(branches.map((each) => each.dataset.branchName)).toEqual([
      "feature/old",
      "feature/recloned",
    ]);
    expect(branches[0]?.querySelector('[data-testid="deleted-branch-restore"]')).not.toBeNull();
    expect(branches[1]?.querySelector('[data-testid="deleted-branch-restore"]')).toBeNull();
    expect(
      branches[1]?.querySelector('[data-testid="deleted-branch-manual-command"]')?.textContent,
    ).toBe(
      "git fetch origin 'fedcba9876543210fedcba9876543210fedcba98' && git push --force-with-lease='refs/heads/feature/recloned:' origin 'fedcba9876543210fedcba9876543210fedcba98:refs/heads/feature/recloned'",
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it("plans the restore, shows the branch and SHA, and confirms with no typed count", async () => {
    const { fake } = await mountRestore();

    entries()[0]?.querySelector<HTMLElement>('[data-testid="deleted-branch-restore"]')?.click();
    await flush();

    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("restore-branch", {
      repository: "repo-backend",
      branch: "feature/old",
      sha: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(inRestore("restore-branch")?.textContent?.trim()).toBe("feature/old");
    expect(inRestore("restore-sha")?.textContent).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(restoreDialog()?.textContent).toContain("only if the name is free");
    expect(inRestore("restore-steps")?.textContent).toContain(
      "Re-create feature/old at 0123456789ab",
    );

    (inRestore("restore-confirm") as HTMLButtonElement | null)?.click();
    await flush();

    expect(fake.trackerConfirmPlan).toHaveBeenCalledExactlyOnceWith("plan-restore");
    expect(inRestore("restore-result")?.textContent).toContain("Running");
  });

  it("shows core's refusal when the restore can't be planned", async () => {
    const { fake } = await mountRestore({
      trackerPlanAction: async () =>
        failure("backend has a branch named feature/old again, so restoring would overwrite it.", {
          kind: "conflict",
        }),
    });

    entries()[0]?.querySelector<HTMLElement>('[data-testid="deleted-branch-restore"]')?.click();
    await flush();

    expect(inRestore("restore-plan-error")?.textContent).toContain(
      "has a branch named feature/old again",
    );
    expect((inRestore("restore-confirm") as HTMLButtonElement | null)?.disabled).toBe(true);
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  // Jarvis only.
  it("says the deleted branches couldn't be read, so Restore is unavailable, and retries", async () => {
    const { fake } = await mountRestore({
      trackerListDeletedBranches: async () => failure("The store is busy."),
    });

    const error = document.querySelector<HTMLElement>('[data-testid="activity-deleted-error"]');
    expect(error?.textContent).toContain(
      "Could not load the deleted branches; Restore is unavailable",
    );
    expect(document.querySelector('[data-testid="deleted-branch"]')).toBeNull();

    fake.trackerListDeletedBranches.mockResolvedValue(ok([deletedBranch()]));
    error?.querySelector("button")?.click();
    await flush();
    expect(document.querySelector('[data-testid="activity-deleted-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="deleted-branch"]')).not.toBeNull();
  });

  it("reads the deleted branches again with every activity load", async () => {
    const { fake, hub } = await mountRestore();
    const reads = fake.trackerListDeletedBranches.mock.calls.length;
    expect(reads).toBeGreaterThan(0);

    hub.actionChanged({ actionId: "action-10", state: "succeeded" });
    await flush();

    expect(fake.trackerListDeletedBranches.mock.calls.length).toBe(reads + 1);
  });

  it("puts focus on the Activity heading when the dialog closes with its opener gone", async () => {
    await mountRestore();
    const restore = entries()[0]?.querySelector<HTMLElement>(
      '[data-testid="deleted-branch-restore"]',
    );
    restore?.focus();
    restore?.click();
    await flush();
    restore?.remove();
    inRestore("restore-cancel")?.click();
    await flush();

    expect(document.activeElement).toBe(
      document.getElementById("tracker-approvals-activity-heading"),
    );
  });

  it("plans nothing until Restore… is clicked, and runs nothing until Confirm", async () => {
    const { fake } = await mountRestore();

    expect(fake.trackerPlanAction).not.toHaveBeenCalled();
    entries()[0]?.querySelector<HTMLElement>('[data-testid="deleted-branch-restore"]')?.click();
    await flush();
    expect(document.activeElement).toBe(inRestore("restore-cancel"));
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });
});
