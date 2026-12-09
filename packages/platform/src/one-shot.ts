import { type Options, query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { SdkQueryFn } from "./brain.js";
import { resolveClaudeExecutable } from "./sdk-executable.js";

export type OneShot = {
  system: string;
  prompt: string;
  /** The SDK's model alias or id; "haiku" follows the app's own alias convention. */
  model: string;
  signal?: AbortSignal;
  /** Injected for tests. */
  query?: SdkQueryFn;
};

/**
 * One single-turn question to Claude with the user's own Claude access: no tools, no settings,
 * hooks or skills, no session saved, the working directory a scratch one. The model's text, or
 * undefined when Claude is unavailable (not signed in, offline, a refusal). Never throws, never
 * logs the prompt.
 */
export async function claudeOneShot(o: OneShot): Promise<string | undefined> {
  const env = { ...process.env };
  // Like the brain: a stray API key would make the child bill a key instead of the subscription.
  delete env["ANTHROPIC_API_KEY"];
  const executable = resolveClaudeExecutable();
  const controller = new AbortController();
  o.signal?.addEventListener("abort", () => controller.abort(), { once: true });
  const options: Options = {
    cwd: process.env["TMPDIR"] ?? "/tmp",
    ...(executable === undefined ? {} : { pathToClaudeCodeExecutable: executable }),
    systemPrompt: o.system,
    model: o.model,
    maxTurns: 1,
    settingSources: [],
    tools: [],
    persistSession: false,
    abortController: controller,
    env,
  };
  try {
    const query = o.query ?? ((p) => sdkQuery(p));
    let text = "";
    for await (const message of query({ prompt: o.prompt, options })) {
      if (message.type === "assistant" && "message" in message) {
        const m = message as { message: { content: readonly { type: string; text?: string }[] } };
        for (const block of m.message.content) {
          if (block.type === "text" && block.text !== undefined) text += block.text;
        }
      }
    }
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}
