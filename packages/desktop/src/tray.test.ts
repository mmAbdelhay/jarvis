import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { createTray, trayImage, trayMenu, type TrayActions } from "./tray.js";
import type { TrayState } from "./tray-state.js";

const EMPTY: TrayState = { chatUnread: 0, extraUnread: 0, requests: 0, working: 0, waiting: 0 };
const FULL: TrayState = {
  chatUnread: 1,
  extraUnread: 2,
  requests: 0,
  working: 2,
  waiting: 1,
  status: "busy",
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function actions() {
  return {
    focus: vi.fn(),
    open: vi.fn(),
    setStatus: vi.fn(async () => undefined),
    setDnd: vi.fn(async () => undefined),
    quit: vi.fn(),
  } satisfies TrayActions;
}

const names = (items: MenuItemConstructorOptions[]): (string | undefined)[] =>
  items.map((item) => (item.type === "separator" ? "---" : item.label));

function click(items: MenuItemConstructorOptions[], label: string): void {
  const all = items.flatMap((i) => [i, ...((i.submenu as MenuItemConstructorOptions[]) ?? [])]);
  const item = all.find((i) => i.label === label && i.click !== undefined);
  if (item === undefined) throw new Error(`no item ${label}`);
  (item.click as unknown as () => void)();
}

describe("tray image", () => {
  it("is the coloured logo on Linux and Windows, with a dot when unread", () => {
    for (const platform of ["linux", "win32"] as const) {
      expect(trayImage(platform, false, true)).toBe("normal");
      expect(trayImage(platform, true, true)).toBe("unread");
    }
  });
  it("is a template on macOS, and follows the theme when unread", () => {
    expect(trayImage("darwin", false, true)).toBe("template");
    expect(trayImage("darwin", true, false)).toBe("unread-light");
    expect(trayImage("darwin", true, true)).toBe("unread-dark");
  });
});

describe("tray menu", () => {
  it("has only what always applies when signed out with nothing going on", () => {
    expect(names(trayMenu(EMPTY, actions(), "en"))).toEqual([
      "Open Jarvis",
      "---",
      "Settings…",
      "---",
      "Quit Jarvis",
    ]);
  });

  it("has every item in order", () => {
    const menu = trayMenu(FULL, actions(), "en");
    expect(names(menu)).toEqual([
      "Open Jarvis",
      "3 unread",
      "2 working, 1 waiting for you",
      "---",
      "Set status",
      "Do not disturb",
      "Settings…",
      "---",
      "Quit Jarvis",
    ]);
    const statuses = menu[4]?.submenu as MenuItemConstructorOptions[];
    expect(statuses.map((s) => [s.label, s.type, s.checked])).toEqual([
      ["Available", "radio", false],
      ["Busy", "radio", true],
      ["Do not disturb", "radio", false],
      ["Be right back", "radio", false],
      ["Appear away", "radio", false],
      ["Appear offline", "radio", false],
      ["Out of office…", "radio", false],
    ]);
    expect(menu[5]).toMatchObject({ type: "checkbox", checked: false });
  });

  it("puts each status's own mark beside it", () => {
    const menu = trayMenu(FULL, actions(), "en", (status) => `icon:${status}`);
    const statuses = menu[4]?.submenu as MenuItemConstructorOptions[];
    expect(statuses.map((s) => s.icon)).toEqual([
      "icon:available",
      "icon:busy",
      "icon:dnd",
      "icon:brb",
      "icon:away",
      "icon:offline",
      "icon:ooo",
    ]);
  });

  it("checks both Do not disturb items together", () => {
    const menu = trayMenu({ ...FULL, status: "dnd" }, actions(), "en");
    const statuses = menu[4]?.submenu as MenuItemConstructorOptions[];
    expect(statuses.filter((s) => s.checked).map((s) => s.label)).toEqual(["Do not disturb"]);
    expect(menu[5]?.checked).toBe(true);
  });

  it("opens People for an unread chat, and the Activity list for anything else", () => {
    const a = actions();
    click(trayMenu({ ...EMPTY, chatUnread: 1 }, a, "en"), "1 unread");
    expect(a.open).toHaveBeenLastCalledWith("people");
    click(trayMenu({ ...EMPTY, extraUnread: 1 }, a, "en"), "1 unread");
    expect(a.open).toHaveBeenLastCalledWith("activity");
  });

  it("counts contact requests, and opens the Inbox when they are all there is", () => {
    const a = actions();
    click(trayMenu({ ...EMPTY, requests: 2 }, a, "en"), "2 unread");
    expect(a.open).toHaveBeenLastCalledWith("inbox");
    click(trayMenu({ ...EMPTY, requests: 1, extraUnread: 1 }, a, "en"), "2 unread");
    expect(a.open).toHaveBeenLastCalledWith("activity");
    click(trayMenu({ ...EMPTY, requests: 1, chatUnread: 1 }, a, "en"), "2 unread");
    expect(a.open).toHaveBeenLastCalledWith("people");
  });

  it("runs each item's own action", () => {
    const a = actions();
    const menu = trayMenu(FULL, a, "en");
    click(menu, "Open Jarvis");
    expect(a.focus).toHaveBeenCalledTimes(1);
    click(menu, "2 working, 1 waiting for you");
    expect(a.open).toHaveBeenLastCalledWith("office");
    click(menu, "Settings…");
    expect(a.open).toHaveBeenLastCalledWith("settings");
    click(menu, "Quit Jarvis");
    expect(a.quit).toHaveBeenCalledTimes(1);
  });

  it("sets a status at once, but opens the dialog for Out of office", () => {
    const a = actions();
    const menu = trayMenu(FULL, a, "en");
    click(menu, "Available");
    expect(a.setStatus).toHaveBeenCalledWith("available");
    a.setStatus.mockClear();
    // Already chosen: setting it again would restart it.
    click(menu, "Busy");
    click(menu, "Out of office…");
    expect(a.setStatus).not.toHaveBeenCalled();
    expect(a.open).toHaveBeenLastCalledWith("out-of-office");
  });

  it("switches Do not disturb on and off", () => {
    const a = actions();
    const box = (state: TrayState): void => {
      const boxes = trayMenu(state, a, "en").filter((i) => i.type === "checkbox");
      click(boxes, "Do not disturb");
    };
    box(FULL);
    expect(a.setDnd).toHaveBeenLastCalledWith(true);
    box({ ...FULL, status: "dnd" });
    expect(a.setDnd).toHaveBeenLastCalledWith(false);
  });

  it("caps a long unread count", () => {
    expect(names(trayMenu({ ...EMPTY, chatUnread: 100 }, actions(), "en"))[1]).toBe("99+ unread");
  });
});

function tray(
  over: { platform?: NodeJS.Platform; actions?: TrayActions; create?: () => never } = {},
) {
  let dark = false;
  let clicked: () => void = () => undefined;
  const native = {
    setImage: vi.fn(),
    setToolTip: vi.fn(),
    setMenu: vi.fn<(items: MenuItemConstructorOptions[]) => void>(),
    onClick: vi.fn((listener: () => void) => {
      clicked = listener;
    }),
    destroy: vi.fn(),
  };
  const create = vi.fn(over.create ?? (() => native));
  const log = vi.fn();
  const a = over.actions ?? actions();
  const t = createTray({
    platform: over.platform ?? "linux",
    language: "en",
    create,
    isDark: () => dark,
    statusIcon: (status) => `mark:${status}`,
    actions: a,
    log,
  });
  return {
    t,
    native,
    create,
    log,
    actions: a,
    click: () => clicked(),
    setDark: (on: boolean) => {
      dark = on;
    },
    menu: () => native.setMenu.mock.lastCall?.[0] ?? [],
  };
}

describe("tray", () => {
  it("draws the native menu with the status marks", () => {
    const w = tray();
    w.t.update(FULL);
    const statuses = w.menu()[4]?.submenu as MenuItemConstructorOptions[];
    expect(statuses[1]?.icon).toBe("mark:busy");
  });

  it("starts with the plain icon and a menu", () => {
    const w = tray();
    expect(w.create).toHaveBeenCalledWith("normal");
    expect(names(w.menu())[0]).toBe("Open Jarvis");
    expect(w.native.setToolTip).toHaveBeenLastCalledWith("Jarvis");
  });

  it("puts the dot on and says how many", () => {
    const w = tray();
    w.t.update({ ...EMPTY, extraUnread: 3 });
    expect(w.native.setImage).toHaveBeenLastCalledWith("unread");
    expect(w.native.setToolTip).toHaveBeenLastCalledWith("Jarvis: 3 unread");
    w.t.update(EMPTY);
    expect(w.native.setImage).toHaveBeenLastCalledWith("normal");
  });

  it("puts the dot on for a contact request alone", () => {
    const w = tray();
    w.t.update({ ...EMPTY, requests: 1 });
    expect(w.native.setImage).toHaveBeenLastCalledWith("unread");
  });

  it("keeps the dot during Do not disturb, and agents never light it", () => {
    const w = tray();
    w.t.update({ ...EMPTY, working: 1, waiting: 1 });
    expect(w.native.setImage).not.toHaveBeenCalled();
    w.t.update({ ...FULL, status: "dnd" });
    expect(w.native.setImage).toHaveBeenLastCalledWith("unread");
  });

  it("changes the menu and the image only when they differ", () => {
    const w = tray();
    w.t.update(FULL);
    const menus = w.native.setMenu.mock.calls.length;
    w.t.update({ ...FULL });
    expect(w.native.setMenu).toHaveBeenCalledTimes(menus);
    w.t.update({ ...FULL, chatUnread: 5 });
    expect(w.native.setMenu).toHaveBeenCalledTimes(menus + 1);
    expect(w.native.setImage).toHaveBeenCalledTimes(1);
  });

  it("follows the macOS theme while unread", () => {
    const w = tray({ platform: "darwin" });
    w.t.update(FULL);
    expect(w.native.setImage).toHaveBeenLastCalledWith("unread-light");
    w.setDark(true);
    w.t.themeChanged();
    expect(w.native.setImage).toHaveBeenLastCalledWith("unread-dark");
  });

  it.each(["Available", "Do not disturb"])(
    "puts the real check marks back when %s could not be set",
    async (label) => {
      const a = actions();
      const refuse = async (): Promise<never> => {
        throw new Error("refused");
      };
      const w = tray({ actions: { ...a, setStatus: refuse, setDnd: refuse } });
      w.t.update(FULL);
      const menus = w.native.setMenu.mock.calls.length;
      click(w.menu(), label);
      await settle();
      expect(w.log).toHaveBeenCalledTimes(1);
      expect(w.native.setMenu).toHaveBeenCalledTimes(menus + 1);
      const statuses = w.menu()[4]?.submenu as MenuItemConstructorOptions[];
      expect(statuses.find((s) => s.checked)?.label).toBe("Busy");
    },
  );

  it("puts the real check mark back when Out of office only opened its dialog", async () => {
    const w = tray();
    w.t.update(FULL);
    const menus = w.native.setMenu.mock.calls.length;
    click(w.menu(), "Out of office…");
    await settle();
    expect(w.native.setMenu).toHaveBeenCalledTimes(menus + 1);
  });

  it("opens Jarvis on a click on Windows only", () => {
    const win = tray({ platform: "win32" });
    win.click();
    expect(win.actions.focus).toHaveBeenCalledTimes(1);
    for (const platform of ["linux", "darwin"] as const) {
      const w = tray({ platform });
      w.click();
      expect(w.actions.focus).not.toHaveBeenCalled();
    }
  });

  it("runs without an icon when the system refuses one", () => {
    const w = tray({
      create: () => {
        throw new Error("no tray");
      },
    });
    expect(w.log).toHaveBeenCalledTimes(1);
    w.t.update(FULL);
    w.t.themeChanged();
    w.t.destroy();
    expect(w.log).toHaveBeenCalledTimes(1);
  });

  it("touches nothing after it is destroyed", async () => {
    const w = tray();
    w.t.update(FULL);
    const menu = w.menu();
    w.t.destroy();
    w.t.destroy();
    expect(w.native.destroy).toHaveBeenCalledTimes(1);
    w.native.setMenu.mockClear();
    w.native.setImage.mockClear();
    w.native.setToolTip.mockClear();
    w.t.update(EMPTY);
    w.t.themeChanged();
    click(menu, "Out of office…");
    await settle();
    expect(w.native.setMenu).not.toHaveBeenCalled();
    expect(w.native.setImage).not.toHaveBeenCalled();
    expect(w.native.setToolTip).not.toHaveBeenCalled();
  });
});
