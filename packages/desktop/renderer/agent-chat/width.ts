// How wide the chat's column is: Normal (820px), Wide (1200px) or Full (the
// whole pane), stepped by one button in the header. One choice for every agent
// chat on this computer: it is remembered, open chats follow it at once, and
// so do other windows (through the storage event). The widths themselves are
// in styles.css, by the chat's data-width.
import { el, fmt, ICONS, icon, type Translate } from "./dom.js";

const WIDTHS = ["normal", "wide", "full"] as const;
export type ChatWidth = (typeof WIDTHS)[number];

const KEY = "jarvis.agentChatWidth";
/** The normal column: a pane no wider than this looks the same at every width. */
const NORMAL_PX = 820;
const NAMES = {
  normal: "agentChatWidthNormal",
  wide: "agentChatWidthWide",
  full: "agentChatWidthFull",
} as const;

/** The open chats of this window. */
const chats = new Set<(width: ChatWidth) => void>();

const known = (value: string | null | undefined): ChatWidth =>
  WIDTHS.find((width) => width === value) ?? "normal";

export type WidthControl = {
  toggle: HTMLButtonElement;
  /** Show the button only in Chat, and only where it changes something. */
  sync(inChat: boolean, paneWidth: number): void;
  dispose(): void;
};

export function createWidthControl(options: {
  t: Translate;
  /** The chat section, which carries data-width. */
  panel: HTMLElement;
  storage(): Pick<Storage, "getItem" | "setItem"> | undefined;
}): WidthControl {
  const { t, panel } = options;
  const toggle = el("button", "ac-iconbutton ac-width-toggle");
  toggle.type = "button";
  toggle.append(icon(ICONS.width));
  toggle.hidden = true;

  let current: ChatWidth = "normal";
  function apply(width: ChatWidth): void {
    current = width;
    panel.dataset["width"] = width;
    const label = fmt(t("agentChatWidth"), { width: t(NAMES[width]) });
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
  }
  function stored(): ChatWidth {
    try {
      return known(options.storage()?.getItem(KEY));
    } catch {
      return "normal";
    }
  }
  apply(stored());
  chats.add(apply);

  toggle.addEventListener("click", () => {
    const next = WIDTHS[(WIDTHS.indexOf(current) + 1) % WIDTHS.length] ?? "normal";
    for (const each of chats) each(next);
    try {
      options.storage()?.setItem(KEY, next);
    } catch {
      // Only a convenience.
    }
  });
  const onStorage = (event: StorageEvent): void => {
    if (event.key === KEY) apply(known(event.newValue));
  };
  window.addEventListener("storage", onStorage);

  return {
    toggle,
    sync(inChat, paneWidth) {
      toggle.hidden = !inChat || (paneWidth > 0 && paneWidth <= NORMAL_PX);
    },
    dispose() {
      chats.delete(apply);
      window.removeEventListener("storage", onStorage);
    },
  };
}
