// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { createPipView } from "./call-pip.js";
import {
  type CallWin,
  createPresenter,
  DOCKED,
  type PipView,
  readPipPrefs,
  step,
  writePipPrefs,
} from "./call-popout.js";

// A plain in-memory localStorage (this jsdom has none).
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  clear: () => store.clear(),
});

const inCall = { autoPip: true, inCall: true };

describe("step", () => {
  it("pops out and docks", () => {
    const popped = step(DOCKED, { t: "popout" }, inCall);
    expect(popped.mode).toBe("popped");
    expect(step(popped, { t: "dock" }, inCall)).toEqual(DOCKED);
    expect(step(popped, { t: "closed" }, inCall)).toEqual(DOCKED);
  });

  it("does nothing outside a call", () => {
    const o = { autoPip: true, inCall: false };
    expect(step(DOCKED, { t: "popout" }, o)).toEqual(DOCKED);
    expect(step(DOCKED, { t: "pip" }, o)).toEqual(DOCKED);
    expect(step(DOCKED, { t: "appFocus", focused: false }, o)).toEqual(DOCKED);
  });

  it("floats when Jarvis loses focus and returns when it is back (auto only)", () => {
    const away = step(DOCKED, { t: "appFocus", focused: false }, inCall);
    expect(away).toEqual({ mode: "pip", auto: true });
    expect(step(away, { t: "appFocus", focused: true }, inCall)).toEqual(DOCKED);
    const manual = step(DOCKED, { t: "pip" }, inCall);
    expect(manual).toEqual({ mode: "pip", auto: false });
    expect(step(manual, { t: "appFocus", focused: true }, inCall)).toEqual(manual);
  });

  it("respects the setting and never PiPs over a pop-out", () => {
    expect(
      step(DOCKED, { t: "appFocus", focused: false }, { autoPip: false, inCall: true }),
    ).toEqual(DOCKED);
    const popped = step(DOCKED, { t: "popout" }, inCall);
    expect(step(popped, { t: "appFocus", focused: false }, inCall)).toEqual(popped);
    expect(step(popped, { t: "pip" }, inCall)).toEqual(popped);
  });

  it("a click on PiP while an automatic one is up makes it stay", () => {
    const auto = step(DOCKED, { t: "appFocus", focused: false }, inCall);
    const kept = step(auto, { t: "pip", auto: false }, inCall);
    expect(kept.mode).toBe("pip");
  });

  it("pop-out replaces a PiP; the call ending closes everything", () => {
    const pip = step(DOCKED, { t: "pip" }, inCall);
    expect(step(pip, { t: "popout" }, inCall).mode).toBe("popped");
    expect(step(pip, { t: "callEnded" }, inCall)).toEqual(DOCKED);
  });
});

class FakeWin {
  closed = false;
  document = document.implementation.createHTMLDocument("t");
  handlers: Record<string, () => void> = {};
  focus = vi.fn();
  close = vi.fn(() => {
    this.closed = true;
  });
  addEventListener(name: string, cb: () => void): void {
    this.handlers[name] = cb;
  }
}

function setup(over: { inCall?: boolean; pip?: PipView | undefined } = {}) {
  document.body.replaceChildren();
  const main = document.createElement("div");
  const root = document.createElement("div");
  const after = document.createElement("div");
  main.append(root, after);
  document.body.append(main);
  const wins: Record<string, FakeWin> = {};
  const modes: string[] = [];
  const pipView: PipView = over.pip ?? { mount: vi.fn(), update: vi.fn(), unmount: vi.fn() };
  let polls: (() => void) | undefined;
  const p = createPresenter({
    root,
    open: (name) => {
      const w = new FakeWin();
      wins[name] = w;
      return w as unknown as CallWin;
    },
    autoPip: () => true,
    inCall: () => over.inCall !== false,
    title: () => "Call with @a",
    makePip: () => pipView,
    onChange: (s) => modes.push(s.mode),
    onRefused: vi.fn(),
    setInterval: (fn) => {
      polls = fn;
      return 1 as never;
    },
    clearInterval: () => {
      polls = undefined;
    },
  });
  return { p, root, main, after, wins, modes, pipView, poll: () => polls?.() };
}

