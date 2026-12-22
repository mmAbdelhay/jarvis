// A tray menu item was clicked (src/tray.ts): main has brought the window forward, and this opens
// the item's page the way the window's own buttons do.
import type { TrayTarget } from "../src/tray.js";

export type TrayPages = {
  people(): void;
  /** The Activity list, in the People view. */
  activity(): void;
  office(): void;
  settings(): void;
  /** The status dialog on Out of office. */
  outOfOffice(): void;
};

export function wireTrayOpen(
  api: { onTrayOpen?(cb: (a: { target: TrayTarget }) => void): void },
  pages: TrayPages,
): void {
  api.onTrayOpen?.(({ target }) => {
    switch (target) {
      case "people":
        pages.people();
        return;
      case "activity":
        // Its popover is placed against the People view's bell, which has to be on screen.
        pages.people();
        pages.activity();
        return;
      case "office":
        pages.office();
        return;
      case "settings":
        pages.settings();
        return;
      case "out-of-office":
        pages.outOfOffice();
    }
  });
}
