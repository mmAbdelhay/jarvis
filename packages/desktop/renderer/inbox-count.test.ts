import { describe, expect, it } from "vitest";
import { inboxCount, nextInvitationExpiry } from "./inbox-count.js";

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
  it("ignores coedit invitations that have expired", () => {
    const invitations = [{ expiresAt: 1000 }, { expiresAt: 2000 }, { expiresAt: 3000 }];
    expect(inboxCount({ invitations }, 2000)).toBe(1);
    expect(inboxCount({ invitations }, 500)).toBe(3);
  });
  it("does not count missed calls or finished cards", () => {
    expect(inboxCount({ cards: [{ state: "failed" }, { state: "waiting-reply" }] })).toBe(0);
  });
  it("counts a reply ready to review like a pending card", () => {
    expect(inboxCount({ cards: [{ state: "reply-ready" }, { state: "pending" }] })).toBe(2);
  });
  it("does not count a pending edit that reaches into .git (refused), like the phone", () => {
    const cards = [
      { state: "pending", kind: "edit", paths: ["src/a.ts", ".GIT./config"] },
      { state: "pending", kind: "edit", paths: ["src/a.ts"] },
      { state: "pending", kind: "agent-msg" },
    ];
    expect(inboxCount({ cards })).toBe(2);
  });
  it("names the next invitation to lapse", () => {
    expect(
      nextInvitationExpiry([{ expiresAt: 900 }, { expiresAt: 3000 }, { expiresAt: 2000 }], 1000),
    ).toBe(2000);
    expect(nextInvitationExpiry([{ expiresAt: 5 }], 1000)).toBeUndefined();
  });
});
