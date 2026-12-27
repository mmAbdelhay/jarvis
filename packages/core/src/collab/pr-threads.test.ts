import { describe, expect, it } from "vitest";
import {
  derivePr,
  type PrGhSnapshot,
  type PrManualState,
  parsePrMarker,
  prLinkOf,
  prPollDelay,
  prStateLine,
  prTrackLine,
  stripPrMarker,
  validPrRef,
} from "./pr-threads.js";

const URL = "https://github.com/acme/api/pull/412";

describe("PR marker lines", () => {
  it("round-trips a track announcement", () => {
    const text = prTrackLine({ repo: "acme/api", number: 412 });
    expect(text.split("\n")[0]).toContain("acme/api#412");
    expect(parsePrMarker(text)).toEqual({
      kind: "track",
      ref: { repo: "acme/api", number: 412 },
    });
  });

  it("round-trips every manual state", () => {
    for (const state of [
      "changes-requested",
      "approved",
      "fixed",
      "merged",
      "closed",
      "reopened",
    ] as const) {
      expect(parsePrMarker(prStateLine(state))).toEqual({ kind: "state", state });
    }
  });

  it("reads old-peer text: the first line is readable and the marker is the last line", () => {
    expect(prStateLine("approved").split("\n")).toHaveLength(2);
    expect(prStateLine("approved").endsWith("jarvis-pr-state:approved")).toBe(true);
  });

  it("refuses anything that is not exactly label + marker", () => {
    expect(parsePrMarker("jarvis-pr-state:approved")).toBeUndefined();
    expect(parsePrMarker("hello\njarvis-pr-state:nope")).toBeUndefined();
    expect(parsePrMarker("a\nb\njarvis-pr-state:approved")).toBeUndefined();
    expect(parsePrMarker("x\njarvis-pr:../../etc#1")).toBeUndefined();
    expect(parsePrMarker("x\njarvis-pr:acme/api#0")).toBeUndefined();
    expect(parsePrMarker("x\njarvis-pr:acme/api#99999999999")).toBeUndefined();
    expect(parsePrMarker("hello there")).toBeUndefined();
    expect(parsePrMarker(`${"x".repeat(300)}\njarvis-pr-state:approved`)).toBeUndefined();
  });

  it("strips a marker down to its readable line", () => {
    expect(stripPrMarker(prStateLine("fixed"))).toBe(prStateLine("fixed").split("\n")[0]);
    expect(stripPrMarker("plain text")).toBe("plain text");
  });

  it("validates owner/repo#n", () => {
    expect(validPrRef({ repo: "acme/api", number: 1 })).toBe(true);
    expect(validPrRef({ repo: "acme/api/x", number: 1 })).toBe(false);
    expect(validPrRef({ repo: "acme/api", number: 1.5 })).toBe(false);
    expect(validPrRef({ repo: "-bad", number: 1 })).toBe(false);
  });
});

describe("prLinkOf", () => {
  it("takes a message whose main content is a PR link", () => {
    expect(prLinkOf(URL)).toEqual({ repo: "acme/api", number: 412 });
    expect(prLinkOf(`please review ${URL}`)).toEqual({ repo: "acme/api", number: 412 });
    expect(prLinkOf(`${URL}/files`)).toEqual({ repo: "acme/api", number: 412 });
  });
  it("ignores a link buried in a long message, and other text", () => {
    expect(prLinkOf(`${"word ".repeat(60)} ${URL}`)).toBeUndefined();
    expect(prLinkOf("no link here")).toBeUndefined();
    expect(prLinkOf("https://github.com/acme/api/issues/3")).toBeUndefined();
  });
  it("ignores a PR marker message", () => {
    expect(prLinkOf(prTrackLine({ repo: "acme/api", number: 1 }))).toBeUndefined();
  });
});

const gh = (over: Partial<PrGhSnapshot> = {}): PrGhSnapshot => ({
  state: "OPEN",
  isDraft: false,
  title: "Fix sync",
  author: "gaber",
  reviews: [],
  reviewRequests: [],
  commits: [{ at: 100 }],
  ...over,
});
const base = { rootFrom: "gaber", rootAt: 1000 };

