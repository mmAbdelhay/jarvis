// When a chat feed follows its newest message. One rule for the main feed and the thread panel:
// follow only a reader who is already at the bottom (or opening a conversation); never move one
// who scrolled up to read. While the chat cannot be seen (People tab hidden, window unfocused)
// nothing can be scrolled, so the move is deferred to the moment it is seen again.

/** "At the bottom" means within this many px of it. */
export const NEAR_BOTTOM_PX = 80;

export type ScrollBox = { scrollHeight: number; scrollTop: number; clientHeight: number };

/** True when `box` shows its newest content (also true for an empty or unmeasured box). */
export function isAtBottom(box: ScrollBox, px: number = NEAR_BOTTOM_PX): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= px;
}

export type FollowInput = {
  /** A different conversation (or thread) than the last render. */
  keyChanged: boolean;
  /** More items than the last render. */
  newItems: boolean;
  /** The feed is on screen (route shown, page visible). */
  shown: boolean;
  /** The window has focus (informational: it never moves a reader). */
  focused?: boolean;
  /** The reader was at the bottom before this render (the remembered state while not shown). */
  wasAtBottom: boolean;
};

/** "bottom": scroll now. "defer": scroll when seen again. "keep": leave the reader where they are. */
export function followDecision(i: FollowInput): "bottom" | "defer" | "keep" {
  if (i.keyChanged || i.wasAtBottom) return i.shown ? "bottom" : "defer";
  // An unfocused window that is still on screen scrolls fine: a reader is never moved for that.
  if (i.newItems && !i.shown) return "defer";
  return "keep";
}
