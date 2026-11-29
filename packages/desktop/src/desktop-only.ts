// The handlers that hold a BrowserWindow, the screen, a native dialog, a
// native menu or a hosted page's view. They can never run for a phone, nor
// in a headless core, so they are registered here rather than entering the
// transport-agnostic table, and `ElectronBoundChannel` in dispatch.ts keeps
// the table from accepting them.
import type { BrowserWindow, Dialog, MenuItemConstructorOptions, Screen } from "electron";
import { isDevToolsDock, type DevToolsDock } from "./browser-host.js";
import type { ElectronBoundChannel } from "./dispatch.js";
import type { ChangeResult, DaemonStatus } from "./daemon/mode.js";
import type { FileHandles } from "./file-handles.js";
import type { ReportedRect } from "./ipc.js";
import { MESSAGES } from "./messages.js";
import type { DesktopOnlyChannel } from "./remote-policy.js";
import type { MediaKinds, ScreenSource } from "./call-media.js";
import { tabMenuTemplate } from "./tab-menu.js";
import { toDeviceIndependent } from "./view-bounds.js";
import type { ViewReconciler } from "./view-reconciler.js";

// Only the one field displayScale() reads — the real Display carries 18
// more, none of which a test double should have to fabricate.
type DisplayMatch = Pick<ReturnType<Screen["getDisplayMatching"]>, "scaleFactor">;

// The intersection with DesktopOnlyChannel makes it a tsc error for an
// Electron-bound channel to be classified remote in remote-policy.ts.
export const ELECTRON_BOUND_CHANNELS: readonly (ElectronBoundChannel & DesktopOnlyChannel)[] = [
  "workspace:bounds",
  "workspace:devtoolsBounds",
  "workspace:devtoolsDockMenu",
  "workspace:tabMenu",
  "workspace:back",
  "workspace:forward",
  "workspace:reload",
  "workspace:devtools",
  "workspace:devtoolsDock",
  "workspace:visible",
  "workspace:hideAll",
  "workspace:pip",
  "dialog:pickFiles",
  "files:pick",
  "background:status",
  "background:setEnabled",
  "background:restart",
  "background:stopNow",
  "call:armMedia",
  "call:screenSources",
  "call:pickScreen",
];

export type DesktopOnlyDeps = {
  handle(
    channel: ElectronBoundChannel,
    listener: (event: unknown, ...args: unknown[]) => unknown,
  ): void; // ipcMain.handle
  window: BrowserWindow;
  screen: { getDisplayMatching(bounds: Parameters<Screen["getDisplayMatching"]>[0]): DisplayMatch };
  dialog: Pick<Dialog, "showOpenDialog">;
  buildMenu: (template: MenuItemConstructorOptions[]) => {
    popup(options: { window: BrowserWindow; x?: number; y?: number }): void;
  }; // Menu.buildFromTemplate
  /** The hosted pages. Tab state is the core's; these act on a page's view
   *  alone and change no tab. */
  views: Pick<
    ViewReconciler,
    | "setBounds"
    | "setDevToolsBounds"
    | "back"
    | "forward"
    | "reload"
    | "setDevTools"
    | "setDevToolsDock"
    | "setVisible"
    | "hideAll"
    | "requestPictureInPicture"
  >;
  chooseDock: (dock: DevToolsDock) => void; // broadcast.local("workspace:devtoolsDockChosen", dock)
  // Bug 2: the tab menu's own three items. Reload is workspace:reload's own
  // view call, and Close runs the dispatch table's workspace:close (main.ts
  // wires both) — this file duplicates none of that logic. Rename has nothing to run here at all: it only
  // tells the renderer which chip should start its own inline rename.
  reloadTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  startTabRename: (tabId: string) => void; // broadcast.local("workspace:tabRename", tabId)
  language: "ar" | "en";
  /** B1: picked files to send, by opaque handle (main.ts swaps it back in files:offer). */
  fileHandles: Pick<FileHandles, "remember">;
  /** Task 23: the background service (daemon/mode.ts, wired in main.ts). */
  background: {
    status(): Promise<DaemonStatus>;
    setEnabled(enabled: boolean): Promise<ChangeResult>;
    restart(): Promise<ChangeResult>;
    stopNow(): Promise<ChangeResult>;
  };
  /** B2: call-media.ts, bound to systemPreferences and desktopCapturer. */
  callMedia: {
    arm(kinds: MediaKinds): Promise<boolean>;
    sources(): Promise<ScreenSource[]>;
    pick(id: string): boolean;
  };
};

