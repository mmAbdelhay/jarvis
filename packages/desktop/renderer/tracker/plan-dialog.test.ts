// @vitest-environment jsdom
//
// The plan dialog (P4 T5; catalog §4.10): every case of PT components/approvals/plan/
// plan-dialog.test.ts, against the createElement dialog. PT opened one dialog component and
// toggled `open`; here each openPlanDialog() is one open, so PT's "reopen" cases open it twice.
// Action events reach it through the route's action hub (tracker-view.ts feeds it the pushes).
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import {
  action,
  actionPlan,
  conflictDetails,
  continuePlan,
  deferred,
  guardResult,
  sendPlan,
  syncCopyPlan,
  teammateGuard,
} from "./__fixtures__/action-fixtures.js";
import { repository } from "./__fixtures__/fake-tracker.js";
import { createActionHub } from "./action-hub.js";
import { CLOCK_TICK_MS, openPlanDialog, type PlanDialogApi } from "./plan-dialog.js";
import type { ScreenContext, TrackerSettingsSnapshot } from "./screens.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (message: string, extra: Partial<Tracker.TrackerError> = {}): Result<never> => ({
  ok: false,
  error: { kind: "other", message, ...extra },
});

type FakeApi = PlanDialogApi &
  Pick<
    ScreenContext["api"],
    "trackerListActions" | "trackerListActivity" | "trackerListConflictDetails"
  >;

function fakeApi(plan: Tracker.ActionPlan, over: Partial<FakeApi> = {}) {
  return {
    trackerGetPlan: vi.fn<FakeApi["trackerGetPlan"]>(over.trackerGetPlan ?? (async () => ok(plan))),
    trackerConfirmPlan: vi.fn<FakeApi["trackerConfirmPlan"]>(
      over.trackerConfirmPlan ?? (async () => failure("Not stubbed")),
    ),
    trackerGetAction: vi.fn<FakeApi["trackerGetAction"]>(
      over.trackerGetAction ?? (async () => failure("Not stubbed")),
    ),
    trackerPlanAction: vi.fn<FakeApi["trackerPlanAction"]>(
      over.trackerPlanAction ?? (async () => failure("Not stubbed")),
    ),
    trackerAbortConflict: vi.fn<FakeApi["trackerAbortConflict"]>(
      over.trackerAbortConflict ?? (async () => failure("Not stubbed")),
    ),
    trackerListConflictDetails: vi.fn<FakeApi["trackerListConflictDetails"]>(
      over.trackerListConflictDetails ?? (async () => ok([])),
    ),
    trackerListActions: vi.fn<FakeApi["trackerListActions"]>(async () => ok([])),
    trackerListActivity: vi.fn<FakeApi["trackerListActivity"]>(async () => ok([])),
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

let handles: Array<{ close(): void }> = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const handle of handles) handle.close();
  handles = [];
  document.body.replaceChildren();
});

function mountDialog(
  plan: Tracker.ActionPlan,
  over: Partial<FakeApi> = {},
  repositories: Tracker.Repository[] = [repository()],
  language: "ar" | "en" = "en",
) {
  const fake = fakeApi(plan, over);
  const hub = createActionHub(fake);
  const snapshot = {
    settings: { openWorkspaceId: null } as Tracker.AppSettings,
    workspaces: [],
    openWorkspaceId: undefined,
    repositories,
    environments: [],
  } satisfies TrackerSettingsSnapshot;
  const context = {
    api: fake as unknown as ScreenContext["api"],
    language,
    actions: hub,
    navigate: vi.fn<ScreenContext["navigate"]>(),
    settings: () => snapshot,
  } satisfies Pick<ScreenContext, "api" | "language" | "actions" | "navigate" | "settings">;
  // A button outside the dialog that opened it, as a screen's would.
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const open = (planId = "plan-1") => {
    const handle = openPlanDialog(context, planId);
    handles.push(handle);
    return handle;
  };
  return { fake, hub, context, opener, open };
}

