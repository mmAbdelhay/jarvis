// The core's end of PT apps/desktop/src/main/action-events.ts (its tests ported): every stored
// change goes to the window as tracker:actionChanged, and each event that needs the user becomes
// one tracker:alert for main to show (tracker-alerts.ts). Jarvis adds the outcome alerts D13 asks
// for (finished, failed, conflict kept) beside PT's approval request.
import type { Action, ActionEvent, ActionPlan, Repository } from "@jarvis/core/tracker";
import { describe, expect, it, vi } from "vitest";
import {
  createTrackerActionEvents,
  type TrackerActionChange,
  type TrackerActionEventsService,
  type TrackerAlert,
  trackerAlertText,
} from "./tracker-action-events.js";

const action = (overrides: Partial<Action> = {}): Action => ({
  actionId: "action-1",
  planId: "plan-1",
  kind: "test-noop",
  state: "awaiting-approval",
  requestedBy: { type: "agent", name: "claude" },
  confirmedBy: { type: "agent", name: "claude" },
  approvedBy: null,
  needsGuardOverride: false,
  guardOverriddenAt: null,
  createdAt: "2026-11-10T09:00:00.000Z",
  updatedAt: "2026-11-10T09:00:00.000Z",
  approvalExpiresAt: "2026-11-11T09:00:00.000Z",
  decidedAt: null,
  startedAt: null,
  finishedAt: null,
  outcome: null,
  prePushShas: [],
  error: null,
  ...overrides,
});

const requested = (overrides: Partial<Action> = {}): ActionEvent => ({
  type: "approval-requested",
  action: action(overrides),
});

const changed = (overrides: Partial<Action> = {}): ActionEvent => ({
  type: "action-changed",
  action: action(overrides),
});

// `null` for a plan with no repo: `undefined` would fall back to the default.
const fakeService = (repositoryId: string | null = "repo-backend"): TrackerActionEventsService => ({
  getPlan: () =>
    Promise.resolve({
      target: repositoryId === null ? {} : { repositoryId },
    } as ActionPlan),
  listRepositories: () => Promise.resolve([{ id: "repo-backend", label: "backend" } as Repository]),
});

const setup = ({
  service = fakeService(),
  alert,
}: {
  service?: TrackerActionEventsService;
  alert?: (alert: TrackerAlert) => void;
} = {}) => {
  const changes: TrackerActionChange[] = [];
  const alerts: TrackerAlert[] = [];
  const onError = vi.fn<(error: unknown) => void>();
  const events = createTrackerActionEvents({
    service,
    changed: (change) => changes.push(change),
    alert: alert ?? ((each) => alerts.push(each)),
    onError,
    language: "en",
  });
  return { events, forward: events.handle, changes, alerts, onError };
};

// The notice is built after an awaited lookup; this lets it land.
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe("trackerAlertText", () => {
  it("names the kind, the repo and the agent that asked", () => {
    expect(trackerAlertText("approval", action(), "backend", "en")).toEqual({
      title: "Tracker: approval needed",
      body: "Test action on backend, asked by claude.",
    });
  });

  it('says "an agent" when the agent gave no name, and leaves out a missing repo', () => {
    expect(
      trackerAlertText("approval", action({ confirmedBy: { type: "agent" } }), undefined, "en")
        .body,
    ).toBe("Test action, asked by an agent.");
  });

  it('says "you" when the user confirmed it', () => {
    expect(
      trackerAlertText("approval", action({ confirmedBy: { type: "user" } }), undefined, "en").body,
    ).toBe("Test action, asked by you.");
  });

  it("names a finished, a failed and a kept-conflict run", () => {
    const send = action({ kind: "send-to-environment" });
    expect(trackerAlertText("succeeded", send, "backend", "en")).toEqual({
      title: "Tracker: action finished",
      body: "Send to environment on backend finished.",
    });
    expect(trackerAlertText("failed", send, "backend", "en")).toEqual({
      title: "Tracker: action failed",
      body: "Send to environment on backend failed.",
    });
    expect(trackerAlertText("conflict", send, undefined, "en")).toEqual({
      title: "Tracker: conflict kept",
      body: "Send to environment stopped on a conflict; its worktree is kept to continue or abort.",
    });
  });

  it("speaks Arabic, keeping the repo and the agent name isolated", () => {
    const text = trackerAlertText("approval", action(), "backend", "ar");
    expect(text.title).toBe("المتتبّع: مطلوبة موافقتك");
    expect(text.body).toBe("إجراء تجريبي على ⁨backend⁩، طلبه ⁨claude⁩.");
    expect(trackerAlertText("failed", action(), undefined, "ar").body).toBe("فشل إجراء تجريبي.");
  });

  it("shows a kind it has no name for as it is", () => {
    expect(
      trackerAlertText("succeeded", action({ kind: "new-kind" as never }), undefined, "en").body,
    ).toBe("new-kind finished.");
  });
});

