// Chat-only zoom (Aa in the chat header, ⌘+ ⌘− ⌘0 inside the People view): scales the feed, the
// thread panel and the composers, never the rest of Jarvis. Remembered per computer (this
// window's local storage, like the thread panel's width), with "Use the full width" beside it.

export const ZOOM_STEPS = [90, 100, 110, 125, 150] as const;
export const ZOOM_DEFAULT = 100;
const KEY = "jarvis.chatZoom";

export type ChatZoom = { percent: number; wide: boolean };

/** The step after (`dir` 1) or before (-1) `percent`; 0 resets. A value off the list snaps first. */
export function stepZoom(percent: number, dir: -1 | 0 | 1): number {
  if (dir === 0) return ZOOM_DEFAULT;
  const steps = ZOOM_STEPS as readonly number[];
  let at = steps.indexOf(percent);
  if (at < 0) {
    at = steps.reduce(
      (best, s, i) => (Math.abs(s - percent) < Math.abs((steps[best] ?? 0) - percent) ? i : best),
      0,
    );
  }
  return steps[Math.max(0, Math.min(steps.length - 1, at + dir))] ?? ZOOM_DEFAULT;
}

export function loadChatZoom(): ChatZoom {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return { percent: ZOOM_DEFAULT, wide: false };
    const v = JSON.parse(raw) as { percent?: unknown; wide?: unknown };
    const percent =
      typeof v.percent === "number" && (ZOOM_STEPS as readonly number[]).includes(v.percent)
        ? v.percent
        : ZOOM_DEFAULT;
    return { percent, wide: v.wide === true };
  } catch {
    return { percent: ZOOM_DEFAULT, wide: false };
  }
}

export function saveChatZoom(zoom: ChatZoom): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(zoom));
  } catch {
    // Not remembering is not worth interrupting anyone over.
  }
}

type Box = { top: number; bottom: number; left: number; right: number };

/**
 * Where a floating menu goes next to its anchor, as the `top` and `left`/`right` to write on a
 * node that is itself zoomed by `scale` (CSS `zoom` multiplies the node's own offsets).
 * Everything in: viewport pixels (getBoundingClientRect). Everything out: the node's own pixels.
 * Above the anchor when it fits, else below, always inside `host`, on the anchor's inline-end
 * edge (physical left in RTL).
 */
export function floatPlacement(input: {
  anchor: Box;
  host: Box;
  /** The node's height on screen (its bounding rect, not offsetHeight). */
  nodeHeight: number;
  scale: number;
  rtl: boolean;
}): { top: number; left?: number; right?: number } {
  const { anchor, host, nodeHeight, scale, rtl } = input;
  const hostHeight = host.bottom - host.top;
  const above = anchor.top - host.top - 6 - nodeHeight;
  const below = anchor.bottom - host.top + 6;
  const top = above >= 8 ? above : Math.max(8, Math.min(below, hostHeight - nodeHeight - 8));
  const s = scale > 0 ? scale : 1;
  return rtl
    ? { top: Math.round(top / s), left: Math.max(8, Math.round((anchor.left - host.left) / s)) }
    : { top: Math.round(top / s), right: Math.max(8, Math.round((host.right - anchor.right) / s)) };
}

/** The thread panel's width in the panel's own pixels, so it is `visible` px wide on screen. */
export const sideWidthFor = (visible: number, scale: number): number =>
  scale > 0 ? visible / scale : visible;
