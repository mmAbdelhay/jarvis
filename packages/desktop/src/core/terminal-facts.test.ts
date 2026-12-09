import { describe, expect, it } from "vitest";
import type { ExternalAgentProcess } from "@jarvis/platform";
import { createTerminalFacts, type TerminalFactsDeps } from "./terminal-facts.js";

function claude(
  pid: number,
  pane: string,
  extra: Partial<ExternalAgentProcess> = {},
): ExternalAgentProcess {
  return {
    pid,
    agentId: "claude",
    command: "claude",
    cwd: "/work",
    startedAt: 1,
    terminalPaneKey: pane,
    foreground: true,
    ...extra,
  };
}

function setup(over: Partial<TerminalFactsDeps> = {}) {
  let time = 100_000;
  const state = {
    processes: [] as ExternalAgentProcess[],
    alive: new Set<number>(),
    pidFiles: new Map<number, string>(),
    scanFails: false,
    sessionOf: new Map<number, string>(),
  };
  const deps: TerminalFactsDeps = {
    now: () => time,
    isAlive: (pid) => state.alive.has(pid),
    readPidFile: (_dir, pid) => state.pidFiles.get(pid),
    shellPids: () => new Map([[10, "t1"]]),
    shellCwds: async () => new Map([[10, "/shell"]]),
    scanAgents: async () => {
      if (state.scanFails) throw new Error("scan");
      return state.processes;
    },
    lookup: async (found) => {
      const sessionId = state.sessionOf.get(found.pid);
      return sessionId === undefined
        ? undefined
        : { sessionId, transcriptPath: `/t/${sessionId}.jsonl`, cwd: found.cwd, configDir: "/cfg" };
    },
    processCwd: () => undefined,
    terminalIds: () => ["t1"],
    startDir: () => "/start",
    throttleMs: 0,
    seedGraceMs: 60_000,
    ...over,
  };
  const facts = createTerminalFacts(deps);
  const run = (pid: number, sessionId: string) => {
    state.alive.add(pid);
    state.sessionOf.set(pid, sessionId);
    state.pidFiles.set(pid, JSON.stringify({ pid, sessionId }));
  };
  return { facts, state, run, tick: (ms: number) => (time += ms) };
}

describe("terminal facts", () => {
  it("reports the shell cwd, else the start dir", async () => {
    const t = setup({ shellCwds: async () => new Map() });
    expect(t.facts.info("t1").cwd).toBe("/start");
    const u = setup();
    await u.facts.refresh();
    expect(u.facts.info("t1").cwd).toBe("/shell");
  });

  it("records the session with Claude's own cwd", async () => {
    const t = setup();
    t.run(50, "s1");
    t.state.processes = [claude(50, "t1", { cwd: "/claude-dir" })];
    await t.facts.refresh();
    expect(t.facts.info("t1").session).toMatchObject({
      sessionId: "s1",
      agentId: "claude",
      cwd: "/claude-dir",
    });
  });

  it("stores no cwd for the session when it cannot be determined", async () => {
    const t = setup();
    t.run(50, "s1");
    t.state.processes = [claude(50, "t1", { cwd: null })];
    await t.facts.refresh();
    expect(t.facts.info("t1").session?.cwd).toBeUndefined();
  });

  it("uses the process cwd fallback (/proc) when lsof gave none", async () => {
    const t = setup({ processCwd: () => "/proc-dir" });
    t.run(50, "s1");
    t.state.processes = [claude(50, "t1", { cwd: null })];
    await t.facts.refresh();
    expect(t.facts.info("t1").session?.cwd).toBe("/proc-dir");
  });

  it("drops the session at write time when the process has exited, without a scan", async () => {
    const t = setup();
    t.run(50, "s1");
    t.state.processes = [claude(50, "t1")];
    await t.facts.refresh();
    t.state.alive.delete(50);
    expect(t.facts.info("t1").session).toBeUndefined();
  });

  it("drops the session when the pid file now names another session", async () => {
    const t = setup();
    t.run(50, "s1");
    t.state.processes = [claude(50, "t1")];
    await t.facts.refresh();
    t.state.pidFiles.set(50, JSON.stringify({ pid: 50, sessionId: "s2" }));
    expect(t.facts.info("t1").session).toBeUndefined();
  });

  it("stores none when two Claude processes share the pane", async () => {
    const t = setup();
    t.run(50, "s1");
    t.run(51, "s2");
    t.state.processes = [claude(50, "t1"), claude(51, "t1")];
    await t.facts.refresh();
    expect(t.facts.info("t1").session).toBeUndefined();
  });

  it("keeps a known session across a failed scan", async () => {
    const t = setup();
    t.run(50, "s1");
    t.state.processes = [claude(50, "t1")];
    await t.facts.refresh();
    t.state.scanFails = true;
    await t.facts.refresh();
    expect(t.facts.info("t1").session?.sessionId).toBe("s1");
  });

  it("keeps a seeded session until its new process is seen, or the grace passes", async () => {
    const t = setup();
    t.facts.seed("t1", { sessionId: "old", agentId: "claude", cwd: "/work" });
    await t.facts.refresh();
    expect(t.facts.info("t1").session?.sessionId).toBe("old");
    t.tick(61_000);
    await t.facts.refresh();
    expect(t.facts.info("t1").session).toBeUndefined();
  });

  it("replaces a seeded session once a scan sees the pane's Claude", async () => {
    const t = setup();
    t.facts.seed("t1", { sessionId: "old", agentId: "claude", cwd: "/work" });
    t.run(60, "new");
    t.state.processes = [claude(60, "t1")];
    await t.facts.refresh();
    expect(t.facts.info("t1").session?.sessionId).toBe("new");
  });
});
