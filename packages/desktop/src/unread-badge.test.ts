import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUnreadBadge } from "./unread-badge.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("unread badge", () => {
  it("sums every conversation's unread, replies included, and only sets a changed count", async () => {
    let list = [{ unread: 2 }, { unread: 3 }, {}];
    const setCount = vi.fn();
    const b = createUnreadBadge({ list: async () => list, setCount });
    b.refresh();
    await settle();
    expect(setCount).toHaveBeenLastCalledWith(5);
    b.handle("chat:update");
    vi.advanceTimersByTime(200);
    await settle();
    expect(setCount).toHaveBeenCalledTimes(1);
    list = [{ unread: 0 }];
    b.handle("chat:update");
    b.handle("chat:update");
    vi.advanceTimersByTime(200);
    await settle();
    expect(setCount).toHaveBeenLastCalledWith(0);
    expect(setCount).toHaveBeenCalledTimes(2);
  });

  it("reads again when the collaboration state changes (signing in after launch), not on presence", async () => {
    const list = vi.fn(async () => [{ unread: 4 }]);
    const setCount = vi.fn();
    const b = createUnreadBadge({ list, setCount });
    b.handle("collab:update", { presence: {} });
    vi.advanceTimersByTime(500);
    expect(list).not.toHaveBeenCalled();
    b.handle("collab:update", { state: "signed-in", login: "me" });
    vi.advanceTimersByTime(500);
    await settle();
    expect(setCount).toHaveBeenLastCalledWith(4);
  });

  it("ignores other channels and a failing read", async () => {
    const list = vi.fn(async () => {
      throw new Error("no");
    });
    const setCount = vi.fn();
    const b = createUnreadBadge({ list, setCount });
    b.handle("collab:update");
    vi.advanceTimersByTime(500);
    expect(list).not.toHaveBeenCalled();
    b.refresh();
    await settle();
    expect(setCount).not.toHaveBeenCalled();
  });
});
