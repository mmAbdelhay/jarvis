// What each account knows on the phone, line by line and open to editing.
import type { PartsFound, PhoneGuide } from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { button, el } from "./phone-parts-ui.js";

const ui = () => MESSAGES.builderUi(PRIMARY_LANGUAGE);

export type GuideDraft = {
  accounts: string[];
  found?: PartsFound;
  guides: Record<string, PhoneGuide>;
};

function secretRow(...children: Node[]): HTMLElement {
  const line = el("div", "phone-secret-row");
  line.append(...children);
  return line;
}

export function guideCards(draft: GuideDraft): HTMLElement[] {
  const text = ui();
  return draft.accounts.map((id) => {
    const box = el("details", "phone-setup-left");
    box.append(el("summary", "", id));
    const written = draft.found?.guides[id]?.guide.lines ?? [];
    let heading: string | undefined;
    for (const line of draft.guides[id]?.lines ?? []) {
      const field = el("label", "phone-builder-line");
      const title = line.skill ?? text.general;
      const head = el("span", "settings-note", title);
      head.classList.toggle("sr-only", title === heading);
      heading = title;
      const area = document.createElement("textarea");
      area.value = line.text;
      area.rows = Math.min(6, Math.ceil(line.text.length / 90) + 1);
      area.maxLength = 2_000;
      const mine = el("span", "phone-tag", text.edited);
      const undo = button(text.undo, () => {
        const first = written.find((entry) => entry.id === line.id && entry.edited !== true);
        if (first) line.text = area.value = first.text;
        delete line.edited;
        show();
      });
      const foot = secretRow(mine, undo);
      const show = () => {
        foot.hidden = line.edited !== true;
        undo.hidden =
          line.edited !== true || !written.some((e) => e.id === line.id && e.edited !== true);
      };
      area.addEventListener("input", () => {
        line.text = area.value;
        line.edited = true;
        show();
      });
      show();
      field.append(head, area);
      box.append(field, foot);
    }
    return box;
  });
}
