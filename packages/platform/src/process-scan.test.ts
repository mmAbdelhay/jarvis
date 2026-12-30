import { describe, expect, it, vi } from "vitest";
import {
  commandBasename,
  isAgentServiceCommand,
  listAgentProcesses,
  parseEtime,
  parseLsofCwd,
  parsePsOutput,
  type ProcessScanDeps,
  transcriptsForProcesses,
} from "./process-scan.js";

const AGENTS = [
  { id: "claude", command: "claude" },
  { id: "codex", command: "/opt/homebrew/bin/codex" },
];

describe("parsePsOutput", () => {
  it("parses pid, ppid, etime and the full command line", () => {
    const text = "  1234   1   01:02:03 /opt/homebrew/bin/claude --resume abc\n";
    expect(parsePsOutput(text)).toEqual([
      { pid: 1234, ppid: 1, etime: "01:02:03", command: "/opt/homebrew/bin/claude --resume abc" },
    ]);
  });

  it("parses several lines and skips blank ones", () => {
    const text = ["  1   0     10:00 /sbin/launchd", "", "  99  1   00:05 claude"].join("\n");
    expect(parsePsOutput(text)).toEqual([
      { pid: 1, ppid: 0, etime: "10:00", command: "/sbin/launchd" },
      { pid: 99, ppid: 1, etime: "00:05", command: "claude" },
    ]);
  });

  it("ignores a line that is not pid/ppid/etime/command", () => {
    expect(parsePsOutput("garbage\n")).toEqual([]);
  });

  it("parses pgid, tpgid and stat when ps gives them (tpgid -1 off a tty)", () => {
    const text = [
      "96359   600 96359 96359 S+     00:05 claude --resume abc",
      "  950   500   950    -1 Ss     00:09 claude -p hello",
    ].join("\n");
    expect(parsePsOutput(text)).toEqual([
      {
        pid: 96359,
        ppid: 600,
        pgid: 96359,
        tpgid: 96359,
        stat: "S+",
        etime: "00:05",
        command: "claude --resume abc",
      },
      {
        pid: 950,
        ppid: 500,
        pgid: 950,
        tpgid: -1,
        stat: "Ss",
        etime: "00:09",
        command: "claude -p hello",
      },
    ]);
  });
});

describe("commandBasename", () => {
  it("strips a directory from the first token", () => {
    expect(commandBasename("/opt/homebrew/bin/claude --resume abc")).toBe("claude");
  });

  it("leaves a bare command alone", () => {
    expect(commandBasename("codex")).toBe("codex");
  });

  it("never returns an argument", () => {
    expect(commandBasename("claude --print secret-prompt")).toBe("claude");
  });
});

describe("parseEtime", () => {
  const now = Date.parse("2026-09-20T12:00:00Z");

  it("parses mm:ss", () => {
    expect(parseEtime("05:30", now)).toBe(now - (5 * 60 + 30) * 1000);
  });

  it("parses hh:mm:ss", () => {
    expect(parseEtime("01:02:03", now)).toBe(now - ((1 * 60 + 2) * 60 + 3) * 1000);
  });

  it("parses d-hh:mm:ss", () => {
    expect(parseEtime("2-01:02:03", now)).toBe(now - (((2 * 24 + 1) * 60 + 2) * 60 + 3) * 1000);
  });

  it("returns null for unparseable text", () => {
    expect(parseEtime("not-a-time", now)).toBeNull();
  });
});

describe("parseLsofCwd", () => {
  it("maps each pid block's n line to that pid's cwd", () => {
    const text = [
      "p1234",
      "fcwd",
      "n/Users/u/projects/jarvis",
      "p5678",
      "fcwd",
      "n/Users/u/acme",
    ].join("\n");
    expect(parseLsofCwd(text)).toEqual(
      new Map([
        [1234, "/Users/u/projects/jarvis"],
        [5678, "/Users/u/acme"],
      ]),
    );
  });

  it("returns an empty map for empty output", () => {
    expect(parseLsofCwd("")).toEqual(new Map());
  });
});

