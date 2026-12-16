// The Tracker route's action state (P4 T5): PT's approvals store (stores/approvals/approvals-store
// .ts), conflicts store (stores/conflicts/conflicts-store.ts) and the expiry timer of
// composables/approvals/use-approval-events.ts, kept by tracker-view.ts for the whole route. The
// top bar's "{n} waiting" badge reads the queue's count, the Approvals screen, the plan dialog and
// the conflict panels read and reload the rest. The view feeds it each tracker:actionChanged push
// (actionChanged), since those pushes have no unsubscribe: listeners here can come and go
// (onActionChanged's unsubscribe), so a closed plan dialog stops following its action.
import type {
  ActionConflictDetails,
  Action,
  ActionPlan,
  ActivityEntry,
  TrackerError,
} from "@jarvis/core/tracker";
import type { TrackerActionChange } from "../../src/tracker-action-events.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { call } from "./ipc.js";

/** The bridge calls the stores make. */
export type ActionHubApi = Pick<
  TrackerViewApi,
  "trackerListActions" | "trackerGetPlan" | "trackerListActivity" | "trackerListConflictDetails"
>;

/** A waiting request with the plan it would run; a plan that can't be read leaves its error. */
export type ApprovalRequest = {
  action: Action;
  plan: ActionPlan | null;
  planError: TrackerError | null;
};

/** PT useRequestState: only the latest call writes; the error stays until the next one settles. */
export type RequestState = {
  readonly loading: boolean;
  readonly error: TrackerError | undefined;
  /** When a read last worked; undefined until one has. */
  readonly lastLoadedAt: string | undefined;
};

export type ApprovalsStore = {
  /** Awaiting approval, as core lists them, each with its plan. */
  queue(): readonly ApprovalRequest[];
  /** The badge's number: the queue's length. */
  count(): number;
  queueState(): RequestState;
  /** Newest first, unlike core's answer. */
  activity(): readonly ActivityEntry[];
  activityState(): RequestState;
  /** False when it failed or a newer read overtook it. */
  loadQueue(): Promise<boolean>;
  /** Also marks the log wanted: action events reload it until releaseActivity. */
  loadActivity(): Promise<boolean>;
  /** The screen showing the log has gone: events reload only the queue again. */
  releaseActivity(): void;
  /** Reads one request's plan again, after it failed to load. */
  reloadPlan(actionId: string): Promise<void>;
  /** After an action changed state: the queue always, the log once a screen asked for it. */
  reloadAfterChange(): Promise<void>;
};

export type ConflictsStore = {
  /** Every conflict still kept for a continue or an abort, with its worktree's path. */
  conflicts(): readonly ActionConflictDetails[];
  state(): RequestState;
  load(): Promise<boolean>;
  /** The last abort, read out by the view's and the plan dialog's sr-only lines. */
  announcement(): string;
  setAnnouncement(text: string): void;
};

export type ActionHub = {
  readonly approvals: ApprovalsStore;
  readonly conflicts: ConflictsStore;
  /** Any store change (a read started or settled, an announcement); returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Each tracker:actionChanged, after the stores started their reloads; returns the unsubscribe. */
  onActionChanged(listener: (change: TrackerActionChange) => void): () => void;
  /** The view's tracker:actionChanged push: reloads the queue (and the log) and the conflicts. */
  actionChanged(change: TrackerActionChange): void;
  /** Stops the expiry timer; later events and reads do nothing. */
  dispose(): void;
};

/** setTimeout's longest delay; a later expiry is checked again then. */
const LONGEST_TIMER_MS = 2_147_483_647;
/** Past the expiry, so core's read sees it overdue. */
const EXPIRY_MARGIN_MS = 1000;
/** When a reload still lists an overdue request (clocks apart), wait this long, not a tight loop. */
export const OVERDUE_RETRY_MS = 60_000;

type Request = {
  state: { loading: boolean; error: TrackerError | undefined; lastLoadedAt: string | undefined };
  run<T>(
    work: () => Promise<{ ok: true; value: T } | { ok: false; error: TrackerError }>,
    apply: (value: T) => void,
  ): Promise<boolean>;
};

