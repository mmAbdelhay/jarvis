import type { AgentConfig } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import { createClaudeTerminal, type ClaudeTerminalDeps } from "./claude-terminal.js";
import { MESSAGES } from "./messages.js";

const claude: AgentConfig = { id: "claude", command: "claude" };
const work: AgentConfig = {
  id: "work",
  command: "/opt/my tools/claude",
  vendor: "anthropic",
  default: true,
};
const codex: AgentConfig = { id: "codex", command: "codex", vendor: "openai" };

function harness(over: Partial<ClaudeTerminalDeps> = {}) {
  const openTerminal = vi.fn<ClaudeTerminalDeps["openTerminal"]>(() => ({
    ok: true,
    value: "tab-1",
  }));
  const sendInput = vi.fn<ClaudeTerminalDeps["sendInput"]>();
  const terminal = createClaudeTerminal({
    shell: "posix",
    agents: () => [claude, codex, work],
    openTerminal,
    sendInput,
    language: "en",
    ...over,
  });
  return { terminal, openTerminal, sendInput };
}

describe("the Claude agents on offer", () => {
  it("are the ones that run Claude, the default first", () => {
    expect(harness().terminal.names()).toEqual(["work", "claude"]);
  });

  it("are read afresh, so an agent saved in Settings counts at once", () => {
    let agents = [codex];
    const { terminal } = harness({ agents: () => agents });
    expect(terminal.names()).toEqual([]);
    agents = [codex, claude];
    expect(terminal.names()).toEqual(["claude"]);
  });
});

describe("opening a Claude session", () => {
  it("opens a terminal in the project and enters the agent's command there", () => {
    const { terminal, openTerminal, sendInput } = harness();
    expect(terminal.open("acme", "claude")).toEqual({ ok: true, value: "tab-1" });
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("acme");
    expect(sendInput).toHaveBeenCalledExactlyOnceWith("tab-1", "claude\r");
  });

  it("quotes a command the shell would split", () => {
    const { terminal, sendInput } = harness();
    terminal.open("acme", "work");
    expect(sendInput).toHaveBeenCalledExactlyOnceWith("tab-1", "'/opt/my tools/claude'\r");
  });

  it("calls a quoted path in PowerShell", () => {
    const { terminal, sendInput } = harness({ shell: "powershell" });
    terminal.open("acme", "work");
    expect(sendInput).toHaveBeenCalledExactlyOnceWith("tab-1", "& '/opt/my tools/claude'\r");
  });

  it.each([["codex"], ["nobody"], [7], [undefined]])("opens nothing for agent %s", (name) => {
    const { terminal, openTerminal, sendInput } = harness();
    expect(terminal.open("acme", name)).toEqual({
      ok: false,
      text: MESSAGES.unknownAgent("en"),
      language: "en",
    });
    expect(openTerminal).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("passes on why the terminal did not open, and types nothing", () => {
    const refused = { ok: false as const, text: "no such project", language: "en" as const };
    const { terminal, sendInput } = harness({ openTerminal: () => refused });
    expect(terminal.open("nope", "claude")).toEqual(refused);
    expect(sendInput).not.toHaveBeenCalled();
  });
});
