// @vitest-environment jsdom
//
// The feature page's write actions (P4 T6; catalog §4.5.7–§4.5.9): every case of PT
// views/feature/feature-send.test.ts, feature-conflicts.test.ts and feature-stack-actions.test.ts,
// against the createElement screen. Each action plans only; the plan dialog (plan-dialog.ts)
// shows the plan and nothing runs until its Confirm. PT mounted the whole app: here the screen
// mounts alone with the route's action hub, and PT's app-wide action events are the view's part
// (tracker-view.ts reloads the shown screens once a run finished), which this harness does the
// same way. `reloadSettings` is the view's reload (settings, then this screen).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import type { TrackerActionChange } from "../../src/tracker-action-events.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { createActionHub } from "./action-hub.js";
import {
  action,
  conflictDetails,
  continuePlan,
  deferred,
  mergeNextPlan,
  rebasePlan,
  retargetPlan,
  sendPlan,
  syncCopyPlan,
  teammateGuard,
} from "./__fixtures__/action-fixtures.js";
import { repository } from "./__fixtures__/fake-tracker.js";
import {
  MOBILE,
  PORTAL,
  richDetail,
  richReport,
  stackNode,
} from "./__fixtures__/feature-fixtures.js";
import { createFeatureScreen, type FeatureApi } from "./feature.js";
import { isRunFinished } from "./lib/approvals/approval-display.js";
import type { ScreenContext, TrackerScreen, TrackerSettingsSnapshot } from "./screens.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const failure = (message: string, kind: Tracker.TrackerError["kind"] = "other"): Result<never> => ({
  ok: false,
  error: { kind, message },
});

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

type FakeApi = FeatureApi & Pick<TrackerViewApi, "trackerListConflictDetails">;

const unstubbed = async (): Promise<Result<never>> => failure("Not stubbed");

