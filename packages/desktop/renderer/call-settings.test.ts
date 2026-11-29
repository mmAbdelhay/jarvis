// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallEvent, CallStatus } from "../src/core/collab-calls.js";
import { renderCallSettings } from "./call-settings.js";

const row = (over: Partial<CallStatus["history"][number]> = {}) => ({
  call: "c".repeat(22),
  caller: "alice",
  direction: "in" as const,
  peer: "alice",
  members: "alice,me",
  kind: "video" as const,
  outcome: "missed",
  startedAt: Date.UTC(2026, 0, 2, 10, 0),
  endedAt: Date.UTC(2026, 0, 2, 10, 1),
  ...over,
});

function setup(status: CallStatus) {
  let push: ((e: CallEvent) => void) | undefined;
  const api = {
    callStatus: vi.fn(async () => status),
    callSetDnd: vi.fn(async ({ on }: { on: boolean }) => ({ ...status, dnd: on })),
    onCall: vi.fn((cb: (e: CallEvent) => void) => {
      push = cb;
    }),
  };
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = renderCallSettings(root, api);
  return { api, root, dispose, push: (e: CallEvent) => push?.(e) };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

beforeEach(() => document.body.replaceChildren());

describe("call settings", () => {
  it("shows Do Not Disturb and toggles it", async () => {
    const t = setup({ dnd: false, calls: [], history: [] });
    await flush();
    const box = t.root.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(box.checked).toBe(false);
    box.click();
    await flush();
    expect(t.api.callSetDnd).toHaveBeenCalledWith({ on: true });
    expect(t.root.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(true);
  });

  it("lists recent calls as text, and refreshes on a history push", async () => {
    const t = setup({
      dnd: false,
      calls: [],
      history: [row(), row({ peer: "<img src=x>", outcome: "completed", direction: "out" })],
    });
    await flush();
    expect(t.root.textContent).toContain("Missed video call from @alice");
    expect(t.root.textContent).toContain("Video call with @<img src=x>");
    expect(t.root.querySelector("img")).toBeNull();
    t.push({ type: "history" });
    await flush();
    expect(t.api.callStatus).toHaveBeenCalledTimes(2);
  });

  it("says when there are no calls, and shows an error when status fails", async () => {
    const t = setup({ dnd: false, calls: [], history: [] });
    await flush();
    expect(t.root.textContent).toContain("No calls yet");
    t.api.callStatus.mockRejectedValueOnce(new Error("x"));
    t.push({ type: "history" });
    await flush();
    expect(t.root.textContent).toContain("Couldn't read your calls");
  });
});
