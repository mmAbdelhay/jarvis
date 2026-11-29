// The desktop's confirm button (I2): an assistant turn that asks the person to confirm an action
// (letting a contact in, posting as them to a contact's room) carries a `confirm` id. Only the
// newest such turn has a live button; a newer turn retires it, as the orchestrator does.

import type { Turn } from "@jarvis/core";

type Confirm = (id: string, language: "ar" | "en") => Promise<void>;

let live: HTMLButtonElement | undefined;

/** Retires any live button; returns a new one for `turn` when it asks for a confirmation. */
export function confirmButton(turn: Turn, confirm: Confirm): HTMLButtonElement | undefined {
  if (live !== undefined) live.disabled = true;
  live = undefined;
  if (turn.role !== "assistant" || typeof turn.confirm !== "string") return undefined;
  const id = turn.confirm;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "turn__confirm";
  button.textContent = turn.language === "ar" ? "تأكيد" : "Confirm";
  button.addEventListener("click", () => {
    button.disabled = true;
    if (live === button) live = undefined;
    void confirm(id, turn.language).catch(() => undefined);
  });
  live = button;
  return button;
}
