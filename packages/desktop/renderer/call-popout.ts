// Beta 2: where the live call is shown. It lives in the main renderer (its peer connections,
// owner token and media permissions are bound to it), so the other places are windows the main
// renderer opens itself (about:blank under a fixed name, allowed by main's call-windows.ts) and
// draws the call into:
//   docked  the call UI in the main window (the default, and where it returns to);
//   popped  the whole call UI moved into a window of its own; the main window keeps a pill;
//   pip     a small always-on-top window with the speaker, my camera, captions and three buttons;
//           the full call UI stays docked in the main window behind it.
// The transitions are pure (`step`); the presenter does the window and DOM work.

import { CALL_PIP_NAME, CALL_WINDOW_NAME } from "../src/call-windows.js";

export type PresentMode = "docked" | "popped" | "pip";
export type PresentState = {
  mode: PresentMode /** The PiP opened by itself (leaving Jarvis). */;
  auto: boolean;
};

export type PresentEvent =
  | { t: "popout" }
  | { t: "dock" }
  /** The call window or PiP was closed by the user (or main). */
  | { t: "closed" }
  | { t: "pip"; auto?: boolean }
  | { t: "appFocus"; focused: boolean }
  | { t: "callEnded" };

export type PresentOptions = { autoPip: boolean; inCall: boolean };

export const DOCKED: PresentState = { mode: "docked", auto: false };

export function step(s: PresentState, e: PresentEvent, o: PresentOptions): PresentState {
  switch (e.t) {
    case "popout":
      return o.inCall ? { mode: "popped", auto: false } : s;
    case "dock":
    case "closed":
    case "callEnded":
      return s.mode === "docked" ? s : DOCKED;
    case "pip":
      // From the pop-out the call is already in a window of its own.
      if (!o.inCall || s.mode === "popped") return s;
      return {
        mode: "pip",
        auto: e.auto === true && s.mode !== "pip" ? true : s.auto && s.mode === "pip",
      };
    case "appFocus":
      if (!e.focused) {
        if (s.mode === "docked" && o.autoPip && o.inCall) return { mode: "pip", auto: true };
        return s;
      }
      // Back in Jarvis: an automatic PiP goes away; one opened by a click stays.
      return s.mode === "pip" && s.auto ? DOCKED : s;
  }
}

// ---- the setting (per computer) ----

const PIP_KEY = "jarvis.call.pip";

export type PipPrefs = { auto: boolean };

export function readPipPrefs(): PipPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(PIP_KEY) ?? "{}") as Record<string, unknown>;
    return { auto: v["auto"] !== false };
  } catch {
    return { auto: true };
  }
}

export function writePipPrefs(p: PipPrefs): void {
  try {
    localStorage.setItem(PIP_KEY, JSON.stringify({ auto: p.auto }));
  } catch {
    // Not remembered.
  }
}

// ---- the windows ----

/** What the presenter keeps of a window it opened (Window, narrowed). */
export type CallWin = Pick<Window, "document" | "closed" | "close" | "focus" | "addEventListener"> &
  Partial<Pick<Window, "moveTo" | "screenX" | "screenY">>;

/** The small window's content: built for one document, refreshed as the call changes. */
export type PipView = {
  mount(win: CallWin): void;
  update(): void;
  unmount(): void;
};

