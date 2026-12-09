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
});
