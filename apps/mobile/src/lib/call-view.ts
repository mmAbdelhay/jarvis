// Phone-Call.dc.html's screen logic that is not call-store's, kept out of app/call.tsx so it
// is unit testable: ringing/in-call timers (the store keeps no start times) and the confirm
// panel a chat's call button opens. A route parameter never starts a call: it only names
// who the confirm panel is about, and only a contact can be named.

import type { CallContact } from "./call-store";

export type CallKindParam = "audio" | "video";

/** First-seen times for the ids in `ids`: kept ones keep theirs, new ones get `now`. */
export function trackSeen(
  prev: Readonly<Record<string, number>>,
  ids: readonly string[],
  now: number,
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const id of ids) next[id] = prev[id] ?? now;
  return next;
}

export type ConfirmTarget = CallContact & { kind: CallKindParam };

/** The confirm panel's subject from `?to=&kind=`, or undefined (unknown, not a contact). */
export function confirmTarget(
  to: unknown,
  kind: unknown,
  contacts: readonly CallContact[],
): ConfirmTarget | undefined {
  if (typeof to !== "string" || (kind !== "audio" && kind !== "video")) return undefined;
  const contact = contacts.find((c) => c.login.toLowerCase() === to.toLowerCase());
  return contact === undefined ? undefined : { ...contact, kind };
}
