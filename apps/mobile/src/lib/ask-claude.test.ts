import { describe, expect, it, vi } from "vitest";
import { askClaude, fixMessage } from "./ask-claude";
import { takePaneDraft } from "./pane-draft";

const client = (reply: unknown) => ({ call: vi.fn(async () => reply as never) });

describe("asking Claude from the phone", () => {
  it("leaves the message in the pane's compose box, once", async () => {
    const rpc = client({ ok: true, value: { ok: true, value: { paneKey: "t1", tabId: "t1" } } });
    expect(await askClaude(rpc, "acme/shop", "hello")).toEqual({
      ok: true,
      paneKey: "t1",
      tabId: "t1",
    });
    expect(rpc.call).toHaveBeenCalledWith("claudeSession:open", ["acme/shop"], {
      whenNotOpen: "reject",
    });
    expect(takePaneDraft("t1")).toBe("hello");
    expect(takePaneDraft("t1")).toBeUndefined();
  });

  it("says why not", async () => {
    expect(
      await askClaude(client({ ok: true, value: { ok: false, reason: "no-project" } }), "a/b", "x"),
    ).toEqual({ ok: false, reason: "no-project" });
    expect(
      await askClaude(
        client({ ok: false, error: { kind: "remote", text: "forbidden" } }),
        "a/b",
        "x",
      ),
    ).toEqual({ ok: false, reason: "old" });
  });

  it("writes each failing check with its link and log", () => {
    const text = fixMessage("Fix the checks of", { repository: "a/b", number: 3, branch: "f/x" }, [
      { name: "unit", link: "https://x/1", log: "boom", rerunnable: true },
      { name: "ext", link: "", log: "", rerunnable: false },
    ]);
    expect(text).toBe(
      "Fix the checks of a/b#3 (f/x)\n\n- unit https://x/1\n```\nboom\n```\n\n- ext",
    );
  });
});
