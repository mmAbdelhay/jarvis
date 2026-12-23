import { afterEach, describe, expect, it, vi } from "vitest";
import { hideMarkerLines } from "./chat-ops.js";
import {
  formatRoomMarker,
  isRoomMarkerText,
  parseRoomMarker,
  ROOM_MARKER_CAPS,
  ROOM_MARKER_NOTIFY,
  ROOM_MARKER_TRUST,
  type RoomMarker,
} from "./room-threads.js";
import { toBase64Url } from "./task-threads.js";

const TEAM = "j-0123456789ab";
const ROOM = "0123456789abcdef0123456789abcdef";
const ID = "AAAAAAAAAAAAAAAAAAAAAA";

const SAMPLES: RoomMarker[] = [
  {
    kind: "open",
    team: TEAM,
    room: ROOM,
    host: "me",
    pr: "acme/api#412",
    members: ["me", "gaber"],
    title: "Fix",
  },
  { kind: "members", team: TEAM, members: ["me", "gaber", "x"], added: ["x"], removed: ["old"] },
  {
    kind: "filed",
    team: TEAM,
    by: "gaber-agent",
    tasks: [1, 2, 3, 4, 5, 6, 7],
    confirmed: 0,
    total: 7,
  },
  {
    kind: "task",
    team: TEAM,
    changes: [
      { n: 3, to: "claimed", by: "me-agent" },
      { n: 5, to: "done", by: "me-agent" },
      { n: 6, to: "reopened", by: "me" },
    ],
    confirmed: 1,
    total: 7,
  },
  {
    kind: "push",
    team: TEAM,
    id: ID,
    agent: "me-agent",
    branch: "fix/login-bug",
    commits: 3,
    tasks: [3, 5, 6],
  },
  { kind: "push-held", team: TEAM, id: ID },
  { kind: "pushed", team: TEAM, id: ID, sha: "abc1234def", tasks: [3, 5, 6] },
  { kind: "human", team: TEAM, task: 4, by: "me-agent", reason: "needs a design call" },
  { kind: "done", team: TEAM, confirmed: 7, total: 7 },
  { kind: "closed", team: TEAM, reason: "merged" },
];

const KINDS = SAMPLES.map((m) => m.kind);

/** A marker text built by hand, to craft bad payloads. */
const raw = (kind: string, payload: unknown, readable = "x"): string =>
  `${readable}\njarvis-room-${kind}:${toBase64Url(JSON.stringify(payload))}`;

afterEach(() => vi.restoreAllMocks());

