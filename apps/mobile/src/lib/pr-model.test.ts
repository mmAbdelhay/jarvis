import { describe, expect, it } from "vitest";
import {
  parsePr,
  parseMessages,
  parseThreads,
  type PrInfo,
  type ThreadSummary,
} from "./chat-store";
import {
  fixRoomHeader,
  fixRoomLabel,
  hasPrThreads,
  offersFixed,
  pendingPushFor,
  pushResultLabel,
  pushResultOf,
  pushRetryable,
  pushWantsLabel,
  roomMarkerLabel,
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

  it("knows a thread marked done by hand, and its reopened marker and event", () => {
    const raw = { repo: "a/b", number: 1, mode: "tracking", status: "merged" };
    expect(parsePr({ ...raw, canReopen: true })?.canReopen).toBe(true);
    expect(parsePr({ ...raw, canReopen: "yes" })).not.toHaveProperty("canReopen");
    const events = [{ at: 1, kind: "reopened", by: "bob" }];
    expect(parsePr({ ...raw, events })?.events).toEqual(events);
    const [m] =
      parseMessages([
        {
          id: "m".padEnd(22, "x"),
          from: "bob",
          at: 1,
          text: "x",
          mine: false,
          prMarker: { kind: "reopened" },
        },
      ]) ?? [];
    expect(m?.prMarker).toBe("reopened");
    expect(prMarkerLabel("reopened", "en")).toBe("Reopened");
    expect(prEventLabel({ kind: "reopened", by: "bob" }, "en")).toBe("@bob reopened it");
  });

  it("offers Reopen only on a thread marked done by hand", () => {
    expect(prHeaderActions(pr({ status: "merged", canReopen: true }), "me").reopen).toBe(true);
    expect(prHeaderActions(pr({ status: "merged" }), "me").reopen).toBe(false);
    expect(prHeaderActions(pr(), "me").reopen).toBe(false);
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
      reopen: false,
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

const TEAM = "j-0123456789ab";
const PID = "P".repeat(22);
const room = {
  team: TEAM,
  state: "open" as const,
  confirmed: 3,
  total: 7,
  hosted: true,
  pendingPush: {
    id: PID,
    team: TEAM,
    agent: "bob-agent",
    branch: "fix/x",
    head: "abcdef1234",
    commits: 2,
    tasks: [3, 5],
    at: 1,
  },
};

describe("fix rooms", () => {
  it('room progress label "Room · 3/7 confirmed" in en and ar', () => {
    expect(fixRoomLabel(room, "en")).toBe("Room · 3/7 confirmed");
    expect(fixRoomLabel(room, "ar")).toBe("الغرفة · 3/7 مؤكدة");
    expect(fixRoomHeader(pr({ fixRoom: room }), "en")).toEqual({
      progress: "Room · 3/7 confirmed",
      team: TEAM,
    });
  });

  it("a PR I may not open a room for explains who may", () => {
    expect(fixRoomHeader(pr({ canOpenFixRoom: false }), "en")).toEqual({
      laptopNote: "Only the PR's author or whoever tracked it first can open a fix room",
    });
    expect(fixRoomHeader(pr({ canOpenFixRoom: false }), "ar").laptopNote).toContain("الـ PR");
  });

  it("open/join/connect show Open on your laptop", () => {
    // No room yet (open), an offer (join): the phone has neither button.
    expect(fixRoomHeader(pr(), "en")).toEqual({ laptopNote: "Open on your laptop" });
    expect(fixRoomHeader(pr({ fixRoom: { ...room, state: "offered" } }), "en")).toEqual({
      laptopNote: "Open on your laptop",
    });
    expect(fixRoomHeader(pr(), "ar").laptopNote).toBe("افتح على حاسوبك");
    // Done PRs and declined offers show nothing.
    expect(fixRoomHeader(pr({ status: "merged" }), "en")).toEqual({});
    expect(fixRoomHeader(pr({ fixRoom: { ...room, state: "declined" } }), "en")).toEqual({});
  });

  it("parses the room the laptop sends and drops a malformed one", () => {
    const wire = {
      repo: "acme/api",
      number: 1,
      mode: "tracking",
      fixRoom: { ...room, path: "/secret", token: "t" },
    };
    const parsed = parsePr(wire);
    expect(parsed?.fixRoom).toEqual(room);
    expect(JSON.stringify(parsed)).not.toContain("secret");
    expect(parsePr({ ...wire, fixRoom: { ...room, confirmed: 9 } })?.fixRoom).toBeUndefined();
    expect(parsePr({ ...wire, fixRoom: { ...room, team: "x" } })?.fixRoom).toBeUndefined();
  });

  it("the thread's push line follows the pending-id rule", () => {
    expect(pendingPushFor(PID, room)?.id).toBe(PID);
    expect(pendingPushFor("Q".repeat(22), room)).toBeUndefined();
    expect(pendingPushFor(undefined, room)).toBeUndefined();
    expect(pendingPushFor(PID, { ...room, pendingPush: undefined })).toBeUndefined();
  });

  it("Fixed · re-review shows on done while the PR is open", () => {
    expect(offersFixed({ kind: "done", quiet: false }, pr())).toBe(true);
    expect(offersFixed({ kind: "done", quiet: false }, pr({ status: "merged" }))).toBe(false);
    expect(offersFixed({ kind: "push", quiet: false }, pr())).toBe(false);
  });

  it("marker lines: routine ones muted, milestones toned", () => {
    expect(roomMarkerLabel({ kind: "task", quiet: true }, "#3 done")).toMatchObject({
      muted: true,
      tone: "muted",
    });
    expect(roomMarkerLabel({ kind: "push", quiet: false }, "⏳ x").tone).toBe("warn");
    expect(roomMarkerLabel({ kind: "done", quiet: false }, "ok").tone).toBe("good");
    expect(roomMarkerLabel({ kind: "open", quiet: false }, "a\n b").text).toBe("a b");
  });

  it("push wording and decide results mirror the desktop", () => {
    expect(pushWantsLabel(room.pendingPush, "en")).toBe(
      "bob-agent wants to push 2 commits to fix/x (fixes #3, #5)",
    );
    expect(pushWantsLabel({ ...room.pendingPush, tasks: [] }, "en")).toBe(
      "bob-agent wants to push 2 commits to fix/x",
    );
    expect(pushResultLabel("pushed", "en", "abcdef1234")).toBe("Pushed abcdef1 · re-check asked");
    expect(pushResultLabel("held", "en")).toBe("Not yet: nothing was pushed");
    for (const e of ["unknown", "expired", "moved", "rejected", "failed", "closed"] as const) {
      expect(pushResultLabel(e, "en")).not.toBe("");
      expect(pushResultLabel(e, "ar")).not.toBe(pushResultLabel(e, "en"));
    }
    expect(pushResultOf({ ok: true }, true)).toBe("pushed");
    expect(pushResultOf({ ok: true }, false)).toBe("held");
    expect(pushResultOf({ error: "moved", reason: "x" }, true)).toBe("moved");
    expect(pushResultOf(undefined, true)).toBe("failed");
    expect(pushRetryable("rejected")).toBe(true);
    expect(pushRetryable("moved")).toBe(false);
  });
});
