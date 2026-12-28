import { describe, expect, it, vi } from "vitest";
import {
  AWAY_MS,
  QUIET_MS,
  WATCHED_MS,
  createWhere,
  mayMove,
  reportOf,
  running,
  sessionTitle,
  sidesOf,
} from "./where";

const session = (id: string, patch: object = {}) => ({
  id,
  project: "shop-api",
  projectPath: "/home/sam/shop-api",
  agentId: "claude",
  state: "running",
  summary: `Work ${id}`,
  startedAt: 5,
  lastActivityAt: 6,
  ...patch,
});

type Answers = Record<string, unknown>;
const machine = (sessions: object[], projects: string[], name = ""): Answers => ({
  "sessions:list": sessions,
  "sessions:refresh": null,
  "projects:list": projects.map((project) => ({ name: project, path: `/p/${project}` })),
  "workspace:snapshot": { tabs: [], activeTabId: undefined },
  "move:overview": { ok: true, name, projects: [] },
  "move:report": { ok: true },
});

function setup(options: { onScreen?: string; laptops?: { id: string; name: string }[] } = {}) {
  let clock = 1_000_000;
  const calls: [string, string, unknown[]][] = [];
  const answers: Record<string, Answers | undefined> = {
    laptop: machine([session("a"), session("b", { state: "waiting" })], ["shop-api"], "Sam's Mac"),
    phone: machine([session("c")], ["shop-api", "scripts"]),
  };
  const state = { running: true, unlocked: true, onScreen: options.onScreen };
  const laptops = options.laptops ?? [{ id: "laptop", name: "10.0.0.2" }];
  const named = vi.fn(async () => {});
  const release = vi.fn();
  const where = createWhere({
    laptops: async () => laptops,
    onScreen: () => state.onScreen,
    running: () => state.running,
    unlocked: () => state.unlocked,
    sides: (laptopId) => ({
      async core(side) {
        const id = side === "phone" ? "phone" : laptopId;
        const own = answers[id];
        if (own === undefined) throw new Error("away");
        return {
          async call(channel: string, args: unknown[]) {
            calls.push([id, channel, args]);
            return channel in own
              ? { ok: true as const, value: own[channel] }
              : { ok: false as const, error: { kind: "remote" as const, text: "unknown" } };
          },
        } as never;
      },
    }),
    release,
    named,
    now: () => clock,
  });
  return {
    where,
    answers,
    calls,
    named,
    release,
    state,
    pass: (ms: number) => {
      clock += ms;
    },
    asked: (id: string) => calls.filter(([to]) => to === id).length,
    sent: () => calls.filter(([, channel]) => channel === "move:report").map(([, , args]) => args),
  };
}

describe("what runs where", () => {
  it("asks a laptop again right after the unlock, when the lock had refused it", async () => {
    const it = setup();
    const laptop = it.answers.laptop;
    it.answers.laptop = undefined;
    it.state.unlocked = false;
    const before = it.where.look();
    it.answers.laptop = laptop;
    it.state.unlocked = true;
    it.where.unlockedNow();
    await before;
    await vi.waitFor(() => expect(it.where.get().sides.laptop?.reachable).toBe(true));
  });

  it("reads both machines, and tells the laptop what runs on the phone", async () => {
    const it = setup();
    await it.where.look();
    const { laptop, sides } = it.where.get();
    expect(laptop).toEqual({ id: "laptop", name: "Sam's Mac" });
    expect(sides.laptop?.sessions.map((row) => row.id)).toEqual(["a", "b"]);
    expect(sides.phone?.sessions.map((row) => row.id)).toEqual(["c"]);
    expect(it.sent()).toEqual([
      [
        {
          projects: ["shop-api", "scripts"],
          sessions: [
            {
              project: "shop-api",
              title: "Work c",
              agent: "claude",
              state: "running",
              startedAt: 5,
            },
          ],
        },
      ],
    ]);
  });

  it("remembers what the laptop calls itself, once", async () => {
    const it = setup({ laptops: [{ id: "laptop", name: "Sam's Mac" }] });
    await it.where.look();
    expect(it.named).not.toHaveBeenCalled();
    const other = setup();
    await other.where.look();
    expect(other.named).toHaveBeenCalledWith("laptop", "Sam's Mac");
  });

  it("keeps a machine's last word when it stops answering, and says it is old", async () => {
    const it = setup();
    await it.where.look();
    const { seenAt } = it.where.get().sides.laptop as { seenAt: number };
    it.answers.laptop = undefined;
    it.pass(QUIET_MS);
    await it.where.look();
    expect(it.where.get().sides.laptop).toMatchObject({ reachable: false, seenAt });
    expect(it.where.get().sides.laptop?.sessions).toHaveLength(2);
    expect(it.where.get().sides.phone?.reachable).toBe(true);
  });

  it("does not ask a phone whose Linux is stopped, and reports nothing for it", async () => {
    const it = setup();
    it.state.running = false;
    await it.where.look();
    expect(it.asked("phone")).toBe(0);
    expect(it.sent()).toEqual([]);
    expect(it.where.get().sides.phone).toBeUndefined();
  });

  it("works with a laptop from before this, which has no name and takes no report", async () => {
    const it = setup();
    for (const channel of ["move:overview", "move:report"]) delete it.answers.laptop?.[channel];
    await it.where.look();
    expect(it.where.get().laptop?.name).toBe("10.0.0.2");
    expect(it.where.get().sides.laptop?.sessions).toHaveLength(2);
  });

  it("asks another pairing when one does not answer, and leaves that one alone a while", async () => {
    const it = setup({
      laptops: [
        { id: "old", name: "old" },
        { id: "laptop", name: "Sam's Mac" },
      ],
    });
    const tried = vi.spyOn(it.where, "get");
    await it.where.look();
    expect(it.where.get().laptop?.id).toBe("laptop");
    tried.mockRestore();
    it.answers.old = machine([], []);
    it.pass(AWAY_MS - 1);
    await it.where.look();
    expect(it.asked("old")).toBe(0);
  });

  it("shows only the laptop on screen, never another one's work under its name", async () => {
    const it = setup({
      laptops: [
        { id: "laptop", name: "Sam's Mac" },
        { id: "second", name: "Studio" },
      ],
    });
    await it.where.look();
    it.state.onScreen = "second";
    await it.where.look();
    expect(it.where.get().laptop).toEqual({ id: "second", name: "Studio" });
    expect(it.where.get().sides.laptop).toBeUndefined();
  });

  it("looks more often while a screen shows it, and lets go of its lines after", async () => {
    const it = setup();
    await it.where.look();
    expect(it.release).toHaveBeenCalledTimes(1);
    const before = it.calls.length;
    it.pass(WATCHED_MS);
    it.where.tick();
    expect(it.calls).toHaveLength(before);
    const stop = it.where.subscribe(() => {});
    await it.where.look();
    expect(it.calls.length).toBeGreaterThan(before);
    expect(it.release).toHaveBeenCalledTimes(1);
    stop();
    expect(it.release).toHaveBeenCalledTimes(2);
  });
});

