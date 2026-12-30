// "Move work" with real git and both real services, driven by the app's own code
// (apps/mobile/src/lib/move-work.ts) over two cores that answer in this process.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CopyResult,
  PhoneAccessLevel,
  WorkAsk,
  WorkOverview,
  WorkPreview,
} from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JarvisConfig } from "./config.js";
import { createExclusive } from "./copy-common.js";
import { createTransfers } from "./copy-transfers.js";
import { DESKTOP_ORIGIN, type Handler, type Origin } from "./dispatch.js";
import { createProjectCopy } from "./project-copy.js";
import { claudeProjectFolder, createSessionCopy } from "./session-copy.js";
import { createWorkHandlers, MOVED_KEPT_MS, type WorkAgent } from "./work-move.js";
import { createWorkStore } from "./work-store.js";

vi.setConfig({ testTimeout: 60_000 });

// The app's own code, by a computed path: its types belong to another project.
type Side = "laptop" | "phone";
type MoveJob = {
  kind: "move";
  project: string;
  from: Side;
  deviceName: string;
  chats: string[];
  beside?: boolean;
};
const { runMove } = (await import(
  fileURLToPath(new URL("../../../apps/mobile/src/lib/move-work.ts", import.meta.url))
)) as { runMove(job: MoveJob, deps: object): Promise<object> };

const APP: Origin = { kind: "remote", deviceId: "abcd1234", deviceName: "Pixel" };
const CHAT = "11111111-1111-4111-8111-111111111111";

let tmp: string;
let env: NodeJS.ProcessEnv;
let laptop: World;
let phone: World;
let clock: number;

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: dir, env, encoding: "utf8" });
const put = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const status = (dir: string) => git(dir, "status", "--porcelain", "-uall");
const branch = (dir: string) => git(dir, "branch", "--show-current").trim();

type World = ReturnType<typeof world>;

function world(name: Side) {
  const isPhone = name === "phone";
  const home = join(tmp, name);
  mkdirSync(home, { recursive: true });
  const registry = {
    agents: { claude: { command: "claude", default: true, vendor: "anthropic" } },
    routing: [],
  };
  let config = { projects: {}, access: {}, registry } as unknown as JarvisConfig;
  const agents: WorkAgent[] = [];
  const exited: string[] = [];
  const calls: string[] = [];
  const told: string[] = [];
  /** Asked before each call to a channel: throw to cut the line. */
  let before: (channel: string) => void = () => {};
  let after: (channel: string) => void = () => {};
  const context = { language: "en" as const, isPhone, config: () => config };
  const start = () => {
    const exclusive = createExclusive();
    const transfers = createTransfers({ dir: join(home, "tmp") });
    const copy = createProjectCopy({
      ...context,
      exclusive,
      transfers,
      env: () => env,
      home,
      projectsRoot: join(home, "projects"),
      writeConfig: async (update) => {
        config = update(config);
        return { ok: true };
      },
    });
    const sessions = createSessionCopy({
      ...context,
      transfers,
      agents: () =>
        [{ id: "claude", name: "claude", command: "claude", vendor: "anthropic" }] as never,
      home,
      running: async () => new Set(agents.flatMap((a) => a.sessionId ?? [])),
      idle: async (id) => agents.find((a) => a.sessionId === id)?.state === "idle",
      imported: async () => undefined,
    });
    const move = createWorkHandlers({
      ...context,
      exclusive,
      store: createWorkStore(join(home, "moves.json")),
      env: () => env,
      chats: (origin, project) => sessions.list(origin, project),
      agents: async () => agents,
      exit: async (agent) => {
        if (agent.paneKey === undefined) return false;
        exited.push(agent.sessionId ?? "");
        agents.splice(agents.indexOf(agent), 1);
        return true;
      },
      name: () => `Sam's ${name}`,
      changed: () => told.push(name),
      now: () => clock,
    });
    const table: Record<string, Handler> = {
      ...move,
      "copy:info": ([p], o) => copy.info(o, p),
      "copy:offer": ([p, x], o) => copy.offer(o, p, x),
      "copy:read": ([i, at], o) => copy.read(o, i, at),
      "copy:close": ([i], o) => copy.close(o, i),
      "copy:receiveBegin": ([x], o) => copy.receiveBegin(o, x),
      "copy:receiveAppend": ([i, at, d], o) => copy.receiveAppend(o, i, at, d),
      "copy:receiveFinish": ([i], o) => copy.receiveFinish(o, i),
      "copy:receiveCancel": ([i], o) => copy.receiveCancel(o, i),
      "copy:confirm": ([p, s], o) => copy.confirm(o, p, s),
      "copy:arrived": ([p], o) => copy.arrived(o, p),
      "copy:remove": ([p, c], o) => copy.remove(o, p, c),
      "sessionCopy:offer": ([p, i, x], o) => sessions.offer(o, p, i, x),
      "sessionCopy:read": ([i, at], o) => sessions.read(o, i, at),
      "sessionCopy:close": ([i], o) => sessions.close(o, i),
      "sessionCopy:receiveBegin": ([x], o) => sessions.receiveBegin(o, x),
      "sessionCopy:receiveAppend": ([i, at, d], o) => sessions.receiveAppend(o, i, at, d),
      "sessionCopy:receiveFinish": ([i], o) => sessions.receiveFinish(o, i),
      "sessionCopy:receiveCancel": ([i], o) => sessions.receiveCancel(o, i),
    };
    return table;
  };
  let table = start();
  const chatPath = (dir: string) =>
    join(home, ".claude/projects", claudeProjectFolder(dir), `${CHAT}.jsonl`);
  return {
    home,
    agents,
    exited,
    calls,
    told,
    chatPath,
    dir: () => (config.projects as Record<string, string>)["shop"] as string,
    add: (project: string, dir: string) => {
      (config.projects as Record<string, string>)[project] = dir;
    },
    level: (level: PhoneAccessLevel) => {
      config = { ...config, access: { shop: { phone: level, runner: "off" } } } as JarvisConfig;
    },
    /** The core stops and starts: only what is on disk is left. */
    restart: () => {
      table = start();
    },
    cut: (next: (channel: string) => void, late: (channel: string) => void = () => {}) => {
      before = next;
      after = late;
    },
    as: (origin: Origin, channel: string, ...args: unknown[]) =>
      (table[channel] as Handler)(args, origin) as Promise<never>,
    core: {
      async call(channel: string, args: unknown[]) {
        calls.push(channel);
        try {
          before(channel);
          const value = await (table[channel] as Handler)(args, APP);
          after(channel);
          return { ok: true as const, value };
        } catch {
          return { ok: false as const, error: { kind: "offline" as const } };
        }
      },
    },
  };
}

