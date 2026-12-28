import { describe, expect, it, vi } from "vitest";
import { answerPane, attentionContext, paneRoute } from "./pane-attention";

describe("pane attention", () => {
  it("opens the pane under its tab", () => {
    expect(paneRoute("tab-1:p2").params).toEqual({ paneKey: "tab-1:p2", tabId: "tab-1" });
  });

  it("names the project and the account", () => {
    const item = { paneKey: "t", agent: "claude-acme", question: "?", options: [] };
    expect(attentionContext({ ...item, project: "shop" })).toBe("shop · claude-acme");
    expect(attentionContext({ ...item, project: null })).toBe("claude-acme");
  });

  it("says whether the laptop typed the answer", async () => {
    const client = (value: unknown) => ({ call: async () => ({ ok: true as const, value }) });
    expect(await answerPane(client({ ok: true }) as never, "t", 0, "Yes")).toBe("answered");
    expect(await answerPane(client({ ok: false }) as never, "t", 0, "Yes")).toBe("changed");
  });

  it("sends the digest only when the core gave one", async () => {
    const call = vi.fn(async () => ({ ok: true as const, value: { ok: true } }));
    await answerPane({ call } as never, "t", 0, "Yes");
    await answerPane({ call } as never, "t", 0, "Yes", "d1");
    expect(call.mock.calls.map((args: unknown[]) => args[1])).toEqual([
      ["t", 0, "Yes"],
      ["t", 0, "Yes", "d1"],
    ]);
  });
});
