// The thread panel's width: dragged from its inline-start edge, 320px up to 60% of the chat
// column, remembered in this window's local prefs (the plan panel's handle works the same way).

export const SIDE_MIN_PX = 320;
export const SIDE_DEFAULT_PX = 380;
const SIDE_MAX_FRACTION = 0.6;
const KEY = "jarvis.chatSideWidth";

/** Clamps to 320px…60% of `containerWidth`. No layout yet (<= 0) drops the upper bound. */
export function clampSideWidth(width: number, containerWidth: number): number {
  const max = containerWidth > 0 ? containerWidth * SIDE_MAX_FRACTION : Number.POSITIVE_INFINITY;
  // A column too narrow for the minimum keeps the minimum: the panel never gets unusable.
  return Math.max(SIDE_MIN_PX, Math.min(max, width));
}

/** The remembered width, or undefined (never dragged, or storage unreadable). */
export function loadSideWidth(): number | undefined {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return undefined;
    const v = Number(raw);
    return Number.isFinite(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function saveSideWidth(width: number): void {
  try {
    window.localStorage.setItem(KEY, String(Math.round(width)));
  } catch {
    // Not remembering is not worth interrupting anyone over.
  }
}

/** The width a drag at pointer position `clientX` asks for. The panel hugs the inline-end
 *  edge of `box` (its left edge in RTL), so the width is the distance from that edge. */
export function widthFromPointer(
  clientX: number,
  box: { left: number; right: number },
  rtl: boolean,
): number {
  return rtl ? clientX - box.left : box.right - clientX;
}