describe("derivePr (manual markers)", () => {
  it("starts as waiting for review, round 1", () => {
    const d = derivePr({ self: "me", ...base, markers: [] });
    expect(d).toMatchObject({ status: "waiting-review", round: 1, turn: "me" });
    expect(derivePr({ self: "gaber", ...base, markers: [] }).turn).toBe("them");
  });

  it("walks the review cycle and counts rounds", () => {
    const markers = [
      { from: "me", at: 2000, state: "changes-requested" as const },
      { from: "gaber", at: 3000, state: "fixed" as const },
    ];
    const asReviewer = derivePr({ self: "me", ...base, markers: markers.slice(0, 1) });
    expect(asReviewer).toMatchObject({ status: "changes-requested", turn: "them", round: 1 });
    const asAuthor = derivePr({ self: "gaber", ...base, markers: markers.slice(0, 1) });
    expect(asAuthor).toMatchObject({ status: "changes-requested", turn: "me" });
    const fixed = derivePr({ self: "me", ...base, markers });
    expect(fixed).toMatchObject({ status: "re-review", turn: "me", round: 2 });
    expect(derivePr({ self: "gaber", ...base, markers }).turn).toBe("them");
  });

  it("orders markers by time, not arrival", () => {
    const d = derivePr({
      self: "me",
      ...base,
      markers: [
        { from: "gaber", at: 3000, state: "fixed" },
        { from: "me", at: 2000, state: "changes-requested" },
      ],
    });
    expect(d.status).toBe("re-review");
  });

  it("approved, merged and closed", () => {
    const m = (state: "approved" | "merged" | "closed") => [{ from: "me", at: 2000, state }];
    expect(derivePr({ self: "me", ...base, markers: m("approved") })).toMatchObject({
      status: "approved",
      turn: "none",
    });
    expect(derivePr({ self: "gaber", ...base, markers: m("approved") }).turn).toBe("me");
    expect(derivePr({ self: "me", ...base, markers: m("merged") })).toMatchObject({
      status: "merged",
      turn: "none",
    });
    expect(derivePr({ self: "gaber", ...base, markers: m("closed") })).toMatchObject({
      status: "closed",
      turn: "none",
    });
  });

  it("lists the events in order", () => {
    const d = derivePr({
      self: "me",
      ...base,
      markers: [{ from: "me", at: 2000, state: "changes-requested" }],
    });
    expect(d.events.map((e) => e.kind)).toEqual(["asked", "changes-requested"]);
    expect(d.events[0]).toMatchObject({ by: "gaber", at: 1000 });
  });
});

describe("derivePr (GitHub)", () => {
  it("uses the PR author from GitHub for the turn", () => {
    // The link was posted by someone who is not the author.
    const d = derivePr({ self: "me", rootFrom: "omar", rootAt: 1, markers: [], gh: gh() });
    expect(d.author).toBe("gaber");
    expect(
      derivePr({ self: "gaber", rootFrom: "omar", rootAt: 1, markers: [], gh: gh() }).turn,
    ).toBe("them");
  });

  it("reads changes requested, then fixes pushed as re-review with a new round", () => {
    const review = { author: "me", state: "CHANGES_REQUESTED" as const, at: 2000, comments: 2 };
    const cr = derivePr({ self: "me", ...base, markers: [], gh: gh({ reviews: [review] }) });
    expect(cr).toMatchObject({ status: "changes-requested", turn: "them", round: 1 });
    const re = derivePr({
      self: "me",
      ...base,
      markers: [],
      gh: gh({ reviews: [review], commits: [{ at: 100 }, { at: 3000 }] }),
    });
    expect(re).toMatchObject({ status: "re-review", turn: "me", round: 2 });
    expect(re.events.map((e) => e.kind)).toEqual(["asked", "changes-requested", "pushed"]);
    expect(re.events[1]).toMatchObject({ comments: 2 });
  });

  it("approved, draft, merged, closed", () => {
    expect(
      derivePr({
        self: "me",
        ...base,
        markers: [],
        gh: gh({ reviews: [{ author: "me", state: "APPROVED", at: 2000 }] }),
      }).status,
    ).toBe("approved");
    expect(derivePr({ self: "me", ...base, markers: [], gh: gh({ isDraft: true }) })).toMatchObject(
      {
        status: "draft",
        turn: "none",
      },
    );
    expect(
      derivePr({ self: "me", ...base, markers: [], gh: gh({ state: "MERGED", mergedAt: 9000 }) }),
    ).toMatchObject({ status: "merged", turn: "none" });
    expect(derivePr({ self: "me", ...base, markers: [], gh: gh({ state: "CLOSED" }) }).status).toBe(
      "closed",
    );
  });

  it("GitHub wins when newer, a marker wins when newer", () => {
    const review = { author: "me", state: "CHANGES_REQUESTED" as const, at: 2000 };
    const newerMarker = derivePr({
      self: "me",
      ...base,
      markers: [{ from: "gaber", at: 5000, state: "fixed" }],
      gh: gh({ reviews: [review] }),
    });
    expect(newerMarker.status).toBe("re-review");
    const newerGh = derivePr({
      self: "me",
      ...base,
      markers: [{ from: "gaber", at: 1500, state: "fixed" }],
      gh: gh({ reviews: [review] }),
    });
    expect(newerGh.status).toBe("changes-requested");
  });

  it("a merge on GitHub beats any marker", () => {
    const d = derivePr({
      self: "me",
      ...base,
      markers: [{ from: "gaber", at: 99999, state: "fixed" }],
      gh: gh({ state: "MERGED", mergedAt: 5 }),
    });
    expect(d.status).toBe("merged");
  });

  it("does not double an event a marker already records", () => {
    const d = derivePr({
      self: "me",
      ...base,
      markers: [{ from: "me", at: 2000, state: "changes-requested" }],
      gh: gh({ reviews: [{ author: "me", state: "CHANGES_REQUESTED", at: 2100 }] }),
    });
    expect(d.events.filter((e) => e.kind === "changes-requested")).toHaveLength(1);
  });
});

