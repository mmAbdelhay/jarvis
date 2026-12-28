import type { TailnetMachine, TailnetPeers } from "@jarvis/wire";
import type { RendererApi } from "../src/ipc.js";
import type { MachineViewState } from "../src/machine-views.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import {
  machineIcon,
  onWhereChange,
  phone,
  phoneFresh,
  phoneSessions,
  runningHere,
  whereUi,
} from "./where.js";

// The topbar's machine switcher: the other Jarvis machines on this user's
// tailnet (tailnet-peers.ts), one of which can be opened full-window under
// the topbar (machine-views.ts). The renderer draws the stage behind that
// view — a loading line, or why the machine could not be shown and a way
// back — since a native view paints over the renderer and only covers the
// stage once its page has loaded.

export type MachineSwitcherApi = Pick<
  RendererApi,
  | "tailnetPeers"
  | "showMachine"
  | "showLocalMachine"
  | "setMachineBounds"
  | "closeMachine"
  | "onMachineState"
> & {
  /** Keeps this machine's workspace pages off screen while another machine
   *  covers the window. */
  hideWorkspace(): void;
  /** Brings them back once this machine is shown again. */
  restoreWorkspace(): void;
  /** The list of what runs on the phone. */
  showPhone(): void;
};

/**
 * Menus drawn over another machine's view (the switcher's own, the account menu): that view is
 * native and paints over every DOM element below the topbar. A menu takes a named hold while it is
 * open; with any hold taken the view is hidden — never resized, which would resize that machine's
 * terminals — and it comes back when the last hold is released. The switcher registers what
 * hiding and reshowing mean (only while a machine is shown do they do anything).
 */
type MachineCover = { hide(): void; reshow(): void };
let cover: MachineCover | undefined;
const machineHolds = new Set<string>();

export function holdMachineView(name: string, open: boolean): void {
  const before = machineHolds.size > 0;
  if (open) machineHolds.add(name);
  else machineHolds.delete(name);
  const after = machineHolds.size > 0;
  if (!before && after) cover?.hide();
  else if (before && !after) cover?.reshow();
}

/** Test seam: forget every hold and the registered cover. */
export function resetMachineHolds(): void {
  machineHolds.clear();
  cover = undefined;
}

/** The area a machine view covers: below the topbar, above the status bar (when it shows). */
export function machineArea(doc: Document, win: Window): { top: number; height: number } {
  const top = Math.round(doc.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0);
  const bar = doc.getElementById("statusbar")?.getBoundingClientRect();
  const bottom =
    bar !== undefined && bar.height > 0 ? Math.round(bar.top) : Math.round(win.innerHeight);
  return { top, height: Math.max(0, bottom - top) };
}

/** How often the open menu asks again (tailnet-peers.ts caches for as long). */
export const MACHINE_POLL_MS = 30_000;

const MENU_HOLD = "machine-menu";

const en = PRIMARY_LANGUAGE;

const key = (name: string): string => name.toLowerCase();

/** Leaves the machine on show; set by the switcher, absent without its markup. */
let leaveMachine: (() => Promise<void>) | undefined;

/** Back to this machine's own pages, from outside the switcher (a tray menu item). */
export function showThisMachine(): void {
  void leaveMachine?.();
}

