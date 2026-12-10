// The Threads view (design/collab/beta2/chat-round.html, screen 2): every thread I started,
// replied in or was mentioned in, across all conversations, newest activity first. It takes the
// middle column (like the Calls page) while a "Threads" row in the People list is chosen.
//
// Filters live in THREAD_FILTERS. "PR reviews" is a hook for the review-tracking step: it stays
// hidden until its `available()` says so (and, once threads can track a PR, its `match()` picks
// them out).
import type { ThreadView } from "../src/core/collab-chat.js";
import { cleanText } from "./collab-text.js";
import { avatar, badge, bdi } from "./collab-ui.js";
import { type Ctx, T, at, clock, convLabel, dayLabel, el, isSelf } from "./people-shared.js";

export type ThreadFilter = {
  id: string;
  label(): string;
  match(t: ThreadView): boolean;
  /** False hides the chip (a feature that is not there yet). */
  available(): boolean;
};

export const THREAD_FILTERS: ThreadFilter[] = [
  { id: "all", label: () => T().threadsAll, match: () => true, available: () => true },
  {
    id: "unread",
    label: () => T().threadsUnread,
    match: (t) => t.unread > 0,
    available: () => true,
  },
  // Hook for "PR reviews" (a thread that tracks a pull request): not available yet.
  { id: "pr", label: () => T().threadsPr, match: () => false, available: () => false },
];

export type PeopleThreads = {
  el: HTMLElement;
  render(): void;
  /** Reads the list again (the view is open, or a push says a thread changed). */
  refresh(): Promise<void>;
};

export function createThreadsView(ctx: Ctx): PeopleThreads {
  const { s } = ctx;
  const root = el("section", "people-main people-threads");
  root.hidden = true;
  const head = el("div", "thr-head");
  const chips = el("div", "thr-chips");
  const list = el("div", "thr-list");
  root.append(head, chips, list);
  let items: ThreadView[] = [];
  let filter = "all";
  let loaded = false;
  let gen = 0;

  const when = (ms: number): string =>
    new Date(ms).toDateString() === new Date().toDateString() ? clock(ms) : dayLabel(ms);

  const who = (login: string): string => (isSelf(s, login) ? T().threadsYou : at(login));

  const card = (t: ThreadView): HTMLElement => {
    const b = el("button", `thr-card${t.unread > 0 ? " is-unread" : ""}`);
    b.type = "button";
    b.dataset["root"] = t.root;
    b.setAttribute("aria-label", `${T().threadsOpen}: ${cleanText(t.text, 80)}`);
    b.append(avatar(t.last?.from ?? t.from, { size: "md" }));
    const body = el("span", "thr-body");
    const top = el("span", "thr-top");
    const name = el("b", undefined);
    name.append(bdi(who(t.from)));
    const where = el("span", undefined);
    where.append(T().threadsIn(""), bdi(convLabel(s, t.conv)));
    top.append(name, where);
    const title = el("span", "thr-title");
    title.dir = "auto";
    title.textContent = cleanText(t.text, 160) || T().deleted;
    body.append(top, title);
    if (t.last !== undefined) {
      const last = el("span", "thr-last");
      last.dir = "auto";
      last.append(bdi(who(t.last.from)), `: ${cleanText(t.last.text, 160)}`);
      body.append(last);
    }
    const foot = el("span", "thr-foot");
    foot.append(el("span", undefined, T().replies(t.replies)));
    if (t.unread > 0) {
      const pill = badge(t.unread);
      pill.classList.add("people-unread");
      pill.setAttribute("aria-label", T().threadUnreadAria(t.unread));
      foot.append(pill);
    }
    foot.append(el("span", "thr-when", when(t.lastReplyAt)));
    body.append(foot);
    b.append(body);
    b.addEventListener("click", () => ctx.openThread(t.conv, t.root));
    return b;
  };

  const render = (): void => {
    const shown = THREAD_FILTERS.filter((f) => f.available());
    if (!shown.some((f) => f.id === filter)) filter = "all";
    const unread = items.filter((t) => t.unread > 0);
    head.replaceChildren(el("div", "thr-heading", T().threadsTitle), el("span", "thr-sp"));
    const markAll = el("button", "thr-mark", T().threadsMarkAll);
    markAll.type = "button";
    markAll.disabled = unread.length === 0;
    markAll.addEventListener("click", () => {
      void Promise.all(
        unread.map((t) => ctx.api.chatMarkThreadRead({ conv: t.conv, root: t.root })),
      ).then(
        () => refresh(),
        () => refresh(),
      );
    });
    head.append(markAll);
    chips.replaceChildren(
      ...shown.map((f) => {
        const chip = el("button", `thr-chip${f.id === filter ? " is-on" : ""}`);
        chip.type = "button";
        chip.dataset["filter"] = f.id;
        chip.setAttribute("aria-pressed", String(f.id === filter));
        chip.append(
          f.label(),
          " ",
          el("span", "thr-count mono", String(items.filter(f.match).length)),
        );
        chip.addEventListener("click", () => {
          filter = f.id;
          render();
        });
        return chip;
      }),
    );
    const active = THREAD_FILTERS.find((f) => f.id === filter) ?? THREAD_FILTERS[0];
    const rows = items.filter((t) => active?.match(t) ?? true);
    list.replaceChildren(
      ...(rows.length > 0
        ? rows.map(card)
        : loaded
          ? [el("div", "people-note", filter === "unread" ? T().threadsNoUnread : T().threadsEmpty)]
          : []),
    );
  };

  async function refresh(): Promise<void> {
    const mine = ++gen;
    try {
      const next = await ctx.api.chatThreads({ limit: 200 });
      if (mine !== gen) return;
      items = next;
      loaded = true;
    } catch {
      // Keep what is shown; the next push retries.
    }
    if (mine === gen && s.threadsOpen) render();
  }

  return { el: root, render, refresh };
}
