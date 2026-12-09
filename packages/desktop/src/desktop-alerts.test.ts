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
  it("does nothing where the system has no notifications", () => {
    const { alerts, notes } = setup({ supported: () => false });
    alerts.handle(message);
    expect(notes).toHaveLength(0);
    expect(alerts.test()).toBe(false);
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
  it("a missed call or an online contact opens that person; the test notification shows", () => {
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
    expect(alerts.test()).toBe(true);
    expect(notes[1]?.options.title).toBe("Jarvis");
  });
});
