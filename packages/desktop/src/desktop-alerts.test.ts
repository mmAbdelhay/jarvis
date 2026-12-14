import { describe, expect, it, vi } from "vitest";
import {
  createDesktopAlerts,
  type DesktopAlertsDeps,
  type NotificationOptions,
} from "./desktop-alerts.js";

type Fake = {
  options: NotificationOptions;
  shown: boolean;
  closed: boolean;
  handlers: Record<string, ((...a: unknown[]) => void)[]>;
  emit(event: string, ...args: unknown[]): void;
};

function setup(over: Partial<DesktopAlertsDeps> = {}) {
  const notes: Fake[] = [];
  const deps: DesktopAlertsDeps = {
    platform: "darwin",
    supported: () => true,
    create: (options) => {
      const f: Fake = {
        options,
        shown: false,
        closed: false,
        handlers: {},
        emit(event, ...args) {
          for (const h of f.handlers[event] ?? []) h(...args);
        },
      };
      notes.push(f);
      return {
        show: () => {
          f.shown = true;
        },
        close: () => {
          f.closed = true;
          f.emit("close");
        },
        on: (event: string, h: (...a: unknown[]) => void) => {
          f.handlers[event] = [...(f.handlers[event] ?? []), h];
        },
      } as never;
    },
    isFocused: () => false,
    focus: vi.fn(),
    open: vi.fn(),
    callAction: vi.fn(),
    bounce: vi.fn(() => 7),
    cancelBounce: vi.fn(),
    flash: vi.fn(),
    labels: { accept: "Accept", decline: "Decline", test: "Jarvis", testBody: "Test" },
    ...over,
  };
  return { alerts: createDesktopAlerts(deps), notes, deps };
}

const message = {
  kind: "message" as const,
  title: "Jarvis",
  body: "Gaber: iknow",
  conv: "d1",
  login: "gaber",
  sound: true,
};

describe("desktop alerts: messages", () => {
  it("shows a silent native notification whose click focuses and opens the conversation", () => {
    const { alerts, notes, deps } = setup();
    alerts.handle(message);
    expect(notes[0]?.shown).toBe(true);
    expect(notes[0]?.options).toMatchObject({ body: "Gaber: iknow", silent: true });
    notes[0]?.emit("click");
    expect(deps.focus).toHaveBeenCalled();
    expect(deps.open).toHaveBeenCalledWith({ conv: "d1", login: "gaber" });
  });
  it("skips the conversation shown in a focused window, not another one or a blurred window", () => {
    let focused = true;
    const { alerts, notes } = setup({ isFocused: () => focused });
    alerts.setViewing("d1");
    alerts.handle(message);
    expect(notes).toHaveLength(0);
    alerts.handle({ ...message, conv: "d2" });
    expect(notes).toHaveLength(1);
    focused = false;
    alerts.handle(message);
    expect(notes).toHaveLength(2);
  });
  it("a reply is skipped only while its own thread panel is open, and a click opens the thread", () => {
    const { alerts, notes, deps } = setup({ isFocused: () => true });
    const reply = { ...message, thread: "t1" };
    alerts.setViewing("d1");
    alerts.handle(reply);
    expect(notes).toHaveLength(1);
    notes[0]?.emit("click");
    expect(deps.open).toHaveBeenCalledWith({ conv: "d1", login: "gaber", thread: "t1" });
    alerts.setViewing("d1", "t2");
    alerts.handle(reply);
    expect(notes).toHaveLength(2);
    alerts.setViewing("d1", "t1");
    alerts.handle(reply);
    expect(notes).toHaveLength(2);
  });
  it("does nothing where the system has no notifications", async () => {
    const { alerts, notes } = setup({ supported: () => false });
    alerts.handle(message);
    expect(notes).toHaveLength(0);
    expect(await alerts.test()).toEqual({ supported: false });
  });
});

