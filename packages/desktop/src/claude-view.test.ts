import { readFileSync } from "node:fs";
import { type PanePrompt, readPanePrompt } from "@jarvis/core";
import type { ExternalAgentProcess } from "@jarvis/platform";
import { describe, expect, it, vi } from "vitest";
import {
  CLAUDE_VIEW_DEBOUNCE_MS,
  CLAUDE_VIEW_OUTPUT_THROTTLE_MS,
  PANE_SESSION_TTL_MS,
  createClaudeViewHandlers,
  createClaudeViewNotifier,
  type ClaudeViewDeps,
} from "./claude-view.js";
import { promptDigest } from "./pane-attention.js";
import type { PaneClaudeSession } from "./pane-claude-session.js";

const PROMPT_SCREEN = [
  "Bash command",
  "  rm -rf build",
  "Do you want to proceed?",
  "❯ 1. Yes",
  "  2. No, and tell Claude what to do differently (esc)",
].join("\n");

const BUSY_SCREEN = ["✻ Crunching… (5m 43s · esc to interrupt)", "", "⏸ plan mode on"].join("\n");

const TRANSCRIPT = [
  { type: "user", message: { role: "user", content: "fix the build" } },
  {
    type: "assistant",
    message: {
      role: "assistant",
      model: "claude-opus-5",
      content: [{ type: "text", text: "On it." }],
    },
  },
]
  .map((record) => JSON.stringify(record))
  .join("\n");

function claudeProcess(overrides: Partial<ExternalAgentProcess> = {}): ExternalAgentProcess {
  return {
    pid: 42,
    agentId: "claude",
    command: "claude",
    cwd: "/repo",
    startedAt: 0,
    terminalPaneKey: "t1",
    foreground: true,
    ...overrides,
  };
}

const SESSION: PaneClaudeSession = {
  paneKey: "t1",
  pid: 42,
  sessionId: "sess-1",
  name: "fix build",
  transcriptPath: "/home/.claude/projects/-repo/sess-1.jsonl",
  cwd: "/repo",
  // What claudeSessionPaths() really returns: the projects root, one level
  // above the project folder that holds the transcript.
  transcriptsDir: "/home/.claude/projects",
  configDir: "/home/.claude",
};

function fakeDeps(overrides: Partial<ClaudeViewDeps> = {}): ClaudeViewDeps {
  return {
    panes: vi.fn(() => [{ paneKey: "t1", exited: false }]),
    scanAgents: vi.fn(async () => [claudeProcess()]),
    lookup: { forProcess: vi.fn(async () => SESSION), retain: vi.fn() },
    readTail: vi.fn(async () => TRANSCRIPT),
    statFile: vi.fn(async () => ({ size: TRANSCRIPT.length, mtimeMs: 1 })),
    now: vi.fn(() => 0),
    notice: vi.fn(),
    screenText: vi.fn(() => ""),
    write: vi.fn(),
    log: vi.fn(),
    follow: vi.fn(),
    forget: vi.fn(),
    ...overrides,
  };
}

