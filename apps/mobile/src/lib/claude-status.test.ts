import { describe, expect, it } from "vitest";
import { claudeStatus, elapsed, modelName, retryText, toolState } from "./claude-status";

const view = (extra: object) => ({ kind: "claude", sessionId: "s", turns: [], ...extra }) as never;

describe("what Claude is doing", () => {
  it("is never silent while Claude is busy", () => {
    expect(claudeStatus(view({ prompt: { question: "?", options: [] } }))?.kind).toBe("asking");
    expect(claudeStatus(view({ status: { kind: "waiting", retry: "2m 14s" } }))?.kind).toBe(
      "waiting",
    );
    expect(claudeStatus(view({ working: "Actioning… 5s" }))?.kind).toBe("working");
    const running = { role: "assistant", text: "", tools: [{ name: "Bash", running: true }] };
    expect(claudeStatus(view({ turns: [running] }))?.kind).toBe("working");
    expect(claudeStatus(view({}))).toBeUndefined();
  });

  it("writes times and model names for people", () => {
    expect([elapsed(5), elapsed(123)]).toEqual(["5s", "2m 03s"]);
    expect(retryText("40 seconds")).toBe("40s");
    expect(modelName("claude-opus-5-6")).toBe("Opus 5.6");
    expect(modelName("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
    expect(modelName("claude-3-5-sonnet-20241022")).toBe("Sonnet 3.5");
    expect(modelName("claude-opus-5")).toBe("Opus 5");
    expect(modelName("gpt-5")).toBe("gpt-5");
  });

  it("names a tool's state only when the laptop says", () => {
    expect(toolState({ name: "Bash", running: true })).toBe("running");
    expect(toolState({ name: "Bash", failed: false })).toBe("done");
    expect(toolState({ name: "Bash", failed: true })).toBe("failed");
    expect(toolState({ name: "Bash" })).toBeUndefined();
  });
});
