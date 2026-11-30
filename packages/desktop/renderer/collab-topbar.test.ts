// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mountCollabTopbar } from "./collab-topbar.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function layout(): void {
  document.body.innerHTML = `
    <div class="topbar">
      <div id="presence-stack" hidden></div>
      <button id="inbox-button" type="button"><span id="inbox-badge" hidden></span></button>
      <button id="my-status" type="button"><span id="my-status-label"></span></button>
    </div>`;
}

const contact = (login: string) => ({
  login,
  displayLogin: login,
  fp: "x",
  mbox: "m",
  state: "active" as const,
  roles: {},
  addedAt: 1,
});

function build(over: Record<string, unknown> = {}) {
  const handlers: {
    collab?: (u: unknown) => void;
    call?: (e: unknown) => void;
    work?: (s: unknown) => void;
    coedit?: (s: unknown) => void;
  } = {};
  const api = {
    collabContacts: vi.fn(async () => ["a", "b", "c", "d", "e"].map(contact)),
    collabPresence: vi.fn(async () => ({
      a: "online",
      b: "online",
      c: "online",
      d: "online",
      e: "offline",
    })),
    collabRequests: vi.fn(async () => []),
    workCards: vi.fn(async () => ({ cards: [], outgoing: [], shares: [], viewing: [] })),
    coeditStatus: vi.fn(async () => ({ owned: [], joined: [], invitations: [] })),
    callStatus: vi.fn(async () => ({ dnd: false, calls: [], history: [] })),
    callSetDnd: vi.fn(async ({ on }: { on: boolean }) => ({ dnd: on, calls: [], history: [] })),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      handlers.collab = cb;
    }),
    onCall: vi.fn((cb: (e: unknown) => void) => {
      handlers.call = cb;
    }),
    onWork: vi.fn((cb: (s: unknown) => void) => {
      handlers.work = cb;
    }),
    onCoedit: vi.fn((cb: (s: unknown) => void) => {
      handlers.coedit = cb;
    }),
    ...over,
  };
  return { api, handlers };
}

describe("collab top bar", () => {
  beforeEach(layout);

  it("shows up to 3 online contacts and a +N", async () => {
    const { api } = build();
    mountCollabTopbar(api as never, { onInbox: () => {} });
    await flush();
    const stack = document.getElementById("presence-stack") as HTMLElement;
    expect(stack.hidden).toBe(false);
    expect(stack.querySelectorAll(".collab-av").length).toBe(3);
    expect(stack.textContent).toContain("+1");
  });

  it("hides the stack when nobody is online and follows pushes", async () => {
    const { api, handlers } = build({
      collabPresence: vi.fn(async () => ({})),
    });
    mountCollabTopbar(api as never, { onInbox: () => {} });
    await flush();
    const stack = document.getElementById("presence-stack") as HTMLElement;
    expect(stack.hidden).toBe(true);
    handlers.collab?.({ presence: { a: "online" } });
    await flush();
    expect(stack.hidden).toBe(false);
    expect(stack.querySelectorAll(".collab-av").length).toBe(1);
    expect(stack.textContent).not.toContain("+");
  });

  it("badge is hidden at 0, shows the total, and stays in sync on pushes", async () => {
    const { api, handlers } = build();
    mountCollabTopbar(api as never, { onInbox: () => {} });
    await flush();
    const badgeEl = document.getElementById("inbox-badge") as HTMLElement;
    expect(badgeEl.hidden).toBe(true);
    handlers.collab?.({ requests: [{ login: "x" }, { login: "y" }] });
    await flush();
    expect(badgeEl.hidden).toBe(false);
    expect(badgeEl.textContent).toBe("2");
    handlers.work?.({ cards: [{ state: "pending" }], outgoing: [], shares: [], viewing: [] });
    handlers.coedit?.({ owned: [], joined: [], invitations: [{}] });
    await flush();
    expect(badgeEl.textContent).toBe("4");
  });

  it("drops an expired coedit invitation from the badge when it lapses", async () => {
    vi.useFakeTimers();
    try {
      const { api, handlers } = build();
      mountCollabTopbar(api as never, { onInbox: () => {} });
      await flush();
      const badgeEl = document.getElementById("inbox-badge") as HTMLElement;
      handlers.coedit?.({
        owned: [],
        joined: [],
        invitations: [{ sid: "s", expiresAt: Date.now() + 5000 }],
      });
      expect(badgeEl.textContent).toBe("1");
      vi.advanceTimersByTime(6000);
      expect(badgeEl.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the inbox button calls onInbox", async () => {
    const { api } = build();
    const onInbox = vi.fn();
    mountCollabTopbar(api as never, { onInbox });
    await flush();
    (document.getElementById("inbox-button") as HTMLButtonElement).click();
    expect(onInbox).toHaveBeenCalledTimes(1);
  });

  it("#my-status toggles Do Not Disturb and follows call pushes", async () => {
    const { api, handlers } = build();
    mountCollabTopbar(api as never, { onInbox: () => {} });
    await flush();
    const btn = document.getElementById("my-status") as HTMLButtonElement;
    expect(btn.textContent).toContain("Available");
    btn.click();
    await flush();
    expect(api.callSetDnd).toHaveBeenCalledWith({ on: true });
    expect(btn.textContent).toContain("Do Not Disturb");
    handlers.call?.({ type: "dnd", dnd: false });
    await flush();
    expect(api.callStatus.mock.calls.length).toBeGreaterThan(1);
    expect(btn.textContent).toContain("Available");
  });
});

describe("presence heartbeat", () => {
  it("asks collabPresence every 60 s, skips a hidden document, and feeds the stack", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get");
    try {
      hidden.mockReturnValue(false);
      const { api } = build();
      mountCollabTopbar(api as never, { onInbox: () => {} });
      await vi.advanceTimersByTimeAsync(0);
      expect(api.collabPresence).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.collabPresence).toHaveBeenCalledTimes(2);
      hidden.mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.collabPresence).toHaveBeenCalledTimes(2);
      hidden.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.collabPresence).toHaveBeenCalledTimes(3);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });
});
