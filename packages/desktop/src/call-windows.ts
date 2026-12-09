// Beta 2: the call's own windows. A call lives in the main window's renderer (its peer
// connections, owner token and media permissions are all bound to it), so a pop-out or a
// picture-in-picture is NOT a second renderer: the main renderer opens an `about:blank`
// window with a fixed name and renders the call into it, and closing that window docks the
// call back. This module is what main allows to be opened that way, and how those windows
// are shaped. Nothing here imports electron.

export const CALL_WINDOW_NAME = "jarvis-call-window";
export const CALL_PIP_NAME = "jarvis-call-pip";

export type CallWindowKind = "popout" | "pip";

type BaseOptions = {
  show: false;
  backgroundColor: string;
  autoHideMenuBar: true;
  webPreferences: {
    sandbox: true;
    contextIsolation: true;
    nodeIntegration: false;
    /** A call's video and captions must not stall in a window that is not focused. */
    backgroundThrottling: false;
  };
} & Record<string, unknown>;

const base = (): BaseOptions => ({
  show: false,
  backgroundColor: "#0b0d12",
  autoHideMenuBar: true,
  webPreferences: {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    backgroundThrottling: false,
  },
});

export const POPOUT_SIZE = { width: 1100, height: 720, minWidth: 520, minHeight: 360 } as const;
export const PIP_SIZE = { width: 340, height: 212, minWidth: 240, minHeight: 150 } as const;

export type WindowOpenDecision =
  | { action: "deny" }
  | {
      action: "allow";
      kind: CallWindowKind;
      overrideBrowserWindowOptions: BaseOptions;
    };

/**
 * The only window.open the main window may do: `about:blank` under one of two fixed names.
 * (An anchor with that target could open the same empty window; it has no preload, no node
 * and no content, and the app's own CSP, so it can do nothing a tab could not.)
 */
export function decideWindowOpen(d: { url: string; frameName: string }): WindowOpenDecision {
  if (d.url !== "about:blank") return { action: "deny" };
  if (d.frameName === CALL_WINDOW_NAME) {
    return {
      action: "allow",
      kind: "popout",
      overrideBrowserWindowOptions: { ...base(), ...POPOUT_SIZE },
    };
  }
  if (d.frameName === CALL_PIP_NAME) {
    return {
      action: "allow",
      kind: "pip",
      overrideBrowserWindowOptions: {
        ...base(),
        ...PIP_SIZE,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        fullscreenable: false,
        maximizable: false,
        hasShadow: true,
      },
    };
  }
  return { action: "deny" };
}

/** What a created call window needs from Electron (BrowserWindow, narrowed). */
export type CallWindowLike = {
  setAlwaysOnTop(flag: boolean, level?: "floating"): void;
  setVisibleOnAllWorkspaces(
    flag: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
  showInactive(): void;
  show(): void;
  isDestroyed(): boolean;
  isFocused(): boolean;
  once(event: "ready-to-show", listener: () => void): unknown;
  webContents: {
    setWindowOpenHandler(h: () => { action: "deny" }): void;
    on(event: "will-navigate", h: (e: { preventDefault(): void }) => void): unknown;
  };
};

/** Locks a call window down and shows it: the PiP floats over every app without taking focus. */
export function prepareCallWindow(win: CallWindowLike, kind: CallWindowKind): void {
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  if (kind === "pip") {
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
  }
  win.once("ready-to-show", () => {
    if (win.isDestroyed()) return;
    if (kind === "pip") win.showInactive();
    else win.show();
  });
}

/** The call windows main knows of; Jarvis counts as focused while any of them is. */
export function createCallWindowSet(): {
  add(win: CallWindowLike, onClosed: (cb: () => void) => void): void;
  anyFocused(): boolean;
  all(): CallWindowLike[];
} {
  const wins = new Set<CallWindowLike>();
  return {
    add(win, onClosed) {
      wins.add(win);
      onClosed(() => wins.delete(win));
    },
    anyFocused: () => [...wins].some((w) => !w.isDestroyed() && w.isFocused()),
    all: () => [...wins].filter((w) => !w.isDestroyed()),
  };
}