describe("createTrackerActionEvents", () => {
  it("sends each stored change as tracker:actionChanged with the id and state", () => {
    const { forward, changes, alerts } = setup();

    forward(changed({ state: "running" }));

    expect(changes).toEqual([{ actionId: "action-1", state: "running" }]);
    expect(alerts).toEqual([]);
  });

  it("raises one alert per approval request, and sends no change for it", async () => {
    const { forward, changes, alerts } = setup();

    forward(requested());
    forward(requested());
    forward(requested({ actionId: "action-2" }));
    await settle();

    expect(alerts).toEqual([
      {
        actionId: "action-1",
        kind: "approval",
        title: "Tracker: approval needed",
        body: "Test action on backend, asked by claude.",
      },
      {
        actionId: "action-2",
        kind: "approval",
        title: "Tracker: approval needed",
        body: "Test action on backend, asked by claude.",
      },
    ]);
    expect(changes).toEqual([]);
  });

  it("still alerts, without the repo, when the plan has none or cannot be read", async () => {
    const failing: TrackerActionEventsService = {
      getPlan: () => Promise.reject(new Error("store closed")),
      listRepositories: () => Promise.resolve([]),
    };
    const withoutRepo = setup({ service: fakeService(null) });
    const unreadable = setup({ service: failing });

    withoutRepo.forward(requested());
    unreadable.forward(requested());
    await settle();

    expect(withoutRepo.alerts[0]?.body).toBe("Test action, asked by claude.");
    expect(unreadable.alerts[0]?.body).toBe("Test action, asked by claude.");
    expect(unreadable.onError).not.toHaveBeenCalled();
  });

  it("reports an alert that fails to go out, never throwing back into the service", async () => {
    const { forward, onError } = setup({
      alert: () => {
        throw new Error("no window");
      },
    });

    expect(() => {
      forward(requested());
    }).not.toThrow();
    await settle();

    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("no window"));
  });

  it("forgets a request once it is decided, and alerts a later request again", async () => {
    const { forward, alerts } = setup();

    forward(requested());
    await settle();
    forward(changed({ state: "awaiting-approval" }));
    forward(requested());
    await settle();
    expect(alerts).toHaveLength(1);

    forward(changed({ state: "rejected" }));
    // The id is forgotten with the decision, so the set doesn't grow with every request.
    forward(requested());
    await settle();
    expect(alerts).toHaveLength(2);
  });

  it("raises nothing for a request decided while its notice was being built", async () => {
    const { forward, alerts } = setup();

    forward(requested());
    forward(changed({ state: "approved" }));
    await settle();

    expect(alerts).toEqual([]);
  });

  it("raises and sends nothing once disposed (the app is quitting)", async () => {
    const { events, forward, alerts, changes } = setup();

    forward(requested());
    events.dispose();
    await settle();
    forward(changed({ state: "succeeded" }));
    forward(requested({ actionId: "action-2" }));
    await settle();

    expect(alerts).toEqual([]);
    expect(changes).toEqual([]);
  });

  // D13: the outcomes that need the user too.
  it.each([
    ["succeeded", "Tracker: action finished"],
    ["failed", "Tracker: action failed"],
    ["conflict", "Tracker: conflict kept"],
  ] as const)("raises one alert when a run ends %s", async (state, title) => {
    const { forward, alerts, changes } = setup();

    forward(changed({ state, confirmedBy: { type: "user" } }));
    forward(changed({ state, confirmedBy: { type: "user" } }));
    await settle();

    expect(alerts).toEqual([expect.objectContaining({ actionId: "action-1", kind: state, title })]);
    expect(changes).toHaveLength(2);
  });

  it.each(["approved", "running", "rejected", "expired", "aborted", "continued"] as const)(
    "raises no alert for an action that became %s",
    async (state) => {
      const { forward, alerts } = setup();

      forward(changed({ state }));
      await settle();

      expect(alerts).toEqual([]);
    },
  );
});
