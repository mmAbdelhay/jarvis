// A member's copy of a fix room's history, kept when the host closes the room: the member's
// access (tokens, proxy) goes away then, but the findings and messages stay readable. Stored in
// the member row's `tasks` column (a member never keeps a board there), capped so a row stays small.
import type { RoomMessage, RoomTask } from "./rooms-api.js";

export type FixHistory = { tasks: RoomTask[]; messages: RoomMessage[] };

const MESSAGES_KEPT = 100;
const TEXT_KEPT = 2000;

/** The column value for a history (the newest messages, long texts cut). */
export function historyJson(h: FixHistory): string {
  const messages = h.messages
    .slice(-MESSAGES_KEPT)
    .map((m) => ({ ...m, text: Array.from(m.text).slice(0, TEXT_KEPT).join("") }));
  return JSON.stringify({ history: { tasks: h.tasks, messages } });
}

/** The history a column holds, or undefined when it holds none. */
export function readHistory(json: string): FixHistory | undefined {
  try {
    const v = (JSON.parse(json) as { history?: Partial<FixHistory> } | null)?.history;
    if (v === undefined || !Array.isArray(v.tasks) || !Array.isArray(v.messages)) return undefined;
    return { tasks: v.tasks, messages: v.messages };
  } catch {
    return undefined;
  }
}
