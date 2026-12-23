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
  /** Work cards; only pending ones and replies ready to review wait on the user. */
  cards?: readonly WaitingCard[];
  /** Live co-edit invitations; one past its `expiresAt` is gone. */
  invitations?: readonly { expiresAt?: number }[];
  /** Fix-room push requests waiting for the author's Push / Not yet. */
  pushes?: readonly unknown[];
};

/** An invitation still open at `now` (no expiry means open). */
export const invitationLive = (inv: { expiresAt?: number }, now: number): boolean =>
  inv.expiresAt === undefined || inv.expiresAt > now;

export type WaitingCard = { state: string; kind?: string; paths?: readonly string[] };

/** A path with a `.git` segment: the server's rule (any case, trailing dots and spaces ignored). */
export const isGitPath = (path: string): boolean =>
  path.split(/[\\/]/).some((seg) => seg.toLowerCase().replace(/[. ]+$/, "") === ".git");

/**
 * A card that waits on the user: a proposal or message to decide on, or a reply to review. An edit
 * that reaches into `.git` is refused, never applied, so nothing waits on it (the phone's rule too).
 */
export const waitingCard = (card: WaitingCard): boolean =>
  (card.state === "pending" || card.state === "reply-ready") &&
  !(card.kind === "edit" && (card.paths ?? []).some(isGitPath));

export function inboxCount(sources: InboxSources, now: number = Date.now()): number {
  const pending = (sources.cards ?? []).filter(waitingCard).length;
  const live = (sources.invitations ?? []).filter((i) => invitationLive(i, now)).length;
  return (sources.requests?.length ?? 0) + pending + live + (sources.pushes?.length ?? 0);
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
