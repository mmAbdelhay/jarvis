import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { claudeProjectsDir, isClaudeAgent, readSessionTurns } from "./collab-work-transcript.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("isClaudeAgent", () => {
  it("accepts vendor anthropic or a claude* command, and nothing else", () => {
    expect(isClaudeAgent({ command: "/bin/x", vendor: "anthropic" })).toBe(true);
    expect(isClaudeAgent({ command: "/usr/local/bin/claude" })).toBe(true);
    expect(isClaudeAgent({ command: "claude-work" })).toBe(true);
    expect(isClaudeAgent({ command: "/bin/zsh" })).toBe(false);
    expect(isClaudeAgent({ command: "/opt/claude/bin/bash" })).toBe(false);
    expect(isClaudeAgent({ command: "codex", vendor: "openai" })).toBe(false);
    expect(isClaudeAgent(undefined)).toBe(false);
  });

  it("finds transcripts under the agent's config dir, else ~/.claude", () => {
    expect(claudeProjectsDir({}, "/home/u")).toBe(join("/home/u", ".claude", "projects"));
    expect(claudeProjectsDir({ configDir: "/c" }, "/home/u")).toBe(join("/c", "projects"));
  });
});

describe("readSessionTurns", () => {
  it("reads the session's turns from <projects>/<dir>/<id>.jsonl", async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-turns-"));
    dirs.push(root);
    await mkdir(join(root, "-tmp-other"));
    await mkdir(join(root, "-tmp-app"));
    const lines = [
      { type: "user", message: { content: "[Message from @bob via Jarvis #abc]" } },
      { type: "assistant", message: { content: [{ type: "text", text: "the reply" }] } },
    ];
    await writeFile(
      join(root, "-tmp-app", "s-1.jsonl"),
      `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
    );
    expect(await readSessionTurns(root, "s-1")).toEqual([
      { role: "user", text: "[Message from @bob via Jarvis #abc]" },
      { role: "assistant", text: "the reply" },
    ]);
  });

  it("is empty for an unknown session, a missing dir, or an unsafe id", async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-turns-"));
    dirs.push(root);
    expect(await readSessionTurns(root, "nope")).toEqual([]);
    expect(await readSessionTurns(join(root, "missing"), "s-1")).toEqual([]);
    expect(await readSessionTurns(root, "../x")).toEqual([]);
  });
});
