/**
 * The number on the top bar's inbox bell, and on the Inbox sheet's "waiting" line: everything
 * waiting on this person. One pure function so every source of waiting items is added here and
 * nowhere else. Inputs are structural so the caller can pass snapshots as they arrive from the
 * main process. Missed calls and refused-automatically notices are listed in the sheet but
 * nothing waits on them, so they are not counted.
 */
export type InboxSources = {
  /** Contact requests waiting for approval. */
  requests?: readonly unknown[];
  /** Work cards; only the pending ones wait on the user. */
  cards?: readonly { state: string }[];
  /** Live co-edit invitations; one past its `expiresAt` is gone. */
  invitations?: readonly { expiresAt?: number }[];
};

/** An invitation still open at `now` (no expiry means open). */
export const invitationLive = (inv: { expiresAt?: number }, now: number): boolean =>
  inv.expiresAt === undefined || inv.expiresAt > now;

export function inboxCount(sources: InboxSources, now: number = Date.now()): number {
  const pending = (sources.cards ?? []).filter((c) => c.state === "pending").length;
  const live = (sources.invitations ?? []).filter((i) => invitationLive(i, now)).length;
  return (sources.requests?.length ?? 0) + pending + live;
}

/** When the next listed invitation lapses, so a caller can re-count then; undefined for none. */
export function nextInvitationExpiry(
  invitations: readonly { expiresAt?: number }[],
  now: number = Date.now(),
): number | undefined {
  let next: number | undefined;
  for (const i of invitations) {
    if (i.expiresAt === undefined || i.expiresAt <= now) continue;
    if (next === undefined || i.expiresAt < next) next = i.expiresAt;
  }
  return next;
}
