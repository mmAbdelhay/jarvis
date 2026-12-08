import { describe, expect, it } from "vitest";
import type { WorkspaceState, WorkspaceTab } from "@jarvis/core";
import {
  RESTORED_SEPARATOR,
  createWorkspaceSaver,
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
    rename: (from, to) => {
      ops.push(`rename ${from} ${to}`);
      files.set(to, files.get(from) ?? "");
      files.delete(from);
    },
    readdir: (dir) =>
      [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
    rm: (path) => {
      files.delete(path);
    },
  };
  return { fs, files, ops };
}

function fakeClock() {
  let pending: (() => void) | undefined;
  const clock: Clock = {
    now: () => 1000,
    setTimeout: (fn) => {
      pending = fn;
      return fn;
    },
    clearTimeout: () => {
      pending = undefined;
    },
  };
  return {
    clock,
    fire: () => {
      const fn = pending;
      pending = undefined;
      fn?.();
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

const DIR = "/state";
const STATE = `${DIR}/workspace.json`;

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
    expect(mem.files.get(`${DIR}/scrollback-1.txt`)).toBe("out\n");
    tabs = tabs.slice(0, 1);
    saver.flushSync();
    expect(mem.files.has(`${DIR}/scrollback-1.txt`)).toBe(false);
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
    const mem = memoryFs(
      contents === undefined ? {} : { [STATE]: contents, ...(over.fs ? {} : {}) },
    );
    const host = new TabHost();
    const opened: { project: string; cwd: string }[] = [];
    const seeded: { id: string; text: string }[] = [];
    const typed: string[] = [];
    const logs: string[] = [];
    const deps: WorkspaceRestoreDeps = {
      fs: mem.fs,
      dir: DIR,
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
            scrollback: "scrollback-0.txt",
            session: { sessionId: "abc", agentId: "claude" },
          },
          { customTitle: "Build" },
        ),
      ]),
    );
    t.mem.files.set(`${DIR}/scrollback-0.txt`, "old output\n");
    await restoreWorkspace(t.deps);
    expect(t.seeded[0]?.text).toBe(`old output\n${RESTORED_SEPARATOR}`);
    expect(t.typed).toEqual(["claude --resume abc\r"]);
    expect(t.host.state().tabs[0]?.customTitle).toBe("Build");
  });

  it("restores a plain shell when the session's agent no longer exists", async () => {
    const t = setup(
      file([term({ cwd: "/work", session: { sessionId: "abc", agentId: "removed" } })]),
    );
    await restoreWorkspace(t.deps);
    expect(t.opened).toHaveLength(1);
    expect(t.typed).toEqual([]);
  });

  it("does not resume when the shell could not start in the saved directory", async () => {
    const t = setup(
      file([term({ cwd: "/missing", session: { sessionId: "abc", agentId: "claude" } })]),
    );
    await restoreWorkspace(t.deps);
    expect(t.typed).toEqual([]);
  });

  it("does not resume a session whose transcript is gone", async () => {
    const t = setup(
      file([
        term({
          cwd: "/work",
          session: { sessionId: "abc", agentId: "claude", transcriptPath: "/x" },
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
});