describe("isAgentServiceCommand", () => {
  const CLAUDE = { command: "claude", vendor: "anthropic" as const };
  const CODEX = { command: "/opt/homebrew/bin/codex", vendor: "openai" as const };

  it("reads codex's app-server and mcp-server as services, not sessions", () => {
    expect(isAgentServiceCommand(CODEX, "codex app-server --listen unix:// --managed-daemon")).toBe(
      true,
    );
    expect(
      isAgentServiceCommand(CODEX, "/opt/homebrew/bin/codex app-server daemon pid-update-loop"),
    ).toBe(true);
    expect(isAgentServiceCommand(CODEX, "codex mcp-server")).toBe(true);
  });

  it("reads claude's mcp subcommand as a service, after leading flags too", () => {
    expect(isAgentServiceCommand(CLAUDE, "claude mcp serve")).toBe(true);
    expect(isAgentServiceCommand(CLAUDE, "claude --debug mcp serve")).toBe(true);
  });

  it("keeps an interactive or resumed agent", () => {
    expect(isAgentServiceCommand(CLAUDE, "claude")).toBe(false);
    expect(isAgentServiceCommand(CLAUDE, "claude --resume abc")).toBe(false);
    expect(isAgentServiceCommand(CODEX, "codex")).toBe(false);
    expect(isAgentServiceCommand(CODEX, "codex resume")).toBe(false);
  });

  it("keys each subcommand to its own agent, whatever its id or command is called", () => {
    // `mcp` is claude's service; for codex it is the config subcommand.
    expect(isAgentServiceCommand(CODEX, "codex mcp list")).toBe(false);
    expect(isAgentServiceCommand(CLAUDE, "claude app-server")).toBe(false);
    // A wrapper command still names its vendor's subcommands.
    expect(
      isAgentServiceCommand({ command: "claude-acme", vendor: "anthropic" }, "claude-acme mcp"),
    ).toBe(true);
    // No vendor: the command's own name decides.
    expect(isAgentServiceCommand({ command: "codex" }, "codex app-server")).toBe(true);
    expect(isAgentServiceCommand({ command: "aider" }, "aider mcp")).toBe(false);
  });
});

describe("transcriptsForProcesses", () => {
  const proc = (pid: number, agentId: string, cwd: string | null) => ({
    pid,
    agentId,
    command: agentId,
    cwd,
    startedAt: 0,
  });

  it("prefers the pid's own transcript, then the directory's, and gives a shared directory none", async () => {
    const found = await transcriptsForProcesses(
      [
        proc(1, "claude", "/p/a"), // pid link
        proc(2, "claude", "/p/b"), // alone in /p/b: directory guess
        proc(3, "claude", "/p/c"), // shares /p/c with 4, no pid link: none
        proc(4, "claude", "/p/c"),
        proc(5, "codex", "/p/c"), // same dir, other agent: still alone
        proc(6, "claude", null), // no cwd, no pid link: none
      ],
      {
        byPid: async (_agentId, pid) => (pid === 1 ? "pid-1" : null),
        latestInDir: async (agentId, cwd) => `${agentId}@${cwd}`,
      },
    );

    expect(found).toEqual(
      new Map([
        [1, { transcript: "pid-1", by: "pid" }],
        [2, { transcript: "claude@/p/b", by: "dir" }],
        [5, { transcript: "codex@/p/c", by: "dir" }],
      ]),
    );
  });

  it("transcriptsForProcesses marks byPid as pid and latestInDir as dir", async () => {
    const found = await transcriptsForProcesses(
      [proc(1, "claude", "/p/a"), proc(2, "claude", "/p/b")],
      {
        byPid: async (_agentId, pid) => (pid === 1 ? "t1" : null),
        latestInDir: async () => "t2",
      },
    );
    expect(found.get(1)?.by).toBe("pid");
    expect(found.get(2)?.by).toBe("dir");
  });
});

