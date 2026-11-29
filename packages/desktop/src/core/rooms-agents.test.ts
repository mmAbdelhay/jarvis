import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import type { InstallGuardOptions } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApprovalWatcher, createRoomsAgents, MCP_CONFIG_FILE } from "./rooms-agents.js";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "rooms-agents-"));
});
afterEach(() => vi.restoreAllMocks());

function setup(opts: { allow?: boolean; key?: string | undefined; electron?: boolean } = {}) {
  const home = join(tmp, "home-claude");
  const configDir = join(tmp, "claude-acme");
  const agents: Record<string, AgentConfig> = {
    acme: { id: "acme", command: "claude", configDir },
    plain: { id: "plain", command: "claude" },
    dflt: { id: "dflt", command: "claude", configDir: home },
  };
  const installGuard = vi.fn(async (_o: InstallGuardOptions) => ({ changed: true }));
  const notify = vi.fn();
  const rooms = {
    ensureTeam: vi.fn(async () => "j-abc"),
    localMember: vi.fn(async () => "tok"),
    port: () => 4321,
  };
  const ra = createRoomsAgents({
    rooms,
    agent: (id) => agents[id],
    projectKey: async () => ("key" in opts ? opts.key : "github.com/o/r"),
    guardSourceDir: () => "/src/hooks",
    platform: "linux",
    allowDefaultDir: () => opts.allow === true,
    notify,
    defaultConfigDir: home,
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
  ])("%s", (_n, id, allow, eligible) => {
    const { ra, agents } = setup({ allow });
    const v = ra.eligibility(agents[id] as AgentConfig);
    expect(v.eligible).toBe(eligible);
    if (!v.eligible) expect(v.reason).toBe("default-config-dir");
  });
});

describe("prepareAgent", () => {
  it("installs the guard and writes a 0600 mcp file", async () => {
    const { ra, installGuard, configDir } = setup();
    ra.addServer("rooms-remote", "http://x/mcp", "rtok");
    const r = await ra.prepareAgent("acme", "/p");
    const file = join(configDir, MCP_CONFIG_FILE);
    expect(r.args).toEqual(["--mcp-config", file]);
    expect(installGuard).toHaveBeenCalledWith({
      configDir,
      guardSourceDir: "/src/hooks",
      nodeCommand: ["/usr/bin/node"],
      platform: "linux",
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      mcpServers: {
        "rooms-j-abc": {
          type: "http",
          url: "http://127.0.0.1:4321/mcp",
          headers: { Authorization: "Bearer tok" },
        },
        "rooms-remote": {
          type: "http",
          url: "http://x/mcp",
          headers: { Authorization: "Bearer rtok" },
        },
      },
    });
    expect(statSync(file).mode & 0o777).toBe(0o600);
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
    expect(() => statSync(join(home, MCP_CONFIG_FILE))).toThrow();
  });

  it("writes nothing when the project has no key", async () => {
    const { ra, installGuard } = setup({ key: undefined });
    expect((await ra.prepareAgent("acme", "/p")).args).toEqual([]);
    expect(installGuard).not.toHaveBeenCalled();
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
    expect(notify).toHaveBeenCalledWith("Agent acme needs your approval: rm -rf x");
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
});
