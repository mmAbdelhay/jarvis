import { describe, expect, it } from "vitest";
import { type PeopleDeps, createPeopleController, syncPeople } from "./people-sync";
import { TransferFailed } from "./transfer";

/** This phone answers; the laptop only when it is unlocked, or the user's own tap may unlock it. */
function setup() {
  const world = { unlocked: false, asked: [] as string[] };
  const answers: Record<string, unknown> = {
    "people:state": { ok: true, held: true, active: false, laptop: "online", source: "lap" },
    "people:export": { ok: true, id: "a", parts: 0 },
    "people:merge": { ok: true, id: "b", parts: 0 },
  };
  const people = createPeopleController({
    sides: (mode): PeopleDeps => ({
      sleep: async () => undefined,
      core: async (side) => {
        if (side === "laptop") {
          world.asked.push(mode);
          if (mode === "asking") world.unlocked = true;
          if (!world.unlocked) throw new TransferFailed("interrupted");
        }
        return {
          call: async (channel: string) => ({ ok: true, value: answers[channel] ?? { ok: true } }),
        } as never;
      },
    }),
    release: () => undefined,
  });
  return { people, world };
}

describe("a laptop that is back but locked", () => {
  it("says it is behind, and catches up on the user's own tap", async () => {
    const { people, world } = setup();
    expect(await people.sync("lap")).toBe(false);
    expect(people.get()).toMatchObject({ behind: true, failed: false });
    expect(new Set(world.asked)).toEqual(new Set(["quiet"]));
    expect(await people.sync("lap", "asking")).toBe(true);
    expect(people.get().behind).toBe(false);
  });
  it("another laptop neither sets nor clears it", async () => {
    const { people } = setup();
    await people.sync("lap");
    await people.sync("other");
    expect(people.get().behind).toBe(true);
  });
});

describe("the switch went off on the laptop", () => {
  function off(apply: () => object) {
    const calls: string[] = [];
    const limits: Record<string, number | undefined> = {};
    const args: Record<string, unknown[]> = {};
    const answers: Record<string, () => object> = {
      "people:state": () => ({ ok: true, held: true, active: true, waiting: 3, source: "lap" }),
      "people:export": () => ({ ok: false, reason: "off" }),
      "people:handback": () => ({ ok: true, id: "x", parts: 1 }),
      "people:read": () => ({ ok: true, chunk: "{}" }),
      "people:apply": apply,
    };
    const deps: PeopleDeps = {
      sleep: async () => undefined,
      core: async () =>
        ({
          call: async (channel: string, given: unknown[], options?: { timeoutMs?: number }) => {
            calls.push(channel);
            args[channel] = given;
            limits[channel] = options?.timeoutMs;
            return { ok: true, value: answers[channel]?.() ?? { ok: true } };
          },
        }) as never,
    };
    return { deps, calls, limits, args, answers };
  }

  it("removes the phone's copy only once the laptop took it back", async () => {
    const { deps, calls, limits } = off(() => ({ ok: true }));
    expect(await syncPeople(deps, "lap")).toEqual({ done: "wiped" });
    expect(calls.slice(-2)).toEqual(["people:apply", "people:wipe"]);
    expect(limits["people:apply"]).toBeGreaterThan(300_000);
  });

  it("hands back again when something was written here meanwhile", async () => {
    const { deps, calls, args, answers } = off(() => ({ ok: true }));
    const wipes: object[] = [{ ok: false, reason: "changed" }];
    answers["people:wipe"] = () => wipes.shift() ?? { ok: true };
    expect(await syncPeople(deps, "lap")).toEqual({ done: "wiped" });
    expect(calls.filter((channel) => channel === "people:apply")).toHaveLength(2);
    expect(args["people:wipe"]).toEqual(["lap", "x"]);
    answers["people:wipe"] = () => ({ ok: false, reason: "changed" });
    expect(await syncPeople(deps, "lap")).toEqual({ done: "refused", why: "handback" });
  });

  it.each(["failed", "bad-payload", "version", "other-phone", "off", "signed-out"])(
    "keeps everything when the laptop answers %s, and hands it all back at the next contact",
    async (reason) => {
      let answer: object = { ok: false, reason };
      const { deps, calls } = off(() => answer);
      expect(await syncPeople(deps, "lap")).toEqual({
        done: "refused",
        why: reason === "version" ? "handback-version" : "handback",
      });
      expect(calls).not.toContain("people:wipe");
      answer = { ok: true };
      expect(await syncPeople(deps, "lap")).toEqual({ done: "wiped" });
      expect(calls.filter((channel) => channel === "people:handback")).toHaveLength(2);
    },
  );
});
