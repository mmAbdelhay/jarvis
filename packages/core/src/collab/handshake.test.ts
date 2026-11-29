import { describe, expect, it } from "vitest";
import { decideIncomingRequest } from "./handshake.js";

const base = { now: 1000, requesterLogin: "Gaber", ownLogin: "me" };
const fresh = { nonce: "n", exp: 2000 };

describe("decideIncomingRequest", () => {
  it("drops when blocked, even with a fine invite", () => {
    expect(decideIncomingRequest({ ...base, existing: "blocked", issued: fresh })).toBe("drop");
  });
  it("drops a request from ourselves (normalized)", () => {
    expect(decideIncomingRequest({ ...base, requesterLogin: "ME", issued: fresh })).toBe("drop");
  });
  it("blocked wins over self", () => {
    expect(
      decideIncomingRequest({
        ...base,
        requesterLogin: "me",
        existing: "active",
      }),
    ).toBe("drop");
  });
  it("auto-accepts an active re-send, even without an invite", () => {
    expect(decideIncomingRequest({ ...base, existing: "active" })).toBe("auto-accept");
  });
  it("auto-accepts pending-outgoing (mutual invite), even if consumed or expired", () => {
    expect(
      decideIncomingRequest({
        ...base,
        existing: "pending-outgoing",
        issued: { nonce: "n", exp: 1, consumedAt: 5 },
      }),
    ).toBe("auto-accept");
  });
  it("rejects replay when we never issued the invite", () => {
    expect(decideIncomingRequest({ ...base })).toBe("reject-replay");
  });
  it("rejects replay when the invite is consumed (before expiry)", () => {
    expect(decideIncomingRequest({ ...base, issued: { ...fresh, consumedAt: 900 } })).toBe(
      "reject-replay",
    );
  });
  it("consumed wins over expired", () => {
    expect(
      decideIncomingRequest({
        ...base,
        issued: { nonce: "n", exp: 1, consumedAt: 2 },
      }),
    ).toBe("reject-replay");
  });
  it("rejects expired at now === exp", () => {
    expect(decideIncomingRequest({ ...base, now: 2000, issued: fresh })).toBe("reject-expired");
  });
  it("cards a valid invite", () => {
    expect(decideIncomingRequest({ ...base, issued: fresh })).toBe("card");
  });
  it("cards a valid invite with a pending-incoming existing", () => {
    expect(
      decideIncomingRequest({
        ...base,
        existing: "pending-incoming",
        issued: fresh,
      }),
    ).toBe("card");
  });
});
