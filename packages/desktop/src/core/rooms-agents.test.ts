import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import type { InstallGuardOptions } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createApprovalWatcher,
  createRoomsAgents,
  guardMarked,
  markRoomCallers,
  safeActionText,
} from "./rooms-agents.js";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "rooms-agents-"));
});
afterEach(() => vi.restoreAllMocks());

function setup(
  opts: {
    allow?: boolean;
    key?: string | undefined;
    electron?: boolean;
    live?: boolean;
    /** Config dirs a session currently holds (isLive is per resolved dir). */
    liveDirs?: Set<string>;
    guardOk?: boolean;
    guard?: { ok: boolean };
  } = {},
) {
  const fakeHome = join(tmp, "home");
  const home = join(fakeHome, ".claude");
  const configDir = join(tmp, "claude-acme");
  const agents: Record<string, AgentConfig> = {
    acme: { id: "acme", command: "claude", configDir },
    plain: { id: "plain", command: "claude" },
    dflt: { id: "dflt", command: "claude", configDir: home },
    cop: { id: "cop", command: "copilot", vendor: "github", configDir },
    anth: { id: "anth", command: "/opt/wrapper", vendor: "anthropic", configDir },
  };
  const installGuard = vi.fn(async (_o: InstallGuardOptions) => ({ changed: true }));
  const notify = vi.fn();
  const rooms = {
    ensureTeam: vi.fn(async (k: string) => `j-${k}`),
    localMember: vi.fn(async (k: string) => `tok-${k}`),
    port: () => 4321,
  };
  const ra = createRoomsAgents({
    rooms,
    agent: (id) => agents[id],
    projectKey: async (p) => ("key" in opts ? opts.key : p === "/p" ? "a" : "b"),
    guardSourceDir: () => "/src/hooks",
    platform: "linux",
    allowDefaultDir: () => opts.allow === true,
    notify,
    homedir: () => fakeHome,
    isLive: (dir) => opts.live === true || opts.liveDirs?.has(dir) === true,
    guardInstalled: async () => opts.guard?.ok ?? opts.guardOk === true,
    execPath: "/usr/bin/node",
    electron: opts.electron ?? false,
    installGuard,
  });
  return { ra, agents, installGuard, notify, configDir, home, rooms };
}

describe("eligibility", () => {
  it.each([
    ["custom configDir", "acme", false, true],
    ["no configDir", "plain", false, false],
    ["default dir, no opt-in", "dflt", false, false],
    ["default dir, opted in", "dflt", true, true],
    ["no configDir, opted in", "plain", true, true],
    ["vendor anthropic, odd command", "anth", false, true],
  ])("%s", (_n, id, allow, eligible) => {
    const { ra, agents } = setup({ allow });
    const v = ra.eligibility(agents[id] as AgentConfig);
    expect(v.eligible).toBe(eligible);
    if (!v.eligible) expect(v.reason).toBe("default-config-dir");
  });
});

it("rejects non-Claude agents", () => {
  const { ra, agents } = setup({ allow: true });
  expect(ra.eligibility(agents["cop"] as AgentConfig)).toEqual({
    eligible: false,
    reason: "not-claude",
  });
});

