// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry } from "../src/core/collab-activity.js";
import { createActivity } from "./people-activity.js";
import type { Ctx } from "./people-shared.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const entry = (id: string, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id,
  at: Date.now() - 120_000,
  kind: "message",
  title: `Title ${id}`,
  body: `Body ${id}`,
  read: false,
  ...over,
});

function harness(entries: ActivityEntry[]) {
  let push: (u: { unread: number; extra: number }) => void = () => undefined;
  const api = {
    collabActivity: vi.fn(async () => ({
      entries,
      unread: entries.filter((e) => !e.read).length,
      extra: 0,
    })),
    collabActivityRead: vi.fn(async () => ({ unread: 0 })),
    onCollabActivity: vi.fn((cb: (u: { unread: number; extra: number }) => void) => {
      push = cb;
    }),
  };
  const open = vi.fn();
  const ctx = { api, open } as unknown as Ctx;
  const act = createActivity(ctx);
  document.body.append(act.button, act.popover);
  return { api, open, act, push: (n: number) => push({ unread: n, extra: 0 }) };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Activity bell and popover", () => {
  it("shows the unread count on the bell and follows pushes", async () => {
    const h = harness([entry("a"), entry("b", { read: true })]);
    await flush();
    const badge = h.act.button.querySelector(".act-badge") as HTMLElement;
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("1");
    h.push(0);
    expect(badge.hidden).toBe(true);
    h.push(120);
    expect(badge.textContent).toBe("99+");
  });

  it("opens from outside its bell, and stays open when asked twice", async () => {
    const h = harness([entry("a")]);
    h.act.open();
    h.act.open();
    await flush();
    expect(h.act.popover.hidden).toBe(false);
    expect(h.act.button.getAttribute("aria-expanded")).toBe("true");
    expect(h.act.popover.querySelectorAll(".act-item")).toHaveLength(1);
  });

  it("opened from outside, it shows everything and not the filter chosen last", async () => {
    const h = harness([entry("a", { kind: "call" })]);
    h.act.button.click();
    await flush();
    (h.act.popover.querySelector('[data-filter="mention"]') as HTMLButtonElement).click();
    h.act.button.click();
    await flush();
    h.act.open();
    await flush();
    expect(h.api.collabActivity).toHaveBeenLastCalledWith({ filter: "all", limit: 50 });
    const on = h.act.popover.querySelector('[aria-pressed="true"]') as HTMLElement;
    expect(on.dataset["filter"]).toBe("all");
  });

  it("asks the laptop for the chosen filter, so every kind is reachable", async () => {
    const h = harness([entry("a", { kind: "pr", title: "Your turn on acme/api #412" })]);
    h.act.button.click();
    await flush();
    expect(h.api.collabActivity).toHaveBeenLastCalledWith({ filter: "all", limit: 50 });
    (h.act.popover.querySelector('[data-filter="mention"]') as HTMLButtonElement).click();
    await flush();
    expect(h.api.collabActivity).toHaveBeenLastCalledWith({ filter: "mention", limit: 50 });
    (h.act.popover.querySelector('[data-filter="unread"]') as HTMLButtonElement).click();
    await flush();
    expect(h.api.collabActivity).toHaveBeenLastCalledWith({ filter: "unread", limit: 50 });
  });

  it("has a Tasks filter that asks the laptop for task lines", async () => {
    const h = harness([entry("a", { kind: "task", title: "@bob updated a shared task" })]);
    h.act.button.click();
    await flush();
    const chip = h.act.popover.querySelector('[data-filter="task"]') as HTMLButtonElement;
    expect(chip.textContent).toBe("Tasks");
    chip.click();
    await flush();
    expect(h.api.collabActivity).toHaveBeenLastCalledWith({ filter: "task", limit: 50 });
  });

  it("Show more pages with the last line's id until a short page", async () => {
    const page = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => entry(`e${from + i}`));
    const h = harness([]);
    h.api.collabActivity
      .mockResolvedValueOnce({ entries: page(0, 50), unread: 0, extra: 0 })
      .mockResolvedValueOnce({ entries: page(50, 3), unread: 0, extra: 0 });
    h.act.button.click();
    await flush();
    expect(h.act.popover.querySelectorAll(".act-item")).toHaveLength(50);
    (h.act.popover.querySelector(".act-more") as HTMLButtonElement).click();
    await flush();
    expect(h.api.collabActivity).toHaveBeenLastCalledWith({
      filter: "all",
      limit: 50,
      before: "e49",
    });
    expect(h.act.popover.querySelectorAll(".act-item")).toHaveLength(53);
    expect(h.act.popover.querySelector(".act-more")).toBeNull();
  });

  it("clicking a line reads it and opens its conversation and thread", async () => {
    const h = harness([entry("a", { kind: "thread", conv: "c1", thread: "r1", login: "gaber" })]);
    h.act.button.click();
    await flush();
    (h.act.popover.querySelector(".act-item") as HTMLButtonElement).click();
    expect(h.api.collabActivityRead).toHaveBeenCalledWith({ id: "a" });
    expect(h.open).toHaveBeenCalledWith({ conv: "c1", thread: "r1", login: "gaber" });
    expect(h.act.popover.hidden).toBe(true);
  });

  it("a line with nowhere to go is only read", async () => {
    const h = harness([entry("a", { kind: "call" })]);
    h.act.button.click();
    await flush();
    (h.act.popover.querySelector(".act-item") as HTMLButtonElement).click();
    expect(h.open).not.toHaveBeenCalled();
    expect(h.api.collabActivityRead).toHaveBeenCalledTimes(1);
  });

  it("Mark all read reads everything and Escape closes", async () => {
    const h = harness([entry("a"), entry("b")]);
    h.act.button.click();
    await flush();
    (h.act.popover.querySelector(".act-mark") as HTMLButtonElement).click();
    expect(h.api.collabActivityRead).toHaveBeenCalledWith({ all: true });
    expect(h.act.popover.querySelectorAll(".is-unread")).toHaveLength(0);
    expect((h.act.button.querySelector(".act-badge") as HTMLElement).hidden).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(h.act.popover.hidden).toBe(true);
  });

  it("shows contact text as plain text", async () => {
    const h = harness([entry("a", { title: "<img src=x onerror=alert(1)>", body: "<b>x</b>" })]);
    h.act.button.click();
    await flush();
    expect(h.act.popover.querySelector("img")).toBeNull();
    expect(h.act.popover.querySelector(".act-l2")?.textContent).toBe("<b>x</b>");
  });
  it("hides marker lines from an Activity preview", async () => {
    const h = harness([
      entry("a", { body: "Shared a todo\njarvis-todo:x1" }),
      entry("b", { body: "jarvis-todo:y" }),
    ]);
    h.act.button.click();
    await flush();
    const previews = [...h.act.popover.querySelectorAll(".act-l2")].map((n) => n.textContent);
    expect(previews).toEqual(["Shared a todo"]);
  });
});
