// The People tab's three segments, as on the laptop: Chats · Calls · Groups. Chats are 1:1
// conversations and contacts; Groups are group chats and rooms; Calls is the recent call
// history (with the same missed-call rule as the Inbox, so the two never disagree).

import type { CallHistoryRow } from "./call-store";
import { type MissedCallState, missedCallState } from "./inbox-model";
import type { PeopleSections } from "./people-model";

export type PeopleSegment = "chats" | "calls" | "groups" | "threads";
export const PEOPLE_SEGMENTS: readonly PeopleSegment[] = ["chats", "calls", "groups", "threads"];

/** What a segment's badge counts: unread chats, unread groups, missed calls waiting in the Inbox. */
export function segmentBadges(input: {
  sections: Pick<PeopleSections, "direct" | "groups">;
  history: readonly CallHistoryRow[];
  dismissed: readonly string[];
  now: number;
  /** Threads I am in; their unread replies make the Threads badge. */
  threads?: readonly { unread: number }[];
}): Record<PeopleSegment, number> {
  const dismissed = new Set(input.dismissed);
  return {
    chats: input.sections.direct.reduce((n, r) => n + r.unread, 0),
    groups: input.sections.groups.reduce((n, r) => n + r.unread, 0),
    threads: (input.threads ?? []).reduce((n, r) => n + r.unread, 0),
    calls: input.history.filter((r) => missedCallState(r, dismissed, input.now) === "in-inbox")
      .length,
  };
}

export type CallListRow = {
  key: string;
  peer: string;
  name?: string;
  kind: CallHistoryRow["kind"];
  direction: CallHistoryRow["direction"];
  outcome: CallHistoryRow["outcome"];
  at: number;
  /** An incoming call nobody answered (the Calls list's own "Missed" rule). */
  missed: boolean;
  /** Why it is, or is not, an Inbox card. */
  inbox: MissedCallState;
};

export const CALL_LIST_MAX = 30;

export function callListRows(input: {
  history: readonly CallHistoryRow[];
  dismissed: readonly string[];
  names?: Readonly<Record<string, string | undefined>>;
  now: number;
  limit?: number;
}): CallListRow[] {
  const dismissed = new Set(input.dismissed);
  return [...input.history]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, input.limit ?? CALL_LIST_MAX)
    .map((r) => {
      const name = input.names?.[r.peer.toLowerCase()];
      return {
        key: r.call,
        peer: r.peer,
        ...(name === undefined ? {} : { name }),
        kind: r.kind,
        direction: r.direction,
        outcome: r.outcome,
        at: r.startedAt,
        missed:
          r.direction === "in" &&
          (r.outcome === "missed" || r.outcome === "cancelled" || r.outcome === "no-answer"),
        inbox: missedCallState(r, dismissed, input.now),
      };
    });
}
