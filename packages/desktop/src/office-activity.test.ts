import type { Session } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import type { AgentView } from "./agent-view.js";
import {
  createOfficeActivity,
  createOfficeViewing,
  OFFICE_NOTIFY_COALESCE_MS,
  OFFICE_SCAN_MS,
  type OfficeActivityDeps,
} from "./office-activity.js";

const NONE: AgentView = { kind: "none" };
const agent = (extra: Partial<Extract<AgentView, { kind: "agent" }>> = {}): AgentView => ({
  kind: "agent",
  vendor: "anthropic",
  sessionId: "s",
  turns: [],
  ...extra,
});
const ASKING = agent({
  prompt: { question: "Delete the\u0007 database?", options: [{ label: "Yes" }] },
});

function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    project: "alpha",
    projectPath: "/p",
    agentId: "claude",
    state: "running",
    summary: "refactor the thing",
    startedAt: 1,
    lastActivityAt: 1,
    ...overrides,
  };
}

function world(overrides: Partial<OfficeActivityDeps> = {}) {
  let now = 100_000;
  const views = new Map<string, AgentView>();
  const live = new Set<string>();
  const sessions: Session[] = [];
  const logs = new Map<string, string>();
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let timerId = 0;
  const viewing = new Set<string>();
  const state = { focused: false };
  const deps: OfficeActivityDeps = {
    panes: () => [...live].map((paneKey) => ({ paneKey, exited: false })),
    agentView: vi.fn(async (paneKey: string) => views.get(paneKey) ?? NONE),
    sessions: () => sessions,
    sessionLog: (id) => logs.get(id) ?? "",
    vendorOf: () => "anthropic",
    projectOf: (target) => (target === "t2" ? null : "alpha"),
    now: () => now,
    schedule: (fn, ms) => {
      const id = timerId++;
      timers.push({ at: now + ms, fn, id });
      return () => {
        const at = timers.findIndex((timer) => timer.id === id);
        if (at !== -1) timers.splice(at, 1);
      };
    },
    emitChanged: vi.fn(),
    notify: vi.fn(),
    focused: () => state.focused,
    viewing: () => viewing,
    language: "en",
    log: vi.fn(),
    ...overrides,
  };
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of timers.filter((candidate) => candidate.at <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    deps,
    views,
    live,
    sessions,
    logs,
    viewing,
    state,
    advance,
    timers,
    set: (n: number) => (now = n),
  };
}