const inDialog = (testid: string): HTMLElement | null =>
  document.body.querySelector<HTMLElement>(`[data-testid="plan-dialog"] [data-testid="${testid}"]`);
const confirmButton = (): HTMLButtonElement | null =>
  inDialog("plan-confirm") as HTMLButtonElement | null;
const clickConfirm = async (): Promise<void> => {
  confirmButton()?.click();
  await flush();
};

describe("the plan dialog", () => {
  it("shows the steps, the accounts and the expiry, with Confirm enabled", async () => {
    const { fake, open } = mountDialog(actionPlan());
    open();
    await flush();

    expect(fake.trackerGetPlan).toHaveBeenCalledWith("plan-1");
    expect(inDialog("plan-steps")?.textContent).toContain("Push feature/login");
    expect(inDialog("plan-steps")?.textContent).toContain("backend");
    expect(inDialog("plan-accounts")?.textContent).toContain("jane-work");
    expect(inDialog("plan-expiry")?.textContent).toContain("Expires");
    expect(confirmButton()?.disabled).toBe(false);
  });

  it("is an alert dialog that opens on Cancel and never confirms by itself", async () => {
    const { fake, open, opener } = mountDialog(actionPlan());
    const handle = open();
    await flush();

    const box = document.body.querySelector<HTMLElement>('[data-testid="plan-dialog"]');
    expect(box?.getAttribute("role")).toBe("alertdialog");
    expect(box?.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(inDialog("plan-cancel"));
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();

    inDialog("plan-cancel")?.click();
    expect(await handle.closed).toBeNull();
    expect(document.body.querySelector('[data-testid="plan-dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  it("shows the full lease SHA, selectable", async () => {
    const leaseSha = "1111111111111111111111111111111111111111";
    const { open } = mountDialog(
      actionPlan({
        steps: [
          {
            kind: "push",
            repositoryId: "repo-backend",
            branch: "feature/login",
            detail: "Force-push feature/login",
            leaseSha,
          },
        ],
      }),
    );
    open();
    await flush();

    const shown = inDialog("plan-lease-sha");
    expect(shown?.textContent).toBe(leaseSha);
    expect(shown?.classList.contains("select-all")).toBe(true);
  });

  it("shows a refused plan with why, and disables Confirm", async () => {
    const { fake, open } = mountDialog(
      actionPlan({
        refused: true,
        guard: [
          guardResult({ branch: "uat", verdict: "refused", refusals: ["environment-branch"] }),
        ],
      }),
    );
    open();
    await flush();

    expect(inDialog("plan-refused")?.textContent).toContain(
      "backend uat: it is an environment branch",
    );
    expect(confirmButton()?.disabled).toBe(true);
    await clickConfirm();
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  it("can't confirm a delete plan, which needs the typed count only Cleanup asks for", async () => {
    const { fake, open } = mountDialog(actionPlan({ kind: "delete-branches" }));
    open();
    await flush();

    expect(confirmButton()?.disabled).toBe(true);
    await clickConfirm();
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  // Jarvis only: T6's delete dialog passes the typed count; it confirms with it once it matches.
  it("confirms a delete plan with the typed count once it matches the plan", async () => {
    const plan = actionPlan({
      kind: "delete-branches",
      steps: [
        { kind: "delete-branch", repositoryId: "repo-backend", branch: "a", detail: "Delete a" },
        { kind: "delete-branch", repositoryId: "repo-backend", branch: "b", detail: "Delete b" },
      ],
    });
    const { fake, context } = mountDialog(plan, {
      trackerConfirmPlan: async () => ok(action({ state: "succeeded" })),
    });
    let typed: number | null = 1;
    const handle = openPlanDialog(context, "plan-1", { typedCount: () => typed });
    handles.push(handle);
    await flush();
    expect(confirmButton()?.disabled).toBe(true);

    typed = 2;
    handle.refresh();
    expect(confirmButton()?.disabled).toBe(false);
    await clickConfirm();

    expect(fake.trackerConfirmPlan).toHaveBeenCalledWith("plan-1", 2);
  });

  it("warns about a teammate branch and lists its authors", async () => {
    const { open } = mountDialog(
      actionPlan({ guard: [teammateGuard()], needsGuardOverride: true }),
    );
    open();
    await flush();

    const warning = inDialog("plan-teammate-warning")?.textContent ?? "";
    expect(warning).toContain("feature/shared");
    expect(warning).toContain("sam@example.com, sam-dev");
    expect(warning).toContain("PR #42 by sam-dev");
  });

  it.each([
    ["past its time", actionPlan({ expiresAt: "2026-01-01T00:00:00.000Z" })],
    ["marked expired by core", actionPlan({ state: "expired" })],
  ])("says a plan %s expired, to make a new one, and disables Confirm", async (_case, plan) => {
    const { open } = mountDialog(plan);
    open();
    await flush();

    expect(inDialog("plan-expired")?.textContent).toContain("Plan expired, make a new one");
    expect(inDialog("plan-expiry")).toBeNull();
    expect(confirmButton()?.disabled).toBe(true);
  });

  it("confirms, then shows the action succeeded", async () => {
    const { fake, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () =>
        ok(
          action({
            state: "succeeded",
            outcome: { summary: "Pushed feature/login.", details: [] },
          }),
        ),
    });
    const handle = open();
    await flush();

    await clickConfirm();

    expect(fake.trackerConfirmPlan).toHaveBeenCalledWith("plan-1");
    expect(fake.trackerConfirmPlan.mock.calls[0]).toHaveLength(1);
    const result = inDialog("plan-result");
    expect(result?.dataset.state).toBe("succeeded");
    expect(result?.textContent).toContain("Done");
    expect(result?.textContent).toContain("Pushed feature/login.");
    expect(confirmButton()).toBeNull();
    expect(inDialog("plan-cancel")?.textContent?.trim()).toBe("Close");
    inDialog("plan-cancel")?.click();
    expect((await handle.closed)?.state).toBe("succeeded");
  });

  it("moves focus from Confirm to the result once it confirmed", async () => {
    const { open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "succeeded" })),
    });
    open();
    await flush();
    confirmButton()?.focus();
    expect(document.activeElement).toBe(confirmButton());

    await clickConfirm();

    expect(confirmButton()).toBeNull();
    expect(document.activeElement).toBe(inDialog("plan-result-region"));
  });

  it("leaves focus on Confirm's failure where it was", async () => {
    const { open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () => failure("No."),
    });
    open();
    await flush();
    confirmButton()?.focus();

    await clickConfirm();

    expect(document.activeElement).toBe(confirmButton());
  });

  it("puts focus on the fallback when its opener is gone on close", async () => {
    const { context, opener } = mountDialog(actionPlan());
    const heading = document.createElement("h2");
    heading.tabIndex = -1;
    document.body.append(heading);
    const handle = openPlanDialog(context, "plan-1", { fallbackFocus: () => heading });
    handles.push(handle);
    await flush();
    opener.remove();

    inDialog("plan-cancel")?.click();
    await handle.closed;

    expect(document.activeElement).toBe(heading);
  });

  it("shows a failed action with its error", async () => {
    const { open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () =>
        ok(action({ state: "failed", error: "The push was rejected." })),
    });
    open();
    await flush();
    await clickConfirm();

    expect(inDialog("plan-result")?.dataset.state).toBe("failed");
    expect(inDialog("plan-result")?.textContent).toContain("The push was rejected.");
  });

  it("follows a running action until it finishes", async () => {
    const { fake, hub, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "running" })),
    });
    open();
    await flush();
    await clickConfirm();
    expect(inDialog("plan-result")?.dataset.state).toBe("running");

    fake.trackerGetAction.mockResolvedValue(ok(action({ state: "succeeded" })));
    hub.actionChanged({ actionId: "action-1", state: "succeeded" });
    await flush();

    expect(fake.trackerGetAction).toHaveBeenCalledWith("action-1");
    expect(inDialog("plan-result")?.dataset.state).toBe("succeeded");
  });

  it("says a teammate-branch plan waits for the override in Approvals, and links there", async () => {
    const { context, open } = mountDialog(
      actionPlan({ guard: [teammateGuard()], needsGuardOverride: true }),
      {
        trackerConfirmPlan: async () =>
          ok(
            action({
              state: "awaiting-approval",
              needsGuardOverride: true,
              requestedBy: { type: "user" },
              confirmedBy: { type: "user" },
            }),
          ),
      },
    );
    const handle = open();
    await flush();
    await clickConfirm();

    const result = inDialog("plan-result");
    expect(result?.dataset.state).toBe("awaiting-approval");
    expect(result?.textContent).toContain("override the guard in Approvals");
    inDialog("plan-result-approvals")?.click();
    await flush();
    expect(context.navigate).toHaveBeenCalledWith("approvals", { highlight: "action-1" });
    expect(document.body.querySelector('[data-testid="plan-dialog"]')).toBeNull();
    expect((await handle.closed)?.state).toBe("awaiting-approval");
  });

  it("shows why Confirm failed and reloads the plan, now expired", async () => {
    const { fake, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () =>
        failure("The plan expired: a branch moved.", { kind: "conflict" }),
    });
    open();
    await flush();
    fake.trackerGetPlan.mockResolvedValue(ok(actionPlan({ state: "expired" })));

    await clickConfirm();

    expect(inDialog("plan-confirm-error")?.textContent).toContain(
      "The plan expired: a branch moved.",
    );
    expect(inDialog("plan-expired")).not.toBeNull();
    expect(confirmButton()?.disabled).toBe(true);
  });

  // PT use-plan-dialog.ts:152-163: `confirming` stays set through the plan's reload.
  it("allows no second confirm while the plan reloads after a failed one", async () => {
    const { fake, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () => failure("The store is busy."),
    });
    open();
    await flush();
    const reread = deferred<Result<Tracker.ActionPlan>>();
    fake.trackerGetPlan.mockReturnValueOnce(reread.promise);

    await clickConfirm();
    expect(inDialog("plan-confirm-error")?.textContent).toContain("The store is busy.");
    expect(confirmButton()?.disabled).toBe(true);
    await clickConfirm();
    expect(fake.trackerConfirmPlan).toHaveBeenCalledTimes(1);

    reread.resolve(ok(actionPlan()));
    await flush();
    expect(confirmButton()?.disabled).toBe(false);
    expect(confirmButton()?.textContent).toBe("Confirm");
  });

  it("shows an error when the plan cannot be read", async () => {
    const { open } = mountDialog(actionPlan(), {
      trackerGetPlan: async () => failure("No such plan.", { kind: "not-found", entity: "plan" }),
    });
    open();
    await flush();

    expect(inDialog("plan-load-error")?.textContent).toContain("No such plan.");
    expect(confirmButton()?.disabled).toBe(true);
  });

  it("keeps a completion that came before the confirm reply", async () => {
    const reply = deferred<Result<Tracker.Action>>();
    const { fake, hub, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: () => reply.promise,
    });
    fake.trackerGetAction.mockResolvedValue(ok(action({ state: "succeeded" })));
    open();
    await flush();

    confirmButton()?.click();
    await flush();
    hub.actionChanged({ actionId: "action-1", state: "succeeded" });
    await flush();
    reply.resolve(ok(action({ state: "running" })));
    await flush();

    expect(inDialog("plan-result")?.dataset.state).toBe("succeeded");
  });

  it("drops an older action read that answers after a newer one", async () => {
    const { fake, hub, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "running" })),
    });
    fake.trackerGetAction.mockResolvedValue(ok(action({ state: "running" })));
    open();
    await flush();
    await clickConfirm();
    const slow = deferred<Result<Tracker.Action>>();
    fake.trackerGetAction
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(ok(action({ state: "succeeded" })));

    hub.actionChanged({ actionId: "action-1", state: "running" });
    hub.actionChanged({ actionId: "action-1", state: "succeeded" });
    await flush();
    expect(inDialog("plan-result")?.dataset.state).toBe("succeeded");
    slow.resolve(ok(action({ state: "running" })));
    await flush();

    expect(inDialog("plan-result")?.dataset.state).toBe("succeeded");
  });

  it("shows a plan that is already confirmed, and disables Confirm", async () => {
    const { fake, open } = mountDialog(actionPlan({ state: "confirmed" }));
    open();
    await flush();

    expect(inDialog("plan-state")?.textContent).toContain("already confirmed");
    expect(inDialog("plan-expiry")).toBeNull();
    expect(confirmButton()?.disabled).toBe(true);
    await clickConfirm();
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  it("ignores a read that settles after the dialog closed, and opens again without its error", async () => {
    const first = deferred<Result<Tracker.ActionPlan>>();
    const { fake, open } = mountDialog(actionPlan(), { trackerGetPlan: () => first.promise });
    const handle = open();
    await flush();

    handle.close();
    await flush();
    first.resolve(failure("No such plan.", { kind: "not-found", entity: "plan" }));
    await flush();
    const second = deferred<Result<Tracker.ActionPlan>>();
    fake.trackerGetPlan.mockReturnValue(second.promise);
    open();
    await flush();

    expect(inDialog("plan-load-error")).toBeNull();
    second.resolve(ok(actionPlan()));
    await flush();
    expect(inDialog("plan-steps")).not.toBeNull();
    expect(confirmButton()?.disabled).toBe(false);
  });

  it("clears a load error when it opens again", async () => {
    const { fake, open } = mountDialog(actionPlan(), {
      trackerGetPlan: async () => failure("No such plan.", { kind: "not-found", entity: "plan" }),
    });
    const handle = open();
    await flush();
    expect(inDialog("plan-load-error")).not.toBeNull();

    handle.close();
    await flush();
    fake.trackerGetPlan.mockReturnValue(deferred<Result<Tracker.ActionPlan>>().promise);
    open();
    await flush();

    expect(inDialog("plan-load-error")).toBeNull();
  });

  it("expires the plan by the clock while it is open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { fake, open } = mountDialog(actionPlan());
    open();
    await flush();
    expect(confirmButton()?.disabled).toBe(false);

    vi.advanceTimersByTime(31 * 60_000);
    await flush();

    expect(inDialog("plan-expired")).not.toBeNull();
    expect(confirmButton()?.disabled).toBe(true);
    await clickConfirm();
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
    expect(CLOCK_TICK_MS).toBe(15_000);
  });

  it("stops listening and stops its clock when closed", async () => {
    const { fake, hub, open } = mountDialog(actionPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "running" })),
    });
    const handle = open();
    await flush();
    await clickConfirm();
    const reads = fake.trackerGetAction.mock.calls.length;
    const clearInterval = vi.spyOn(globalThis, "clearInterval");

    handle.close();
    hub.actionChanged({ actionId: "action-1", state: "succeeded" });
    await flush();

    expect(fake.trackerGetAction.mock.calls.length).toBe(reads);
    expect(clearInterval).toHaveBeenCalled();
  });

  it("shows a send plan per repo: the copy branch with its commits, the direct PR, warnings and repos not sent", async () => {
    const { open } = mountDialog(sendPlan(), {}, [
      repository(),
      repository({ id: "repo-mobile", owner: "acme", name: "mobile", label: "mobile" }),
    ]);
    open();
    await flush();

    expect(inDialog("plan-target")?.textContent).toContain("F-0001 → dev");
    const parts = [
      ...document.body.querySelectorAll<HTMLElement>(
        '[data-testid="plan-dialog"] [data-testid="plan-send-part"]',
      ),
    ];
    expect(parts.map((part) => [part.dataset.repositoryId, part.dataset.route])).toEqual([
      ["repo-backend", "copy"],
      ["repo-mobile", "direct-pr"],
    ]);
    const [copy, direct] = parts;
    expect(copy?.textContent).toContain("backend");
    expect(copy?.textContent).toContain("Copy branch");
    expect(copy?.querySelector('[data-testid="plan-send-head"]')?.textContent?.trim()).toBe(
      "feature/login--dev",
    );
    expect(copy?.textContent).toContain("would conflict in src/login.ts");
    expect(copy?.querySelector('[data-testid="plan-send-commits"]')?.textContent).toContain(
      "222222222222 Login form; 333333333333 Login tests",
    );
    expect(direct?.textContent).toContain("mobile");
    expect(direct?.textContent).toContain("Direct PR");
    expect(direct?.querySelector('[data-testid="plan-send-head"]')?.textContent?.trim()).toBe(
      "feature/login",
    );
    expect(direct?.querySelector('[data-testid="plan-send-commits"]')).toBeNull();

    const warnings = inDialog("plan-send-warnings")?.textContent ?? "";
    expect(warnings).toContain("would also bring 1 commit");
    expect(warnings).toContain("abc123abc123 Other work");
    expect(warnings).toContain("not copied: 1 merge resolution");
    expect(inDialog("plan-not-sent")?.textContent).toContain("portal: already in dev.");
    // Shown apart, so the steps don't repeat them.
    const steps = inDialog("plan-steps")?.textContent ?? "";
    expect(steps).not.toContain("warning:");
    expect(steps).not.toContain("Not sent");
    expect(steps).toContain("push feature/login--dev as a new branch");
    expect(inDialog("plan-accounts")?.textContent).toContain("mobile: jane-work");
    expect(confirmButton()?.disabled).toBe(false);
  });

  it("shows a direct-PR-only send without warnings or a not-sent list", async () => {
    const plan = sendPlan();
    const { open } = mountDialog(
      sendPlan({ steps: plan.steps.filter((step) => step.repositoryId === "repo-mobile") }),
    );
    open();
    await flush();

    expect(inDialog("plan-send-parts")?.textContent).toContain("Direct PR");
    expect(inDialog("plan-send-warnings")).toBeNull();
    expect(inDialog("plan-not-sent")).toBeNull();
  });

  it("lists each repo's outcome once the send ran", async () => {
    const outcome = {
      summary: "Sent F-0001 to dev in 2 repos.",
      details: [
        "backend: opened PR #31 feature/login--dev → dev.",
        "mobile: opened PR #8 feature/login → dev.",
      ],
    };
    const { fake, hub, open } = mountDialog(sendPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "running" })),
    });
    fake.trackerGetAction.mockResolvedValue(ok(action({ state: "running" })));
    open();
    await flush();
    await clickConfirm();

    fake.trackerGetAction.mockResolvedValue(ok(action({ state: "succeeded", outcome })));
    hub.actionChanged({ actionId: "action-1", state: "succeeded" });
    await flush();

    const details = inDialog("plan-result-details")?.textContent ?? "";
    expect(details).toContain("backend: opened PR #31");
    expect(details).toContain("mobile: opened PR #8");
  });

  it("shows a failed send's summary once, with each repo's line below it", async () => {
    const summary = "Sending F-0001 to dev failed in 1 of 2 repos.";
    const { open } = mountDialog(sendPlan(), {
      trackerConfirmPlan: async () =>
        ok(
          action({
            state: "failed",
            error: `${summary} mobile: failed: GitHub refused the PR.`,
            outcome: {
              summary,
              details: [
                "backend: opened PR #31 feature/login--dev → dev.",
                "mobile: failed: GitHub refused the PR.",
              ],
            },
          }),
        ),
    });
    open();
    await flush();
    await clickConfirm();

    const result = inDialog("plan-result")?.textContent ?? "";
    expect(result.split("GitHub refused the PR.")).toHaveLength(2);
    expect(result.split(summary)).toHaveLength(2);
    expect(inDialog("plan-result-details")?.textContent).toContain("backend: opened PR #31");
  });
});

