// The bottom status bar (#statusbar, design/collab/beta2/collab-settings.html): the machine facts
// that used to crowd the topbar. Its controls keep their own modules (renderMetrics in app.ts,
// remote-status.ts, topbar-status.ts, prayer.ts, screenshot-button.ts, keep-awake.ts); this only
// keeps the bar fitted and the hosted view clear of it.
//
// The hosted workspace page is native and positioned in window pixels from #workspace-page's
// rectangle (workspace.ts reportWorkspaceBounds). The bar is a flex item of #app after every
// route, so that rectangle already ends above it; but nothing re-measures the slot when the bar
// itself appears, disappears (page full screen) or changes height, so its size changes report too.
import { STATUSBAR_COLLAPSE_ORDER, initTopbarFit } from "./topbar-fit.js";
import { reportWorkspaceBounds } from "./workspace.js";

export function initStatusbar(
  bar: HTMLElement | null,
  report: () => void = reportWorkspaceBounds,
): void {
  if (bar === null) return;
  initTopbarFit(bar, STATUSBAR_COLLAPSE_ORDER);
  if (typeof ResizeObserver !== "undefined") {
    let lastHeight: number | undefined;
    new ResizeObserver(() => {
      const height = bar.getBoundingClientRect().height;
      if (height === lastHeight) return;
      lastHeight = height;
      report();
    }).observe(bar);
  }
  // After the first layout with the bar in it.
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => report());
  else report();
}
