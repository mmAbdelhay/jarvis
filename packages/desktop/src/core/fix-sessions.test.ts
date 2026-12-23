import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConfig, Session } from "@jarvis/core";
import { type CollabStore, createSqliteCollabStore, type FixRoomRow } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFixSessions,
  fixBrief,
  type FixSessions,
  pushlessEnv,
  STILL_RUNNING,
} from "./fix-sessions.js";
import { createRoomsMember, type RoomsMember } from "./rooms-member.js";

const HOST_TEAM = "j-hostteam0001";
const MEMBER_TEAM = "j-memberteam01";
const PATH = "/work/api";
const AGENT: AgentConfig = { id: "claude-work", command: "claude", vendor: "anthropic" };
const COPILOT: AgentConfig = { id: "copilot", command: "copilot", vendor: "github" };
const AGENT_TOKEN = "a".repeat(64);
const USER_TOKEN = "b".repeat(64);
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const SHA = "a".repeat(40);
const UUID_X = "33333333-3333-4333-8333-333333333333";

const room = (over: Partial<FixRoomRow>): FixRoomRow => ({
  team: HOST_TEAM,
  projectKey: "github.com/acme/api",
  conv: (over.team ?? HOST_TEAM).padEnd(22, "c"),
  root: (over.team ?? HOST_TEAM).padEnd(22, "r"),
  repo: "acme/api",
  number: 7,
  roomId: "ab".repeat(16),
  hostLogin: "me",
  hosted: true,
  author: "me",
  state: "open",
  members: "[]",
  tasks: "[]",
  confirmed: 0,
  total: 0,
  lastSeq: 0,
  createdAt: 1,
  ...over,
});

const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  project: "api",
  projectPath: PATH,
  agentId: AGENT.id,
  state: "waiting",
  summary: "",
  startedAt: 1,
  lastActivityAt: 1,
  ...over,
});

type Started = {
  id: string;
  resume: boolean;
  args: string[];
  env: Record<string, string | undefined>;
};

