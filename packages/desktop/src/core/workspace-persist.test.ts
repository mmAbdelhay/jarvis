import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { WorkspaceState, WorkspaceTab } from "@jarvis/core";
import {
  RESTORED_SEPARATOR,
  createNodeWorkspaceFs,
  createWorkspaceSaver,
  restoredScreen,
  restoreWorkspace,
  type Clock,
  type WorkspaceFs,
  type WorkspaceRestoreDeps,
} from "./workspace-persist.js";
import { TabHost } from "./tab-host.js";

function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const ops: string[] = [];
  const fs: WorkspaceFs = {
    mkdir: () => {},
    readFile: (path) => files.get(path),
    writeFile: (path, data) => {
      ops.push(`write ${path}`);
      files.set(path, data);
    },
    createExclusive: (path, data) => {
      if (files.has(path)) return false;
      files.set(path, data);
      return true;
    },
    rename: (from, to) => {
      ops.push(`rename ${from} ${to}`);
      files.set(to, files.get(from) ?? "");
      files.delete(from);
    },
    readdir: (dir) =>
      [...files.keys()].filter((p) => dirname(p) === join(dir)).map((p) => basename(p)),
    rm: (path) => {
      files.delete(path);
    },
  };
  return { fs, files, ops };
}

function fakeClock() {
  let pending: (() => void)[] = [];
  let time = 1000;
  const clock: Clock = {
    now: () => time,
    setTimeout: (fn) => {
      pending.push(fn);
      return fn;
    },
    clearTimeout: (handle) => {
      pending = pending.filter((fn) => fn !== handle);
    },
  };
  return {
    clock,
    pendingCount: () => pending.length,
    advance: (ms: number) => {
      time += ms;
    },
    fire: () => {
      const fns = pending;
      pending = [];
      for (const fn of fns) fn();
    },
  };
}

function tab(overrides: Partial<WorkspaceTab>): WorkspaceTab {
  return {
    id: "t",
    project: "acme",
    url: "https://example.com",
    kind: "web",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: undefined,
    hasPlayingVideo: false,
    pageFullscreen: false,
    suspended: false,
    ...overrides,
  };
}

const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const DIR = "/state";
const STATE = join(DIR, "workspace.json");

describe("createWorkspaceSaver", () => {
  function setup(state: () => WorkspaceState) {
    const mem = memoryFs();
    const clock = fakeClock();
    const saver = createWorkspaceSaver({
      fs: mem.fs,
      dir: DIR,
      clock: clock.clock,
      state,
      restorable: () => true,
      terminalInfo: () => ({ scrollback: "out\n" }),
      log: () => {},
    });
    saver.start();
    return { mem, clock, saver };
  }

  it("coalesces five rapid changes into one write", () => {
    let n = 0;
    const { mem, clock, saver } = setup(() => ({
      tabs: [tab({ id: "a", title: `t${n}` })],
      activeTabId: "a",
    }));
    for (n = 0; n < 5; n++) saver.schedule();
    expect(clock.pendingCount()).toBe(1);
    clock.fire();
    expect(mem.ops.filter((op) => op.startsWith(`rename`) && op.endsWith(STATE))).toHaveLength(1);
    expect(JSON.parse(mem.files.get(STATE) ?? "").tabs[0].title).toBe("t5");
  });

  it("writes through a temp file and renames it into place", () => {
    const { mem, saver } = setup(() => ({ tabs: [tab({ id: "a" })], activeTabId: "a" }));
    saver.flushSync();
    expect(mem.ops).toContain(`write ${STATE}.tmp`);
    expect(mem.ops).toContain(`rename ${STATE}.tmp ${STATE}`);
    expect(mem.files.has(`${STATE}.tmp`)).toBe(false);
  });

  it("flushSync writes the latest state without waiting for the timer", () => {
    let title = "old";
    const { mem, saver } = setup(() => ({ tabs: [tab({ id: "a", title })], activeTabId: "a" }));
    saver.schedule();
    title = "latest";
    saver.flushSync();
    expect(JSON.parse(mem.files.get(STATE) ?? "").tabs[0].title).toBe("latest");
  });

  it("stores scrollback in a sibling file and removes stale ones", () => {
    let tabs = [
      tab({ id: "a", kind: "terminal", url: "" }),
      tab({ id: "b", kind: "terminal", url: "" }),
    ];
    const { mem, saver } = setup(() => ({ tabs, activeTabId: "a" }));
    saver.flushSync();
    const scrollbacks = () => [...mem.files.keys()].filter((f) => f.includes("scrollback-"));
    expect(scrollbacks()).toHaveLength(2);
    expect(mem.files.get(scrollbacks()[0] ?? "")).toBe("out\n");
    mem.files.set(join(DIR, "scrollback-9-00000000.txt.tmp"), "crash leftover");
    tabs = tabs.slice(0, 1);
    saver.flushSync();
    expect(scrollbacks()).toHaveLength(1);
    expect(mem.files.has(join(DIR, "scrollback-9-00000000.txt.tmp"))).toBe(false);
  });

  it("ignores everything before start and after dispose", () => {
    const mem = memoryFs();
    const clock = fakeClock();
    const saver = createWorkspaceSaver({
      fs: mem.fs,
      dir: DIR,
      clock: clock.clock,
      state: () => ({ tabs: [tab({ id: "a" })], activeTabId: "a" }),
      restorable: () => true,
      terminalInfo: () => undefined,
      log: () => {},
    });
    saver.flushSync();
    expect(mem.ops).toHaveLength(0);
    saver.start();
    saver.dispose();
    saver.flushSync();
    expect(mem.ops).toHaveLength(0);
  });
});

