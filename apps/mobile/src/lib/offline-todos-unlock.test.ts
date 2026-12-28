import { describe, expect, it, vi } from "vitest";
import {
  createOfflineTodosUnlock,
  offlineTodosUnlockAllowed,
  subscribeSynced,
} from "./offline-todos-unlock";

describe("offline todos unlock flag", () => {
  it("starts locked, unlocks, clears and notifies", () => {
    const flag = createOfflineTodosUnlock();
    const seen = vi.fn();
    flag.subscribe(seen);
    expect(flag.get()).toBe(false);
    flag.unlock();
    expect(flag.get()).toBe(true);
    flag.clear();
    expect(flag.get()).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
    flag.clear();
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("clears when the client opens", () => {
    const flag = createOfflineTodosUnlock();
    flag.unlock();
    flag.connectionChanged("closed");
    expect(flag.get()).toBe(true);
    flag.connectionChanged("open");
    expect(flag.get()).toBe(false);
  });

  it("clears when the app leaves the foreground", () => {
    const flag = createOfflineTodosUnlock();
    flag.unlock();
    flag.appStateChanged("active");
    expect(flag.get()).toBe(true);
    flag.appStateChanged("background");
    expect(flag.get()).toBe(false);
  });

  it("a machine switch clears the offline todos flag and the new tree sees false", () => {
    const flag = createOfflineTodosUnlock();
    flag.unlock();
    // The new tree rendered before the old one's cleanup: its state is stale.
    let newTree = flag.get();
    expect(newTree).toBe(true);
    flag.clear(); // prepareSwitch / old tree cleanup
    const stop = subscribeSynced(flag, (v) => (newTree = v));
    expect(newTree).toBe(false);
    flag.unlock();
    expect(newTree).toBe(true);
    flag.appStateChanged("background");
    expect(newTree).toBe(false);
    stop();
  });

  it("is offered only without a connection, with a cache and a device check", () => {
    const base = {
      state: "closed" as const,
      hasCache: true,
      deviceCheckAvailable: true,
      graceOpen: true,
    };
    expect(offlineTodosUnlockAllowed(base)).toBe(true);
    expect(offlineTodosUnlockAllowed({ ...base, state: "open" })).toBe(false);
    expect(offlineTodosUnlockAllowed({ ...base, hasCache: false })).toBe(false);
    expect(offlineTodosUnlockAllowed({ ...base, deviceCheckAvailable: false })).toBe(false);
    expect(offlineTodosUnlockAllowed({ ...base, graceOpen: false })).toBe(false);
  });
});
