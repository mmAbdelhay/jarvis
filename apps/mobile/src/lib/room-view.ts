// Phone-Room.dc.html's screen logic, kept out of app/rooms.tsx so it is unit testable: which
// stream messages are an agent's (drawn distinct, with an AGENT tag), the task columns, the
// member list, whether posting is allowed (never while the host is offline) and the room a
// People-tab tap names through route params.

import type {
  FixMeta,
  ProjectRooms,
  RoomMessage,
  RoomPerson,
  RoomStatus,
  RoomTask,
  Selected,
} from "./rooms-store";

/** An agent's message: a resolved agent member, or the host's own agent (`host.<id>`). */
export function isAgentSender(
  from: string,
  host: string | undefined,
  people: readonly RoomPerson[],
): boolean {
  const p = people.find((x) => x.name === from);
  if (p !== undefined) return p.kind === "agent";
  return host !== undefined && from.startsWith("host.") && from !== "host.user";
}

/** The login whose avatar tint a sender gets (falls back to the raw member name). */
export function senderLogin(
  from: string,
  host: string | undefined,
  people: readonly RoomPerson[],
): string {
  const p = people.find((x) => x.name === from);
  if (p !== undefined) return p.login;
  if (host !== undefined && from.startsWith("host.")) return host;
  return from;
}

export type TaskColumns = {
  doing: RoomTask[];
  todo: RoomTask[];
  done: RoomTask[];
  /** A fix room's decisions for a person: listed on their own, never counted as findings. */
  human: RoomTask[];
};

export function taskColumns(tasks: readonly RoomTask[]): TaskColumns {
  const cols: TaskColumns = { doing: [], todo: [], done: [], human: [] };
  for (const task of tasks) {
    if (task.human === true) cols.human.push(task);
    else if (task.status === "claimed") cols.doing.push(task);
    else if (task.status === "open") cols.todo.push(task);
    else cols.done.push(task);
  }
  return cols;
}

/** Everyone the room has shown: resolved people first, then other senders, each once. */
export function roomMembers(
  people: readonly RoomPerson[],
  messages: readonly RoomMessage[],
): string[] {
  const out: string[] = [];
  for (const name of [...people.map((p) => p.name), ...messages.map((m) => m.from)]) {
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** The composer is live only when the host can take the post (read-only otherwise). */
export function canPost(status: RoomStatus, posting: boolean, draft: string): boolean {
  return status === "ready" && !posting && draft.trim() !== "";
}

/** The room `?project=&room=&host=` names, if this laptop knows it. */
export function routeRoom(
  params: { project?: unknown; room?: unknown; host?: unknown },
  rooms: readonly ProjectRooms[],
): Selected | undefined {
  const { project, room, host } = params;
  if (typeof project !== "string" || typeof room !== "string") return undefined;
  const p = rooms.find((x) => x.key === project);
  if (p === undefined) return undefined;
  if (typeof host === "string" && host !== "") {
    const r = p.remote.find((g) => g.host === host)?.rooms.find((x) => x.id === room);
    return r === undefined ? undefined : { projectKey: p.key, host, roomId: r.id, title: r.title };
  }
  const r = p.hosted?.rooms.find((x) => x.id === room);
  return r === undefined ? undefined : { projectKey: p.key, roomId: r.id, title: r.title };
}

/** The Tasks tab's count: findings only. A blocker/reason task (one a finding waits for) is a
 *  human decision, listed on its own and never counted (the room's "n/m confirmed" agrees). */
export function findingCount(tasks: readonly RoomTask[], fix?: FixMeta): number {
  // A member's phone cannot tell which task is a blocker: it takes the room's own findings total.
  if (fix !== undefined && !fix.hosted) return fix.total;
  return tasks.filter((t) => t.human !== true).length;
}

/** A fix room's header title: the room's own name (as the desktop shows it), else the fallback. */
export function fixHeadTitle(fix: Pick<FixMeta, "title"> | undefined, fallback: string): string {
  return fix === undefined || fix.title === "" ? fallback : fix.title;
}

export type FixMemberRow = { login: string; host: boolean; agent: boolean; name?: string };

/** A fix room's members as the desktop lists them: the host (marked) then the others, then the
 *  resolved agents (flagged). Never a system author such as "board", and it does not move when
 *  someone posts. Empty until the laptop has told us the room. */
export function fixMemberRows(
  fix: Pick<FixMeta, "host" | "members"> | undefined,
  people: readonly RoomPerson[],
): FixMemberRow[] {
  if (fix === undefined) return [];
  const rows: FixMemberRow[] =
    fix.host === "" ? [] : [{ login: fix.host, host: true, agent: false }];
  for (const login of fix.members) {
    if (login !== fix.host) rows.push({ login, host: false, agent: false });
  }
  for (const p of people) {
    if (p.kind === "agent") rows.push({ login: p.login, host: false, agent: true, name: p.name });
  }
  return rows;
}

/** Whether a fix room is closed: the laptop says so (live), the route said so, or the screen is
 *  showing a kept copy. Closed means read-only: no composer, no green dot. */
export function fixRoomClosed(
  fix: Pick<FixMeta, "state"> | undefined,
  routedClosed: boolean,
  keptCopy: boolean,
): boolean {
  return fix?.state === "closed" || routedClosed || keptCopy;
}
