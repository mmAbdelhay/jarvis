// The Tracker's action events as the core passes them on (PR Tracker port P4, D13), ported from PT
// apps/desktop/src/main/action-events.ts and split in two for Jarvis, whose core (in-process or
// jarvisd) holds the service while only the desktop app can show a notification:
//
//   - here, in the core: every stored change goes to the window as `tracker:actionChanged`
//     ({actionId, state}, PT's tracker:action payload), and each event that needs the user becomes
//     one `tracker:alert` with its text already written;
//   - main's tracker-alerts.ts shows each alert natively, closes an approval's once it is decided,
//     and opens Tracker → Approvals on that action when one is clicked.
//
// PT notified only an agent's approval request. D13 adds the outcomes that need the user too: a
// run that finished, failed, or stopped on a conflict it kept. Phones get none of this: a push kind
// would touch @jarvis/wire's PUSH_KINDS and the mobile app (D10 keeps the Tracker desktop-only).
// No electron here (core/no-electron.test.ts).
import type { Action, ActionEvent, ActionState } from "@jarvis/core/tracker";
import { MESSAGES, PRIMARY_LANGUAGE } from "./messages.js";
import type { TrackerApi } from "./tracker-service.js";

/** `tracker:actionChanged`'s payload: PT's TrackerActionChange. */
export type TrackerActionChange = { actionId: string; state: ActionState };

/** What a Tracker notification is about. */
export type TrackerAlertKind = "approval" | "succeeded" | "failed" | "conflict";

/** `tracker:alert`'s payload: one native notification for main to show. JSON only. */
export type TrackerAlert = {
  actionId: string;
  kind: TrackerAlertKind;
  title: string;
  body: string;
};

/** The service reads an alert needs to name the repo. */
export type TrackerActionEventsService = Pick<TrackerApi, "getPlan" | "listRepositories">;

export type TrackerActionEventsDeps = {
  service: TrackerActionEventsService;
  /** broadcast.send("tracker:actionChanged", …). */
  changed(change: TrackerActionChange): void;
  /** broadcast.local("tracker:alert", …): to the attached app's main, never a phone. */
  alert(alert: TrackerAlert): void;
  /** An alert that couldn't go out; logged, never thrown back into the service. */
  onError(error: unknown): void;
  /** Defaults to PRIMARY_LANGUAGE. */
  language?: "ar" | "en";
};

export type TrackerActionEvents = {
  /** The handle's onActionEvent listener. */
  handle(event: ActionEvent): void;
  /** The core is stopping: nothing more goes out, and an alert still being built is dropped. */
  dispose(): void;
};

/** The run outcomes that need the user (D13). */
const OUTCOME_ALERTS: ReadonlySet<ActionState> = new Set<TrackerAlertKind & ActionState>([
  "succeeded",
  "failed",
  "conflict",
]);

/** Outcome alerts remembered against a repeated event; an action reaches each state once. */
const OUTCOMES_REMEMBERED = 256;

/** An alert's title and body: the kind, the repo when there is one, and (for a request) who asked. */
export const trackerAlertText = (
  kind: TrackerAlertKind,
  action: Pick<Action, "kind" | "confirmedBy">,
  repositoryLabel: string | undefined,
  language: "ar" | "en",
): { title: string; body: string } =>
  MESSAGES.trackerAlert(
    kind,
    {
      action: MESSAGES.trackerActionKind(action.kind, language),
      ...(repositoryLabel === undefined ? {} : { repository: repositoryLabel }),
      asker: action.confirmedBy,
    },
    language,
  );

/** The label of the repo the action's plan targets; undefined when it has none or can't be read. */
const repositoryLabelOf = async (
  service: TrackerActionEventsService,
  action: Action,
): Promise<string | undefined> => {
  try {
    const { target } = await service.getPlan(action.planId);
    if (target.repositoryId === undefined) return undefined;
    const repositories = await service.listRepositories();
    return repositories.find(({ id }) => id === target.repositoryId)?.label;
  } catch {
    // The alert still goes out without the repo: the request matters more than its label.
    return undefined;
  }
};

export function createTrackerActionEvents(deps: TrackerActionEventsDeps): TrackerActionEvents {
  const language = deps.language ?? PRIMARY_LANGUAGE;
  let disposed = false;
  // Cleared when the request is decided, so a repeated event for an open request stays quiet.
  const requested = new Set<string>();
  // `${actionId} ${state}`, oldest first.
  const outcomes = new Set<string>();

  const send = async (kind: TrackerAlertKind, action: Action): Promise<void> => {
    const label = await repositoryLabelOf(deps.service, action);
    // Stopping, or decided while the repo label was read: the alert would be stale.
    if (disposed || (kind === "approval" && !requested.has(action.actionId))) return;
    deps.alert({
      actionId: action.actionId,
      kind,
      ...trackerAlertText(kind, action, label, language),
    });
  };

  const raise = (kind: TrackerAlertKind, action: Action): void => {
    send(kind, action).catch(deps.onError);
  };

  const outcome = (action: Action): void => {
    const key = `${action.actionId} ${action.state}`;
    if (outcomes.has(key)) return;
    outcomes.add(key);
    if (outcomes.size > OUTCOMES_REMEMBERED) {
      const [oldest] = outcomes;
      if (oldest !== undefined) outcomes.delete(oldest);
    }
    raise(action.state as TrackerAlertKind, action);
  };

  return {
    handle(event) {
      if (disposed) return;
      const { action } = event;
      if (event.type === "action-changed") {
        deps.changed({ actionId: action.actionId, state: action.state });
        // A decided request's alert would open an approval that is gone.
        if (action.state !== "awaiting-approval") requested.delete(action.actionId);
        if (OUTCOME_ALERTS.has(action.state)) outcome(action);
        return;
      }
      // One alert per request, even if the event came twice.
      if (requested.has(action.actionId)) return;
      requested.add(action.actionId);
      raise("approval", action);
    },
    dispose() {
      disposed = true;
      requested.clear();
      outcomes.clear();
    },
  };
}
