// The Inbox's Activity list as data (design/collab/beta2/chat-round.html, screen 5): what
// notified the owner, kept 30 days on the laptop (collab:activity). Everything here came from a
// contact or the laptop: it is shown as text only.

import { hideMarkerLines } from "./chat-markup";

export type ActivityKind = "message" | "mention" | "thread" | "pr" | "task" | "call" | "request";

export type ActivityEntry = {
  id: string;
  at: number;
  kind: ActivityKind;
  title: string;
  body: string;
  conv?: string;
  thread?: string;
  login?: string;
  read: boolean;
};

export type ActivityFilter = "all" | "unread" | "mention" | "thread" | "pr" | "task" | "call";

/** The chips, in the laptop's order. */
export const ACTIVITY_FILTERS: readonly ActivityFilter[] = [
  "all",
  "unread",
  "mention",
  "thread",
  "pr",
  "task",
  "call",
];

const KINDS: ReadonlySet<string> = new Set([
  "message",
  "mention",
  "thread",
  "pr",
  "task",
  "call",
  "request",
]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** One line, or undefined when it is not one. A newer laptop's unknown kind is shown as a message. */
export function parseActivityEntry(v: unknown): ActivityEntry | undefined {
  if (!isRecord(v)) return undefined;
  const id = str(v["id"]);
  const title = str(v["title"]);
  if (id === undefined || id === "" || title === undefined) return undefined;
  if (typeof v["at"] !== "number" || !Number.isFinite(v["at"])) return undefined;
  const kind = str(v["kind"]);
  const conv = str(v["conv"]);
  const thread = str(v["thread"]);
  const login = str(v["login"]);
  return {
    id,
    at: v["at"],
    kind: kind !== undefined && KINDS.has(kind) ? (kind as ActivityKind) : "message",
    title,
    body: hideMarkerLines(str(v["body"]) ?? "").trim(),
    ...(conv === undefined || conv === "" ? {} : { conv }),
    ...(thread === undefined || thread === "" ? {} : { thread }),
    ...(login === undefined || login === "" ? {} : { login }),
    read: v["read"] === true,
  };
}

/** The `collab:activity` answer. */
export function parseActivity(
  v: unknown,
): { entries: ActivityEntry[]; unread: number; extra: number } | undefined {
  if (!isRecord(v) || !Array.isArray(v["entries"])) return undefined;
  const entries = v["entries"].flatMap((e) => {
    const parsed = parseActivityEntry(e);
    return parsed === undefined ? [] : [parsed];
  });
  const unread = typeof v["unread"] === "number" && v["unread"] >= 0 ? Math.floor(v["unread"]) : 0;
  const raw = v["extra"];
  // `extra` (PR turns and missed calls: what no other counter shows); an older answer has none.
  const extra = typeof raw === "number" && raw >= 0 ? Math.min(Math.floor(raw), unread) : 0;
  return { entries, unread, extra };
}

export function matchesFilter(e: ActivityEntry, f: ActivityFilter): boolean {
  if (f === "all") return true;
  if (f === "unread") return !e.read;
  return e.kind === f;
}

export const filterActivity = (
  entries: readonly ActivityEntry[],
  f: ActivityFilter,
): ActivityEntry[] => entries.filter((e) => matchesFilter(e, f));

/** The chip's count: only Unread shows one. */
export const unreadCount = (entries: readonly ActivityEntry[]): number =>
  entries.filter((e) => !e.read).length;

export type ActivityRoute =
  | { pathname: "/thread"; params: { conv: string; root: string } }
  | { pathname: "/chat"; params: { conv: string } | { to: string } };

/** Where a tap leads: the thread, the conversation, or the person's chat; none for a line with
 *  nowhere to go (a request is answered in Requests). */
export function activityRoute(e: ActivityEntry): ActivityRoute | undefined {
  if (e.conv !== undefined && e.thread !== undefined) {
    return { pathname: "/thread", params: { conv: e.conv, root: e.thread } };
  }
  if (e.conv !== undefined) return { pathname: "/chat", params: { conv: e.conv } };
  if (e.login !== undefined && e.kind !== "request") {
    return { pathname: "/chat", params: { to: e.login } };
  }
  return undefined;
}
