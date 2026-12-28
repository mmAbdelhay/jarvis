import { AUTH_STATE_CHANNEL } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import {
  CALL_LOCK_SUSPEND_MAX_MS,
  CALL_RESYNC_HOLD_MS,
  CALL_TOUCH_MS,
  createAuthSession,
} from "./auth-session";
import type { AuthBroadcast, AuthChannel, DeviceAuth, RefreshLock } from "./auth-session";
import { createFakeClock } from "./clock";
import { NO_IDLE_LOCK, idleLockMs } from "./machine-view";
import { createWebDeviceAuth } from "./web-device-auth";
import type { ClientState, RpcResult } from "./rpc-client";
import type { SecureStore } from "./secure-store";
import { shouldShowUnlock } from "./unlock-screen";

const MIN = 60_000;
const ACCESS_TTL = 15 * MIN;
const IDLE = 15 * MIN;
const REFRESH_TOKEN_KEY = "test.refresh";

let counter = 0;
function token(): string {
  counter += 1;
  return counter.toString(16).padStart(64, "0");
}

type Call = { channel: string; args: unknown[] };

/** A scripted stand-in for the RpcClient: records calls and answers each
 *  channel from a queue of replies (or a default). */
function createRpcDouble(clock: ReturnType<typeof createFakeClock>) {
  let state: ClientState = "locked";
  const calls: Call[] = [];
  const replies = new Map<string, Array<RpcResult | Promise<RpcResult>>>();
  const stateHandlers = new Set<(s: ClientState, d: object) => void>();
  const pushHandlers = new Map<string, Set<(p: unknown, d: number | undefined) => void>>();
  const events: string[] = [];

  function tokensFor(): RpcResult {
    return {
      ok: true,
      value: {
        accessToken: token(),
        refreshToken: token(),
        accessExpiresAt: clock.now() + ACCESS_TTL,
      },
    };
  }

  function setState(next: ClientState): void {
    state = next;
    for (const handler of [...stateHandlers]) handler(next, {});
  }

  const rpc = {
    call(channel: string, args: unknown[]): Promise<RpcResult> {
      calls.push({ channel, args });
      events.push(`call ${channel}`);
      const queued = replies.get(channel)?.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (channel === "auth:login" || channel === "auth:refresh") {
        return Promise.resolve(tokensFor());
      }
      if (channel === "auth:resume") {
        return Promise.resolve({ ok: true, value: { locked: false, hasPasskeys: false } });
      }
      return Promise.resolve({ ok: true, value: null });
    },
    onState(handler: (s: ClientState, d: object) => void) {
      stateHandlers.add(handler);
      return () => stateHandlers.delete(handler);
    },
    onPush(channel: string, handler: (p: unknown, d: number | undefined) => void) {
      let set = pushHandlers.get(channel);
      if (set === undefined) {
        set = new Set();
        pushHandlers.set(channel, set);
      }
      set.add(handler);
      return () => set?.delete(handler);
    },
    state: () => state,
    unlock() {
      events.push("unlock");
      if (state === "locked") setState("open");
    },
    lock() {
      events.push("lock");
      if (state === "open") setState("locked");
    },
  };

  return {
    rpc,
    calls,
    events,
    setState,
    reply(channel: string, result: RpcResult | Promise<RpcResult>) {
      const list = replies.get(channel) ?? [];
      list.push(result);
      replies.set(channel, list);
    },
    push(channel: string, payload: unknown) {
      for (const handler of pushHandlers.get(channel) ?? []) handler(payload, undefined);
    },
    tokensFor,
  };
}

/** Records every write so a test can assert what did (and didn't) reach it. */
function createStoreDouble(events: string[]) {
  const values = new Map<string, string>();
  const writes: Array<{ key: string; value: string }> = [];
  let reads = 0;
  let failNextSet = false;
  const store: SecureStore = {
    async get(key) {
      reads += 1;
      return values.get(key);
    },
    async set(key, value) {
      writes.push({ key, value });
      if (failNextSet) {
        failNextSet = false;
        throw new Error("no passcode");
      }
      events.push("store.set");
      values.set(key, value);
    },
    async delete(key) {
      events.push("store.delete");
      values.delete(key);
    },
  };
  return {
    store,
    values,
    writes,
    reads: () => reads,
    failNextSet: () => {
      failNextSet = true;
    },
  };
}

/** The device-owner check: passcode presence and the prompt's answer. */
function createDeviceAuthDouble(options: { passcode?: boolean }) {
  const state = { passcode: options.passcode ?? true, pass: true, prompts: 0 };
  const auth: DeviceAuth = {
    hasPasscode: async () => state.passcode,
    authenticate: async () => {
      state.prompts += 1;
      return state.pass;
    },
  };
  return { auth, state };
}

/** The non-secret "a refresh token is stored" pref (prefs.ts). */
function createStoredFlagDouble() {
  const state = { stored: false, writes: [] as boolean[], reads: 0 };
  return {
    state,
    flag: {
      read: async () => {
        state.reads += 1;
        return state.stored;
      },
      write: async (stored: boolean) => {
        state.writes.push(stored);
        state.stored = stored;
      },
    },
  };
}

