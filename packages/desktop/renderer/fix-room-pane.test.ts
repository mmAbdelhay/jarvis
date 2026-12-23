// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FixApi } from "./fix-room-dialogs.js";
import { mountFixRoomPane, splitLoc } from "./fix-room-pane.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
beforeEach(() => {
  document.body.innerHTML = "";
});
afterEach(() => {
  vi.restoreAllMocks();
});
const text = (): string => document.body.textContent ?? "";
const button = (label: string): HTMLButtonElement => {
  const b = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((x) =>
    (x.textContent ?? "").trim().startsWith(label),
  );
  if (b === undefined) throw new Error(`no button ${label}`);
  return b;
};

describe("splitLoc", () => {
  it("pulls file:line out of a finding title", () => {
    expect(splitLoc("refreshToken() can run twice src/auth/session.ts:88")).toEqual({
      title: "refreshToken() can run twice",
      loc: "src/auth/session.ts:88",
    });
    expect(splitLoc("Retry loop has no bound")).toEqual({ title: "Retry loop has no bound" });
  });
});

describe("fix room pane", () => {
  const view = {
    team: "j-0123456789ab",
    title: "Fix · acme/api#412",
    host: "me",
    hosted: true,
    state: "open",
    confirmed: 1,
    total: 2,
    members: ["me", "gaber"],
    agents: [{ sessionId: "s1", label: "api · fix/a", state: "active" }],
  };

  it("reads and posts through { fix: team }, and Disconnect asks then disconnects", async () => {
    const api = {
      roomsMessages: vi.fn(async () => ({
        messages: [{ seq: 1, from: "host.user", text: "hello", at: 1 }],
        people: [],
        stale: false,
        status: "ready",
      })),
      roomsTasks: vi.fn(async () => ({
        tasks: [
          {
            number: 3,
            status: "claimed",
            blocked: false,
            title: "Token race src/auth/session.ts:131",
            createdBy: "x",
          },
          { number: 7, status: "open", blocked: true, title: "Retry loop", createdBy: "x" },
        ],
        people: [],
        stale: false,
        status: "ready",
      })),
      roomsPost: vi.fn(async () => ({ seq: 2 })),
      fixroomDisconnect: vi.fn(async () => undefined),
      fixroomSetMembers: vi.fn(async () => undefined),
      fixroomOpenOptions: vi.fn(async () => ({
        members: [
          { login: "gaber", reason: "added", role: "ok", checked: true },
          { login: "lina", reason: "added", role: "ok", checked: false },
          { login: "noor", reason: "added", role: "needs-agent-chat", checked: false },
        ],
      })),
    };
    const changed = vi.fn();
    const onThread = vi.fn();
    const pane = mountFixRoomPane(api as unknown as FixApi, {
      team: "j-0123456789ab",
      conv: "d1",
      root: "m1",
      view: () => view as never,
      me: "me",
      fail: vi.fn(),
      changed,
      onThread,
    });
    document.body.append(pane.el);
    await flush();
    expect(api.roomsMessages).toHaveBeenCalledWith({ fix: "j-0123456789ab" });
    expect(api.roomsTasks).toHaveBeenCalledWith({ fix: "j-0123456789ab" });
    expect(text()).toContain("hello");
    expect(text()).toContain("#3 Token race");
    expect(document.querySelector(".fixroom-finding-loc")?.textContent).toBe(
      "src/auth/session.ts:131",
    );
    expect(document.querySelector(".fixroom-st--claimed")?.textContent).toBe("Claimed");
    expect(document.querySelector(".fixroom-st--blocked")?.textContent).toBe("Blocked");
    expect(document.querySelector(".fixroom-dialog")).toBeNull();
    button("Thread").click();
    expect(onThread).toHaveBeenCalled();
    // Only people who could actually be added are offered: role ok, not already in.
    const offered = [...document.querySelectorAll(".fixroom-add-select option")].map(
      (o) => o.textContent,
    );
    expect(offered).toEqual(["@lina"]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    button("Disconnect").click();
    await flush();
    expect(api.fixroomDisconnect).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    button("Disconnect").click();
    await flush();
    expect(api.fixroomDisconnect).toHaveBeenCalledWith({ sessionId: "s1" });
    expect(changed).toHaveBeenCalled();
    const input = document.querySelector(".room-input") as HTMLTextAreaElement;
    input.value = "go ahead";
    button("Post").click();
    await flush();
    expect(api.roomsPost).toHaveBeenCalledWith({ fix: "j-0123456789ab", text: "go ahead" });
  });
  it("keeps a closed room's findings, messages and history, with no composer", async () => {
    const closed = { ...view, state: "closed", hosted: false, confirmed: 1, total: 2 };
    const api = {
      roomsMessages: vi.fn(async () => ({
        messages: [{ seq: 1, from: "host.user", text: "old news", at: 1 }],
        people: [],
        stale: false,
        status: "ready",
      })),
      roomsTasks: vi.fn(async () => ({
        tasks: [
          { number: 1, status: "confirmed", blocked: false, title: "Done one", createdBy: "x" },
          { number: 2, status: "open", blocked: false, title: "Still open", createdBy: "x" },
          { number: 3, status: "open", blocked: false, title: "Why?", createdBy: "x", human: true },
        ],
        people: [],
        stale: false,
        status: "ready",
      })),
      roomsPost: vi.fn(),
      fixroomOpenOptions: vi.fn(async () => ({ members: [] })),
    };
    const pane = mountFixRoomPane(api as unknown as FixApi, {
      team: "j-0123456789ab",
      conv: "d1",
      root: "m1",
      view: () => closed as never,
      me: "me",
      fail: vi.fn(),
      changed: vi.fn(),
      onThread: vi.fn(),
    });
    document.body.append(pane.el);
    await flush();
    expect(text()).toContain("old news");
    expect(text()).not.toContain("No messages yet");
    expect(document.querySelector(".fixroom-st--confirmed")?.textContent).toBe("Confirmed");
    expect(document.querySelector(".fixroom-st--human")?.textContent).toBe("Needs human");
    expect(document.querySelectorAll(".fixroom-finding")).toHaveLength(3);
    // Read-only: neither the box nor the Post button is on screen.
    expect(document.querySelector(".room-input")).toBeNull();
    expect(document.querySelector(".room-composer")).toBeNull();
    expect(text()).toContain("Fix room closed");
  });
  it("says when a closed room's history is from, or that none was kept, and a decided decision", async () => {
    const closed = { ...view, state: "closed", hosted: false };
    const mount = async (m: Record<string, unknown>, tasks: unknown[]) => {
      document.body.innerHTML = "";
      const api = {
        roomsMessages: vi.fn(async () => ({
          messages: [],
          people: [],
          stale: false,
          status: "ready",
          ...m,
        })),
        roomsTasks: vi.fn(async () => ({ tasks, people: [], stale: false, status: "ready" })),
        roomsPost: vi.fn(),
        fixroomOpenOptions: vi.fn(async () => ({ members: [] })),
      };
      const pane = mountFixRoomPane(api as unknown as FixApi, {
        team: "j-0123456789ab",
        conv: "d1",
        root: "m1",
        view: () => closed as never,
        me: "me",
        fail: vi.fn(),
        changed: vi.fn(),
        onThread: vi.fn(),
      });
      document.body.append(pane.el);
      await flush();
    };
    await mount({ asOf: 1_700_000_000_000 }, [
      {
        number: 3,
        status: "confirmed",
        blocked: false,
        title: "Why?",
        createdBy: "x",
        human: true,
      },
    ]);
    expect(text()).toContain("History as of");
    expect(document.querySelector(".fixroom-st--human")?.textContent).toBe("Decided");
    await mount({ notKept: true }, []);
    expect(text()).toContain("No history was kept");
    expect(text()).not.toContain("No messages yet");
  });
});
