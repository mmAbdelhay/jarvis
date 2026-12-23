import { describe, expect, test, vi } from "vitest";
import { buildPushNative, type PushNativeModule } from "./push-native";

const OPTIONS = {
  projectId: "jarvis-5f4f5",
  senderId: "123456789012",
  appId: "1:123456789012:android:0123456789abcdef",
  apiKey: `AIza${"A".repeat(35)}`,
};

function fake(over: Partial<PushNativeModule> = {}): PushNativeModule {
  return {
    pushInit: vi.fn(() => true),
    pushToken: vi.fn(async () => "tok"),
    pushDeleteToken: vi.fn(async () => undefined),
    pushKey: vi.fn(() => "a2V5"),
    pushOwner: vi.fn(() => "m1"),
    pushProject: vi.fn(() => "jarvis-5f4f5"),
    setAppState: vi.fn(),
    setPushFallback: vi.fn(),
    takePendingTap: vi.fn(() => null),
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    ...over,
  };
}

describe("buildPushNative", () => {
  test("a build without the module is unavailable and never throws", async () => {
    const n = buildPushNative(() => null);
    expect(n.available()).toBe(false);
    expect(n.takePendingTap()).toBeNull();
    expect(n.init(OPTIONS, "m1")).toBe(false);
    expect(n.key()).toBe("");
    expect(n.owner()).toBeNull();
    expect(() => n.setAppState(true, null)).not.toThrow();
    expect(() => n.onToken(() => undefined)()).not.toThrow();
    await expect(n.token()).rejects.toThrow("unavailable");
    await expect(n.deleteToken()).rejects.toThrow("unavailable");
  });

  test("passes options through in order", () => {
    const f = fake();
    const n = buildPushNative(() => f);
    expect(n.available()).toBe(true);
    expect(n.init(OPTIONS, "m1")).toBe(true);
    expect(f.pushInit).toHaveBeenCalledWith(
      OPTIONS.apiKey,
      OPTIONS.appId,
      OPTIONS.projectId,
      OPTIONS.senderId,
      "m1",
    );
  });

  test("forwards state, fallback, token and key calls", async () => {
    const f = fake();
    const n = buildPushNative(() => f);
    n.setAppState(true, "c1");
    n.setFallback("Jarvis", "Open Jarvis");
    expect(f.setAppState).toHaveBeenCalledWith(true, "c1");
    expect(f.setPushFallback).toHaveBeenCalledWith("Jarvis", "Open Jarvis");
    await expect(n.token()).resolves.toBe("tok");
    expect(n.key()).toBe("a2V5");
    expect(n.owner()).toBe("m1");
    expect(n.project()).toBe("jarvis-5f4f5");
  });

  test("a throwing native call degrades instead of throwing", () => {
    const f = fake({
      pushInit: vi.fn(() => {
        throw new Error("boom");
      }),
      takePendingTap: vi.fn(() => {
        throw new Error("boom");
      }),
    });
    const n = buildPushNative(() => f);
    expect(n.init(OPTIONS, "m1")).toBe(false);
    expect(n.takePendingTap()).toBeNull();
  });

  test("takePendingTap accepts only string maps", () => {
    expect(
      buildPushNative(() => fake({ takePendingTap: () => ({ kind: "message" }) })).takePendingTap(),
    ).toEqual({ kind: "message" });
    expect(
      buildPushNative(() =>
        fake({ takePendingTap: () => ({ kind: 1 }) as unknown as Record<string, string> }),
      ).takePendingTap(),
    ).toBeNull();
  });

  test("onToken subscribes and unsubscribes", () => {
    const remove = vi.fn();
    const cb = vi.fn();
    const f = fake({
      addListener: vi.fn((_e: "onPushToken", l: () => void) => {
        l();
        return { remove };
      }),
    });
    const off = buildPushNative(() => f).onToken(cb);
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    expect(remove).toHaveBeenCalled();
  });
});
