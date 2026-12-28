import { describe, expect, it } from "vitest";
import type { SdkQueryFn } from "./brain.js";
import { claudeOneShot } from "./one-shot.js";

const reply = (...texts: string[]): SdkQueryFn =>
  async function* () {
    yield { type: "system", subtype: "init", session_id: "s" };
    for (const t of texts)
      yield { type: "assistant", message: { content: [{ type: "text", text: t }] } };
  } as unknown as SdkQueryFn;

describe("claudeOneShot", () => {
  it("joins the model's text and runs with no tools, settings or saved session", async () => {
    let seen: Record<string, unknown> | undefined;
    const q: SdkQueryFn = (p) => {
      seen = p.options as Record<string, unknown>;
      return reply("hel", "lo")(p);
    };
    expect(await claudeOneShot({ system: "s", prompt: "p", model: "haiku", query: q })).toBe(
      "hello",
    );
    expect(seen).toMatchObject({
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: 1,
      model: "haiku",
    });
    const env = (seen?.["env"] ?? {}) as Record<string, unknown>;
    expect(env["ANTHROPIC_API_KEY"]).toBeUndefined();
  });

  it("skips the thinking when somebody waits for the answer", async () => {
    const seen: unknown[] = [];
    const query = ((p: { options: { thinking?: unknown } }) => {
      seen.push(p.options.thinking);
      return (async function* () {})();
    }) as never;
    await claudeOneShot({ system: "s", prompt: "p", model: "haiku", query });
    await claudeOneShot({ system: "s", prompt: "p", model: "haiku", query, quick: true });
    expect(seen).toEqual([undefined, { type: "disabled" }]);
  });

  it("answers undefined when there is no text or the query throws", async () => {
    expect(
      await claudeOneShot({ system: "s", prompt: "p", model: "haiku", query: reply() }),
    ).toBeUndefined();
    const boom: SdkQueryFn = () => {
      throw new Error("offline");
    };
    expect(
      await claudeOneShot({ system: "s", prompt: "p", model: "haiku", query: boom }),
    ).toBeUndefined();
  });

  it("uses only the asked account's sign-in, and no MCP server", async () => {
    process.env["CLAUDE_CODE_OAUTH_TOKEN"] = "other";
    const seen: Record<string, unknown>[] = [];
    const q: SdkQueryFn = (p) => {
      seen.push(p.options as Record<string, unknown>);
      return reply("x")(p);
    };
    const base = { system: "s", prompt: "p", model: "haiku", query: q };
    await claudeOneShot({ ...base, configDir: "/home/sam/.claude-acme" });
    await claudeOneShot({ ...base, configDir: null });
    delete process.env["CLAUDE_CODE_OAUTH_TOKEN"];
    const env = seen.map((o) => o["env"] as Record<string, string | undefined>);
    expect(env[0]?.["CLAUDE_CONFIG_DIR"]).toBe("/home/sam/.claude-acme");
    expect(env[1]?.["CLAUDE_CONFIG_DIR"]).toBeUndefined();
    expect(env[0]?.["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    expect(seen[0]?.["strictMcpConfig"]).toBe(true);
  });

  it("does not start when already aborted", async () => {
    const stop = new AbortController();
    stop.abort();
    let asked = false;
    const q: SdkQueryFn = (p) => {
      asked = true;
      return reply("x")(p);
    };
    const o = { system: "s", prompt: "p", model: "haiku", query: q, signal: stop.signal };
    expect(await claudeOneShot(o)).toBeUndefined();
    expect(asked).toBe(false);
  });
});