describe("restoreWorkspace", () => {
  function file(tabs: unknown[], active: number | null = 0, version = 1): string {
    return JSON.stringify({ version, savedAt: 1, active, tabs });
  }

  function setup(contents: string | undefined, over: Partial<WorkspaceRestoreDeps> = {}) {
    const mem = memoryFs(contents === undefined ? {} : { [STATE]: contents });
    const host = new TabHost();
    const opened: { project: string; cwd: string }[] = [];
    const seeded: { id: string; text: string }[] = [];
    const typed: string[] = [];
    const logs: string[] = [];
    const deps: WorkspaceRestoreDeps = {
      fs: mem.fs,
      dir: DIR,
      now: () => 5000,
      projects: { acme: "/p/acme" },
      home: "/home/u",
      tabs: host,
      openTerminal: (project, cwd) => {
        opened.push({ project, cwd });
        return host.openTerminal(project);
      },
      seedScrollback: (id, text) => seeded.push({ id, text }),
      sendInput: (_id, data) => typed.push(data),
      directoryExists: async (path) => path === "/p/acme" || path === "/work",
      fileExists: () => true,
      resumeCommand: (session) =>
        session.agentId === "claude" ? `claude --resume ${session.sessionId}` : undefined,
      log: (m) => logs.push(m),
      ...over,
    };
    return { mem, host, deps, opened, seeded, typed, logs };
  }

  const web = (url: string, extra = {}) => ({
    project: "acme",
    kind: "web",
    url,
    title: url,
    ...extra,
  });

  it("restores hosted tabs suspended, in order, and loads only the active one", async () => {
    const t = setup(
      file(
        [
          web("https://a.example", { order: 0, customTitle: "A!" }),
          {
            project: "acme",
            kind: "editor",
            url: "http://127.0.0.1:9",
            title: "E",
            order: 1,
            detail: "ui",
          },
          web("https://c.example", { order: 2 }),
        ],
        1,
      ),
    );
    await restoreWorkspace(t.deps);
    const state = t.host.state();
    expect(state.tabs.map((x) => x.url)).toEqual([
      "https://a.example",
      "http://127.0.0.1:9",
      "https://c.example",
    ]);
    expect(state.tabs[0]?.customTitle).toBe("A!");
    expect(state.tabs[1]?.detail).toBe("ui");
    expect(state.activeTabId).toBe(state.tabs[1]?.id);
    // Activation starts the resume of the active tab only.
    await new Promise((r) => setTimeout(r, 0));
    const after = t.host.state().tabs.map((x) => x.suspended);
    expect(after).toEqual([true, false, true]);
  });

  it("drops tabs whose project is gone", async () => {
    const t = setup(
      file([
        web("https://a.example", { order: 0 }),
        { ...web("https://b.example", { order: 1 }), project: "gone" },
      ]),
    );
    expect(await restoreWorkspace(t.deps)).toBe(1);
    expect(t.host.state().tabs).toHaveLength(1);
  });

  it("starts empty on corrupt JSON or an unknown version, logging, never throwing", async () => {
    for (const text of ["{oops", file([web("https://a", { order: 0 })], 0, 99)]) {
      const t = setup(text);
      expect(await restoreWorkspace(t.deps)).toBe(0);
      expect(t.host.state().tabs).toHaveLength(0);
      expect(t.logs).toHaveLength(1);
    }
    const none = setup(undefined);
    expect(await restoreWorkspace(none.deps)).toBe(0);
    expect(none.logs).toHaveLength(0);
  });

  const term = (terminal: unknown, extra = {}) => ({
    project: "acme",
    kind: "terminal",
    url: "",
    title: "",
    order: 0,
    terminal,
    ...extra,
  });

  it("falls back to the project root when the saved cwd is gone", async () => {
    const t = setup(file([term({ cwd: "/missing" })]));
    await restoreWorkspace(t.deps);
    expect(t.opened).toEqual([{ project: "acme", cwd: "/p/acme" }]);
  });

  it("falls back to home when the project root is gone too", async () => {
    const t = setup(file([term({ cwd: "/missing" })]), { directoryExists: async () => false });
    await restoreWorkspace(t.deps);
    expect(t.opened[0]?.cwd).toBe("/home/u");
  });

  it("seeds scrollback and the separator, then types the resume command", async () => {
    const t = setup(
      file([
        term(
          {
            cwd: "/work",
            scrollback: "scrollback-0-aaaaaaaa.txt",
            session: { sessionId: "abc", agentId: "claude", cwd: "/work" },
          },
          { customTitle: "Build" },
        ),
      ]),
    );
    t.mem.files.set(join(DIR, "scrollback-0-aaaaaaaa.txt"), "old output\n");
    await restoreWorkspace(t.deps);
    // The resumed session reprints its conversation: only the separator.
    expect(t.seeded[0]?.text).toBe(RESTORED_SEPARATOR);
    expect(t.typed).toEqual(["claude --resume abc\r"]);
    expect(t.host.state().tabs[0]?.customTitle).toBe("Build");
  });

  it("resumes one conversation in one terminal only; the second is a shell with its old text", async () => {
    const session = { sessionId: "abc", agentId: "claude", cwd: "/work" };
    const t = setup(
      file([
        term({ cwd: "/work", session }),
        term({ cwd: "/p/acme", scrollback: "scrollback-1-bbbbbbbb.txt", session }),
        term({ cwd: "/work", session: { ...session, sessionId: "def" } }),
      ]),
    );
    t.mem.files.set(join(DIR, "scrollback-1-bbbbbbbb.txt"), "old output\n");
    await restoreWorkspace(t.deps);
    expect(t.typed).toEqual(["claude --resume abc\r", "claude --resume def\r"]);
    expect(t.opened.map((o) => o.cwd)).toEqual(["/work", "/p/acme", "/work"]);
    expect(t.seeded[1]?.text).toBe(`old output\r\n${RESTORED_SEPARATOR}`);
  });

  it("replays the saved scrollback for a plain shell, with the separator", async () => {
    const t = setup(file([term({ cwd: "/work", scrollback: "scrollback-0-aaaaaaaa.txt" })]));
    t.mem.files.set(join(DIR, "scrollback-0-aaaaaaaa.txt"), "old output\n");
    await restoreWorkspace(t.deps);
    expect(t.seeded[0]?.text).toBe(`old output\r\n${RESTORED_SEPARATOR}`);
    expect(t.typed).toEqual([]);
  });

  it("puts the sidebar and plan panel back as they were", async () => {
    const t = setup(file([term({ cwd: "/work", explorerOpen: false, planOpen: true })]), {});
    await restoreWorkspace(t.deps);
    expect(t.host.state().tabs[0]).toMatchObject({ explorerOpen: false, planOpen: true });
  });

  it("puts the vertical layout's sidebar choice back", async () => {
    const t = setup(file([term({ cwd: "/work", explorerOpenVertical: true })]), {});
    await restoreWorkspace(t.deps);
    expect(t.host.state().tabs[0]).toMatchObject({ explorerOpenVertical: true });
  });

  it("restores a plain shell when the session's agent no longer exists", async () => {
    const t = setup(
      file([
        term({ cwd: "/work", session: { sessionId: "abc", agentId: "removed", cwd: "/work" } }),
      ]),
    );
    await restoreWorkspace(t.deps);
    expect(t.opened).toHaveLength(1);
    expect(t.typed).toEqual([]);
  });

  it("does not resume when Claude's own directory is unknown or gone", async () => {
    for (const session of [
      { sessionId: "abc", agentId: "claude" },
      { sessionId: "abc", agentId: "claude", cwd: "/missing" },
    ]) {
      const t = setup(file([term({ cwd: "/work", session })]));
      await restoreWorkspace(t.deps);
      expect(t.typed).toEqual([]);
      expect(t.opened[0]?.cwd).toBe("/work");
    }
  });

  it("starts the shell in Claude's directory, not the shell's, when resuming", async () => {
    const t = setup(
      file([
        term({ cwd: "/p/acme", session: { sessionId: "abc", agentId: "claude", cwd: "/work" } }),
      ]),
    );
    const resumed: string[] = [];
    await restoreWorkspace({
      ...t.deps,
      onResumed: (_id, session) => resumed.push(session.sessionId),
    });
    expect(t.opened).toEqual([{ project: "acme", cwd: "/work" }]);
    expect(resumed).toEqual(["abc"]);
  });

  it("does not resume a session whose transcript is gone", async () => {
    const t = setup(
      file([
        term({
          cwd: "/work",
          session: { sessionId: "abc", agentId: "claude", transcriptPath: "/x", cwd: "/work" },
        }),
      ]),
      { fileExists: () => false },
    );
    await restoreWorkspace(t.deps);
    expect(t.typed).toEqual([]);
  });

  it("recreates api and docker tabs", async () => {
    const t = setup(
      file([
        { project: "acme", kind: "api", url: "", title: "", order: 0 },
        { project: "acme", kind: "docker", url: "", title: "", order: 1 },
      ]),
    );
    await restoreWorkspace(t.deps);
    expect(t.host.state().tabs.map((x) => x.kind)).toEqual(["api", "docker"]);
  });

  it("activates the first restored tab when the saved active one is gone, and it loads", async () => {
    const t = setup(
      file(
        [
          { ...web("https://gone.example", { order: 0 }), project: "gone" },
          web("https://a.example", { order: 1 }),
          web("https://b.example", { order: 2 }),
        ],
        0,
      ),
    );
    await restoreWorkspace(t.deps);
    const state = t.host.state();
    expect(state.activeTabId).toBe(state.tabs[0]?.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(t.host.state().tabs.map((x) => x.suspended)).toEqual([false, true]);
  });

  it("activates the first restored tab when none was active", async () => {
    const t = setup(
      file([web("https://a.example", { order: 0 }), web("https://b.example", { order: 1 })], null),
    );
    await restoreWorkspace(t.deps);
    expect(t.host.state().activeTabId).toBe(t.host.state().tabs[0]?.id);
  });

  it("refuses a restored address the address bar would refuse", async () => {
    const t = setup(
      file([web("javascript:alert(1)", { order: 0 }), web("https://ok.example", { order: 1 })]),
    );
    expect(await restoreWorkspace(t.deps)).toBe(1);
    expect(t.host.state().tabs.map((x) => x.url)).toEqual(["https://ok.example"]);
  });

  it("sets an unreadable file aside and keeps only the newest three", async () => {
    const t = setup("{oops");
    for (const at of [1, 2, 3]) t.mem.files.set(`${STATE}.bad-${at}`, "old");
    await restoreWorkspace(t.deps);
    expect(t.mem.files.has(STATE)).toBe(false);
    expect(t.mem.files.get(`${STATE}.bad-5000`)).toBe("{oops");
    expect([...t.mem.files.keys()].filter((f) => f.includes(".bad-")).sort()).toEqual([
      `${STATE}.bad-2`,
      `${STATE}.bad-3`,
      `${STATE}.bad-5000`,
    ]);
  });

  it("sets an unknown-version file aside too", async () => {
    const t = setup(file([web("https://a", { order: 0 })], 0, 99));
    await restoreWorkspace(t.deps);
    expect(t.mem.files.has(`${STATE}.bad-5000`)).toBe(true);
  });

  it("restores a screen with no cursor movement or mode change in it", async () => {
    const t = setup(file([term({ scrollback: "scrollback-0-aaaaaaaa.txt" })]));
    t.mem.files.set(
      join(DIR, "scrollback-0-aaaaaaaa.txt"),
      "$ ls\n\x1b]52;c;AAAA\x07\x1b[?1049h\x1b[2J\x1b[6n\x1b[31mfile\x1b[0m\n",
    );
    await restoreWorkspace(t.deps);
    const text = t.seeded[0]?.text ?? "";
    expect(text.replace(SGR, "")).not.toContain("\x1b");
    expect(text.endsWith(RESTORED_SEPARATOR)).toBe(true);
  });
});

describe("restoredScreen", () => {
  it("is plain text and colour only, ending on a fresh line", () => {
    const text = restoredScreen("a\nb");
    expect(text.replace(SGR, "")).toBe("a\r\nb\r\n── restored · previous session ended ──\r\n");
    expect(RESTORED_SEPARATOR).not.toContain("?1049");
    expect(RESTORED_SEPARATOR).not.toContain("?1047");
  });
});

describe("saver refresh path", () => {
  it("awaits the terminal refresh before the debounced write", async () => {
    const mem = memoryFs();
    const clock = fakeClock();
    const order: string[] = [];
    const saver = createWorkspaceSaver({
      fs: mem.fs,
      dir: DIR,
      clock: clock.clock,
      state: () => {
        order.push("state");
        return { tabs: [tab({ id: "a" })], activeTabId: "a" };
      },
      restorable: () => true,
      terminalInfo: () => undefined,
      refreshTerminals: async () => {
        order.push("refresh");
      },
      log: () => {},
    });
    saver.start();
    saver.schedule();
    clock.fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(["refresh", "state"]);
    expect(mem.files.has(STATE)).toBe(true);
  });
});

describe("createNodeWorkspaceFs", () => {
  it("creates a private directory and private files", () => {
    const root = mkdtempSync(join(tmpdir(), "ws-fs-"));
    try {
      const fs = createNodeWorkspaceFs();
      const dir = join(root, "workspace");
      fs.mkdir(dir);
      fs.writeFile(join(dir, "a.txt"), "x");
      // Windows has no POSIX permission bits: the mode it reports is fixed.
      if (process.platform !== "win32") {
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(join(dir, "a.txt")).mode & 0o777).toBe(0o600);
      }
      expect(fs.createExclusive(join(dir, "b"), "1")).toBe(true);
      expect(fs.createExclusive(join(dir, "b"), "2")).toBe(false);
      expect(readdirSync(dir).sort()).toEqual(["a.txt", "b"]);
      writeFileSync(join(dir, "c"), "x");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
