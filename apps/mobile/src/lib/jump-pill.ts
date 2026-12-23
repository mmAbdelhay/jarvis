// The "jump to latest" pill, worded and shown as on the laptop: "↓ N new messages" when new
// ones arrived while I was reading higher up, "↓ Jump to latest" when none did but I am far
// from the bottom (more than a screen, at least 300), nothing otherwise.
import { isQuietLine } from "./chat-model";

export const FAR_FROM_BOTTOM = 300;

export type JumpPill = { kind: "new"; count: number } | { kind: "latest" };

/** `offset` is the distance from the newest message (the inverted list's scroll offset). */
export function jumpPill(input: {
  offset: number;
  viewport: number;
  unseen: number;
  nearEnd: boolean;
}): JumpPill | undefined {
  if (input.nearEnd) return undefined;
  if (input.unseen > 0) return { kind: "new", count: input.unseen };
  return input.offset > Math.max(input.viewport, FAR_FROM_BOTTOM) ? { kind: "latest" } : undefined;
}

/** How many messages from others arrived in this feed since the reader left the bottom: the
 *  same rule as the laptop's (own, deleted and quiet marker lines do not count, and the main chat leaves
 *  thread replies out; a thread counts its own replies). */
export function newSince(
  messages: readonly {
    id: string;
    mine: boolean;
    deleted?: true;
    thread?: string;
    taskLine?: { quiet: boolean };
    roomMarker?: { quiet: boolean };
  }[],
  seen: ReadonlySet<string>,
  thread?: string,
): number {
  let n = 0;
  for (const m of messages) {
    // Routine marker lines (quiet) never count, as on the laptop.
    if (m.mine || m.deleted === true || seen.has(m.id) || isQuietLine(m)) continue;
    if (thread === undefined ? m.thread === undefined : m.thread === thread) n++;
  }
  return n;
}

/** Sending my own message always takes me to the bottom: the feed counts as caught up (every
 *  message now in it is seen), so the pill never offers "new messages" for what I sent or for
 *  what arrived while I was higher up. */
export function caughtUpAfterSend(messages: readonly { id: string }[]): {
  away: false;
  seen: ReadonlySet<string>;
} {
  return { away: false, seen: new Set(messages.map((m) => m.id)) };
}
