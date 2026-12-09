// The modal behaviour shared by the Add person dialog and the Inbox sheet: Esc closes, Tab stays
// inside, focus returns to whatever opened it, and the hosted native view is held hidden while it
// is open (a native view paints over DOM no matter its z-index; see views.ts).
import { setHostedOverlay } from "./views.js";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type Modal = {
  show(initialFocus?: HTMLElement | null): void;
  hide(): void;
  isOpen(): boolean;
  /** Open and on top: the only modal whose keys (Esc, Tab, shortcuts) count. */
  isTop(): boolean;
};

/**
 * Open modals, topmost last. Opening one closes the others first (two sheets over each other
 * only ever confuse focus and the hosted-view hold), so in practice it holds one; the stack
 * still decides whose keys count, so a modal that is not on top never reacts.
 */
const stack: Modal[] = [];

const closeListeners: Array<() => void> = [];
/** Runs after any collab modal (Inbox, Add person) closes. Mount-time only; pushes never unsubscribe. */
export function onModalClosed(cb: () => void): void {
  closeListeners.push(cb);
}

/** Whether any collab modal is open (its keys, not a call's, should win then). */
export function hasOpenModal(): boolean {
  return stack.length > 0;
}

/**
 * `host` is the full-size scrim/sheet element (toggled with `hidden`), `dialog` the element that
 * carries role="dialog". `hostKey` names this modal's hold on the hosted view. `onClose` runs
 * after every hide, whatever closed it.
 */
export function createModal(opts: {
  host: HTMLElement;
  dialog: HTMLElement;
  hostKey: string;
  onClose?: () => void;
  /** Where focus goes when the opener is gone (re-rendered away). */
  fallbackFocus?: () => HTMLElement | null;
}): Modal {
  const { host, dialog } = opts;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  let open = false;
  let opener: HTMLElement | null = null;

  const focusables = (): HTMLElement[] =>
    [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (n) => n.closest("[hidden]") === null,
    );

  const onKey = (event: KeyboardEvent): void => {
    if (stack.at(-1) !== self) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide();
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusables();
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const active = document.activeElement;
    if (!dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  function hide(): void {
    if (!open) return;
    open = false;
    const at = stack.indexOf(self);
    if (at >= 0) stack.splice(at, 1);
    document.removeEventListener("keydown", onKey, true);
    host.hidden = true;
    setHostedOverlay(opts.hostKey, false);
    const back = opener?.isConnected ? opener : (opts.fallbackFocus?.() ?? null);
    opener = null;
    back?.focus();
    opts.onClose?.();
    for (const cb of closeListeners) {
      try {
        cb();
      } catch {
        // One listener must not stop the rest.
      }
    }
  }

  const self: Modal = {
    show(initialFocus) {
      if (open) return;
      // Hold first: closing the others releases theirs, and the view must not flash in between.
      setHostedOverlay(opts.hostKey, true);
      for (const other of [...stack]) other.hide();
      open = true;
      stack.push(self);
      const active = document.activeElement;
      opener = active instanceof HTMLElement && !host.contains(active) ? active : null;
      host.hidden = false;
      document.addEventListener("keydown", onKey, true);
      if (dialog.tabIndex < 0) dialog.tabIndex = -1;
      (initialFocus ?? focusables()[0] ?? dialog).focus();
    },
    hide,
    isOpen: () => open,
    isTop: () => open && stack.at(-1) === self,
  };
  return self;
}

/**
 * Replaces `root`'s children and puts focus back on the control that had it. Controls opt in with
 * `data-k`; one without it loses focus on a rebuild, as it would on any re-render.
 */
export function rebuildKeepFocus(root: HTMLElement, children: readonly Node[]): void {
  const active = document.activeElement;
  const key =
    active instanceof HTMLElement && root.contains(active) ? active.dataset["k"] : undefined;
  root.replaceChildren(...children);
  if (key !== undefined) root.querySelector<HTMLElement>(`[data-k="${key}"]`)?.focus();
}
