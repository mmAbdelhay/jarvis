import { describe, expect, it } from "vitest";
import {
  parsePr,
  parseMessages,
  parseThreads,
  type PrInfo,
  type ThreadSummary,
} from "./chat-store";
import {
  hasPrThreads,
  prEventLabel,
  prHeaderActions,
  prMarkerLabel,
  prRoundLabel,
  prStatusLabel,
  prThreadMatches,
  prTone,
  prTurnLabel,
  showsTurn,
} from "./pr-model";

const pr = (over: Partial<PrInfo> = {}): PrInfo => ({
  repo: "acme/api",
  number: 412,
  url: "https://github.com/acme/api/pull/412",
  mode: "tracking",
  status: "re-review",
  turn: "me",
  round: 2,
  ...over,
});
const thread = (id: string, p?: PrInfo): ThreadSummary => ({
  conv: "c".padEnd(22, "x"),
  root: id.padEnd(22, "x"),
  from: "bob",
  at: 1,
  text: "t",
  mine: false,
  replies: 1,
  unread: 0,
  lastReplyAt: 1,
  repliers: [],
  ...(p === undefined ? {} : { pr: p }),
});

describe("parsePr", () => {
  it("reads what the laptop sends and rebuilds the url itself", () => {
    expect(
      parsePr({
        repo: "acme/api",
        number: 412,
        url: "https://evil.example/x",
        mode: "tracking",
        status: "approved",
        turn: "none",
        round: 3,
        title: "Fix",
        author: "gaber",
        github: "ok",
        checkedAt: 5,
        events: [
          { at: 1, kind: "asked", by: "gaber" },
          { at: 2, kind: "bogus" },
        ],
      }),
    ).toEqual({
      repo: "acme/api",
      number: 412,
      url: "https://github.com/acme/api/pull/412",
      mode: "tracking",
      status: "approved",
      turn: "none",
      round: 3,
      title: "Fix",
      author: "gaber",
      github: "ok",
      checkedAt: 5,
      events: [{ at: 1, kind: "asked", by: "gaber" }],
    });
  });

  it("refuses anything malformed", () => {
    for (const bad of [
      null,
      "x",
      { repo: "--x/y", number: 1, mode: "tracking" },
      { repo: "a/b/c", number: 1, mode: "tracking" },
      { repo: "a/b", number: 0, mode: "tracking" },
      { repo: "a/b", number: 1, mode: "weird" },
    ]) {
      expect(parsePr(bad)).toBeUndefined();
    }
  });

  it("drops unknown status, turn and github values", () => {
    expect(
      parsePr({ repo: "a/b", number: 1, mode: "offered", status: "x", turn: "y", github: "z" }),
    ).toEqual({ repo: "a/b", number: 1, url: "https://github.com/a/b/pull/1", mode: "offered" });
  });

  it("rides on messages and threads, and a marker is one of the known kinds", () => {
    const id = "m".padEnd(22, "x");
    const [m] =
      parseMessages([
        {
          id,
          from: "bob",
          at: 1,
          text: "x",
          mine: false,
          pr: { repo: "a/b", number: 1, mode: "none" },
          prMarker: { kind: "fixed" },
        },
      ]) ?? [];
    expect(m?.pr?.mode).toBe("none");
    expect(m?.prMarker).toBe("fixed");
    const [bad] =
      parseMessages([
        { id, from: "bob", at: 1, text: "x", mine: false, prMarker: { kind: "x" } },
      ]) ?? [];
    expect(bad?.prMarker).toBeUndefined();
    const [th] =
      parseThreads([
        {
          conv: id,
          root: id,
          from: "bob",
          at: 1,
          text: "t",
          replies: 1,
          unread: 0,
          lastReplyAt: 1,
          pr: { repo: "a/b", number: 1, mode: "tracking", status: "merged", turn: "none" },
        },
      ]) ?? [];
    expect(th?.pr?.status).toBe("merged");
  });
});

describe("labels", () => {
  it("says the status, the turn and the round in both languages", () => {
    expect(prStatusLabel("changes-requested", "en")).toBe("Changes requested");
    expect(prStatusLabel("changes-requested", "ar")).not.toBe("Changes requested");
    expect(prTurnLabel(pr(), "en")).toBe("Your turn · re-review");
    expect(prTurnLabel(pr({ status: "waiting-review" }), "en")).toBe("Your turn · review");
    expect(prTurnLabel(pr({ status: "draft" }), "en")).toBe("Your turn");
    expect(prTurnLabel(pr({ turn: "them" }), "en")).toBe("Waiting on them");
    expect(prTurnLabel(pr({ turn: "none", status: "merged" }), "en")).toBe("Done");
    expect(prRoundLabel(pr(), "en")).toBe("Round 2");
    expect(prMarkerLabel("changes-requested", "en")).toBe("Requested changes");
    expect(prEventLabel({ kind: "asked", by: "gaber" }, "en")).toBe("@gaber asked for review");
  });

  it("picks a tone per status", () => {
    expect(prTone("changes-requested")).toBe("bad");
    expect(prTone("approved")).toBe("good");
    expect(prTone("merged")).toBe("violet");
    expect(prTone("closed")).toBe("muted");
    expect(prTone("re-review")).toBe("warn");
    expect(prTone(undefined)).toBe("warn");
  });

  it("shows the turn while someone has it, or when done", () => {
    expect(showsTurn(pr())).toBe(true);
    expect(showsTurn(pr({ turn: "none", status: "approved" }))).toBe(false);
    expect(showsTurn(pr({ turn: "none", status: "merged" }))).toBe(true);
  });
});

describe("Threads filters", () => {
  const list = [
    thread("a", pr({ turn: "me" })),
    thread("b", pr({ turn: "them", status: "changes-requested" })),
    thread("c", pr({ turn: "none", status: "merged" })),
    thread("d", pr({ mode: "offered" })),
    thread("e"),
  ];
  it("keeps the PR chip hidden until a thread tracks one", () => {
    expect(hasPrThreads([thread("e")])).toBe(false);
    expect(hasPrThreads([thread("d", pr({ mode: "offered" }))])).toBe(false);
    expect(hasPrThreads(list)).toBe(true);
  });
  it("narrows by whose turn, leaving done ones out of On me / On them", () => {
    const ids = (f: "pr" | "me" | "them") =>
      list.filter((x) => prThreadMatches(x, f)).map((x) => x.root[0]);
    expect(ids("pr")).toEqual(["a", "b", "c"]);
    expect(ids("me")).toEqual(["a"]);
    expect(ids("them")).toEqual(["b"]);
  });
});

describe("header actions", () => {
  it("offers all three to anyone while open, with the likely one primary", () => {
    expect(prHeaderActions(pr({ author: "gaber" }), "me")).toEqual({
      approve: true,
      changes: true,
      fixed: true,
      mark: true,
      primary: "approve",
    });
    expect(prHeaderActions(pr({ author: "me" }), "Me")).toMatchObject({
      approve: true,
      fixed: true,
      primary: "fixed",
    });
    expect(prHeaderActions(pr({ status: "merged", turn: "none" }), "me")).toMatchObject({
      approve: false,
      changes: false,
      fixed: false,
      mark: false,
    });
    expect(prHeaderActions(pr({ mode: "offered" }), "me").mark).toBe(false);
  });
});
