/**
 * Route switching for the whole window, and — the part that matters — the
 * single place that tells the main process whether the hosted browser view
 * may be on screen.
 *
 * A WebContentsView is a native child of the window, painted above the
 * renderer and positioned in window pixels. Nothing about CSS reaches it:
 * hiding #view-workspace leaves the page floating over the dashboard, the
 * Changes view and every overlay. So the visibility call lives *inside*
 * showView rather than beside its call sites, where the next route added
 * would forget it.
 */
export type ViewName = "dashboard" | "people" | "changes" | "session" | "workspace" | "settings";

const VIEWS: Record<ViewName, string> = {
  dashboard: "view-dashboard",
  people: "view-people",
  changes: "view-changes",
  session: "view-session",
  workspace: "view-workspace",
  settings: "view-settings",
};

const NAV: Record<ViewName, string> = {
  dashboard: "nav-dashboard",
  people: "nav-people",
  changes: "nav-changes",
  session: "nav-session",
  workspace: "nav-workspace",
  settings: "nav-settings",
};

let view: ViewName = "dashboard";

/** Things that depend on which route is up (the Room tab's "on screen" rule). Never removed. */
const viewListeners: Array<() => void> = [];
export function onViewChange(cb: () => void): void {
  viewListeners.push(cb);
}

export function currentView(): ViewName {
  return view;
}

export function showView(name: ViewName): void {
  view = name;

  for (const [candidate, id] of Object.entries(VIEWS) as [ViewName, string][]) {
    // The dashboard's fallback selector is kept from the original showView:
    // the smallest test harnesses lay down a .main without the id.
    const element =
      document.getElementById(id) ??
      (candidate === "dashboard"
        ? document.querySelector(
            ".main:not(.main--people):not(.main--changes):not(.main--session):not(.main--workspace):not(.main--settings)",
          )
        : null);
    if (element instanceof HTMLElement) element.hidden = candidate !== name;
  }

  for (const [candidate, id] of Object.entries(NAV) as [ViewName, string][]) {
    document.getElementById(id)?.classList.toggle("nav-btn--on", candidate === name);
  }

  syncHostedView();
  // One listener failing must not keep the rest from learning about the route change.
  for (const cb of viewListeners) {
    try {
      cb();
    } catch (error) {
      console.error(`view listener failed: ${String(error)}`);
    }
  }
}

/**
 * Modal DOM that must be seen over the hosted view (the Add person dialog, the Inbox sheet).
 * Each holds the view hidden while it is open; closing releases only its own hold.
 */
const overlayHolds = new Set<string>();

export function setHostedOverlay(name: string, open: boolean): void {
  if (open) overlayHolds.add(name);
  else overlayHolds.delete(name);
  syncHostedView();
}

export function syncHostedView(): void {
  // Optional-chained: several renderer test harnesses run with no bridge at
  // all, and a route change must not throw there.
  const historyOpen = document.getElementById("history-overlay")?.hasAttribute("hidden") === false;
  void window.jarvis?.setWorkspaceVisible?.(
    view === "workspace" && !historyOpen && overlayHolds.size === 0,
  );
}