export async function initMachineSwitcher(
  api: MachineSwitcherApi,
  doc: Document = document,
): Promise<void> {
  const button = doc.getElementById("machine-button");
  const menu = doc.getElementById("machine-menu");
  const stage = doc.getElementById("machine-stage");
  if (button === null || menu === null || stage === null) return;
  const win = doc.defaultView ?? window;

  /** Every machine opened this session and not closed, by lowercased name:
   *  their views are kept alive in main, so each gets a close control. */
  const opened = new Map<string, TailnetMachine>();
  let active: TailnetMachine | undefined;
  let peers: TailnetPeers | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let round = 0;
  /** The open menu hid this machine's hosted workspace pages (they are
   *  native and would paint over its lower rows). */
  let menuHidWorkspace = false;

  button.setAttribute("aria-haspopup", "menu");
  menu.setAttribute("role", "menu");

  const renderButton = (): void => {
    const label = active?.label ?? MESSAGES.machineThisMachine(en);
    const text = doc.getElementById("machine-button-label") ?? button;
    text.textContent = label;
    text.setAttribute("dir", "auto");
    button.setAttribute("aria-label", MESSAGES.machineSwitcherLabel(label, en));
    button.classList.toggle("machine-btn--remote", active !== undefined);
  };

  const item = (text: string, onChoose: () => void, current: boolean): HTMLButtonElement => {
    const el = doc.createElement("button");
    el.type = "button";
    el.className = "machine-menu-item";
    el.setAttribute("role", "menuitem");
    if (current) el.setAttribute("aria-current", "true");
    el.textContent = text;
    el.addEventListener("click", onChoose);
    return el;
  };

  const note = (text: string): HTMLElement => {
    const el = doc.createElement("div");
    el.className = "machine-menu-note";
    el.textContent = text;
    return el;
  };

  const renderMenu = (): void => {
    const local = item(
      MESSAGES.machineThisMachine(en),
      () => void chooseLocal(),
      active === undefined,
    );
    const rows: HTMLElement[] = [local];
    const paired = phone();
    if (paired !== undefined) {
      const fill = (row: HTMLElement, side: "laptop" | "phone", name: string, count?: number) => {
        const label = doc.createElement("bdi");
        label.className = "machine-menu-label";
        label.textContent = name;
        row.classList.add("machine-menu-item--side");
        row.replaceChildren(machineIcon(side), label);
        if (count === undefined) return;
        const says = doc.createElement("span");
        says.className = "machine-menu-count mono";
        says.textContent = whereUi().running(count);
        row.append(says);
      };
      fill(local, "laptop", MESSAGES.machineThisMachine(en), runningHere());
      const away = item("", () => void chooseLocal().then(() => api.showPhone()), false);
      fill(away, "phone", paired.name, phoneFresh() ? phoneSessions().length : undefined);
      rows.push(away, note(paired.connected ? whereUi().both : whereUi().away));
    }
    const found = peers?.machines ?? [];
    // A machine opened earlier but missing from this round (gone offline)
    // is still listed, so its view can be closed.
    const listed = [...found];
    for (const [name, m] of opened) {
      if (!found.some((f) => key(f.name) === name)) listed.push(m);
    }
    for (const m of listed) {
      const row = doc.createElement("div");
      row.className = "machine-menu-row";
      const choose = item(
        "",
        () => void chooseMachine(m),
        active !== undefined && key(active.name) === key(m.name),
      );
      const label = doc.createElement("span");
      label.className = "machine-menu-label";
      label.setAttribute("dir", "auto");
      label.textContent = m.label;
      const name = doc.createElement("span");
      name.className = "machine-menu-name mono";
      name.textContent = m.name;
      choose.replaceChildren(label, name);
      row.append(choose);
      if (opened.has(key(m.name))) {
        const close = doc.createElement("button");
        close.type = "button";
        close.className = "machine-menu-close";
        close.setAttribute("aria-label", MESSAGES.machineClose(m.label, en));
        close.textContent = "×";
        close.addEventListener("click", () => void closeOne(m));
        row.append(close);
      }
      rows.push(row);
    }
    if (peers === undefined) rows.push(note(MESSAGES.machineLooking(en)));
    else if (peers.state === "no-cli") rows.push(note(MESSAGES.machineNoCli(en)));
    else if (peers.state === "not-running") rows.push(note(MESSAGES.machineNotRunning(en)));
    // A listed phone is another machine already.
    else if (found.length === 0 && paired === undefined)
      rows.push(note(MESSAGES.machineNoneFound(en)));
    menu.replaceChildren(...rows);
  };

  const refresh = async (): Promise<void> => {
    const mine = ++round;
    try {
      const answer = await api.tailnetPeers();
      // Only the newest round draws, and only into an open menu.
      if (mine !== round || menu.hidden) return;
      peers = answer;
      renderMenu();
    } catch (error: unknown) {
      console.error(`machine switcher: ${String(error)}`);
    }
  };

  const target = (m: TailnetMachine) => ({ name: m.name, webPort: m.webPort, v: m.v });
  const logged = (work: Promise<void>): void => {
    work.catch((error: unknown) => console.error(`machine switcher: ${String(error)}`));
  };

  const openMenu = (): void => {
    const rect = button.getBoundingClientRect();
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    menu.style.left = `${Math.round(rect.left)}px`;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    // A machine view is native and paints over every DOM element below the
    // topbar, this menu included: hidden until the menu closes (holdMachineView).
    if (active !== undefined) holdMachineView(MENU_HOLD, true);
    else {
      api.hideWorkspace();
      menuHidWorkspace = true;
    }
    renderMenu();
    void refresh();
    timer = setInterval(() => void refresh(), MACHINE_POLL_MS);
  };

  /** `reshow`: put the shown machine's view back (the menu closed without a
   *  choice). A choice shows what was chosen itself. */
  const closeMenu = (reshow: boolean): void => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    if (reshow) holdMachineView(MENU_HOLD, false);
    else machineHolds.delete(MENU_HOLD);
    if (menuHidWorkspace && reshow && active === undefined) api.restoreWorkspace();
    menuHidWorkspace = false;
  };

  /** The area below the topbar and above the status bar, where the machine view goes. */
  const reportBounds = (): void => {
    const { top, height } = machineArea(doc, win);
    stage.style.top = `${top}px`;
    stage.style.bottom = `${Math.max(0, Math.round(win.innerHeight - top - height))}px`;
    void api.setMachineBounds({
      x: 0,
      y: top,
      width: Math.round(win.innerWidth),
      height,
      devicePixelRatio: win.devicePixelRatio,
    });
  };

  cover = {
    hide: () => {
      if (active !== undefined) logged(api.showLocalMachine());
    },
    reshow: () => {
      if (active !== undefined) logged(api.showMachine(target(active)));
    },
  };
  // The status bar appearing, going (page full screen) or changing height moves the view's edge.
  const statusbar = doc.getElementById("statusbar");
  const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  if (statusbar !== null && Observer !== undefined) {
    new Observer(() => {
      if (active !== undefined) reportBounds();
    }).observe(statusbar);
  }

  const renderStage = (phase: MachineViewState["phase"]): void => {
    if (active === undefined) return;
    if (phase === "ready") {
      stage.replaceChildren();
      return;
    }
    const panel = doc.createElement("div");
    panel.className = `machine-stage-panel machine-stage-panel--${phase}`;
    const line = doc.createElement("p");
    line.className = "machine-stage-text";
    if (phase === "loading") {
      const spinner = doc.createElement("span");
      spinner.className = "machine-stage-spinner";
      spinner.setAttribute("aria-hidden", "true");
      panel.append(spinner);
      line.textContent = MESSAGES.machineLoading(active.label, en);
    } else {
      line.textContent =
        phase === "offline"
          ? MESSAGES.machineOffline(en)
          : phase === "certificate"
            ? MESSAGES.machineCertificate(en)
            : MESSAGES.machineVersion(en);
    }
    line.setAttribute("role", "status");
    const back = doc.createElement("button");
    back.type = "button";
    back.className = "machine-stage-back";
    back.textContent = MESSAGES.machineBack(en);
    back.addEventListener("click", () => void chooseLocal());
    panel.append(line, back);
    stage.replaceChildren(panel);
  };

  const chooseMachine = async (m: TailnetMachine): Promise<void> => {
    closeMenu(false);
    active = m;
    opened.set(key(m.name), m);
    api.hideWorkspace();
    stage.hidden = false;
    renderStage("loading");
    renderButton();
    reportBounds();
    try {
      await api.showMachine(target(m));
    } catch (error: unknown) {
      console.error(`machine switcher: ${String(error)}`);
    }
  };

  const chooseLocal = async (): Promise<void> => {
    const hid = menuHidWorkspace;
    closeMenu(false);
    await goLocal();
    // Already on this machine: the open menu had hidden its pages.
    if (hid && active === undefined) api.restoreWorkspace();
  };

  const goLocal = async (): Promise<void> => {
    const wasRemote = active !== undefined;
    active = undefined;
    stage.hidden = true;
    stage.replaceChildren();
    renderButton();
    if (!wasRemote) return;
    try {
      await api.showLocalMachine();
    } catch (error: unknown) {
      console.error(`machine switcher: ${String(error)}`);
    }
    api.restoreWorkspace();
  };

  leaveMachine = goLocal;

  const closeOne = async (m: TailnetMachine): Promise<void> => {
    opened.delete(key(m.name));
    const wasActive = active !== undefined && key(active.name) === key(m.name);
    try {
      await api.closeMachine(m.name);
    } catch (error: unknown) {
      console.error(`machine switcher: ${String(error)}`);
    }
    // The menu stays open on the list, now without that close control.
    if (wasActive) {
      await goLocal();
      // goLocal brought the pages back under the still-open menu.
      if (!menu.hidden) {
        api.hideWorkspace();
        menuHidWorkspace = true;
      }
    }
    if (!menu.hidden) renderMenu();
  };

  api.onMachineState((state) => {
    if (active === undefined || key(state.name) !== key(active.name)) return;
    renderStage(state.phase);
  });

  button.addEventListener("click", () => {
    if (menu.hidden) openMenu();
    else closeMenu(true);
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || menu.hidden) return;
    closeMenu(true);
    button.focus();
  });
  doc.addEventListener("click", (event) => {
    const inside =
      event.target instanceof Node &&
      (button.contains(event.target) || menu.contains(event.target));
    if (inside) return;
    closeMenu(true);
  });
  win.addEventListener("resize", () => {
    if (active !== undefined) reportBounds();
  });

  onWhereChange(() => {
    if (!menu.hidden) renderMenu();
  });
  button.setAttribute("aria-expanded", "false");
  renderButton();
}