describe("listAgentProcesses", () => {
  const now = Date.parse("2026-09-20T12:00:00Z");

  function deps(overrides: Partial<ProcessScanDeps> = {}): ProcessScanDeps {
    return {
      exec: async () => ({ code: 0, stdout: "" }),
      platform: "darwin",
      agents: AGENTS,
      ownedPids: () => new Set(),
      // Distinct from the pid-1 "launchd"/init row several fixtures below
      // use for an unrelated, ordinarily reparented process — a real
      // Jarvis process is never pid 1, and the "own process tree" test
      // below overrides this to exercise that walk specifically.
      jarvisPid: 99999,
      now: () => now,
      ...overrides,
    };
  }

  it("returns [] on Windows without running anything", async () => {
    const calls: string[] = [];
    const result = await listAgentProcesses(
      deps({
        platform: "win32",
        exec: async (command) => {
          calls.push(command);
          return { code: 0, stdout: "" };
        },
      }),
    );
    expect(result).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("finds a claude process outside Jarvis, with its cwd resolved", async () => {
    const psOut = [
      "   1   0   10:00 /sbin/launchd",
      "1234   1   00:05 /opt/homebrew/bin/claude --resume abc",
    ].join("\n");
    const lsofOut = ["p1234", "fcwd", "n/Users/u/projects/acme"].join("\n");
    const result = await listAgentProcesses(
      deps({
        exec: async (command, args) => {
          if (command === "ps") return { code: 0, stdout: psOut };
          if (command === "lsof") {
            expect(args).toContain("1234");
            return { code: 0, stdout: lsofOut };
          }
          throw new Error(`unexpected command ${command}`);
        },
      }),
    );
    expect(result).toEqual([
      {
        pid: 1234,
        agentId: "claude",
        command: "claude",
        cwd: "/Users/u/projects/acme",
        startedAt: now - 5000,
      },
    ]);
  });

  it("excludes a pid SessionManager owns", async () => {
    const psOut = "1234   1   00:05 claude\n";
    const result = await listAgentProcesses(
      deps({
        exec: async (command) =>
          command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: "" },
        ownedPids: () => new Set([1234]),
      }),
    );
    expect(result).toEqual([]);
  });

  it("excludes Jarvis's own process tree, including grandchildren", async () => {
    // jarvisPid 1 -> 50 (a shell Jarvis spawned) -> 1234 (claude under it)
    const psOut = [
      "   1   0   10:00 /Applications/Jarvis.app/Contents/MacOS/Jarvis",
      "  50   1   05:00 /bin/zsh",
      "1234  50   00:05 claude",
    ].join("\n");
    const result = await listAgentProcesses(
      deps({
        jarvisPid: 1,
        exec: async (command) =>
          command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: "" },
      }),
    );
    expect(result).toEqual([]);
  });

  it("ignores a process whose command does not match a registered agent", async () => {
    const psOut = "999   1   00:05 vim\n";
    const result = await listAgentProcesses(
      deps({
        exec: async (command) =>
          command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: "" },
      }),
    );
    expect(result).toEqual([]);
  });

  it("tolerates a missing lsof by reporting cwd unknown", async () => {
    const psOut = "1234   1   00:05 claude\n";
    const result = await listAgentProcesses(
      deps({
        exec: async (command) => {
          if (command === "ps") return { code: 0, stdout: psOut };
          throw new Error("lsof: command not found");
        },
      }),
    );
    expect(result).toEqual([
      { pid: 1234, agentId: "claude", command: "claude", cwd: null, startedAt: now - 5000 },
    ]);
  });

  it("returns [] when ps itself fails", async () => {
    const result = await listAgentProcesses(deps({ exec: async () => ({ code: 1, stdout: "" }) }));
    expect(result).toEqual([]);
  });

  it("batches one lsof call for multiple candidates", async () => {
    const psOut = ["1111   1   00:05 claude", "2222   1   00:06 codex"].join("\n");
    let lsofCalls = 0;
    const result = await listAgentProcesses(
      deps({
        exec: async (command, args) => {
          if (command === "ps") return { code: 0, stdout: psOut };
          lsofCalls += 1;
          expect(args).toContain("1111,2222");
          return { code: 0, stdout: "" };
        },
      }),
    );
    expect(lsofCalls).toBe(1);
    expect(result.map((r) => r.pid).sort()).toEqual([1111, 2222]);
  });
  it("skips codex's background daemon (app-server), keeping a real session", async () => {
    const psOut = [
      "17859   1   1-02:00:00 codex app-server --listen unix:// --managed-daemon",
      "17860   1   1-02:00:00 codex app-server daemon pid-update-loop",
      " 2222   1   00:06 codex",
    ].join("\n");
    const result = await listAgentProcesses(
      deps({
        exec: async (command) =>
          command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: "" },
      }),
    );
    expect(result.map((r) => r.pid)).toEqual([2222]);
  });

  describe("an agent typed into a Jarvis terminal", () => {
    // jarvis 500 -> 600 (terminal tab-3's shell) -> 96359 (claude typed in)
    //            -> 700 (tab-4:p2's shell) -> 800 (a wrapper) -> 98800 (claude)
    //            -> 900 (a session Jarvis started, owned)
    //            -> 950 (the brain's own SDK child, under no terminal)
    const psOut = [
      "  500     1   10:00:00 /Applications/Jarvis.app/Contents/MacOS/Jarvis",
      "  600   500   05:00 /bin/zsh -l",
      "96359   600   00:05 claude --dangerously-skip-permissions",
      "  700   500   05:00 /bin/zsh -l",
      "  800   700   00:30 npx something",
      "98800   800   00:07 /usr/local/bin/claude",
      "  900   500   00:09 claude --session-id abc",
      "  950   500   00:09 claude -p hello",
      "  960   600   00:04 claude mcp serve",
    ].join("\n");
    const lsofOut = [
      "p96359",
      "fcwd",
      "n/Users/u/projects/acme",
      "p98800",
      "fcwd",
      "n/Users/u/projects/jarvis",
    ].join("\n");

    function scan(overrides: Partial<ProcessScanDeps> = {}) {
      return listAgentProcesses(
        deps({
          jarvisPid: 500,
          ownedPids: () => new Set([900]),
          terminalShells: () =>
            new Map([
              [600, "tab-3"],
              [700, "tab-4:p2"],
            ]),
          exec: async (command) =>
            command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: lsofOut },
          ...overrides,
        }),
      );
    }

    it("reports it with the pane its shell runs in, owned and paneless ones left out", async () => {
      expect(await scan()).toEqual([
        {
          pid: 96359,
          agentId: "claude",
          command: "claude",
          cwd: "/Users/u/projects/acme",
          startedAt: now - 5000,
          terminalPaneKey: "tab-3",
        },
        {
          pid: 98800,
          agentId: "claude",
          command: "claude",
          cwd: "/Users/u/projects/jarvis",
          startedAt: now - 7000,
          terminalPaneKey: "tab-4:p2",
        },
      ]);
    });

    it("reports an agent exec'd in place of its pane's shell (same pid)", async () => {
      const result = await scan({
        terminalShells: () => new Map([[96359, "tab-5"]]),
      });
      expect(result.map((r) => [r.pid, r.terminalPaneKey])).toEqual([[96359, "tab-5"]]);
    });

    it("reports nothing from Jarvis's own tree when no shell pids are known", async () => {
      expect(await scan({ terminalShells: undefined })).toEqual([]);
    });
  });

  // ctrl-Z stops a job (stat T); `claude &` or bg leaves it running outside
  // the terminal's foreground process group (pgid !== tpgid). Neither is at
  // the prompt the user sees, so neither may be pasted into.
  describe("job control", () => {
    const psOut = [
      "  500     1   500     0 Ss  10:00:00 /Applications/Jarvis.app/Contents/MacOS/Jarvis",
      "  600   500   600  9100 Ss     05:00 /bin/zsh -l",
      " 9000   600  9000  9100 T      00:05 claude",
      " 9050   600  9050  9100 S      00:06 claude",
      " 9100   600  9100  9100 S+     00:07 claude",
    ].join("\n");

    async function scan() {
      return listAgentProcesses(
        deps({
          jarvisPid: 500,
          terminalShells: () => new Map([[600, "tab-1"]]),
          exec: async (command) =>
            command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: "" },
        }),
      );
    }

    it("asks ps for pgid, tpgid and stat", async () => {
      let psArgs: string[] = [];
      await listAgentProcesses(
        deps({
          exec: async (command, args) => {
            if (command === "ps") psArgs = args;
            return { code: 0, stdout: "" };
          },
        }),
      );
      expect(psArgs.join(" ")).toMatch(/pgid=.*tpgid=.*stat=/);
    });

    it("skips a stopped agent and marks a background one not foreground", async () => {
      expect((await scan()).map((r) => [r.pid, r.foreground])).toEqual([
        [9050, false],
        [9100, true],
      ]);
    });
  });

  // `claude-mm` is an sh wrapper that `exec`s /opt/homebrew/bin/claude, so
  // ps shows `claude`, never `claude-mm`.
  describe("a wrapper agent whose process shows as the binary it execs", () => {
    const WRAPPERS = [
      { id: "claude-work", command: "claude-work", vendor: "anthropic" as const },
      { id: "claude-mm", command: "claude-mm", vendor: "anthropic" as const, default: true },
      { id: "codex-mm", command: "codex-mm", vendor: "openai" as const },
      { id: "copilot", command: "gh-copilot-wrap", vendor: "github" as const },
    ];
    // jarvis 500 -> 600 (tab-1's shell) -> 96359 (claude)
    //            -> 700 (tab-2's shell) -> 97000 (codex)
    //            -> 710 (tab-3's shell) -> 97100 (copilot)
    //            -> 600 -> 960 (claude mcp serve, a service)
    // 1 -> 98000 (claude outside Jarvis)
    const psOut = [
      "  500     1   10:00:00 /Applications/Jarvis.app/Contents/MacOS/Jarvis",
      "  600   500   05:00 /bin/zsh -l",
      "96359   600   00:05 /opt/homebrew/bin/claude",
      "  700   500   05:00 /bin/zsh -l",
      "97000   700   00:06 codex --yolo",
      "  710   500   05:00 /bin/zsh -l",
      "97100   710   00:07 copilot",
      "  960   600   00:04 claude mcp serve",
      "98000     1   00:08 claude",
    ].join("\n");

    function scan(agents: ProcessScanDeps["agents"], claimsPid?: ProcessScanDeps["claimsPid"]) {
      return listAgentProcesses(
        deps({
          agents,
          claimsPid,
          jarvisPid: 500,
          terminalShells: () =>
            new Map([
              [600, "tab-1"],
              [700, "tab-2"],
              [710, "tab-3"],
            ]),
          exec: async (command) =>
            command === "ps" ? { code: 0, stdout: psOut } : { code: 0, stdout: "" },
        }),
      );
    }

    it("matches a binary in a Jarvis pane to the default agent of its vendor", async () => {
      const result = await scan(WRAPPERS);
      expect(result.map((r) => [r.pid, r.agentId, r.terminalPaneKey])).toEqual([
        [96359, "claude-mm", "tab-1"],
        [97000, "codex-mm", "tab-2"],
        [97100, "copilot", "tab-3"],
      ]);
    });

    // A phone has the plain `claude` beside the accounts copied to it.
    describe("beside an agent whose command is the binary itself", () => {
      const WITH_PLAIN = [
        { id: "claude", command: "claude", vendor: "anthropic" as const, default: true },
        ...WRAPPERS.map(({ default: _d, ...agent }) => agent),
      ];

      it("takes the wrapper whose records claim the pid", async () => {
        const result = await scan(WITH_PLAIN, async (id) => id === "claude-mm");
        expect(result.find((r) => r.pid === 96359)?.agentId).toBe("claude-mm");
      });

      it("takes the plain agent when no wrapper claims the pid", async () => {
        const result = await scan(WITH_PLAIN, async () => false);
        expect(result.find((r) => r.pid === 96359)?.agentId).toBe("claude");
      });

      it("never asks about a binary outside Jarvis", async () => {
        const claimsPid = vi.fn(async () => true);
        const result = await scan(WITH_PLAIN, claimsPid);
        expect(claimsPid).not.toHaveBeenCalledWith(expect.anything(), 98000);
        expect(result.find((r) => r.pid === 98000)?.agentId).toBe("claude");
      });
    });

    it("takes the first agent of the vendor when none of them is the default", async () => {
      const result = await scan(WRAPPERS.map(({ default: _d, ...agent }) => agent));
      expect(result.find((r) => r.pid === 96359)?.agentId).toBe("claude-work");
    });

    it("prefers an exact command match over the vendor fallback", async () => {
      const result = await scan([...WRAPPERS, { id: "plain", command: "claude" }]);
      expect(result.find((r) => r.pid === 96359)?.agentId).toBe("plain");
    });

    it("leaves a binary outside Jarvis's tree unmatched", async () => {
      const result = await scan(WRAPPERS);
      expect(result.some((r) => r.pid === 98000)).toBe(false);
    });

    it("matches a binary to the account whose records claim its pid", async () => {
      const claimsPid = vi.fn(
        async (agentId: string, pid: number) => agentId === "claude-work" && pid === 96359,
      );
      const result = await scan(WRAPPERS, claimsPid);
      expect(result.find((r) => r.pid === 96359)?.agentId).toBe("claude-work");
      expect(claimsPid).toHaveBeenCalledWith("claude-mm", 96359);
    });

    it("falls back to the default agent when no account claims the pid", async () => {
      const result = await scan(WRAPPERS, async () => false);
      expect(result.find((r) => r.pid === 96359)?.agentId).toBe("claude-mm");
    });

    it("treats a failing claim check as no claim", async () => {
      const result = await scan(WRAPPERS, async (agentId) => {
        if (agentId === "claude-mm") throw new Error("unreadable");
        return agentId === "claude-work";
      });
      expect(result.find((r) => r.pid === 96359)?.agentId).toBe("claude-work");
    });

    it("does not ask when the vendor has only one agent", async () => {
      const claimsPid = vi.fn(async () => true);
      await scan([{ id: "claude-mm", command: "claude-mm", vendor: "anthropic" }], claimsPid);
      expect(claimsPid).not.toHaveBeenCalled();
    });

    it("matches nothing for a binary whose vendor no agent has", async () => {
      const result = await scan([{ id: "claude-mm", command: "claude-mm", vendor: "anthropic" }]);
      expect(result.map((r) => r.pid)).toEqual([96359]);
    });
  });
});