async function flush(): Promise<void> {
  // Deep enough for a rotation queued behind the cross-tab lock double.
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function setup(
  options: {
    passcode?: boolean;
    deviceAuth?: DeviceAuth;
    storedUnlockAtLaunchOnly?: boolean;
    refreshKey?: () => string;
    idleMs?: number;
  } = {},
) {
  const clock = createFakeClock();
  const double = createRpcDouble(clock);
  const store = createStoreDouble(double.events);
  const device = createDeviceAuthDouble(options);
  const flag = createStoredFlagDouble();
  const logs: string[] = [];
  const session = createAuthSession({
    rpc: double.rpc,
    clock,
    refreshStore: store.store,
    refreshKey: options.refreshKey ?? (() => REFRESH_TOKEN_KEY),
    refreshStoredFlag: flag.flag,
    deviceAuth: options.deviceAuth ?? device.auth,
    storedUnlockAtLaunchOnly: options.storedUnlockAtLaunchOnly,
    idleMs: options.idleMs ?? IDLE,
    log: (line) => logs.push(line),
  });
  /** A refresh token already on the phone from an earlier launch. */
  function seed(value: string): void {
    store.values.set(REFRESH_TOKEN_KEY, value);
    flag.state.stored = true;
  }
  return { clock, double, store, session, logs, device, flag, seed };
}

function tokenArg(call: Call | undefined, field: string): string | undefined {
  return (call?.args[0] as Record<string, string> | undefined)?.[field];
}

describe("auth-session: adoptJoinTokens", () => {
  function joinTokens(clock: ReturnType<typeof createFakeClock>) {
    return {
      accessToken: "a".repeat(64),
      refreshToken: "b".repeat(64),
      accessExpiresAt: clock.now() + ACCESS_TTL,
    };
  }

  /** A scope nothing has connected yet. */
  function fresh(options: { passcode?: boolean } = {}) {
    const context = setup(options);
    context.double.setState("idle");
    context.double.events.length = 0;
    return context;
  }

  it("stores the refresh token first and asks nothing of the connection", async () => {
    const { session, clock, double, store, flag } = fresh();
    await expect(session.adoptJoinTokens(joinTokens(clock))).resolves.toBe(true);

    expect(double.events).toEqual(["store.set"]);
    expect(store.values.get(REFRESH_TOKEN_KEY)).toBe("b".repeat(64));
    expect(flag.state.stored).toBe(true);
    expect(double.calls).toEqual([]);
    expect(session.get().lockedLocally).toBe(false);
  });

  it("no passcode: nothing on disk, and the refresh token stays in memory", async () => {
    const { session, clock, double, store } = fresh({ passcode: false });
    await expect(session.adoptJoinTokens(joinTokens(clock))).resolves.toBe(true);
    expect(store.writes).toEqual([]);

    // Past the access token, so only the refresh token can answer.
    clock.advance(ACCESS_TTL);
    double.setState("locked");
    await flush();
    const refresh = double.calls.find((call) => call.channel === "auth:refresh");
    expect(tokenArg(refresh, "refreshToken")).toBe("b".repeat(64));
    expect(store.writes).toEqual([]);
  });

  it("a write that fails leaves nothing stale, and the session in memory", async () => {
    const { session, clock, double, store, flag } = fresh();
    flag.state.stored = true;
    store.values.set(REFRESH_TOKEN_KEY, "stale");
    store.failNextSet();

    await expect(session.adoptJoinTokens(joinTokens(clock))).resolves.toBe(true);

    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    double.setState("locked");
    await flush();
    expect(tokenArg(double.calls[0], "accessToken")).toBe("a".repeat(64));
  });

  it("the first locked welcome resumes, and the unlock screen never shows", async () => {
    const { session, clock, double, device } = fresh();
    await session.adoptJoinTokens(joinTokens(clock));

    const shown: boolean[] = [];
    session.subscribe((view) => {
      shown.push(shouldShowUnlock(double.rpc.state(), view, "/dashboard"));
    });
    double.setState("locked");
    await flush();

    expect(double.calls.map((call) => call.channel)).toEqual(["auth:resume"]);
    expect(tokenArg(double.calls[0], "accessToken")).toBe("a".repeat(64));
    expect(double.rpc.state()).toBe("open");
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).not.toContain(true);
    expect(shouldShowUnlock(double.rpc.state(), session.get(), "/dashboard")).toBe(false);
    expect(device.state.prompts).toBe(0);
  });

  it("already locked: it resumes, and never unlocks a connection the laptop has not", async () => {
    const { session, clock, double } = setup();
    double.reply("auth:resume", { ok: false, error: { kind: "offline" } });

    await session.adoptJoinTokens(joinTokens(clock));
    await flush();

    expect(double.calls.map((call) => call.channel)).toEqual(["auth:resume"]);
    expect(double.events).not.toContain("unlock");
  });

  it("the idle window starts at the join, not when the scope was built", async () => {
    const { session, clock, double } = fresh();
    clock.advance(IDLE - 1);
    await session.adoptJoinTokens(joinTokens(clock));

    clock.advance(1_000);

    expect(session.get().lockedLocally).toBe(false);
    expect(double.events).not.toContain("lock");
  });

  it("logs no token", async () => {
    const { session, clock, double, logs } = fresh();
    await session.adoptJoinTokens(joinTokens(clock));
    double.setState("locked");
    await flush();
    expect(logs.join("\n")).not.toContain("a".repeat(64));
    expect(logs.join("\n")).not.toContain("b".repeat(64));
  });
});

describe("auth-session: quiesce", () => {
  it("answers at once with no refresh in flight", async () => {
    const { session } = setup();
    await session.quiesce(3_000);
  });

  it("waits for a refresh in flight, and the rotated token is stored by then", async () => {
    const { session, double, store, clock } = setup();
    await session.unlockWithPassword("pw");
    let reply: (result: RpcResult) => void = () => {};
    double.reply(
      "auth:refresh",
      new Promise<RpcResult>((resolve) => {
        reply = resolve;
      }),
    );
    clock.advance(ACCESS_TTL * 0.8);
    await flush();

    let settled = false;
    const quiet = session.quiesce(3_000).then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);

    const tokens = double.tokensFor();
    reply(tokens);
    await quiet;
    const value = tokens as { ok: true; value: { refreshToken: string } };
    expect(store.values.get(REFRESH_TOKEN_KEY)).toBe(value.value.refreshToken);
  });

  it("gives up at the limit, never longer", async () => {
    const { session, double, clock } = setup();
    await session.unlockWithPassword("pw");
    double.reply("auth:refresh", new Promise<RpcResult>(() => {}));
    clock.advance(ACCESS_TTL * 0.8);
    await flush();

    let settled = false;
    const quiet = session.quiesce(3_000).then(() => {
      settled = true;
    });
    clock.advance(2_999);
    await flush();
    expect(settled).toBe(false);
    clock.advance(1);
    await quiet;
  });

  it("leaves no timer behind once the refresh ends", async () => {
    const { session, double, clock } = setup();
    await session.unlockWithPassword("pw");
    let reply: (result: RpcResult) => void = () => {};
    double.reply(
      "auth:refresh",
      new Promise<RpcResult>((resolve) => {
        reply = resolve;
      }),
    );
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    const { clearTimeout: clear } = clock;
    let cleared = 0;
    clock.clearTimeout = (timer) => {
      cleared += 1;
      clear(timer);
    };
    const quiet = session.quiesce(3_000);
    reply({ ok: false, error: { kind: "offline" } });
    await quiet;
    expect(cleared).toBe(1);
  });
});

describe("auth-session: the refresh key it is given", () => {
  const KEY = "jarvis.m.mac_7717.refresh";
  const OTHER = "jarvis.m.other_7717.refresh";

  it("login writes under that key and no other", async () => {
    const { store, session } = setup({ refreshKey: () => KEY });
    expect(await session.unlockWithPassword("pw")).toBe("unlocked");
    expect([...store.values.keys()]).toEqual([KEY]);
  });

  it("a scheduled refresh rotates under that key", async () => {
    const { store, session, clock } = setup({ refreshKey: () => KEY });
    await session.unlockWithPassword("pw");
    const first = store.values.get(KEY);
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(store.values.get(KEY)).not.toBe(first);
    expect([...store.values.keys()]).toEqual([KEY]);
  });

  it("a stored unlock reads that key, and rotates under it", async () => {
    const { store, session, flag, double } = setup({ refreshKey: () => KEY });
    const held = token();
    store.values.set(KEY, held);
    store.values.set(OTHER, "someone else's");
    flag.state.stored = true;

    expect(await session.unlockWithStoredRefresh()).toBe("unlocked");
    expect(tokenArg(double.calls[0], "refreshToken")).toBe(held);
    expect(store.values.get(KEY)).not.toBe(held);
    expect(store.values.get(OTHER)).toBe("someone else's");
  });

  it("logout deletes that key and no other", async () => {
    const { store, session } = setup({ refreshKey: () => KEY });
    await session.unlockWithPassword("pw");
    store.values.set(OTHER, "someone else's");

    await session.logout();
    expect(store.values.has(KEY)).toBe(false);
    expect(store.values.get(OTHER)).toBe("someone else's");
  });

  it("forget deletes that key and no other", async () => {
    const { store, session } = setup({ refreshKey: () => KEY });
    await session.unlockWithPassword("pw");
    store.values.set(OTHER, "someone else's");

    await session.forget();
    expect(store.values.has(KEY)).toBe(false);
    expect(store.values.get(OTHER)).toBe("someone else's");
  });

  it("asks on every use, so it follows the key's answer", async () => {
    let key = KEY;
    const { store, session } = setup({ refreshKey: () => key });
    await session.unlockWithPassword("pw");
    key = OTHER;
    await session.forget();

    expect(store.values.has(KEY)).toBe(true);
    expect(store.values.has(OTHER)).toBe(false);
  });

  it("two sessions with different keys over one store never touch each other's token", async () => {
    const a = setup({ refreshKey: () => KEY });
    const clockB = createFakeClock();
    const doubleB = createRpcDouble(clockB);
    const b = createAuthSession({
      rpc: doubleB.rpc,
      clock: clockB,
      refreshStore: a.store.store,
      refreshKey: () => OTHER,
      refreshStoredFlag: createStoredFlagDouble().flag,
      deviceAuth: createDeviceAuthDouble({}).auth,
      idleMs: IDLE,
      log: () => {},
    });
    await a.session.unlockWithPassword("pw");
    await b.unlockWithPassword("pw");
    const tokenOfA = a.store.values.get(KEY);
    const tokenOfB = a.store.values.get(OTHER);
    expect(tokenOfA).toBeDefined();
    expect(tokenOfB).toBeDefined();

    clockB.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(a.store.values.get(KEY)).toBe(tokenOfA);
    expect(a.store.values.get(OTHER)).not.toBe(tokenOfB);

    await a.session.logout();
    expect(a.store.values.has(KEY)).toBe(false);
    expect(a.store.values.has(OTHER)).toBe(true);

    await b.forget();
    expect(a.store.values.has(OTHER)).toBe(false);
  });

  it("a key it cannot get fails closed: no token is read, stored or sent", async () => {
    const { store, session, flag, double, logs } = setup({
      refreshKey: () => {
        throw new Error("machines: store is not open");
      },
    });
    flag.state.stored = true;

    expect(await session.unlockWithStoredRefresh()).toBe("failed");
    expect(double.calls).toEqual([]);
    await session.forget();
    expect(store.values.size).toBe(0);
    expect(logs).toContain("auth: deleting the stored refresh token failed");
  });
});