export type PresenterDeps = {
  /** The element that holds the call UI (moved into the pop-out and back). */
  root: HTMLElement;
  /** window.open("about:blank", name); null when refused. */
  open(name: string): CallWin | null;
  autoPip(): boolean;
  inCall(): boolean;
  /** The pop-out's title, e.g. "Call with @gaber". */
  title(): string;
  makePip(): PipView | undefined;
  /** Called after every mode change, once the DOM is where it belongs. */
  onChange(state: PresentState): void;
  /** The window could not be opened. */
  onRefused?(): void;
  setInterval?(fn: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval?(id: ReturnType<typeof setInterval>): void;
};

export type Presenter = {
  state(): PresentState;
  popOut(): void;
  dock(): void;
  pip(auto?: boolean): void;
  appFocus(focused: boolean): void;
  callEnded(): void;
  /** Bring the pop-out (or PiP) forward; false when there is none. */
  focusWindow(): boolean;
  /** The PiP shows the call's latest state. */
  refresh(): void;
  /** The pop-out's title changed. */
  retitle(): void;
  dispose(): void;
};

const POLL_MS = 500;

/** Copies the styles, language and direction of the main document into a fresh window. */
export function prepareDocument(from: Document, win: CallWin, title: string, cls: string): void {
  const doc = win.document;
  const html = doc.documentElement;
  for (const attr of ["lang", "dir", "data-theme"]) {
    const v = from.documentElement.getAttribute(attr);
    if (v !== null) html.setAttribute(attr, v);
  }
  html.classList.add(cls);
  doc.title = title;
  for (const node of from.head.querySelectorAll('link[rel="stylesheet"], style')) {
    doc.head.append(doc.importNode(node, true));
  }
  if (doc.body === null || doc.body === undefined)
    doc.documentElement.append(doc.createElement("body"));
}

export function createPresenter(deps: PresenterDeps): Presenter {
  let state: PresentState = DOCKED;
  let popWin: CallWin | undefined;
  let pipWin: CallWin | undefined;
  let pipView: PipView | undefined;
  let home: { parent: ParentNode; next: ChildNode | null } | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  const setIv = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const clearIv = deps.clearInterval ?? ((id) => clearInterval(id));
  const opts = (): PresentOptions => ({ autoPip: deps.autoPip(), inCall: deps.inCall() });

  const watch = (): void => {
    if (poll !== undefined) return;
    poll = setIv(() => {
      if (popWin?.closed === true) closed("popped");
      if (pipWin?.closed === true) closed("pip");
    }, POLL_MS);
  };
  const unwatch = (): void => {
    if (poll === undefined || popWin !== undefined || pipWin !== undefined) return;
    clearIv(poll);
    poll = undefined;
  };

  function moveRootHome(): void {
    const h = home;
    home = undefined;
    if (h === undefined) return;
    if (h.next !== null && h.next.parentNode === h.parent) h.parent.insertBefore(deps.root, h.next);
    else h.parent.append(deps.root);
  }

  function closePip(): void {
    const w = pipWin;
    pipWin = undefined;
    pipView?.unmount();
    pipView = undefined;
    try {
      if (w !== undefined && !w.closed) w.close();
    } catch {
      // Already gone.
    }
  }

  function closePop(): void {
    const w = popWin;
    popWin = undefined;
    moveRootHome();
    try {
      if (w !== undefined && !w.closed) w.close();
    } catch {
      // Already gone.
    }
  }

  function closed(which: "popped" | "pip"): void {
    if (which === "popped") closePop();
    else closePip();
    unwatch();
    apply({ t: "closed" });
  }

  /** Moves to the state `step` allows and puts the windows where it says. */
  function apply(e: PresentEvent): void {
    const prev = state;
    const next = step(prev, e, opts());
    if (next.mode === prev.mode && next.auto === prev.auto) return;
    if (next.mode === "popped" && prev.mode !== "popped") {
      if (!openPop()) return;
      closePip();
    } else if (next.mode === "pip" && prev.mode !== "pip") {
      if (!openPip()) return;
    } else if (next.mode === "docked") {
      closePip();
      closePop();
      unwatch();
    }
    state = next;
    deps.onChange(state);
  }

  function openPop(): boolean {
    let win: CallWin | null = null;
    try {
      win = deps.open(CALL_WINDOW_NAME);
    } catch {
      win = null;
    }
    if (win === null) {
      deps.onRefused?.();
      return false;
    }
    prepareDocument(deps.root.ownerDocument, win, deps.title(), "call-popped");
    home = {
      parent: deps.root.parentNode ?? deps.root.ownerDocument.body,
      next: deps.root.nextSibling,
    };
    win.document.body.append(deps.root);
    win.addEventListener("pagehide", () => {
      if (popWin === win) closed("popped");
    });
    popWin = win;
    watch();
    try {
      win.focus();
    } catch {
      // Not focusable yet.
    }
    return true;
  }

  function openPip(): boolean {
    const view = deps.makePip();
    if (view === undefined) return false;
    let win: CallWin | null = null;
    try {
      win = deps.open(CALL_PIP_NAME);
    } catch {
      win = null;
    }
    if (win === null) {
      deps.onRefused?.();
      return false;
    }
    prepareDocument(deps.root.ownerDocument, win, deps.title(), "call-pip-doc");
    pipWin = win;
    pipView = view;
    view.mount(win);
    win.addEventListener("pagehide", () => {
      if (pipWin === win) closed("pip");
    });
    watch();
    return true;
  }

  return {
    state: () => state,
    popOut: () => apply({ t: "popout" }),
    dock: () => apply({ t: "dock" }),
    pip: (auto) => apply({ t: "pip", ...(auto !== undefined ? { auto } : {}) }),
    appFocus: (focused) => apply({ t: "appFocus", focused }),
    callEnded: () => apply({ t: "callEnded" }),
    focusWindow() {
      const w = state.mode === "popped" ? popWin : state.mode === "pip" ? pipWin : undefined;
      if (w === undefined) return false;
      try {
        w.focus();
      } catch {
        return false;
      }
      return true;
    },
    refresh: () => pipView?.update(),
    retitle() {
      if (popWin !== undefined) popWin.document.title = deps.title();
    },
    dispose() {
      closePip();
      closePop();
      if (poll !== undefined) clearIv(poll);
      poll = undefined;
      state = DOCKED;
    },
  };
}