function harness(base: string) {
  const store: CollabStore = createSqliteCollabStore(":memory:");
  store.putFixRoom(room({}));
  const base0 = room({});
  store.putConversation({
    id: base0.conv,
    kind: "direct",
    members: ["me", "gaber"],
    creator: "me",
    createdAt: 1,
    readSeq: 0,
  });
  store.putPrThread({
    conv: base0.conv,
    root: base0.root,
    repo: "acme/api",
    number: 7,
    title: "",
    mode: "tracking",
    offeredBy: "",
    gh: JSON.stringify({ headRefName: "fix/sync", headRefOid: SHA }),
    ghState: "ok",
    checkedAt: 0,
    status: "waiting-review",
    turn: "none",
    round: 1,
    author: "",
    manual: "",
    events: "[]",
  });
  const checkouts: [string, string, string][] = [];
  const setGh = (gh: string): void => {
    const row = store.prThread(base0.conv, base0.root);
    if (row !== undefined) store.putPrThread({ ...row, gh });
  };
  let checkoutError: string | undefined;
  const sessions = new Map<string, Session>();
  const listeners = new Set<(s: Session[]) => void>();
  const exits = new Map<string, () => void>();
  const exitPromises = new Map<string, Promise<void>>();
  const started: Started[] = [];
  const killed: string[] = [];
  const sent: [string, string][] = [];
  const order: string[] = [];
  let holdExit = false;
  let startFails: string | undefined;
  const activated: string[] = [];
  const dropped: string[] = [];
  let activateFails = false;
  let checkIn: (id: string) => void = () => undefined;
  const external: Session[] = [];
  let alive = true;
  const ref: { fs?: FixSessions } = {};

  const emit = (): void => {
    for (const l of [...listeners]) l([...sessions.values()]);
  };
  const manager = {
    start(input: { session?: { id: string; resume: boolean } }) {
      const id = input.session?.id ?? "minted";
      const prev = sessions.get(id);
      if (prev !== undefined && prev.state !== "dead" && prev.state !== "done") {
        throw new Error("session-live");
      }
      if (startFails !== undefined) throw new Error(startFails);
      started.push({
        id,
        resume: input.session?.resume === true,
        args: ref.fs?.argsFor(id) ?? [],
        env: ref.fs?.envFor(id) ?? {},
      });
      const s = session(id, { state: "starting" });
      sessions.set(id, s);
      exitPromises.set(
        id,
        new Promise<void>((resolve) => {
          exits.set(id, resolve);
        }),
      );
      emit();
      return s;
    },
    kill(id: string) {
      killed.push(id);
      const s = sessions.get(id);
      if (s === undefined) throw new Error("No session");
      sessions.set(id, { ...s, state: "dead" });
      emit();
      if (!holdExit) queueMicrotask(() => exits.get(id)?.());
    },
    exited: (id: string) => exitPromises.get(id) ?? Promise.resolve(),
    sendWhenReady(id: string, text: string) {
      sent.push([id, text]);
    },
    get: (id: string) => sessions.get(id),
    onChange(l: (s: Session[]) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  const setState = (id: string, state: Session["state"]): void => {
    const s = sessions.get(id);
    if (s !== undefined) sessions.set(id, { ...s, state });
    emit();
  };

  const rooms = {
    port: () => 4321,
    async fixSessionMember(_team: string, id: string) {
      const hash = id.replace(/-/g, "").slice(0, 8);
      return { name: `host.fx-${hash}`, token: `t${"0".repeat(63)}`.slice(0, 64) };
    },
    async activateFixSession(_team: string, id: string) {
      if (activateFails) throw new Error("no room");
      activated.push(id);
    },
    async dropFixSession(_team: string, id: string) {
      if (dropFails) throw new Error("server down");
      dropped.push(id);
      store.deleteFixSession(id);
    },
  };
  const guard = {
    async prepare(i: { dir: string; secret: string }) {
      await mkdir(i.dir, { recursive: true });
      await writeFile(join(i.dir, "settings.json"), "{}");
      await writeFile(join(i.dir, "secret"), i.secret);
      return ["--settings", join(i.dir, "settings.json")];
    },
    onCheckIn(l: (id: string) => void) {
      checkIn = l;
      return () => undefined;
    },
    retire(id: string) {
      order.push(`retire:${store.fixSessions().some((r) => r.sessionId === id)}`);
    },
  };
  let proxyFails = false;
  let dropFails = false;
  const bearerSink: { fn: (b: string) => void } = { fn: () => undefined };
  let gitConfig = "";
  let ids = 0;
  const fs = createFixSessions({
    store,
    rooms,
    member: {
      ensureProxy: async () => {
        if (proxyFails) throw new Error("proxy down");
        return { url: "http://127.0.0.1:5555/mcp", port: 5555 };
      },
      dropBearer: (b: string) => bearerSink.fn(b),
    },
    gitGlobalConfig: async () => gitConfig,
    guard,
    manager,
    rows: () => [...sessions.values(), ...external],
    agents: () => [AGENT, COPILOT],
    project: async () => ({ name: "api", path: PATH }),
    checkout: async (path, branch, sha) => {
      checkouts.push([path, branch, sha]);
      return checkoutError === undefined ? { path: `/wt/${branch}` } : { error: checkoutError };
    },
    self: () => "me",
    dir: base,
    platform: "darwin",
    now: () => 1000,
    isAlive: () => alive,
    newId: () => `${UUID_X.slice(0, -2)}${String(++ids).padStart(2, "0")}`,
    exitWaitMs: 50,
  });
  ref.fs = fs;
  const results: { team: string; sessionId: string; error?: string }[] = [];
  fs.onResult((r) => results.push(r));
  return {
    store,
    checkouts,
    setGh,
    setCheckoutError: (e: string | undefined) => {
      checkoutError = e;
    },
    fs,
    sessions,
    external,
    started,
    killed,
    sent,
    order,
    activated,
    dropped,
    results,
    manager,
    setState,
    checkIn: (id: string) => checkIn(id),
    add: (s: Session) => {
      sessions.set(s.id, s);
      exitPromises.set(
        s.id,
        new Promise<void>((resolve) => {
          exits.set(s.id, resolve);
        }),
      );
    },
    setHoldExit: (v: boolean) => {
      holdExit = v;
    },
    setStartFails: (v: string | undefined) => {
      startFails = v;
    },
    setActivateFails: (v: boolean) => {
      activateFails = v;
    },
    setAlive: (v: boolean) => {
      alive = v;
    },
    setDropFails: (v: boolean) => {
      dropFails = v;
    },
    bearerSink,
    setGitConfig: (v: string) => {
      gitConfig = v;
    },
    setProxyFails: (v: boolean) => {
      proxyFails = v;
    },
    exit: (id: string) => {
      exits.get(id)?.();
    },
    end: (id: string, state: "done" | "dead" = "done") => setState(id, state),
    rowOf: (id: string) => store.fixSessions().find((r) => r.sessionId === id),
    joinMember: () => {
      store.putFixRoom(
        room({ team: MEMBER_TEAM, hosted: false, hostLogin: "gaber", state: "joined" }),
      );
      store.putFixRoomJoin({
        team: MEMBER_TEAM,
        hostLogin: "gaber",
        agentToken: AGENT_TOKEN,
        userToken: USER_TOKEN,
        joinedAt: 1,
      });
    },
  };
}

describe("fix sessions", () => {
  let base: string;
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "fixsess-"));
    h = harness(base);
  });
  afterEach(() => {
    h.fs.close();
    rmSync(base, { recursive: true, force: true });
    vi.useRealTimers();
  });

  it("only the chosen session gets args", async () => {
    h.add(session(UUID_A));
    h.add(session(UUID_B));
    const r = await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(r).toEqual({ sessionId: UUID_A, phase: "started" });
    expect(h.fs.argsFor(UUID_A)).toHaveLength(4);
    expect(h.fs.argsFor(UUID_A)[0]).toBe("--settings");
    expect(h.fs.argsFor(UUID_A)[2]).toBe("--mcp-config");
    expect(h.fs.argsFor(UUID_B)).toEqual([]);
    expect(h.fs.argsFor(undefined)).toEqual([]);
    // a session started later (no row) gets nothing, and so does a resumed other one
    expect(h.fs.argsFor("44444444-4444-4444-8444-444444444444")).toEqual([]);
    expect(h.fs.envFor(UUID_B)).toEqual({});
  });

  it("worktreeOf is the registered path of a live session only", async () => {
    h.add(session(UUID_A));
    expect(h.fs.worktreeOf(UUID_A)).toBeUndefined();
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(h.fs.worktreeOf(UUID_A)).toBe(PATH);
    expect(h.fs.worktreeOf(UUID_B)).toBeUndefined();
    await h.fs.disconnect(UUID_A);
    expect(h.fs.worktreeOf(UUID_A)).toBeUndefined();
  });

  it("restart of an idle Jarvis session resumes the same id, with the room args at spawn", async () => {
    h.add(session(UUID_A));
    const r = await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(r).toEqual({ sessionId: UUID_A, phase: "started" });
    expect(h.killed).toEqual([UUID_A]);
    expect(h.started).toHaveLength(1);
    expect(h.started[0]).toMatchObject({ id: UUID_A, resume: true });
    expect(h.started[0]?.args).toHaveLength(4);
    // the killed process's exit did not revoke the new row (F4)
    expect(h.rowOf(UUID_A)?.state).toBe("pending-guard");
    expect(h.sent[0]?.[1]).toBe(
      'You are now connected to fix room "Fix · acme/api#7". Read the findings in room "Fix · acme/api#7". Claim one at a time, fix it, run the tests, commit locally, then mark it done and request a push. Never push yourself: Jarvis pushes after the author approves.',
    );
  });

  it("the resumed notice is Arabic when the language is Arabic", async () => {
    const fs = createFixSessions({
      store: h.store,
      rooms: {
        port: () => 1,
        fixSessionMember: async () => ({ name: "host.fx-aaaaaaaa", token: "t" }),
        activateFixSession: async () => undefined,
        dropFixSession: async () => undefined,
      },
      member: { ensureProxy: async () => ({ url: "u", port: 1 }), dropBearer: () => undefined },
      guard: { prepare: async () => [], onCheckIn: () => () => undefined, retire: () => undefined },
      manager: h.manager,
      rows: () => [],
      agents: () => [AGENT],
      project: async () => ({ name: "api", path: PATH }),
      checkout: async (_path, branch, _sha) => ({ path: `/wt/${branch}` }),
      self: () => "me",
      dir: base,
      platform: "darwin",
      now: () => 1,
      lang: () => "ar",
    });
    h.add(session(UUID_A, { state: "done" }));
    await fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(h.sent[0]?.[1]).toMatch(/^تم ربطك الآن بغرفة الإصلاح "Fix · acme\/api#7"\. /);
    fs.close();
  });

  it("busy session restarts when it next goes waiting, not before", async () => {
    h.add(session(UUID_A, { state: "running" }));
    const r = await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(r).toEqual({ sessionId: UUID_A, phase: "waiting-idle" });
    expect(h.killed).toEqual([]);
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    h.setState(UUID_A, "running");
    expect(h.killed).toEqual([]);
    h.setState(UUID_A, "waiting");
    await vi.waitFor(() => expect(h.started).toHaveLength(1));
    expect(h.killed).toEqual([UUID_A]);
    expect(h.started[0]).toMatchObject({ id: UUID_A, resume: true });
    expect(h.started[0]?.args).toHaveLength(4);
    expect(h.results).toEqual([{ team: HOST_TEAM, sessionId: UUID_A }]);
  });

  it("a busy session that ends while waiting is never restarted", async () => {
    h.add(session(UUID_A, { state: "starting" }));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    h.end(UUID_A, "dead");
    expect(h.killed).toEqual([]);
    expect(h.started).toEqual([]);
    expect(h.results[0]?.error).toMatch(/ended/);
  });

  it("disconnect while waiting cancels the restart", async () => {
    h.add(session(UUID_A, { state: "running" }));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    await h.fs.disconnect(UUID_A);
    h.setState(UUID_A, "waiting");
    await Promise.resolve();
    expect(h.killed).toEqual([]);
  });

  describe("external sessions", () => {
    const ext = (over: Partial<Session> = {}): Session =>
      session("ext-1", {
        origin: "external",
        state: "running",
        pid: 4242,
        transcriptPath: `/home/u/.claude/projects/x/${UUID_B}.jsonl`,
        transcriptBy: "pid",
        ...over,
      });

    it("without a pid transcript is refused with unknown-transcript", async () => {
      h.external.push(ext({ transcriptBy: "dir" }));
      expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: "ext-1" })).toEqual({
        error: "unknown-transcript",
      });
      h.external.length = 0;
      for (const bad of [
        { transcriptPath: undefined },
        { transcriptPath: "/x/not-a-uuid.jsonl" },
        { pid: undefined },
        { agentId: "" },
        { projectPath: "" },
      ]) {
        h.external.push({ ...ext(), ...bad } as Session);
        expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: "ext-1" })).toEqual({
          error: "unknown-transcript",
        });
        h.external.length = 0;
      }
      expect(h.started).toEqual([]);
    });

    it("a non-Claude external agent is not-claude", async () => {
      h.external.push(ext({ agentId: COPILOT.id }));
      expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: "ext-1" })).toEqual({
        error: "not-claude",
      });
    });

    it("waits for the process to exit, then resumes its transcript id as Jarvis-owned", async () => {
      vi.useFakeTimers();
      h.external.push(ext());
      const r = await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: "ext-1" });
      expect(r).toEqual({ sessionId: UUID_B, phase: "waiting-exit" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.started).toEqual([]);
      h.setAlive(false);
      await vi.advanceTimersByTimeAsync(2000);
      await vi.waitFor(() => expect(h.started).toHaveLength(1));
      expect(h.started[0]).toMatchObject({ id: UUID_B, resume: true });
      expect(h.started[0]?.args).toHaveLength(4);
      expect(h.killed).toEqual([]);
    });

    it("external wait gives up after 15 min with an error", async () => {
      vi.useFakeTimers();
      h.external.push(ext());
      await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: "ext-1" });
      await vi.advanceTimersByTimeAsync(15 * 60_000 + 4000);
      expect(h.results).toEqual([{ team: HOST_TEAM, sessionId: UUID_B, error: STILL_RUNNING }]);
      expect(h.started).toEqual([]);
      // and it stays given up
      h.setAlive(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.started).toEqual([]);
    });
  });

  it("token is inactive until the guard checks in (host)", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(h.activated).toEqual([]);
    expect(h.rowOf(UUID_A)?.state).toBe("pending-guard");
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    expect(h.activated).toEqual([UUID_A]);
  });

  it("token is inactive until the guard checks in (member): sessionBearer refuses, then swaps", async () => {
    h.joinMember();
    h.add(session(UUID_A));
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_A });
    const row = h.rowOf(UUID_A);
    expect(row?.side).toBe("member");
    const bearer = row?.bearer ?? "";
    expect(bearer).not.toBe(AGENT_TOKEN);
    expect(h.fs.sessionBearer("gaber", bearer)).toEqual({ refuse: true });
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    expect(h.fs.sessionBearer("gaber", bearer)).toEqual({ token: AGENT_TOKEN });
    // not for another host, and not for strangers
    expect(h.fs.sessionBearer("someone", bearer)).toEqual({ refuse: true });
    expect(h.fs.sessionBearer("gaber", "unknown")).toBeUndefined();
    expect(h.fs.sessionBearer("gaber", undefined)).toBeUndefined();
    // the real tokens sent directly are refused
    expect(h.fs.sessionBearer("gaber", AGENT_TOKEN)).toEqual({ refuse: true });
    expect(h.fs.sessionBearer("gaber", USER_TOKEN)).toEqual({ refuse: true });
    // mcp.json holds the proxy URL and the per-session bearer, never the real token
    const mcp = readFileSync(join(base, UUID_A, "mcp.json"), "utf8");
    expect(mcp).toContain("http://127.0.0.1:5555/mcp");
    expect(mcp).toContain(`fixroom-${MEMBER_TEAM}`);
    expect(mcp).toContain(bearer);
    expect(mcp).not.toContain(AGENT_TOKEN);
    expect(mcp).not.toContain(USER_TOKEN);
  });

  it("a failed host activation takes the session's access back", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    h.setActivateFails(true);
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)).toBeUndefined());
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
  });

  it("host mcp.json: local partyline URL and the per-session member token", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    const mcp = JSON.parse(readFileSync(join(base, UUID_A, "mcp.json"), "utf8")) as {
      mcpServers: Record<string, { url: string; headers: Record<string, string> }>;
    };
    expect(Object.keys(mcp.mcpServers)).toEqual([`fixroom-${HOST_TEAM}`]);
    expect(mcp.mcpServers[`fixroom-${HOST_TEAM}`]?.url).toBe("http://127.0.0.1:4321/mcp");
    expect(mcp.mcpServers[`fixroom-${HOST_TEAM}`]?.headers.Authorization).toBe(
      `Bearer ${h.rowOf(UUID_A)?.bearer}`,
    );
    expect(readdirSync(join(base, UUID_A)).sort()).toEqual([
      "gh",
      "gitconfig",
      "mcp.json",
      "secret",
      "settings.json",
    ]);
  });

  it("new session: mints a UUID, starts fresh with the room args, sends the brief", async () => {
    const r = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "fix/sync",
      brief: "do the thing",
    });
    expect("sessionId" in r && r.phase).toBe("started");
    const id = "sessionId" in r ? r.sessionId : "";
    expect(h.started[0]).toMatchObject({ id, resume: false });
    expect(h.started[0]?.args).toHaveLength(4);
    expect(h.sent).toEqual([[id, "do the thing"]]);
    expect(h.killed).toEqual([]);
    expect(
      await h.fs.connect(HOST_TEAM, { kind: "new", agentId: COPILOT.id, worktree: "", brief: "x" }),
    ).toEqual({
      error: "not-claude",
    });
  });

  it("new session: checks out the chosen branch and starts in the returned path", async () => {
    const r = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "",
      brief: "b",
    });
    expect("sessionId" in r).toBe(true);
    expect(h.checkouts).toEqual([[PATH, "fix/sync", SHA]]);
    expect((await h.fs.options(HOST_TEAM)).defaultWorktree).toBe("fix/sync");
    expect(h.started[0]).toBeDefined();
  });

  it("new session: refuses a branch other than the PR head", async () => {
    const r = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "other",
      brief: "b",
    });
    expect(r).toEqual({ error: "pr-head-mismatch" });
    expect(h.checkouts).toEqual([]);
  });

  it("prefills a branch-ish worktree name when the PR's head is not known yet", async () => {
    h.setGh("");
    expect((await h.fs.options(HOST_TEAM)).defaultWorktree).toBe("fix-api-7");
  });

  it("new session: refuses a fork PR and an unknown head", async () => {
    const target = { kind: "new", agentId: AGENT.id, worktree: "", brief: "b" } as const;
    h.setGh(JSON.stringify({ headRefName: "fix/sync", headRefOid: SHA, isCrossRepository: true }));
    expect(await h.fs.connect(HOST_TEAM, target)).toEqual({ error: "fork-pr" });
    h.setGh(JSON.stringify({ headRefName: "fix/sync" }));
    expect(await h.fs.connect(HOST_TEAM, target)).toEqual({ error: "pr-head-unknown" });
    h.setGh("");
    expect(await h.fs.connect(HOST_TEAM, target)).toEqual({ error: "pr-head-unknown" });
    expect(h.checkouts).toEqual([]);
    expect(h.started).toEqual([]);
  });

  it.each([
    "pr-head-mismatch",
    "branch-diverged",
    "worktree-dirty",
    "fetch-failed",
    "invalid-branch",
  ])("new session: surfaces the %s checkout error", async (code) => {
    h.setCheckoutError(code);
    const r = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "",
      brief: "b",
    });
    expect(r).toEqual({ error: code });
    expect(h.started).toEqual([]);
  });

  it("new session: another checkout failure is start-failed and starts nothing", async () => {
    h.setCheckoutError("not there");
    const r = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "",
      brief: "b",
    });
    expect(r).toEqual({ error: "start-failed" });
    expect(h.started).toEqual([]);
  });

  it("fixBrief author never says push is allowed", () => {
    expect(fixBrief("author", "T", "en")).toContain("Never push");
    expect(fixBrief("author", "T", "en")).toContain("Jarvis pushes after the author approves");
    expect(fixBrief("reviewer", "T", "en")).toContain("file:line");
    expect(fixBrief("author", "T", "ar")).toContain("T");
    expect(fixBrief("reviewer", "T", "ar")).not.toBe(fixBrief("reviewer", "T", "en"));
  });

  it("options picks the author brief for the PR author, the reviewer brief otherwise", async () => {
    expect((await h.fs.options(HOST_TEAM)).brief).toContain("Never push");
    h.store.putFixRoom(room({ author: "gaber" }));
    expect((await h.fs.options(HOST_TEAM)).brief).toContain("file:line");
  });

  it("fix-room sessions spawn with a push-less git/gh environment, others do not", async () => {
    h.add(session(UUID_B));
    const r = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "",
      brief: "b",
    });
    const id = "sessionId" in r ? r.sessionId : "";
    const env = h.started[0]?.env ?? {};
    expect(env).toMatchObject({
      GIT_ASKPASS: "false",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "http.extraHeader",
      GIT_CONFIG_VALUE_1: "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(base, id, "gitconfig"),
      GIT_SSH_COMMAND:
        "ssh -F /dev/null -o IdentityAgent=none -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o BatchMode=yes",
      GH_CONFIG_DIR: join(base, id, "gh"),
    });
    for (const k of ["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN"]) {
      expect(Object.hasOwn(env, k)).toBe(true);
      expect(env[k]).toBeUndefined();
    }
    expect(existsSync(join(base, id, "gh"))).toBe(true);
    expect(h.fs.envFor(UUID_B)).toEqual({});
    expect(pushlessEnv("/x", "/y").GH_CONFIG_DIR).toBe("/x");
  });

  it("disconnect: retires before the row goes, drops the member, keeps settings+secret, tells the session", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    h.sent.length = 0;
    await h.fs.disconnect(UUID_A);
    expect(h.order).toEqual(["retire:true"]);
    expect(h.dropped).toEqual([UUID_A]);
    expect(h.rowOf(UUID_A)).toBeUndefined();
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    expect(existsSync(join(base, UUID_A, "mcp.json"))).toBe(false);
    expect(existsSync(join(base, UUID_A, "settings.json"))).toBe(true);
    expect(existsSync(join(base, UUID_A, "secret"))).toBe(true);
    expect(h.sent).toEqual([[UUID_A, "Disconnected from the fix room."]]);
    // the process then exits: the leftover dir goes too
    h.end(UUID_A, "dead");
    await vi.waitFor(() => expect(existsSync(join(base, UUID_A))).toBe(false));
    // disconnecting twice is harmless
    await h.fs.disconnect(UUID_A);
  });

  it("disconnectAll takes every session of the room, and only that room", async () => {
    h.joinMember();
    h.add(session(UUID_A));
    h.add(session(UUID_B));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_B });
    await h.fs.disconnectAll(MEMBER_TEAM);
    expect(h.rowOf(UUID_B)).toBeUndefined();
    expect(h.rowOf(UUID_A)).toBeDefined();
  });

  it("session exit revokes its token and deletes its dir", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    expect(existsSync(join(base, UUID_A))).toBe(true);
    h.end(UUID_A, "dead");
    await vi.waitFor(() => expect(h.rowOf(UUID_A)).toBeUndefined());
    expect(h.dropped).toEqual([UUID_A]);
    expect(existsSync(join(base, UUID_A))).toBe(false);
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    expect(h.sent.filter(([, t]) => /Disconnected/.test(t))).toEqual([]);
  });

  it("a session that will not exit after the kill is session-live and nothing is written", async () => {
    h.setHoldExit(true);
    h.add(session(UUID_A));
    const r = await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(r).toEqual({ error: "kill-timeout" });
    expect(h.rowOf(UUID_A)).toBeUndefined();
    expect(h.started).toEqual([]);
    expect(existsSync(join(base, UUID_A))).toBe(false);
  });

  it("an already connected session is session-live; a failed start takes the access back", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A })).toEqual({
      error: "session-live",
    });
    h.add(session(UUID_B, { state: "done" }));
    h.setStartFails("spawn ENOENT");
    expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_B })).toEqual({
      error: "start-failed",
    });
    expect(h.rowOf(UUID_B)).toBeUndefined();
    expect(existsSync(join(base, UUID_B))).toBe(false);
    h.setStartFails("resume-unsupported");
    expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_B })).toEqual({
      error: "not-claude",
    });
  });

  it("refuses when rooms are off, closed, or there is no local checkout", async () => {
    expect(await h.fs.connect("j-unknown", { kind: "existing", sessionId: UUID_A })).toEqual({
      error: "rooms-off",
    });
    h.store.putFixRoom(room({ state: "closed" }));
    expect(await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A })).toEqual({
      error: "rooms-off",
    });
    h.store.putFixRoom(
      room({
        team: MEMBER_TEAM,
        hosted: false,
        hostLogin: "gaber",
        state: "joined",
        projectKey: "",
      }),
    );
    h.store.putFixRoomJoin({
      team: MEMBER_TEAM,
      hostLogin: "gaber",
      agentToken: AGENT_TOKEN,
      userToken: USER_TOKEN,
      joinedAt: 1,
    });
    expect(await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_A })).toEqual({
      error: "no-checkout",
    });
    h.store.putFixRoom(
      room({ team: MEMBER_TEAM, hosted: false, hostLogin: "gaber", state: "joined" }),
    );
    h.setProxyFails(true);
    expect(await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_A })).toEqual({
      error: "rooms-off",
    });
    expect(h.killed).toEqual([]);
  });

  it("after a restart no fix-session token is live: sweep deletes every row and dir", async () => {
    h.joinMember();
    h.add(session(UUID_A));
    h.add(session(UUID_B));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_B });
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    await mkdir(join(base, "55555555-5555-4555-8555-555555555555"));
    await writeFile(join(base, "fix-guard.mjs"), "// the guard script stays");
    await h.fs.sweep();
    expect(h.store.fixSessions()).toEqual([]);
    expect(h.dropped).toEqual([UUID_A]);
    expect(readdirSync(base)).toEqual(["fix-guard.mjs"]);
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    expect(h.fs.lookupSecret("anything")).toBeUndefined();
  });

  it("a spawn during an in-flight sweep gets no fix args or env, from the first synchronous step", async () => {
    h.joinMember();
    h.add(session(UUID_A));
    h.add(session(UUID_B));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_B });
    expect(h.fs.argsFor(UUID_A)).not.toEqual([]);
    const secret = h.rowOf(UUID_A)?.guardSecret ?? "";
    const bearer = h.rowOf(UUID_B)?.bearer ?? "";
    const running = h.fs.sweep();
    // Not awaited: the drops and the dir removal are still pending.
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    expect(h.fs.argsFor(UUID_B)).toEqual([]);
    expect(h.fs.envFor(UUID_A)).toEqual({});
    expect(h.fs.lookupSecret(secret)).toBeUndefined();
    expect(h.fs.sessionBearer("gaber", bearer)).toEqual({ refuse: true });
    await running;
  });

  it("payload rule: connect, options and the result events carry no path, secret or token", async () => {
    h.add(session(UUID_A));
    const fresh = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "",
      brief: "b",
    });
    const existing = await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    h.setCheckoutError("fetch-failed");
    const failed = await h.fs.connect(HOST_TEAM, {
      kind: "new",
      agentId: AGENT.id,
      worktree: "",
      brief: "b",
    });
    const rows = h.store.fixSessions();
    expect(rows.length).toBeGreaterThan(0);
    const secrets = rows.flatMap((r) => [r.bearer, r.guardSecret, r.dir, r.memberName]);
    const json = JSON.stringify([
      fresh,
      existing,
      failed,
      await h.fs.options(HOST_TEAM),
      h.results,
    ]);
    for (const needle of [...secrets, PATH, "/wt/", base, "t", "settings.json", "mcp.json"].filter(
      (n) => n.length > 1,
    )) {
      expect(json, needle).not.toContain(needle);
    }
    expect(json).toContain("fetch-failed");
  });

  it("no token in options() output", async () => {
    h.add(session(UUID_A));
    h.add(session(UUID_B, { projectPath: "/elsewhere" }));
    h.external.push(
      session("ext-1", { origin: "external", state: "running", agentId: COPILOT.id }),
    );
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    const row = h.rowOf(UUID_A);
    const opts = await h.fs.options(HOST_TEAM);
    const json = JSON.stringify(opts);
    expect(row?.bearer).toBeTruthy();
    expect(json).not.toContain(row?.bearer ?? "x");
    expect(json).not.toContain(row?.guardSecret ?? "x");
    expect(json).not.toMatch(/[0-9a-f]{64}/);
    expect(opts.sessions.map((s) => s.id)).toEqual([UUID_A]);
    expect(opts.sessions[0]).toMatchObject({ owner: "jarvis", agoMs: 999 });
    expect(opts.accounts).toEqual([{ agentId: AGENT.id, label: AGENT.id, isDefault: false }]);
    expect(opts.brief).toMatch(/Read the findings in room/);
  });

  it("the session's git config keeps safe keys and drops urls, http, credentials, includes, gpg", async () => {
    h.setGitConfig(
      [
        "user.name\nAda Lovelace",
        "user.email\nada@example.com",
        "url.https://tok@github.com/.insteadof\nhttps://github.com/",
        "http.extraheader\nAuthorization: bearer secret",
        "credential.helper\nosxkeychain",
        "credential.https://github.com.helper\nstore",
        "include.path\n/x/other",
        "includeif.gitdir:/a/.path\n/x/other",
        "gpg.program\n/bin/evil",
        "core.sshcommand\nssh -i key",
        "core.hookspath\n/hooks",
        "core.askpass\n/ask",
        "core.editor\nvim",
        "filter.lfs.clean\ngit-lfs clean -- %f",
        "alias.co\ncheckout",
        "push.default\nsimple",
        "push.pushoption\nx",
        "fetch.prune\ntrue",
        "commit.gpgsign\ntrue",
        "",
      ].join("\0"),
    );
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    const file = join(base, UUID_A, "gitconfig");
    const text = readFileSync(file, "utf8");
    expect(text).toContain('name = "Ada Lovelace"');
    expect(text).toContain('email = "ada@example.com"');
    expect(text).toContain('editor = "vim"');
    expect(text).toContain('[filter "lfs"]');
    expect(text).toContain("default");
    expect(text).toContain("prune");
    expect(text).toContain('helper = ""');
    for (const bad of [
      "insteadof",
      "tok@",
      "extraheader",
      "osxkeychain",
      "store",
      "include",
      "gpg",
      "evil",
      "sshcommand",
      "hookspath",
      "askpass",
      "pushoption",
      "gpgsign",
    ]) {
      expect(text.toLowerCase()).not.toContain(bad);
    }
    // Windows has no POSIX modes.
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    h.end(UUID_A, "dead");
    await vi.waitFor(() => expect(existsSync(file)).toBe(false));
  });

  it("a dropFixSession failure still fails closed: secret retired, row revoked and kept, args gone", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    const secret = h.rowOf(UUID_A)?.guardSecret ?? "";
    h.setDropFails(true);
    await h.fs.disconnect(UUID_A);
    expect(h.order).toEqual(["retire:true"]);
    expect(h.rowOf(UUID_A)?.state).toBe("revoked");
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    expect(h.fs.lookupSecret(secret)).toBeUndefined();
    expect(existsSync(join(base, UUID_A, "mcp.json"))).toBe(false);
    // a later retry (or sweep) finishes the job
    h.setDropFails(false);
    await h.fs.sweep();
    expect(h.store.fixSessions()).toEqual([]);
    expect(h.dropped).toEqual([UUID_A]);
  });

  it("member revoke refuses the bearer and drops its open streams even without a drop on the server", async () => {
    h.joinMember();
    const dropped: string[] = [];
    h.bearerSink.fn = (b) => dropped.push(b);
    h.add(session(UUID_A));
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_A });
    const bearer = h.rowOf(UUID_A)?.bearer ?? "";
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    await h.fs.disconnect(UUID_A);
    expect(dropped).toEqual([bearer]);
    expect(h.fs.sessionBearer("gaber", bearer)).toEqual({ refuse: true });
  });

  it("a disconnect during a restart's exit wait wins: no row, no resume", async () => {
    h.setHoldExit(true);
    h.add(session(UUID_A));
    const p = h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    await vi.waitFor(() => expect(h.killed).toEqual([UUID_A]));
    await h.fs.disconnect(UUID_A);
    h.exit(UUID_A);
    expect(await p).toEqual({ error: "cancelled" });
    expect(h.started).toEqual([]);
    expect(h.rowOf(UUID_A)).toBeUndefined();
    expect(h.fs.argsFor(UUID_A)).toEqual([]);
    expect(existsSync(join(base, UUID_A))).toBe(false);
  });

  it("disconnectAll of the room also cancels a restart in its exit wait", async () => {
    h.setHoldExit(true);
    h.add(session(UUID_A));
    const p = h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    await vi.waitFor(() => expect(h.killed).toEqual([UUID_A]));
    await h.fs.disconnectAll(HOST_TEAM);
    h.exit(UUID_A);
    expect(await p).toEqual({ error: "cancelled" });
    expect(h.started).toEqual([]);
  });

  it("lookupSecret finds a live session by its guard secret only", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(HOST_TEAM, { kind: "existing", sessionId: UUID_A });
    const secret = h.rowOf(UUID_A)?.guardSecret ?? "";
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(h.fs.lookupSecret(secret)).toBe(UUID_A);
    await h.fs.disconnect(UUID_A);
    expect(h.fs.lookupSecret(secret)).toBeUndefined();
  });
});