describe("auth-session: password login", () => {
  it("logs in, stores the refresh token before unlocking, and never persists the access token", async () => {
    const { double, store, session } = setup();
    const outcome = await session.unlockWithPassword("hunter2");
    expect(outcome).toBe("unlocked");
    expect(double.calls[0]).toEqual({ channel: "auth:login", args: [{ password: "hunter2" }] });
    expect(double.rpc.state()).toBe("open");
    expect(double.events.indexOf("store.set")).toBeLessThan(double.events.indexOf("unlock"));
    expect([...store.values.keys()]).toEqual([REFRESH_TOKEN_KEY]);
  });

  it.each([
    ["forbidden", "wrong-password"],
    ["rate-limited", "rate-limited"],
    ["internal", "failed"],
  ] as const)("maps err %s to %s", async (code, expected) => {
    const { double, session } = setup();
    double.reply("auth:login", {
      ok: false,
      error: { kind: "remote", code, text: "x", language: "en" },
    });
    expect(await session.unlockWithPassword("bad")).toBe(expected);
    expect(double.rpc.state()).toBe("locked");
  });

  it("maps a transport failure to offline", async () => {
    const { double, session } = setup();
    double.reply("auth:login", { ok: false, error: { kind: "offline" } });
    expect(await session.unlockWithPassword("pw")).toBe("offline");
  });

  it("with no passcode on the phone, stores no refresh token and says so", async () => {
    const { store, session } = setup({ passcode: false });
    store.values.set(REFRESH_TOKEN_KEY, "stale");
    expect(await session.unlockWithPassword("pw")).toBe("unlocked");
    expect(store.writes).toEqual([]);
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(session.get().biometricUnavailable).toBe(true);
  });

  it("a failed refresh-token write deletes whatever stale token was stored", async () => {
    const { store, session, double } = setup();
    store.values.set(REFRESH_TOKEN_KEY, "stale");
    store.failNextSet();
    expect(await session.unlockWithPassword("pw")).toBe("unlocked");
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(double.rpc.state()).toBe("open");
  });
});

describe("auth-session: scheduled refresh", () => {
  it("refreshes at 80% of the access lifetime with the latest refresh token", async () => {
    const { clock, double, store, session } = setup();
    await session.unlockWithPassword("pw");
    const firstRefresh = store.values.get(REFRESH_TOKEN_KEY);
    clock.advance(ACCESS_TTL * 0.8 - 1);
    await flush();
    expect(double.calls.filter((c) => c.channel === "auth:refresh")).toEqual([]);
    session.touch();
    clock.advance(1);
    await flush();
    const refreshes = double.calls.filter((c) => c.channel === "auth:refresh");
    expect(refreshes).toHaveLength(1);
    expect(tokenArg(refreshes[0], "refreshToken")).toBe(firstRefresh);
    // Rotated: the new refresh token replaced the old one on disk.
    expect(store.values.get(REFRESH_TOKEN_KEY)).not.toBe(firstRefresh);
  });

  it("a refused scheduled refresh deletes the stored token and locks", async () => {
    const { clock, double, store, session } = setup();
    await session.unlockWithPassword("pw");
    double.reply("auth:refresh", {
      ok: false,
      error: { kind: "remote", code: "forbidden", text: "x", language: "en" },
    });
    session.touch();
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockedLocally).toBe(true);
  });

  it("serializes refreshes: two unlocks at once send one auth:refresh", async () => {
    const { double, session, seed } = setup();
    seed(token());
    const [a, b] = await Promise.all([
      session.unlockWithStoredRefresh(),
      session.unlockWithStoredRefresh(),
    ]);
    expect([a, b]).toEqual(["unlocked", "unlocked"]);
    expect(double.calls.filter((c) => c.channel === "auth:refresh")).toHaveLength(1);
  });
});