export function createActionHub(api: ActionHubApi): ActionHub {
  const listeners = new Set<() => void>();
  const actionListeners = new Set<(change: TrackerActionChange) => void>();
  let disposed = false;
  const notify = (): void => {
    if (disposed) return;
    for (const listener of [...listeners]) listener();
  };

  /** PT useRequestState. */
  function requestState(): Request {
    const state: Request["state"] = { loading: false, error: undefined, lastLoadedAt: undefined };
    let latest = 0;
    return {
      state,
      async run(work, apply) {
        if (disposed) return false;
        latest += 1;
        const ticket = latest;
        state.loading = true;
        notify();
        const answer = await work();
        if (ticket !== latest || disposed) return false;
        state.loading = false;
        if (answer.ok) {
          apply(answer.value);
          state.error = undefined;
          state.lastLoadedAt = new Date().toISOString();
        } else {
          state.error = answer.error;
        }
        notify();
        return answer.ok;
      },
    };
  }

  const withPlan = async (action: Action): Promise<ApprovalRequest> => {
    const plan = await call(() => api.trackerGetPlan(action.planId));
    return plan.ok
      ? { action, plan: plan.value, planError: null }
      : { action, plan: null, planError: plan.error };
  };

  // --- approvals ------------------------------------------------------------------------------
  let queue: ApprovalRequest[] = [];
  const queueRequest = requestState();
  let activity: ActivityEntry[] = [];
  const activityRequest = requestState();
  let activityWanted = false;

  // Core expires an unanswered request on its next read; reload then, so the badge drops it.
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleExpiry(): void {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    const expiries = queue
      .map((request) => request.action.approvalExpiresAt)
      .filter((at): at is string => at !== null)
      .map((at) => Date.parse(at))
      .filter((at) => !Number.isNaN(at));
    if (expiries.length === 0 || disposed) return;
    const remaining = Math.min(...expiries) - Date.now();
    const delay =
      remaining > 0 ? Math.min(remaining + EXPIRY_MARGIN_MS, LONGEST_TIMER_MS) : OVERDUE_RETRY_MS;
    expiryTimer = setTimeout(() => void approvals.loadQueue(), delay);
  }

  const approvals: ApprovalsStore = {
    queue: () => queue,
    count: () => queue.length,
    queueState: () => ({ ...queueRequest.state }),
    activity: () => activity,
    activityState: () => ({ ...activityRequest.state }),
    loadQueue: () =>
      queueRequest.run(
        async () => {
          const actions = await call(() => api.trackerListActions("awaiting-approval"));
          if (!actions.ok) return actions;
          return { ok: true as const, value: await Promise.all(actions.value.map(withPlan)) };
        },
        (requests) => {
          queue = requests;
          scheduleExpiry();
        },
      ),
    loadActivity: () => {
      activityWanted = true;
      return activityRequest.run(
        () => call(() => api.trackerListActivity()),
        (entries) => {
          activity = [...entries].reverse();
        },
      );
    },
    releaseActivity: () => {
      activityWanted = false;
    },
    reloadPlan: async (actionId) => {
      const request = queue.find((candidate) => candidate.action.actionId === actionId);
      if (request === undefined) return;
      const next = await withPlan(request.action);
      if (disposed) return;
      // A queue reload meanwhile may have dropped or replaced it; only fill the same request in.
      queue = queue.map((candidate) => (candidate === request ? next : candidate));
      notify();
    },
    reloadAfterChange: async () => {
      await Promise.all([
        approvals.loadQueue(),
        activityWanted ? approvals.loadActivity() : Promise.resolve(true),
      ]);
    },
  };

  // --- conflicts ------------------------------------------------------------------------------
  let conflicts: ActionConflictDetails[] = [];
  const conflictsRequest = requestState();
  let announcement = "";
  const conflictsStore: ConflictsStore = {
    conflicts: () => conflicts,
    state: () => ({ ...conflictsRequest.state }),
    load: () =>
      conflictsRequest.run(
        () => call(() => api.trackerListConflictDetails()),
        (value) => {
          conflicts = value;
        },
      ),
    announcement: () => announcement,
    setAnnouncement: (text) => {
      announcement = text;
      notify();
    },
  };

  return {
    approvals,
    conflicts: conflictsStore,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onActionChanged(listener) {
      actionListeners.add(listener);
      return () => actionListeners.delete(listener);
    },
    actionChanged(change) {
      if (disposed) return;
      void approvals.reloadAfterChange();
      // A run stopped on a conflict, or one was continued or aborted: the kept ones changed.
      void conflictsStore.load();
      for (const listener of [...actionListeners]) listener(change);
    },
    dispose() {
      disposed = true;
      clearTimeout(expiryTimer);
      listeners.clear();
      actionListeners.clear();
    },
  };
}
