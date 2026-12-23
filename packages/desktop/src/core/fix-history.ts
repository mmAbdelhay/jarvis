// A member's copy of a fix room's history. Kept up to date on every successful read while the
// member is joined; when the host closes the room the member's access (tokens, proxy, tunnel) goes
// away and this copy is what the closed room shows. Stored in the member row's `tasks` column (a
// member never keeps a board there), capped so a row stays small.
import type { RoomMessage, RoomTask } from "./rooms-api.js";

export type FixHistory = {
  tasks: RoomTask[];
  messages: RoomMessage[];
  /** When the last successful read was taken (ms). */
  savedAt: number;
};

/** The newest messages kept; tasks are capped by the board's own limit (200). */
export const MESSAGES_KEPT = 200;
const TEXT_KEPT = 2000;

const cut = (m: RoomMessage): RoomMessage => ({
  ...m,
  text: Array.from(m.text).slice(0, TEXT_KEPT).join(""),
});

/** `messages` merged into the kept ones by seq, newest `MESSAGES_KEPT` last. */
export function mergeMessages(
  kept: readonly RoomMessage[],
  fresh: readonly RoomMessage[],
): RoomMessage[] {
  const bySeq = new Map(kept.map((m) => [m.seq, m]));
  for (const m of fresh) bySeq.set(m.seq, cut(m));
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-MESSAGES_KEPT);
}

/** The column value for a history. */
export function historyJson(h: FixHistory): string {
  return JSON.stringify({ history: h });
}

/** The history a column holds, or undefined when it holds none. */
export function readHistory(json: string): FixHistory | undefined {
  try {
    const v = (JSON.parse(json) as { history?: Partial<FixHistory> } | null)?.history;
    if (v === undefined || !Array.isArray(v.tasks) || !Array.isArray(v.messages)) return undefined;
    return {
      tasks: v.tasks,
      messages: v.messages,
      savedAt: typeof v.savedAt === "number" ? v.savedAt : 0,
    };
  } catch {
    return undefined;
  }
}
