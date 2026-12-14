// The phone's Threads list (People → Threads): every thread I am in, newest activity first,
// with the same All / Unread filters as the laptop. "PR reviews" shows once a thread tracks a
// pull request, and then "On me" / "On them" narrow it by whose turn it is.
import type { ChatSummary, ThreadSummary } from "./chat-store";
import { hasPrThreads, type PrFilter, prThreadMatches } from "./pr-model";
import { filterTasks, type TaskFilter, type TaskView } from "./task-share-model";

export type ThreadFilter = "all" | "unread" | PrFilter;
export const THREAD_FILTERS: readonly ThreadFilter[] = ["all", "unread"];

/** The chips to draw: All, Unread, then PR reviews when a thread tracks one. */
export function visibleFilters(threads: readonly ThreadSummary[]): ("all" | "unread" | "pr")[] {
  return hasPrThreads(threads) ? ["all", "unread", "pr"] : ["all", "unread"];
}

/** The "On me" / "On them" chips under the PR chip, while a PR filter is chosen. */
export const PR_NARROW: readonly PrFilter[] = ["me", "them"];
export const isPrFilter = (f: ThreadFilter): f is PrFilter =>
  f === "pr" || f === "me" || f === "them";

/** How many threads a filter matches (the chip's count). */
export function filterCount(threads: readonly ThreadSummary[], f: ThreadFilter): number {
  if (f === "all") return threads.length;
  if (f === "unread") return threads.filter((x) => x.unread > 0).length;
  return threads.filter((x) => prThreadMatches(x, f)).length;
}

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
    .filter((t) =>
      input.filter === "all"
        ? true
        : input.filter === "unread"
          ? t.unread > 0
          : prThreadMatches(t, input.filter),
    )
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

export type TaskRow = { task: TaskView; convName: string };

/**
 * The Tasks chip's list: shared tasks narrowed by the chosen turn, with where each lives
 * ("@bob", "Pairing"), matched against a search. The laptop already sorts them newest first.
 */
export function taskRows(input: {
  tasks: readonly TaskView[];
  conversations: readonly Pick<ChatSummary, "id" | "title" | "members">[];
  self?: string;
  filter: TaskFilter;
  query?: string;
}): TaskRow[] {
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
  return filterTasks(input.tasks, input.filter)
    .map((task) => ({ task, convName: name(task.conv) }))
    .filter(
      (r) =>
        q === "" ||
        `${r.convName} ${r.task.title} ${r.task.owner} ${r.task.assignee ?? ""}`
          .toLowerCase()
          .includes(q),
    );
}