describe("createClaudeViewHandlers.view", () => {
  it("is none for an unknown pane, an exited pane, a non-string key and a non-Claude process", async () => {
    const unknown = fakeDeps({ panes: vi.fn(() => [{ paneKey: "other", exited: false }]) });
    expect(await createClaudeViewHandlers(unknown).view("t1")).toEqual({ kind: "none" });

    const exited = fakeDeps({ panes: vi.fn(() => [{ paneKey: "t1", exited: true }]) });
    expect(await createClaudeViewHandlers(exited).view("t1")).toEqual({ kind: "none" });
    expect(exited.scanAgents).not.toHaveBeenCalled();

    expect(await createClaudeViewHandlers(fakeDeps()).view(7)).toEqual({ kind: "none" });

    const notClaude = fakeDeps({
      lookup: { forProcess: vi.fn(async () => undefined), retain: vi.fn() },
    });
    expect(await createClaudeViewHandlers(notClaude).view("t1")).toEqual({ kind: "none" });

    const otherPane = fakeDeps({
      scanAgents: vi.fn(async () => [claudeProcess({ terminalPaneKey: "t2" })]),
    });
    expect(await createClaudeViewHandlers(otherPane).view("t1")).toEqual({ kind: "none" });
    expect(otherPane.lookup.forProcess).not.toHaveBeenCalled();
  });

  it("skips a Claude process sent to the background", async () => {
    const deps = fakeDeps({
      scanAgents: vi.fn(async () => [claudeProcess({ foreground: false })]),
    });
    expect(await createClaudeViewHandlers(deps).view("t1")).toEqual({ kind: "none" });
    expect(deps.lookup.forProcess).not.toHaveBeenCalled();
  });

  it("says that something is asked when it has no card for it, and not over an idle box", async () => {
    const capture = (name: string) =>
      readFileSync(
        new URL(`../../core/src/session/__fixtures__/agent-input/${name}.txt`, import.meta.url),
        "utf8",
      );
    const viewOf = (screen: string) =>
      createClaudeViewHandlers(fakeDeps({ screenText: vi.fn(() => screen) })).view("t1");
    const trust = await viewOf(capture("claude-trust"));
    expect(trust).toMatchObject({ asking: true });
    expect(trust).not.toHaveProperty("prompt");
    const rule = "─".repeat(20);
    for (const idle of [
      capture("claude-idle"),
      `⏺ Do you want to keep it?\n  1. Keep\n  2. Remove\n${rule}\n❯ delete the branch\n${rule}\n  ⏵⏵ auto mode on (shift+tab to cycle)`,
    ]) {
      expect(await viewOf(idle)).not.toHaveProperty("asking");
    }
  });

  it("reads turns, model and title from the transcript and prompt from the screen", async () => {
    const deps = fakeDeps({ screenText: vi.fn(() => PROMPT_SCREEN) });
    const view = await createClaudeViewHandlers(deps).view("t1");
    expect(view).toEqual({
      kind: "claude",
      sessionId: "sess-1",
      title: "fix build",
      model: "claude-opus-5",
      mode: "default",
      turns: [
        { role: "user", text: "fix the build", tools: [] },
        { role: "assistant", text: "On it.", tools: [] },
      ],
      prompt: {
        question: "Do you want to proceed?",
        options: [
          { label: "Yes", keys: "\r" },
          { label: "No, and tell Claude what to do differently (esc)", keys: "\x1b[B\r" },
        ],
      },
    });
    expect(deps.readTail).toHaveBeenCalledWith(SESSION.transcriptPath);
    expect(deps.follow).toHaveBeenCalledWith("t1", {
      dir: "/home/.claude/projects/-repo",
      file: "sess-1.jsonl",
    });
  });

  it("reads mode and the spinner while busy", async () => {
    const deps = fakeDeps({ screenText: vi.fn(() => BUSY_SCREEN) });
    const view = await createClaudeViewHandlers(deps).view("t1");
    expect(view).toMatchObject({ kind: "claude", mode: "plan", working: "Crunching… 5m 43s" });
    expect(view).not.toHaveProperty("prompt");
  });

  it("answers with no turns before Claude has written a transcript", async () => {
    const { transcriptPath: _omit, ...unwritten } = SESSION;
    const deps = fakeDeps({
      lookup: { forProcess: vi.fn(async () => unwritten), retain: vi.fn() },
    });
    const view = await createClaudeViewHandlers(deps).view("t1");
    expect(view).toMatchObject({ kind: "claude", sessionId: "sess-1", turns: [] });
    expect(deps.readTail).not.toHaveBeenCalled();
    // No transcript, so no directory to watch yet: the next view follows.
    expect(deps.follow).not.toHaveBeenCalled();
  });

  it("is none on a read error, logging a category token without the path", async () => {
    const deps = fakeDeps({
      readTail: vi.fn(async () => {
        throw new Error(`ENOENT: ${SESSION.transcriptPath}`);
      }),
    });
    expect(await createClaudeViewHandlers(deps).view("t1")).toEqual({ kind: "none" });
    expect(deps.log).toHaveBeenCalledTimes(1);
    const token = vi.mocked(deps.log).mock.calls[0]?.[0] ?? "";
    expect(token).toBe("claude-view: transcript");
    expect(token).not.toContain("/");
  });

  it("is none when the scan or the lookup rejects", async () => {
    const scan = fakeDeps({
      scanAgents: vi.fn(async () => {
        throw new Error("ps failed");
      }),
    });
    expect(await createClaudeViewHandlers(scan).view("t1")).toEqual({ kind: "none" });
    expect(scan.log).toHaveBeenCalledWith("claude-view: scan");

    const lookup = fakeDeps({
      lookup: {
        forProcess: vi.fn(async () => {
          throw new Error("EACCES /home/.claude/projects");
        }),
        retain: vi.fn(),
      },
    });
    expect(await createClaudeViewHandlers(lookup).view("t1")).toEqual({ kind: "none" });
    expect(lookup.log).toHaveBeenCalledWith("claude-view: lookup");
  });
});

