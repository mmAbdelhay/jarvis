import { describe, expect, it } from "vitest";
import { createPaneAttention, type PaneAttentionDeps } from "./pane-attention.js";

const QUESTION = "Do you want to run it?\n❯ 1. Yes\n  2. No";

function world(screen: string, agents = [{ terminalPaneKey: "tab-1", agentId: "copilot" }]) {
  let text = screen;
  let output: (paneKey: string) => void = () => {};
  const asked: string[] = [];
  const timers: (() => void)[] = [];
  const attention = createPaneAttention({
    panes: () => [{ paneKey: "tab-1", exited: false }] as never,
    screenText: () => text,
    scanAgents: async () => agents.map((a) => ({ ...a, cwd: "/w/shop" })) as never,
    projectOf: () => "shop",
    onOutput: (cb) => {
      output = cb;
      return () => {};
    },
    onExit: () => () => {},
    schedule: (fn: () => void) => {
      timers.push(fn);
      return () => {};
    },
    changed: () => {},
    asked: (item) => asked.push(`${item.project} ${item.agent}: ${item.question}`),
  } satisfies PaneAttentionDeps);
  const quiet = async () => {
    output("tab-1");
    timers.pop()?.();
    await new Promise((done) => setTimeout(done, 0));
  };
  return {
    attention,
    asked,
    quiet,
    output: () => output("tab-1"),
    show: (next: string) => (text = next),
  };
}

describe("createPaneAttention", () => {
  it("lists an agent's question once, and drops it when answered", async () => {
    const w = world(QUESTION);
    await w.quiet();
    await w.quiet();
    expect(w.attention.list()).toEqual([
      {
        paneKey: "tab-1",
        agent: "copilot",
        project: "shop",
        question: "Do you want to run it?",
        options: ["Yes", "No"],
        digest: expect.any(String),
      },
    ]);
    expect(w.asked).toEqual(["shop copilot: Do you want to run it?"]);
    w.show("done\n> ");
    expect(w.attention.list()).toEqual([]);
  });

  const ask = (command: string) => `Bash command\n${command}\n${QUESTION}\nEsc to cancel`;

  it("announces the same words for another command, and shows the command", async () => {
    const w = world(ask("ls"));
    await w.quiet();
    w.show(ask("rm -rf build"));
    expect(w.attention.list()).toEqual([]);
    await w.quiet();
    expect(w.asked).toHaveLength(2);
    expect(w.attention.list()[0]?.about).toEqual(["Bash command", "rm -rf build"]);
  });

  it("announces the same command again once Claude worked in between", async () => {
    const w = world(ask("ls"));
    await w.quiet();
    w.show("✻ Crunching… (6s · esc to interrupt)\n────────────\n❯\n────────────");
    w.output();
    w.show(ask("ls"));
    await w.quiet();
    expect(w.asked).toHaveLength(2);
  });

  it("ignores a question in a pane with no agent in front", async () => {
    const w = world(QUESTION, []);
    await w.quiet();
    expect(w.attention.list()).toEqual([]);
    expect(w.asked).toEqual([]);
  });
});
