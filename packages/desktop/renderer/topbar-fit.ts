// The topbar and the status bar never wrap and never scroll, so anything
// wider than the window used to be clipped off the inline-end edge — the
// last buttons first. Fixed container-query breakpoints guessed at the
// width; this measures it instead: show everything, then hide the least
// important pieces one at a time until the bar fits. The nav's tiles, the avatar,
// the clock's time and the Screenshot/Keep awake buttons are never in a
// list, so they always stay.

/** The topbar, hidden first to last. Since the machine facts moved to the
 *  status bar (beta 2) it holds the nav and people. The nav tiles' labels go
 *  first — each tile keeps its icon, and its name stays as the aria-label and
 *  tooltip, so nothing is lost but width — then the wordmark, then the "N
 *  online" count, then the faces — so the bell, History and my avatar at the
 *  end are never clipped. */
export const TOPBAR_COLLAPSE_ORDER: readonly string[] = [
  ".nav-label",
  ".brand",
  ".presence-more",
  "#presence-stack",
];

/** The bottom status bar (#statusbar), hidden first to last. A selector may
 *  match more than one element. */
export const STATUSBAR_COLLAPSE_ORDER: readonly string[] = [
  "#clock-date",
  "#remote-pill-text",
  "#header-net",
  "#header-prayer",
  "#battery-text",
  "#topbar-metrics",
  // Last resort, on a window narrower than the pills: the running count
  // (the Dashboard lists sessions too), then the voice state's word.
  "#running-pill",
  "#voice-state",
];

export const TOPBAR_COLLAPSED_CLASS = "topbar-collapsed";

/** Re-fits `bar` from scratch. `overflows` is the measurement (injected so
 *  tests need no layout engine); it is read after every step. Returns how
 *  many steps were hidden. */
export function fitTopbar(
  bar: HTMLElement,
  overflows: () => boolean = () => bar.scrollWidth > bar.clientWidth,
  order: readonly string[] = TOPBAR_COLLAPSE_ORDER,
): number {
  for (const el of bar.querySelectorAll(`.${TOPBAR_COLLAPSED_CLASS}`)) {
    el.classList.remove(TOPBAR_COLLAPSED_CLASS);
  }
  let steps = 0;
  for (const selector of order) {
    if (!overflows()) break;
    for (const el of bar.querySelectorAll(selector)) el.classList.add(TOPBAR_COLLAPSED_CLASS);
    steps += 1;
  }
  return steps;
}

/** Keeps a bar fitted as the window resizes and as its text changes
 *  (metrics tick, the prayer label counts down, a pill appears). */
export function initTopbarFit(
  bar: HTMLElement | null,
  order: readonly string[] = TOPBAR_COLLAPSE_ORDER,
): void {
  if (bar === null || typeof ResizeObserver === "undefined") return;
  let queued = false;
  const refit = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fitTopbar(bar, undefined, order);
    });
  };
  new ResizeObserver(refit).observe(bar);
  // `hidden` only: fitTopbar's own class changes must not re-trigger it.
  new MutationObserver(refit).observe(bar, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden"],
  });
  refit();
}
