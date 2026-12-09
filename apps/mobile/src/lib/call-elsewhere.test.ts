import { describe, expect, it } from "vitest";
import { pickElsewhere } from "./call-elsewhere";
import type { CallView } from "./call-store";

const v = (over: Partial<CallView> = {}): CallView => ({
  call: "C".repeat(22),
  kind: "video",
  direction: "out",
  self: "me",
  caller: "me",
  members: ["me", "gaber"],
  status: { me: "joined", gaber: "joined" },
  phase: "connected",
  owner: "O".repeat(22),
  device: "desktop",
  startedAt: 1,
  media: {},
  ...over,
});

describe("pickElsewhere", () => {
  it("shows a connected call my laptop holds, with the other members", () => {
    expect(pickElsewhere([v()])).toEqual({
      call: "C".repeat(22),
      members: ["gaber"],
      device: "desktop",
    });
  });
  it("shows nothing for a call this phone holds, a ringing or ended call, or an unclaimed one", () => {
    expect(pickElsewhere([v({ device: "phone" })])).toBeUndefined();
    expect(pickElsewhere([v({ phase: "ringing" })])).toBeUndefined();
    expect(pickElsewhere([v({ phase: "ended" })])).toBeUndefined();
    const { owner: _o, ...unclaimed } = v();
    expect(pickElsewhere([unclaimed])).toBeUndefined();
    expect(pickElsewhere([])).toBeUndefined();
  });
});
