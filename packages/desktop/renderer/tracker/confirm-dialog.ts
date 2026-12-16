// PT's ConfirmDialog (components/feature/common/confirm-dialog.vue) for the Approvals screen and
// the conflict panels: an alert dialog with Cancel and a confirm action, an optional `extra` part
// (the override's checkbox) that can hold the confirm back, Cancel focused on open so a stray
// Enter never confirms, focus back on the opener on close (or `fallbackFocus` when it is gone).
// The feature page keeps its own (feature.ts), as P3 wrote it.
import { createModal } from "../collab-modal.js";
import { MESSAGES } from "../../src/messages.js";
import { el } from "./dom.js";

export type ConfirmOptions = {
  title: string;
  /** Paragraphs or nodes (a list of branches), in order. */
  body: readonly (string | Node)[];
  confirm: string;
  /** PT's destructive-styled action. */
  destructive?: boolean;
  /**
   * Content under the body, such as a checkbox. It gets `setEnabled` to hold the confirm back
   * until it is ticked; the confirm starts disabled when it is given.
   */
  extra?: (setEnabled: (enabled: boolean) => void) => Node;
};

export type ConfirmDialog = {
  /** The scrim to mount beside the screen's content. */
  readonly element: HTMLElement;
  /** True on the confirm, false on Cancel, Escape or close(). */
  confirm(options: ConfirmOptions): Promise<boolean>;
  isOpen(): boolean;
  /** Closes it as Cancel would (its subject left the page). */
  close(): void;
};

let next = 0;

export function createConfirmDialog(options: {
  language: "ar" | "en";
  hostKey: string;
  /** Where focus goes when the control that opened it is gone. */
  fallbackFocus?: () => HTMLElement | null;
}): ConfirmDialog {
  const T = MESSAGES.trackerApprovalsUi(options.language);
  next += 1;
  const id = `tracker-confirm-${next}`;
  const scrim = el("div", "tracker-feature-scrim");
  scrim.hidden = true;
  const box = el("div", "tracker-feature-dialog");
  box.dataset.testid = "confirm-dialog";
  const title = el("h2", "tracker-feature-dialog-title");
  title.id = `${id}-title`;
  box.setAttribute("aria-labelledby", title.id);
  const body = el("div", "tracker-feature-dialog-body");
  body.id = `${id}-body`;
  box.setAttribute("aria-describedby", body.id);
  const extraSlot = el("div", "tracker-confirm-extra");
  const actions = el("div", "tracker-feature-actions");
  box.append(title, body, extraSlot, actions);
  scrim.append(box);

  let answer: ((yes: boolean) => void) | undefined;
  const modal = createModal({
    host: scrim,
    dialog: box,
    hostKey: options.hostKey,
    ...(options.fallbackFocus === undefined ? {} : { fallbackFocus: options.fallbackFocus }),
    onClose: () => {
      const waiting = answer;
      answer = undefined;
      waiting?.(false);
    },
  });
  // PT AlertDialog: it interrupts to ask, so it's an alert dialog (createModal sets "dialog").
  box.setAttribute("role", "alertdialog");

  return {
    element: scrim,
    confirm(asked) {
      title.textContent = asked.title;
      body.replaceChildren(
        ...asked.body.map((part) => (typeof part === "string" ? el("p", undefined, part) : part)),
      );
      const yes = el(
        "button",
        asked.destructive === true
          ? "tracker-btn tracker-btn--danger"
          : "tracker-btn tracker-btn--primary",
        asked.confirm,
      );
      yes.type = "button";
      yes.dataset.testid = "confirm-action";
      yes.addEventListener("click", () => {
        if (yes.disabled) return;
        const waiting = answer;
        answer = undefined;
        // Closing first hands focus back to the opener; the decision then moves it on.
        modal.hide();
        waiting?.(true);
      });
      const no = el("button", "tracker-btn tracker-btn--ghost", T.cancel);
      no.type = "button";
      no.dataset.testid = "confirm-cancel";
      no.addEventListener("click", () => modal.hide());
      extraSlot.replaceChildren();
      if (asked.extra !== undefined) {
        yes.disabled = true;
        extraSlot.append(
          asked.extra((enabled) => {
            yes.disabled = !enabled;
          }),
        );
      }
      actions.replaceChildren(no, yes);
      // A second ask while one is open answers the first with Cancel.
      const waiting = answer;
      answer = undefined;
      waiting?.(false);
      return new Promise((resolve) => {
        answer = resolve;
        modal.show(no);
      });
    },
    isOpen: () => modal.isOpen(),
    close: () => modal.hide(),
  };
}
