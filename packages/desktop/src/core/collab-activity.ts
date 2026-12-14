// The Activity log: a record of everything that notified the user (messages, mentions, thread
// replies, PR turn changes, shared-task news, missed calls, requests), kept 30 days and at most 2000 lines in the
// collab store. A line is written when the alert is raised, whether or not it was shown (Do not
// disturb hides the popup, not the log). The body is what the alert said, so it already obeys
// "Show message previews in notifications": with previews off, no preview reaches the disk.

import { randomBytes } from "node:crypto";
import type { ActivityRow, CollabStore } from "@jarvis/platform";
import type { CollabAlert } from "../collab-alert-types.js";

export type ActivityKind = "message" | "mention" | "thread" | "pr" | "task" | "call" | "request";

export type ActivityFilter = "all" | "unread" | "mention" | "thread" | "pr" | "task" | "call";

export type ActivityEntry = {
  id: string;
  at: number;
  kind: ActivityKind;
  title: string;
  body: string;
  /** A click opens this conversation (and `thread`'s panel). */
  conv?: string;
  thread?: string;
  /** The contact (missed calls, requests, mentions). */
  login?: string;
  read: boolean;
};

export type ActivityInput = {
  kind: ActivityKind;
  title: string;
  body?: string;
  conv?: string;
  thread?: string;
  login?: string;
  /** Logged as already read (a line that must not raise the bell). */
  read?: boolean;
};

export const ACTIVITY_MAX = 2000;
export const ACTIVITY_RETENTION_MS = 30 * 86_400_000;
const LIST_DEFAULT = 100;

/** Kinds whose body quotes a message or a PR title: dropped when previews are off. */
const PREVIEW_KINDS_LIST = ["message", "mention", "thread", "pr", "task", "request"] as const;
const PREVIEW_KINDS: ReadonlySet<string> = new Set(PREVIEW_KINDS_LIST);

/** What an alert adds to the log. Calls ringing, their end and "is online" are live signals, not
 *  history (undefined); a missed call, a request or an approval notice (`other`) is history.
 *  `explicit` is what the raiser said (a chat message, a PR turn): it wins. */
export function activityOfAlert(
  alert: Pick<CollabAlert, "kind" | "body" | "conv" | "thread" | "login">,
  explicit?: Pick<ActivityInput, "kind" | "title" | "body">,
): ActivityInput | undefined {
  const base: Pick<ActivityInput, "kind" | "title" | "body"> | undefined =
    explicit ??
    (alert.kind === "missed-call"
      ? { kind: "call", title: alert.body }
      : alert.kind === "other"
        ? { kind: "request", title: alert.body }
        : undefined);
  if (base === undefined) return undefined;
  return {
    ...base,
    ...(alert.conv === undefined ? {} : { conv: alert.conv }),
    ...(alert.thread === undefined ? {} : { thread: alert.thread }),
    ...(alert.login === undefined ? {} : { login: alert.login }),
  };
}

/** What a chat notification adds to the log (the pure part of compose.ts's notifyChat): the
 *  title says who and what; the body is the preview, and only with previews on (a file offer's
 *  preview is its file name). */
export function chatActivity(
  login: string,
  info: { name?: string; preview: string; conv?: string; thread?: string } | undefined,
  kind: "message" | "mention" | "file",
  previews: boolean,
): Pick<ActivityInput, "kind" | "title" | "body"> {
  const name = info?.name?.replace(/[\r\n]+/g, " ").trim();
  const who = name !== undefined && name !== "" ? name : `@${login}`;
  const body = previews ? (info?.preview ?? "") : "";
  if (kind === "file") return { kind: "request", title: `${who} wants to send you a file`, body };
  if (kind === "mention") return { kind: "mention", title: `${who} mentioned you`, body };
  return info?.thread !== undefined
    ? { kind: "thread", title: `${who} replied in a thread`, body }
    : { kind: "message", title: `${who} sent a message`, body };
}

export type ActivityService = {
  record(input: ActivityInput): void;
  list(input: { filter?: ActivityFilter; limit?: number; before?: string }): {
    entries: ActivityEntry[];
    unread: number;
    /** Unread lines no other counter shows (PR turns, missed calls). */
    extra: number;
  };
  unread(): number;
  /** One line (`id`) or all of them. Returns how many changed. */
  markRead(input: { id: string } | { all: true }): number;
  /** Opening a conversation (`thread` "" = its main chat, a root = that thread, none = both). */
  readConversation(input: { conv: string; thread?: string }): void;
  /** The Threads view "mark all read" (one conversation or all). */
  readThreads(input: { conv?: string }): void;
  /** Missed-call lines (of one caller, or all): the call was answered, returned or dismissed. */
  readCalls(input: { login?: string }): void;
  /** "Mark that bubble's lines read" is `readConversation`; this empties the quoted text of
   *  every line (previews were turned off). */
  purgePreviews(): void;
  /** Drops what is past retention (startup). */
  prune(): void;
};

export function createActivityService(deps: {
  store: CollabStore;
  now(): number;
  id?(): string;
  previews(): boolean;
  /** Told the unread count (and the part nothing else counts) after every change. */
  push(unread: number, extra: number): void;
}): ActivityService {
  const { store } = deps;
  const newId = deps.id ?? (() => randomBytes(12).toString("base64url"));
  const prune = (): void => store.pruneActivity(deps.now() - ACTIVITY_RETENTION_MS, ACTIVITY_MAX);
  const announce = (): void => deps.push(store.unreadActivity(), store.unreadActivityAlone());
  const changed = (n: number): number => {
    if (n > 0) announce();
    return n;
  };
  const toEntry = (r: ActivityRow): ActivityEntry => ({
    id: r.id,
    at: r.at,
    kind: r.kind as ActivityKind,
    title: r.title,
    body: r.body,
    ...(r.conv === "" ? {} : { conv: r.conv }),
    ...(r.thread === "" ? {} : { thread: r.thread }),
    ...(r.login === "" ? {} : { login: r.login }),
    read: r.read,
  });
  return {
    record(input) {
      const quotes = PREVIEW_KINDS.has(input.kind);
      store.putActivity({
        id: newId(),
        at: deps.now(),
        kind: input.kind,
        title: input.title,
        body: quotes && !deps.previews() ? "" : (input.body ?? ""),
        conv: input.conv ?? "",
        thread: input.thread ?? "",
        login: input.login ?? "",
        read: input.read === true,
      });
      prune();
      announce();
    },
    list({ filter = "all", limit, before }) {
      // Lines past retention are gone even when nothing new arrived to prune them.
      prune();
      const rows = store.activity(Math.max(1, Math.min(ACTIVITY_MAX, limit ?? LIST_DEFAULT)), {
        ...(filter === "all" ? {} : filter === "unread" ? { unread: true } : { kinds: [filter] }),
        ...(before === undefined ? {} : { before }),
      });
      return {
        entries: rows.map(toEntry),
        unread: store.unreadActivity(),
        extra: store.unreadActivityAlone(),
      };
    },
    unread: () => store.unreadActivity(),
    purgePreviews() {
      store.clearActivityBodies(PREVIEW_KINDS_LIST);
    },
    markRead: (input) => changed(store.markActivityRead(input)),
    readConversation(input) {
      changed(store.markActivityRead(input));
    },
    readCalls(input) {
      changed(store.markActivityRead({ calls: true, ...input }));
    },
    readThreads(input) {
      changed(store.markActivityRead({ threads: true, ...input }));
    },
    prune,
  };
}
