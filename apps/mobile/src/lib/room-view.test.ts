import { describe, expect, it } from "vitest";
import type { ProjectRooms, RoomPerson } from "./rooms-store";
import {
  canPost,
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
});
