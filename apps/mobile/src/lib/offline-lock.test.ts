import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySecrets } from "./fake-vault";
import { createOfflineGrace, OFFLINE_GRACE_MS, trackContact } from "./offline-grace";
import { type OfflineLock, watchOfflineLock } from "./offline-lock";
import type { ClientState, RpcClient } from "./rpc-client";

const DAY = 24 * 60 * 60 * 1000;

function fakeClient(initial: ClientState) {
  let state = initial;
  const listeners = new Set<(s: ClientState, detail?: unknown) => void>();
  return {
    state: () => state,
    // A listener may declare fewer arguments than the real client passes.
    onState(cb: (s: ClientState, detail?: unknown) => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    set(next: ClientState) {
      state = next;
      for (const cb of [...listeners]) cb(next);
    },
  };
}

function harness(initial: ClientState) {
  const keychain = memorySecrets();
  const grace = createOfflineGrace(keychain.store, () => Date.now());
  const fake = fakeClient(initial);
  const client = fake as typeof fake & Pick<RpcClient, "onState">;
  const seen: OfflineLock[] = [];
  const watch = () => watchOfflineLock(client, "A_1", grace, (lock) => seen.push(lock));
  return { keychain, grace, client, seen, watch, last: () => seen.at(-1) };
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100 * DAY);
});
afterEach(() => vi.useRealTimers());

describe("watchOfflineLock", () => {
  it("shows nothing cached until the grace has been read", async () => {
    const h = harness("reconnecting");
    await h.grace.contact("A_1");
    h.watch();
    expect(h.seen).toEqual(["checking"]);
    await tick();
    expect(h.last()).toBe("open");
  });

  it("locks once 7 days pass without the laptop, while the app stays up", async () => {
    const h = harness("open");
    trackContact(h.client, "A_1", h.grace);
    h.watch();
    h.client.set("reconnecting");
    await tick();
    expect(h.last()).toBe("open");
    await tick(OFFLINE_GRACE_MS - DAY);
    expect(h.last()).toBe("open");
    await tick(DAY + 60_000);
    expect(h.last()).toBe("locked");
  });

  it("returns at the next contact, and deletes nothing on the way", async () => {
    const h = harness("closed");
    await h.grace.contact("A_1");
    await tick(8 * DAY);
    h.watch();
    await tick();
    expect(h.last()).toBe("locked");
    expect(h.keychain.values.size).toBe(1);
    h.client.set("open");
    expect(h.last()).toBe("open");
  });

  it("keeps cached work hidden while secure storage does not answer", async () => {
    const h = harness("closed");
    h.keychain.broken.get = true;
    h.watch();
    await tick();
    expect(h.last()).toBe("checking");
  });

  it("never locks while signed in, or with no machine", async () => {
    const h = harness("open");
    h.watch();
    await tick(OFFLINE_GRACE_MS + DAY);
    expect(h.seen).toEqual(["open"]);
    const seen: OfflineLock[] = [];
    watchOfflineLock(h.client, null, h.grace, (lock) => seen.push(lock));
    expect(seen).toEqual(["open"]);
  });

  it("stops", async () => {
    const h = harness("closed");
    const stop = h.watch();
    stop();
    await tick(10 * DAY);
    expect(h.seen).toEqual(["checking"]);
  });
});
