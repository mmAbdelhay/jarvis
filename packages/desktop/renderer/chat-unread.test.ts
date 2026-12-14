// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mountChatUnread,
  setUnreadTotal,
  sumUnread,
  unreadOutsidePeople,
  unreadTotal,
} from "./chat-unread.js";
import { showView } from "./views.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

beforeEach(() => {
  document.body.innerHTML = `<button id="nav-people" aria-label="People"><span id="nav-people-count" hidden></span></button><div id="view-people"></div>`;
  showView("dashboard");
});
afterEach(() => {
  setUnreadTotal(0);
  vi.useRealTimers();
});

describe("chat unread badges", () => {
  it("sums unread across every conversation", () => {
    expect(sumUnread([{ unread: 2 }, { unread: 0 }, { unread: 5 }])).toBe(7);
  });

  it("badges the People tile with the total unless People is the active tab", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    let list = [{ unread: 2 }, { unread: 1 }];
    const handlers: { chat?: () => void } = {};
    mountChatUnread({
      chatList: vi.fn(async () => list),
      onChat: vi.fn((cb: () => void) => {
        handlers.chat = cb;
      }),
    } as never);
    await flush();
    const count = document.getElementById("nav-people-count") as HTMLElement;
    const nav = document.getElementById("nav-people") as HTMLElement;
    expect(unreadTotal()).toBe(3);
    expect(count.hidden).toBe(false);
    expect(count.textContent).toBe("3");
    expect(nav.getAttribute("aria-label")).toBe("People, 3 unread");
    // A reply arrives in a thread: the push re-reads the list.
    list = [{ unread: 120 }];
    handlers.chat?.();
    vi.advanceTimersByTime(150);
    await flush();
    expect(count.textContent).toBe("99+");
    // On the People tab the pills in the list say it, so the tile does not.
    showView("people");
    expect(unreadOutsidePeople()).toBe(0);
    expect(count.hidden).toBe(true);
    expect(nav.getAttribute("aria-label")).toBe("People");
    showView("dashboard");
    expect(count.hidden).toBe(false);
  });
});