describe("the proxy and per-session bearers", () => {
  let base: string;
  let h: ReturnType<typeof harness>;
  let member: RoomsMember;
  let dials = 0;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "fixsess-"));
    h = harness(base);
    h.joinMember();
    dials = 0;
    member = createRoomsMember({
      store: {
        contact: () =>
          ({
            login: "gaber",
            displayLogin: "gaber",
            fp: "f",
            mbox: "a".repeat(32),
            state: "active",
            roles: {},
            addedAt: 1,
          }) as never,
      },
      link: async () => {
        dials += 1;
        throw new Error("no link in this test");
      },
      sessionBearer: (host, bearer) => h.fs.sessionBearer(host, bearer),
      connectDeadlineMs: 30_000,
    });
    h.bearerSink.fn = (b) => member.dropBearer(b);
  });
  afterEach(async () => {
    await member.close();
    h.fs.close();
    rmSync(base, { recursive: true, force: true });
  });

  const get = (port: number, bearer: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "/mcp",
          method: "GET",
          headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${bearer}` },
        },
        (res) => {
          let body = "";
          res.on("data", (c) => {
            body += c;
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on("error", reject);
      req.end();
    });

  it("disconnect revokes and the proxy refuses the old bearer", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_A });
    const bearer = h.rowOf(UUID_A)?.bearer ?? "";
    const { port } = await member.ensureProxy("gaber");
    // not yet checked in: refused without dialling
    expect((await get(port, bearer)).status).toBe(401);
    expect(dials).toBe(0);
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    // active: it reaches the dial (which fails here, so 503)
    expect((await get(port, bearer)).status).toBe(503);
    expect(dials).toBe(1);
    await h.fs.disconnect(UUID_A);
    const r = await get(port, bearer);
    expect(r.status).toBe(401);
    expect(JSON.parse(r.body)).toEqual({ error: "fix room access revoked" });
    expect(dials).toBe(1);
  });

  it("disconnect closes a stream that was already open with that bearer", async () => {
    h.add(session(UUID_A));
    await h.fs.connect(MEMBER_TEAM, { kind: "existing", sessionId: UUID_A });
    const bearer = h.rowOf(UUID_A)?.bearer ?? "";
    h.checkIn(UUID_A);
    await vi.waitFor(() => expect(h.rowOf(UUID_A)?.state).toBe("active"));
    member = createRoomsMember({
      store: {
        contact: () => ({ login: "gaber", state: "active", mbox: "a".repeat(32) }) as never,
      },
      link: () => new Promise(() => undefined),
      sessionBearer: (host, b) => h.fs.sessionBearer(host, b),
      connectDeadlineMs: 30_000,
    });
    h.bearerSink.fn = (b) => member.dropBearer(b);
    const { port } = await member.ensureProxy("gaber");
    const sock = connect(port, "127.0.0.1");
    sock.on("error", () => undefined);
    let closed = false;
    sock.on("close", () => {
      closed = true;
    });
    sock.write(
      `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${bearer}\r\n\r\n`,
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).toBe(false);
    await h.fs.disconnect(UUID_A);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("the real fix token sent directly to the proxy is refused", async () => {
    const { port } = await member.ensureProxy("gaber");
    for (const token of [AGENT_TOKEN, USER_TOKEN]) {
      expect((await get(port, token)).status).toBe(401);
    }
    expect(dials).toBe(0);
    // a bearer that is no fix bearer passes as before (here: reaches the dial)
    expect((await get(port, "c".repeat(64))).status).toBe(503);
    expect(dials).toBe(1);
  });
});
