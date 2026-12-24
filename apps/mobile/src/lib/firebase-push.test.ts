import {
  PUSH_FIREBASE_CHANGED,
  PUSH_FIREBASE_CHANNEL,
  PUSH_REGISTER_FCM_CHANNEL,
  PUSH_UNREGISTER_CHANNEL,
} from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import { createFirebasePush, releasePushIfOwner } from "./firebase-push";
import type { MachineId } from "./machine-index";
import type { PushNative } from "./push-native";

const OPTIONS = {
  projectId: "jarvis-5f4f5",
  senderId: "123456789012",
  appId: "1:123456789012:android:abcdef123456",
  apiKey: `AIza${"a".repeat(35)}`,
};
const TOKEN = `APA91b${"x".repeat(80)}`;
const KEY = `BwcH${"A".repeat(39)}=`;
const ME = "m1" as MachineId;

type Offer = { kind: "firebase"; options: typeof OPTIONS } | { kind: "none" } | "bad";

function harness(
  o: {
    capabilities?: string[];
    offer?: Offer;
    owner?: string | null;
    project?: string | null;
    available?: boolean;
    registered?: boolean;
    enabled?: boolean;
    token?: () => Promise<string>;
    onRegister?: () => void;
  } = {},
) {
  const calls: [string, unknown[]][] = [];
  const order: string[] = [];
  const logs: string[] = [];
  let owner = o.owner ?? null;
  const project = o.project ?? null;
  const pushHandlers = new Map<string, () => void>();
  const tokenCbs = new Set<() => void>();
  const native = {
    available: vi.fn(() => o.available ?? true),
    init: vi.fn((_o: unknown, who: string) => {
      order.push("init");
      owner = who;
      return true;
    }),
    token: vi.fn(o.token ?? (async () => TOKEN)),
    deleteToken: vi.fn(async () => {
      order.push("deleteToken");
      owner = null;
    }),
    key: vi.fn(() => KEY),
    owner: vi.fn(() => owner),
    project: vi.fn(() => project),
    setAppState: vi.fn(),
    setFallback: vi.fn(),
    takePendingTap: vi.fn(() => null),
    onToken: vi.fn((cb: () => void) => {
      tokenCbs.add(cb);
      return () => tokenCbs.delete(cb);
    }),
  } satisfies PushNative;
  const client = {
    call: vi.fn(async (ch: string, args: unknown[], _opts?: unknown) => {
      calls.push([ch, args]);
      if (ch === PUSH_FIREBASE_CHANNEL) {
        return o.offer === "bad"
          ? { ok: true as const, value: 7 }
          : { ok: true as const, value: o.offer ?? { kind: "none" } };
      }
      if (ch === PUSH_REGISTER_FCM_CHANNEL) o.onRegister?.();
      if (ch === PUSH_REGISTER_FCM_CHANNEL)
        return {
          ok: true as const,
          value: { registered: o.registered ?? true, laptopEnabled: true },
        };
      return { ok: true as const, value: undefined };
    }),
    onState: vi.fn(() => () => {}),
    state: vi.fn(() => "open" as const),
    capabilities: vi.fn(() => o.capabilities ?? [PUSH_FIREBASE_CHANGED]),
    onPush: vi.fn((ch: string, h: () => void) => {
      pushHandlers.set(ch, h);
      return () => pushHandlers.delete(ch);
    }),
    subscribe: vi.fn(() => ({ ok: true as const, value: undefined })),
    unsubscribe: vi.fn(),
  };
  const on = { value: true };
  const fp = createFirebasePush({
    client: client as never,
    native,
    machineId: ME,
    language: () => "en",
    enabled: () => on.value && (o.enabled ?? true),
    log: (l) => logs.push(l),
  });
  return {
    on,
    fp,
    native,
    client,
    calls,
    order,
    logs,
    push: (ch: string, _p: unknown) => pushHandlers.get(ch)?.(),
    emitToken: () => {
      for (const cb of [...tokenCbs]) cb();
    },
  };
}
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const offer = { kind: "firebase" as const, options: OPTIONS };

