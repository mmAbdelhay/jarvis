// Beta 2: "Jarvis lost focus" for picture-in-picture. The renderer cannot tell: its own
// `blur` also fires when a hosted page (a native view over the window) takes the keyboard.
// The OS-level answer is the main window's focus, plus the app's other windows (a pop-out
// or the PiP itself count as Jarvis). Debounced so a hop between two of our windows does not
// flicker; reports only changes.

export type AppFocusDeps = {
  /** Any of the app's windows is focused (main, a tab pop-out, a call window). */
  anyFocused(): boolean;
  /** The main window is minimized or hidden. */
  mainAway(): boolean;
  send(focused: boolean): void;
  schedule(fn: () => void, ms: number): () => void;
};

export const APP_FOCUS_DEBOUNCE_MS = 250;

export function createAppFocusWatch(deps: AppFocusDeps): { poke(): void; current(): boolean } {
  let reported = true;
  let cancel: (() => void) | undefined;
  const settle = (): void => {
    cancel = undefined;
    // Away: the main window is minimized or hidden, or nothing of ours has the keyboard.
    const next = !deps.mainAway() && deps.anyFocused();
    if (next === reported) return;
    reported = next;
    deps.send(next);
  };
  return {
    poke() {
      cancel?.();
      cancel = deps.schedule(settle, APP_FOCUS_DEBOUNCE_MS);
    },
    current: () => reported,
  };
}
