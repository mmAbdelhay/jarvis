import { describe, expect, it } from "vitest";
import { createOwnTodosController } from "./own-todos-controller";

function world(reachable: string[]) {
  const log: string[] = [];
  const controller = createOwnTodosController({
    sides: (mode, id) => ({
      sleep: async () => {},
      core: async (side) => ({
        call: async (channel: string) => {
          log.push(`${mode} ${id} ${side} ${channel}`);
          if (side === "laptop" && !reachable.includes(id)) {
            return { ok: false, error: { kind: "offline" } } as const;
          }
          return {
            ok: true,
            value: { ok: true, items: [], kept: [], projects: [], base: {} },
          } as const;
        },
      }),
    }),
    release: (mode) => log.push(`release ${mode}`),
  });
  return { controller, log };
}

describe("the todo sync's controller", () => {
  it("says it is done only when every laptop agreed", async () => {
    const both = world(["a", "b"]);
    expect(await both.controller.sync(["a", "b"])).toBe(true);
    expect(both.controller.get()).toEqual({ round: 1, refused: 0 });

    const one = world(["b"]);
    expect(await one.controller.sync(["a", "b"], "asking")).toBe(false);
    expect(one.controller.get()).toEqual({ round: 1, refused: 0 });
    // The one that could not be reached did not stop the other.
    expect(one.log).toContain("asking b phone ownTodos:saveBase");
    expect(one.log.filter((line) => line === "release asking")).toHaveLength(2);
  });

  it("is not done with no laptop to sync with", async () => {
    expect(await world([]).controller.sync([])).toBe(false);
  });

  it("runs one at a time", async () => {
    const { controller, log } = world(["a", "b"]);
    await Promise.all([controller.sync(["a"]), controller.sync(["b"])]);
    const first = log.findIndex((line) => line.includes(" b "));
    expect(log.slice(first).some((line) => line.includes(" a "))).toBe(false);
  });
});
