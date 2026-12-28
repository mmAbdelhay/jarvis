import { describe, expect, it } from "vitest";
import type { UnlockOutcome } from "./auth-session";
import { type CoreProviderDeps, createCoreProvider } from "./core-provider";
import type { ClientState } from "./rpc-client";

function machine(state: ClientState) {
  const seen: string[] = [];
  const box = {
    state,
    seen,
    scope: {
      client: { state: () => box.state, call: async () => ({ ok: true as const, value: 1 }) },
      authSession: {
        get: () => ({ lockedLocally: false }),
        touch: () => seen.push("touch"),
      },
      release: () => seen.push("release"),
    },
  };
  return box;
}

function world(other: ClientState, more: Partial<CoreProviderDeps> = {}) {
  const laptop = machine("open");
  const phone = machine(other);
  let time = 0;
  const signIns: string[] = [];
  const answers = { outcome: "unlocked" as UnlockOutcome, locked: false };
  const deps: CoreProviderDeps = {
    activeId: () => "laptop",
    current: () =>
      ({
        ...laptop.scope,
        authSession: {
          ...laptop.scope.authSession,
          get: () => ({ lockedLocally: answers.locked }),
        },
      }) as never,
    borrow: async () => phone.scope as never,
    async prepare(id) {
      signIns.push(`prepare ${id}`);
    },
    async signIn(id) {
      signIns.push(`sign-in ${id}`);
      if (answers.outcome === "unlocked") phone.state = "open";
      return answers.outcome;
    },
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    ...more,
  };
  return { now: () => time, provider: createCoreProvider(deps), laptop, phone, signIns, answers };
}

describe("a signed-in connection to each side", () => {
  it("uses the screen's own for the machine on screen", async () => {
    const w = world("open");
    await w.provider.core("laptop");
    expect(w.signIns).toEqual([]);
    expect(w.phone.seen).toEqual([]);
  });

  it("borrows the other, asks for the login only when it stays locked, and releases it", async () => {
    const w = world("locked");
    await w.provider.core("phone");
    expect(w.signIns).toEqual(["prepare phone", "sign-in phone"]);
    await w.provider.core("phone");
    expect(w.signIns).toHaveLength(2);
    w.provider.release();
    expect(w.phone.seen.at(-1)).toBe("release");
  });

  it("stops while the app is locked, to go on later", async () => {
    const w = world("open");
    await w.provider.core("phone");
    w.answers.locked = true;
    await expect(w.provider.core("phone")).rejects.toMatchObject({ reason: "interrupted" });
    expect(w.phone.seen.at(-1)).toBe("release");
  });

  it("says when the login was not given", async () => {
    const w = world("locked");
    w.answers.outcome = "cancelled";
    await expect(w.provider.core("phone")).rejects.toMatchObject({ reason: "sign-in" });
  });

  it("gives up on a machine that does not answer", async () => {
    const w = world("reconnecting");
    await expect(w.provider.core("phone")).rejects.toMatchObject({ reason: "interrupted" });
    expect(w.now()).toBeGreaterThanOrEqual(30_000);
  });

  it("gives up sooner when told to", async () => {
    const w = world("reconnecting", { openLimitMs: 12_000 });
    await expect(w.provider.core("phone")).rejects.toMatchObject({ reason: "interrupted" });
    expect(w.now()).toBe(12_000);
  });
});