describe("prPollDelay", () => {
  it("polls every 2 minutes while active, 10 when idle", () => {
    expect(prPollDelay({ active: true, failures: 0 })).toBe(120_000);
    expect(prPollDelay({ active: false, failures: 0 })).toBe(600_000);
  });
  it("backs off on failures, capped", () => {
    expect(prPollDelay({ active: true, failures: 1 })).toBe(240_000);
    expect(prPollDelay({ active: true, failures: 3 })).toBe(960_000);
    expect(prPollDelay({ active: false, failures: 20 })).toBe(60 * 60_000);
  });
});

describe("derivePr (review fixes)", () => {
  const m = (state: PrManualState, at: number) => ({ from: "bob", at, state });
  const approvedAt = (at: number) => ({ author: "bob", state: "APPROVED" as const, at });
  const status = (markers: ReturnType<typeof m>[], g?: PrGhSnapshot) =>
    derivePr({ ...base, self: "me", markers, ...(g === undefined ? {} : { gh: g }) }).status;

  // The tracked PR targets master; its dev and uat copies were merged and the thread marked.
  it("a manual merged or closed mark stands while GitHub still says the PR is open", () => {
    const open = gh({ reviews: [approvedAt(1500)] });
    expect(status([m("merged", 2000)], open)).toBe("merged");
    expect(status([m("closed", 2000)], open)).toBe("closed");
    expect(status([m("merged", 2000)], gh())).toBe("merged");
  });

  it("a manual merged mark stands on a draft PR", () => {
    expect(status([m("merged", 2000)], gh({ isDraft: true }))).toBe("merged");
    expect(status([m("approved", 2000)], gh({ isDraft: true }))).toBe("draft");
  });

  it("a commit or a review newer than the mark takes the thread back to its real state", () => {
    const marks = [m("merged", 2000)];
    expect(
      status(marks, gh({ reviews: [approvedAt(1500)], commits: [{ at: 100 }, { at: 3000 }] })),
    ).toBe("approved");
    expect(
      status(marks, gh({ reviews: [{ author: "bob", state: "CHANGES_REQUESTED", at: 3000 }] })),
    ).toBe("changes-requested");
    // What was posted here before the mark counts again.
    expect(status([m("fixed", 1500), ...marks], gh({ commits: [{ at: 3000 }] }))).toBe("re-review");
  });

  it("a comment after the mark does not undo it", () => {
    const g = gh({ reviews: [approvedAt(1500), { author: "bot", state: "COMMENTED", at: 3000 }] });
    expect(status([m("merged", 2000)], g)).toBe("merged");
  });

  it("reopened undoes a merged or closed mark and shows the state from before it", () => {
    expect(status([m("approved", 1500), m("merged", 2000), m("reopened", 3000)])).toBe("approved");
    expect(status([m("closed", 2000), m("reopened", 3000)])).toBe("waiting-review");
    expect(
      status([m("merged", 2000), m("reopened", 3000)], gh({ reviews: [approvedAt(1500)] })),
    ).toBe("approved");
    // Marked again after that: merged again.
    expect(status([m("merged", 2000), m("reopened", 3000), m("merged", 4000)])).toBe("merged");
  });

  it("reopened changes nothing on a PR GitHub says is merged, or on an open thread", () => {
    expect(status([m("reopened", 9000)], gh({ state: "MERGED", mergedAt: 5000 }))).toBe("merged");
    expect(status([m("changes-requested", 2000), m("reopened", 3000)])).toBe("changes-requested");
  });

  it("lists who reopened it", () => {
    const d = derivePr({ ...base, self: "me", markers: [m("merged", 2000), m("reopened", 3000)] });
    expect(d.events.at(-1)).toEqual({ at: 3000, kind: "reopened", by: "bob" });
  });

  it("a member who was not asked has no turn; a requested one has", () => {
    const g = gh({ reviewRequests: ["alice"] });
    expect(derivePr({ ...base, self: "me", markers: [], gh: g }).turn).toBe("none");
    expect(derivePr({ ...base, self: "alice", markers: [], gh: g }).turn).toBe("me");
    expect(derivePr({ ...base, self: "gaber", markers: [], gh: g }).turn).toBe("them");
  });

  it("a reviewer who reviewed before the last push is up again; without gh everyone is", () => {
    const g = gh({
      reviews: [{ author: "me", state: "CHANGES_REQUESTED", at: 500 }],
      commits: [{ at: 100 }, { at: 800 }],
    });
    expect(derivePr({ ...base, self: "me", markers: [], gh: g }).turn).toBe("me");
    expect(derivePr({ ...base, self: "me", markers: [] }).turn).toBe("me");
  });

  it("two fixed markers in a row are one round", () => {
    const d = derivePr({
      ...base,
      self: "me",
      markers: [m("changes-requested", 2000), m("fixed", 3000), m("fixed", 4000)],
    });
    expect(d.round).toBe(2);
  });

  it("rounds from markers and from pushes add up", () => {
    const d = derivePr({
      ...base,
      self: "me",
      markers: [m("changes-requested", 2000), m("fixed", 3000)],
      gh: gh({
        reviews: [{ author: "x", state: "CHANGES_REQUESTED", at: 4000 }],
        commits: [{ at: 100 }, { at: 5000 }],
      }),
    });
    expect(d.round).toBe(3);
  });

  it("rejects a marker whose readable line says something else", () => {
    expect(parsePrMarker("● Approved\njarvis-pr-state:changes-requested")).toBeUndefined();
    expect(parsePrMarker("hello\njarvis-pr:acme/api#412")).toBeUndefined();
    expect(parsePrMarker(prStateLine("approved"))).toBeDefined();
  });
});