describe("presenter", () => {
  it("moves the call UI into the pop-out window and back to where it was", () => {
    const t = setup();
    t.p.popOut();
    const win = t.wins["jarvis-call-window"] as FakeWin;
    expect(win.document.body.contains(t.root)).toBe(true);
    expect(win.document.title).toBe("Call with @a");
    expect(win.document.documentElement.classList.contains("call-popped")).toBe(true);
    expect(t.p.state().mode).toBe("popped");
    t.p.dock();
    expect(win.close).toHaveBeenCalled();
    expect(t.main.firstElementChild).toBe(t.root);
    expect(t.root.nextElementSibling).toBe(t.after);
    expect(t.modes).toEqual(["popped", "docked"]);
  });

  it("docks the call back when the user closes the window (pagehide or a closed poll)", () => {
    const t = setup();
    t.p.popOut();
    (t.wins["jarvis-call-window"] as FakeWin).handlers["pagehide"]?.();
    expect(t.p.state().mode).toBe("docked");
    expect(t.main.firstElementChild).toBe(t.root);

    t.p.popOut();
    (t.wins["jarvis-call-window"] as FakeWin).closed = true;
    t.poll();
    expect(t.p.state().mode).toBe("docked");
  });

  it("opens the PiP window with the view, closes it on blur-return, keeps a manual one", () => {
    const t = setup();
    t.p.appFocus(false);
    const win = t.wins["jarvis-call-pip"] as FakeWin;
    expect(t.pipView.mount).toHaveBeenCalledWith(win);
    expect(t.p.state()).toEqual({ mode: "pip", auto: true });
    t.p.appFocus(true);
    expect(win.close).toHaveBeenCalled();
    expect(t.pipView.unmount).toHaveBeenCalled();
    expect(t.p.state().mode).toBe("docked");
    t.p.pip(false);
    t.p.appFocus(true);
    expect(t.p.state().mode).toBe("pip");
  });

  it("stays docked when the window is refused", () => {
    const refused = vi.fn();
    document.body.replaceChildren();
    const root = document.createElement("div");
    document.body.append(root);
    const p = createPresenter({
      root,
      open: () => null,
      autoPip: () => true,
      inCall: () => true,
      title: () => "",
      makePip: () => ({ mount: vi.fn(), update: vi.fn(), unmount: vi.fn() }),
      onChange: vi.fn(),
      onRefused: refused,
    });
    p.popOut();
    expect(p.state().mode).toBe("docked");
    expect(refused).toHaveBeenCalled();
  });

  it("the call ending closes the windows and returns the UI", () => {
    const t = setup();
    t.p.popOut();
    t.p.callEnded();
    expect(t.p.state().mode).toBe("docked");
    expect(t.main.firstElementChild).toBe(t.root);
  });

  it("focusWindow only works with a window", () => {
    const t = setup();
    expect(t.p.focusWindow()).toBe(false);
    t.p.popOut();
    expect(t.p.focusWindow()).toBe(true);
  });
});

describe("prefs", () => {
  afterEach(() => localStorage.clear());
  it("defaults to automatic and persists the choice", () => {
    expect(readPipPrefs()).toEqual({ auto: true });
    writePipPrefs({ auto: false });
    expect(readPipPrefs()).toEqual({ auto: false });
  });
  it("survives a broken store", () => {
    localStorage.setItem("jarvis.call.pip", "{");
    expect(readPipPrefs()).toEqual({ auto: true });
  });
});

describe("pip view", () => {
  function build() {
    const toggleMic = vi.fn();
    const toggleCam = vi.fn();
    const hangup = vi.fn();
    const dock = vi.fn();
    let caption: { name: string; text: string } | undefined;
    const view = createPipView(MESSAGES.callExtrasUi("en").pip, {
      speaker: () => ({ label: "@gaber", stream: null, showVideo: false }),
      self: () => ({ stream: null, showVideo: false }),
      caption: () => caption,
      mic: () => true,
      cam: () => false,
      labels: {
        mute: "Mute",
        unmute: "Unmute",
        cameraOff: "Camera off",
        cameraOn: "Camera on",
        hangUp: "Hang up",
      },
      toggleMic,
      toggleCam,
      hangup,
      dock,
    });
    const win = new FakeWin();
    view.mount(win as unknown as CallWin);
    return {
      view,
      win,
      toggleMic,
      toggleCam,
      hangup,
      dock,
      setCaption: (c: typeof caption) => (caption = c),
    };
  }

  it("shows the speaker, labels the three buttons and acts on them", () => {
    const t = build();
    const d = t.win.document;
    expect(d.querySelector(".call-pip-name")?.textContent).toBe("@gaber");
    d.querySelector<HTMLButtonElement>('[aria-label="Mute"]')?.click();
    d.querySelector<HTMLButtonElement>('[aria-label="Camera on"]')?.click();
    d.querySelector<HTMLButtonElement>('[aria-label="Hang up"]')?.click();
    expect(t.toggleMic).toHaveBeenCalled();
    expect(t.toggleCam).toHaveBeenCalled();
    expect(t.hangup).toHaveBeenCalled();
    expect(t.dock).not.toHaveBeenCalled();
  });

  it("goes back to the full call on a double-click or Enter, not on a button double-click", () => {
    const t = build();
    const box = t.win.document.querySelector(".call-pip") as HTMLElement;
    box.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(t.dock).toHaveBeenCalledTimes(1);
    t.win.document
      .querySelector("button")
      ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(t.dock).toHaveBeenCalledTimes(1);
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(t.dock).toHaveBeenCalledTimes(2);
  });

  it("shows the latest caption with textContent only", () => {
    const t = build();
    t.setCaption({ name: "@gaber", text: "<img src=x onerror=1>" });
    t.view.update();
    const c = t.win.document.querySelector(".call-pip-caption") as HTMLElement;
    expect(c.hidden).toBe(false);
    expect(c.querySelector("img")).toBeNull();
    expect(c.textContent).toContain("<img");
    t.setCaption(undefined);
    t.view.update();
    expect(c.hidden).toBe(true);
  });
});
