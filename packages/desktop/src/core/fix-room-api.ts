// The fix-room surface the app and a paired phone talk to (the `fixroom:*` channels, and the
// `{ fix: team }` form of rooms:messages / rooms:tasks / rooms:post). Everything here is a thin
// composition of the fix services; the rules live in them. No Electron imports.
//
// Payload rule: nothing returned here carries a token, secret, filesystem path, URL or command.
// Reading and posting go through `fixEndpoint` (Jarvis's own access to the room), and the room id
// comes from the stored row, never from the caller.
import type { CollabStore } from "@jarvis/platform";
import type { FixPush, PushRequest } from "./fix-push.js";
import { readHistory } from "./fix-history.js";
import { type FixRoomsService, parseBoard, reasonsOf } from "./fix-rooms.js";
import type { FixSessions } from "./fix-sessions.js";
import { checkPostText, type RoomsApi, type RoomTask } from "./rooms-api.js";
import { memberName } from "./rooms-host.js";
import type { RoomMessagesResult, RoomPerson, RoomTasksResult } from "./rooms-remote.js";

/** The one push the fix rooms add: who is waiting for the author's decision. */
export type FixRoomUpdate = {
  pending: PushRequest[];
  /** A restart-into-room connect finished: its error code, if it failed. Never a path. */
  connect?: { sessionId: string; error?: string };
};

export type FixRoomApi = {
  openOptions: FixRoomsService["openOptions"];
  open: FixRoomsService["open"];
  setMembers: FixRoomsService["setMembers"];
  join: FixRoomsService["join"];
  decline(input: { team: string }): void;
  connectOptions: FixSessions["options"];
  connect: FixSessions["connect"];
  disconnect: FixSessions["disconnect"];
  pending: FixPush["pending"];
  decidePush: FixPush["decide"];
  messages(input: { team: string; since?: number }): Promise<RoomMessagesResult>;
  tasks(input: { team: string }): Promise<RoomTasksResult>;
  post(input: { team: string; text: string }): Promise<{ seq: number }>;
};

export type FixRoomApiDeps = {
  store: Pick<CollabStore, "fixRoom" | "contacts">;
  rooms: Pick<
    FixRoomsService,
    "openOptions" | "open" | "setMembers" | "join" | "decline" | "fixEndpoint"
  >;
  sessions: Pick<FixSessions, "options" | "connect" | "disconnect">;
  push: Pick<FixPush, "pending" | "decide">;
  api: Pick<RoomsApi, "read" | "tasks" | "post">;
};

const PEOPLE_MAX = 100;