describe("desktop alerts: calls", () => {
  const call = {
    kind: "call" as const,
    title: "Jarvis",
    body: "@gaber is calling",
    call: "c1",
    login: "gaber",
    sound: false,
  };
  it("macOS: Accept and Decline, a critical Dock bounce, all stopped when it ends", () => {
    const { alerts, notes, deps } = setup();
    alerts.handle(call);
    expect(notes[0]?.options).toMatchObject({
      actions: [{ type: "button", text: "Accept" }],
      closeButtonText: "Decline",
      silent: true,
    });
    expect(deps.bounce).toHaveBeenCalled();
    notes[0]?.emit("action", {}, 0);
    expect(deps.callAction).toHaveBeenCalledWith("c1", "accept");
    expect(deps.cancelBounce).toHaveBeenCalledWith(7);
    expect(notes[0]?.closed).toBe(true);
    // Closing it after Accept does not decline.
    expect(deps.callAction).toHaveBeenCalledTimes(1);
  });
  it("macOS: the Decline (close) button declines; the call ending elsewhere just closes it", () => {
    const { alerts, notes, deps } = setup();
    alerts.handle(call);
    notes[0]?.emit("close");
    expect(deps.callAction).toHaveBeenCalledWith("c1", "decline");
    alerts.handle({ ...call, call: "c2" });
    alerts.handle({ kind: "call-end", title: "", body: "", call: "c2", sound: false });
    expect(notes[1]?.closed).toBe(true);
    expect(deps.callAction).toHaveBeenCalledTimes(1);
  });
  it("Linux: no buttons, a click opens the call, the frame flashes until it ends", () => {
    const { alerts, notes, deps } = setup({ platform: "linux" });
    alerts.handle(call);
    expect(notes[0]?.options.actions).toBeUndefined();
    expect(deps.flash).toHaveBeenLastCalledWith(true);
    notes[0]?.emit("click");
    expect(deps.focus).toHaveBeenCalled();
    alerts.handle({ kind: "call-end", title: "", body: "", call: "c1", sound: false });
    expect(deps.flash).toHaveBeenLastCalledWith(false);
    expect(deps.bounce).not.toHaveBeenCalled();
  });
});

describe("desktop alerts: the rest", () => {
  it("a missed call or an online contact opens that person; the test notification shows", async () => {
    const { alerts, notes, deps } = setup();
    alerts.handle({
      kind: "missed-call",
      title: "Jarvis",
      body: "Missed voice call from G",
      login: "gaber",
      sound: false,
    });
    notes[0]?.emit("click");
    expect(deps.open).toHaveBeenCalledWith({ login: "gaber" });
    const test = alerts.test();
    notes[1]?.emit("show");
    expect(await test).toEqual({ supported: true });
    expect(notes[1]?.options.title).toBe("Jarvis");
  });

  it("logs a notification the system refused, and the test button reports it", async () => {
    const log = vi.fn();
    const { alerts, notes } = setup({ log });
    alerts.handle(message);
    notes[0]?.emit("failed", {}, "notifications are not allowed");
    expect(log).toHaveBeenCalledWith("notification not delivered: notifications are not allowed");
    const test = alerts.test();
    notes[1]?.emit("failed", {}, "denied");
    expect(await test).toEqual({ supported: true, failed: "denied" });
  });

  it("the test reports unconfirmed, never sent, when the system answers neither way in time", async () => {
    const { alerts } = setup({ testWaitMs: 5 });
    expect(await alerts.test()).toEqual({ supported: true, unconfirmed: true });
  });

  it("listens before show(), so an answer given at once is seen", async () => {
    const { alerts } = setup({
      create: () => {
        const handlers: Record<string, ((...a: unknown[]) => void)[]> = {};
        return {
          show: () => {
            for (const h of handlers["failed"] ?? []) h({}, "denied");
          },
          close: () => undefined,
          on: (event: string, h: (...a: unknown[]) => void) => {
            handlers[event] = [...(handlers[event] ?? []), h];
          },
        } as never;
      },
    });
    expect(await alerts.test()).toEqual({ supported: true, failed: "denied" });
  });
});
