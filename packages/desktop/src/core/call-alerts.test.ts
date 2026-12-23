import { describe, expect, it } from "vitest";
import { alertPolicy, type CollabAlert } from "./collab-alerts.js";
import type { CallEvent, CallView } from "./collab-calls.js";
import { createCallAlerts } from "./call-alerts.js";

const view = (over: Partial<CallView> = {}): CallView => ({
  call: "c1",
  kind: "audio",
  direction: "in",
  self: "me",
  caller: "bob",
  members: ["bob", "me"],
  status: { me: "ringing", bob: "joined" } as CallView["status"],
  phase: "ringing",
  startedAt: 0,
  media: {},
  ...over,
});
const ringing: CallEvent = { type: "update", call: view() };
const answeredElsewhere: CallEvent = {
  type: "update",
  call: view({ status: { me: "joined", bob: "joined" } as CallView["status"], phase: "connected" }),
};
const endedAs = (reason: string): CallEvent => ({
  type: "ended",
  call: "c1",
  reason: reason as never,
});

function setup(status: string | undefined = undefined) {
  const alerts: { alert: Omit<CollabAlert, "sound">; pushBody: string | undefined }[] = [];
  const pushes: { alert: string; body: string }[] = [];
  const callEnds: string[] = [];
  const read: string[] = [];
  const svc = createCallAlerts({
    // The real status rules: a Busy phone gets no alert push, but the ring itself is rung elsewhere.
    notifyAlert: (alert, pushBody) => {
      alerts.push({ alert, pushBody });
      const policy = alertPolicy(alert.kind, status, true);
      if (policy.show && policy.push && pushBody !== undefined) {
        pushes.push({ alert: alert.kind, body: pushBody });
      }
    },
    pushCallEnd: (call) => callEnds.push(call),
    readCalls: (login) => read.push(login),
  });
  return { svc, alerts, pushes, callEnds, read };
}

describe("call alerts", () => {
  it("a pushed ring gets exactly one call-end push when it stops, even under Busy", () => {
    const h = setup("busy");
    h.svc.event(ringing);
    h.svc.ringPushed("c1");
    h.svc.event(answeredElsewhere);
    h.svc.event(endedAs("hangup"));
    expect(h.callEnds).toEqual(["c1"]);
    expect(h.pushes).toEqual([]);
  });

  it("a ring that ends before it was answered gets one call-end push", () => {
    const h = setup();
    h.svc.event(ringing);
    h.svc.ringPushed("c1");
    h.svc.event({ type: "update", call: view({ phase: "ended" }) });
    h.svc.event(endedAs("cancelled"));
    h.svc.event(endedAs("cancelled"));
    expect(h.callEnds).toEqual(["c1"]);
  });

  it("a call that never pushed a ring sends no call-end push", () => {
    const h = setup();
    h.svc.event(ringing);
    h.svc.event(endedAs("no-answer"));
    expect(h.callEnds).toEqual([]);
  });

  it("a ring whose push was recorded but whose update never named a ringing call still ends once", () => {
    const h = setup();
    h.svc.ringPushed("c1");
    h.svc.event(endedAs("missed"));
    expect(h.callEnds).toEqual(["c1"]);
  });

  it("one missed-call push per missed ring", () => {
    const h = setup();
    h.svc.event(ringing);
    h.svc.ringPushed("c1");
    h.svc.event(endedAs("no-answer"));
    const missed = h.alerts.filter((a) => a.alert.kind === "missed-call");
    expect(missed).toHaveLength(1);
    expect(missed[0]?.pushBody).toBe("Missed call from @bob");
    expect(h.pushes).toEqual([{ alert: "missed-call", body: "Missed call from @bob" }]);
  });

  it("an answered call is no missed call", () => {
    const h = setup();
    h.svc.event(ringing);
    h.svc.event(answeredElsewhere);
    h.svc.event(endedAs("hangup"));
    expect(h.alerts.filter((a) => a.alert.kind === "missed-call")).toEqual([]);
  });

  it("a connected call settles the missed-call lines of its members", () => {
    const h = setup();
    h.svc.event(answeredElsewhere);
    expect(h.read).toEqual(["bob"]);
  });
});