export function createFixRoomApi(deps: FixRoomApiDeps): FixRoomApi {
  const { store, api } = deps;

  /** The contacts' people and agents among `names`. */
  function people(names: Iterable<string | undefined>): RoomPerson[] {
    const wanted = new Set<string>();
    for (const n of names) if (n !== undefined) wanted.add(n);
    const out: RoomPerson[] = [];
    if (wanted.size === 0) return out;
    for (const c of store.contacts()) {
      for (const kind of ["user", "agent"] as const) {
        const name = memberName(c.login, kind);
        if (wanted.has(name) && out.length < PEOPLE_MAX) {
          out.push({ name, login: c.displayLogin, kind });
        }
      }
    }
    return out;
  }

  /** No endpoint: a member room we were only offered (or were denied) is not-allowed, not offline. */
  function noEndpoint(team: string): "not-allowed" | "host-offline" {
    const room = store.fixRoom(team);
    return room !== undefined &&
      !room.hosted &&
      (room.state === "offered" || room.state === "declined" || room.state === "denied")
      ? "not-allowed"
      : "host-offline";
  }

  /** The stored room, or a refusal: a room that is not open to us has nothing to read or post. */
  function roomOf(team: string): { roomId: string } {
    const room = store.fixRoom(team);
    if (room === undefined || room.roomId === "") throw new Error("Unknown fix room");
    return { roomId: room.roomId };
  }

  /** A member's kept copy of a room the host closed (their access is gone; the history stays). */
  function keptHistory(team: string): ReturnType<typeof readHistory> {
    const room = store.fixRoom(team);
    if (room === undefined || room.hosted || room.state !== "closed") return undefined;
    return readHistory(room.tasks) ?? { tasks: [], messages: [] };
  }

  /** The tasks, each marked `human` when some task waited for it: a decision, not a finding. */
  function marked(team: string, tasks: RoomTask[]): RoomTask[] {
    const room = store.fixRoom(team);
    const known = room?.hosted === true ? parseBoard(room.tasks).reasons : [];
    const reasons = reasonsOf(known, tasks);
    return tasks.map((t) => (reasons.has(t.number) ? { ...t, human: true as const } : t));
  }

  return {
    openOptions: (input) => deps.rooms.openOptions(input),
    open: (input) => deps.rooms.open(input),
    setMembers: (input) => deps.rooms.setMembers(input),
    join: (input) => deps.rooms.join(input),
    decline: (input) => deps.rooms.decline(input),
    connectOptions: (team) => deps.sessions.options(team),
    connect: (team, target) => deps.sessions.connect(team, target),
    disconnect: (sessionId) => deps.sessions.disconnect(sessionId),
    pending: () => deps.push.pending(),
    decidePush: (input) => deps.push.decide(input),

    async messages({ team, since }) {
      const { roomId } = roomOf(team);
      const kept = keptHistory(team);
      if (kept !== undefined) {
        const messages = kept.messages.filter((m) => m.seq > (since ?? 0));
        return {
          messages,
          people: people(messages.map((m) => m.from)),
          stale: false,
          status: "ready",
        };
      }
      const ep = await deps.rooms.fixEndpoint(team, "view");
      if (ep === undefined)
        return { messages: [], people: [], stale: true, status: noEndpoint(team) };
      const out = await api.read(ep.url, ep.bearer, roomId, since ?? 0);
      if (out.kind === "ok") {
        return {
          messages: out.value,
          people: people(out.value.map((m) => m.from)),
          stale: false,
          status: "ready",
        };
      }
      return {
        messages: [],
        people: [],
        stale: true,
        status: out.kind === "unauthorized" ? "not-allowed" : "host-offline",
      };
    },

    async tasks({ team }) {
      const { roomId } = roomOf(team);
      const kept = keptHistory(team);
      if (kept !== undefined) {
        return {
          tasks: marked(team, kept.tasks),
          people: people(kept.tasks.flatMap((t) => [t.holder, t.createdBy])),
          stale: false,
          status: "ready",
        };
      }
      const ep = await deps.rooms.fixEndpoint(team, "view");
      if (ep === undefined) return { tasks: [], people: [], stale: true, status: noEndpoint(team) };
      const out = await api.tasks(ep.url, ep.bearer, roomId, { includeConfirmed: true });
      if (out.kind === "ok") {
        const tasks: RoomTask[] = marked(team, out.value);
        return {
          tasks,
          people: people(tasks.flatMap((t) => [t.holder, t.createdBy])),
          stale: false,
          status: "ready",
        };
      }
      return {
        tasks: [],
        people: [],
        stale: true,
        status: out.kind === "unauthorized" ? "not-allowed" : "host-offline",
      };
    },

    async post({ team, text }) {
      const clean = checkPostText(text);
      const { roomId } = roomOf(team);
      if (store.fixRoom(team)?.state === "closed") throw new Error("The fix room is closed");
      const ep = await deps.rooms.fixEndpoint(team, "user");
      if (ep === undefined) {
        throw new Error(
          noEndpoint(team) === "not-allowed"
            ? "Not allowed in this room"
            : "The host is offline: the message was not sent",
        );
      }
      const out = await api.post(ep.url, ep.bearer, roomId, clean);
      if (out.kind === "ok") return { seq: out.value };
      if (out.kind === "unauthorized") throw new Error("Not allowed in this room any more");
      throw new Error("The host is offline: the message was not sent");
    },
  };
}
