// The tap planner (M10 Task 5, rule 8). Pure — no navigation call, no
// client, no state: it only decides *where* a tapped notification should
// go, given the app's own current session list. The caller (outside this
// task's file scope) is responsible for actually navigating and for
// waiting up to NOTIFICATION_NAV_WAIT_MS for `sessionIds` to be populated
// (from a live `sessions:list` call over an `open` socket,
// `whenNotOpen: "reject"` — ruling 9 in global-constraints.md) before
// calling this.
//
// Security review item: `planNavigation` never returns a route for a
// `sessionId` absent from the given `sessionIds` set, and never for data
// that fails `parsePushData` — the route string is always built from the
// already-validated id, never the raw notification payload.
import { type PushData, parsePushData } from "@jarvis/wire";
import { isPrKey, reviewRoute } from "./reviews-store";

export const NOTIFICATION_NAV_WAIT_MS = 15_000;

/** The most a tap waits while the Jarvis unlock screen is up (state "locked"). That
 *  time does not count toward NOTIFICATION_NAV_WAIT_MS, but a forgotten tap must not
 *  navigate hours later. */
export const NOTIFICATION_LOCKED_WAIT_MS = 300_000;

export type TapPlan =
  | { route: string }
  | { route: undefined; reason: "invalid" | "unknown-session" | "dashboard" };

function sessionPlan(data: PushData, sessionIds: ReadonlySet<string>): TapPlan {
  // An agent typed into a terminal: the push names its pane, never a session.
  if (data.pane !== undefined) {
    const tab = data.pane.split(":")[0] ?? data.pane;
    return {
      route: `/terminal/${encodeURIComponent(data.pane)}?tabId=${encodeURIComponent(tab)}`,
    };
  }
  if (data.sessionId !== undefined && sessionIds.has(data.sessionId)) {
    return { route: `/session/${data.sessionId}` };
  }
  return { route: undefined, reason: "unknown-session" };
}

const REVIEW_KINDS: ReadonlySet<unknown> = new Set([
  "review-comment",
  "review-queued",
  "review-requested",
  "review-ci-failed",
  "review-approved",
  "review-conflict",
  "review-stale",
  "review-digest",
]);

/** A `review-*` push goes to its PR's thread, the route built from the
 * validated key only. No `pr` at all (the laptop leaves it out when
 * project names are off) opens the Reviews list; a malformed one falls
 * back to the dashboard.
 * Checked on the raw value so it works whichever `PushKind`s this build's
 * wire knows about. */
function reviewPlan(data: unknown): TapPlan | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const raw = data as Record<string, unknown>;
  if (!REVIEW_KINDS.has(raw["kind"])) return undefined;
  const pr = raw["pr"];
  if (pr === undefined) return { route: "/reviews" };
  return isPrKey(pr) ? { route: reviewRoute(pr) } : { route: undefined, reason: "dashboard" };
}

/** Rule 8. `data` is whatever `expo-notifications` handed back for a
 * tapped notification's `data` field — still `unknown` until
 * {@link parsePushData} validates it. */
export function planNavigation(data: unknown, sessionIds: ReadonlySet<string>): TapPlan {
  const review = reviewPlan(data);
  if (review !== undefined) return review;
  const parsed = parsePushData(data);
  if (parsed === undefined) {
    return { route: undefined, reason: "invalid" };
  }
  switch (parsed.kind) {
    case "reply":
      return { route: "/voice" };
    case "call":
      return { route: "/call" };
    case "chat":
      // A thread reply opens its thread, a message its conversation; an older laptop's push
      // names neither, and the People tab shows what is new.
      if (parsed.conv !== undefined && parsed.thread !== undefined) {
        return { route: `/thread?conv=${parsed.conv}&root=${parsed.thread}` };
      }
      if (parsed.conv !== undefined) return { route: `/chat?conv=${parsed.conv}` };
      return { route: "/people" };
    case "session-done":
    case "session-failed":
    case "session-waiting":
      return sessionPlan(parsed, sessionIds);
    default:
      return { route: undefined, reason: "dashboard" };
  }
}

/** A tap that launched the app from a native push notification (the extras are flat strings the
 *  native service copied off the sealed payload). Treated as hostile like any tap: the same
 *  validation as `planNavigation`. `undefined` when there was no tap. */
export function planNativeTap(
  extra: Record<string, string> | null,
  sessionIds: ReadonlySet<string>,
): TapPlan | undefined {
  return extra === null ? undefined : planNavigation(extra, sessionIds);
}
