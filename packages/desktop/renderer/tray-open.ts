// A tray menu item was clicked (src/tray.ts): main has brought the window forward, and this opens
// the item's page the way the window's own buttons do.
import type { TrayTarget } from "../src/tray.js";

export type TrayPages = {
  /** Leaves another machine's client, which covers every page of this one. */
  thisMachine(): void;
  people(): void;
  /** The Activity list, in the People view. */
  activity(): void;
  office(): void;
  settings(): void;
  /** Contact requests are answered there. */
  inbox(): void;
  /** The status dialog on Out of office. */
  outOfOffice(): void;
};

export function wireTrayOpen(
  api: { onTrayOpen?(cb: (a: { target: TrayTarget }) => void): void },
  pages: TrayPages,
): void {
  const steps = new Map<TrayTarget, (() => void)[]>([
    ["people", [pages.people]],
    // The list is placed against the People view's bell, which has to be on screen first.
    ["activity", [pages.people, pages.activity]],
    ["office", [pages.office]],
    ["settings", [pages.settings]],
    ["inbox", [pages.inbox]],
    ["out-of-office", [pages.outOfOffice]],
  ]);
  api.onTrayOpen?.(({ target }) => {
    const open = steps.get(target);
    if (open === undefined) return;
    pages.thisMachine();
    for (const step of open) step();
  });
}
