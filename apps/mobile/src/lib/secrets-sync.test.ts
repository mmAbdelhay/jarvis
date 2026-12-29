// What the app carries between the two cores, over stand-ins for both.
import { describe, expect, it } from "vitest";
import { type SecretsDeps, syncSecrets } from "./secrets-sync";
import { createSecretsWipe } from "./secrets-wipe";

const item = (id: string, sha256: string) => ({ id, kind: "env", target: id, sha256 });

function cores(manifest: object, held: object[]) {
  const calls: [string, string, unknown[]][] = [];
  const answers: Record<string, unknown> = {
    "secrets:manifest": { ok: true, ...manifest },
    "secrets:read": { ok: true, item: item("new", "2"), data: "eA==" },
    "secrets:state": { ok: true, updatedAt: 5, held, signInOnPhone: [] },
  };
  const deps: SecretsDeps = {
    sleep: async () => {},
    core: async (side) => ({
      call: async (channel: string, args: unknown[] = []) => {
        calls.push([side, channel, args]);
        return { ok: true as const, value: answers[channel] ?? { ok: true } };
      },
    }),
  };
  const made = (channel: string) => calls.filter(([, c]) => c === channel);
  return { deps, made };
}

const held = (id: string, sha256: string, more = {}) => ({
  ...item(id, sha256),
  state: "same",
  ...more,
});

describe("syncSecrets", () => {
  it("reads only what is new or changed, and drops what is no longer chosen", async () => {
    const { deps, made } = cores(
      {
        items: [item("new", "2"), item("same", "1"), item("no", "3")],
        unavailable: ["away"],
        signInOnPhone: ["me"],
      },
      [
        held("same", "1"),
        held("no", "0", { declined: "3" }),
        held("away", "1"),
        held("gone", "1"),
        held("mine", "1", { kept: true }),
      ],
    );
    await syncSecrets(deps, "laptop_7717");
    expect(made("secrets:read").map(([side, , args]) => [side, args[0]])).toEqual([
      ["laptop", "new"],
    ]);
    expect(made("secrets:put")[0]?.[0]).toBe("phone");
    expect(made("secrets:drop")[0]?.[2]).toEqual(["laptop_7717", ["gone"], false]);
    expect(made("secrets:note")[0]?.[2]).toEqual(["laptop_7717", ["me"]]);
    const [side, , args] = made("secrets:ack")[0] ?? [];
    expect(side).toBe("laptop");
    expect(args?.[0]).toMatchObject({ kept: ["mine"] });
  });

  it("goes on with the rest when an older phone cannot take a long file", async () => {
    const { deps, made } = cores(
      { items: [item("long", "2"), item("next", "3")], unavailable: [], signInOnPhone: [] },
      [],
    );
    const core = deps.core;
    deps.core = async (side) => {
      const { call } = await core(side);
      return {
        capabilities: () => [],
        call: async (channel, args) =>
          channel === "secrets:read" && args[0] === "long"
            ? {
                ok: true,
                value: { ok: true, item: item("long", "2"), data: "A".repeat(1_217_436) },
              }
            : call(channel, args),
      };
    };
    await syncSecrets(deps, "x");
    expect(made("secrets:put")).toHaveLength(1);
    expect(made("secrets:ack")).toHaveLength(1);
  });

  it("stops at a laptop that refuses", async () => {
    const { deps, made } = cores({ ok: false, reason: "failed" }, []);
    await expect(syncSecrets(deps, "x")).rejects.toThrow("failed");
    expect(made("secrets:drop")).toEqual([]);
  });
});

describe("removing a laptop", () => {
  it("keeps trying until This phone has removed what it sent", async () => {
    const kept = new Map<string, string>();
    let able = false;
    const asked: string[] = [];
    const wipe = createSecretsWipe({
      store: {
        get: async (key) => kept.get(key),
        set: async (key, value) => void kept.set(key, value),
        delete: async (key) => void kept.delete(key),
      },
      wipe: async (source) => {
        asked.push(source);
        return able;
      },
      log: () => {},
    });
    await wipe.mark("laptop_7717");
    await wipe.flush();
    expect(kept.size).toBe(1);
    able = true;
    await wipe.flush();
    await wipe.flush();
    expect(asked).toEqual(["laptop_7717", "laptop_7717"]);
    expect(kept.size).toBe(0);
  });
});
