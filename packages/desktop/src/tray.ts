// The tray icon: a dot when something is unread, and a menu. What it shows is tray-state.ts's
// answer; main.ts binds the native Tray, so nothing here imports electron at run time.
//
// It lives as long as the main window: closing that window quits the app, and the icon goes with
// it. A system that refuses an icon costs one log line, and Jarvis runs without it.
import type { MenuItemConstructorOptions } from "electron";
import { CHOSEN_STATUSES, type ChosenStatus } from "./core/collab-status.js";
import { errorMessage, MESSAGES } from "./messages.js";
import type { TrayState } from "./tray-state.js";

/** The page a menu item opens. */
export type TrayTarget = "people" | "activity" | "office" | "settings" | "inbox" | "out-of-office";

/** A macOS template image has no colours, so its unread one is a normal image per theme. */
export type TrayImage = "normal" | "unread" | "template" | "unread-light" | "unread-dark";

export type TrayActions = {
  /** Shows, restores and focuses the main window. */
  focus(): void;
  /** The same, on that page. */
  open(target: TrayTarget): void;
  setStatus(status: ChosenStatus): Promise<unknown>;
  setDnd(on: boolean): Promise<unknown>;
  quit(): void;
};

export type NativeTray = {
  setImage(image: TrayImage): void;
  setToolTip(text: string): void;
  setMenu(items: MenuItemConstructorOptions[]): void;
  onClick(listener: () => void): void;
  destroy(): void;
};

/** The coloured mark of a status, as the app's own status menu draws it. */
type StatusIcon = (status: ChosenStatus) => NonNullable<MenuItemConstructorOptions["icon"]>;

const unreadOf = (state: TrayState): number =>
  state.chatUnread + state.extraUnread + state.requests;

export function trayImage(platform: NodeJS.Platform, unread: boolean, dark: boolean): TrayImage {
  if (platform !== "darwin") return unread ? "unread" : "normal";
  if (!unread) return "template";
  return dark ? "unread-dark" : "unread-light";
}

export function trayMenu(
  state: TrayState,
  actions: TrayActions,
  language: "ar" | "en",
  statusIcon?: StatusIcon,
): MenuItemConstructorOptions[] {
  const T = MESSAGES.tray(language);
  const S = MESSAGES.statusUi(language);
  const labels: Record<ChosenStatus, string> = {
    available: S.available,
    busy: S.busy,
    dnd: S.dnd,
    brb: S.brb,
    away: S.appearAway,
    offline: S.appearOffline,
    ooo: T.outOfOffice,
  };
  const { status, working, waiting } = state;
  const unread = unreadOf(state);
  const items: MenuItemConstructorOptions[] = [{ label: T.open, click: () => actions.focus() }];
  if (unread > 0) {
    // People and the Activity list both show a waiting request too; the Inbox is where it is answered.
    const target: TrayTarget =
      state.chatUnread > 0 ? "people" : state.extraUnread > 0 ? "activity" : "inbox";
    items.push({ label: T.unread(unread), click: () => actions.open(target) });
  }
  if (working + waiting > 0) {
    items.push({ label: T.agents(working, waiting), click: () => actions.open("office") });
  }
  items.push({ type: "separator" });
  if (status !== undefined) {
    items.push(
      {
        label: T.setStatus,
        submenu: CHOSEN_STATUSES.map((choice) => ({
          label: labels[choice],
          type: "radio" as const,
          checked: choice === status,
          ...(statusIcon === undefined ? {} : { icon: statusIcon(choice) }),
          click: () => {
            // Its end date and automatic reply are the dialog's.
            if (choice === "ooo") actions.open("out-of-office");
            else if (choice !== status) void actions.setStatus(choice);
          },
        })),
      },
      {
        label: S.dnd,
        type: "checkbox",
        checked: status === "dnd",
        click: () => void actions.setDnd(status !== "dnd"),
      },
    );
  }
  items.push(
    { label: T.settings, click: () => actions.open("settings") },
    { type: "separator" },
    { label: T.quit, click: () => actions.quit() },
  );
  return items;
}

export function createTray(deps: {
  platform: NodeJS.Platform;
  language: "ar" | "en";
  /** Creates the native icon. May throw. */
  create(image: TrayImage): NativeTray;
  /** The system theme is dark (macOS picks the unread image with it). */
  isDark(): boolean;
  statusIcon: StatusIcon;
  actions: TrayActions;
  log(line: string): void;
}): { update(state: TrayState): void; themeChanged(): void; destroy(): void } {
  let state: TrayState = { chatUnread: 0, extraUnread: 0, requests: 0, working: 0, waiting: 0 };
  let native: NativeTray | undefined;
  const imageNow = (): TrayImage => trayImage(deps.platform, unreadOf(state) > 0, deps.isDark());
  let image = imageNow();

  const drawImage = (): void => {
    const next = imageNow();
    if (next === image) return;
    image = next;
    native?.setImage(next);
  };
  // A click moves the system's own check mark; drawing the menu again puts the real one back.
  const drawMenu = (): void =>
    native?.setMenu(trayMenu(state, actions, deps.language, deps.statusIcon));
  const drawToolTip = (): void =>
    native?.setToolTip(MESSAGES.tray(deps.language).tooltip(unreadOf(state)));

  const orRestore = async (change: () => Promise<unknown>): Promise<void> => {
    try {
      await change();
    } catch (error) {
      deps.log(`tray: status not changed: ${errorMessage(error)}`);
      drawMenu();
    }
  };
  const actions: TrayActions = {
    ...deps.actions,
    open(target) {
      deps.actions.open(target);
      if (target === "out-of-office") drawMenu();
    },
    setStatus: (status) => orRestore(() => deps.actions.setStatus(status)),
    setDnd: (on) => orRestore(() => deps.actions.setDnd(on)),
  };

  try {
    native = deps.create(image);
    if (deps.platform === "win32") native.onClick(() => deps.actions.focus());
    drawMenu();
    drawToolTip();
  } catch (error) {
    native = undefined;
    deps.log(`tray: no icon: ${errorMessage(error)}`);
  }

  return {
    update(next) {
      if (JSON.stringify(next) === JSON.stringify(state)) return;
      state = next;
      drawImage();
      drawMenu();
      drawToolTip();
    },
    themeChanged: drawImage,
    destroy() {
      const gone = native;
      native = undefined;
      gone?.destroy();
    },
  };
}