describe("the plan dialog for spec 019 kinds", () => {
  it("shows a sync copy: the commits to add, a fast-forward push and the PR note apart", async () => {
    const { open } = mountDialog(syncCopyPlan());
    open();
    await flush();

    expect(document.body.textContent).toContain("Plan: Sync copy branch");
    expect(inDialog("plan-target")?.textContent).toContain("F-0001 → dev");
    const steps = inDialog("plan-steps")?.textContent ?? "";
    expect(steps).toContain(
      "lacks onto it at 333333333333, oldest first: 444444444444 Login tests",
    );
    expect(steps).toContain("push feature/login--dev fast-forward");
    expect(steps).toContain("open a PR feature/login--dev → dev");
    expect(inDialog("plan-fast-forward")?.textContent).toContain("Fast-forward only");
    // The merged PR's note is a warning to read before confirming, not a step.
    expect(inDialog("plan-send-warnings")?.textContent).toContain("is merged already");
    expect(steps).not.toContain("is merged already");
  });

  it("shows a continue with the action it continues", async () => {
    const { open } = mountDialog(continuePlan());
    open();
    await flush();

    expect(document.body.textContent).toContain("Plan: Continue a conflicted copy");
    expect(inDialog("plan-target")?.textContent).toContain("continues action-1");
    expect(inDialog("plan-steps")?.textContent).toContain("as resolved and staged");
    expect(inDialog("plan-fast-forward")).toBeNull();
  });

  it("shows the conflict panel when the run stops on a conflict, and Continue shows its plan here", async () => {
    const plans = new Map([
      ["plan-1", sendPlan()],
      ["plan-continue", continuePlan()],
    ]);
    const { fake, open } = mountDialog(sendPlan(), {
      trackerGetPlan: async (planId) => ok(plans.get(planId) ?? sendPlan()),
      trackerConfirmPlan: async () =>
        ok(
          action({
            state: "conflict",
            outcome: { summary: "Stopped on a conflict.", details: [] },
          }),
        ),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerPlanAction: async () => ok(continuePlan()),
    });
    open();
    await flush();
    await clickConfirm();

    expect(inDialog("plan-result")?.dataset.state).toBe("conflict");
    expect(fake.trackerListConflictDetails).toHaveBeenCalled();
    const panel = inDialog("conflict-panel");
    expect(panel?.textContent).toContain("src/login.ts");
    expect(panel?.querySelector('[data-testid="conflict-path"]')?.textContent).toBe(
      conflictDetails().worktreePath,
    );

    inDialog("conflict-continue")?.click();
    await flush();

    expect(fake.trackerPlanAction).toHaveBeenCalledTimes(1);
    expect(fake.trackerPlanAction).toHaveBeenCalledWith("continue-conflict", {
      action: "action-1",
      repository: "repo-backend",
    });
    expect(fake.trackerGetPlan).toHaveBeenLastCalledWith("plan-continue");
    expect(inDialog("plan-target")?.textContent).toContain("continues action-1");
    expect(inDialog("plan-result")).toBeNull();
    expect(confirmButton()?.disabled).toBe(false);
  });

  // A reload while Continue… plans (an action event) changes the conflict: the panel stays.
  it("keeps the panel and its Continue… plan when the conflict changes meanwhile", async () => {
    const planned = deferred<Result<Tracker.ActionPlan>>();
    const plans = new Map([
      ["plan-1", sendPlan()],
      ["plan-continue", continuePlan()],
    ]);
    const { fake, hub, open } = mountDialog(sendPlan(), {
      trackerGetPlan: async (planId) => ok(plans.get(planId) ?? sendPlan()),
      trackerConfirmPlan: async () => ok(action({ state: "conflict" })),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerPlanAction: () => planned.promise,
    });
    open();
    await flush();
    await clickConfirm();
    const panel = inDialog("conflict-panel");
    inDialog("conflict-continue")?.click();
    await flush();

    fake.trackerListConflictDetails.mockResolvedValue(
      ok([conflictDetails({ conflictingFiles: ["src/login.ts", "src/router.ts"] })]),
    );
    await hub.conflicts.load();
    await flush();
    expect(inDialog("conflict-panel")).toBe(panel);
    expect(inDialog("conflict-files")?.textContent).toContain("src/router.ts");
    expect((inDialog("conflict-continue") as HTMLButtonElement | null)?.disabled).toBe(true);

    planned.resolve(ok(continuePlan()));
    await flush();
    expect(fake.trackerGetPlan).toHaveBeenLastCalledWith("plan-continue");
    expect(inDialog("plan-target")?.textContent).toContain("continues action-1");
  });

  it("lists no conflict panel for another action's conflict", async () => {
    const { open } = mountDialog(sendPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "conflict" })),
      trackerListConflictDetails: async () => ok([conflictDetails({ actionId: "action-other" })]),
    });
    open();
    await flush();
    await clickConfirm();

    expect(inDialog("plan-result")?.dataset.state).toBe("conflict");
    expect(inDialog("conflict-panel")).toBeNull();
  });

  it("focuses the result and says so inside the dialog after an abort from its conflict panel", async () => {
    const { fake, open } = mountDialog(sendPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "conflict" })),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerAbortConflict: async () => ok(action({ state: "aborted" })),
    });
    open();
    await flush();
    await clickConfirm();
    // The dialog's title is an h2, so the panel's heading is an h3.
    expect(inDialog("conflict-heading")?.tagName).toBe("H3");

    fake.trackerListConflictDetails.mockResolvedValue(ok([]));
    inDialog("conflict-abort")?.click();
    await flush();
    // The question shows inside the plan dialog: a second modal would close this one.
    expect(inDialog("plan-question")?.textContent).toContain("Abort the conflict in backend?");
    expect(document.activeElement).toBe(inDialog("plan-question-cancel"));
    inDialog("plan-question-confirm")?.click();
    await flush();

    expect(fake.trackerAbortConflict).toHaveBeenCalledWith("action-1", "repo-backend");
    expect(inDialog("conflict-panel")).toBeNull();
    expect(document.activeElement).toBe(inDialog("plan-result-region"));
    expect(inDialog("plan-conflict-announcement")?.textContent).toContain(
      "Conflict in backend aborted",
    );
  });

  it("focuses the result after an abort whose panel a reload already took", async () => {
    const aborted = deferred<Result<Tracker.Action>>();
    const { fake, hub, open } = mountDialog(sendPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "conflict" })),
      trackerListConflictDetails: async () => ok([conflictDetails()]),
      trackerAbortConflict: () => aborted.promise,
    });
    open();
    await flush();
    await clickConfirm();
    inDialog("conflict-abort")?.click();
    await flush();
    inDialog("plan-question-confirm")?.click();
    await flush();

    // The abort's own event reloads the list before its reply comes.
    fake.trackerListConflictDetails.mockResolvedValue(ok([]));
    await hub.conflicts.load();
    await flush();
    expect(inDialog("conflict-panel")).toBeNull();

    aborted.resolve(ok(action({ state: "aborted" })));
    await flush();
    expect(document.activeElement).toBe(inDialog("plan-result-region"));
  });

  it("shows the kept conflicts' load error with the conflict result", async () => {
    const { open } = mountDialog(sendPlan(), {
      trackerConfirmPlan: async () => ok(action({ state: "conflict" })),
      trackerListConflictDetails: async () => failure("The store is busy."),
    });
    open();
    await flush();
    await clickConfirm();

    expect(inDialog("plan-conflicts-error")?.textContent).toContain(
      "Could not load the kept conflicts",
    );
  });
});

// Jarvis only: the title's target in Arabic reads right to left, its ids isolated.
describe("the plan dialog in Arabic", () => {
  it("draws a send's target in the language's direction with the ids isolated", async () => {
    const { open } = mountDialog(sendPlan(), {}, [repository()], "ar");
    open();
    await flush();

    const target = inDialog("plan-target");
    expect(target?.dir).toBe("rtl");
    expect(target?.textContent).toBe("\u2068F-0001\u2069 ← \u2068dev\u2069");
  });

  it("draws a continue's target in Arabic order", async () => {
    const { open } = mountDialog(continuePlan(), {}, [repository()], "ar");
    open();
    await flush();

    const target = inDialog("plan-target");
    expect(target?.dir).toBe("rtl");
    expect(target?.textContent).toContain("\u2068action-1\u2069");
  });
});