describe("the words for it", () => {
  const row = (patch: object = {}) => ({ ...session("a", patch), label: "" }) as never;

  it("reports only running agents, a waiting one as waiting", () => {
    const sent = reportOf({
      projects: ["shop-api"],
      sessions: [row(), row({ state: "waiting" }), row({ state: "done" }), row({ project: "" })],
    });
    expect(sent.sessions.map((entry) => entry.state)).toEqual(["running", "waiting", "running"]);
    expect(sent.sessions[2]?.project).toBeNull();
  });

  it("names one found by the scan after its project", () => {
    const summary = "Running outside Jarvis";
    expect(sessionTitle(row({ origin: "external", summary }))).toBe("shop-api");
    expect(sessionTitle(row({ origin: "external", summary, project: null }))).toBe("claude");
    expect(sessionTitle(row({ origin: "external", summary: "Fix it" }))).toBe("Fix it");
    expect(sessionTitle(row())).toBe("Work a");
  });

  it("counts what is live", () => {
    expect(running([{ state: "running" }, { state: "dead" }, { state: "waiting" }])).toHaveLength(
      2,
    );
  });

  it("puts the machine a project is worked on first", () => {
    const side = (projects: string[], place: object | null) => ({
      reachable: true,
      seenAt: 0,
      sessions: [],
      tabs: [],
      projects,
      places: new Map([["shop-api", place]]) as never,
      levels: new Map(),
    });
    const at = (here: boolean) => ({ here, device: "Phone", at: 9 });
    const view = {
      sides: {
        laptop: side(["shop-api"], at(false)),
        phone: side(["shop-api", "scripts"], at(true)),
      },
    };
    expect(sidesOf(view, "shop-api")).toEqual(["phone", "laptop"]);
    expect(sidesOf(view, "scripts")).toEqual(["phone"]);
    expect(sidesOf({ sides: {} }, "scripts")).toEqual([]);
  });

  it("offers a move only where both machines and the project's level allow it", () => {
    const side = (level: string, patch: object = {}) =>
      ({
        reachable: true,
        seenAt: 0,
        sessions: [],
        tabs: [],
        projects: ["shop-api"],
        places: new Map(),
        levels: new Map([["shop-api", level]]),
        ...patch,
      }) as never;
    const may = (laptop: never, phone: never, to: "laptop" | "phone") =>
      mayMove({ sides: { laptop, phone } }, "shop-api", to);
    expect(may(side("edit"), side("full"), "phone")).toBe(true);
    expect(may(side("edit"), side("full"), "laptop")).toBe(true);
    expect(may(side("read"), side("full"), "laptop")).toBe(false);
    expect(may(side("live"), side("full"), "phone")).toBe(false);
    expect(may(side("edit", { reachable: false }), side("full"), "phone")).toBe(false);
    expect(may(side("edit", { places: undefined }), side("full"), "phone")).toBe(false);
    expect(may(side("edit"), side("full", { projects: [] }), "laptop")).toBe(false);
  });
});