describe("office activity watcher", () => {
  it("does no work with no live panes or sessions", async () => {
    const w = world();
    const watcher = createOfficeActivity(w.deps);
    expect(await watcher.read()).toEqual({ panes: {}, sessions: {} });
    expect(w.deps.agentView).not.toHaveBeenCalled();
    expect(w.timers).toHaveLength(0);
  });

  it("reads an agent pane's state, doing, model and agent name", async () => {
    const w = world();
    w.live.add("t1");
    w.views.set(
      "t1",
      agent({
        working: "Crunching… 5s",
        model: "claude-x",
        turns: [{ role: "assistant", text: "", tools: [{ name: "Edit", target: "app.ts" }] }],
      }),
    );
    w.live.add("t9"); // a plain shell: no entry
    const out = await createOfficeActivity(w.deps).read();
    expect(out.panes["t1"]).toEqual({
      agent: "Claude Code",
      state: "busy",
      doing: "Crunching… 5s",
      model: "claude-x",
    });
    expect(out.panes["t9"]).toBeUndefined();
  });

  it("falls back to the last tool as 'Name target' and calls an idle agent idle", async () => {
    const w = world();
    w.live.add("t1");
    w.views.set(
      "t1",
      agent({
        vendor: "openai",
        turns: [
          {
            role: "assistant",
            text: "x",
            tools: [
              { name: "Read", target: "a.ts" },
              { name: "Edit", target: "b.ts" },
            ],
          },
        ],
      }),
    );
    const out = await createOfficeActivity(w.deps).read();
    expect(out.panes["t1"]).toMatchObject({ agent: "Codex", state: "idle", doing: "Edit b.ts" });
  });

  it("makes a readable prompt and an unreadable approval menu both a question", async () => {
    const w = world();
    w.live.add("t1");
    w.live.add("t2");
    w.views.set("t1", ASKING);
    w.views.set("t2", agent({ vendor: "openai", needsTerm: true }));
    const out = await createOfficeActivity(w.deps).read();
    expect(out.panes["t1"]).toMatchObject({ state: "question", question: "Delete the database?" });
    expect(out.panes["t2"]?.state).toBe("question");
    expect(out.panes["t2"]).not.toHaveProperty("question");
  });

  it("caps the question at 200 characters and strips control characters", async () => {
    const w = world();
    w.live.add("t1");
    w.views.set(
      "t1",
      agent({ prompt: { question: `a\u001b[0m\u0000${"b".repeat(400)}`, options: [] } }),
    );
    const q = (await createOfficeActivity(w.deps).read()).panes["t1"]?.question ?? "";
    expect(q.length).toBe(200);
    expect([...q].every((char) => (char.codePointAt(0) ?? 0) > 0x1f)).toBe(true);
  });

  it("reads a Jarvis-spawned session's tail, with its summary as doing", async () => {
    const w = world();
    w.sessions.push(
      session("s1"),
      session("s2", { state: "done" }),
      session("ext", { origin: "external", pid: 4 }),
    );
    w.logs.set("s1", ["Bash command", "Do you want to proceed?", "❯ 1. Yes", "  2. No"].join("\n"));
    const out = await createOfficeActivity(w.deps).read();
    expect(out.sessions["s1"]).toMatchObject({
      state: "question",
      question: "Do you want to proceed?",
      doing: "refactor the thing",
    });
    expect(out.sessions["s2"]).toBeUndefined();
    expect(out.sessions["ext"]).toBeUndefined();
  });

  it("scans again only after output, at most once per 3 s, and not while quiet", async () => {
    const w = world();
    w.live.add("t1");
    w.views.set("t1", agent());
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    expect(w.deps.agentView).toHaveBeenCalledTimes(1);
    await w.advance(60_000);
    await watcher.read();
    expect(w.deps.agentView).toHaveBeenCalledTimes(1);
    watcher.markDirty(); // long since the last scan: goes at once
    await w.advance(0);
    expect(w.deps.agentView).toHaveBeenCalledTimes(2);
    watcher.markDirty();
    watcher.markDirty();
    watcher.markDirty();
    await w.advance(OFFICE_SCAN_MS - 1);
    expect(w.deps.agentView).toHaveBeenCalledTimes(2);
    await w.advance(1);
    expect(w.deps.agentView).toHaveBeenCalledTimes(3);
  });

  it("reads only the panes that printed, reusing the others' entries and dropping gone ones", async () => {
    const w = world();
    w.live.add("t1");
    w.live.add("t2");
    w.views.set("t1", agent());
    w.views.set("t2", agent({ working: "Crunching" }));
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    expect(w.deps.agentView).toHaveBeenCalledTimes(2);
    watcher.markDirty("t2");
    await w.advance(OFFICE_SCAN_MS);
    const reads = vi.mocked(w.deps.agentView).mock.calls.map((call) => call[0]);
    expect(reads).toEqual(["t1", "t2", "t2"]);
    expect((await watcher.read()).panes["t1"]?.state).toBe("idle");
    w.live.delete("t1");
    watcher.markDirty("t2");
    await w.advance(OFFICE_SCAN_MS);
    expect((await watcher.read()).panes["t1"]).toBeUndefined();
  });

  it("re-reads a pane with an open question every scan, and all panes after a set change", async () => {
    const w = world();
    w.live.add("t1");
    w.live.add("t2");
    w.views.set("t1", ASKING);
    w.views.set("t2", agent());
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    await w.advance(OFFICE_SCAN_MS);
    const reads = vi.mocked(w.deps.agentView).mock.calls.map((call) => call[0]);
    expect(reads).toEqual(["t1", "t2", "t1"]);
    w.views.set("t1", agent());
    watcher.markDirty();
    await w.advance(OFFICE_SCAN_MS);
    expect(
      vi
        .mocked(w.deps.agentView)
        .mock.calls.slice(3)
        .map((call) => call[0]),
    ).toEqual(["t1", "t2"]);
  });

  it("looks a pane with no agent up at most every 15 s, however much it prints", async () => {
    const w = world();
    w.live.add("t1");
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    expect(w.deps.agentView).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i += 1) {
      watcher.markDirty("t1");
      await w.advance(OFFICE_SCAN_MS);
    }
    expect(w.deps.agentView).toHaveBeenCalledTimes(1);
    await w.advance(OFFICE_SCAN_MS);
    expect(w.deps.agentView).toHaveBeenCalledTimes(2);
    // Nothing printed: no more lookups.
    await w.advance(60_000);
    expect(w.deps.agentView).toHaveBeenCalledTimes(2);
  });

  it("keeps the previous entry when a read fails, so a hand is not lowered and raised again", async () => {
    let fail = false;
    const w = world();
    w.live.add("t1");
    w.views.set("t1", ASKING);
    vi.mocked(w.deps.agentView).mockImplementation(async (paneKey: string) => {
      if (fail) throw new Error("blip");
      return w.views.get(paneKey) ?? NONE;
    });
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    expect(w.deps.notify).toHaveBeenCalledTimes(1);
    fail = true;
    await w.advance(OFFICE_SCAN_MS);
    expect((await watcher.read()).panes["t1"]?.state).toBe("question");
    fail = false;
    await w.advance(OFFICE_SCAN_MS);
    expect((await watcher.read()).panes["t1"]?.state).toBe("question");
    expect(w.deps.emitChanged).toHaveBeenCalledTimes(1);
    expect(w.deps.notify).toHaveBeenCalledTimes(1);
  });

  it("reads only the session that printed", async () => {
    const w = world();
    w.sessions.push(session("s1"), session("s2"));
    w.logs.set("s1", "a");
    w.logs.set("s2", "b");
    const reader = vi.fn((id: string) => w.logs.get(id) ?? "");
    const watcher = createOfficeActivity({ ...w.deps, sessionLog: reader });
    await watcher.read();
    expect(reader).toHaveBeenCalledTimes(2);
    watcher.markDirty("s2");
    await w.advance(OFFICE_SCAN_MS);
    expect(reader.mock.calls.map((call) => call[0])).toEqual(["s1", "s2", "s2"]);
  });

  it("keeps scanning every 3 s while a question is open, then stops", async () => {
    const w = world();
    w.live.add("t1");
    w.views.set("t1", ASKING);
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    await w.advance(OFFICE_SCAN_MS);
    await w.advance(OFFICE_SCAN_MS);
    expect(w.deps.agentView).toHaveBeenCalledTimes(3);
    w.views.set("t1", agent());
    await w.advance(OFFICE_SCAN_MS);
    const calls = vi.mocked(w.deps.agentView).mock.calls.length;
    await w.advance(60_000);
    expect(w.deps.agentView).toHaveBeenCalledTimes(calls);
  });

  it("pushes office:changed, with no content, only when the answer differs", async () => {
    const w = world();
    w.live.add("t1");
    w.views.set("t1", agent());
    const watcher = createOfficeActivity(w.deps);
    await watcher.read();
    expect(w.deps.emitChanged).toHaveBeenCalledTimes(1);
    watcher.markDirty();
    await w.advance(OFFICE_SCAN_MS);
    expect(w.deps.emitChanged).toHaveBeenCalledTimes(1);
    w.views.set("t1", agent({ working: "Working…" }));
    watcher.markDirty();
    await w.advance(OFFICE_SCAN_MS);
    expect(w.deps.emitChanged).toHaveBeenCalledTimes(2);
    expect(vi.mocked(w.deps.emitChanged).mock.calls[0]).toEqual([]);
  });

  describe("the hand-raised notification", () => {
    it("fires once per transition with the agent name and never the question", async () => {
      const w = world();
      w.live.add("t1");
      w.views.set("t1", agent());
      const watcher = createOfficeActivity(w.deps);
      await watcher.read();
      expect(w.deps.notify).not.toHaveBeenCalled();
      w.views.set("t1", ASKING);
      watcher.markDirty();
      await w.advance(OFFICE_SCAN_MS);
      expect(w.deps.notify).toHaveBeenCalledTimes(1);
      const [title, body] = vi.mocked(w.deps.notify).mock.calls[0] ?? [];
      expect(title).toBe("Hand raised in alpha");
      expect(body).toBe("Claude Code");
      expect(`${title} ${body}`).not.toContain("database");
      await w.advance(OFFICE_SCAN_MS * 3);
      expect(w.deps.notify).toHaveBeenCalledTimes(1);
    });

    it("coalesces a repeat for the same target within 60 s, then allows it", async () => {
      const w = world();
      w.live.add("t1");
      const watcher = createOfficeActivity(w.deps);
      const flip = async (view: AgentView) => {
        w.views.set("t1", view);
        watcher.markDirty();
        await w.advance(OFFICE_SCAN_MS);
      };
      await flip(ASKING);
      await flip(agent());
      await flip(ASKING);
      expect(w.deps.notify).toHaveBeenCalledTimes(1);
      await flip(agent());
      await w.advance(OFFICE_NOTIFY_COALESCE_MS);
      await flip(ASKING);
      expect(w.deps.notify).toHaveBeenCalledTimes(2);
    });

    it("stays quiet when the window is focused and that exact tab is on screen", async () => {
      const w = world();
      w.live.add("t1:p2");
      w.views.set("t1:p2", ASKING);
      w.state.focused = true;
      w.viewing.add("t1");
      await createOfficeActivity(w.deps).read();
      expect(w.deps.notify).not.toHaveBeenCalled();
    });

    it("speaks when focused on a different tab, or on screen but unfocused", async () => {
      const w = world();
      w.live.add("t1");
      w.live.add("t3");
      w.views.set("t1", ASKING);
      w.views.set("t3", ASKING);
      w.state.focused = true;
      w.viewing.add("t1");
      await createOfficeActivity(w.deps).read();
      expect(w.deps.notify).toHaveBeenCalledTimes(1);
      const w2 = world();
      w2.live.add("t1");
      w2.views.set("t1", ASKING);
      w2.viewing.add("t1");
      await createOfficeActivity(w2.deps).read();
      expect(w2.deps.notify).toHaveBeenCalledTimes(1);
    });

    it("names the Lounge for a project-less target and works for sessions", async () => {
      const w = world();
      w.live.add("t2");
      w.views.set("t2", ASKING);
      await createOfficeActivity(w.deps).read();
      expect(vi.mocked(w.deps.notify).mock.calls[0]?.[0]).toBe("Hand raised in Lounge");
      const s = world();
      s.sessions.push(session("s1"));
      s.logs.set("s1", ["Do you want to proceed?", "❯ 1. Yes", "  2. No"].join("\n"));
      s.viewing.add("s1");
      s.state.focused = true;
      await createOfficeActivity(s.deps).read();
      expect(s.deps.notify).not.toHaveBeenCalled();
    });

    it("writes Arabic when the app language is Arabic", async () => {
      const w = world({ language: "ar" });
      w.live.add("t1");
      w.views.set("t1", ASKING);
      await createOfficeActivity(w.deps).read();
      expect(vi.mocked(w.deps.notify).mock.calls[0]?.[0]).not.toContain("Hand raised");
    });
  });

  describe("a turn that ended unseen", () => {
    const BUSY = agent({ working: "Crunching" });
    const IDLE = agent();

    async function watched(first: AgentView, keys: string[] = ["t1"]) {
      const w = world();
      for (const key of keys) {
        w.live.add(key);
        w.views.set(key, first);
      }
      const watcher = createOfficeActivity(w.deps);
      await watcher.read();
      const turn = async (view: AgentView) => {
        for (const key of keys) w.views.set(key, view);
        watcher.markDirty();
        await w.advance(OFFICE_SCAN_MS);
        return (await watcher.read()).panes;
      };
      return { w, watcher, turn };
    }

    it.each([
      ["busy", BUSY],
      ["question", ASKING],
    ])("is marked when a pane goes from %s to idle", async (_state, before) => {
      const { turn } = await watched(before);
      expect((await turn(IDLE))["t1"]).toMatchObject({ state: "idle", unseen: true });
    });

    it("is not marked when that pane is being looked at", async () => {
      const { w, turn } = await watched(BUSY);
      w.state.focused = true;
      w.viewing.add("pane:t1");
      expect((await turn(IDLE))["t1"]).not.toHaveProperty("unseen");
    });

    // The app is closed while the background core goes on: the last keys it
    // reported stay, and nobody is behind them.
    it("is marked, and stays so, when a pane key is left over with no window focused", async () => {
      const { w, watcher, turn } = await watched(BUSY);
      w.viewing.add("pane:t1");
      expect((await turn(IDLE))["t1"]?.unseen).toBe(true);
      watcher.viewingChanged();
      expect((await watcher.read()).panes["t1"]?.unseen).toBe(true);
      w.state.focused = true;
      watcher.viewingChanged();
      expect((await watcher.read()).panes["t1"]).not.toHaveProperty("unseen");
    });

    it("is marked when only the tab, not the pane, is on screen", async () => {
      const { w, turn } = await watched(BUSY);
      w.viewing.add("t1");
      expect((await turn(IDLE))["t1"]?.unseen).toBe(true);
    });

    it("is not marked on an agent the first scan finds idle", async () => {
      const { turn } = await watched(IDLE);
      expect((await turn(IDLE))["t1"]).not.toHaveProperty("unseen");
    });

    it("is not marked when a pane that could never be read turns out idle", async () => {
      const w = world();
      w.live.add("t1");
      vi.mocked(w.deps.agentView).mockRejectedValueOnce(new Error("blip"));
      w.views.set("t1", IDLE);
      const watcher = createOfficeActivity(w.deps);
      expect((await watcher.read()).panes["t1"]?.state).toBe("unknown");
      await w.advance(OFFICE_SCAN_MS);
      expect((await watcher.read()).panes["t1"]).toMatchObject({ state: "idle" });
      expect((await watcher.read()).panes["t1"]).not.toHaveProperty("unseen");
    });

    it("lasts through later idle scans, until a new turn starts", async () => {
      const { turn } = await watched(BUSY);
      await turn(IDLE);
      expect((await turn(IDLE))["t1"]?.unseen).toBe(true);
      expect((await turn(BUSY))["t1"]).not.toHaveProperty("unseen");
    });

    it("goes when the agent exits, and does not come back with the next one", async () => {
      const { turn } = await watched(BUSY);
      await turn(IDLE);
      expect((await turn(NONE))["t1"]).toBeUndefined();
      // Past the wait before a pane with no agent is looked up again.
      await turn(IDLE);
      await turn(IDLE);
      await turn(IDLE);
      await turn(IDLE);
      const panes = await turn(IDLE);
      expect(panes["t1"]).toMatchObject({ state: "idle" });
      expect(panes["t1"]).not.toHaveProperty("unseen");
    });

    it("counts a pane looked at while its scan was still reading", async () => {
      const { w, watcher, turn } = await watched(BUSY);
      w.state.focused = true;
      let answer: (view: AgentView) => void = () => {};
      vi.mocked(w.deps.agentView).mockImplementationOnce(
        () => new Promise((resolve) => (answer = resolve)),
      );
      watcher.markDirty();
      await w.advance(OFFICE_SCAN_MS);
      w.viewing.add("pane:t1");
      watcher.viewingChanged();
      answer(IDLE);
      await w.advance(0);
      w.viewing.clear();
      const panes = await turn(IDLE);
      expect(panes["t1"]).toMatchObject({ state: "idle" });
      expect(panes["t1"]).not.toHaveProperty("unseen");
    });

    it("clears only the pane now looked at, and says so once", async () => {
      const { w, watcher, turn } = await watched(BUSY, ["t1", "t1:p2"]);
      w.state.focused = true;
      await turn(IDLE);
      vi.mocked(w.deps.emitChanged).mockClear();
      w.viewing.add("pane:t1");
      watcher.viewingChanged();
      const { panes } = await watcher.read();
      expect(panes["t1"]).not.toHaveProperty("unseen");
      expect(panes["t1:p2"]?.unseen).toBe(true);
      expect(w.deps.emitChanged).toHaveBeenCalledTimes(1);
      watcher.viewingChanged();
      expect(w.deps.emitChanged).toHaveBeenCalledTimes(1);
      // The next scan has the same answer, so it has nothing to announce.
      await turn(IDLE);
      expect(w.deps.emitChanged).toHaveBeenCalledTimes(1);
    });
  });

  it("logs nothing but tokens, and survives a failing read", async () => {
    const w = world({
      agentView: vi.fn(async () => {
        throw new Error("secret transcript text");
      }),
    });
    w.live.add("t1");
    const out = await createOfficeActivity(w.deps).read();
    expect(out.panes["t1"]).toEqual({ state: "unknown" });
    for (const call of vi.mocked(w.deps.log).mock.calls) {
      expect(String(call[0])).not.toContain("secret");
    }
  });
});

describe("viewing keys", () => {
  it("keeps only plausible keys, replacing the previous set", () => {
    const viewing = createOfficeViewing();
    viewing.set(["t1", 5, "x".repeat(500), "s1"]);
    expect(viewing.keys()).toEqual(new Set(["t1", "s1"]));
    viewing.set("nonsense");
    expect(viewing.keys()).toEqual(new Set());
    viewing.set(Array.from({ length: 1000 }, (_, i) => `k${i}`));
    expect(viewing.keys().size).toBeLessThanOrEqual(64);
  });
});