describe("prepareAgent", () => {
  it("installs the guard and writes a 0600 mcp file", async () => {
    const { ra, installGuard, configDir } = setup();
    ra.addServer("a", "rooms-remote", "http://x/mcp", "rtok");
    const r = await ra.prepareAgent("acme", "/p");
    const file = join(configDir, "jarvis-rooms.j-a.mcp.json");
    expect(r.args).toEqual(["--mcp-config", file]);
    expect(installGuard).toHaveBeenCalledWith({
      configDir,
      guardSourceDir: "/src/hooks",
      nodeCommand: ["/usr/bin/node"],
      platform: "linux",
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      mcpServers: {
        "rooms-j-a": {
          type: "http",
          url: "http://127.0.0.1:4321/mcp",
          headers: { Authorization: "Bearer tok-a" },
        },
        "rooms-remote": {
          type: "http",
          url: "http://x/mcp",
          headers: { Authorization: "Bearer rtok" },
        },
      },
    });
    // Windows has no POSIX permission bits.
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    ra.close();
  });

  it("prefixes ELECTRON_RUN_AS_NODE under electron", async () => {
    const { ra, installGuard } = setup({ electron: true });
    await ra.prepareAgent("acme", "/p");
    expect(installGuard.mock.calls[0]?.[0]).toMatchObject({
      nodeCommand: ["ELECTRON_RUN_AS_NODE=1", "/usr/bin/node"],
    });
    ra.close();
  });

  it("writes nothing for an ineligible agent", async () => {
    const { ra, installGuard, rooms, home } = setup();
    expect(await ra.prepareAgent("dflt", "/p")).toEqual({ args: [], reason: "default-config-dir" });
    expect(installGuard).not.toHaveBeenCalled();
    expect(rooms.localMember).not.toHaveBeenCalled();
    expect(() => statSync(join(home, "jarvis-rooms.j-a.mcp.json"))).toThrow();
  });

  it("writes nothing when the project has no key", async () => {
    const { ra, installGuard } = setup({ key: undefined });
    expect((await ra.prepareAgent("acme", "/p")).args).toEqual([]);
    expect(installGuard).not.toHaveBeenCalled();
  });

  it("gives each project its own file with only its own server", async () => {
    const { ra, agents } = setup();
    ra.addServer("a", "rooms-remote", "http://x/mcp", "rtok");
    await ra.prepareAgent("acme", "/p");
    await ra.prepareAgent("acme", "/q");
    const acme = agents["acme"] as AgentConfig;
    const fileA = ra.cachedArgs(acme, "/p")[1] as string;
    const fileB = ra.cachedArgs(acme, "/q")[1] as string;
    expect(fileA).not.toBe(fileB);
    const a = JSON.parse(readFileSync(fileA, "utf8")).mcpServers;
    const b = JSON.parse(readFileSync(fileB, "utf8")).mcpServers;
    expect(Object.keys(a)).toEqual(["rooms-j-a", "rooms-remote"]);
    expect(Object.keys(b)).toEqual(["rooms-j-b"]);
    expect(JSON.stringify(b)).not.toContain("tok-a");
    ra.close();
  });

  describe("I4: no stale room MCP config", () => {
    const fileOf = (configDir: string, k = "a") => join(configDir, `jarvis-rooms.j-${k}.mcp.json`);
    const exists = (f: string) => {
      try {
        statSync(f);
        return true;
      } catch {
        return false;
      }
    };

    it("deletes the file when the agent turns ineligible", async () => {
      const { ra, agents, configDir } = setup();
      await ra.prepareAgent("acme", "/p");
      expect(exists(fileOf(configDir))).toBe(true);
      agents["acme"] = { id: "acme", command: "copilot", vendor: "github", configDir };
      expect((await ra.prepareAgent("acme", "/p")).reason).toBe("not-claude");
      expect(exists(fileOf(configDir))).toBe(false);
      ra.close();
    });

    it("deletes the file when the agent is gone", async () => {
      const { ra, agents, configDir } = setup();
      await ra.prepareAgent("acme", "/p");
      delete agents["acme"];
      expect((await ra.prepareAgent("acme", "/p")).reason).toBe("unknown-agent");
      expect(exists(fileOf(configDir))).toBe(false);
      ra.close();
    });

    it("deletes a file left by an earlier run when the guard is missing on a live agent", async () => {
      const { ra, configDir } = setup({ live: true });
      mkdirSync(configDir, { recursive: true });
      writeFileSync(fileOf(configDir), "{}");
      expect((await ra.prepareAgent("acme", "/p")).reason).toBe("agent-live");
      expect(exists(fileOf(configDir))).toBe(false);
    });

    it("deletes the file when rooms are off", async () => {
      const { ra, rooms, configDir } = setup();
      await ra.prepareAgent("acme", "/p");
      (rooms as { port: () => number | undefined }).port = () => undefined;
      expect((await ra.prepareAgent("acme", "/p")).reason).toBe("rooms-off");
      expect(exists(fileOf(configDir))).toBe(false);
      ra.close();
    });

    it("keeps a file another agent still uses", async () => {
      const { ra, agents, configDir } = setup();
      await ra.prepareAgent("acme", "/p");
      await ra.prepareAgent("anth", "/p");
      delete agents["acme"];
      await ra.prepareAgent("acme", "/p");
      expect(exists(fileOf(configDir))).toBe(true);
      delete agents["anth"];
      await ra.prepareAgent("anth", "/p");
      expect(exists(fileOf(configDir))).toBe(false);
      ra.close();
    });

    it("removeServer rewrites the written file without that server", async () => {
      const { ra, configDir } = setup();
      ra.addServer("a", "rooms-remote", "http://x/mcp", "rtok");
      await ra.prepareAgent("acme", "/p");
      ra.removeServer("a", "rooms-remote");
      await vi.waitFor(() => {
        const servers = JSON.parse(readFileSync(fileOf(configDir), "utf8")).mcpServers;
        expect(Object.keys(servers)).toEqual(["rooms-j-a"]);
      });
      expect(readFileSync(fileOf(configDir), "utf8")).not.toContain("rtok");
      ra.close();
    });

    it("retain deletes the files of removed projects and agents only", async () => {
      const { ra, agents, configDir } = setup();
      await ra.prepareAgent("acme", "/p");
      await ra.prepareAgent("acme", "/q");
      await ra.retain(["/q"]);
      expect(exists(fileOf(configDir))).toBe(false);
      expect(exists(fileOf(configDir, "b"))).toBe(true);
      expect(ra.cachedArgs(agents["acme"] as AgentConfig, "/p")).toEqual([]);
      delete agents["acme"];
      await ra.retain(["/q"]);
      expect(exists(fileOf(configDir, "b"))).toBe(false);
      ra.close();
    });

    it("sweep (after a restart) deletes files of teams and servers no longer served", async () => {
      const { ra, agents, configDir, home } = setup();
      const write = (dir: string, team: string, servers: string[]) => {
        mkdirSync(dir, { recursive: true });
        const mcpServers = Object.fromEntries(servers.map((n) => [n, { url: "u", headers: {} }]));
        writeFileSync(join(dir, `jarvis-rooms.${team}.mcp.json`), JSON.stringify({ mcpServers }));
      };
      // Left by an earlier run.
      write(configDir, "j-a", ["rooms-j-a", "rooms-j-a-alice", "rooms-j-a-bob"]);
      write(configDir, "j-old", ["rooms-j-old"]);
      write(configDir, "j-c", ["rooms-other"]);
      writeFileSync(join(configDir, "jarvis-rooms.j-z.mcp.json"), "not json");
      writeFileSync(join(configDir, "settings.json"), "{}");
      // The default dir: no agent may carry the guard there (not opted in).
      write(home, "j-a", ["rooms-j-a"]);
      ra.addServer("a", "rooms-j-a-alice", "http://x/mcp", "t");
      await ra.sweep(
        Object.values(agents),
        new Map([
          ["j-a", "a"],
          ["j-c", "c"],
          ["j-z", "z"],
        ]),
      );
      const servers = JSON.parse(readFileSync(fileOf(configDir), "utf8")).mcpServers;
      expect(Object.keys(servers)).toEqual(["rooms-j-a", "rooms-j-a-alice"]);
      expect(exists(fileOf(configDir, "old"))).toBe(false);
      expect(exists(fileOf(configDir, "c"))).toBe(false);
      expect(exists(fileOf(configDir, "z"))).toBe(false);
      expect(exists(join(configDir, "settings.json"))).toBe(true);
      expect(exists(fileOf(home))).toBe(false);
      // A file this run wrote is left alone.
      await ra.prepareAgent("acme", "/q");
      await ra.sweep(Object.values(agents), new Map());
      expect(exists(fileOf(configDir, "b"))).toBe(true);
      expect(exists(fileOf(configDir))).toBe(false);
      ra.close();
    });

    it("cachedArgs drops a deleted file", async () => {
      const { ra, agents, configDir } = setup();
      await ra.prepareAgent("acme", "/p");
      const acme = agents["acme"] as AgentConfig;
      expect(ra.cachedArgs(acme, "/p")).toContain("--mcp-config");
      rmSync(fileOf(configDir));
      expect(ra.cachedArgs(acme, "/p")).toEqual([]);
      ra.close();
    });
  });

  it("serializes prepares per configDir", async () => {
    const { ra, installGuard } = setup();
    let active = 0;
    let max = 0;
    installGuard.mockImplementation(async () => {
      max = Math.max(max, ++active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return { changed: true };
    });
    await Promise.all([ra.prepareAgent("acme", "/p"), ra.prepareAgent("acme", "/q")]);
    expect(max).toBe(1);
    ra.close();
  });

  it("ifChanged skips an already prepared agent", async () => {
    const { ra, installGuard } = setup();
    await ra.prepareAgent("acme", "/p");
    await ra.prepareAgent("acme", "/p", { ifChanged: true });
    expect(installGuard).toHaveBeenCalledTimes(1);
    ra.close();
  });

  it("leaves a live agent's hooks alone, and gives it no args without the guard", async () => {
    const live = setup({ live: true });
    expect(await live.ra.prepareAgent("acme", "/p")).toEqual({
      args: [],
      reason: "agent-live",
    });
    expect(live.installGuard).not.toHaveBeenCalled();
    const ok = setup({ live: true, guardOk: true });
    expect((await ok.ra.prepareAgent("acme", "/p")).args).toHaveLength(2);
    expect(ok.installGuard).not.toHaveBeenCalled();
    ok.ra.close();
  });

  it("a session on another config dir does not hold this one (isLive is per resolved dir)", async () => {
    const other = setup({ liveDirs: new Set([join(tmp, "elsewhere")]) });
    expect((await other.ra.prepareAgent("acme", "/p")).args).toHaveLength(2);
    expect(other.installGuard).toHaveBeenCalledTimes(1);
    const held = setup({ liveDirs: new Set([join(tmp, "claude-acme")]) });
    // "anth" shares acme's dir: a session of either holds it.
    expect((await held.ra.prepareAgent("anth", "/p")).reason).toBe("agent-live");
    expect(held.installGuard).not.toHaveBeenCalled();
  });

  it("prepares a deferred install again once the session ends", async () => {
    const dirs = new Set([join(tmp, "claude-acme")]);
    const { ra, installGuard, agents } = setup({ liveDirs: dirs });
    expect((await ra.prepareAgent("acme", "/p")).reason).toBe("agent-live");
    await ra.retryDeferred();
    expect(installGuard).not.toHaveBeenCalled(); // still live
    dirs.clear();
    await ra.retryDeferred();
    expect(installGuard).toHaveBeenCalledTimes(1);
    expect(ra.cachedArgs(agents["acme"] as AgentConfig, "/p")).toContain("--mcp-config");
    await ra.retryDeferred();
    expect(installGuard).toHaveBeenCalledTimes(1); // nothing left to do
    ra.close();
  });

  it("drops cached args when the guard disappears and prepares again", async () => {
    const guard = { ok: true };
    const { ra, installGuard, agents } = setup({ guard });
    await ra.prepareAgent("acme", "/p");
    const acme = agents["acme"] as AgentConfig;
    await ra.revalidate();
    expect(ra.cachedArgs(acme, "/p")).toContain("--mcp-config");
    expect(installGuard).toHaveBeenCalledTimes(1);
    guard.ok = false; // someone removed our hooks
    await ra.revalidate();
    expect(installGuard).toHaveBeenCalledTimes(2); // reinstalled, cache rebuilt
    guard.ok = false;
    const live = setup({ guard, liveDirs: new Set([join(tmp, "claude-acme")]) });
    guard.ok = true;
    await live.ra.prepareAgent("acme", "/p");
    guard.ok = false;
    await live.ra.revalidate();
    // A live agent cannot be reinstalled under: no args until its session ends.
    expect(live.ra.cachedArgs(live.agents["acme"] as AgentConfig, "/p")).toEqual([]);
    ra.close();
    live.ra.close();
  });

  it("cachedArgs returns [] at once when the guard file is removed or settings.json changed, and prepares again", async () => {
    const { ra, agents, installGuard, configDir } = setup({ guardOk: true });
    const acme = agents["acme"] as AgentConfig;
    mkdirSync(join(configDir, "partyline"), { recursive: true });
    writeFileSync(join(configDir, "partyline", "room-guard.mjs"), "x");
    writeFileSync(join(configDir, "settings.json"), "{}");
    await ra.prepareAgent("acme", "/p");
    expect(ra.cachedArgs(acme, "/p")).toContain("--mcp-config");
    rmSync(join(configDir, "partyline", "room-guard.mjs"));
    expect(ra.cachedArgs(acme, "/p")).toEqual([]);
    await vi.waitFor(() => expect(installGuard.mock.calls.length).toBeGreaterThanOrEqual(2));
    await vi.waitFor(() => expect(ra.cachedArgs(acme, "/p")).toContain("--mcp-config"));
    utimesSync(join(configDir, "settings.json"), new Date(), new Date(Date.now() + 5000));
    expect(ra.cachedArgs(acme, "/p")).toEqual([]);
    ra.close();
  });

  it("does nothing after close, and an in-flight prepare starts no watcher", async () => {
    const { ra, installGuard } = setup();
    const inFlight = ra.prepareAgent("acme", "/p");
    ra.close();
    expect((await inFlight).args).toEqual([]);
    expect((await ra.prepareAgent("acme", "/p")).reason).toBe("closed");
    expect(ra.watchApprovals("acme", join(tmp, "x")).close).toBeTypeOf("function");
    expect(installGuard.mock.calls.length).toBeLessThanOrEqual(1);
    expect(() => statSync(join(tmp, "claude-acme", "partyline", "log.jsonl"))).toThrow();
  });

  it("cachedArgs has --mcp-config only after an eligible prepare", async () => {
    const { ra, agents } = setup();
    expect(ra.cachedArgs(agents["acme"] as AgentConfig, "/p")).toEqual([]);
    await ra.prepareAgent("acme", "/p");
    expect(ra.cachedArgs(agents["acme"] as AgentConfig, "/p")).toContain("--mcp-config");
    await ra.prepareAgent("dflt", "/p");
    expect(ra.cachedArgs(agents["dflt"] as AgentConfig, "/p")).toEqual([]);
    ra.close();
  });
});

describe("approval watcher", () => {
  const line = (o: object) => `${JSON.stringify(o)}\n`;
  const approve = { session: "s1", event: "weighed", weight: "approve", action: "rm -rf x" };

  async function make() {
    const dir = join(tmp, "partyline");
    mkdirSync(dir, { recursive: true });
    const logPath = join(dir, "log.jsonl");
    writeFileSync(logPath, line({ ...approve, session: "old" }));
    const notify = vi.fn();
    const w = createApprovalWatcher({ agentId: "acme", logPath, notify });
    await w.scan();
    return { w, logPath, notify };
  }

  it("notifies once per action and session", async () => {
    const { w, logPath, notify } = await make();
    appendFileSync(logPath, line(approve) + line({ ...approve, weight: "free", action: "ls" }));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      "Agent acme needs your approval: rm -rf x",
      "Agent acme needs your approval",
    );
    appendFileSync(logPath, line(approve));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    appendFileSync(logPath, line({ ...approve, session: "s2" }));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(2);
    w.close();
  });

  it("waits for the rest of a partial line", async () => {
    const { w, logPath, notify } = await make();
    const full = line(approve);
    appendFileSync(logPath, full.slice(0, 20));
    await w.scan();
    expect(notify).not.toHaveBeenCalled();
    appendFileSync(logPath, full.slice(20));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    w.close();
  });

  it("restarts from the top after truncation", async () => {
    const { w, logPath, notify } = await make();
    writeFileSync(logPath, "");
    await w.scan();
    appendFileSync(logPath, line({ ...approve, action: "x" }));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    w.close();
  });

  it("ignores garbage lines", async () => {
    const { w, logPath, notify } = await make();
    appendFileSync(logPath, "not json\n");
    await w.scan();
    expect(notify).not.toHaveBeenCalled();
    w.close();
  });

  it("starts at 0 for a log that appears later", async () => {
    const dir = join(tmp, "late");
    mkdirSync(dir, { recursive: true });
    const logPath = join(dir, "log.jsonl");
    const notify = vi.fn();
    const w = createApprovalWatcher({ agentId: "acme", logPath, notify });
    await w.scan();
    writeFileSync(logPath, line(approve));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    w.close();
  });

  it("notifies again after the operator spoke", async () => {
    const { w, logPath, notify } = await make();
    appendFileSync(logPath, line(approve) + line({ session: "s1", event: "operator-spoke" }));
    appendFileSync(logPath, line(approve));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(2);
    w.close();
  });

  it("a room-instructed turn or guard error does not re-arm a seen action (M5)", async () => {
    const { w, logPath, notify } = await make();
    appendFileSync(
      logPath,
      line(approve) +
        line({ session: "s1", event: "instructed", room: "r" }) +
        line({ session: "s1", event: "guard-error", error: "x" }) +
        line({ session: "s1", event: "weighed", weight: "free", action: "ls" }) +
        line(approve),
    );
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    w.close();
  });

  it("reads a log larger than one chunk", async () => {
    const { w, logPath, notify } = await make();
    const filler = Array.from({ length: 1500 }, (_, i) =>
      line({ session: "f", event: "weighed", weight: "free", action: `ls ${i} ${"x".repeat(60)}` }),
    ).join("");
    appendFileSync(logPath, filler + line(approve));
    await w.scan();
    expect(notify).toHaveBeenCalledTimes(1);
    w.close();
  });

  it("sanitizes the action in the desktop text", async () => {
    const { w, logPath, notify } = await make();
    appendFileSync(
      logPath,
      line({ ...approve, action: `a\u001b[31m\u202e  b\n${"z".repeat(300)}` }),
    );
    await w.scan();
    const [desktop, push] = notify.mock.calls[0] as [string, string];
    expect(desktop).toBe(safeActionText(desktop, 500));
    expect(desktop).not.toContain("\u202e");
    expect(desktop.length).toBeLessThanOrEqual("Agent acme needs your approval: ".length + 120);
    expect(desktop.endsWith("…")).toBe(true);
    expect(push).toBe("Agent acme needs your approval");
    w.close();
  });
});

