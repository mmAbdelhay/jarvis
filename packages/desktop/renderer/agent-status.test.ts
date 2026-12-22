import { describe, expect, it } from "vitest";
import { mostUrgent, statusOf } from "./agent-status.js";

describe("statusOf", () => {
  it("reads a question as waiting and a running turn as working", () => {
    expect(statusOf({ state: "question" })).toBe("waiting");
    expect(statusOf({ state: "busy" })).toBe("working");
  });

  it("reads an idle agent as done until its turn has been seen", () => {
    expect(statusOf({ state: "idle", unseen: true })).toBe("done");
    expect(statusOf({ state: "idle" })).toBe("idle");
  });

  it("reads a failed read as idle", () => {
    expect(statusOf({ state: "unknown" })).toBe("idle");
  });
});

describe("mostUrgent", () => {
  it("ranks waiting, then done, then working, then idle", () => {
    expect(mostUrgent(["idle", "working", "done", "waiting"])).toBe("waiting");
    expect(mostUrgent(["idle", "working", "done"])).toBe("done");
    expect(mostUrgent(["idle", "working"])).toBe("working");
    expect(mostUrgent(["idle"])).toBe("idle");
  });

  it("has no answer for nothing", () => {
    expect(mostUrgent([])).toBeUndefined();
  });
});
