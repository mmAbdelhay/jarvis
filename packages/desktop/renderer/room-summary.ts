// What the rest of the renderer needs to know about a project's rooms without owning the
// subscription: the dashboard card's "Room · N" chip and the Workspace Room button's badge.
// room-view.ts is the only writer (it already listens to onRooms once for the whole app).
export type RoomSummary = {
  /** Rooms this project has, hosted here or joined. */
  rooms: number;
  /** Messages across them (the rooms' last sequence numbers). */
  messages: number;
  /** Messages that arrived since the room was last on screen. */
  unread: number;
};

let summaries = new Map<string, RoomSummary>();
const listeners: Array<() => void> = [];

export function setRoomSummaries(next: Map<string, RoomSummary>): void {
  summaries = next;
  for (const cb of listeners) cb();
}

/** By Jarvis project name; undefined when the project has no room at all. */
export function roomSummary(project: string): RoomSummary | undefined {
  return summaries.get(project);
}

/** The number a chip or badge shows: unread first, else the message count, else none. */
export function roomCount(project: string): number {
  const s = summaries.get(project);
  if (s === undefined) return 0;
  return s.unread > 0 ? s.unread : s.messages;
}

/** Listeners cannot be removed: callers register once at start-up. */
export function onRoomSummary(cb: () => void): void {
  listeners.push(cb);
}
