import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ClaudeMode } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import {
  answerInstead,
  lastAsked,
  type PaneRead,
  paneRead,
  pendingTool,
  switchMode,
} from "./claude-controls";

const view = (tools: object[], prompt = true) =>
  ({
    kind: "claude",
    sessionId: "s",
    turns: [
      { role: "user", text: "fix it", tools: [] },
      { role: "assistant", text: "", tools },
    ],
    ...(prompt ? { prompt: { question: "Run?", options: [] } } : {}),
  }) as never;

describe("what a pane shows, before keys go to it", () => {
  it("is asking while a question is up, whatever was expected", () => {
    expect(paneRead(view([]), "claude")).toBe("asking");
    expect(paneRead(view([]), "shell")).toBe("asking");
  });
  it("is asking when the question has no card to answer it with", () => {
    const menu = { ...(view([], false) as object), asking: true } as never;
    expect(paneRead(menu, "claude")).toBe("asking");
  });
  it("is unknown when it could not be read or is not the expected program", () => {
    expect(paneRead(undefined)).toBe("unknown");
    expect(paneRead({ kind: "none" }, "claude")).toBe("unknown");
    expect(paneRead(view([], false), "shell")).toBe("unknown");
  });
  it("on a laptop without the Claude view, takes shell lines and nothing meant for Claude", () => {
    expect(paneRead("missing", "shell")).toBe("clear");
    expect(paneRead("missing")).toBe("clear");
    expect(paneRead("missing", "claude")).toBe("unknown");
  });
  it("takes no shell line after a failed read", () => {
    expect(paneRead(undefined, "shell")).toBe("unknown");
  });
  it("is clear otherwise", () => {
    expect(paneRead(view([], false), "claude")).toBe("clear");
    expect(paneRead({ kind: "none" }, "shell")).toBe("clear");
    expect(paneRead({ kind: "none" })).toBe("clear");
  });
});

describe("switchMode", () => {
  const clear = (mode?: ClaudeMode) => ({ held: "clear" as const, mode });
  const wait = async () => {};

  it("presses Shift+Tab until the screen shows the wanted mode", async () => {
    const modes = [undefined, "acceptEdits", "plan"] as const;
    let at = 0;
    const press = vi.fn(async () => {
      at++;
      return true;
    });
    const read = async () => clear(modes[at]);
    expect(await switchMode({ target: "plan", read, press, wait })).toBe("done");
    expect(press).toHaveBeenCalledTimes(2);
  });

  it("gives up after once around", async () => {
    const press = vi.fn(async () => true);
    const read = async () => clear("default");
    expect(await switchMode({ target: "auto", read, press, wait })).toBe("stopped");
    expect(press).toHaveBeenCalledTimes(4);
  });

  it.each(["asking", "unknown"] as const)(
    "presses nothing more once the pane is %s",
    async (held) => {
      const reads = [clear("default"), { held }];
      const press = vi.fn(async () => true);
      const read = async () => reads.shift() ?? { held };
      expect(await switchMode({ target: "auto", read, press, wait })).toBe(held);
      expect(press).toHaveBeenCalledTimes(1);
    },
  );

  it("stops at a press that did not go", async () => {
    const press = vi.fn(async () => false);
    const read = async () => clear("default");
    expect(await switchMode({ target: "auto", read, press, wait })).toBe("stopped");
    expect(press).toHaveBeenCalledTimes(1);
  });
});

describe("answerInstead", () => {
  const run = async (reads: PaneRead[], { escaped = "sent", seen = true } = {}) => {
    const calls: string[] = [];
    const result = await answerInstead({
      seen,
      look: async () => reads.shift() ?? "clear",
      refuse: (held) => held,
      escape: async () => {
        calls.push("esc");
        return escaped;
      },
      sent: (value) => value === "sent",
      wait: async () => {
        calls.push("wait");
      },
      submit: async () => {
        calls.push("submit");
        return "sent";
      },
    });
    return { calls, result };
  };

  it("closes a pending question before typing", async () => {
    expect((await run(["asking"])).calls).toEqual(["esc", "wait", "submit"]);
  });
  it("sends no Esc once the question is gone, so Claude is not interrupted", async () => {
    expect((await run(["clear"])).calls).toEqual(["submit"]);
  });
  it("types nothing when Esc did not go", async () => {
    expect(await run(["asking"], { escaped: "offline" })).toEqual({
      calls: ["esc"],
      result: "offline",
    });
  });
  it("neither closes nor answers a question the person has not seen", async () => {
    expect(await run(["asking"], { seen: false })).toEqual({ calls: [], result: "asking" });
  });
  it("sends nothing when the pane can't be read", async () => {
    expect(await run(["unknown"])).toEqual({ calls: [], result: "unknown" });
  });
  it("types nothing while the question stays up after Esc", async () => {
    const { calls, result } = await run(["asking", "asking", "asking", "asking"]);
    expect(calls).toEqual(["esc", "wait", "wait", "wait"]);
    expect(result).toBe("asking");
  });
});

// The screen's own wiring: no path types into the pane beside the guards.
describe("TerminalPane", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../screens/TerminalPane.tsx", import.meta.url)),
    "utf8",
  );
  const body = (name: string) => {
    const start = source.indexOf(`function ${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    return source.slice(start, source.indexOf("\n  }\n", start));
  };

  it("checks the pane before every line, mode key and inserted path", () => {
    expect(body("look")).toContain("claudeStore.refresh()");
    expect(body("typeLine")).toMatch(/sendLine<SendResult>\([^)]*unsent, \(\) => hold\(/);
    expect(body("sendMessage")).toMatch(/submit\([^)]*unsent, \(\) => hold\("claude"\)/);
    expect(body("insertPath")).toContain("await hold()");
    expect(body("chooseMode")).toContain('look("claude")');
    expect(source.match(/sendLine[<(]/g)).toHaveLength(1);
    expect(source.match(/onInsert=\{insertPath\}/g)).toHaveLength(2);
    expect(source).not.toMatch(/onMode=\{\(\) => \{\s*void onKey/);
  });

  it("switches the chips and Try again off while Claude asks", () => {
    expect(source.match(/asking=\{asking\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain("accessibilityState={{ disabled: disabled || asking }}");
  });
});

describe("what the card and Try again read", () => {
  it("is the newest tool without a result, only while a question is up", () => {
    const tool = { name: "Bash", command: "rm a" };
    expect(pendingTool(view([tool]))).toEqual(tool);
    expect(pendingTool(view([tool], false))).toBeUndefined();
    expect(pendingTool(view([{ ...tool, failed: false }]))).toBeUndefined();
    expect(pendingTool(view([{ name: "Read" }]))).toBeUndefined();
  });
  it("finds the user's last words", () => {
    expect(lastAsked(view([]))).toBe("fix it");
  });
});
