import { describe, expect, it } from "vitest";
import { callToAccept } from "./call-accept";

describe("callToAccept", () => {
  const ringing = [{ call: "c1" }, { call: "c2" }];
  it("accepts only the ringing call the notification named", () => {
    expect(callToAccept("c2", ringing, new Set())).toBe("c2");
  });
  it("does nothing for no param, an unknown or ended call, or one already handled", () => {
    expect(callToAccept(undefined, ringing, new Set())).toBeUndefined();
    expect(callToAccept("", ringing, new Set())).toBeUndefined();
    expect(callToAccept("zzz", ringing, new Set())).toBeUndefined();
    expect(callToAccept("c1", [], new Set())).toBeUndefined();
    expect(callToAccept("c1", ringing, new Set(["c1"]))).toBeUndefined();
  });
});