describe("fix-room markers", () => {
  it("round-trips every kind, in en and in ar", () => {
    for (const lang of ["en", "ar"] as const) {
      for (const m of SAMPLES) {
        const text = formatRoomMarker(m, lang);
        expect(parseRoomMarker(text)).toEqual(m);
        expect(isRoomMarkerText(text)).toBe(true);
      }
    }
  });

  it("writes the readable lines of the spec in en", () => {
    const first = (m: RoomMarker): string => formatRoomMarker(m, "en").split("\n")[0] as string;
    const [open, , filed, task, push, , pushed, human, done, closed] = SAMPLES as RoomMarker[];
    expect(first(open as RoomMarker)).toBe("🛠 Fix room opened: Fix · acme/api#412 (host @me)");
    expect(first(filed as RoomMarker)).toBe("📝 gaber-agent filed 7 findings");
    expect(first(task as RoomMarker)).toBe("#3 claimed · #5 done · #6 reopened");
    expect(first(push as RoomMarker)).toBe(
      "⏳ me-agent wants to push 3 commits to fix/login-bug (#3, #5, #6)",
    );
    expect(first(pushed as RoomMarker)).toBe("✔ Pushed abc1234 · re-check #3, #5, #6");
    expect(first(human as RoomMarker)).toBe("✋ #4 needs a human: needs a design call");
    expect(first(done as RoomMarker)).toBe("✅ All 7 findings confirmed · ready for re-review");
    expect(first(closed as RoomMarker)).toBe("🔒 Fix room closed (merged)");
  });

  it("names the PR once when the room's title already carries it", () => {
    const m: RoomMarker = {
      kind: "open",
      team: TEAM,
      room: "a".repeat(32),
      host: "you",
      pr: "you/fixroom-sim#7",
      members: ["gaber"],
      title: "Fix · you/fixroom-sim#7",
    };
    const first = (lang: "en" | "ar"): string => formatRoomMarker(m, lang).split("\n")[0] as string;
    expect(first("en")).toBe("🛠 Fix room opened: Fix · you/fixroom-sim#7 (host @you)");
    expect(first("ar")).toBe("🛠 فُتحت غرفة إصلاح: Fix · you/fixroom-sim#7 (المضيف @you)");
    expect(parseRoomMarker(formatRoomMarker(m, "en"))).toEqual(m);
  });

  it("only a whole PR ref in the title hides the ref (not #71 for #7)", () => {
    const m: RoomMarker = {
      kind: "open",
      team: TEAM,
      room: "a".repeat(32),
      host: "you",
      pr: "acme/api#7",
      members: ["gaber"],
      title: "Fix · acme/api#71",
    };
    expect(formatRoomMarker(m, "en").split("\n")[0]).toBe(
      "🛠 Fix room opened: Fix · acme/api#71 · acme/api#7 (host @you)",
    );
  });

  it("names push-held's marker line without a readable-only match", () => {
    const text = formatRoomMarker({ kind: "push-held", team: TEAM, id: ID }, "en");
    expect(text.split("\n")[1]).toMatch(/^jarvis-room-push-held:/);
  });

  it("shows at most 6 task numbers, then +n, and keeps the whole list in the payload", () => {
    const tasks = Array.from({ length: 10 }, (_, i) => i + 1);
    const m: RoomMarker = { kind: "pushed", team: TEAM, id: ID, sha: "abc1234", tasks };
    const text = formatRoomMarker(m, "en");
    expect(text.split("\n")[0]).toBe("✔ Pushed abc1234 · re-check #1, #2, #3, #4, #5, #6 +4");
    expect(parseRoomMarker(text)).toEqual(m);
  });

  it("rejects a payload over 4000 bytes before decoding", () => {
    const spy = vi.spyOn(JSON, "parse");
    const text = `x\njarvis-room-closed:${"A".repeat(ROOM_MARKER_CAPS.payloadBytes + 1)}`;
    expect(parseRoomMarker(text)).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects a readable line that does not match the payload", () => {
    const text = formatRoomMarker(SAMPLES[0] as RoomMarker, "en").replace("#412", "#413");
    expect(parseRoomMarker(text)).toBeUndefined();
    expect(parseRoomMarker(`${text.split("\n")[0]}\n${"x"}`)).toBeUndefined();
  });

  it("rejects a bad team, room, sha, login, push id or PR", () => {
    const open = SAMPLES[0] as Extract<RoomMarker, { kind: "open" }>;
    const { kind: _k, ...p } = open;
    const bad = (kind: string, payload: object): RoomMarker | undefined =>
      parseRoomMarker(raw(kind, payload));
    expect(bad("open", { ...p, team: "j-xyz" })).toBeUndefined();
    expect(bad("open", { ...p, room: "nothex" })).toBeUndefined();
    expect(bad("open", { ...p, host: "-bad-" })).toBeUndefined();
    expect(bad("open", { ...p, members: ["ok", "no spaces"] })).toBeUndefined();
    expect(bad("open", { ...p, pr: "../x#1" })).toBeUndefined();
    expect(bad("pushed", { team: TEAM, id: ID, sha: "xyz", tasks: [] })).toBeUndefined();
    expect(bad("push-held", { team: TEAM, id: "short" })).toBeUndefined();
    // Even with a matching readable line, a bad field is refused.
    const badSha = { team: TEAM, id: ID, sha: "ABCDEFG", tasks: [] };
    expect(parseRoomMarker(raw("pushed", badSha, "✔ Pushed ABCDEFG · re-check "))).toBeUndefined();
  });

  it("lowercases logins and validates agent names as member names", () => {
    const m = { team: TEAM, members: ["Me"], added: ["Me"], removed: [] };
    const out = parseRoomMarker(
      raw(
        "members",
        m,
        formatRoomMarker({ ...m, kind: "members", members: ["me"], added: ["me"] }, "en").split(
          "\n",
        )[0],
      ),
    );
    expect(out).toMatchObject({ members: ["me"], added: ["me"] });
    const f = { team: TEAM, by: "Gaber", tasks: [1], confirmed: 0, total: 1 };
    expect(parseRoomMarker(raw("filed", f, "📝 Gaber filed 1 finding"))).toBeUndefined();
    const ok = { ...f, by: "gaber.agent_1".replace("_", "-") };
    expect(parseRoomMarker(raw("filed", ok, "📝 gaber.agent-1 filed 1 finding"))).toBeDefined();
  });

  it("every marker line is hidden by chat-ops, leaving the readable line", () => {
    for (const m of SAMPLES) {
      const text = formatRoomMarker(m, "en");
      expect(hideMarkerLines(text)).toBe(text.split("\n")[0]);
    }
  });

  it("trust and notify tables cover every kind", () => {
    expect(Object.keys(ROOM_MARKER_TRUST).sort()).toEqual([...KINDS].sort());
    expect(Object.keys(ROOM_MARKER_NOTIFY).sort()).toEqual([...KINDS].sort());
    expect(ROOM_MARKER_TRUST).toMatchObject({
      open: "self-host",
      push: "member",
      "push-held": "member",
      pushed: "member",
      closed: "host",
    });
    expect(ROOM_MARKER_NOTIFY.push).toBe("author");
    expect(ROOM_MARKER_NOTIFY.pushed).toBe("reviewers");
  });

  it("rejects confirmed > total, and totals above 100", () => {
    const done = (confirmed: number, total: number): string =>
      raw(
        "done",
        { team: TEAM, confirmed, total },
        `✅ All ${total} findings confirmed · ready for re-review`,
      );
    expect(parseRoomMarker(done(8, 7))).toBeUndefined();
    expect(parseRoomMarker(done(101, 101))).toBeUndefined();
    expect(parseRoomMarker(done(100, 100))).toBeDefined();
    expect(parseRoomMarker(done(1.5, 7))).toBeUndefined();
    expect(() =>
      formatRoomMarker({ kind: "done", team: TEAM, confirmed: 8, total: 7 }, "en"),
    ).toThrow();
  });

  it("max-size payloads give a readable line of at most 200 chars and round-trip", () => {
    const repo = `${"o".repeat(50)}/${"r".repeat(49)}`;
    const members = Array.from({ length: 20 }, (_, i) => `member${i}`.padEnd(39, "x"));
    const big: RoomMarker[] = [
      {
        kind: "open",
        team: TEAM,
        room: ROOM,
        host: "me",
        pr: `${repo}#412`,
        members,
        title: "t".repeat(200),
      },
      {
        kind: "open",
        team: TEAM,
        room: ROOM,
        host: "h".repeat(39),
        pr: `${"o".repeat(100)}/${"r".repeat(100)}#9999999`,
        members: [],
        title: "t".repeat(200),
      },
      { kind: "human", team: TEAM, task: 99, by: "me-agent", reason: "é".repeat(200) },
      { kind: "human", team: TEAM, task: 99, by: "me-agent", reason: "line break ".repeat(18) },
      {
        kind: "pushed",
        team: TEAM,
        id: ID,
        sha: "a".repeat(40),
        tasks: Array.from({ length: 100 }, (_, i) => i + 1),
      },
      {
        kind: "task",
        team: TEAM,
        changes: Array.from({ length: 20 }, (_, i) => ({
          n: i + 1,
          to: "confirmed" as const,
          by: "me-agent",
        })),
        confirmed: 20,
        total: 100,
      },
    ];
    for (const m of big) {
      for (const lang of ["en", "ar"] as const) {
        const text = formatRoomMarker(m, lang);
        expect((text.split("\n")[0] as string).length).toBeLessThanOrEqual(200);
        expect(text.split("\n")).toHaveLength(2);
        expect(parseRoomMarker(text)).toEqual(m);
      }
    }
    const cut = formatRoomMarker(big[2] as RoomMarker, "en").split("\n")[0] as string;
    expect(cut.endsWith("…")).toBe(true); // the reason is cut to fit the line
    const long = formatRoomMarker(big[0] as RoomMarker, "en").split("\n")[0] as string;
    expect(long.endsWith("(host @me)")).toBe(true);
  });

  it("refuses over-cap input when formatting and parsing", () => {
    const tasks = Array.from({ length: 101 }, (_, i) => i + 1);
    expect(() =>
      formatRoomMarker({ kind: "pushed", team: TEAM, id: ID, sha: "abc1234", tasks }, "en"),
    ).toThrow();
    expect(() =>
      formatRoomMarker(
        { kind: "human", team: TEAM, task: 1, by: "a", reason: "r".repeat(201) },
        "en",
      ),
    ).toThrow();
    expect(
      parseRoomMarker(raw("pushed", { team: TEAM, id: ID, sha: "abc1234", tasks })),
    ).toBeUndefined();
  });

  it("treats other text as plain", () => {
    expect(parseRoomMarker("hello")).toBeUndefined();
    expect(parseRoomMarker("a\nb\nc")).toBeUndefined();
    expect(parseRoomMarker("x\njarvis-room-nope:e30")).toBeUndefined();
    expect(parseRoomMarker("x\njarvis-room-closed:!!!")).toBeUndefined();
    expect(isRoomMarkerText("hello")).toBe(false);
    expect(isRoomMarkerText("hi\njarvis-pr:acme/api#1")).toBe(false);
  });

  it("strips bidi and control characters from a title or reason", () => {
    const open = {
      ...(SAMPLES[0] as Extract<RoomMarker, { kind: "open" }>),
      title: "Fix \u202egnp.exe\u0000",
    };
    const text = formatRoomMarker(open, "en");
    expect(text.includes("\u202e") || text.includes("\u0000")).toBe(false);
    expect(parseRoomMarker(text)).toEqual({ ...open, title: "Fix gnp.exe" });
    const { kind: _k, ...p } = open;
    const payload = raw("open", p, text.split("\n")[0]);
    expect(parseRoomMarker(payload)).toMatchObject({ title: "Fix gnp.exe" });
    const human = { team: TEAM, task: 4, by: "a", reason: "ok\u200b\u202e" };
    expect(parseRoomMarker(raw("human", human, "✋ #4 needs a human: ok"))).toMatchObject({
      reason: "ok",
    });
  });

  it("refuses odd branch names and drops duplicate members", () => {
    const push = SAMPLES[4] as Extract<RoomMarker, { kind: "push" }>;
    for (const branch of ["/x", "x/", "a//b", "x.lock", "a..b", "-x"]) {
      expect(() => formatRoomMarker({ ...push, branch }, "en")).toThrow();
    }
    const m = formatRoomMarker(
      { kind: "members", team: TEAM, members: ["a", "A", "b"], added: [], removed: [] },
      "en",
    );
    expect(parseRoomMarker(m)).toMatchObject({ members: ["a", "b"] });
  });
});
