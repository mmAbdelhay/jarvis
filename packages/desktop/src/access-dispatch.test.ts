// access:list and access:set — every project's effective access, and the
// laptop's change to it, written through the one serialized config writer.
import { describe, expect, it, vi } from "vitest";
import type { JarvisConfig } from "./config.js";
import { createDispatchTable, DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { fakeDeps } from "./dispatch.test.js";

const REMOTE_ORIGIN: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };

function withAccess() {
  const projects = { acme: "/p/acme", constructor: "/p/c" };
  // As compose.ts holds it: one live object a successful write updates.
  let config = { projects, access: {} } as unknown as JarvisConfig;
  const writeConfig = vi.fn(async (update: (current: JarvisConfig) => JarvisConfig) => {
    config = update(config);
    return { ok: true as const };
  });
  const table = createDispatchTable(
    fakeDeps({ projects, accessConfig: () => config.access, writeConfig }),
  );
  const call = (origin: Origin, channel: string, ...args: unknown[]) =>
    Promise.resolve().then(() =>
      (table as Record<string, (a: readonly unknown[], o: Origin) => unknown>)[channel]!(
        args,
        origin,
      ),
    );
  return { call, writeConfig, config: () => config };
}

describe("access:* dispatch", () => {
  it("lists every project with its effective access, to a phone too", async () => {
    const { call } = withAccess();
    expect(await call(REMOTE_ORIGIN, "access:list")).toEqual([
      { project: "acme", phone: "live", runner: "off" },
      { project: "constructor", phone: "live", runner: "off" },
    ]);
  });

  it("saves a change that the next list shows, keeping the value not given", async () => {
    const { call, config } = withAccess();
    await call(DESKTOP_ORIGIN, "access:set", "acme", { runner: "jobs" });
    expect(await call(DESKTOP_ORIGIN, "access:set", "acme", { phone: "edit" })).toEqual([
      { project: "acme", phone: "edit", runner: "jobs" },
      { project: "constructor", phone: "live", runner: "off" },
    ]);
    expect(config().access).toEqual({ acme: { phone: "edit", runner: "jobs" } });
    expect(await call(REMOTE_ORIGIN, "access:list")).toContainEqual({
      project: "acme",
      phone: "edit",
      runner: "jobs",
    });
  });

  it("removes the entry once it says only the defaults", async () => {
    const { call, config } = withAccess();
    await call(DESKTOP_ORIGIN, "access:set", "constructor", { phone: "full" });
    await call(DESKTOP_ORIGIN, "access:set", "constructor", { phone: "live" });
    expect(Object.keys(config().access ?? {})).toEqual([]);
  });

  it.each([
    [undefined, { phone: "read" }],
    ["nope", { phone: "read" }],
    ["toString", { phone: "read" }],
    ["acme", undefined],
    ["acme", "read"],
    ["acme", []],
    ["acme", {}],
    ["acme", { phone: "all" }],
    ["acme", { runner: "on" }],
    ["acme", { phone: "read", extra: 1 }],
  ])("refuses %j %j", async (project, values) => {
    const { call, writeConfig } = withAccess();
    await expect(call(DESKTOP_ORIGIN, "access:set", project, values)).rejects.toThrow(
      "access:set: invalid",
    );
    expect(writeConfig).not.toHaveBeenCalled();
  });

  it("refuses a change from a phone even past the policy", async () => {
    const { call, writeConfig } = withAccess();
    await expect(call(REMOTE_ORIGIN, "access:set", "acme", { phone: "full" })).rejects.toThrow(
      "access:set: only on this machine",
    );
    expect(writeConfig).not.toHaveBeenCalled();
  });

  it("reports a write that failed", async () => {
    const table = createDispatchTable(
      fakeDeps({
        projects: { acme: "/p/acme" },
        accessConfig: () => undefined,
        writeConfig: async () => ({ ok: false, detail: "disk full" }),
      }),
    );
    await expect(
      Promise.resolve().then(() =>
        (table as Record<string, (a: readonly unknown[], o: Origin) => unknown>)["access:set"]!(
          ["acme", { phone: "read" }],
          DESKTOP_ORIGIN,
        ),
      ),
    ).rejects.toThrow("access:set: save failed: disk full");
  });
});