describe("derivePr (reviewer through markers, R1)", () => {
  const mk = (state: "changes-requested" | "fixed", from: string, at: number) => ({
    from,
    at,
    state,
  });
  const noReviewer = gh();

  it("a link shared in chat with no reviewer on GitHub is the reviewer's turn, and again after fixed", () => {
    expect(derivePr({ ...base, self: "me", markers: [], gh: noReviewer }).turn).toBe("me");
    const d = derivePr({
      ...base,
      self: "me",
      markers: [mk("changes-requested", "me", 2000), mk("fixed", "gaber", 3000)],
      gh: noReviewer,
    });
    expect(d.status).toBe("re-review");
    expect(d.turn).toBe("me");
  });

  it("a comment-only GitHub review does not make anyone the reviewer: still no reviewer set", () => {
    const commented = gh({ reviews: [{ author: "x", state: "COMMENTED", at: 500 }] });
    expect(derivePr({ ...base, self: "me", markers: [], gh: commented }).turn).toBe("me");
  });

  it("my own review marker counts as being asked even when others were requested", () => {
    const g = gh({ reviewRequests: ["alice"] });
    const d = derivePr({
      ...base,
      self: "me",
      markers: [mk("changes-requested", "me", 2000), mk("fixed", "gaber", 3000)],
      gh: g,
    });
    expect(d.turn).toBe("me");
  });

  it("in a 1:1 chat the other member reviews", () => {
    const g = gh({ reviewRequests: ["alice"] });
    expect(derivePr({ ...base, self: "me", markers: [], gh: g, direct: true }).turn).toBe("me");
    expect(derivePr({ ...base, self: "me", markers: [], gh: g }).turn).toBe("none");
  });
});
