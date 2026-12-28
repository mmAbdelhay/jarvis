import { describe, expect, it, vi } from "vitest";
import { claudeCommand, createClaudeSession } from "./claude-session.js";

const deps = (over: Partial<Parameters<typeof createClaudeSession>[0]> = {}) => ({
  projects: () => ({ shop: "/w/shop", other: "/w/other" }),
  originOf: async (path: string) =>
    path === "/w/shop" ? "git@github.com:acme/shop.git" : "git@github.com:acme/other.git",
  agentFor: () => ({ command: "claude", configDir: "~/.claude-acme" }),
  isClaude: () => true,
  tabs: () => [] as string[],
  showsClaude: async () => false,
  open: vi.fn(async () => "t9"),
  write: vi.fn(),
  ...over,
});

describe("claude session for a repository", () => {
  it("starts the project's own account in a new terminal", async () => {
    const d = deps();
    const answer = await createClaudeSession(d)("Acme/Shop");
    expect(answer).toEqual({
      ok: true,
      value: { tabId: "t9", paneKey: "t9", project: "shop", started: true },
    });
    expect(d.write).toHaveBeenCalledWith("t9", "CLAUDE_CONFIG_DIR=~/'.claude-acme' claude\r");
  });

  it("reuses the pane already showing Claude, typing nothing", async () => {
    const d = deps({ tabs: () => ["t1", "t2"], showsClaude: async (p: string) => p === "t1" });
    const answer = await createClaudeSession(d)("acme/shop");
    expect(answer).toMatchObject({ ok: true, value: { paneKey: "t1", started: false } });
    expect(d.open).not.toHaveBeenCalled();
    expect(d.write).not.toHaveBeenCalled();
  });

  it("says why not", async () => {
    expect(await createClaudeSession(deps())("acme/none")).toEqual({
      ok: false,
      reason: "no-project",
    });
    expect(await createClaudeSession(deps())(3)).toEqual({ ok: false, reason: "no-project" });
    expect(await createClaudeSession(deps({ isClaude: () => false }))("acme/shop")).toEqual({
      ok: false,
      reason: "not-claude",
    });
  });

  it("quotes a folder a shell would read otherwise", () => {
    expect(
      claudeCommand({ command: "claude", configDir: "/a b/$x", args: ["--model", "o'k"] }),
    ).toBe("CLAUDE_CONFIG_DIR='/a b/$x' claude '--model' 'o'\\''k'");
  });
});