function fakeApi(over: Partial<FakeApi>, report: Tracker.FeatureStatusReport) {
  return {
    trackerGetFeature: vi.fn<FakeApi["trackerGetFeature"]>(async () =>
      ok(richDetail({ state: "active", doneAt: null })),
    ),
    trackerGetFeatureStatus: vi.fn<FakeApi["trackerGetFeatureStatus"]>(
      over.trackerGetFeatureStatus ?? (async () => ok(report)),
    ),
    trackerUpdateFeature: vi.fn<FakeApi["trackerUpdateFeature"]>(unstubbed),
    trackerLink: vi.fn<FakeApi["trackerLink"]>(unstubbed),
    trackerUnlink: vi.fn<FakeApi["trackerUnlink"]>(unstubbed),
    trackerAcceptSuggestion: vi.fn<FakeApi["trackerAcceptSuggestion"]>(unstubbed),
    trackerDismissSuggestion: vi.fn<FakeApi["trackerDismissSuggestion"]>(unstubbed),
    trackerArchiveFeature: vi.fn<FakeApi["trackerArchiveFeature"]>(unstubbed),
    trackerSetHold: vi.fn<FakeApi["trackerSetHold"]>(unstubbed),
    trackerReleaseHold: vi.fn<FakeApi["trackerReleaseHold"]>(unstubbed),
    trackerListUnassigned: vi.fn<FakeApi["trackerListUnassigned"]>(async () => ok([])),
    trackerPlanAction: vi.fn<FakeApi["trackerPlanAction"]>(
      over.trackerPlanAction ?? (async () => ok(sendPlan())),
    ),
    trackerGetPlan: vi.fn<FakeApi["trackerGetPlan"]>(
      over.trackerGetPlan ?? (async () => ok(sendPlan())),
    ),
    trackerConfirmPlan: vi.fn<FakeApi["trackerConfirmPlan"]>(over.trackerConfirmPlan ?? unstubbed),
    trackerGetAction: vi.fn<FakeApi["trackerGetAction"]>(
      over.trackerGetAction ?? (async () => failure("No such action.", "not-found")),
    ),
    trackerAbortConflict: vi.fn<FakeApi["trackerAbortConflict"]>(
      over.trackerAbortConflict ?? unstubbed,
    ),
    trackerListConflictDetails: vi.fn<FakeApi["trackerListConflictDetails"]>(
      over.trackerListConflictDetails ?? (async () => ok([])),
    ),
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

let mounted: { dispose(): void } | undefined;

type MountOptions = { repositories?: Tracker.Repository[]; language?: "ar" | "en" };

async function mountFeature(
  over: Partial<FakeApi> = {},
  report: Tracker.FeatureStatusReport = richReport(),
  options: MountOptions = {},
) {
  const fake = fakeApi(over, report);
  const snapshot: TrackerSettingsSnapshot = {
    settings: { openWorkspaceId: null } as Tracker.AppSettings,
    workspaces: [{ id: "workspace-default", name: "Default" }],
    openWorkspaceId: "workspace-default",
    repositories: options.repositories ?? [repository(), PORTAL, MOBILE],
    environments: [
      { name: "dev", order: 0 },
      { name: "uat", order: 1 },
      { name: "staging", order: 2 },
      { name: "master", order: 3 },
      { name: "sandbox", order: 4 },
    ],
  };
  const hub = createActionHub({
    trackerListActions: async () => ok([]),
    trackerGetPlan: fake.trackerGetPlan,
    trackerListActivity: async () => ok([]),
    trackerListConflictDetails: fake.trackerListConflictDetails,
  });
  let raw: TrackerScreen | undefined;
  const reloadSettings = vi.fn(async (): Promise<void> => {
    await raw?.reload?.();
  });
  const context: ScreenContext = {
    api: fake as unknown as TrackerViewApi,
    language: options.language ?? "en",
    openFeature: vi.fn(),
    navigate: vi.fn(),
    settings: () => snapshot,
    settingsError: () => undefined,
    reloadSettings,
    replaceFeatureRef: vi.fn(),
    actions: hub,
    replaceRoute: vi.fn(),
    openSettings: vi.fn(),
  };
  raw = createFeatureScreen(context, { screen: "feature", ref: "F-0001" });
  // The view's part (tracker-view.ts): a finished run reloads the shown screens.
  const stop = hub.onActionChanged((change) => {
    if (isRunFinished(change)) void raw?.reload?.();
  });
  mounted = {
    dispose: () => {
      stop();
      raw?.dispose?.();
      hub.dispose();
    },
  };
  document.body.append(raw.element);
  await flush();
  const emitActionChanged = async (change: TrackerActionChange): Promise<void> => {
    hub.actionChanged(change);
    await flush();
  };
  return { fake, hub, screen: raw, emitActionChanged };
}

afterEach(() => {
  mounted?.dispose();
  mounted = undefined;
  document.body.replaceChildren();
});

const q = <E extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector<E>(selector);
const all = (selector: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector),
];
const text = (node: Element | null | undefined): string =>
  (node?.textContent ?? "").replace(/\s+/gu, " ").trim();
const panel = (environment: string): HTMLElement => {
  const found = q(`[data-testid="environment-panel"][data-environment="${environment}"]`);
  if (found === null) throw new Error(`no panel ${environment}`);
  return found;
};
const inPanel = (environment: string, testid: string): HTMLElement | null =>
  q(`[data-testid="${testid}"]`, panel(environment));
const sendButton = (environment: string): HTMLButtonElement | null =>
  q<HTMLButtonElement>(`[data-testid="send-to-environment"][data-environment="${environment}"]`);
const sendError = (environment: string): HTMLElement | null => inPanel(environment, "send-error");
const mergeButton = (): HTMLButtonElement | null =>
  q<HTMLButtonElement>('[data-testid="stack-merge-next"]');
const rebaseButton = (branch: string): HTMLButtonElement | null =>
  q<HTMLButtonElement>(`[data-testid="stack-rebase"][data-branch="${CSS.escape(branch)}"]`);
const stackNodeOf = (branch: string): HTMLElement => {
  const found = q(`[data-testid="stack-node"][data-branch="${CSS.escape(branch)}"]`);
  if (found === null) throw new Error(`no node ${branch}`);
  return found;
};

// The plan dialog mounts on the body, outside the page.
const inDialog = (testid: string): HTMLElement | null =>
  document.body.querySelector<HTMLElement>(`[data-testid="plan-dialog"] [data-testid="${testid}"]`);
const allInDialog = (testid: string): HTMLElement[] =>
  all(`[data-testid="plan-dialog"] [data-testid="${testid}"]`);
const confirmDialog = (): HTMLElement | null => {
  const found = q('[data-testid="confirm-dialog"]');
  return found?.closest("[hidden]") === null ? found : null;
};

async function click(node: HTMLElement | null | undefined): Promise<void> {
  node?.click();
  await flush();
}

/** The rich report with every repo's status in one environment replaced. */
const reportWith = (
  environment: string,
  status: Tracker.EnvironmentStatus,
): Tracker.FeatureStatusReport => {
  const report = richReport();
  return {
    ...report,
    status: {
      ...report.status,
      environments: report.status.environments.map((cell) =>
        cell.environment === environment
          ? {
              ...cell,
              status,
              repositories: cell.repositories.map((part) => ({ ...part, status })),
            }
          : cell,
      ),
    },
  };
};

/** The rich report with its backend stack changed. */
const reportWithStack = (change: Partial<Tracker.StackTree>): Tracker.FeatureStatusReport => {
  const report = richReport();
  return { ...report, stackTrees: report.stackTrees.map((tree) => ({ ...tree, ...change })) };
};

describe("send to environment on feature detail", () => {
  it("offers a send where the feature is not in the environment and nothing holds it there", async () => {
    await mountFeature();

    // Each has a repo left to send: dev (backend partial), uat (portal unknown), staging (backend
    // missing). master: the feature's hold. sandbox: no repo.
    expect(text(sendButton("dev"))).toBe("Send to dev");
    expect(sendButton("uat")).not.toBeNull();
    expect(sendButton("staging")).not.toBeNull();
    expect(sendButton("master")).toBeNull();
    expect(sendButton("sandbox")).toBeNull();
  });

  it.each<Tracker.EnvironmentStatus>(["in", "held", "pr-open", "blocked-by-stack", "not-targeted"])(
    "offers none where every repo reads %s",
    async (status) => {
      await mountFeature({}, reportWith("staging", status));

      expect(sendButton("staging")).toBeNull();
      expect(sendButton("dev")).not.toBeNull();
    },
  );

  it("plans the send for the feature by id, then opens the plan dialog with it", async () => {
    const planned = deferred<Result<Tracker.ActionPlan>>();
    const { fake } = await mountFeature({ trackerPlanAction: () => planned.promise });

    await click(sendButton("staging"));
    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("send-to-environment", {
      feature: "F-0001",
      environment: "staging",
    });
    expect(text(sendButton("staging"))).toBe("Planning…");
    expect(sendButton("dev")?.disabled).toBe(true);
    expect(inDialog("plan-details")).toBeNull();

    planned.resolve(ok(sendPlan({ planId: "plan-send" })));
    await flush();

    expect(fake.trackerGetPlan).toHaveBeenCalledWith("plan-send");
    expect(inDialog("plan-send-parts")?.textContent).toContain("Copy branch");
    expect(inDialog("plan-confirm")).not.toBeNull();
    expect(text(sendButton("staging"))).toBe("Send to staging");
  });

  it("shows a planning error next to the button, and opens no dialog", async () => {
    await mountFeature({
      trackerPlanAction: async () =>
        failure("Nothing to send to dev: backend: already in dev.", "conflict"),
    });
    expect(sendError("dev")).toBeNull();

    await click(sendButton("dev"));

    expect(text(sendError("dev"))).toBe(
      "Couldn't plan the send: Nothing to send to dev: backend: already in dev.",
    );
    expect(sendError("staging")).toBeNull();
    expect(sendError("dev")?.getAttribute("role")).toBe("alert");
    expect(inDialog("plan-details")).toBeNull();
  });

  it("reloads the feature when a send finishes after its dialog closed, so it shows the opened PR", async () => {
    const running = action({ kind: "send-to-environment", state: "running" });
    const { fake, emitActionChanged } = await mountFeature({
      trackerConfirmPlan: async () => ok(running),
      trackerGetAction: async () => ok(running),
    });
    await click(sendButton("dev"));
    await click(inDialog("plan-confirm"));
    expect(fake.trackerConfirmPlan).toHaveBeenCalledWith("plan-1");
    expect(inDialog("plan-result")?.dataset.state).toBe("running");

    await click(inDialog("plan-cancel"));
    expect(inDialog("plan-result")).toBeNull();
    const readsBefore = fake.trackerGetFeatureStatus.mock.calls.length;

    await emitActionChanged({ actionId: "action-1", state: "running" });
    expect(fake.trackerGetFeatureStatus.mock.calls.length).toBe(readsBefore);

    await emitActionChanged({ actionId: "action-1", state: "succeeded" });
    expect(fake.trackerGetFeatureStatus.mock.calls.length).toBe(readsBefore + 1);
    expect(fake.trackerGetFeatureStatus).toHaveBeenLastCalledWith("F-0001");
  });

  it("reloads after a failed run too, since another repo may have been sent", async () => {
    const { fake, emitActionChanged } = await mountFeature();
    const readsBefore = fake.trackerGetFeatureStatus.mock.calls.length;

    await emitActionChanged({ actionId: "action-9", state: "failed" });

    expect(fake.trackerGetFeatureStatus.mock.calls.length).toBe(readsBefore + 1);
  });

  it("does not reload while the send waits for approval", async () => {
    const { fake, emitActionChanged } = await mountFeature({
      trackerConfirmPlan: async () => ok(action({ state: "awaiting-approval" })),
    });
    await click(sendButton("dev"));
    const readsBefore = fake.trackerGetFeatureStatus.mock.calls.length;

    await click(inDialog("plan-confirm"));
    await emitActionChanged({ actionId: "action-1", state: "awaiting-approval" });

    expect(fake.trackerGetFeatureStatus.mock.calls.length).toBe(readsBefore);
  });

  // Jarvis only: nothing runs by itself, and focus goes back to the button that planned.
  it("confirms nothing until the dialog's Confirm, and gives focus back to the button", async () => {
    const { fake } = await mountFeature();
    const button = sendButton("dev");
    button?.focus();

    await click(button);
    expect(document.activeElement).toBe(inDialog("plan-cancel"));
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();

    await click(inDialog("plan-cancel"));
    expect(document.activeElement).toBe(sendButton("dev"));
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });
});

describe("Sync copy on feature detail", () => {
  it("is offered only on the repo part whose copy is behind its source", async () => {
    await mountFeature();

    // uat: backend's copy feature/login-uat is behind; no other part drifts.
    expect(all('[data-testid="sync-copy"]')).toHaveLength(1);
    expect(inPanel("uat", "sync-copy")?.dataset.repositoryId).toBe("repo-backend");
    expect(inPanel("dev", "sync-copy")).toBeNull();
    expect(inPanel("uat", "sync-copy")?.getAttribute("aria-label")).toBe(
      "Sync copy of acme/backend",
    );
  });

  it("plans a sync copy for that repo by id, then opens the plan dialog with it", async () => {
    const { fake } = await mountFeature({
      trackerPlanAction: async () => ok(syncCopyPlan()),
      trackerGetPlan: async () => ok(syncCopyPlan()),
    });

    await click(inPanel("uat", "sync-copy"));

    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("sync-copy", {
      feature: "F-0001",
      environment: "uat",
      repositories: ["repo-backend"],
    });
    expect(fake.trackerGetPlan).toHaveBeenCalledWith("plan-sync");
    expect(inDialog("plan-fast-forward")).not.toBeNull();
    expect(inDialog("plan-send-warnings")?.textContent).toContain("merged already");
  });

  it("is disabled, saying why, while a conflict on that copy is kept", async () => {
    const { fake } = await mountFeature({
      trackerListConflictDetails: async () =>
        ok([
          conflictDetails({
            actionId: "action-sync",
            environment: "uat",
            environmentBranch: "uat",
            copyBranch: "feature/login-uat",
          }),
        ]),
    });

    const button = inPanel("uat", "sync-copy") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const why = inPanel("uat", "sync-blocked");
    expect(text(why)).toContain("continue or abort it before syncing");
    expect(button.getAttribute("aria-describedby")).toBe(why?.id);
    await click(button);
    expect(fake.trackerPlanAction).not.toHaveBeenCalled();
  });

  it("sends the repo's id even when the repo list has no label for it", async () => {
    const { fake } = await mountFeature(
      { trackerPlanAction: async () => ok(syncCopyPlan()) },
      richReport(),
      { repositories: [PORTAL, MOBILE] },
    );

    await click(inPanel("uat", "sync-copy"));

    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("sync-copy", {
      feature: "F-0001",
      environment: "uat",
      repositories: ["repo-backend"],
    });
  });

  it("says why next to the button when nothing can be synced", async () => {
    await mountFeature({
      trackerPlanAction: async () =>
        failure("Nothing to sync in uat: no copy is behind.", "conflict"),
    });

    await click(inPanel("uat", "sync-copy"));

    expect(text(inPanel("uat", "sync-error"))).toBe(
      "Couldn't plan the sync: Nothing to sync in uat: no copy is behind.",
    );
    expect(inPanel("uat", "sync-error")?.getAttribute("role")).toBe("alert");
    expect(inDialog("plan-details")).toBeNull();
  });
});

describe("a kept conflict on feature detail", () => {
  const withConflict = (over: Partial<FakeApi> = {}) =>
    mountFeature({
      trackerListConflictDetails: async () =>
        ok([
          conflictDetails(),
          // Another feature's: never shown here.
          conflictDetails({ actionId: "action-2", featureId: "F-0002" }),
        ]),
      trackerGetPlan: async (planId) =>
        ok(planId === "plan-continue" ? continuePlan() : syncCopyPlan()),
      ...over,
    });

  it("shows on its environment's panel: the files, the picks left and the worktree path", async () => {
    await withConflict();

    expect(all('[data-testid="conflict-panel"]')).toHaveLength(1);
    const shown = inPanel("dev", "conflict-panel") as HTMLElement;
    expect(shown.dataset.actionId).toBe("action-1");
    const files = text(q('[data-testid="conflict-files"]', shown));
    expect(files).toContain("src/login.ts");
    expect(files).toContain("src/session.ts");
    expect(text(q('[data-testid="conflict-remaining"]', shown))).toContain("1 commit left");
    expect(q('[data-testid="conflict-path"]', shown)?.textContent).toBe(
      conflictDetails().worktreePath,
    );
  });

  it("copies the worktree path, and says so", async () => {
    await withConflict();
    const copy = inPanel("dev", "conflict-copy-path");

    await click(copy);

    expect(writeText).toHaveBeenCalledExactlyOnceWith(conflictDetails().worktreePath);
    expect(text(copy)).toBe("Copied");
  });

  it("asks to copy by hand when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await withConflict();

    await click(inPanel("dev", "conflict-copy-path"));

    expect(text(inPanel("dev", "conflict-copy-failed"))).toContain("copy it by hand");
  });

  it('keeps the copy-by-hand hint past the "Copied" time, until the next click', async () => {
    writeText.mockRejectedValue(new Error("denied"));
    await withConflict();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const copy = inPanel("dev", "conflict-copy-path");
      const failed = (): boolean => inPanel("dev", "conflict-copy-failed")?.hidden === false;
      await click(copy);
      vi.advanceTimersByTime(10_000);
      await flush();
      expect(failed()).toBe(true);

      // The next click that works clears it, and "Copied" goes back after its time.
      writeText.mockResolvedValue(undefined);
      await click(copy);
      expect(failed()).toBe(false);
      expect(text(copy)).toBe("Copied");
      vi.advanceTimersByTime(2000);
      await flush();
      expect(text(copy)).toBe("Copy path");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the repo in each button's accessible name, and nests its heading under the environment's", async () => {
    await withConflict();
    const shown = inPanel("dev", "conflict-panel") as HTMLElement;

    expect(q('[data-testid="conflict-continue"]', shown)?.getAttribute("aria-label")).toBe(
      "Continue… the conflict in backend",
    );
    expect(q('[data-testid="conflict-abort"]', shown)?.getAttribute("aria-label")).toBe(
      "Abort… the conflict in backend",
    );
    expect(q('[data-testid="conflict-copy-path"]', shown)?.getAttribute("aria-label")).toBe(
      "Copy path of the backend worktree",
    );
    // The environment is an h3, so the panel's heading is an h4.
    expect(q('[data-testid="conflict-heading"]', shown)?.tagName).toBe("H4");
  });

  it("moves focus to the environment heading and announces the abort", async () => {
    const { fake, hub } = await withConflict({
      trackerAbortConflict: async () => ok(action({ state: "aborted" })),
    });
    fake.trackerListConflictDetails.mockResolvedValue(ok([]));

    await click(inPanel("dev", "conflict-abort"));
    await click(confirmDialog()?.querySelector<HTMLElement>('[data-testid="confirm-action"]'));

    expect(document.activeElement).toBe(inPanel("dev", "environment-heading"));
    // The route's sr-only line reads it out (tracker-view.ts, PT app-shell.vue).
    expect(hub.conflicts.announcement()).toBe("Conflict in backend aborted");
  });

  it("shows the kept conflicts' load error on the page", async () => {
    await mountFeature({
      trackerListConflictDetails: async () => failure("The store is busy."),
    });

    expect(text(q('[data-testid="feature-conflicts-error"]'))).toContain(
      "Could not load the kept conflicts",
    );
  });

  it("plans a continue on Continue…, then opens the plan dialog with it", async () => {
    const { fake } = await withConflict({
      trackerPlanAction: async () => ok(continuePlan()),
    });

    await click(inPanel("dev", "conflict-continue"));

    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("continue-conflict", {
      action: "action-1",
      repository: "repo-backend",
    });
    expect(inDialog("plan-target")?.textContent).toContain("continues action-1");
    expect(fake.trackerConfirmPlan).not.toHaveBeenCalled();
  });

  it("shows core's reason when the conflict can't be continued yet", async () => {
    await withConflict({
      trackerPlanAction: async () =>
        failure("backend: the conflict isn't resolved yet: src/login.ts is unmerged.", "conflict"),
    });

    await click(inPanel("dev", "conflict-continue"));

    expect(text(inPanel("dev", "conflict-error"))).toBe(
      "Couldn't plan the continue: backend: the conflict isn't resolved yet: src/login.ts is unmerged.",
    );
    expect(inDialog("plan-details")).toBeNull();
  });

  it("aborts only after a confirmation that warns about the worktree, as the user", async () => {
    const { fake } = await withConflict({
      trackerAbortConflict: async () => ok(action({ state: "aborted" })),
    });

    await click(inPanel("dev", "conflict-abort"));
    expect(confirmDialog()?.textContent).toContain("deletes the kept worktree");
    expect(confirmDialog()?.textContent).toContain("any resolution in it");
    expect(fake.trackerAbortConflict).not.toHaveBeenCalled();

    fake.trackerListConflictDetails.mockResolvedValue(ok([]));
    await click(confirmDialog()?.querySelector<HTMLElement>('[data-testid="confirm-action"]'));

    expect(fake.trackerAbortConflict).toHaveBeenCalledExactlyOnceWith("action-1", "repo-backend");
    expect(q('[data-testid="conflict-panel"]')).toBeNull();
  });

  it("keeps the panel and says why when the abort fails", async () => {
    const { fake } = await withConflict({
      trackerAbortConflict: async () =>
        failure(
          "A continue of action action-1's conflict is running; wait for it to finish.",
          "conflict",
        ),
    });

    await click(inPanel("dev", "conflict-abort"));
    await click(confirmDialog()?.querySelector<HTMLElement>('[data-testid="confirm-cancel"]'));
    expect(fake.trackerAbortConflict).not.toHaveBeenCalled();

    await click(inPanel("dev", "conflict-abort"));
    await click(confirmDialog()?.querySelector<HTMLElement>('[data-testid="confirm-action"]'));

    expect(text(inPanel("dev", "conflict-error"))).toContain("wait for it to finish");
    expect(inPanel("dev", "conflict-panel")).not.toBeNull();
  });

  it("reloads status and the kept conflicts when a run stops on a conflict", async () => {
    const { fake, emitActionChanged } = await withConflict();
    const statusReads = fake.trackerGetFeatureStatus.mock.calls.length;
    const conflictReads = fake.trackerListConflictDetails.mock.calls.length;

    await emitActionChanged({ actionId: "action-1", state: "conflict" });

    expect(fake.trackerGetFeatureStatus.mock.calls.length).toBe(statusReads + 1);
    expect(fake.trackerListConflictDetails.mock.calls.length).toBe(conflictReads + 1);
  });

  // Jarvis only: a status reload rebuilds the environment panel; the kept panel stays itself.
  it("keeps the same conflict panel through a reload of the page", async () => {
    const { screen } = await withConflict();
    const before = inPanel("dev", "conflict-panel");

    await screen.reload?.();
    await flush();

    expect(inPanel("dev", "conflict-panel")).toBe(before);
  });
});