describe("createClaudeViewHandlers.view, caching", () => {
  it("tells the notifier a remote looks at the pane, Claude or not", async () => {
    const deps = fakeDeps({
      lookup: { forProcess: vi.fn(async () => undefined), retain: vi.fn() },
    });
    await createClaudeViewHandlers(deps).view("t1");
    expect(deps.notice).toHaveBeenCalledWith("t1");
  });

  it("reuses the pane's session for the TTL, then scans again", async () => {
    let now = 0;
    const deps = fakeDeps({ now: vi.fn(() => now) });
    const { view } = createClaudeViewHandlers(deps);
    await view("t1");
    now = PANE_SESSION_TTL_MS - 1;
    expect((await view("t1")).kind).toBe("claude");
    expect(deps.scanAgents).toHaveBeenCalledTimes(1);
    expect(deps.lookup.forProcess).toHaveBeenCalledTimes(1);
    now = PANE_SESSION_TTL_MS;
    await view("t1");
    expect(deps.scanAgents).toHaveBeenCalledTimes(2);
  });

  it("caches a none result only within one output-throttle window", async () => {
    let now = 0;
    const deps = fakeDeps({
      now: vi.fn(() => now),
      lookup: { forProcess: vi.fn(async () => undefined), retain: vi.fn() },
    });
    const { view } = createClaudeViewHandlers(deps);
    await view("t1");
    await view("t1");
    expect(deps.scanAgents).toHaveBeenCalledTimes(1);
    // The next throttled output push (Claude just started and drew its
    // screen) must scan again: a none held for the full session TTL left a
    // phone on Term once Claude's screen went quiet.
    now = CLAUDE_VIEW_OUTPUT_THROTTLE_MS;
    await view("t1");
    expect(deps.scanAgents).toHaveBeenCalledTimes(2);
  });

  it("does not cache a session whose transcript is not written yet", async () => {
    const { transcriptPath: _omit, ...unwritten } = SESSION;
    const deps = fakeDeps({
      lookup: { forProcess: vi.fn(async () => unwritten), retain: vi.fn() },
    });
    const { view } = createClaudeViewHandlers(deps);
    await view("t1");
    await view("t1");
    expect(deps.scanAgents).toHaveBeenCalledTimes(2);
  });

  it("transcriptOf gives the pane's own transcript, null before one exists", async () => {
    const { transcriptPath: _omit, ...unwritten } = SESSION;
    const forProcess = vi.fn(async () => unwritten as typeof SESSION);
    const handlers = createClaudeViewHandlers(
      fakeDeps({ lookup: { forProcess, retain: vi.fn() } }),
    );
    expect(await handlers.transcriptOf("t1")).toBeNull();
    forProcess.mockResolvedValue(SESSION);
    expect(await handlers.transcriptOf("t1")).toBe(SESSION.transcriptPath);
  });

  it("transcriptOf keeps the last transcript once the pane's Claude exits", async () => {
    let now = 0;
    const forProcess = vi.fn(async () => SESSION as typeof SESSION | undefined);
    const handlers = createClaudeViewHandlers(
      fakeDeps({ now: vi.fn(() => now), lookup: { forProcess, retain: vi.fn() } }),
    );
    expect(await handlers.transcriptOf("t1")).toBe(SESSION.transcriptPath);
    forProcess.mockResolvedValue(undefined);
    now = PANE_SESSION_TTL_MS;
    expect(await handlers.transcriptOf("t1")).toBe(SESSION.transcriptPath);
    handlers.forgetPane("t1");
    expect(await handlers.transcriptOf("t1")).toBeUndefined();
  });

  it("forgetPane drops the cached session", async () => {
    const deps = fakeDeps();
    const handlers = createClaudeViewHandlers(deps);
    await handlers.view("t1");
    handlers.forgetPane("t1");
    await handlers.view("t1");
    expect(deps.scanAgents).toHaveBeenCalledTimes(2);
  });

  it("re-reads the transcript only when its size or mtime changed", async () => {
    let stat = { size: 10, mtimeMs: 1 };
    const deps = fakeDeps({ statFile: vi.fn(async () => stat) });
    const { view } = createClaudeViewHandlers(deps);
    const first = await view("t1");
    const second = await view("t1");
    expect(second).toEqual(first);
    expect(deps.readTail).toHaveBeenCalledTimes(1);
    stat = { size: 11, mtimeMs: 1 };
    await view("t1");
    expect(deps.readTail).toHaveBeenCalledTimes(2);
    stat = { size: 11, mtimeMs: 2 };
    await view("t1");
    expect(deps.readTail).toHaveBeenCalledTimes(3);
  });

  it("is none when the transcript cannot be stat'd", async () => {
    const deps = fakeDeps({
      statFile: vi.fn(async () => {
        throw new Error("ENOENT /x");
      }),
    });
    expect(await createClaudeViewHandlers(deps).view("t1")).toEqual({ kind: "none" });
    expect(deps.log).toHaveBeenCalledWith("claude-view: transcript");
  });

  it("prunes caches of gone panes and retains only live sessions in the lookup", async () => {
    let panes = [
      { paneKey: "t1", exited: false },
      { paneKey: "t2", exited: false },
    ];
    const other: PaneClaudeSession = {
      ...SESSION,
      paneKey: "t2",
      sessionId: "sess-2",
      transcriptPath: "/home/.claude/projects/-repo/sess-2.jsonl",
    };
    const deps = fakeDeps({
      panes: vi.fn(() => panes),
      scanAgents: vi.fn(async () => [
        claudeProcess(),
        claudeProcess({ pid: 43, terminalPaneKey: "t2" }),
      ]),
      lookup: {
        forProcess: vi.fn(async (process: ExternalAgentProcess) =>
          process.terminalPaneKey === "t2" ? other : SESSION,
        ),
        retain: vi.fn(),
      },
    });
    const { view } = createClaudeViewHandlers(deps);
    await view("t1");
    await view("t2");
    await view("t1"); // Prunes before it looks up, so this call sees both.
    expect(deps.lookup.retain).toHaveBeenLastCalledWith(new Set(["sess-1", "sess-2"]));
    panes = [{ paneKey: "t1", exited: false }];
    await view("t1");
    expect(deps.lookup.retain).toHaveBeenLastCalledWith(new Set(["sess-1"]));
    // t2 came back (a new shell under the same key): scanned afresh.
    panes = [...panes, { paneKey: "t2", exited: false }];
    const scans = vi.mocked(deps.scanAgents).mock.calls.length;
    await view("t2");
    expect(deps.scanAgents).toHaveBeenCalledTimes(scans + 1);
  });
});

