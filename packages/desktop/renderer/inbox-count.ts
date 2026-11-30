/**
 * The number on the top bar's inbox bell: everything waiting on this person.
 * One pure function so each later source of waiting items (missed calls, file
 * offers, ...) is added here and nowhere else. Inputs are structural so the
 * caller can pass snapshots as they arrive from the main process.
 */
export type InboxSources = {
  /** Contact requests waiting for approval. */
  requests?: readonly unknown[];
  /** Work cards; only the pending ones wait on the user. */
  cards?: readonly { state: string }[];
  /** Live co-edit invitations. */
  invitations?: readonly unknown[];
};

export function inboxCount(sources: InboxSources): number {
  const pending = (sources.cards ?? []).filter((c) => c.state === "pending").length;
  return (sources.requests?.length ?? 0) + pending + (sources.invitations?.length ?? 0);
}
