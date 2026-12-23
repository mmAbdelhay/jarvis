import { describe, expect, it } from "vitest";
import { createFixSessions } from "./fix-sessions.js";
import { spawnArgs, spawnEnv, spawnOptions } from "./fix-spawn.js";

const ROOMS = ["--mcp-config", "/rooms/mcp.json"];

describe("fix-room spawn extras", () => {
  it("a session not connected to a fix room spawns with no fix args", () => {
    const fix = { argsFor: () => [] as string[], envFor: () => ({}) };
    const args = spawnArgs(ROOMS, fix, "sess-1");
    expect(args).toEqual(ROOMS);
    expect(args).not.toContain("--settings");
    expect(spawnEnv(fix, "sess-1")).toEqual({});
    // Before the services exist, or without a session id, nothing is added either.
    expect(spawnArgs(ROOMS, undefined, "sess-1")).toEqual(ROOMS);
    expect(spawnArgs([], fix, undefined)).toEqual([]);
    expect(spawnEnv(undefined, undefined)).toEqual({});
  });

  it("a connected session gets its settings, and one merged --mcp-config", () => {
    const fix = {
      argsFor: (id: string | undefined) =>
        id === "fix-1" ? ["--settings", "/f/settings.json", "--mcp-config", "/f/mcp.json"] : [],
      envFor: (id: string | undefined) => (id === "fix-1" ? { GH_TOKEN: undefined } : {}),
    };
    const args = spawnArgs(ROOMS, fix, "fix-1");
    expect(args).toEqual([
      "--settings",
      "/f/settings.json",
      "--mcp-config",
      "/rooms/mcp.json",
      "/f/mcp.json",
    ]);
    expect(args.filter((a) => a === "--mcp-config")).toHaveLength(1);
    expect(spawnEnv(fix, "fix-1")).toEqual({ GH_TOKEN: undefined });
    // Another session of the same run is untouched.
    expect(spawnArgs(ROOMS, fix, "other")).toEqual(ROOMS);
  });
});

describe("the spawner options compose passes to the pty spawner", () => {
  const AGENT = { id: "claude" } as never;
  const rooms = { cachedArgs: () => ROOMS };

  // The real per-session access service, with nothing connected: what an ordinary session sees.
  const unconnected = () =>
    createFixSessions({
      store: {
        fixSessions: () => [],
        fixRoom: () => undefined,
        fixRooms: () => [],
        fixRoomJoin: () => undefined,
        putFixSession: () => undefined,
        deleteFixSession: () => undefined,
        prThread: () => undefined,
      },
      rooms: {} as never,
      member: {} as never,
      guard: { prepare: async () => [], onCheckIn: () => () => undefined, retire: () => undefined },
      manager: { onChange: () => () => undefined } as never,
      rows: () => [],
      agents: () => [],
      project: async () => undefined,
      self: () => "me",
      checkout: async () => ({ error: "x" }),
      dir: "/nonexistent-fix-dir",
      platform: "darwin",
      now: () => 1,
    });

  it("a session not connected to a fix room spawns with no fix args and no fix env", () => {
    const opts = spawnOptions(
      () => rooms,
      () => unconnected(),
    );
    const args = opts.extraArgs(AGENT, "/p", "sess-1");
    expect(args).toEqual(ROOMS);
    expect(args).not.toContain("--settings");
    expect(opts.extraEnv(AGENT, "/p", "sess-1")).toEqual({});
    expect(opts.extraArgs(AGENT, "/p", undefined)).toEqual(ROOMS);
  });

  it("before the services exist nothing is added", () => {
    const opts = spawnOptions(
      () => undefined,
      () => undefined,
    );
    expect(opts.extraArgs(AGENT, "/p", "sess-1")).toEqual([]);
    expect(opts.extraEnv(AGENT, "/p", "sess-1")).toEqual({});
  });
});
