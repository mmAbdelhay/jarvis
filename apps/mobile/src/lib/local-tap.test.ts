import { describe, expect, it } from "vitest";
import { acceptRoute, planLocalTap } from "./local-tap";

describe("planLocalTap", () => {
  it("a thread reply's note opens the thread", () => {
    const conv = "a".repeat(22);
    const root = "b".repeat(22);
    expect(planLocalTap({ local: true, kind: "chat", conv, thread: root })).toEqual({
      route: `/thread?conv=${conv}&root=${root}`,
    });
    expect(planLocalTap({ local: true, kind: "chat", conv, thread: "../x" })).toEqual({
      route: `/chat?conv=${conv}`,
    });
  });

  it("opens the conversation, the Inbox or the call screen from validated data only", () => {
    expect(planLocalTap({ local: true, kind: "chat", conv: "a".repeat(22) })).toEqual({
      route: `/chat?conv=${"a".repeat(22)}`,
    });
    expect(planLocalTap({ local: true, kind: "inbox" })).toEqual({ route: "/inbox" });
    expect(planLocalTap({ local: true, kind: "call" })).toEqual({ route: "/call" });
  });
  it("a bad conversation id falls back to home and is never put in a route", () => {
    expect(planLocalTap({ local: true, kind: "chat", conv: "../../settings" })).toEqual({
      route: "/",
    });
  });
  it("is not ours without the local flag, or for an unknown kind", () => {
    expect(planLocalTap({ kind: "chat", conv: "a".repeat(22) })).toBeUndefined();
    expect(planLocalTap({ local: true, kind: "other" })).toBeUndefined();
    expect(planLocalTap(null)).toBeUndefined();
    expect(planLocalTap("x")).toBeUndefined();
  });
  it("Accept goes to the call screen with the call id", () => {
    expect(acceptRoute("C".repeat(22))).toBe(`/call?accept=${"C".repeat(22)}`);
    expect(acceptRoute("bad id!")).toBe("/call");
  });
});