describe("markRoomCallers", () => {
  it("marks every live guarded session of the host's project on any tool call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mark-"));
    const rooms = [
      { hostLogin: "Alice", projectKey: "k1", token: "t1", role: "agent" },
      { hostLogin: "alice", projectKey: "k1", token: "u1", role: "user" },
      { hostLogin: "alice", projectKey: "k2", token: "t2", role: "agent" },
      { hostLogin: "bob", projectKey: "k3", token: "t3", role: "agent" },
    ];
    const sessions = [
      { id: "s1", projectPath: "/p1", state: "running" },
      { id: "s2", projectPath: "/p2", state: "running" },
      { id: "s3", projectPath: "/p3", state: "running" },
      { id: "s4", projectPath: "/p1", state: "done" },
      { id: "s5", projectPath: "/p1", state: "running" },
    ];
    const keyOf: Record<string, string> = { "/p1": "k1", "/p2": "k2", "/p3": "k3" };
    const run = (token: string | undefined) =>
      markRoomCallers({
        hostLogin: "ALICE",
        token,
        rooms,
        sessions,
        guardDir: (id) => (id === "s5" ? undefined : dir),
        projectKey: async (p) => keyOf[p],
      });
    expect(await run("t1")).toEqual(["s1"]);
    expect(guardMarked(dir, "s1")).toBe(true);
    expect(guardMarked(dir, "s2")).toBe(false);
    // A token Jarvis does not know: all of that host's projects.
    expect(await run("nope")).toEqual(["s1", "s2"]);
    expect(guardMarked(dir, "s3")).toBe(false);
  });
});

describe("safeActionText", () => {
  it("strips controls and bidi, collapses whitespace", () => {
    expect(safeActionText("a\u0007\u200f\u2067  b\t\nc")).toBe("a b c");
  });
});
