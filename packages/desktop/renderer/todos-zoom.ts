// The Todos page's size (Aa in its header, and the font zoom keys while the page is shown): scales
// the lists, the points and the detail panel, never the rest of Jarvis. The steps are the chat's
// (chat-zoom.ts); the choice is its own, remembered on this computer.
import { stepZoom, ZOOM_DEFAULT, ZOOM_STEPS } from "./chat-zoom.js";
import { hostPlatform, keyLabel, matchChord } from "./keys.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";

const KEY = "jarvis.todosZoom";
const L = PRIMARY_LANGUAGE;

function load(): number {
  try {
    const percent = Number(window.localStorage.getItem(KEY));
    return (ZOOM_STEPS as readonly number[]).includes(percent) ? percent : ZOOM_DEFAULT;
  } catch {
    return ZOOM_DEFAULT;
  }
}

function save(percent: number): void {
  try {
    window.localStorage.setItem(KEY, String(percent));
  } catch {
    // Not remembering is not worth interrupting anyone over.
  }
}

/** Fills `host` with the Aa button. `onChange` runs after the page is drawn at a new size. */
export function mountTodosZoom(page: HTMLElement, host: HTMLElement, onChange: () => void): void {
  let percent = load();

  const button = document.createElement("button");
  button.type = "button";
  button.className = "chat-zoom-btn";
  button.textContent = "Aa";
  button.title = MESSAGES.todosZoom(L);
  button.setAttribute("aria-label", MESSAGES.todosZoom(L));
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");

  const menu = document.createElement("div");
  menu.className = "chat-zoom todos-zoom-menu";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", MESSAGES.todosZoom(L));
  menu.hidden = true;
  const heading = document.createElement("h4");
  heading.className = "chat-zoom-h";
  heading.textContent = MESSAGES.todosZoom(L);
  const row = document.createElement("div");
  row.className = "chat-zoom-seg";
  const steps = ZOOM_STEPS.map((step) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "chat-zoom-step";
    option.textContent = `${step}%`;
    option.addEventListener("click", () => set(step));
    row.append(option);
    return { step, option };
  });
  const hint = document.createElement("div");
  hint.className = "chat-zoom-hint";
  hint.dir = "auto";
  const platform = hostPlatform();
  hint.textContent = MESSAGES.todosZoomHint(
    (["fontBigger", "fontSmaller", "fontReset"] as const)
      .map((action) => keyLabel(action, platform))
      .join(" / "),
    L,
  );
  menu.append(heading, row, hint);
  host.replaceChildren(button, menu);

  function apply(): void {
    // The root, not the page: the Share dialog sits beside the page.
    document.documentElement.style.setProperty("--todos-scale", String(percent / 100));
    for (const { step, option } of steps) {
      option.classList.toggle("is-on", step === percent);
      option.setAttribute("aria-pressed", String(step === percent));
    }
  }

  function set(next: number): void {
    if (next === percent) return;
    percent = next;
    save(next);
    apply();
    onChange();
  }

  const onOutside = (event: Event): void => {
    if (!host.contains(event.target as Node)) close();
  };
  function close(): void {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onOutside, true);
  }
  button.addEventListener("click", () => {
    if (!menu.hidden) {
      close();
      return;
    }
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", onOutside, true);
    steps.find(({ step }) => step === percent)?.option.focus();
  });
  host.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || menu.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    button.focus();
  });

  // On the document: opening the page leaves the keys on its nav button, outside the page.
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || !page.isConnected || page.closest("[hidden]") !== null) return;
    const action = matchChord(event, platform);
    const direction =
      action === "fontBigger"
        ? 1
        : action === "fontSmaller"
          ? -1
          : action === "fontReset"
            ? 0
            : undefined;
    if (direction === undefined) return;
    event.preventDefault();
    set(stepZoom(percent, direction));
  });

  apply();
}
