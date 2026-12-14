// Unread chat messages across every conversation (replies in threads included), for the badges
// outside the People view: the People nav tile and the online-users stack in the top bar. Both
// show nothing while People is the active tab (it has its own pills per conversation). The app
// icon's count is main's (src/unread-badge.ts).
import type { ChatSummary } from "../src/core/collab-chat.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { setBadge } from "./collab-ui.js";
import { currentView, onViewChange } from "./views.js";

type Api = Pick<RendererApi, "chatList" | "onChat">;

let total = 0;
const listeners = new Set<() => void>();

/** Everything unread in every conversation. */
export const unreadTotal = (): number => total;

/** What the badges outside People show: the total, or nothing while People is up. */
export const unreadOutsidePeople = (): number => (currentView() === "people" ? 0 : total);

/** Runs `fn` when the total or the active tab changes. Returns its removal. */
export function onUnreadChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const emit = (): void => {
  for (const l of [...listeners]) l();
};

/** Sums the conversations' unread counts. */
export function sumUnread(list: readonly Pick<ChatSummary, "unread">[]): number {
  return list.reduce((n, c) => n + (c.unread > 0 ? c.unread : 0), 0);
}

/** Test seam: set the total as a list read would. */
export function setUnreadTotal(n: number): void {
  if (n === total) return;
  total = n;
  emit();
}

/** Mount ONCE (the on* pushes cannot be unsubscribed). */
export function mountChatUnread(api: Api): void {
  const nav = document.getElementById("nav-people");
  const count = document.getElementById("nav-people-count");
  const draw = (): void => {
    const n = unreadOutsidePeople();
    if (count !== null) setBadge(count, n);
    if (nav !== null) {
      nav.dataset["baseLabel"] ??= nav.getAttribute("aria-label") ?? "";
      const base = nav.dataset["baseLabel"] ?? "";
      nav.setAttribute(
        "aria-label",
        n > 0 ? `${base}, ${MESSAGES.peopleUi(PRIMARY_LANGUAGE).unreadAria(n)}` : base,
      );
    }
  };
  onUnreadChange(draw);
  onViewChange(emit);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  const refresh = (): void => {
    const mine = ++seq;
    api.chatList().then(
      (list) => {
        if (mine === seq) setUnreadTotal(sumUnread(list));
      },
      () => undefined,
    );
  };
  api.onChat(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 100);
  });
  draw();
  refresh();
}
