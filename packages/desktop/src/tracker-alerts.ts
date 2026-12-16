// The Tracker's native notifications (PR Tracker port P4, D13): main's end of PT
// apps/desktop/src/main/action-events.ts. The core (tracker-action-events.ts) sends each action
// event that needs the user as a `tracker:alert` with its text written; this shows it as an
// Electron Notification, like desktop-alerts.ts does the core's collab:alert pushes, so it appears
// with the window hidden or behind other apps.
//
// - An approval request always shows (PT), and its notification closes once the request is
//   decided (`tracker:actionChanged` to any other state), or replaced by a later alert for it.
// - A run's outcome (finished, failed, conflict kept) shows only while the window lacks focus: one
//   confirmed in the window is already in sight.
// - A click shows the window and opens Tracker → Approvals on that action: the id is kept as the
//   pending approval, taken once by the window (tracker:takeOpenApproval), and pushed to it
//   (tracker:openApproval), so a click before the window listened isn't lost (PT).
//
// Nothing here imports electron (main.ts binds it).
import type { ActionState } from "@jarvis/core/tracker";
import type { NativeNotification, NotificationOptions } from "./desktop-alerts.js";
import type { TrackerAlert, TrackerAlertKind } from "./tracker-action-events.js";

/** The approval request a notification click left for the window, taken once by the renderer. */
export type PendingApproval = {
  set(actionId: string): void;
  peek(): string | null;
  take(): string | null;
};

// Kept in main because the renderer may not be listening yet when the click lands (PT).
export const createPendingApproval = (): PendingApproval => {
  let pending: string | null = null;
  return {
    set: (actionId) => {
      pending = actionId;
    },
    peek: () => pending,
    take: () => {
      const taken = pending;
      pending = null;
      return taken;
    },
  };
};

export type TrackerAlertsDeps = {
  supported(): boolean;
  create(options: NotificationOptions): NativeNotification;
  /** The window has focus (or one of its pop-outs). */
  isFocused(): boolean;
  /** Shows, restores and focuses the main window. */
  focus(): void;
  pending: Pick<PendingApproval, "set">;
  /** Main → window: tracker:openApproval, once the page has loaded. */
  send(actionId: string): void;
  log(line: string): void;
};

export type TrackerAlerts = {
  /** Every push main receives from the core; only the Tracker's two are read. */
  handle(channel: string, payload: unknown): void;
};

const ALERT_KINDS: ReadonlySet<string> = new Set<TrackerAlertKind>([
  "approval",
  "succeeded",
  "failed",
  "conflict",
]);

const isAlert = (payload: unknown): payload is TrackerAlert => {
  if (typeof payload !== "object" || payload === null) return false;
  const { actionId, kind, title, body } = payload as Record<string, unknown>;
  return (
    typeof actionId === "string" &&
    typeof kind === "string" &&
    ALERT_KINDS.has(kind) &&
    typeof title === "string" &&
    typeof body === "string"
  );
};

const changeOf = (payload: unknown): { actionId: string; state: ActionState } | undefined => {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { actionId, state } = payload as Record<string, unknown>;
  return typeof actionId === "string" && typeof state === "string"
    ? { actionId, state: state as ActionState }
    : undefined;
};

export function createTrackerAlerts(deps: TrackerAlertsDeps): TrackerAlerts {
  /** Kept referenced: a garbage-collected Notification loses its click handler (PT). */
  const live = new Set<NativeNotification>();
  /** The open approval requests' notifications, closed once each is decided. */
  const approvals = new Map<string, NativeNotification>();

  const forget = (actionId: string, note: NativeNotification): void => {
    live.delete(note);
    if (approvals.get(actionId) === note) approvals.delete(actionId);
  };

  const openApproval = (actionId: string): void => {
    deps.focus();
    deps.pending.set(actionId);
    deps.send(actionId);
  };

  const show = (alert: TrackerAlert): void => {
    if (!deps.supported()) return;
    // A run confirmed in the window is in sight already; a request needs the user wherever they are.
    if (alert.kind !== "approval" && deps.isFocused()) return;
    let note: NativeNotification;
    try {
      note = deps.create({ title: alert.title, body: alert.body, silent: false });
    } catch (error) {
      deps.log(
        `tracker: notification not shown: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    live.add(note);
    if (alert.kind === "approval") {
      // One notification per request: an earlier one for it (asked again) goes first.
      closeApproval(alert.actionId);
      approvals.set(alert.actionId, note);
    }
    note.on("click", () => {
      forget(alert.actionId, note);
      openApproval(alert.actionId);
    });
    note.on("close", () => forget(alert.actionId, note));
    note.on("failed", (_event, error) => {
      forget(alert.actionId, note);
      deps.log(`tracker: notification not delivered: ${error}`);
    });
    note.show();
  };

  // A decided request's notification would open an approval that is gone.
  function closeApproval(actionId: string): void {
    const note = approvals.get(actionId);
    if (note === undefined) return;
    approvals.delete(actionId);
    live.delete(note);
    note.close();
  }

  return {
    handle(channel, payload) {
      if (channel === "tracker:alert") {
        if (isAlert(payload)) show(payload);
        return;
      }
      if (channel === "tracker:actionChanged") {
        const change = changeOf(payload);
        if (change !== undefined && change.state !== "awaiting-approval") {
          closeApproval(change.actionId);
        }
      }
    },
  };
}
