import { describe, expect, it, vi } from "vitest";
import { buildConnectedService, type CallAction, type ConnectedNative } from "./connected-service";

function native(over: Partial<ConnectedNative> = {}): ConnectedNative {
  return {
    startService: vi.fn(() => true),
    stopService: vi.fn(),
    canUseFullScreenIntent: vi.fn(() => true),
    openFullScreenIntentSettings: vi.fn(),
    takePendingAction: vi.fn(() => null),
    setBootPolicy: vi.fn(),
    isIgnoringBatteryOptimizations: vi.fn(() => false),
    requestIgnoreBatteryOptimizations: vi.fn(),
    openSleepingAppsSettings: vi.fn(() => true),
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    ...over,
  };
}

describe("buildConnectedService", () => {
  it("without the native module (iOS, web, an older build) everything is a quiet no-op", () => {
    const s = buildConnectedService(() => null);
    expect(s.available()).toBe(false);
    expect(s.start("a", "b")).toBe(false);
    expect(() => s.stop()).not.toThrow();
    expect(s.canFullScreen()).toBe(false);
    expect(s.takePending()).toBeUndefined();
    expect(() => s.onCallAction(() => undefined)()).not.toThrow();
  });

  it("starts and stops the service, and says when Android refused", () => {
    const n = native({ startService: vi.fn(() => false) });
    const s = buildConnectedService(() => n);
    expect(s.available()).toBe(true);
    expect(s.start("Jarvis is connected", "text")).toBe(false);
    expect(n.startService).toHaveBeenCalledWith("Jarvis is connected", "text");
    s.stop();
    expect(n.stopService).toHaveBeenCalled();
  });

  it("a native throw is contained", () => {
    const s = buildConnectedService(() =>
      native({
        startService: vi.fn(() => {
          throw new Error("ForegroundServiceStartNotAllowedException");
        }),
      }),
    );
    expect(s.start("a", "b")).toBe(false);
  });

  it("only well-formed call actions reach the app", () => {
    let emit: (e: CallAction) => void = () => undefined;
    const remove = vi.fn();
    const n = native({
      addListener: vi.fn((_event, listener) => {
        emit = listener;
        return { remove };
      }),
    });
    const s = buildConnectedService(() => n);
    const seen: CallAction[] = [];
    const off = s.onCallAction((e) => seen.push(e));
    emit({ action: "decline", call: "C".repeat(22) });
    emit({ action: "hack" as never, call: "C".repeat(22) });
    emit({ action: "accept", call: "../x" });
    expect(seen).toEqual([{ action: "decline", call: "C".repeat(22) }]);
    off();
    expect(remove).toHaveBeenCalled();
  });

  it("takePending hands over one valid action, or nothing", () => {
    const pending = { action: "accept" as const, call: "C".repeat(22) };
    expect(
      buildConnectedService(() => native({ takePendingAction: () => pending })).takePending(),
    ).toEqual(pending);
    expect(
      buildConnectedService(() =>
        native({ takePendingAction: () => ({ action: "accept", call: "no good" }) }),
      ).takePending(),
    ).toBeUndefined();
  });
});

describe("battery and boot policy", () => {
  it("battery is undefined without the module and reflects it with one", () => {
    expect(buildConnectedService(() => null).battery()).toBeUndefined();
    const n = native({ isIgnoringBatteryOptimizations: vi.fn(() => false) });
    const b = buildConnectedService(() => n).battery()!;
    expect(b.ignoring).toBe(false);
    b.request();
    expect(n.requestIgnoreBatteryOptimizations).toHaveBeenCalled();
    expect(b.openSleepingApps()).toBe(true);
    expect(
      buildConnectedService(() =>
        native({ isIgnoringBatteryOptimizations: vi.fn(() => true) }),
      ).battery()!.ignoring,
    ).toBe(true);
  });

  it("native throws are contained", () => {
    const boom = () => {
      throw new Error("x");
    };
    const s = buildConnectedService(() =>
      native({ isIgnoringBatteryOptimizations: boom, setBootPolicy: boom }),
    );
    expect(s.battery()).toBeUndefined();
    expect(() => s.setBootPolicy(true, "a", "b")).not.toThrow();
  });

  it("passes the boot policy through, and is a no-op without the module", () => {
    const n = native();
    buildConnectedService(() => n).setBootPolicy(true, "t", "b");
    expect(n.setBootPolicy).toHaveBeenCalledWith(true, "t", "b");
    expect(() => buildConnectedService(() => null).setBootPolicy(false, "t", "b")).not.toThrow();
  });

  it("a failing open of the settings page reads as false", () => {
    const b = buildConnectedService(() =>
      native({
        openSleepingAppsSettings: () => {
          throw new Error("x");
        },
      }),
    ).battery()!;
    expect(b.openSleepingApps()).toBe(false);
  });
});
