import type { MenuItemConstructorOptions } from "electron";

// The project tree's "+" menu. Native for the same reason tab-menu.ts is: a
// hosted page is a view painted over all of the renderer's HTML, so a DOM
// menu wider than the column would be hidden behind it. Pure, so it can be
// tested with no Electron.

export const NEW_TAB_KINDS = [
  "agent",
  "claude",
  "terminal",
  "editor",
  "room",
  "database",
  "api",
  "changes",
  "cluster",
  "docker",
  "chat",
  "web",
] as const;

export type NewTabKind = (typeof NEW_TAB_KINDS)[number];
export type NewTabItem = {
  kind: NewTabKind;
  names?: string[];
  unread?: number;
};
export type NewTabChoice = { project: string; kind: NewTabKind; name?: string };

/** A native menu takes one "&" for a shortcut's mark and leaves it out; two are
 *  shown as one, on macOS too (Electron strips them there itself). */
function menuText(name: string): string {
  return name.replaceAll("&", "&&");
}

/** One row per item, in the order given: what a project has is the caller's to know. */
export function newTabMenuTemplate(
  items: readonly NewTabItem[],
  labels: Record<NewTabKind, string>,
  choose: (kind: NewTabKind, name?: string) => void,
): MenuItemConstructorOptions[] {
  return items.map(({ kind, names = [], unread = 0 }) => {
    const label =
      unread > 0 ? `${labels[kind]} (${unread > 99 ? "99+" : String(unread)})` : labels[kind];
    if (names.length > 1) {
      return {
        label,
        submenu: names.map((name) => ({
          label: menuText(name),
          click: () => choose(kind, name),
        })),
      };
    }
    return { label, click: () => choose(kind, names[0]) };
  });
}
