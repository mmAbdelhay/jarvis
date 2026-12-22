import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "./messages.js";
import { NEW_TAB_KINDS, newTabMenuTemplate, type NewTabKind } from "./new-tab-menu.js";

const labels = Object.fromEntries(
  NEW_TAB_KINDS.map((kind) => [kind, MESSAGES.newTabKind(kind, "en")]),
) as Record<NewTabKind, string>;

function click(item: unknown): void {
  (item as { click: () => void }).click();
}

describe("newTabMenuTemplate", () => {
  it("keeps the items in the order given, each choosing its own kind", () => {
    const choose = vi.fn();
    const items = newTabMenuTemplate(
      [{ kind: "web" }, { kind: "terminal" }, { kind: "api" }],
      labels,
      choose,
    );

    expect(items.map((item) => item.label)).toEqual(["Web page", "Terminal", "API"]);
    click(items[1]);
    expect(choose).toHaveBeenCalledExactlyOnceWith("terminal", undefined);
  });

  it("offers a submenu for two or more names, each passing its own", () => {
    const choose = vi.fn();
    const [item] = newTabMenuTemplate(
      [{ kind: "cluster", names: ["dev", "chaos"] }],
      labels,
      choose,
    );

    expect(item?.click).toBeUndefined();
    const submenu = item?.submenu as { label: string }[];
    expect(submenu.map((entry) => entry.label)).toEqual(["dev", "chaos"]);
    click(submenu[1]);
    expect(choose).toHaveBeenCalledExactlyOnceWith("cluster", "chaos");
  });

  // A native menu takes a single & for a shortcut's mark and leaves it out.
  it("shows an & in a name, and passes the name as it is", () => {
    const choose = vi.fn();
    const [item] = newTabMenuTemplate(
      [{ kind: "chat", names: ["R&D && ops", "dev"] }],
      labels,
      choose,
    );

    const submenu = item?.submenu as { label: string }[];
    expect(submenu[0]?.label).toBe("R&&D &&&& ops");
    click(submenu[0]);
    expect(choose).toHaveBeenCalledExactlyOnceWith("chat", "R&D && ops");
  });

  it("makes one name a plain item that passes that name", () => {
    const choose = vi.fn();
    const [item] = newTabMenuTemplate([{ kind: "editor", names: ["web"] }], labels, choose);

    expect(item?.label).toBe("Editor");
    expect(item?.submenu).toBeUndefined();
    click(item);
    expect(choose).toHaveBeenCalledExactlyOnceWith("editor", "web");
  });

  it.each([
    [3, "Room (3)"],
    [99, "Room (99)"],
    [100, "Room (99+)"],
    [0, "Room"],
  ])("labels %i unread as %s", (unread, label) => {
    const [item] = newTabMenuTemplate([{ kind: "room", unread }], labels, vi.fn());

    expect(item?.label).toBe(label);
  });

  it("names every kind in both languages", () => {
    for (const kind of NEW_TAB_KINDS) {
      expect(MESSAGES.newTabKind(kind, "ar")).not.toBe(MESSAGES.newTabKind(kind, "en"));
    }
  });
});
