import { describe, expect, it } from "vitest";
import { parseCallFrame } from "./call.js";
import { authorizeHandoff, deviceKind, HANDOFF_PER_CALL_MAX } from "./call-handoff.js";

const base = {
  connected: true,
  owner: { origin: "desktop" },
  pending: false,
  started: 0,
  origin: "remote:p1",
  deviceConnected: true,
};
const id = "A".repeat(22);

describe("authorizeHandoff", () => {
  it("lets a connected, owner-unlocked bridge device take a connected call", () => {
    expect(authorizeHandoff(base)).toBeUndefined();
  });
  it("lets the desktop take a call a phone holds", () => {
    expect(
      authorizeHandoff({
        ...base,
        owner: { origin: "remote:p1" },
        origin: "desktop",
        deviceConnected: false,
      }),
    ).toBeUndefined();
  });
  it("refuses a bridge device that is not connected and unlocked (not this identity's device)", () => {
    expect(authorizeHandoff({ ...base, deviceConnected: false })).toBe("not-owner");
  });
  it("refuses a call that is not connected, has no holder, or is already held by the asker", () => {
    expect(authorizeHandoff({ ...base, connected: false })).toBe("bad-state");
    const { owner: _o, ...none } = base;
    expect(authorizeHandoff(none)).toBe("bad-state");
    expect(authorizeHandoff({ ...base, origin: "desktop" })).toBe("bad-state");
  });
  it("refuses while pending and past the per-call cap", () => {
    expect(authorizeHandoff({ ...base, pending: true })).toBe("busy");
    expect(authorizeHandoff({ ...base, started: HANDOFF_PER_CALL_MAX })).toBe("rate-limited");
  });
  it("names the device kind", () => {
    expect(deviceKind("desktop")).toBe("desktop");
    expect(deviceKind("remote:x")).toBe("phone");
  });
});

describe("the handoff frame", () => {
  it("parses exactly {t, call}", () => {
    expect(parseCallFrame(JSON.stringify({ t: "handoff", call: id }))).toEqual({
      t: "handoff",
      call: id,
    });
    expect(parseCallFrame(JSON.stringify({ t: "handoff", call: id, x: 1 }))).toBeUndefined();
    expect(parseCallFrame(JSON.stringify({ t: "handoff", call: "short" }))).toBeUndefined();
  });
});
