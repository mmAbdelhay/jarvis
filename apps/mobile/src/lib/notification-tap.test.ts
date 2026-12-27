// task-5-brief.md, "Tests: notification-tap.test.ts" and rule 8.
import { describe, expect, test } from "vitest";
import { NOTIFICATION_NAV_WAIT_MS, planNativeTap, planNavigation } from "./notification-tap";

describe("planNavigation (rule 8)", () => {
  test("a session-* kind whose sessionId is in the given set -> /session/<id>", () => {
    const plan = planNavigation({ kind: "session-done", sessionId: "s1" }, new Set(["s1"]));
    expect(plan).toEqual({ route: "/session/s1" });
  });

  test(
    "a session-* kind whose sessionId is absent from the set -> unknown-session " +
      "[bite-proof: skip the set check]",
    () => {
      const plan = planNavigation({ kind: "session-done", sessionId: "s1" }, new Set(["s2"]));
      expect(plan).toEqual({ route: undefined, reason: "unknown-session" });
    },
  );

  test("session-failed and session-waiting behave the same as session-done", () => {
    expect(planNavigation({ kind: "session-failed", sessionId: "s1" }, new Set(["s1"]))).toEqual({
      route: "/session/s1",
    });
    expect(planNavigation({ kind: "session-waiting", sessionId: "s1" }, new Set(["s1"]))).toEqual({
      route: "/session/s1",
    });
  });

  test("a session-* kind with no sessionId at all -> unknown-session", () => {
    const plan = planNavigation({ kind: "session-done" }, new Set(["s1"]));
    expect(plan).toEqual({ route: undefined, reason: "unknown-session" });
  });

  test("kind: reply -> /voice", () => {
    const plan = planNavigation({ kind: "reply" }, new Set());
    expect(plan).toEqual({ route: "/voice" });
  });

  test("kind: call -> /call (the screen shows the ring; nothing is dialled from the payload)", () => {
    const plan = planNavigation({ kind: "call", sessionId: "s1" }, new Set(["s1"]));
    expect(plan).toEqual({ route: "/call" });
  });

  test("kind: chat (a relayed message push, no conversation) -> the People tab", () => {
    expect(planNavigation({ kind: "chat" }, new Set())).toEqual({ route: "/people" });
  });

  test("kind: chat with a conversation opens it, with a thread opens the thread", () => {
    expect(planNavigation({ kind: "chat", conv: "c1" }, new Set())).toEqual({
      route: "/chat?conv=c1",
    });
    expect(planNavigation({ kind: "chat", conv: "c1", thread: "r1" }, new Set())).toEqual({
      route: "/thread?conv=c1&root=r1",
    });
    expect(planNavigation({ kind: "chat", conv: "../x", thread: "r1" }, new Set())).toEqual({
      route: "/people",
    });
  });

  test("kind: command-finished -> dashboard", () => {
    const plan = planNavigation({ kind: "command-finished" }, new Set(["s1"]));
    expect(plan).toEqual({ route: undefined, reason: "dashboard" });
  });

  test("a sessionId that fails parsePushData's own validation -> invalid", () => {
    const plan = planNavigation({ kind: "session-done", sessionId: "../x" }, new Set(["../x"]));
    expect(plan).toEqual({ route: undefined, reason: "invalid" });
  });

  test("data with no recognizable shape at all (a raw deep link string) -> invalid", () => {
    const plan = planNavigation({ url: "jarvis://session/s1" }, new Set(["s1"]));
    expect(plan).toEqual({ route: undefined, reason: "invalid" });
  });

  test("null -> invalid", () => {
    const plan = planNavigation(null, new Set(["s1"]));
    expect(plan).toEqual({ route: undefined, reason: "invalid" });
  });

  test("an unknown kind -> invalid (parsePushData itself already rejects it)", () => {
    const plan = planNavigation({ kind: "bogus" }, new Set());
    expect(plan).toEqual({ route: undefined, reason: "invalid" });
  });

  test("the route string is built from the validated id only, not the raw input", () => {
    // A malicious-looking id that nonetheless matches SUBSCRIPTION_KEY_PATTERN
    // still only ever produces "/session/<that exact id>" — no extra
    // interpolation, no query string, nothing appended.
    const plan = planNavigation(
      { kind: "session-done", sessionId: "a.b-c_d" },
      new Set(["a.b-c_d"]),
    );
    expect(plan).toEqual({ route: "/session/a.b-c_d" });
  });
});

describe("planNavigation: review pushes", () => {
  test("a review-comment push routes to /reviews/<encoded pr>", () => {
    const plan = planNavigation({ kind: "review-comment", pr: "owner/name#18" }, new Set());
    expect(plan).toEqual({ route: "/reviews/owner%2Fname%2318" });
  });

  test("review-queued and review-requested route the same way", () => {
    for (const kind of ["review-queued", "review-requested"]) {
      expect(planNavigation({ kind, pr: "owner/name#18" }, new Set())).toEqual({
        route: "/reviews/owner%2Fname%2318",
      });
    }
  });

  test("a malformed pr goes to the dashboard [bite-proof: skip the key check]", () => {
    for (const pr of ["../x#1", "owner/name", "owner/name#18/../../x", 18, null, ""]) {
      expect(planNavigation({ kind: "review-comment", pr }, new Set())).toEqual({
        route: undefined,
        reason: "dashboard",
      });
    }
  });
});

describe("planNavigation: review pushes without a pr", () => {
  // The laptop omits `pr` when project names are off — the list, not the
  // dashboard, is the closest place to what the push was about.
  test("each review kind with no pr routes to the Reviews list", () => {
    for (const kind of ["review-comment", "review-queued", "review-requested"]) {
      expect(planNavigation({ kind }, new Set())).toEqual({ route: "/reviews" });
    }
  });
});

test("NOTIFICATION_NAV_WAIT_MS is 15_000", () => {
  expect(NOTIFICATION_NAV_WAIT_MS).toBe(15_000);
});

describe("planNativeTap", () => {
  test("hostile tap extras route only to allowed routes", () => {
    expect(planNativeTap({ kind: "chat", conv: "../../x" }, new Set())).toEqual({
      route: "/people",
    });
    expect(planNativeTap({ kind: "session-done", sessionId: "nope" }, new Set())).toEqual({
      route: undefined,
      reason: "unknown-session",
    });
    expect(planNativeTap({ kind: "evil" }, new Set())).toEqual({
      route: undefined,
      reason: "invalid",
    });
    expect(planNativeTap(null, new Set())).toBeUndefined();
  });
  test("a real chat tap opens its conversation", () => {
    expect(planNativeTap({ kind: "chat", conv: "c1" }, new Set())).toEqual({
      route: "/chat?conv=c1",
    });
  });
});

describe("smarter review pushes", () => {
  test("a review-ci-failed tap opens its PR thread", () => {
    expect(planNavigation({ kind: "review-ci-failed", pr: "a/b#1" }, new Set())).toEqual({
      route: "/reviews/a%2Fb%231",
    });
    expect(planNavigation({ kind: "review-digest" }, new Set())).toEqual({ route: "/reviews" });
  });
});

describe("a push for an agent in a terminal", () => {
  test("opens that pane", () => {
    expect(planNavigation({ kind: "session-waiting", pane: "tab-1:p2" }, new Set())).toEqual({
      route: "/terminal/tab-1%3Ap2?tabId=tab-1",
    });
  });
});
