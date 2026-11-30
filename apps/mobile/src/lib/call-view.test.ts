import { describe, expect, it } from "vitest";
import { confirmTarget, trackSeen } from "./call-view";

describe("trackSeen", () => {
  it("keeps first-seen times and drops gone ids", () => {
    const a = trackSeen({}, ["c1"], 100);
    expect(a).toEqual({ c1: 100 });
    expect(trackSeen(a, ["c1", "c2"], 200)).toEqual({ c1: 100, c2: 200 });
    expect(trackSeen(a, ["c2"], 300)).toEqual({ c2: 300 });
  });
});

describe("confirmTarget", () => {
  const contacts = [{ login: "alice", displayLogin: "Alice", name: "Alice Test" }];
  it("names only a contact, with a known kind", () => {
    expect(confirmTarget("ALICE", "video", contacts)).toEqual({ ...contacts[0], kind: "video" });
    expect(confirmTarget("mallory", "video", contacts)).toBeUndefined();
    expect(confirmTarget("alice", "screen", contacts)).toBeUndefined();
    expect(confirmTarget(["alice"], "audio", contacts)).toBeUndefined();
  });
});
