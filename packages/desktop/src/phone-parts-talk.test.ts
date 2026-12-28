import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhonePart } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskModel } from "./phone-parts-ask.js";
import { parseTalk, talkToAccount } from "./phone-parts-talk.js";
import type { SetupDeps } from "./phone-setup-source.js";

const go: PhonePart = {
  id: "pack:go",
  kind: "ready",
  pack: "go",
  uses: [
    { by: "project", project: "secret-client", sign: "go.mod" },
    { by: "skill", account: "claude-other", name: "other-skill", sign: "go" },
    { by: "skill", account: "claude-shop", name: "check-page", sign: "go" },
  ],
};

describe("what the assistant answers", () => {
  const parse = (value: unknown, listed = ["pack:go"]) =>
    parseTalk(JSON.stringify(value), "claude-shop", listed);

  it("keeps what fits the form and drops the rest one by one", () => {
    const answer = parse({
      say: "Added the editor.",
      chips: ["Yes", "see https://x.test", 4, "No"],
      add: [
        { from: "pack", name: "editor", reason: "You edit by hand" },
        { from: "apt", name: "x; rm -rf /", reason: "bad name" },
        { from: "pack", name: "go", reason: "there already" },
      ],
      remove: ["pack:go", "base"],
    });
    expect(answer).toMatchObject({ say: "Added the editor.", chips: ["Yes", "No"] });
    expect(answer?.add.map((part) => part.id)).toEqual(["pack:editor"]);
    expect(answer?.remove).toEqual(["pack:go"]);
  });

  it("is nothing when it is no JSON, says nothing or carries a link", () => {
    expect(parseTalk("Sure!", "a", [])).toBeUndefined();
    expect(parse({ chips: [] })).toBeUndefined();
    expect(parse({ say: "Open https://x.test" })).toBeUndefined();
  });
});

describe("talking to one account", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "phone-talk-"));
    for (const [folder, name] of [
      [".claude-shop", "check-page"],
      [".claude-other", "other-skill"],
    ] as const) {
      await mkdir(join(home, folder, "skills", name), { recursive: true });
      await writeFile(
        join(home, folder, "skills", name, "SKILL.md"),
        `---\nname: ${name}\ndescription: About ${name}\n---\n`,
      );
    }
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const setup = () =>
    ({
      home,
      env: () => ({}),
      agents: () => ({
        "claude-shop": {
          command: "claude",
          args: [],
          env: {},
          configDir: join(home, ".claude-shop"),
        },
        "claude-other": {
          command: "claude",
          args: [],
          env: {},
          configDir: join(home, ".claude-other"),
        },
      }),
    }) as unknown as SetupDeps;
  const talk = (ask: AskModel, said: unknown = [], account = "claude-shop") =>
    talkToAccount(
      { setup: setup(), ask, language: "English", timeoutMs: 1_000 },
      { account, list: [go], talk: said },
      new AbortController().signal,
    );

  it("tells it nothing about other accounts or projects", async () => {
    const ask = vi.fn<AskModel>(async () => JSON.stringify({ say: "Do you edit by hand?" }));
    expect(await talk(ask, [{ me: true, text: "hello" }])).toMatchObject({
      say: "Do you edit by hand?",
      add: [],
    });
    const { prompt, configDir } = ask.mock.calls[0]?.[0] ?? { prompt: "" };
    expect(prompt).toContain("About check-page");
    expect(prompt).not.toMatch(/other-skill|secret-client|claude-other/);
    expect(configDir).toBe(join(home, ".claude-shop"));
  });

  it("does not pass on what looks like a password", async () => {
    const ask = vi.fn<AskModel>(async () => "");
    const said = [{ me: true, text: `token ghp_${"a1B2".repeat(9)}` }];
    expect(await talk(ask, said)).toEqual({ failed: "secret" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("says when nothing useful came back", async () => {
    expect(await talk(async () => undefined)).toEqual({ failed: "no-answer" });
    expect(await talk(async () => "{}", [], "nobody")).toEqual({ failed: "account" });
  });
});
