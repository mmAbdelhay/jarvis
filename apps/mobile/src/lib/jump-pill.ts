// The "jump to latest" pill, worded and shown as on the laptop: "↓ N new messages" when new
// ones arrived while I was reading higher up, "↓ Jump to latest" when none did but I am far
// from the bottom (more than a screen, at least 300), nothing otherwise.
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
