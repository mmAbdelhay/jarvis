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

/** Past this far from the bottom (or one screen, if taller) "Jump to latest" is offered even
 *  when nothing new arrived. */
export const FAR_FROM_BOTTOM_PX = 300;

export type JumpPill = { kind: "new"; count: number } | { kind: "latest" };

/** The floating jump control for a feed: "N new messages" when some arrived while the reader was
 *  away from the bottom, "Jump to latest" when they are far from it, nothing at the bottom. */
export function jumpPill(box: ScrollBox, pending: number): JumpPill | undefined {
  if (isAtBottom(box)) return undefined;
  if (pending > 0) return { kind: "new", count: pending };
  const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
  return gap > Math.max(box.clientHeight, FAR_FROM_BOTTOM_PX) ? { kind: "latest" } : undefined;
}

/** What a scroll event means for the follow flag. While a smooth scroll to the bottom is under
 *  way (`holding`) the positions it passes through are not "the reader scrolled up". */
export function settleStick(
  box: ScrollBox,
  holding: boolean,
): { stick: boolean; holding: boolean } {
  const at = isAtBottom(box);
  return holding && !at ? { stick: true, holding: true } : { stick: at, holding: false };
}

/** True for a field the End key belongs to (text input, textarea, select, editable content). */
export function isTextTarget(target: EventTarget | null): boolean {
  const el = target as (Element & { isContentEditable?: boolean }) | null;
  if (el === null || typeof el.tagName !== "string") return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  return (
    el.isContentEditable === true ||
    el.closest?.("[contenteditable]:not([contenteditable=false])") != null
  );
}

/** Scrolls `box` to its end, smoothly where the platform can. */
export function scrollBoxToEnd(box: HTMLElement, smooth: boolean): void {
  if (smooth && typeof box.scrollTo === "function") {
    box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  } else box.scrollTop = box.scrollHeight;
}
