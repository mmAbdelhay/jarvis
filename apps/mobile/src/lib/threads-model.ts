// The phone's Threads list (People → Threads): every thread I am in, newest activity first,
// with the same All / Unread filters as the laptop. A "PR reviews" chip is a hook for a later
// step and stays hidden until something provides it.
import type { ChatSummary, ThreadSummary } from "./chat-store";

export type ThreadFilter = "all" | "unread";
export const THREAD_FILTERS: readonly ThreadFilter[] = ["all", "unread"];

/** Chips a later step may add (PR review threads). Hidden until `available` says otherwise. */
export const HIDDEN_THREAD_FILTERS: readonly { id: "pr"; available: () => boolean }[] = [
  { id: "pr", available: () => false },
];

export type ThreadRow = ThreadSummary & {
  /** "in @bob" / "in Pairing": where the thread lives. */
  convName: string;
  /** The newest activity: the last reply, or the first message. */
  activityAt: number;
};

export function threadRows(input: {
  threads: readonly ThreadSummary[];
  conversations: readonly Pick<ChatSummary, "id" | "title" | "members">[];
  self?: string;
  filter: ThreadFilter;
  query?: string;
}): ThreadRow[] {
  const self = input.self?.toLowerCase();
  const q = (input.query ?? "").trim().toLowerCase();
  const name = (conv: string): string => {
    const c = input.conversations.find((x) => x.id === conv);
    if (c === undefined) return "";
    if (c.title !== undefined) return c.title;
    return c.members
      .filter((m) => m.toLowerCase() !== self)
      .map((m) => `@${m}`)
      .join(", ");
  };
  return input.threads
    .filter((t) => input.filter === "all" || t.unread > 0)
    .map((t) => ({
      ...t,
      convName: name(t.conv),
      activityAt: t.last?.at ?? t.lastReplyAt ?? t.at,
    }))
    .filter(
      (r) => q === "" || `${r.convName} ${r.text} ${r.last?.text ?? ""}`.toLowerCase().includes(q),
    )
    .sort((a, b) => b.activityAt - a.activityAt);
}

/** The unread total shown on the Threads segment. */
export const threadsUnread = (threads: readonly { unread: number }[]): number =>
  threads.reduce((n, t) => n + t.unread, 0);
