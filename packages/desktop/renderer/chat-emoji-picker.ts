// The emoji picker (beta 2): bundled data (emoji-data.ts), search, categories and the user's
// frequently used ones (kept in this window's localStorage only). Keyboard: type to search,
// arrows move through the grid, Enter picks, Esc closes.
import {
  DEFAULT_FREQUENT,
  EMOJI_CATEGORIES,
  EMOJIS,
  type EmojiCategory,
  searchEmoji,
} from "./emoji-data.js";
import { T, el } from "./people-shared.js";

const FREQUENT_KEY = "jarvis.chat.emojiFrequent";
const FREQUENT_MAX = 18;
const COLUMNS = 9;

function readFrequent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FREQUENT_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) {
      const known = new Set(EMOJIS.map((x) => x.e));
      const mine = raw.filter((x): x is string => typeof x === "string" && known.has(x));
      if (mine.length > 0) return mine.slice(0, FREQUENT_MAX);
    }
  } catch {
    // No storage: the defaults.
  }
  return [...DEFAULT_FREQUENT];
}

/** Remembers a pick as most recent (also used by reactions). */
export function noteEmojiUse(emoji: string): void {
  try {
    const next = [emoji, ...readFrequent().filter((x) => x !== emoji)].slice(0, FREQUENT_MAX);
    localStorage.setItem(FREQUENT_KEY, JSON.stringify(next));
  } catch {
    // Not remembered; nothing else changes.
  }
}

export const frequentEmoji = (): string[] => readFrequent();

export type EmojiPicker = { el: HTMLElement; focus(): void };

export function createEmojiPicker(o: {
  onPick(emoji: string): void;
  onClose(): void;
}): EmojiPicker {
  const box = el("div", "chat-pop chat-emoji");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", T().emoji);
  const search = el("input", "chat-pop-search");
  search.type = "search";
  search.placeholder = T().searchEmoji;
  search.setAttribute("aria-label", T().searchEmoji);
  const tabs = el("div", "chat-pop-tabs");
  tabs.setAttribute("role", "tablist");
  const body = el("div", "chat-emoji-body");
  box.append(search, tabs, body);

  type Tab = "frequent" | EmojiCategory;
  let tab: Tab = "frequent";
  const tabButtons = new Map<Tab, HTMLButtonElement>();
  for (const t of ["frequent", ...EMOJI_CATEGORIES] as Tab[]) {
    const b = el("button", "chat-pop-tab", t === "frequent" ? T().frequent : T().emojiCat(t));
    b.type = "button";
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => {
      tab = t;
      search.value = "";
      draw();
    });
    tabButtons.set(t, b);
    tabs.append(b);
  }

  const grid = (list: readonly string[], words: (e: string) => string): HTMLElement => {
    const g = el("div", "chat-emoji-grid");
    g.setAttribute("role", "grid");
    for (const e of list) {
      const b = el("button", "chat-emoji-cell", e);
      b.type = "button";
      b.setAttribute("aria-label", words(e));
      b.title = words(e);
      b.addEventListener("click", () => pick(e));
      g.append(b);
    }
    return g;
  };
  const wordsOf = new Map(EMOJIS.map((x) => [x.e, x.words.split(" ")[0] ?? x.e]));
  const nameOf = (e: string): string => wordsOf.get(e) ?? e;

  const pick = (e: string): void => {
    noteEmojiUse(e);
    o.onPick(e);
  };

  function draw(): void {
    for (const [t, b] of tabButtons) {
      const on = t === tab && search.value.trim() === "";
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-selected", String(on));
    }
    body.replaceChildren();
    const q = search.value.trim();
    if (q !== "") {
      const found = searchEmoji(q);
      body.append(
        found.length === 0
          ? el("div", "chat-pop-empty", T().noEmoji)
          : grid(
              found.map((x) => x.e),
              nameOf,
            ),
      );
      return;
    }
    if (tab === "frequent") {
      body.append(el("div", "chat-pop-lbl", T().frequentlyUsed), grid(readFrequent(), nameOf));
      body.append(
        el("div", "chat-pop-lbl", T().emojiCat("smileys")),
        grid(
          EMOJIS.filter((x) => x.cat === "smileys").map((x) => x.e),
          nameOf,
        ),
      );
      return;
    }
    body.append(
      el("div", "chat-pop-lbl", T().emojiCat(tab)),
      grid(
        EMOJIS.filter((x) => x.cat === tab).map((x) => x.e),
        nameOf,
      ),
    );
  }

  search.addEventListener("input", draw);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      o.onClose();
      return;
    }
    const cells = [...body.querySelectorAll<HTMLButtonElement>(".chat-emoji-cell")];
    if (cells.length === 0) return;
    const at = cells.indexOf(document.activeElement as HTMLButtonElement);
    const rtl = getComputedStyle(box).direction === "rtl";
    const step: Record<string, number> = {
      ArrowRight: rtl ? -1 : 1,
      ArrowLeft: rtl ? 1 : -1,
      ArrowDown: COLUMNS,
      ArrowUp: -COLUMNS,
    };
    if (e.key in step) {
      e.preventDefault();
      const next = at === -1 ? 0 : Math.max(0, Math.min(cells.length - 1, at + (step[e.key] ?? 0)));
      cells[next]?.focus();
    } else if (e.key === "Enter" && document.activeElement === search) {
      e.preventDefault();
      const first = cells[0];
      if (first?.textContent) pick(first.textContent);
    }
  });
  draw();
  return { el: box, focus: () => search.focus() };
}
