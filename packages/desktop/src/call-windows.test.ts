import { describe, expect, it, vi } from "vitest";
import { createAppFocusWatch } from "./app-focus.js";
import {
  CALL_PIP_NAME,
  CALL_WINDOW_NAME,
  type CallWindowLike,
  createCallWindowSet,
  decideWindowOpen,
  prepareCallWindow,
} from "./call-windows.js";

describe("decideWindowOpen", () => {
  it("allows only about:blank under the two call names", () => {
    expect(decideWindowOpen({ url: "about:blank", frameName: CALL_WINDOW_NAME })).toMatchObject({
      action: "allow",
      kind: "popout",
    });
    expect(decideWindowOpen({ url: "about:blank", frameName: CALL_PIP_NAME })).toMatchObject({
      action: "allow",
      kind: "pip",
    });
    expect(decideWindowOpen({ url: "https://evil.example", frameName: CALL_WINDOW_NAME })).toEqual({
      action: "deny",
    });
    expect(decideWindowOpen({ url: "about:blank", frameName: "other" })).toEqual({
      action: "deny",
    });
    expect(decideWindowOpen({ url: "about:blank", frameName: "" })).toEqual({ action: "deny" });
    expect(decideWindowOpen({ url: "file:///etc/passwd", frameName: CALL_PIP_NAME })).toEqual({
      action: "deny",
    });
  });

  it("gives both windows a sandboxed, node-less renderer with no preload", () => {
    for (const name of [CALL_WINDOW_NAME, CALL_PIP_NAME]) {
      const d = decideWindowOpen({ url: "about:blank", frameName: name });
      if (d.action !== "allow") throw new Error("denied");
      const prefs = d.overrideBrowserWindowOptions.webPreferences;
      expect(prefs).toMatchObject({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      });
      expect(prefs).not.toHaveProperty("preload");
    }
  });

  it("makes the PiP frameless, always on top and small", () => {
    const d = decideWindowOpen({ url: "about:blank", frameName: CALL_PIP_NAME });
    if (d.action !== "allow") throw new Error("denied");
    expect(d.overrideBrowserWindowOptions).toMatchObject({
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
    });
    expect(d.overrideBrowserWindowOptions["width"]).toBeLessThan(500);
  });
});

function fakeWindow() {
  const handlers: Record<string, () => void> = {};
  const win = {
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(),
    show: vi.fn(),
    isDestroyed: () => false,
    isFocused: () => false,
    once: (event: string, cb: () => void) => {
      handlers[event] = cb;
    },
    webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn() },
  };
  return { win: win as unknown as CallWindowLike & typeof win, handlers };
}

describe("prepareCallWindow", () => {
  it("floats the PiP over every workspace and shows it without stealing focus", () => {
    const { win, handlers } = fakeWindow();
    prepareCallWindow(win, "pip");
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating");
    expect(win.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ visibleOnFullScreen: true }),
    );
    handlers["ready-to-show"]?.();
    expect(win.showInactive).toHaveBeenCalled();
    expect(win.show).not.toHaveBeenCalled();
  });

  it("shows a pop-out normally and never floats it", () => {
    const { win, handlers } = fakeWindow();
    prepareCallWindow(win, "popout");
    expect(win.setAlwaysOnTop).not.toHaveBeenCalled();
    handlers["ready-to-show"]?.();
    expect(win.show).toHaveBeenCalled();
  });

  it("denies popups and navigation from the call window", () => {
    const { win } = fakeWindow();
    prepareCallWindow(win, "popout");
    const handler = win.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as () => unknown;
    expect(handler()).toEqual({ action: "deny" });
    const nav = win.webContents.on.mock.calls.find((c) => c[0] === "will-navigate")?.[1] as (e: {
      preventDefault(): void;
    }) => void;
    const preventDefault = vi.fn();
    nav({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
  });
});

describe("createCallWindowSet", () => {
  it("tracks focus across windows and forgets closed ones", () => {
    const set = createCallWindowSet();
    let focused = false;
    const { win } = fakeWindow();
    (win as { isFocused: () => boolean }).isFocused = () => focused;
    let closed = (): void => {};
    set.add(win, (cb) => {
      closed = cb;
    });
    expect(set.anyFocused()).toBe(false);
    focused = true;
    expect(set.anyFocused()).toBe(true);
    closed();
    expect(set.all()).toEqual([]);
  });
});

describe("createAppFocusWatch", () => {
  function harness() {
    let focused = true;
    let away = false;
    const sent: boolean[] = [];
    let queued: (() => void) | undefined;
    const watch = createAppFocusWatch({
      anyFocused: () => focused,
      mainAway: () => away,
      send: (f) => sent.push(f),
      schedule: (fn) => {
        queued = fn;
        return () => {
          if (queued === fn) queued = undefined;
        };
      },
    });
    return {
      watch,
      sent,
      set: (f: boolean, a = false) => {
        focused = f;
        away = a;
        watch.poke();
      },
      flush: () => {
        const q = queued;
        queued = undefined;
        q?.();
      },
    };
  }

  it("reports only changes, after the debounce", () => {
    const h = harness();
    h.set(false);
    h.set(true); // hopped between two of our windows: nothing to report
    h.flush();
    expect(h.sent).toEqual([]);
    h.set(false);
    h.flush();
    expect(h.sent).toEqual([false]);
    h.flush();
    h.set(true);
    h.flush();
    expect(h.sent).toEqual([false, true]);
  });

  it("counts a minimized main window as away even while a call window has focus", () => {
    const h = harness();
    h.set(true, true);
    h.flush();
    expect(h.sent).toEqual([false]);
  });
});
