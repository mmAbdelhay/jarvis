// Main's end of PT apps/desktop/src/main/action-events.ts (its notification cases ported): the
// core's tracker:alert pushes shown natively, a click opening Tracker → Approvals on that action,
// and PT's pending approval for a window that wasn't listening yet.
import { describe, expect, it, vi } from "vitest";
import type { NativeNotification, NotificationOptions } from "./desktop-alerts.js";
import { createPendingApproval, createTrackerAlerts } from "./tracker-alerts.js";
import type { TrackerAlert } from "./tracker-action-events.js";

interface FakeNotification {
  options: NotificationOptions;
  shown: number;
  closed: number;
  click: () => void;
  dismiss: () => void;
}

const fakeNotifications = () => {
  const created: FakeNotification[] = [];
  const create = (options: NotificationOptions): NativeNotification => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const fire = (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    };
    const entry: FakeNotification = {
      options,
      shown: 0,
      closed: 0,
      click: () => fire("click"),
      dismiss: () => fire("close"),
    };
    created.push(entry);
    return {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      },
      show: () => {
        entry.shown += 1;
      },
      // Electron emits `close` when a notification is closed from code too.
      close: () => {
        entry.closed += 1;
        fire("close");
      },
    } as NativeNotification;
  };
  return { created, create };
};

const alert = (overrides: Partial<TrackerAlert> = {}): TrackerAlert => ({
  actionId: "action-1",
  kind: "approval",
  title: "Tracker: approval needed",
  body: "Test action on backend, asked by claude.",
  ...overrides,
});

const setup = ({ supported = true, focused = false } = {}) => {
  const notifications = fakeNotifications();
  const pending = createPendingApproval();
  const focus = vi.fn();
  const send = vi.fn<(actionId: string) => void>();
  const log = vi.fn<(line: string) => void>();
  const alerts = createTrackerAlerts({
    supported: () => supported,
    create: notifications.create,
    isFocused: () => focused,
    focus,
    pending,
    send,
    log,
  });
  return { alerts, created: notifications.created, pending, focus, send, log };
};

describe("createTrackerAlerts", () => {
  it("shows an alert natively with its title and body", () => {
    const { alerts, created } = setup();

    alerts.handle("tracker:alert", alert());

    expect(created.map(({ options, shown }) => ({ options, shown }))).toEqual([
      {
        options: {
          title: "Tracker: approval needed",
          body: "Test action on backend, asked by claude.",
          silent: false,
        },
        shown: 1,
      },
    ]);
  });

  it("opens the approval it was about when clicked: the window, the pending request, the push", () => {
    const { alerts, created, pending, focus, send } = setup();

    alerts.handle("tracker:alert", alert({ actionId: "action-7" }));
    expect(send).not.toHaveBeenCalled();
    created[0]?.click();

    expect(focus).toHaveBeenCalledOnce();
    expect(pending.peek()).toBe("action-7");
    expect(send).toHaveBeenCalledExactlyOnceWith("action-7");
  });

  it("opens Approvals on the action of a finished, failed or kept-conflict run too", () => {
    const { alerts, created, send } = setup();

    alerts.handle("tracker:alert", alert({ actionId: "action-3", kind: "conflict" }));
    created[0]?.click();

    expect(send).toHaveBeenCalledExactlyOnceWith("action-3");
  });

  it("skips quietly when notifications are not supported", () => {
    const { alerts, created, log } = setup({ supported: false });

    alerts.handle("tracker:alert", alert());

    expect(created).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("shows an approval request while the window has focus, but not a run's outcome", () => {
    const { alerts, created } = setup({ focused: true });

    alerts.handle("tracker:alert", alert({ actionId: "action-2", kind: "succeeded" }));
    alerts.handle("tracker:alert", alert({ actionId: "action-3", kind: "failed" }));
    alerts.handle("tracker:alert", alert());

    expect(created.map(({ options }) => options.title)).toEqual(["Tracker: approval needed"]);
  });

  it("reports a notification that fails to show, never throwing", () => {
    const { log } = setup();
    const failing = createTrackerAlerts({
      supported: () => true,
      create: () => {
        throw new Error("no notification server");
      },
      isFocused: () => false,
      focus: () => undefined,
      pending: createPendingApproval(),
      send: () => undefined,
      log,
    });

    expect(() => {
      failing.handle("tracker:alert", alert());
    }).not.toThrow();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "tracker: notification not shown: no notification server",
    );
  });

  it("closes an approval's notification once the request is decided", () => {
    const { alerts, created } = setup();

    alerts.handle("tracker:alert", alert());
    alerts.handle("tracker:actionChanged", { actionId: "action-1", state: "awaiting-approval" });
    expect(created[0]?.closed).toBe(0);

    alerts.handle("tracker:actionChanged", { actionId: "action-1", state: "rejected" });
    alerts.handle("tracker:actionChanged", { actionId: "action-1", state: "rejected" });

    expect(created[0]?.closed).toBe(1);
  });

  it("closes an approval's earlier notification when the same request alerts again", () => {
    const { alerts, created } = setup();

    alerts.handle("tracker:alert", alert({ actionId: "action-1" }));
    alerts.handle("tracker:alert", alert({ actionId: "action-2" }));
    alerts.handle("tracker:alert", alert({ actionId: "action-1", body: "Asked again." }));

    // One notification per request: the first is closed, the other request's left alone.
    expect(created.map(({ closed, shown }) => ({ closed, shown }))).toEqual([
      { closed: 1, shown: 1 },
      { closed: 0, shown: 1 },
      { closed: 0, shown: 1 },
    ]);
    // The decision closes the one that replaced it.
    alerts.handle("tracker:actionChanged", { actionId: "action-1", state: "approved" });
    expect(created.map(({ closed }) => closed)).toEqual([1, 0, 1]);
  });

  it("lets go of a clicked or dismissed notification, so a decision closes nothing", () => {
    const { alerts, created, send } = setup();

    alerts.handle("tracker:alert", alert({ actionId: "action-1" }));
    alerts.handle("tracker:alert", alert({ actionId: "action-2" }));
    created[0]?.click();
    created[1]?.dismiss();
    alerts.handle("tracker:actionChanged", { actionId: "action-1", state: "running" });
    alerts.handle("tracker:actionChanged", { actionId: "action-2", state: "rejected" });

    expect(send).toHaveBeenCalledExactlyOnceWith("action-1");
    expect(created.map(({ closed }) => closed)).toEqual([0, 0]);
  });

  it("leaves an outcome's notification open when its action changes", () => {
    const { alerts, created } = setup();

    alerts.handle("tracker:alert", alert({ kind: "conflict" }));
    alerts.handle("tracker:actionChanged", { actionId: "action-1", state: "aborted" });

    expect(created[0]?.closed).toBe(0);
  });

  it("ignores other channels and malformed payloads", () => {
    const { alerts, created } = setup();

    alerts.handle("collab:alert", alert());
    alerts.handle("tracker:alert", null);
    alerts.handle("tracker:alert", { ...alert(), kind: "party" });
    alerts.handle("tracker:alert", { ...alert(), actionId: 7 });
    alerts.handle("tracker:actionChanged", null);

    expect(created).toEqual([]);
  });
});

describe("createPendingApproval", () => {
  it("hands the latest clicked request over once, then nothing", () => {
    const pending = createPendingApproval();

    expect(pending.take()).toBeNull();
    pending.set("action-1");
    pending.set("action-2");

    expect(pending.peek()).toBe("action-2");
    expect(pending.take()).toBe("action-2");
    expect(pending.take()).toBeNull();
  });
});
