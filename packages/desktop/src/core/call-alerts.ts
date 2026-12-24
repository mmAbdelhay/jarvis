// What an incoming call raises on this laptop and on the phone: the native ring alert, its end
// (also when answered elsewhere), and a missed-call line when nobody here answered.
//
// The phone's ring is a push sent by the call service itself (it bypasses the alert policy:
// Busy still rings). Its end is the same: a ring that was pushed gets exactly one call-end push
// when it stops, whatever the status, because a phone left ringing for a call that is over is
// worse than any quiet-hours rule. `pushCallEnd` is outside the policy for that reason.
import type { CollabAlert } from "./collab-alerts.js";
import type { CallEvent } from "./collab-calls.js";

export type CallAlerts = {
  /** A `call:event`. */
  event(event: CallEvent): void;
  /** The call service sent a ring push for `call`: remember it, so its end is pushed too. */
  ringPushed(call: string): void;
};

/** Pushed rings are forgotten once they end; this only bounds a call that never reports one. */
const PUSHED_RINGS_MAX = 100;

export function createCallAlerts(deps: {
  notifyAlert(alert: Omit<CollabAlert, "sound">, pushBody?: string): void;
  /** The call-end push for a ring that was pushed (Firebase phones only, outside the policy). */
  pushCallEnd(call: string): void;
  /** A connected call settles the missed-call lines from the people on it. */
  readCalls(login: string): void;
}): CallAlerts {
  /** Incoming calls ringing here: their native alert, and a missed-call one if they lapse. */
  const ringing = new Map<string, { caller: string; kind: "audio" | "video" }>();
  const pushedRings = new Set<string>();

  function endPushedRing(call: string): void {
    if (!pushedRings.delete(call)) return;
    deps.pushCallEnd(call);
  }

  return {
    ringPushed(call) {
      if (pushedRings.size >= PUSHED_RINGS_MAX) {
        const oldest = pushedRings.values().next().value;
        if (oldest !== undefined) pushedRings.delete(oldest);
      }
      pushedRings.add(call);
    },
    event(event) {
      if (event.type === "update") {
        const v = event.call;
        if (v.phase === "connected") {
          for (const m of v.members) if (m !== v.self) deps.readCalls(m);
        }
        const rings = v.direction === "in" && v.phase !== "ended" && v.status[v.self] === "ringing";
        if (rings && !ringing.has(v.call)) {
          ringing.set(v.call, { caller: v.caller, kind: v.kind });
          deps.notifyAlert({
            kind: "call",
            title: "Jarvis",
            body: v.kind === "video" ? `@${v.caller} is video calling` : `@${v.caller} is calling`,
            call: v.call,
            login: v.caller,
          });
        } else if (!rings && ringing.has(v.call)) {
          // An ended call's own "ended" event follows this update and settles it (it decides
          // between a missed call and one that was answered), so the entry stays until then.
          if (v.phase === "ended") return;
          ringing.delete(v.call);
          deps.notifyAlert({ kind: "call-end", title: "Jarvis", body: "", call: v.call });
          endPushedRing(v.call);
        }
        return;
      }
      if (event.type !== "ended") return;
      // Whether or not it rang here: a pushed ring is ended once, whatever else is known.
      endPushedRing(event.call);
      const r = ringing.get(event.call);
      if (r === undefined) return;
      ringing.delete(event.call);
      deps.notifyAlert({ kind: "call-end", title: "Jarvis", body: "", call: event.call });
      // It rang here and nobody here answered it. (The call service's own `missed` is for a
      // ring that never rang — Do not disturb, busy — so a call is never missed twice.)
      if (
        event.reason === "cancelled" ||
        event.reason === "missed" ||
        event.reason === "no-answer"
      ) {
        deps.notifyAlert(
          {
            kind: "missed-call",
            title: "Jarvis",
            body: `Missed ${r.kind === "video" ? "video" : "voice"} call from @${r.caller}`,
            login: r.caller,
          },
          `Missed call from @${r.caller}`,
        );
      }
    },
  };
}
