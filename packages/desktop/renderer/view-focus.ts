// Coming back to the Workspace or People: the keys go where they were.
//
// A click on a top button takes the focus to that button, and the view it left is hidden, so
// without this the first words typed on return go nowhere.
import { onViewChange, type ViewName } from "./views.js";

const FIELD =
  'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"]):not([type="file"])';

function usable(field: HTMLElement | undefined): field is HTMLElement {
  return (
    field?.isConnected === true &&
    field.closest("[hidden]") === null &&
    !field.matches(":disabled, [readonly]")
  );
}

/** Whether someone is already typing somewhere on screen, or a dialog has the keys. */
function keysAreTaken(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active.closest("[hidden]") !== null) return false;
  return active.matches(FIELD) || active.closest('[role="dialog"], dialog') !== null;
}

/** `focusTerminal` gives the keys to the terminal on screen, or to the agent chat drawn over it,
 *  and does nothing when the open tab is not a terminal. Returns its removal. */
export function restoreFocusOnReturn(focusTerminal: () => void): () => void {
  const last = new Map<ViewName, HTMLElement>();
  const remember = (event: FocusEvent): void => {
    const field = event.target;
    if (!(field instanceof HTMLElement) || !field.matches(FIELD)) return;
    if (field.closest("#view-people") !== null) last.set("people", field);
    else if (field.closest("#view-workspace") !== null) last.set("workspace", field);
  };
  document.addEventListener("focusin", remember);

  const stop = onViewChange((view) => {
    if ((view !== "workspace" && view !== "people") || keysAreTaken()) return;
    const field = last.get(view);
    // A terminal tab decides for itself which of its panes, or its chat, has the keys: that may
    // have changed since, and a shell under a chat must never receive them.
    if (usable(field) && field.closest(".terminal-split") === null) {
      field.focus({ preventScroll: true });
    } else if (view === "workspace") focusTerminal();
  });
  return () => {
    document.removeEventListener("focusin", remember);
    stop();
  };
}
