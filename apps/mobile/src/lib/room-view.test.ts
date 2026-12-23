import { describe, expect, it } from "vitest";
import type { ProjectRooms, RoomPerson } from "./rooms-store";
import {
  canPost,
  fixHeadTitle,
  fixMemberRows,
  fixRoomClosed,
  findingCount,
  isAgentSender,
  roomMembers,
  routeRoom,
  senderLogin,
  taskColumns,
} from "./room-view";

const people: RoomPerson[] = [
  { name: "bob", login: "bob", kind: "user" },
  { name: "bob.codex", login: "bob", kind: "agent" },
];

describe("room-view", () => {
  it("tells agent messages apart", () => {
    expect(isAgentSender("bob.codex", "alice", people)).toBe(true);
    expect(isAgentSender("host.claude", "alice", people)).toBe(true);
    expect(isAgentSender("host.user", "alice", people)).toBe(false);
    expect(isAgentSender("bob", "alice", people)).toBe(false);
    expect(isAgentSender("host.claude", undefined, people)).toBe(false);
    expect(senderLogin("host.claude", "alice", people)).toBe("alice");
    expect(senderLogin("bob.codex", "alice", people)).toBe("bob");
  });

  it("groups tasks into Doing / To do / Done", () => {
    const task = (number: number, status: "open" | "claimed" | "done" | "confirmed") => ({
      number,
      status,
      blocked: false,
      title: `t${number}`,
    });
    const cols = taskColumns([
      task(1, "open"),
      task(2, "claimed"),
      task(3, "done"),
      task(4, "confirmed"),
    ]);
    expect(cols.doing.map((x) => x.number)).toEqual([2]);
    expect(cols.todo.map((x) => x.number)).toEqual([1]);
    expect(cols.done.map((x) => x.number)).toEqual([3, 4]);
    expect(cols.human).toEqual([]);
  });

  it("keeps a fix room's human decision in its own column, confirmed findings in Done", () => {
    const cols = taskColumns([
      { number: 1, status: "open", blocked: false, title: "why?", human: true },
      { number: 2, status: "confirmed", blocked: false, title: "fixed" },
    ]);
    expect(cols.human.map((x) => x.number)).toEqual([1]);
    expect(cols.todo).toEqual([]);
    expect(cols.done.map((x) => x.number)).toEqual([2]);
  });

  it("members are people then other senders, once each", () => {
    expect(
      roomMembers(people, [
        { seq: 1, from: "host.user", text: "", at: 0 },
        { seq: 2, from: "bob", text: "", at: 0 },
      ]),
    ).toEqual(["bob", "bob.codex", "host.user"]);
  });

  it("posting is disabled while the host is offline", () => {
    expect(canPost("ready", false, "hi")).toBe(true);
    expect(canPost("host-offline", false, "hi")).toBe(false);
    expect(canPost("not-allowed", false, "hi")).toBe(false);
    expect(canPost("ready", true, "hi")).toBe(false);
    expect(canPost("ready", false, "  ")).toBe(false);
  });

  it("route params name only a known room", () => {
    const room = { id: "r1", title: "Auth", lastActivity: "", lastSeq: 0, closed: false };
    const rooms: ProjectRooms[] = [
      {
        project: "web",
        key: "k",
        hosted: { members: 1, rooms: [room] },
        remote: [{ host: "alice", status: "ready", restartAgents: false, rooms: [room] }],
      },
    ];
    expect(routeRoom({ project: "k", room: "r1" }, rooms)).toEqual({
      projectKey: "k",
      roomId: "r1",
      title: "Auth",
    });
    expect(routeRoom({ project: "k", room: "r1", host: "alice" }, rooms)).toMatchObject({
      host: "alice",
    });
    expect(routeRoom({ project: "k", room: "r1", host: "eve" }, rooms)).toBeUndefined();
    expect(routeRoom({ project: "k", room: "nope" }, rooms)).toBeUndefined();
    expect(routeRoom({}, rooms)).toBeUndefined();
  });

  it("the Tasks count is findings only: a blocker/reason task is not one", () => {
    const task = (number: number, human?: true) => ({
      number,
      status: "open" as const,
      blocked: false,
      title: `t${number}`,
      ...(human === undefined ? {} : { human }),
    });
    expect(findingCount([task(1), task(2), task(3), task(4, true)])).toBe(3);
    expect(findingCount([])).toBe(0);
    // A member's phone cannot tell which task is a blocker: it uses the room's findings total.
    const member = {
      title: "t",
      state: "open" as const,
      host: "you",
      members: [],
      hosted: false,
      total: 3,
    };
    expect(findingCount([task(1), task(2), task(3), task(4)], member)).toBe(3);
    expect(findingCount([task(1), task(4, true)], { ...member, hosted: true })).toBe(1);
  });

  it("a fix room's header shows the room's own name, else the fallback", () => {
    const fix = {
      title: "Fix · you/fixroom-sim#9",
      state: "open" as const,
      host: "you",
      members: [],
    };
    expect(fixHeadTitle(fix, "Fix room")).toBe("Fix · you/fixroom-sim#9");
    expect(fixHeadTitle(undefined, "Fix room")).toBe("Fix room");
    expect(fixHeadTitle({ ...fix, title: "" }, "Fix room")).toBe("Fix room");
  });

  it("fix members are the host (marked) then the others, agents flagged, never the board", () => {
    const fix = {
      title: "t",
      state: "open" as const,
      host: "you",
      members: ["you", "sim-gaber"],
      hosted: true,
      total: 3,
    };
    const ppl: RoomPerson[] = [
      { name: "sim-gaber-agent", login: "sim-gaber", kind: "agent" },
      { name: "sim-gaber", login: "sim-gaber", kind: "user" },
    ];
    const rows = fixMemberRows(fix, ppl);
    expect(rows).toEqual([
      { login: "you", host: true, agent: false },
      { login: "sim-gaber", host: false, agent: false },
      { login: "sim-gaber", host: false, agent: true, name: "sim-gaber-agent" },
    ]);
    // A person who only posted (or "board", the system author) is not a member: no row.
    const withPoster: RoomPerson[] = [...ppl, { name: "host.user", login: "you", kind: "user" }];
    expect(fixMemberRows(fix, withPoster)).toEqual(rows);
    expect(fixMemberRows(undefined, ppl)).toEqual([]);
  });

  it("a fix room is closed when the host says so or the route said so", () => {
    expect(fixRoomClosed({ state: "closed" }, false, false)).toBe(true);
    expect(fixRoomClosed({ state: "open" }, false, false)).toBe(false);
    expect(fixRoomClosed(undefined, true, false)).toBe(true);
    expect(fixRoomClosed(undefined, false, true)).toBe(true);
    expect(fixRoomClosed(undefined, false, false)).toBe(false);
  });
});