const sayIn = (at: World, text: string) => {
  const path = at.chatPath(at.dir());
  mkdirSync(dirname(path), { recursive: true });
  const old = existsSync(path) ? readFileSync(path, "utf8") : "";
  const line = {
    type: "user",
    sessionId: CHAT,
    cwd: at.dir(),
    timestamp: "2026-12-25T00:00:00Z",
    message: { role: "user", content: text },
  };
  writeFileSync(path, `${old}${JSON.stringify(line)}\n`);
};

const move = (from: Side, patch: Partial<MoveJob> = {}) =>
  runMove(
    { kind: "move", project: "shop", from, deviceName: "Laptop", chats: [CHAT], ...patch },
    {
      core: async (side: Side) => (side === "laptop" ? laptop.core : phone.core),
      sleep: async () => {},
      progress: () => {},
      cancelled: () => false,
    },
  );
const preview = async (at: World) =>
  (await at.as(APP, "move:preview", "shop")) as CopyResult<WorkPreview> & WorkPreview;
const overview = async (at: World) =>
  ((await at.as(APP, "move:overview")) as unknown as WorkOverview).projects[0]!;

beforeEach(() => {
  clock = 1_000_000;
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "jarvis-move-test-")));
  writeFileSync(
    join(tmp, "gitconfig"),
    "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  // Never the real `gh`.
  mkdirSync(join(tmp, "bin"));
  writeFileSync(join(tmp, "bin/gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  env = {
    ...process.env,
    PATH: `${join(tmp, "bin")}:${process.env["PATH"]}`,
    GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  laptop = world("laptop");
  phone = world("phone");
  const dir = join(laptop.home, "work/shop");
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  put(dir, "total.js", "a - b\n");
  put(dir, "readme.md", "shop\n");
  put(dir, ".gitignore", ".env\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "first");
  git(dir, "checkout", "-q", "-b", "feat/total");
  put(dir, "total.js", "a + b\n");
  git(dir, "commit", "-qam", "second");
  put(dir, "total.js", "a + b + c\n");
  git(dir, "add", "total.js");
  put(dir, "notes.txt", "try rounding\n");
  put(dir, ".env", "KEY=stays\n");
  laptop.add("shop", dir);
  laptop.level("edit");
  sayIn(laptop, "fix the total");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("moving work to the phone and back", () => {
  it("carries the branch, unfinished changes and the chat, both ways", async () => {
    const before = status(laptop.dir());
    const shown = await preview(laptop);
    expect(shown).toMatchObject({
      branch: "feat/total",
      files: ["total.js", "notes.txt"],
      ignoredFiles: [".env"],
      agent: "idle",
    });
    expect(shown.chats.map((c) => c.sessionId)).toEqual([CHAT]);

    const there = await move("laptop");
    expect(there).toMatchObject({ kind: "move", branch: "feat/total", cleared: true, chat: CHAT });
    expect(branch(phone.dir())).toBe("feat/total");
    expect(status(phone.dir())).toBe(before);
    expect(read(phone.dir(), "notes.txt")).toBe("try rounding\n");
    expect(existsSync(join(phone.dir(), ".env"))).toBe(false);
    expect(readFileSync(phone.chatPath(phone.dir()), "utf8")).toContain("fix the total");
    // The laptop is left at the last commit, with its settings file and a way back.
    expect(status(laptop.dir())).toBe("");
    expect(read(laptop.dir(), ".env")).toBe("KEY=stays\n");
    expect(await overview(laptop)).toMatchObject({
      place: { here: false },
      kept: [{ kind: "moved", files: 2 }],
    });
    expect(await overview(phone)).toMatchObject({ place: { here: true }, kept: [] });

    git(phone.dir(), "commit", "-qam", "third, on the phone");
    put(phone.dir(), "readme.md", "from the phone\n");
    sayIn(phone, "and round it");
    const back = await move("phone");
    expect(back).toMatchObject({ kind: "move", branch: "feat/total", cleared: true });
    expect(git(laptop.dir(), "log", "-1", "--format=%s").trim()).toBe("third, on the phone");
    expect(status(laptop.dir())).toBe(" M readme.md\n?? notes.txt\n");
    expect(readFileSync(laptop.chatPath(laptop.dir()), "utf8")).toContain("and round it");
    expect(status(phone.dir())).toBe("");
    expect(await overview(laptop)).toMatchObject({ place: { here: true } });
    // Nothing of a move looks like work the laptop does not have, or waits for review.
    const info = (await phone.as(APP, "copy:info", "shop")) as { unsent: number };
    expect(info.unsent).toBe(0);
    const arrived = (await laptop.as(APP, "copy:arrived", "shop")) as { items: unknown[] };
    expect(arrived.items).toEqual([]);
    expect(git(laptop.dir(), "log", "--all", "--format=%s", "--branches")).not.toMatch(/Jarvis/);
  });

  it("moves a clean project, and the same one again", async () => {
    git(laptop.dir(), "add", "-A");
    git(laptop.dir(), "commit", "-qm", "all done");
    expect(await move("laptop", { chats: [] })).toMatchObject({ cleared: true });
    expect(await move("phone", { chats: [] })).toMatchObject({ cleared: true });
    expect(await move("laptop", { chats: [] })).toMatchObject({ cleared: true });
    expect(branch(phone.dir())).toBe("feat/total");
  });
});

describe("a move that is cut", () => {
  const STEPS = [
    ["phone", "copy:receiveAppend"],
    ["phone", "copy:receiveFinish"],
    ["phone", "sessionCopy:receiveFinish"],
    ["phone", "move:land"],
    ["laptop", "move:settle"],
  ] as const;
  for (const [side, channel] of STEPS) {
    for (const when of ["before", "after"] as const) {
      it(`carries on: ${when} ${channel}, with both machines restarted`, async () => {
        const before = status(laptop.dir());
        const at = side === "phone" ? phone : laptop;
        let live = true;
        const drop = (asked: string) => {
          if (asked === channel) live = false;
          if (!live) throw new Error("cut");
        };
        if (when === "before") at.cut(drop);
        else
          at.cut(() => {
            if (!live) throw new Error("cut");
          }, drop);
        await expect(move("laptop")).rejects.toMatchObject({ reason: "interrupted" });
        if (channel !== "move:settle") expect(status(laptop.dir())).toBe(before);
        at.cut(() => {});
        laptop.restart();
        phone.restart();
        expect(await move("laptop")).toMatchObject({ branch: "feat/total", cleared: true });
        expect(status(phone.dir())).toBe(before);
        expect(status(laptop.dir())).toBe("");
        expect(phone.chatPath(phone.dir())).toSatisfy(existsSync);
        expect((await overview(phone)).kept).toEqual([]);
      });
    }
  }

  it("keeps an edit made here while it was cut, and says so", async () => {
    phone.cut(
      () => {},
      (channel) => {
        if (channel === "move:land") put(laptop.dir(), "notes.txt", "one more idea\n");
      },
    );
    expect(await move("laptop")).toMatchObject({ cleared: false, why: "changed" });
    expect(read(laptop.dir(), "notes.txt")).toBe("one more idea\n");
    expect(read(phone.dir(), "notes.txt")).toBe("try rounding\n");
  });
});

describe("changes on both sides", () => {
  beforeEach(async () => {
    await move("laptop");
    put(phone.dir(), "total.js", "phone\n");
    put(laptop.dir(), "total.js", "laptop\n");
  });

  it("asks, with nothing changed on either side", async () => {
    await expect(move("phone")).rejects.toMatchObject({ reason: "both", text: "dirty" });
    expect(read(laptop.dir(), "total.js")).toBe("laptop\n");
    expect(read(phone.dir(), "total.js")).toBe("phone\n");
  });

  it("keeps both when that is the answer, and puts the set-aside ones back", async () => {
    const done = await move("phone", { beside: true });
    expect(done).toMatchObject({ branch: "feat/total", saved: true, cleared: true });
    expect(read(laptop.dir(), "total.js")).toBe("phone\n");
    const kept = (await overview(laptop)).kept.find((k) => k.kind === "saved")!;
    // Never over what is unfinished now.
    expect(await laptop.as(DESKTOP_ORIGIN, "move:restore", "shop", kept.id)).toMatchObject({
      reason: "dirty",
    });
    git(laptop.dir(), "add", "-A");
    git(laptop.dir(), "commit", "-qm", "the phone's");
    const back = (await laptop.as(DESKTOP_ORIGIN, "move:restore", "shop", kept.id)) as {
      branch: string;
    };
    expect(back.branch).toBe(`feat/total-${kept.id.slice(0, 6)}`);
    expect(read(laptop.dir(), "total.js")).toBe("laptop\n");
    expect((await overview(laptop)).kept.some((k) => k.kind === "saved")).toBe(false);
  });

  it("sets an ignore file aside without tripping over what it hid", async () => {
    put(laptop.dir(), "video/.gitignore", "out/\n");
    put(laptop.dir(), "video/out/one.mp3", "sound\n");
    const done = await move("phone", { beside: true });
    expect(done).toMatchObject({ branch: "feat/total", saved: true, cleared: true });
    expect(read(laptop.dir(), "total.js")).toBe("phone\n");
    expect(read(laptop.dir(), "video/out/one.mp3")).toBe("sound\n");
    const kept = (await overview(laptop)).kept.find((k) => k.kind === "saved")!;
    git(laptop.dir(), "add", "total.js", "notes.txt");
    git(laptop.dir(), "commit", "-qm", "the phone's");
    expect(await laptop.as(DESKTOP_ORIGIN, "move:restore", "shop", kept.id)).not.toHaveProperty(
      "reason",
    );
    expect(read(laptop.dir(), "video/.gitignore")).toBe("out/\n");
    expect(read(laptop.dir(), "total.js")).toBe("laptop\n");
  });

  it("leaves what a set-aside ignore file hid on this side when work moves on", async () => {
    put(laptop.dir(), "video/.gitignore", "out/\n");
    put(laptop.dir(), "video/out/one.mp3", "sound\n");
    await move("phone", { beside: true });
    const shown = await laptop.as(DESKTOP_ORIGIN, "move:preview", "shop");
    expect((shown as { files: string[] }).files).not.toContain("video/out/one.mp3");
    const done = await move("laptop");
    expect(done).toMatchObject({ branch: "feat/total", cleared: true });
    expect(read(laptop.dir(), "video/out/one.mp3")).toBe("sound\n");
    expect(existsSync(join(phone.dir(), "video/out/one.mp3"))).toBe(false);
  });

  it("puts this side's changes back when the move fails after all", async () => {
    put(phone.dir(), "new/file.txt", "phone\n");
    put(laptop.dir(), ".git/info/exclude", "new\n");
    put(laptop.dir(), "new/file.txt", "laptop\n");
    const before = status(laptop.dir());
    await expect(move("phone", { beside: true })).rejects.toMatchObject({ reason: "in-the-way" });
    expect(status(laptop.dir())).toBe(before);
    expect(read(laptop.dir(), "total.js")).toBe("laptop\n");
    expect((await overview(laptop)).kept.some((k) => k.kind === "saved")).toBe(false);
  });

  it("gives commits on both sides a branch each", async () => {
    git(laptop.dir(), "commit", "-qam", "laptop's own");
    git(phone.dir(), "commit", "-qam", "phone's own");
    await expect(move("phone")).rejects.toMatchObject({ reason: "both", text: "newer" });
    const done = await move("phone", { beside: true });
    expect(done).toMatchObject({ branch: "feat/total-from-phone" });
    const tip = (name: string) => git(laptop.dir(), "log", "-1", "--format=%s", name, "--").trim();
    expect(tip("feat/total")).toBe("laptop's own");
    expect(tip("feat/total-from-phone")).toBe("phone's own");
  });

  it("counts set-aside changes on the phone before the copy is removed", async () => {
    put(phone.dir(), "notes.txt", "mine\n");
    await move("laptop", { beside: true });
    git(phone.dir(), "checkout", "-q", "-f", "HEAD");
    git(phone.dir(), "clean", "-qfd");
    const answer = await phone.as(APP, "copy:remove", "shop");
    expect(answer).toMatchObject({ ok: false, reason: "uncommitted", uncommitted: 1 });
  });
});

describe("Claude", () => {
  const claude = (state: WorkAgent["state"], patch: object = {}) =>
    laptop.agents.push({ paneKey: "t1", sessionId: CHAT, cwd: laptop.dir(), state, ...patch });

  it("is waited for, then closed on the side it left", async () => {
    claude("busy");
    await expect(move("laptop")).rejects.toMatchObject({ reason: "busy" });
    laptop.agents[0]!.state = "question";
    await expect(move("laptop")).rejects.toMatchObject({ reason: "question" });
    laptop.agents[0]!.state = "idle";
    expect(await move("laptop")).toMatchObject({ chat: CHAT, open: [] });
    expect(laptop.exited).toEqual([CHAT]);
  });

  it("in another worktree is not waited for", async () => {
    git(laptop.dir(), "worktree", "add", "-q", join(laptop.dir(), ".trees/x"), "main");
    writeFileSync(join(laptop.dir(), ".git/info/exclude"), ".trees\n");
    claude("busy", { cwd: join(laptop.dir(), ".trees/x"), sessionId: "other" });
    expect(await move("laptop")).toMatchObject({ cleared: true });
  });

  it("running outside Jarvis is named, not closed", async () => {
    claude("idle", { paneKey: undefined });
    expect(await move("laptop")).toMatchObject({ open: [CHAT] });
  });
});

describe("what a phone may do", () => {
  it("moves nothing of a Live only project", async () => {
    laptop.level("live");
    await expect(move("laptop")).rejects.toMatchObject({ reason: "no-access" });
    expect(existsSync(join(phone.home, "projects"))).toBe(false);
  });

  it("takes a Read only one, which stays as it is on the laptop and cannot come back", async () => {
    laptop.level("read");
    const before = status(laptop.dir());
    expect(await move("laptop")).toMatchObject({ cleared: false, why: "read-only" });
    expect(status(laptop.dir())).toBe(before);
    await expect(move("phone")).rejects.toMatchObject({ reason: "no-access" });
    expect(status(laptop.dir())).toBe(before);
  });

  it("cannot put back, drop or ask on the laptop, nor land what it did not send", async () => {
    for (const [channel, ...args] of [
      ["move:restore", "shop", "a".repeat(16)],
      ["move:drop", "shop", "a".repeat(16)],
      ["move:ask", [{ project: "shop", to: "phone" }]],
      ["move:cancelAsk", "shop"],
    ] as const) {
      expect(await laptop.as(APP, channel, ...args)).toMatchObject({ reason: "not-allowed" });
    }
    const head = git(laptop.dir(), "rev-parse", "HEAD").trim();
    const input = { id: "a".repeat(16), from: "x", branch: "main", head, work: head };
    expect(await laptop.as(APP, "move:land", "shop", input)).toMatchObject({ reason: "not-found" });
    expect(await laptop.as(APP, "move:land", "shop", { ...input, branch: "--x" })).toMatchObject({
      reason: "invalid",
    });
  });

  it("does nothing before a wrong agreement: files in the way stop it", async () => {
    await move("laptop");
    put(phone.dir(), "new/file.txt", "phone\n");
    put(laptop.dir(), ".git/info/exclude", "new\n");
    put(laptop.dir(), "new/file.txt", "laptop\n");
    await expect(move("phone")).rejects.toMatchObject({ reason: "in-the-way" });
    expect(read(laptop.dir(), "new/file.txt")).toBe("laptop\n");
    expect(read(phone.dir(), "new/file.txt")).toBe("phone\n");
  });
});

describe("asked for at the laptop", () => {
  const ask = (patch: object = {}) =>
    laptop.as(DESKTOP_ORIGIN, "move:ask", [{ project: "shop", to: "phone", ...patch }]);
  const asked = async (origin = APP) =>
    ((await laptop.as(origin, "move:asked")) as unknown as { asks: WorkAsk[] }).asks;

  it("waits for the app, is taken by one, and ends", async () => {
    expect(await ask({ chats: [CHAT] })).toMatchObject({ ok: true });
    laptop.restart();
    const [first] = await asked();
    expect(first).toMatchObject({ project: "shop", to: "phone", chats: [CHAT] });
    expect(await laptop.as(APP, "move:take", first!.id)).toMatchObject({ ok: true });
    const other: Origin = { kind: "remote", deviceId: "ffff0000", deviceName: "Tablet" };
    expect(await asked(other)).toEqual([]);
    expect(await laptop.as(other, "move:take", first!.id)).toMatchObject({ reason: "not-found" });
    await laptop.as(APP, "move:finish", first!.id, { state: "both", text: "dirty" });
    expect((await overview(laptop)).ask).toMatchObject({ state: "both", text: "dirty" });
    await laptop.as(APP, "move:finish", first!.id, { state: "done" });
    expect((await overview(laptop)).ask).toBeNull();
  });

  it("follows the project's level", async () => {
    laptop.level("read");
    expect(await ask({ to: "laptop" })).toMatchObject({ reason: "no-access" });
    laptop.level("live");
    expect(await ask()).toMatchObject({ reason: "no-access" });
  });
});

describe("what runs on the phone", () => {
  const session = {
    project: "shop",
    title: "Write tests for coupons",
    agent: "claude",
    state: "running",
    startedAt: 5,
  };
  const report = (sessions: unknown = [session], origin: Origin = APP) =>
    laptop.as(origin, "move:report", { sessions, projects: ["shop"] });
  const seen = async (at: World, origin: Origin = DESKTOP_ORIGIN) =>
    (await at.as(origin, "move:overview")) as unknown as WorkOverview;

  it("is what the app last said, for whoever is at the laptop only", async () => {
    expect((await seen(laptop)).there).toBeNull();
    expect(await report()).toMatchObject({ ok: true });
    expect((await seen(laptop)).there).toEqual({
      device: "Pixel",
      at: clock,
      sessions: [session],
      projects: ["shop"],
    });
    expect((await seen(laptop, APP)).there).toBeNull();
  });

  it("tells the screens only when something is different", async () => {
    await report();
    const before = laptop.told.length;
    clock += 30_000;
    await report();
    expect(laptop.told).toHaveLength(before);
    expect((await seen(laptop)).there?.at).toBe(clock);
    await report([{ ...session, state: "waiting" }]);
    expect(laptop.told).toHaveLength(before + 1);
  });

  it("is refused from the window, at the phone, and when it is not a report", async () => {
    expect(await report([session], DESKTOP_ORIGIN)).toMatchObject({ reason: "not-allowed" });
    expect(await phone.as(APP, "move:report", { sessions: [], projects: [] })).toMatchObject({
      reason: "not-allowed",
    });
    expect(await report("none")).toMatchObject({ reason: "invalid" });
    expect(await report([{ ...session, state: "done" }])).toMatchObject({ reason: "invalid" });
    expect((await seen(laptop)).there).toBeNull();
  });

  it("comes with the name of the machine that answers", async () => {
    expect((await seen(laptop, APP)).name).toBe("Sam's laptop");
    expect((await seen(phone, APP)).name).toBe("Sam's phone");
  });
});

it("keeps what moved away for two weeks, then lets it go", async () => {
  await move("laptop");
  const refs = () => git(laptop.dir(), "for-each-ref", "refs/jarvis-work/moved/").trim();
  expect(refs()).not.toBe("");
  clock += MOVED_KEPT_MS + 1;
  await move("phone");
  put(laptop.dir(), "readme.md", "again\n");
  await move("laptop");
  expect((await overview(laptop)).kept).toHaveLength(1);
});