describe("auth-session: stored refresh (biometric) unlock", () => {
  it("unlocks with the stored token and stores the rotated one", async () => {
    const { double, store, session, seed } = setup();
    const stored = token();
    seed(stored);
    expect(await session.unlockWithStoredRefresh()).toBe("unlocked");
    expect(tokenArg(double.calls[0], "refreshToken")).toBe(stored);
    expect(store.values.get(REFRESH_TOKEN_KEY)).not.toBe(stored);
    expect(double.rpc.state()).toBe("open");
  });

  it("does not ask again when the check was passed for the machine on screen, and locks on request", async () => {
    const { double, session, device, seed } = setup();
    seed(token());
    expect(await session.unlockWithStoredRefresh({ checked: true })).toBe("unlocked");
    expect(device.state.prompts).toBe(0);
    session.lock();
    expect(session.get().lockedLocally).toBe(true);
    expect(double.rpc.state()).toBe("locked");
    expect(await session.unlockWithStoredRefresh()).toBe("unlocked");
    expect(device.state.prompts).toBe(1);
  });

  it("answers no-stored-token when nothing is stored", async () => {
    const { double, session } = setup();
    expect(await session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(double.calls).toEqual([]);
  });

  it("a failed device-owner check never reads the stored token", async () => {
    const { store, session, device, double, seed } = setup();
    seed(token());
    device.state.pass = false;
    expect(await session.unlockWithStoredRefresh()).toBe("cancelled");
    expect(device.state.prompts).toBe(1);
    expect(store.reads()).toBe(0);
    expect(double.calls).toEqual([]);
  });

  it("with no passcode, neither prompts nor reads: the password is needed", async () => {
    const { store, session, device, seed } = setup({ passcode: false });
    seed(token());
    expect(await session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(device.state.prompts).toBe(0);
    expect(store.reads()).toBe(0);
    expect(session.get().biometricUnavailable).toBe(true);
  });

  it("a refused (reused/invalid) token is deleted and the password is required", async () => {
    const { double, store, session, seed } = setup();
    seed(token());
    double.reply("auth:refresh", {
      ok: false,
      error: { kind: "remote", code: "forbidden", text: "x", language: "en" },
    });
    expect(await session.unlockWithStoredRefresh()).toBe("password-required");
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
  });
});

describe("auth-session: idle lock", () => {
  it("clears the access token after idleMs with no interaction", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    clock.advance(IDLE);
    await flush();
    expect(double.events).toContain("lock");
    expect(double.rpc.state()).toBe("locked");
    expect(session.get()).toMatchObject({ lockedLocally: true, lockCause: "idle" });
    // Both in-memory tokens are gone: a reconnect's locked welcome is
    // neither resumed nor refreshed.
    const before = double.calls.length;
    double.setState("reconnecting");
    double.setState("locked");
    await flush();
    expect(double.calls.slice(before)).toEqual([]);
  });

  it("a refresh reply landing after the idle lock stores the rotated token but stays locked", async () => {
    const { clock, double, store, session } = setup();
    await session.unlockWithPassword("pw");
    let answer: (result: RpcResult) => void = () => {};
    double.reply("auth:refresh", new Promise<RpcResult>((resolve) => (answer = resolve)));
    clock.advance(ACCESS_TTL * 0.8); // the refresh goes out and waits
    clock.advance(IDLE); // the idle lock fires meanwhile
    expect(double.rpc.state()).toBe("locked");
    const rotated = double.tokensFor();
    answer(rotated);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(store.values.get(REFRESH_TOKEN_KEY)).toBe(
      (rotated as { value: { refreshToken: string } }).value.refreshToken,
    );
  });

  it("interaction postpones the idle lock", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    clock.advance(IDLE - 1000);
    session.touch();
    clock.advance(IDLE - 1000);
    await flush();
    expect(double.rpc.state()).toBe("open");
    clock.advance(1000);
    await flush();
    expect(double.rpc.state()).toBe("locked");
  });

  it("returning to the foreground after idleMs in the background locks", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    // Timers don't run while suspended: move time without firing them.
    session.setAppActive(false);
    (clock as unknown as { now: () => number }).now = () => IDLE + 1;
    session.setAppActive(true);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  /** The call screen confirms the call (heartbeat replies) every 10 s while it is live. */
  function confirmFor(
    clock: { advance(ms: number): void },
    session: { callConfirmed(): void },
    ms: number,
  ): void {
    for (let t = 0; t < ms; t += 10_000) {
      clock.advance(10_000);
      session.callConfirmed();
    }
  }

  it("a confirmed call suspends the idle lock; the window runs from the last confirmation", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setCallActive(true);
    confirmFor(clock, session, IDLE * 3);
    await flush();
    expect(double.rpc.state()).toBe("open");
    clock.advance(5_000);
    // Ending the call is not activity: the window started at the last confirmation.
    session.setCallActive(false);
    clock.advance(IDLE - 6_000);
    await flush();
    expect(double.rpc.state()).toBe("open");
    clock.advance(1_000);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  it("a call nobody confirms does not hold the lock open", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setCallActive(true);
    clock.advance(IDLE + CALL_TOUCH_MS);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  it("the call-time suspension is capped at 3 h", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setCallActive(true);
    confirmFor(clock, session, CALL_LOCK_SUSPEND_MAX_MS + IDLE - 60_000);
    await flush();
    expect(double.rpc.state()).toBe("open");
    confirmFor(clock, session, 2 * CALL_TOUCH_MS + 60_000);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  it("resume after hours: the re-sync confirms the call, so the phone stays unlocked", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setCallActive(true);
    // Android pauses JS timers in the background: time moves, nothing fires.
    session.setAppActive(false);
    (clock as unknown as { now: () => number }).now = () => IDLE * 8;
    session.setAppActive(true);
    await flush();
    // Held until the call screen's re-sync answers.
    expect(double.rpc.state()).toBe("open");
    session.callConfirmed();
    await flush();
    expect(double.rpc.state()).toBe("open");
    expect(session.get().lockedLocally).toBe(false);
  });

  it("resume after hours: the re-sync drops the call, so the phone locks", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setCallActive(true);
    session.setAppActive(false);
    (clock as unknown as { now: () => number }).now = () => IDLE * 8;
    session.setAppActive(true);
    await flush();
    expect(double.rpc.state()).toBe("open");
    // The call ended while the phone was away: idleness is judged from its last confirmation.
    session.setCallActive(false);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  it("resume after hours with no re-sync answer: the hold ends and the phone locks", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setCallActive(true);
    session.setAppActive(false);
    const base = IDLE * 8;
    let offset = 0;
    (clock as unknown as { now: () => number }).now = () => base + offset;
    session.setAppActive(true);
    offset = CALL_RESYNC_HOLD_MS;
    clock.advance(CALL_RESYNC_HOLD_MS);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  it("before-lock hooks run while the connection is still open", async () => {
    const { double, session } = setup();
    await session.unlockWithPassword("pw");
    const seen: string[] = [];
    const off = session.onBeforeLock(() => seen.push(double.rpc.state()));
    await session.logout();
    expect(seen).toEqual(["open"]);
    off();
  });

  it("a machine view (no idle lock) never arms the idle timer", async () => {
    const { clock, double, session } = setup({ idleMs: NO_IDLE_LOCK });
    const delays: number[] = [];
    const schedule = clock.setTimeout;
    clock.setTimeout = (fn, ms) => {
      delays.push(ms);
      return schedule(fn, ms);
    };
    await session.unlockWithPassword("pw");
    clock.advance(IDLE * 10);
    await flush();
    session.setAppActive(false);
    session.setAppActive(true);
    session.setIdleMs(NO_IDLE_LOCK);
    await flush();
    expect(double.rpc.state()).toBe("open");
    expect(session.get().lockedLocally).toBe(false);
    // A browser fires a non-finite delay at once: none is ever scheduled.
    expect(delays.every((ms) => Number.isFinite(ms))).toBe(true);
  });

  it("outside a machine view the idle timer is armed as before", async () => {
    const { clock, double, session } = setup({ idleMs: idleLockMs(false, IDLE) });
    await session.unlockWithPassword("pw");
    clock.advance(IDLE);
    await flush();
    expect(double.rpc.state()).toBe("locked");
    expect(session.get().lockCause).toBe("idle");
  });

  it("setIdleMs changes the window", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    session.setIdleMs(5 * MIN);
    clock.advance(5 * MIN);
    await flush();
    expect(double.rpc.state()).toBe("locked");
  });
});

describe("auth-session: reconnect and laptop locks", () => {
  it("resumes a reconnect's locked welcome while the access token is valid", async () => {
    const { double, session } = setup();
    await session.unlockWithPassword("pw");
    double.setState("reconnecting");
    double.setState("locked");
    await flush();
    const resume = double.calls.find((c) => c.channel === "auth:resume");
    expect(resume).toBeDefined();
    expect(double.rpc.state()).toBe("open");
  });

  it("an expired lock push refreshes with the in-memory token instead of resuming", async () => {
    const { double, session } = setup();
    await session.unlockWithPassword("pw");
    double.push(AUTH_STATE_CHANNEL, { locked: true, reason: "expired" });
    double.setState("locked");
    await flush();
    const channels = double.calls.map((c) => c.channel);
    expect(channels).not.toContain("auth:resume");
    expect(channels).toContain("auth:refresh");
    expect(double.rpc.state()).toBe("open");
  });

  it("a signed-out push drops every token, deletes the stored one, and waits for the owner", async () => {
    const { double, store, session } = setup();
    await session.unlockWithPassword("pw");
    double.push(AUTH_STATE_CHANNEL, { locked: true, reason: "signed-out" });
    double.setState("locked");
    await flush();
    expect(double.calls.map((c) => c.channel)).toEqual(["auth:login"]);
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(session.get().lockCause).toBe("signed-out");
  });
});

describe("auth-session: logout and forget", () => {
  it("logout sends auth:logout, deletes the stored token and locks", async () => {
    const { double, store, session } = setup();
    await session.unlockWithPassword("pw");
    await session.logout();
    expect(double.calls.map((c) => c.channel)).toContain("auth:logout");
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(double.rpc.state()).toBe("locked");
    expect(session.get()).toMatchObject({ lockedLocally: true, lockCause: "logout" });
  });

  it("forget (unpair) deletes the stored token without any request", async () => {
    const { double, store, session } = setup();
    store.values.set(REFRESH_TOKEN_KEY, token());
    await session.forget();
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(double.calls).toEqual([]);
  });
});

describe("auth-session: secrets", () => {
  it("the access token never reaches the store double or a log line", async () => {
    const { clock, double, store, session, logs } = setup();
    const accessTokens: string[] = [];
    const secrets: string[] = [];
    const original = double.rpc.call;
    double.rpc.call = async (channel, args) => {
      const result = await original(channel, args);
      if (result.ok && typeof result.value === "object" && result.value !== null) {
        const value = result.value as Record<string, unknown>;
        if (typeof value.accessToken === "string") accessTokens.push(value.accessToken);
        if (typeof value.refreshToken === "string") secrets.push(value.refreshToken);
      }
      return result;
    };
    await session.unlockWithPassword("correct horse");
    session.touch();
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    double.setState("reconnecting");
    double.setState("locked");
    await flush();
    await session.logout();
    await session.unlockWithPassword("correct horse");
    clock.advance(IDLE);
    await flush();

    expect(accessTokens.length).toBeGreaterThanOrEqual(3);
    const written = store.writes.map((w) => w.value).join("\n");
    for (const access of accessTokens) {
      expect(written).not.toContain(access);
    }
    const logged = logs.join("\n");
    for (const secret of [...accessTokens, ...secrets, "correct horse"]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("auth-session: fix round 1", () => {
  it("a resume reply landing after the idle lock does not reopen the connection", async () => {
    const { clock, double, session } = setup();
    await session.unlockWithPassword("pw");
    let answer: (result: RpcResult) => void = () => {};
    double.reply("auth:resume", new Promise<RpcResult>((resolve) => (answer = resolve)));
    double.setState("reconnecting");
    double.setState("locked");
    await flush(); // the resume goes out and waits
    expect(double.calls.map((c) => c.channel)).toContain("auth:resume");
    clock.advance(IDLE); // the idle lock fires meanwhile
    const before = double.events.length;
    answer({ ok: true, value: { locked: false, hasPasskeys: false } });
    await flush();
    expect(double.events.slice(before)).not.toContain("unlock");
    expect(double.rpc.state()).toBe("locked");
    expect(session.get()).toMatchObject({ lockedLocally: true, lockCause: "idle" });
  });

  it("logout offline still deletes the stored token and locks locally", async () => {
    const { double, store, session } = setup();
    await session.unlockWithPassword("pw");
    double.reply("auth:logout", { ok: false, error: { kind: "offline" } });
    await session.logout();
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(double.rpc.state()).toBe("locked");
    expect(session.get()).toMatchObject({ lockedLocally: true, lockCause: "logout" });
  });

  it("autoPrompt: on at launch, off after an in-app idle lock, on again in the foreground", async () => {
    const { clock, session } = setup();
    expect(session.get().autoPrompt).toBe(true);
    await session.unlockWithPassword("pw");
    clock.advance(IDLE);
    await flush();
    expect(session.get()).toMatchObject({ lockCause: "idle", autoPrompt: false });
    session.setAppActive(false);
    session.setAppActive(true);
    expect(session.get().autoPrompt).toBe(true);
  });

  it("autoPrompt stays on when the foreground return itself idle-locks", async () => {
    const { clock, session } = setup();
    await session.unlockWithPassword("pw");
    await session.unlockWithStoredRefresh(); // consumes the launch autoPrompt
    expect(session.get().autoPrompt).toBe(false);
    (clock as unknown as { now: () => number }).now = () => IDLE * 3;
    session.setAppActive(true);
    expect(session.get()).toMatchObject({ lockCause: "idle", autoPrompt: true });
  });
});

describe("auth-session: a lost refresh reply", () => {
  it("retries with the refresh token it still holds, and keeps the stored copy", async () => {
    const { clock, double, store, session } = setup();
    await session.unlockWithPassword("pw");
    const held = store.values.get(REFRESH_TOKEN_KEY);
    // The laptop rotated, but the reply never arrived.
    double.reply("auth:refresh", { ok: false, error: { kind: "timeout" } });
    session.touch();
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(store.values.get(REFRESH_TOKEN_KEY)).toBe(held);

    // After the reconnect the access token has expired: refresh again.
    double.push(AUTH_STATE_CHANNEL, { locked: true, reason: "expired" });
    double.setState("locked");
    await flush();
    const refreshes = double.calls.filter((c) => c.channel === "auth:refresh");
    expect(refreshes).toHaveLength(2);
    expect(tokenArg(refreshes[0], "refreshToken")).toBe(held);
    expect(tokenArg(refreshes[1], "refreshToken")).toBe(held);
    expect(double.rpc.state()).toBe("open");
  });
});

describe("auth-session: the refresh-token-stored flag", () => {
  it("never raises the device-owner prompt when no refresh token is stored", async () => {
    const { double, session, device, store } = setup();
    expect(await session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(device.state.prompts).toBe(0);
    expect(store.reads()).toBe(0);
    expect(double.calls).toEqual([]);
  });

  it("is set once a refresh token is stored, after the write", async () => {
    const { session, flag, store } = setup();
    await session.unlockWithPassword("pw");
    expect(flag.state.stored).toBe(true);
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(true);
  });

  it("is written only when it changes, not on every rotation", async () => {
    const { clock, session, flag } = setup();
    await session.unlockWithPassword("pw");
    session.touch();
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(flag.state.writes).toEqual([true]);
  });

  it("stays clear when storing the token fails", async () => {
    const { session, flag, store } = setup();
    store.failNextSet();
    await session.unlockWithPassword("pw");
    expect(flag.state.stored).toBe(false);
  });

  it("stays clear with no passcode on the phone", async () => {
    const { session, flag } = setup({ passcode: false });
    await session.unlockWithPassword("pw");
    expect(flag.state.stored).toBe(false);
  });

  it("is cleared by logout, and the next unlock does not prompt", async () => {
    const { session, flag, device } = setup();
    await session.unlockWithPassword("pw");
    await session.logout();
    expect(flag.state.stored).toBe(false);
    session.setAppActive(true);
    expect(await session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(device.state.prompts).toBe(0);
  });

  it("is cleared by forget (unpair) and by a signed-out push", async () => {
    const first = setup();
    await first.session.unlockWithPassword("pw");
    await first.session.forget();
    expect(first.flag.state.stored).toBe(false);

    const second = setup();
    await second.session.unlockWithPassword("pw");
    second.double.push(AUTH_STATE_CHANNEL, { locked: true, reason: "signed-out" });
    await flush();
    expect(second.flag.state.stored).toBe(false);
  });

  it("is cleared by a refused refresh", async () => {
    const { double, session, flag, seed } = setup();
    seed(token());
    double.reply("auth:refresh", {
      ok: false,
      error: { kind: "remote", code: "forbidden", text: "x", language: "en" },
    });
    expect(await session.unlockWithStoredRefresh()).toBe("password-required");
    expect(flag.state.stored).toBe(false);
  });

  it("is cleared when it said stored but the keychain had nothing", async () => {
    const { session, flag } = setup();
    flag.state.stored = true;
    expect(await session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(flag.state.stored).toBe(false);
  });
});

/** The browser build's device-owner gate over a mutable "Keep me signed in". */
function browserSetup(keep: boolean) {
  const setting = { keep };
  const ctx = setup({
    deviceAuth: createWebDeviceAuth(async () => setting.keep),
    storedUnlockAtLaunchOnly: true,
  });
  /** A page reload: memory is gone, IndexedDB and prefs stay. */
  function reload() {
    const clock = createFakeClock();
    const double = createRpcDouble(clock);
    const session = createAuthSession({
      rpc: double.rpc,
      clock,
      refreshStore: ctx.store.store,
      refreshKey: () => REFRESH_TOKEN_KEY,
      refreshStoredFlag: ctx.flag.flag,
      deviceAuth: createWebDeviceAuth(async () => setting.keep),
      storedUnlockAtLaunchOnly: true,
      idleMs: IDLE,
      log: () => {},
    });
    return { double, session };
  }
  return { ...ctx, setting, reload };
}

describe("auth-session: browser, keep me signed in off (the default)", () => {
  it("never writes a refresh token: login, scheduled refresh, idle lock", async () => {
    const { store, session, clock, flag, double } = browserSetup(false);
    expect(await session.unlockWithPassword("pw")).toBe("unlocked");
    clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(double.calls.map((call) => call.channel)).toEqual(["auth:login", "auth:refresh"]);
    clock.advance(IDLE);
    await flush();
    expect(store.writes).toEqual([]);
    expect(store.values.size).toBe(0);
    expect(flag.state.stored).toBe(false);
  });

  it("after a reload the stored-refresh unlock finds nothing and sends nothing", async () => {
    const browser = browserSetup(false);
    await browser.session.unlockWithPassword("pw");
    const { double, session } = browser.reload();
    expect(await session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(double.calls).toEqual([]);
  });
});

describe("auth-session: browser, keep me signed in on", () => {
  it("stores the refresh token, and after a reload refreshes with it straight away (no prompt)", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    const stored = browser.store.values.get(REFRESH_TOKEN_KEY);
    expect(stored).toBeDefined();
    expect(browser.flag.state.stored).toBe(true);
    const { double, session } = browser.reload();
    expect(await session.unlockWithStoredRefresh()).toBe("unlocked");
    expect(double.calls.map((call) => call.channel)).toEqual(["auth:refresh"]);
    expect(tokenArg(double.calls[0], "refreshToken")).toBe(stored);
  });

  it("the access token is never stored", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    const login = browser.double.calls[0];
    expect(login?.channel).toBe("auth:login");
    const written = browser.store.writes.map((write) => write.value);
    expect(written).toHaveLength(1);
    // The one write is the refresh token the login answered with, never
    // the access token (tokens are distinct counters in the double).
    expect(written[0]).toBe(browser.store.values.get(REFRESH_TOKEN_KEY));
  });
});

describe("auth-session: storagePolicyChanged (the setting flipped while unlocked)", () => {
  it("turned on: rotates once so the new refresh token is stored through the normal path", async () => {
    const browser = browserSetup(false);
    await browser.session.unlockWithPassword("pw");
    expect(browser.store.writes).toEqual([]);
    browser.setting.keep = true;
    await browser.session.storagePolicyChanged();
    expect(browser.double.calls.map((call) => call.channel)).toEqual([
      "auth:login",
      "auth:refresh",
    ]);
    expect(browser.store.values.has(REFRESH_TOKEN_KEY)).toBe(true);
    expect(browser.flag.state.stored).toBe(true);
    expect(browser.double.rpc.state()).toBe("open");
  });

  it("turned off: deletes the stored token and rotates once, keeping the new pair in memory only", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    const deleted = browser.store.values.get(REFRESH_TOKEN_KEY);
    browser.setting.keep = false;
    await browser.session.storagePolicyChanged();
    expect(browser.store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(browser.flag.state.stored).toBe(false);
    // The deleted copy was spent on the laptop by this rotation.
    expect(browser.double.calls.map((call) => call.channel)).toEqual([
      "auth:login",
      "auth:refresh",
    ]);
    expect(tokenArg(browser.double.calls[1], "refreshToken")).toBe(deleted);
    expect(browser.store.writes).toHaveLength(1);
    expect(browser.double.rpc.state()).toBe("open");
    // The next scheduled refresh uses the new in-memory token.
    browser.clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(tokenArg(browser.double.calls[2], "refreshToken")).not.toBe(deleted);
  });

  it("a write racing the switch to off is taken back out", async () => {
    const browser = browserSetup(true);
    const originalSet = browser.store.store.set;
    browser.store.store.set = async (key, value) => {
      browser.setting.keep = false;
      await originalSet(key, value);
    };
    await browser.session.unlockWithPassword("pw");
    expect(browser.store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(browser.flag.state.stored).toBe(false);
  });

  it("turned on while locked: nothing to store, no request", async () => {
    const browser = browserSetup(false);
    browser.setting.keep = true;
    await browser.session.storagePolicyChanged();
    expect(browser.double.calls).toEqual([]);
    expect(browser.store.writes).toEqual([]);
  });
});

describe("auth-session: passkey unlock", () => {
  const OPTIONS = { challenge: "AQID", rpId: "laptop.tail.ts.net", userVerification: "required" };
  const ASSERTION = {
    credentialId: "-w",
    clientDataJSON: "AQ",
    authenticatorData: "Ag",
    signature: "Aw",
  };

  it("begins, asks the browser with the server's options, finishes and unlocks", async () => {
    const { double, session, store } = setup();
    double.reply("auth:passkeyBegin", { ok: true, value: OPTIONS });
    double.reply("auth:passkeyFinish", double.tokensFor());
    const asked: unknown[] = [];
    const outcome = await session.unlockWithPasskey(async (options) => {
      asked.push(options);
      return ASSERTION;
    });
    expect(outcome).toBe("unlocked");
    expect(asked).toEqual([OPTIONS]);
    expect(double.calls.map((call) => call.channel)).toEqual([
      "auth:passkeyBegin",
      "auth:passkeyFinish",
    ]);
    expect(double.calls[1]?.args).toEqual([ASSERTION]);
    expect(double.rpc.state()).toBe("open");
    expect(store.values.has(REFRESH_TOKEN_KEY)).toBe(true);
  });

  it("a dismissed browser sheet is cancelled and sends no finish", async () => {
    const { double, session } = setup();
    double.reply("auth:passkeyBegin", { ok: true, value: OPTIONS });
    expect(await session.unlockWithPasskey(async () => undefined)).toBe("cancelled");
    expect(double.calls.map((call) => call.channel)).toEqual(["auth:passkeyBegin"]);
  });

  it("a browser error is a failure and sends no finish", async () => {
    const { double, session } = setup();
    double.reply("auth:passkeyBegin", { ok: true, value: OPTIONS });
    const outcome = await session.unlockWithPasskey(async () => {
      throw new Error("SecurityError");
    });
    expect(outcome).toBe("failed");
    expect(double.calls).toHaveLength(1);
  });

  it("an unsupported laptop (no web origin) answers passkey-unsupported", async () => {
    const { double, session } = setup();
    double.reply("auth:passkeyBegin", {
      ok: false,
      error: { kind: "remote", code: "unsupported", text: "x", language: "en" },
    });
    let asked = false;
    const outcome = await session.unlockWithPasskey(async () => {
      asked = true;
      return ASSERTION;
    });
    expect(outcome).toBe("passkey-unsupported");
    expect(asked).toBe(false);
  });

  it("a refused assertion answers passkey-refused and stays locked", async () => {
    const { double, session } = setup();
    double.reply("auth:passkeyBegin", { ok: true, value: OPTIONS });
    double.reply("auth:passkeyFinish", {
      ok: false,
      error: { kind: "remote", code: "forbidden", text: "x", language: "en" },
    });
    expect(await session.unlockWithPasskey(async () => ASSERTION)).toBe("passkey-refused");
    expect(double.rpc.state()).toBe("locked");
  });

  it("maps rate-limited and offline like the password path", async () => {
    const { double, session } = setup();
    double.reply("auth:passkeyBegin", { ok: true, value: OPTIONS });
    double.reply("auth:passkeyFinish", {
      ok: false,
      error: { kind: "remote", code: "rate-limited", text: "x", language: "en" },
    });
    expect(await session.unlockWithPasskey(async () => ASSERTION)).toBe("rate-limited");
    double.reply("auth:passkeyBegin", { ok: false, error: { kind: "offline" } });
    expect(await session.unlockWithPasskey(async () => ASSERTION)).toBe("offline");
  });

  it("a malformed begin answer never reaches the browser", async () => {
    const { double, session } = setup();
    double.reply("auth:passkeyBegin", { ok: true, value: { challenge: 5 } });
    let asked = false;
    const outcome = await session.unlockWithPasskey(async () => {
      asked = true;
      return ASSERTION;
    });
    expect(outcome).toBe("failed");
    expect(asked).toBe(false);
  });
});

describe("auth-session: browser, the stored token only signs in at page load", () => {
  it("an idle lock needs a passkey or the password even with keep-signed-in on", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    expect(browser.store.values.has(REFRESH_TOKEN_KEY)).toBe(true);
    browser.clock.advance(IDLE);
    await flush();
    expect(browser.session.get().lockCause).toBe("idle");
    const before = browser.double.calls.length;
    expect(await browser.session.unlockWithStoredRefresh()).toBe("no-stored-token");
    expect(browser.double.calls).toHaveLength(before);
    expect(browser.session.get().autoPrompt).toBe(false);
  });

  it("returning to the tab after the idle window locks and never re-arms the automatic sign-in", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    browser.session.setAppActive(false);
    browser.clock.advance(IDLE + 1);
    browser.session.setAppActive(true);
    expect(browser.session.get().lockCause).toBe("idle");
    expect(browser.session.get().autoPrompt).toBe(false);
    expect(await browser.session.unlockWithStoredRefresh()).toBe("no-stored-token");
  });

  it("after a reload the stored token signs in once, and only that once", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    const { double, session } = browser.reload();
    expect(session.get().autoPrompt).toBe(true);
    expect(await session.unlockWithStoredRefresh()).toBe("unlocked");
    session.setAppActive(true);
    expect(session.get().autoPrompt).toBe(false);
    session.dispose();
    expect(double.calls.map((call) => call.channel)).toEqual(["auth:refresh"]);
  });

  it("the native app keeps using the stored token after an idle lock", async () => {
    const { session, clock, double } = setup();
    await session.unlockWithPassword("pw");
    clock.advance(IDLE);
    await flush();
    const before = double.calls.length;
    expect(await session.unlockWithStoredRefresh()).toBe("unlocked");
    expect(double.calls.slice(before).map((call) => call.channel)).toEqual(["auth:refresh"]);
  });
});

/** Web Locks' exclusive mode, in one process: one task at a time, in request order. */
function createLockDouble() {
  let tail: Promise<unknown> = Promise.resolve();
  let requests = 0;
  const lock: RefreshLock = (task) => {
    requests += 1;
    const run = tail.then(task);
    tail = run.catch(() => undefined);
    return run;
  };
  /** Another tab takes the lock and keeps it until the returned release runs. */
  function hold(): () => void {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    tail = tail.then(() => held);
    return release;
  }
  return { lock, hold, requests: () => requests };
}

/** BroadcastChannel between tabs: a post reaches every other tab. */
function createChannelBus() {
  const posted: AuthBroadcast[] = [];
  const tabs = new Set<{ handlers: Set<(message: AuthBroadcast) => void> }>();
  function channel(): AuthChannel {
    const tab = { handlers: new Set<(message: AuthBroadcast) => void>() };
    tabs.add(tab);
    return {
      post(message) {
        posted.push(message);
        for (const other of tabs) {
          if (other === tab) continue;
          for (const handler of [...other.handlers]) handler(message);
        }
      },
      subscribe(handler) {
        tab.handlers.add(handler);
        return () => tab.handlers.delete(handler);
      },
    };
  }
  return { channel, posted };
}

/** The laptop's one refresh family: only its newest token rotates; any
 *  older one is reuse (owner-auth.ts revokes the family on it). */
function createFamilyDouble() {
  const state = { current: undefined as string | undefined, reuse: 0, issued: [] as string[] };
  let held: Promise<void> | undefined;
  function issue(now: number): RpcResult {
    const tokens = {
      accessToken: token(),
      refreshToken: token(),
      accessExpiresAt: now + ACCESS_TTL,
    };
    state.current = tokens.refreshToken;
    state.issued.push(tokens.refreshToken);
    return { ok: true, value: tokens };
  }
  return {
    state,
    /** Holds every refresh reply until the returned release runs. */
    hold(): () => void {
      let release = () => {};
      held = new Promise<void>((resolve) => {
        release = () => {
          held = undefined;
          resolve();
        };
      });
      return release;
    },
    async answer(channel: string, args: unknown[], now: number): Promise<RpcResult | undefined> {
      if (channel === "auth:login") return issue(now);
      if (channel !== "auth:refresh") return undefined;
      const presented = (args[0] as { refreshToken?: string }).refreshToken;
      if (held !== undefined) await held;
      if (presented !== state.current) {
        state.reuse += 1;
        state.current = undefined;
        return {
          ok: false,
          error: { kind: "remote", code: "forbidden", text: "x", language: "en" },
        };
      }
      return issue(now);
    },
  };
}

/** Browser tabs over one IndexedDB store, one prefs file, one Web Locks
 *  manager and one laptop, "Keep me signed in" on. */
function browserTabs() {
  const events: string[] = [];
  const store = createStoreDouble(events);
  const flag = createStoredFlagDouble();
  const locks = createLockDouble();
  const family = createFamilyDouble();
  const bus = createChannelBus();
  const setting = { keep: true };
  function open() {
    const clock = createFakeClock();
    const double = createRpcDouble(clock);
    const call = double.rpc.call;
    double.rpc.call = async (channel, args) => {
      const answer = await family.answer(channel, args, clock.now());
      if (answer === undefined) return call(channel, args);
      double.calls.push({ channel, args });
      return answer;
    };
    const session = createAuthSession({
      rpc: double.rpc,
      clock,
      refreshStore: store.store,
      refreshKey: () => REFRESH_TOKEN_KEY,
      refreshStoredFlag: flag.flag,
      deviceAuth: createWebDeviceAuth(async () => setting.keep),
      storedUnlockAtLaunchOnly: true,
      refreshLock: locks.lock,
      authChannel: bus.channel(),
      idleMs: IDLE,
      log: () => {},
    });
    return { clock, double, session };
  }
  return { store, flag, locks, family, bus, setting, open };
}

describe("auth-session: browser tabs sharing one stored token (final review I2)", () => {
  it("a tab whose stored token another tab rotated refreshes with the stored one, never its stale copy", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    expect(await a.session.unlockWithPassword("pw")).toBe("unlocked");
    const t1 = tabs.store.values.get(REFRESH_TOKEN_KEY);

    // Tab B loads and signs in with the stored token: T1 -> T2.
    const b = tabs.open();
    expect(await b.session.unlockWithStoredRefresh()).toBe("unlocked");
    expect(tokenArg(b.double.calls[0], "refreshToken")).toBe(t1);
    const t2 = tabs.store.values.get(REFRESH_TOKEN_KEY);

    // Tab A's scheduled refresh still holds T1 in memory.
    a.clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(tokenArg(a.double.calls[1], "refreshToken")).toBe(t2);

    // And tab B's in turn picks up what tab A stored.
    const t3 = tabs.store.values.get(REFRESH_TOKEN_KEY);
    b.clock.advance(ACCESS_TTL * 0.8);
    await flush();
    expect(tokenArg(b.double.calls[1], "refreshToken")).toBe(t3);

    expect(tabs.family.state.reuse).toBe(0);
    expect(a.double.rpc.state()).toBe("open");
    expect(b.double.rpc.state()).toBe("open");
    // Tab B's sign-in and both scheduled refreshes; a password login takes no lock.
    expect(tabs.locks.requests()).toBe(3);
  });

  it("a launch sign-in racing another tab's rotation waits for it and uses the rotated token", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const release = tabs.family.hold();
    a.clock.advance(ACCESS_TTL * 0.8); // tab A's rotation is now in flight
    await flush();

    const b = tabs.open();
    const signIn = b.session.unlockWithStoredRefresh();
    await flush();
    release();
    expect(await signIn).toBe("unlocked");

    // Login issued T1, tab A's rotation T2, tab B's sign-in T3: tab B read
    // T1 before tab A stored T2, and still sent T2.
    const [t1, t2] = tabs.family.state.issued;
    expect(tokenArg(a.double.calls[1], "refreshToken")).toBe(t1);
    expect(tokenArg(b.double.calls[0], "refreshToken")).toBe(t2);
    expect(tabs.family.state.reuse).toBe(0);
  });
});

describe("auth-session: storagePolicyChanged edge cases (final review D1, D2)", () => {
  it("a refused rotation locks locally as signed-out", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    browser.double.reply("auth:refresh", {
      ok: false,
      error: { kind: "remote", code: "forbidden", text: "x", language: "en" },
    });
    browser.setting.keep = false;
    await browser.session.storagePolicyChanged();
    expect(browser.session.get()).toMatchObject({ lockedLocally: true, lockCause: "signed-out" });
    expect(browser.double.rpc.state()).toBe("locked");
  });

  it("turned off during a rotation: waits for it, then rotates again so no token ever stored stays live", async () => {
    const browser = browserSetup(true);
    await browser.session.unlockWithPassword("pw");
    let answer: (result: RpcResult) => void = () => {};
    browser.double.reply(
      "auth:refresh",
      new Promise<RpcResult>((resolve) => {
        answer = resolve;
      }),
    );
    browser.clock.advance(ACCESS_TTL * 0.8); // the scheduled rotation is in flight
    await flush();
    const inFlight = browser.double.tokensFor();
    const rotated = (inFlight as { value: { refreshToken: string } }).value.refreshToken;

    browser.setting.keep = false;
    const changed = browser.session.storagePolicyChanged();
    await flush();
    answer(inFlight);
    await changed;

    expect(browser.double.calls.map((call) => call.channel)).toEqual([
      "auth:login",
      "auth:refresh",
      "auth:refresh",
    ]);
    expect(tokenArg(browser.double.calls[2], "refreshToken")).toBe(rotated);
    expect(browser.store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(browser.double.rpc.state()).toBe("open");
  });
});

describe("auth-session: a session dropped while waiting for the cross-tab lock (follow-up N1)", () => {
  it("an idle lock during the wait cancels the rotation: no request, no unlock, no store write", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const writes = tabs.store.writes.length;
    const release = tabs.locks.hold();
    a.clock.advance(ACCESS_TTL * 0.8); // the scheduled rotation queues behind the held lock
    await flush();
    a.clock.advance(IDLE - ACCESS_TTL * 0.8); // then the idle lock fires
    await flush();
    expect(a.session.get().lockCause).toBe("idle");

    release();
    await flush();

    expect(a.double.calls.map((call) => call.channel)).toEqual(["auth:login"]);
    expect(a.double.rpc.state()).toBe("locked");
    expect(a.session.get()).toMatchObject({ lockedLocally: true, lockCause: "idle" });
    expect(tabs.store.writes).toHaveLength(writes);
  });

  it("a logout during the wait cancels the rotation and writes nothing back", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const writes = tabs.store.writes.length;
    const release = tabs.locks.hold();
    a.clock.advance(ACCESS_TTL * 0.8);
    await flush();
    await a.session.logout();

    release();
    await flush();

    expect(a.double.calls.map((call) => call.channel)).toEqual(["auth:login", "auth:logout"]);
    expect(a.double.rpc.state()).toBe("locked");
    expect(tabs.store.writes).toHaveLength(writes);
    expect(tabs.store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
  });
});

describe("auth-session: other tabs follow keep-signed-in off and logout (follow-up N2)", () => {
  it("switching keep-signed-in off spends the newest stored token and locks the other tabs, so none presents a spent one", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const b = tabs.open();
    expect(await b.session.unlockWithStoredRefresh()).toBe("unlocked"); // B holds the newest token
    const newest = tabs.store.values.get(REFRESH_TOKEN_KEY);

    tabs.setting.keep = false;
    await a.session.storagePolicyChanged();

    expect(tokenArg(a.double.calls.at(-1), "refreshToken")).toBe(newest);
    expect(tabs.store.values.has(REFRESH_TOKEN_KEY)).toBe(false);
    expect(a.double.rpc.state()).toBe("open");
    expect(b.session.get()).toMatchObject({ lockedLocally: true, lockCause: "signed-out" });
    expect(b.double.rpc.state()).toBe("locked");
    const bCalls = b.double.calls.length;
    b.clock.advance(ACCESS_TTL);
    await flush();
    expect(b.double.calls).toHaveLength(bCalls);
    expect(tabs.family.state.reuse).toBe(0);
    // The signal is the bare kind: never a token.
    expect(tabs.bus.posted).toEqual([{ t: "storage-off" }]);
  });

  it("logging out in one tab locks the others", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const b = tabs.open();
    await b.session.unlockWithStoredRefresh();

    await a.session.logout();

    expect(b.session.get()).toMatchObject({ lockedLocally: true, lockCause: "logout" });
    expect(b.double.rpc.state()).toBe("locked");
    expect(tabs.bus.posted).toEqual([{ t: "logout" }]);
  });

  it("a tab holding no tokens ignores the signal", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const b = tabs.open(); // never signed in

    await a.session.logout();

    expect(b.session.get()).toMatchObject({ lockedLocally: false, autoPrompt: true });
  });

  it("a disposed tab ignores the signal", async () => {
    const tabs = browserTabs();
    const a = tabs.open();
    await a.session.unlockWithPassword("pw");
    const b = tabs.open();
    await b.session.unlockWithStoredRefresh();
    b.session.dispose();
    const events = b.double.events.length;

    await a.session.logout();

    expect(b.double.events).toHaveLength(events);
  });
});
