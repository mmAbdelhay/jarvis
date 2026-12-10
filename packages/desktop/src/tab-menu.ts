import type { MenuItemConstructorOptions } from "electron";

// A workspace tab chip's native right-click menu (bug 2). The DOM popover it
// replaces had to be drawn under the hosted view's WebContentsView (which
// paints above the whole renderer, regardless of any popover's top layer),
// so opening it flashed the hosted view away and closed the menu right back
// — see views.ts's syncHostedView and desktop-only.ts's own handler for this
// channel. Pure, like app-menu.ts's appMenuTemplate: it returns a template
// rather than a Menu, so it can be read by a test that has no Electron and
// takes no BrowserWindow, screen position or IPC of its own.

export type TabMenuLabels = {
  rename: string;
  reload: string;
  close: string;
  plans: string;
};

export type TabMenuCallbacks = {
  onRename: () => void;
  onReload: () => void;
  onClose: () => void;
  onPlans: () => void;
};

export type TabMenuOptions = {
  /** Open in new window / Return to main window: appended after a separator
   *  for a tab that can go, left off for one that cannot. */
  popout?: { label: string; onClick: () => void };
  /** Task 8 fix round 1: a non-terminal tab has no plan panel to toggle —
   *  omitting the item entirely (rather than offering a Plans action that
   *  does nothing) is the caller's call, made from the tab's own kind.
   *  Defaults to true, so every existing caller keeps its four items. */
  showPlans?: boolean;
  /** Open a debug copy: a new debug tab at this page's address. Last, after
   *  its own separator, and only for a page that can be one. */
  debugCopy?: { label: string; onClick: () => void };
};

/** Rename / Reload / Close / Plans, in that order — the first three are the
 *  same order the old DOM popover's menuItem() calls built it in; Plans
 *  (Task 8) is appended rather than interleaved so it never shifts an
 *  existing item's position, and left out entirely when `options.showPlans`
 *  is false. */
export function tabMenuTemplate(
  labels: TabMenuLabels,
  callbacks: TabMenuCallbacks,
  options: TabMenuOptions = {},
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [
    { label: labels.rename, click: callbacks.onRename },
    { label: labels.reload, click: callbacks.onReload },
    { label: labels.close, click: callbacks.onClose },
  ];
  if (options.showPlans ?? true) {
    items.push({ label: labels.plans, click: callbacks.onPlans });
  }
  if (options.popout !== undefined) {
    items.push(
      { type: "separator" },
      { label: options.popout.label, click: options.popout.onClick },
    );
  }
  if (options.debugCopy !== undefined) {
    items.push(
      { type: "separator" },
      { label: options.debugCopy.label, click: options.debugCopy.onClick },
    );
  }
  return items;
}