describe("createFirebasePush", () => {
  it("an old laptop keeps connected mode and is never asked", async () => {
    const h = harness({ capabilities: [] });
    await h.fp.sync();
    expect(h.fp.get()).toEqual({ mode: "unsupported" });
    expect(h.calls).toEqual([]);
  });
  it("a build without the native module is unsupported", async () => {
    const h = harness({ available: false });
    await h.fp.sync();
    expect(h.fp.get()).toEqual({ mode: "unsupported" });
    expect(h.calls).toEqual([]);
  });
  it("offer → init, token, register with the native key", async () => {
    const h = harness({ offer });
    await h.fp.sync();
    expect(h.native.init).toHaveBeenCalledWith(OPTIONS, "m1");
    expect(h.calls.at(-1)).toEqual([
      "remote:registerFcm",
      [{ token: TOKEN, pushKey: KEY, projectId: "jarvis-5f4f5", language: "en" }],
    ]);
    expect(h.fp.get()).toEqual({ mode: "push", projectId: "jarvis-5f4f5" });
    expect(h.client.call.mock.calls[0]?.[2]).toMatchObject({ whenNotOpen: "reject" });
  });
  it("first laptop wins", async () => {
    const h = harness({ owner: "m0", offer });
    await h.fp.sync();
    expect(h.fp.get()).toEqual({ mode: "elsewhere", owner: "m0" });
    expect(h.native.init).not.toHaveBeenCalled();
    expect(h.calls.map((c) => c[0])).toEqual([PUSH_FIREBASE_CHANNEL]);
  });
  it("none from a non-owner touches nothing", async () => {
    const h = harness({ owner: "m0", offer: { kind: "none" } });
    await h.fp.sync();
    expect(h.native.deleteToken).not.toHaveBeenCalled();
    expect(h.calls.map((c) => c[0])).toEqual([PUSH_FIREBASE_CHANNEL]);
    expect(h.fp.get()).toEqual({ mode: "none" });
  });
  it("none from the owner deletes the token and unregisters", async () => {
    const h = harness({ owner: "m1", offer: { kind: "none" } });
    await h.fp.sync();
    expect(h.native.deleteToken).toHaveBeenCalled();
    expect(h.calls.map((c) => c[0])).toEqual([PUSH_FIREBASE_CHANNEL, PUSH_UNREGISTER_CHANNEL]);
    expect(h.fp.get()).toEqual({ mode: "none" });
  });
  it("a new project deletes the old token before init", async () => {
    const h = harness({ owner: "m1", project: "old-project", offer });
    await h.fp.sync();
    expect(h.order).toEqual(["deleteToken", "init"]);
    expect(h.fp.get()).toEqual({ mode: "push", projectId: "jarvis-5f4f5" });
  });
  it("the same project is not deleted first", async () => {
    const h = harness({ owner: "m1", project: "jarvis-5f4f5", offer });
    await h.fp.sync();
    expect(h.native.deleteToken).not.toHaveBeenCalled();
  });
  it("a bad or failed answer is an error", async () => {
    const h = harness({ offer: "bad" });
    await h.fp.sync();
    expect(h.fp.get()).toEqual({ mode: "error" });
    const g = harness({ offer, registered: false });
    await g.fp.sync();
    expect(g.fp.get()).toEqual({ mode: "error" });
  });
  it("a refused init is an error and registers nothing", async () => {
    const h = harness({ offer });
    h.native.init.mockReturnValueOnce(false);
    await h.fp.sync();
    expect(h.fp.get()).toEqual({ mode: "error" });
    expect(h.calls.map((c) => c[0])).toEqual([PUSH_FIREBASE_CHANNEL]);
  });
  it("a changed push re-syncs", async () => {
    const h = harness({ offer });
    await h.fp.sync();
    h.push("remote:pushFirebaseChanged", null);
    await tick();
    expect(h.native.init).toHaveBeenCalledTimes(2);
  });
  it("a new native token re-syncs", async () => {
    const h = harness({ offer });
    await h.fp.sync();
    h.emitToken();
    await tick();
    expect(h.native.init).toHaveBeenCalledTimes(2);
  });
  it("does nothing while disabled", async () => {
    const h = harness({ offer, enabled: false });
    await h.fp.sync();
    expect(h.calls).toEqual([]);
  });
  it("disable by the owner deletes the token then unregisters; a non-owner sends nothing", async () => {
    const h = harness({ owner: "m1", offer });
    await h.fp.disable();
    expect(h.order).toEqual(["deleteToken"]);
    expect(h.calls.map((c) => c[0])).toEqual([PUSH_UNREGISTER_CHANNEL]);
    const g = harness({ owner: "m0", offer });
    await g.fp.disable();
    expect(g.native.deleteToken).not.toHaveBeenCalled();
    expect(g.calls).toEqual([]);
  });
  it("notifies subscribers of each mode", async () => {
    const h = harness({ offer });
    const seen: string[] = [];
    h.fp.subscribe((m) => seen.push(m.mode));
    await h.fp.sync();
    expect(seen.at(-1)).toBe("push");
  });
  it("logs never carry the token or key", async () => {
    const h = harness({ offer });
    h.native.token.mockRejectedValueOnce(new Error(`boom ${TOKEN} ${KEY}`));
    await h.fp.sync();
    await h.fp.sync();
    expect(h.logs.length).toBeGreaterThan(0);
    expect(h.logs.join("\n")).not.toMatch(/APA91b|BwcH/);
  });
  it("switching off while the token is pending sends no registration", async () => {
    let release: (t: string) => void = () => {};
    const h = harness({ offer, token: () => new Promise<string>((r) => (release = r)) });
    const p = h.fp.sync();
    await tick();
    h.on.value = false;
    await h.fp.disable();
    release(TOKEN);
    await p;
    expect(h.calls.map((c) => c[0])).not.toContain(PUSH_REGISTER_FCM_CHANNEL);
    expect(h.native.owner()).toBeNull();
    expect(h.fp.get()).toEqual({ mode: "none" });
  });
  it("switching off after registerFcm was sent undoes it", async () => {
    const flag = { off: () => {} };
    const h = harness({ offer, onRegister: () => flag.off() });
    flag.off = () => {
      h.on.value = false;
    };
    await h.fp.sync();
    expect(h.calls.map((c) => c[0])).toEqual([
      PUSH_FIREBASE_CHANNEL,
      PUSH_REGISTER_FCM_CHANNEL,
      PUSH_UNREGISTER_CHANNEL,
    ]);
    expect(h.native.deleteToken).toHaveBeenCalled();
    expect(h.native.owner()).toBeNull();
    expect(h.fp.get()).toEqual({ mode: "none" });
  });
  it("disposing while the token is pending leaves the owner and the registration alone", async () => {
    let release: (t: string) => void = () => {};
    const h = harness({ offer, token: () => new Promise<string>((r) => (release = r)) });
    const p = h.fp.sync();
    await tick();
    h.fp.dispose();
    release(TOKEN);
    await p;
    expect(h.native.deleteToken).not.toHaveBeenCalled();
    expect(h.calls.map((c) => c[0])).not.toContain(PUSH_UNREGISTER_CHANNEL);
    expect(h.calls.map((c) => c[0])).not.toContain(PUSH_REGISTER_FCM_CHANNEL);
    expect(h.native.owner()).toBe("m1");
  });
  it("disposing while registerFcm is in flight keeps the registration", async () => {
    const flag = { dispose: () => {} };
    const h = harness({ offer, onRegister: () => flag.dispose() });
    flag.dispose = () => h.fp.dispose();
    await h.fp.sync();
    expect(h.native.deleteToken).not.toHaveBeenCalled();
    expect(h.calls.map((c) => c[0])).not.toContain(PUSH_UNREGISTER_CHANNEL);
    expect(h.native.owner()).toBe("m1");
  });
  it("a late undo never touches a registration another laptop owns", async () => {
    const flag = { off: () => {} };
    const h = harness({ offer, onRegister: () => flag.off() });
    flag.off = () => {
      h.on.value = false;
      h.native.owner.mockReturnValue("m2");
    };
    await h.fp.sync();
    expect(h.native.deleteToken).not.toHaveBeenCalled();
    expect(h.calls.map((c) => c[0])).not.toContain(PUSH_UNREGISTER_CHANNEL);
  });
  it("forgetting the push owner releases the native registration; another machine does not", async () => {
    const log = vi.fn();
    const own = harness({ owner: "m1" });
    await releasePushIfOwner(own.native, ME, log);
    expect(own.native.deleteToken).toHaveBeenCalledTimes(1);
    const other = harness({ owner: "m0" });
    await releasePushIfOwner(other.native, ME, log);
    expect(other.native.deleteToken).not.toHaveBeenCalled();
    const failing = harness({ owner: "m1" });
    failing.native.deleteToken.mockRejectedValueOnce(new Error(`x ${KEY}`));
    await releasePushIfOwner(failing.native, ME, log);
    expect(log.mock.calls.join("\n")).not.toContain("BwcH");
  });
});
