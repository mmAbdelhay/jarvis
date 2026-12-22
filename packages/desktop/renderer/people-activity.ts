// The Activity log in the People header (design/collab/beta2/chat-round.html, screen 4): a bell
// with the unread count; its popover lists everything that notified me (30 days), with filters
// and "Mark all read". A click opens the message or thread and reads that line.
// Everything in a line (names, previews) came from a contact: textContent only.
import type { ActivityEntry, ActivityFilter } from "../src/core/collab-activity.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { hideMarkerLines } from "./chat-markup.js";
import { cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { badge, relativeSeen } from "./collab-ui.js";
import { type Ctx, T, el } from "./people-shared.js";

type Chip = { id: ActivityFilter; label(): string };

/** The popover's chips, in design order. */
export const ACTIVITY_CHIPS: Chip[] = [
  { id: "all", label: () => T().activityAll },
  { id: "unread", label: () => T().activityUnread },
  { id: "mention", label: () => T().activityMentions },
  { id: "thread", label: () => T().activityThreads },
  { id: "pr", label: () => T().activityPrs },
  { id: "task", label: () => MESSAGES.taskUi("tasks", PRIMARY_LANGUAGE) },
  { id: "call", label: () => T().activityCalls },
];

/** The glyph and tone of a line's kind badge. */
export const ACTIVITY_KIND: Record<ActivityEntry["kind"], { glyph: string; tone: string }> = {
  pr: { glyph: "↻", tone: "accent" },
  task: { glyph: "☑", tone: "accent" },
  mention: { glyph: "@", tone: "accent" },
  thread: { glyph: "💬", tone: "plain" },
  message: { glyph: "💬", tone: "plain" },
  call: { glyph: "✆", tone: "bad" },
  request: { glyph: "＋", tone: "plain" },
};

export type PeopleActivity = {
  /** The bell for the People header. */
  button: HTMLButtonElement;
  /** The popover; mount it where it can overlay the view. */
  popover: HTMLElement;
  /** Opens the popover on every line: a filter chosen earlier could hide what is unread. */
  open(): void;
};

export function createActivity(ctx: Ctx): PeopleActivity {
  const button = el("button", "people-ibtn act-bell");
  button.type = "button";
  button.append(icon("bell", 16));
  const count = badge(0);
  count.classList.add("act-badge");
  button.append(count);
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  const pop = el("div", "act-pop");
  pop.hidden = true;
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", T().activityTitle);
  const head = el("div", "act-head");
  const chips = el("div", "act-chips");
  const list = el("div", "act-list");
  pop.append(head, chips, list);

  let entries: ActivityEntry[] = [];
  let unread = 0;
  let filter: ActivityFilter = "all";
  let loaded = false;
  let gen = 0;
  /** The last page was full: older lines may be waiting. */
  let hasMore = false;
  const PAGE = 50;

  const choose = (next: ActivityFilter): void => {
    filter = next;
    entries = [];
    loaded = false;
    hasMore = false;
  };

  const paintBell = (): void => {
    const label = unread > 0 ? T().activityOpenAria(unread) : T().activityOpen;
    button.setAttribute("aria-label", label);
    button.title = T().activityTitle;
    count.textContent = unread > 99 ? "99+" : String(unread);
    count.hidden = unread <= 0;
  };

  const line = (e: ActivityEntry): HTMLElement => {
    const row = el("button", `act-item${e.read ? "" : " is-unread"}`);
    row.type = "button";
    row.dataset["id"] = e.id;
    row.dataset["kind"] = e.kind;
    const kind = ACTIVITY_KIND[e.kind] ?? ACTIVITY_KIND.message;
    const badgeEl = el("span", `act-kind act-kind--${kind.tone}`, kind.glyph);
    badgeEl.setAttribute("aria-hidden", "true");
    const text = el("span", "act-text");
    const l1 = el("span", "act-l1");
    l1.dir = "auto";
    l1.textContent = cleanText(e.title, 160);
    text.append(l1);
    const preview = cleanText(hideMarkerLines(e.body), 200);
    if (preview !== "") {
      const l2 = el("span", "act-l2");
      l2.dir = "auto";
      l2.textContent = preview;
      text.append(l2);
    }
    row.append(badgeEl, text, el("span", "act-when", relativeSeen(e.at)));
    row.addEventListener("click", () => {
      close();
      if (!e.read) {
        e.read = true;
        void ctx.api.collabActivityRead({ id: e.id }).catch(() => undefined);
      }
      if (e.conv === undefined && e.kind === "request") ctx.opts.onOpenInbox();
      else if (e.conv !== undefined || e.login !== undefined) {
        ctx.open({
          ...(e.conv === undefined ? {} : { conv: e.conv }),
          ...(e.thread === undefined ? {} : { thread: e.thread }),
          ...(e.login === undefined ? {} : { login: e.login }),
        });
      }
    });
    return row;
  };

  const render = (): void => {
    paintBell();
    if (pop.hidden) return;
    const title = el("h4", "act-title", T().activityTitle);
    const markAll = el("button", "act-mark", T().activityMarkAll);
    markAll.type = "button";
    markAll.disabled = unread === 0;
    markAll.addEventListener("click", () => {
      for (const e of entries) e.read = true;
      unread = 0;
      render();
      void ctx.api.collabActivityRead({ all: true }).catch(() => undefined);
    });
    head.replaceChildren(title, markAll);
    chips.replaceChildren(
      ...ACTIVITY_CHIPS.map((c) => {
        const on = c.id === filter;
        const chip = el("button", `act-chip${on ? " is-on" : ""}`);
        chip.type = "button";
        chip.dataset["filter"] = c.id;
        chip.setAttribute("aria-pressed", String(on));
        chip.append(c.label());
        if (c.id === "unread" && unread > 0) {
          chip.append(" ", el("span", "act-count mono", String(unread)));
        }
        chip.addEventListener("click", () => {
          choose(c.id);
          render();
          void refresh();
        });
        return chip;
      }),
    );
    const rows = entries;
    const moreBtn = el("button", "act-more", T().activityMore);
    moreBtn.type = "button";
    moreBtn.addEventListener("click", () => void loadMore());
    list.replaceChildren(
      ...(rows.length > 0
        ? rows.map(line)
        : loaded
          ? [
              el(
                "div",
                "people-note",
                entries.length === 0
                  ? T().activityEmpty
                  : filter === "unread"
                    ? T().activityNoUnread
                    : T().activityNoMatch,
              ),
            ]
          : []),
      ...(hasMore ? [moreBtn] : []),
    );
  };

  /** The first page of the chosen filter (the server narrows it, so every kind is reachable). */
  async function refresh(keep = PAGE): Promise<void> {
    const mine = ++gen;
    try {
      const next = await ctx.api.collabActivity({
        filter,
        limit: Math.max(PAGE, Math.min(keep, 500)),
      });
      if (mine !== gen) return;
      entries = next.entries;
      unread = next.unread;
      hasMore = next.entries.length >= Math.max(PAGE, Math.min(keep, 500));
      loaded = true;
    } catch {
      // Keep what is shown; the next push retries.
    }
    if (mine === gen) render();
  }

  async function loadMore(): Promise<void> {
    const last = entries[entries.length - 1];
    if (last === undefined) return;
    const mine = ++gen;
    try {
      const next = await ctx.api.collabActivity({ filter, limit: PAGE, before: last.id });
      if (mine !== gen) return;
      entries = [...entries, ...next.entries];
      unread = next.unread;
      hasMore = next.entries.length >= PAGE;
    } catch {
      // The button stays; try again.
    }
    if (mine === gen) render();
  }

  function place(): void {
    const r = button.getBoundingClientRect();
    pop.style.top = `${Math.round(r.bottom + 6)}px`;
    pop.style.left = `${Math.round(r.left)}px`;
  }
  const onDoc = (e: Event): void => {
    if (e.target instanceof Node && (pop.contains(e.target) || button.contains(e.target))) return;
    close();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
    button.focus();
  };
  function close(): void {
    if (pop.hidden) return;
    pop.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onDoc, true);
    document.removeEventListener("keydown", onKey, true);
  }
  function openAll(): void {
    if (filter !== "all") {
      choose("all");
      if (!pop.hidden) {
        render();
        void refresh();
      }
    }
    if (pop.hidden) open();
  }
  function open(): void {
    pop.hidden = false;
    button.setAttribute("aria-expanded", "true");
    place();
    document.addEventListener("mousedown", onDoc, true);
    document.addEventListener("keydown", onKey, true);
    render();
    void refresh();
  }
  button.addEventListener("click", () => (pop.hidden ? open() : close()));

  // The log changed: the count always follows; an open popover reads the list again.
  ctx.api.onCollabActivity((update) => {
    unread = update.unread;
    paintBell();
    if (!pop.hidden) void refresh(entries.length);
  });
  paintBell();
  void ctx.api
    .collabActivity({ limit: 1 })
    .then((v) => {
      unread = v.unread;
      paintBell();
    })
    .catch(() => undefined);

  return { button, popover: pop, open: openAll };
}
