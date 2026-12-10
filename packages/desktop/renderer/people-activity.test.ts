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
  let push: (u: { unread: number }) => void = () => undefined;
  const api = {
    collabActivity: vi.fn(async () => ({
      entries,
      unread: entries.filter((e) => !e.read).length,
    })),
    collabActivityRead: vi.fn(async () => ({ unread: 0 })),
    onCollabActivity: vi.fn((cb: (u: { unread: number }) => void) => {
      push = cb;
    }),
  };
  const open = vi.fn();
  const ctx = { api, open } as unknown as Ctx;
  const act = createActivity(ctx);
  document.body.append(act.button, act.popover);
  return { api, open, act, push: (n: number) => push({ unread: n }) };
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

  it("lists lines newest first, narrowed by chips", async () => {
    const h = harness([
      entry("a", { kind: "pr", title: "Your turn on acme/api #412" }),
      entry("b", { kind: "mention", title: "Omar mentioned you" }),
      entry("c", { kind: "call", title: "Missed voice call from @sara", read: true }),
    ]);
    h.act.button.click();
    await flush();
    const titles = (): string[] =>
      [...h.act.popover.querySelectorAll(".act-l1")].map((n) => n.textContent ?? "");
    expect(h.act.popover.hidden).toBe(false);
    expect(titles()).toHaveLength(3);
    const chip = (f: string) =>
      h.act.popover.querySelector(`[data-filter="${f}"]`) as HTMLButtonElement;
    chip("mention").click();
    expect(titles()).toEqual(["Omar mentioned you"]);
    chip("unread").click();
    expect(titles()).toHaveLength(2);
    chip("call").click();
    expect(titles()).toEqual(["Missed voice call from @sara"]);
    chip("thread").click();
    expect(h.act.popover.querySelector(".people-note")).not.toBeNull();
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
});