export function registerDesktopOnly(deps: DesktopOnlyDeps): void {
  // Which display the window is actually on: dragging Jarvis to a second
  // screen with a different scale changes the conversion below, and
  // getDisplayMatching answers for the screen the window occupies rather
  // than assuming the primary one.
  const displayScale = (): number =>
    deps.screen.getDisplayMatching(deps.window.getBounds()).scaleFactor;

  // The renderer measures in CSS pixels and a hosted view is placed in
  // device-independent pixels. Those agree only while the display is not
  // running a scaled resolution; converting against the window's own
  // content box is what keeps a page filling its slot on a display where
  // they do not. See view-bounds.ts.
  deps.handle("workspace:bounds", (_event, bounds) => {
    const rect = bounds as ReportedRect;
    return deps.views.setBounds(toDeviceIndependent(rect, rect.devicePixelRatio, displayScale()));
  });
  deps.handle("workspace:devtoolsBounds", (_event, bounds) => {
    const rect = bounds as ReportedRect;
    return deps.views.setDevToolsBounds(
      toDeviceIndependent(rect, rect.devicePixelRatio, displayScale()),
    );
  });
  // A native menu rather than one the renderer draws: it opens from the
  // address bar over the page, and a hosted page is a native view painted
  // above anything in the renderer's DOM. The choice goes back to the
  // renderer, which owns the layout and remembers it.
  deps.handle("workspace:devtoolsDockMenu", (_event, current) => {
    const item = (dock: DevToolsDock): MenuItemConstructorOptions => ({
      label: MESSAGES.devToolsDock(dock, deps.language),
      type: "radio",
      checked: current === dock,
      click: () => deps.chooseDock(dock),
    });
    deps
      .buildMenu([item("undocked"), item("left"), item("bottom"), item("right")])
      .popup({ window: deps.window });
  });
  // Bug 2: a chip's Rename/Reload/Close menu, native for the same reason
  // the DevTools dock menu above is — a hosted tab's WebContentsView paints
  // above the whole renderer, so a DOM popover drawn under it (the fix
  // syncHostedView carried before this) was invisible, and sinking the
  // hosted view to show it dismissed the popover in the same stroke. `x`
  // and `y` are the renderer's own clientX/clientY from the contextmenu
  // event, so the menu opens exactly where the user right-clicked rather
  // than wherever the cursor happens to be when this IPC round trip lands.
  deps.handle("workspace:tabMenu", (_event, tabId, x, y) => {
    if (typeof tabId !== "string") return;
    if (typeof x !== "number" || !Number.isFinite(x)) return;
    if (typeof y !== "number" || !Number.isFinite(y)) return;
    const template = tabMenuTemplate(
      {
        rename: MESSAGES.tabMenuRename(deps.language),
        reload: MESSAGES.tabMenuReload(deps.language),
        close: MESSAGES.tabMenuClose(deps.language),
      },
      {
        onRename: () => deps.startTabRename(tabId),
        onReload: () => deps.reloadTab(tabId),
        onClose: () => deps.closeTab(tabId),
      },
    );
    deps.buildMenu(template).popup({ window: deps.window, x: Math.round(x), y: Math.round(y) });
  });
  // What only a hosted page's own view can do. Every argument crosses an
  // untyped IPC boundary, so each is checked before it reaches a view.
  deps.handle("workspace:back", (_event, id) => {
    if (typeof id === "string") deps.views.back(id);
  });
  deps.handle("workspace:forward", (_event, id) => {
    if (typeof id === "string") deps.views.forward(id);
  });
  deps.handle("workspace:reload", (_event, id) => {
    if (typeof id === "string") deps.views.reload(id);
  });
  deps.handle("workspace:devtools", (_event, tabId, open) => {
    if (typeof tabId !== "string" || typeof open !== "boolean") return;
    deps.views.setDevTools(tabId, open);
  });
  deps.handle("workspace:devtoolsDock", (_event, dock) => {
    if (isDevToolsDock(dock)) deps.views.setDevToolsDock(dock);
  });
  deps.handle("workspace:visible", (_event, visible) => deps.views.setVisible(visible === true));
  deps.handle("workspace:hideAll", () => deps.views.hideAll());
  deps.handle("workspace:pip", (_event, tabId) => {
    if (typeof tabId === "string") deps.views.requestPictureInPicture(tabId);
  });
  // A native picker, for a multipart file field and for importing a
  // collection. Cancelling returns [] — it is not a failure.
  deps.handle("dialog:pickFiles", async (_event, options) => {
    const multiple = (options as { multiple?: boolean } | undefined)?.multiple === true;
    const result = await deps.dialog.showOpenDialog(deps.window, {
      properties: multiple ? ["openFile", "multiSelections"] : ["openFile"],
    });
    return result.canceled ? [] : result.filePaths;
  });
  // B1: a file to send in a chat. The path stays in this process; the renderer gets a handle.
  // The handle is bound to the asking window (its webContents id): only it can spend it.
  deps.handle("files:pick", async (event) => {
    const owner = (event as { sender?: { id?: unknown } } | undefined)?.sender?.id;
    if (typeof owner !== "number") return null;
    const result = await deps.dialog.showOpenDialog(deps.window, { properties: ["openFile"] });
    const path = result.canceled ? undefined : result.filePaths[0];
    return path === undefined ? null : deps.fileHandles.remember(path, owner);
  });
  // Task 23: "Keep Jarvis running in the background". The toggle's value
  // crosses an untyped boundary, so anything but a real boolean is refused.
  deps.handle("background:status", () => deps.background.status());
  deps.handle("background:setEnabled", async (_event, enabled): Promise<ChangeResult> => {
    if (typeof enabled !== "boolean") {
      return { ok: false, reason: "failed", detail: "enabled must be true or false" };
    }
    return deps.background.setEnabled(enabled);
  });
  deps.handle("background:restart", () => deps.background.restart());
  deps.handle("background:stopNow", () => deps.background.stopNow());
  // B2: the renderer calls these from a click handler only. Anything but the
  // exact shapes is refused.
  deps.handle("call:armMedia", async (_event, kinds) => {
    if (typeof kinds !== "object" || kinds === null) return false;
    const { audio, video } = kinds as Record<string, unknown>;
    if (typeof audio !== "boolean" || typeof video !== "boolean") return false;
    return deps.callMedia.arm({ audio, video });
  });
  deps.handle("call:screenSources", () => deps.callMedia.sources());
  deps.handle("call:pickScreen", (_event, input) => {
    const id = (input as { id?: unknown } | null | undefined)?.id;
    return typeof id === "string" && id.length <= 256 ? deps.callMedia.pick(id) : false;
  });
}
