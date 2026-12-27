import { describe, expect, it } from "vitest";
import { memorySecrets } from "./fake-vault";
import {
  createOfflineGrace,
  OFFLINE_GRACE_MS,
  offlineGraceState,
  trackContact,
} from "./offline-grace";
import type { ClientState, RpcClient } from "./rpc-client";

const DAY = 24 * 60 * 60 * 1000;
const T = 100 * DAY;
const record = { contactAt: T, seenAt: T };

describe("offlineGraceState", () => {
  it("is 7 days", () => {
    expect(OFFLINE_GRACE_MS).toBe(7 * DAY);
  });
  it("is open inside the window and locked from 7 days on", () => {
    expect(offlineGraceState(record, T)).toBe("open");
    expect(offlineGraceState(record, T + 7 * DAY - 1)).toBe("open");
    expect(offlineGraceState(record, T + 7 * DAY)).toBe("locked");
  });
  it("is locked with no contact recorded", () => {
    expect(offlineGraceState(undefined, T)).toBe("locked");
  });
  it("counts from the highest time seen", () => {
    expect(offlineGraceState({ contactAt: T, seenAt: T + 8 * DAY }, T + DAY)).toBe("locked");
  });
  it("is locked when the clock was turned back, but not for a small correction", () => {
    expect(offlineGraceState({ contactAt: T, seenAt: T + 6 * DAY }, T + DAY)).toBe("locked");
    expect(offlineGraceState(record, T - 60_000)).toBe("open");
  });
});

function grace() {
  const keychain = memorySecrets();
  const clock = { now: T };
  return { keychain, clock, grace: createOfflineGrace(keychain.store, () => clock.now) };
}

describe("offline grace store", () => {
  it("opens after a contact, locks after 7 days, opens again after the next contact", async () => {
    const h = grace();
    await h.grace.contact("A_1");
    h.clock.now = T + 8 * DAY;
    expect(await h.grace.check("A_1")).toBe("locked");
    await h.grace.contact("A_1");
    expect(await h.grace.check("A_1")).toBe("open");
  });

  it("stays locked when the clock is set back after expiry", async () => {
    const h = grace();
    await h.grace.contact("A_1");
    h.clock.now = T + 8 * DAY;
    await h.grace.check("A_1");
    h.clock.now = T + DAY;
    expect(await h.grace.check("A_1")).toBe("locked");
  });

  it("says unavailable, and records nothing, when storage cannot be read", async () => {
    const h = grace();
    await h.grace.contact("A_1");
    const before = new Map(h.keychain.values);
    h.keychain.broken.get = true;
    h.clock.now = T + DAY;
    expect(await h.grace.check("A_1")).toBe("unavailable");
    expect(h.keychain.values).toEqual(before);
  });

  it("keeps machines apart and forgets one", async () => {
    const h = grace();
    await h.grace.contact("A_1");
    expect(await h.grace.check("B_1")).toBe("locked");
    await h.grace.forget("A_1");
    expect(h.keychain.values.size).toBe(0);
  });
});

describe("trackContact", () => {
  function client(initial: ClientState) {
    let state = initial;
    let listener: (s: ClientState) => void = () => undefined;
    const fake = {
      state: () => state,
      onState: (cb: (s: ClientState) => void) => {
        listener = cb;
        return () => undefined;
      },
    } as unknown as RpcClient;
    const set = (next: ClientState) => {
      state = next;
      listener(next);
    };
    return { fake, set };
  }
  const contacts = () => {
    const seen: string[] = [];
    return {
      seen,
      grace: {
        contact: async (id: string) => {
          seen.push(id);
        },
      },
    };
  };

  it("records on becoming signed in and again on leaving", () => {
    const c = client("connecting");
    const g = contacts();
    trackContact(c.fake, "A_1", g.grace);
    c.set("locked");
    expect(g.seen).toEqual([]);
    c.set("open");
    expect(g.seen).toEqual(["A_1"]);
    c.set("reconnecting");
    expect(g.seen).toEqual(["A_1", "A_1"]);
    c.set("connecting");
    expect(g.seen).toHaveLength(2);
  });

  it("records at once when already open, and not on the way to removal", () => {
    const c = client("open");
    const g = contacts();
    trackContact(c.fake, "A_1", g.grace);
    expect(g.seen).toHaveLength(1);
    c.set("unpaired");
    expect(g.seen).toHaveLength(1);
  });
});
