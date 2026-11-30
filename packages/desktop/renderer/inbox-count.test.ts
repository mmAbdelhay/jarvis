import { describe, expect, it } from "vitest";
import { inboxCount } from "./inbox-count.js";

describe("inboxCount", () => {
  it("adds requests, pending work cards and coedit invitations", () => {
    expect(
      inboxCount({
        requests: [{}, {}],
        cards: [{ state: "pending" }, { state: "approved" }, { state: "pending" }],
        invitations: [{}],
      }),
    ).toBe(5);
  });
  it("is 0 for nothing", () => {
    expect(inboxCount({ requests: [], cards: [], invitations: [] })).toBe(0);
    expect(inboxCount({})).toBe(0);
  });
});