describe("createClaudeViewHandlers.view, pane exiting mid-call", () => {
  // The shell exits while the scan or lookup awaits: its exit already ran
  // the notifier's forget, so this follow would re-add a dead pane.
  it("forgets a pane that died before follow, and is none", async () => {
    const panes = vi
      .fn(() => [{ paneKey: "t1", exited: false }])
      .mockReturnValueOnce([{ paneKey: "t1", exited: false }])
      .mockReturnValue([{ paneKey: "t1", exited: true }]);
    const deps = fakeDeps({ panes });
    expect(await createClaudeViewHandlers(deps).view("t1")).toEqual({ kind: "none" });
    expect(deps.follow).toHaveBeenCalledWith("t1", expect.anything());
    expect(deps.forget).toHaveBeenCalledWith("t1");
  });

  it("does not forget a pane that is still live", async () => {
    const deps = fakeDeps();
    expect((await createClaudeViewHandlers(deps).view("t1")).kind).toBe("claude");
    expect(deps.forget).not.toHaveBeenCalled();
  });
});

describe("createClaudeViewHandlers.answer", () => {
  it("is gone, logging a category token, when reading or writing the pane throws", () => {
    const writes = fakeDeps({
      screenText: vi.fn(() => PROMPT_SCREEN),
      write: vi.fn(() => {
        throw new Error("EPIPE /secret/path");
      }),
    });
    expect(createClaudeViewHandlers(writes).answer("t1", 0, "Yes")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(writes.log).toHaveBeenCalledWith("claude-view: answer");
    expect(JSON.stringify(vi.mocked(writes.log).mock.calls)).not.toContain("secret");

    const panes = fakeDeps({
      panes: vi.fn(() => {
        throw new Error("panes");
      }),
    });
    expect(createClaudeViewHandlers(panes).answer("t1", 0, "Yes")).toEqual({
      ok: false,
      reason: "gone",
    });
  });

  it("is changed when the label at that index differs, and writes nothing", () => {
    const deps = fakeDeps({ screenText: vi.fn(() => PROMPT_SCREEN) });
    const { answer } = createClaudeViewHandlers(deps);
    expect(answer("t1", 0, "No")).toEqual({ ok: false, reason: "changed" });
    expect(answer("t1", 5, "Yes")).toEqual({ ok: false, reason: "changed" });
    expect(answer("t1", "0", "Yes")).toEqual({ ok: false, reason: "changed" });
    expect(deps.write).not.toHaveBeenCalled();
  });

  it("is gone when the pane shows no prompt, or the pane is gone", () => {
    const deps = fakeDeps({ screenText: vi.fn(() => BUSY_SCREEN) });
    expect(createClaudeViewHandlers(deps).answer("t1", 0, "Yes")).toEqual({
      ok: false,
      reason: "gone",
    });
    const exited = fakeDeps({
      panes: vi.fn(() => [{ paneKey: "t1", exited: true }]),
      screenText: vi.fn(() => PROMPT_SCREEN),
    });
    expect(createClaudeViewHandlers(exited).answer("t1", 0, "Yes")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(createClaudeViewHandlers(deps).answer(1, 0, "Yes")).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(deps.write).not.toHaveBeenCalled();
    expect(exited.write).not.toHaveBeenCalled();
  });

  it("writes the keys read fresh from the screen on a match", () => {
    const deps = fakeDeps({ screenText: vi.fn(() => PROMPT_SCREEN) });
    const result = createClaudeViewHandlers(deps).answer(
      "t1",
      1,
      "No, and tell Claude what to do differently (esc)",
    );
    expect(result).toEqual({ ok: true });
    expect(deps.write).toHaveBeenCalledWith("t1", "\x1b[B\r");
  });

  it("types nothing for a list in Claude's reply above a draft", () => {
    const rule = "─".repeat(20);
    const screen = `⏺ Do you want to keep it?\n  1. Keep\n  2. Remove\n${rule}\n❯ delete the branch\n${rule}`;
    const deps = fakeDeps({ screenText: vi.fn(() => screen) });
    expect(createClaudeViewHandlers(deps).answer("t1", 0, "Keep")).toMatchObject({ ok: false });
    expect(deps.write).not.toHaveBeenCalled();
  });

  it("moves from another CLI's own pointer", () => {
    const screen = "Do you want to run it?\n  1. Yes\n  2. Always\n› 3. No\nEsc to cancel";
    const deps = fakeDeps({ screenText: vi.fn(() => screen) });
    expect(createClaudeViewHandlers(deps).answer("t1", 0, "Yes")).toEqual({ ok: true });
    expect(deps.write).toHaveBeenCalledWith("t1", "\x1b[A\x1b[A\r");
  });

  it("refuses an answer meant for another command", () => {
    let screen = PROMPT_SCREEN;
    const deps = fakeDeps({ screenText: vi.fn(() => screen) });
    const { answer } = createClaudeViewHandlers(deps);
    const digest = promptDigest(readPanePrompt(screen) as PanePrompt);
    screen = PROMPT_SCREEN.replace("rm -rf build", "rm -rf src");
    expect(answer("t1", 0, "Yes", digest)).toEqual({ ok: false, reason: "changed" });
    expect(deps.write).not.toHaveBeenCalled();
    screen = PROMPT_SCREEN;
    expect(answer("t1", 0, "Yes", digest)).toEqual({ ok: true });
  });
});

describe("createClaudeViewNotifier", () => {
  function harness() {
    let output: ((paneKey: string) => void) | undefined;
    let exit: ((paneKey: string) => void) | undefined;
    const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
    const watchers = new Map<
      string,
      { cb: (file: string | null) => void; onError: () => void; closed: boolean }
    >();
    const emit = vi.fn();
    const deps = {
      onOutput: vi.fn((cb: (paneKey: string) => void) => {
        output = cb;
        return () => {
          output = undefined;
        };
      }),
      onExit: vi.fn((cb: (paneKey: string) => void) => {
        exit = cb;
        return () => {
          exit = undefined;
        };
      }),
      watch: vi.fn((dir: string, cb: (file: string | null) => void, onError: () => void) => {
        const watcher = { cb, onError, closed: false };
        watchers.set(dir, watcher);
        return {
          close: () => {
            watcher.closed = true;
          },
        };
      }),
      schedule: vi.fn((fn: () => void, ms: number) => {
        const timer = { fn, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      }),
      emit,
      log: vi.fn(),
    };
    const notifier = createClaudeViewNotifier(deps);
    const flush = () => {
      for (const timer of timers.splice(0)) if (!timer.cancelled) timer.fn();
    };
    return {
      deps,
      notifier,
      flush,
      timers,
      watchers,
      output: (paneKey: string) => output?.(paneKey),
      exit: (paneKey: string) => exit?.(paneKey),
    };
  }

  it("coalesces three outputs within the window into one emit, at the output throttle", () => {
    const h = harness();
    h.notifier.notice("t1");
    h.output("t1");
    h.output("t1");
    h.output("t1");
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]?.ms).toBe(CLAUDE_VIEW_OUTPUT_THROTTLE_MS);
    expect(CLAUDE_VIEW_OUTPUT_THROTTLE_MS).toBe(1000);
    h.flush();
    expect(h.deps.emit).toHaveBeenCalledTimes(1);
    expect(h.deps.emit).toHaveBeenCalledWith("t1");
    h.output("t1");
    h.flush();
    expect(h.deps.emit).toHaveBeenCalledTimes(2);
  });

  it("pokes one more push for a pane that is noticed, and ignores any other", () => {
    const h = harness();
    h.notifier.poke("t1");
    expect(h.timers).toHaveLength(0);
    h.notifier.notice("t1");
    h.notifier.poke("t1");
    expect(h.timers).toHaveLength(1);
    h.flush();
    expect(h.deps.emit).toHaveBeenCalledWith("t1");
  });

  it("ignores output from a pane no remote looks at and no Claude session runs in", () => {
    const h = harness();
    h.output("t9");
    expect(h.timers).toHaveLength(0);
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    h.output("t1");
    expect(h.timers).toHaveLength(1);
    h.notifier.notice("t2");
    h.exit("t2");
    h.output("t2");
    expect(h.timers).toHaveLength(1);
  });

  it("a transcript change pushes at the short throttle, even with an output push pending", () => {
    const h = harness();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    h.output("t1");
    h.watchers.get("/p")?.cb("a.jsonl");
    expect(h.timers.filter((timer) => !timer.cancelled).map((timer) => timer.ms)).toEqual([
      CLAUDE_VIEW_DEBOUNCE_MS,
    ]);
    expect(CLAUDE_VIEW_DEBOUNCE_MS).toBe(300);
    h.output("t1");
    h.flush();
    expect(h.deps.emit).toHaveBeenCalledTimes(1);
  });

  it("emits per pane, independently", () => {
    const h = harness();
    h.notifier.notice("t1");
    h.notifier.notice("t2");
    h.output("t1");
    h.output("t2");
    h.flush();
    expect(h.deps.emit.mock.calls).toEqual([["t1"], ["t2"]]);
  });

  it("emits when a followed pane's transcript changes, and only for that file", () => {
    const h = harness();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    h.notifier.follow("t2", { dir: "/p", file: "b.jsonl" });
    expect(h.deps.watch).toHaveBeenCalledTimes(1);
    h.watchers.get("/p")?.cb("a.jsonl");
    h.flush();
    expect(h.deps.emit.mock.calls).toEqual([["t1"]]);
    h.watchers.get("/p")?.cb("c.jsonl");
    h.flush();
    expect(h.deps.emit).toHaveBeenCalledTimes(1);
  });

  it("closes a directory's watch once no pane follows it, and on stop", () => {
    const h = harness();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    h.exit("t1");
    expect(h.watchers.get("/p")?.closed).toBe(true);
    h.notifier.follow("t2", { dir: "/q", file: "b.jsonl" });
    h.output("t2");
    h.notifier.stop();
    expect(h.watchers.get("/q")?.closed).toBe(true);
    expect(h.timers[0]?.cancelled).toBe(true);
    h.output("t2");
    expect(h.deps.emit).not.toHaveBeenCalled();
  });

  it("survives a watch that throws, retrying on the next follow", () => {
    const h = harness();
    h.deps.watch.mockImplementationOnce(() => {
      throw new Error("ENOENT /p");
    });
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    expect(h.deps.log).toHaveBeenCalledWith("claude-view: watch");
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    expect(h.deps.watch).toHaveBeenCalledTimes(2);
  });

  // fs.watch emits "error" when its directory goes (a project deleted and
  // recreated): that watch is dead, and the next view must watch again.
  it("drops a watch that errored, so the next follow watches again", () => {
    const h = harness();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    h.watchers.get("/p")?.onError();
    expect(h.watchers.get("/p")?.closed).toBe(true);
    expect(h.deps.log).toHaveBeenCalledWith("claude-view: watch-error");
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    expect(h.deps.watch).toHaveBeenCalledTimes(2);
    h.watchers.get("/p")?.cb("a.jsonl");
    h.flush();
    expect(h.deps.emit).toHaveBeenCalledWith("t1");
  });

  it("an old watch's late error does not drop its replacement", () => {
    const h = harness();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    const first = h.watchers.get("/p");
    first?.onError();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    first?.onError();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    expect(h.deps.watch).toHaveBeenCalledTimes(2);
  });

  it("forget drops a pane's follow and closes its unused watch", () => {
    const h = harness();
    h.notifier.follow("t1", { dir: "/p", file: "a.jsonl" });
    h.notifier.forget("t1");
    expect(h.watchers.get("/p")?.closed).toBe(true);
  });
});
