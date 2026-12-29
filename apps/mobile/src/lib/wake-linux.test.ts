import { describe, expect, it } from "vitest";
import type { MachineId } from "./machine-index";
import type { Borrowed } from "./machine-sessions";
import { type WakeDeps, askComputers } from "./wake-linux";

type Computer = {
  states?: string[];
  unlock?: string;
  answer?: unknown;
  refuses?: "remote" | "timeout";
};

function world(computers: Record<string, Computer>, onScreen?: string) {
  const calls: string[] = [];
  let time = 0;
  const deps: WakeDeps = {
    computers: async () => Object.keys(computers) as MachineId[],
    onScreen: (id) => id === onScreen,
    ownerPassed: () => calls.push("owner passed"),
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    async borrow(id) {
      const computer = computers[id] as Computer;
      const states = [...(computer.states ?? ["open"])];
      const next = () => (states.length > 1 ? states.shift() : states[0]);
      return {
        client: {
          state: next,
          async call(channel: string) {
            calls.push(`${id} ${channel}`);
            return computer.refuses !== undefined
              ? { ok: false, error: { kind: computer.refuses } }
              : { ok: true, value: computer.answer };
          },
        },
        authSession: {
          async unlockWithStoredRefresh() {
            calls.push(`${id} unlock`);
            states.splice(0, states.length, "open");
            return computer.unlock ?? "unlocked";
          },
        },
        release: () => calls.push(`${id} release`),
      } as unknown as Borrowed;
    },
  };
  return { deps, calls };
}

describe("asking the computers to allow Linux", () => {
  it("stops at the first that did it", async () => {
    const w = world({ a: { answer: "no-mac" }, b: { answer: "on" }, c: { answer: "on" } });
    expect(await askComputers(w.deps)).toBe("on");
    expect(w.calls).toEqual(["a apple:wake", "a release", "b apple:wake", "b release"]);
  });

  it("signs in on a locked one, once it did not open by itself", async () => {
    const w = world({ a: { states: ["connecting", "locked"], answer: "on" } });
    expect(await askComputers(w.deps)).toBe("on");
    expect(w.calls.slice(0, 2)).toEqual(["a unlock", "owner passed"]);
  });

  it("does not take a declined check for a passed one", async () => {
    const w = world({ a: { states: ["locked"], unlock: "cancelled", answer: "on" } });
    expect(await askComputers(w.deps)).toBe("no-computer");
    expect(w.calls).toEqual(["a unlock", "a release"]);
  });

  it("leaves the unlocking of the one on screen to its own screen", async () => {
    const waits = Array.from({ length: 80 }, () => "locked");
    const w = world({ a: { states: [...waits, "open"], answer: "on" } }, "a");
    expect(await askComputers(w.deps)).toBe("on");
    expect(w.calls).not.toContain("a unlock");
  });

  it("says that the one on screen waits for the person, however long that takes", async () => {
    const w = world({ a: { states: ["locked"], answer: "on" }, b: { answer: "no-mac" } }, "a");
    expect(await askComputers(w.deps)).toBe("locked");
    expect(w.calls).not.toContain("a unlock");
  });

  it("tells the answer closest to working, and lets every one go", async () => {
    const w = world({
      a: { answer: "no-mac" },
      b: { answer: "not-here" },
      c: { states: ["connecting"] },
      d: { states: ["locked"], unlock: "cancelled" },
    });
    expect(await askComputers(w.deps)).toBe("not-here");
    expect(w.calls.filter((call) => call.endsWith("release"))).toHaveLength(4);
  });

  it("takes an older Jarvis for one that cannot, and none for no computer", async () => {
    expect(await askComputers(world({ a: { refuses: "remote" } }).deps)).toBe("no-mac");
    expect(await askComputers(world({ a: { refuses: "timeout" } }).deps)).toBe("failed");
    expect(await askComputers(world({ a: { answer: "?" } }).deps)).toBe("failed");
    expect(await askComputers(world({}).deps)).toBe("no-computer");
  });
});