describe("stack actions on feature detail", () => {
  const mountStack = (
    over: Partial<FakeApi> = {},
    report: Tracker.FeatureStatusReport = richReport(),
  ) =>
    mountFeature(
      {
        trackerGetPlan: async () => ok(mergeNextPlan()),
        trackerPlanAction: async () => ok(mergeNextPlan()),
        ...over,
      },
      report,
    );

  it("offers merge next while a node is left in merge order, and a rebase on each flagged node", async () => {
    await mountStack();

    expect(text(mergeButton())).toBe("Merge next");
    expect(mergeButton()?.getAttribute("aria-label")).toBe("Merge next in acme/backend");
    // feature/login-ui's parent was squashed; feature/login-ok and feature/login-api need nothing.
    expect(text(rebaseButton("feature/login-ui"))).toBe("Rebase");
    expect(rebaseButton("feature/login-ui")?.getAttribute("aria-label")).toBe(
      "Rebase feature/login-ui",
    );
    expect(rebaseButton("feature/login-ok")).toBeNull();
    expect(rebaseButton("feature/login-api")).toBeNull();
    // feature/login-old is flagged too, but abandoned: its branch is gone.
    expect(text(stackNodeOf("feature/login-old"))).toContain("Needs a rebase");
    expect(rebaseButton("feature/login-old")).toBeNull();
  });

  it("still offers merge next when no node reads mergeable: core says why when planning", async () => {
    await mountStack({}, reportWithStack({ nextMergeable: null }));

    expect(mergeButton()).not.toBeNull();
  });

  it("offers neither once every node is merged and none needs a rebase", async () => {
    await mountStack(
      {},
      reportWithStack({
        nodes: [stackNode({ merged: { by: "pull-request", pullRequestNumber: 20 } })],
        mergeOrder: [],
        nextMergeable: null,
      }),
    );

    expect(q('[data-testid="stack-panel"]')).not.toBeNull();
    expect(mergeButton()).toBeNull();
    expect(q('[data-testid="stack-rebase"]')).toBeNull();
  });

  it("plans merge next for the repo by id, then opens the plan dialog on the merge", async () => {
    const planned = deferred<Result<Tracker.ActionPlan>>();
    const { fake } = await mountStack({ trackerPlanAction: () => planned.promise });

    await click(mergeButton());
    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("merge-stack-next", {
      feature: "F-0001",
      repositories: ["repo-backend"],
    });
    expect(text(mergeButton())).toBe("Planning…");
    expect(mergeButton()?.getAttribute("aria-label")).toBe(
      "Planning… the next merge in acme/backend",
    );
    expect(rebaseButton("feature/login-ui")?.disabled).toBe(true);
    expect(inDialog("plan-details")).toBeNull();

    planned.resolve(ok(mergeNextPlan()));
    await flush();

    expect(fake.trackerGetPlan).toHaveBeenCalledWith("plan-merge");
    const part = inDialog("plan-stack-part");
    expect(part?.dataset.action).toBe("merge");
    expect(part?.textContent).toContain("feature/login-ok");
    // The merge step: PR, method and pinned head, as core words it, once, under Steps.
    const merge =
      "merge PR #22 feature/login-ok → feature/login with a squash, pinned to its head abcdef123456";
    expect(part?.textContent).not.toContain(merge);
    expect(inDialog("plan-steps")?.textContent).toContain(merge);
    expect(document.body.textContent?.split(merge)).toHaveLength(2);
    expect(part?.textContent).toContain("skipped earlier in merge order");
    // The non-merge method warns; the auto-delete repo is left out, both apart from the steps.
    expect(inDialog("plan-send-warnings")?.textContent).toContain("disallows merge commits");
    expect(inDialog("plan-not-sent")?.textContent).toContain("deletes merged branches");
    expect(inDialog("plan-stack-retarget-only")).toBeNull();
    expect(inDialog("plan-target")?.textContent).toContain("F-0001");
    expect(inDialog("plan-confirm")).not.toBeNull();
    expect(text(mergeButton())).toBe("Merge next");
  });

  it("shows a retarget-only plan with its note to plan merge next again", async () => {
    await mountStack({
      trackerPlanAction: async () => ok(retargetPlan()),
      trackerGetPlan: async () => ok(retargetPlan()),
    });

    await click(mergeButton());

    expect(inDialog("plan-stack-retarget-only")?.textContent).toContain(
      "Retarget only: nothing is merged",
    );
    expect(inDialog("plan-stack-part")?.dataset.action).toBe("retarget");
    expect(inDialog("plan-steps")?.textContent).toContain(
      "retarget PR #21 from `feature/login-api` to `feature/login`",
    );
    expect(inDialog("plan-steps")?.textContent).toContain("Retarget PR");
    expect(inDialog("plan-steps")?.textContent).toContain("then plan merge next again");
  });

  it("shows core's refusal next to the button, and opens no dialog", async () => {
    await mountStack({
      trackerPlanAction: async () =>
        failure(
          "Nothing to merge next in F-0001. Not merged: backend: nothing can merge next. feature/login-ui: PR #21 is a draft.",
          "conflict",
        ),
    });
    expect(q('[data-testid="stack-merge-error"]')).toBeNull();

    await click(mergeButton());

    const error = q('[data-testid="stack-merge-error"]');
    expect(text(error)).toBe(
      "Couldn't plan the merge: Nothing to merge next in F-0001. Not merged: backend: nothing can merge next. feature/login-ui: PR #21 is a draft.",
    );
    expect(error?.getAttribute("role")).toBe("alert");
    expect(q('[data-testid="stack-rebase-error"]')).toBeNull();
    expect(inDialog("plan-details")).toBeNull();
  });

  it("plans a rebase of that node and shows the commits replayed and left out, and the guard", async () => {
    const { fake } = await mountStack({
      trackerPlanAction: async () => ok(rebasePlan()),
      trackerGetPlan: async () => ok(rebasePlan()),
    });

    await click(rebaseButton("feature/login-ui"));

    expect(fake.trackerPlanAction).toHaveBeenCalledExactlyOnceWith("rebase-stack-child", {
      feature: "F-0001",
      repository: "repo-backend",
      branch: "feature/login-ui",
    });
    expect(inDialog("plan-target")?.textContent).toContain("F-0001: feature/login-ui");
    expect(inDialog("plan-stack-part")?.dataset.action).toBe("rebase");
    const detail = inDialog("plan-steps")?.textContent ?? "";
    expect(detail).toContain("replaying 1 commit above 888888888888, oldest first: 777777777777");
    expect(detail).toContain("Left out, as feature/login holds them in another form: 666666666666");
    expect(inDialog("plan-guard-allowed")?.textContent).toContain(
      "backend feature/login-ui has no one else's commits or PRs",
    );
    expect(inDialog("plan-lease-sha")?.textContent).toBe(
      "5555555555555555555555555555555555555555",
    );
    expect(inDialog("plan-teammate-warning")).toBeNull();
    expect(inDialog("plan-confirm")).not.toBeNull();
  });

  it("warns on a teammate's branch: only the user's override in Approvals runs it", async () => {
    const teammate = rebasePlan({
      guard: [{ ...teammateGuard(), branch: "feature/login-ui" }],
      needsGuardOverride: true,
    });
    await mountStack({
      trackerPlanAction: async () => ok(teammate),
      trackerGetPlan: async () => ok(teammate),
    });

    await click(rebaseButton("feature/login-ui"));

    const warning = inDialog("plan-teammate-warning")?.textContent ?? "";
    expect(warning).toContain("Rewrites a teammate's branch");
    expect(warning).toContain("sam@example.com");
    expect(warning).toContain("an agent can't approve this");
    expect(allInDialog("plan-guard-allowed")).toEqual([]);
  });

  it("shows a rebase's refusal under its node only", async () => {
    await mountStack({
      trackerPlanAction: async () =>
        failure(
          "backend: feature/login-ui moved since its last tracking; sync and plan again.",
          "conflict",
        ),
    });

    await click(rebaseButton("feature/login-ui"));

    expect(text(q('[data-testid="stack-rebase-error"]', stackNodeOf("feature/login-ui")))).toBe(
      "Couldn't plan the rebase: backend: feature/login-ui moved since its last tracking; sync and plan again.",
    );
    expect(q('[data-testid="stack-merge-error"]')).toBeNull();
    expect(inDialog("plan-details")).toBeNull();
  });
});

// Jarvis only: the buttons in Arabic. Their words are the ones T1's "no P4 button" patterns
// looked for, so those patterns matched real strings before they were dropped.
describe("the write actions in Arabic", () => {
  it("words each button in Arabic, names left to right", async () => {
    await mountFeature({}, richReport(), { language: "ar" });

    expect(text(sendButton("dev"))).toMatch(/^أرسل إلى/u);
    expect(text(inPanel("uat", "sync-copy"))).toMatch(/^زامن/u);
    expect(text(mergeButton())).toMatch(/^ادمج التالي/u);
    expect(text(rebaseButton("feature/login-ui"))).toMatch(/^أعد التأسيس/u);
    expect(sendButton("dev")?.textContent).toContain("⁨dev⁩");
  });
});
