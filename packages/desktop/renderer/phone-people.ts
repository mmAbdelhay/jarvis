// Settings → Phone access → People on phone: the switch (with what it copies, said before it is
// turned on), "Use on this laptop" and "Replace my identity". This computer only.
import type { PeopleDesktopView } from "@jarvis/wire";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";

const ui = () => MESSAGES.phonePeopleUi(PRIMARY_LANGUAGE);

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const note = (text: string): HTMLElement => el("div", "settings-note", text);
const warning = (text: string): HTMLElement => {
  const node = el("div", "settings-note settings-note--warning", text);
  node.setAttribute("role", "alert");
  return node;
};

function button(text: string, press: () => void, kind = ""): HTMLButtonElement {
  const node = el(
    "button",
    kind ? `settings-add settings-add--${kind}` : "settings-add",
    text,
  ) as HTMLButtonElement;
  node.type = "button";
  node.addEventListener("click", press);
  return node;
}

type Asking = "on" | "replace" | undefined;

function draw(host: HTMLElement, view: PeopleDesktopView, asking: Asking, failed: boolean): void {
  const text = ui();
  const card = el("div", "phone-card phone-people");
  const redraw = (next: Asking) => draw(host, view, next, false);
  const act = (work: () => Promise<PeopleDesktopView>): void => {
    for (const b of card.querySelectorAll<HTMLButtonElement>("button, input, select")) {
      b.disabled = true;
    }
    void work()
      .then((next) => draw(host, next, undefined, false))
      .catch((error: unknown) => {
        console.error(`settings: people on phone failed: ${String(error)}`);
        draw(host, view, undefined, true);
      });
  };

  const row = el("label", "phone-runner");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = view.enabled;
  box.disabled = !view.enabled && !view.signedIn;
  box.addEventListener("change", () => {
    if (!box.checked) act(() => window.jarvis.peopleSetEnabled(false));
    else if (view.phones.length === 0) redraw("on");
    else redraw("on");
  });
  row.append(box, el("span", "", text.switch));
  card.append(el("div", "phone-card-name", text.title), note(text.intro), row);

  if (asking === "on") {
    // Which phone, by name: the key goes to that one and no other.
    const pick = document.createElement("select");
    pick.className = "collab-control";
    pick.setAttribute("aria-label", text.choose);
    for (const phone of view.phones) pick.append(new Option(phone.name, phone.id));
    if (view.phones.length !== 1) {
      pick.prepend(new Option(text.choose, ""));
      pick.value = "";
    }
    const chosen = () => view.phones.find((phone) => phone.id === pick.value);
    const copiedTo = note("");
    const confirm = button(text.confirm, () => {
      const id = pick.value;
      act(() => window.jarvis.peopleSetEnabled(true, id));
    });
    confirm.classList.add("settings-add--primary");
    const picked = (): void => {
      const phone = chosen();
      copiedTo.textContent = phone ? text.confirmTitle(phone.name) : "";
      confirm.disabled = !phone;
    };
    pick.addEventListener("change", picked);
    picked();
    if (view.phones.length === 0) card.append(warning(text.noApp));
    else card.append(pick, copiedTo, note(text.copied), warning(text.lost), confirm);
    card.append(button(text.cancel, () => redraw(undefined)));
  } else {
    card.append(note(text.offNote));
  }
  if (!view.signedIn) card.append(warning(text.signedOut));
  if (view.relay === "local") card.append(warning(text.local));
  if (view.relay === "none") card.append(warning(text.noRelay));
  if (view.enabled) {
    if (view.phone !== undefined) card.append(note(text.phone(view.phone)));
  }
  if (view.replaced) {
    card.append(
      warning(text.replaced),
      button(text.reclaim, () => act(() => window.jarvis.peopleReclaim())),
    );
  }
  if (view.signedIn) {
    // No extra GitHub permission is asked for: the old key is deleted there by hand.
    const oldKey = [
      note(text.oldKey),
      button(text.oldKeyLink, () => {
        void window.jarvis.plansOpenLink("https://github.com/settings/keys");
      }),
    ];
    if (asking === "replace") {
      card.append(
        warning(text.replaceWarn),
        ...oldKey,
        button(
          text.replaceConfirm,
          () => act(() => window.jarvis.peopleReplaceIdentity()),
          "danger",
        ),
        button(text.cancel, () => redraw(undefined)),
      );
    } else {
      card.append(button(text.replace, () => redraw("replace")));
    }
  }
  if (failed) card.append(warning(text.failed));
  host.replaceChildren(card);
}

export async function renderPhonePeople(host: HTMLElement): Promise<void> {
  try {
    draw(host, await window.jarvis.peopleView(), undefined, false);
  } catch {
    host.replaceChildren(warning(ui().failed));
  }
}

/** Said across the whole window while the phone has People, with the way back. */
export function wirePeopleBanner(): void {
  const banner = el("div", "people-banner");
  banner.setAttribute("role", "status");
  banner.hidden = true;
  const press = button(ui().reclaim, () => {
    press.disabled = true;
    void window.jarvis
      .peopleReclaim()
      .then((view) => {
        banner.hidden = !view.replaced;
      })
      .finally(() => {
        press.disabled = false;
      });
  });
  banner.append(el("span", "", ui().replaced), press);
  document.body.append(banner);
  window.jarvis.onCollab((update) => {
    if (!("state" in update)) return;
    if (update.state !== "signed-in" || update.rendezvous !== "replaced") {
      banner.hidden = true;
      return;
    }
    // "Replaced" without the phone is another copy of this Jarvis: its own message covers that.
    void window.jarvis.peopleView().then(
      (view) => {
        banner.hidden = !view.replaced;
      },
      () => undefined,
    );
  });
}
