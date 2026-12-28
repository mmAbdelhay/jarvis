import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { askAccounts, type AskModel, parseAnswer } from "./phone-parts-ask.js";
import type { SetupDeps } from "./phone-setup-source.js";
import { claudeProjectFolder } from "./session-copy.js";

let home: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};
const agent = (name: string, vendor: "anthropic" | "openai" = "anthropic") => ({
  command: `claude-${name}`,
  configDir: join(home, `.claude-${name}`),
  vendor,
});
const setup = (): SetupDeps => ({
  home,
  env: () => ({ SHELL: "/bin/zsh" }),
  agents: () => ({
    acme: agent("acme"),
    globex: agent("globex"),
    sam: { command: "codex", configDir: join(home, ".codex-sam"), vendor: "openai" as const },
  }),
  run: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
  projects: () => ({ api: join(home, "api") }),
});
const memory = (account: string, project: string, text: string) =>
  put(
    `.claude-${account}/projects/${claudeProjectFolder(join(home, project))}/memory/MEMORY.md`,
    text,
  );
const answer = (...suggest: object[]) => JSON.stringify({ suggest });

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ask-")));
  put(".claude-acme/CLAUDE.md", "acme rule\n");
  put(".claude-acme/rules/style.md", "acme style\n");
  put(".claude-acme/skills/draw/SKILL.md", "acme skill\n");
  put(".claude-acme/skills/draw/.env", "PLAIN=envfile\n");
  put(".claude-acme/skills/draw/keys.md", `token ghp_${"a1B2".repeat(9)}\n`);
  put(".claude-globex/skills/ship/SKILL.md", "globex skill\n");
  put("api/README.md", "");
  put("live/README.md", "");
  memory("acme", "api", "kept memory");
  memory("acme", "live", "live only memory");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const run = (ask: AskModel, over: { accounts?: string[]; timeoutMs?: number } = {}) =>
  askAccounts(
    { setup: setup(), ask, ...(over.timeoutMs === undefined ? {} : over) },
    { accounts: over.accounts ?? ["acme", "globex"], projects: ["api", "live"] },
    new AbortController().signal,
  );

it("asks each account about its own files only", async () => {
  const seen: { configDir: string | null; prompt: string }[] = [];
  await run(async ({ configDir, prompt }) => {
    seen.push({ configDir, prompt });
    return answer();
  });
  expect(seen.map((s) => s.configDir)).toEqual([
    join(home, ".claude-acme"),
    join(home, ".claude-globex"),
  ]);
  const [acme, globex] = seen.map((s) => s.prompt) as [string, string];
  for (const part of ["acme rule", "acme style", "acme skill", "kept memory"]) {
    expect(acme).toContain(part);
    expect(globex).not.toContain(part);
  }
  expect(globex).toContain("globex skill");
  expect(acme).not.toContain("globex");
  for (const left of ["envfile", "ghp_", "live only memory"]) expect(acme).not.toContain(left);
});

it("does not follow a memory folder that leads out of the account", async () => {
  rmSync(join(home, ".claude-globex"), { recursive: true });
  put(".claude-globex/CLAUDE.md", "globex rule");
  symlinkSync(join(home, ".claude-acme/projects"), join(home, ".claude-globex/projects"));
  let prompt = "";
  await run(
    async (o) => {
      prompt = o.prompt;
      return answer();
    },
    { accounts: ["globex"] },
  );
  expect(prompt).toContain("globex rule");
  expect(prompt).not.toContain("kept memory");
});

it("caps what is sent", async () => {
  for (let n = 0; n < 30; n += 1) put(`.claude-acme/rules/r${n}.md`, "word ".repeat(10_000));
  let length = 0;
  await run(
    async (o) => {
      length = o.prompt.length;
      return answer();
    },
    { accounts: ["acme"] },
  );
  expect(length).toBeGreaterThan(50_000);
  expect(length).toBeLessThan(200_000);
});

it("reads nothing of an account that was not ticked, and does not ask codex", async () => {
  let asked = 0;
  const found = await run(
    async () => {
      asked += 1;
      return answer();
    },
    { accounts: ["sam"] },
  );
  expect(asked).toBe(0);
  expect(found.accounts).toEqual([{ id: "sam", state: "unsupported" }]);
});

it("turns a good answer into unticked suggestions that say who asked", async () => {
  const found = await run(
    async () =>
      answer(
        { from: "apt", name: "graphviz", reason: "Draws diagrams", skill: "draw" },
        { from: "pack", name: "go", reason: "Builds the tool" },
      ),
    { accounts: ["acme"] },
  );
  expect(found.accounts).toEqual([{ id: "acme", state: "ok" }]);
  expect(found.parts).toEqual([
    {
      id: "apt:graphviz",
      kind: "own",
      package: { from: "apt", name: "graphviz" },
      uses: [
        { by: "skill", account: "acme", name: "draw", sign: "graphviz", reason: "Draws diagrams" },
      ],
    },
    {
      id: "pack:go",
      kind: "ready",
      pack: "go",
      uses: [{ by: "account", account: "acme", sign: "go", reason: "Builds the tool" }],
    },
  ]);
});

it("drops whatever is outside the form", () => {
  const ok = { from: "npm", name: "tsx", reason: "Runs scripts", skill: "draw" };
  const bad = [
    { ...ok, name: "https://example.com/x.tgz" },
    { ...ok, name: "x.tgz" },
    { ...ok, name: "--global" },
    { from: "apt", name: "bash-", reason: "r" },
    { ...ok, from: "curl" },
    { ...ok, from: "pack", name: "rust" },
    { ...ok, command: "rm -rf /" },
    { ...ok, reason: "see https://example.com" },
    { ...ok, reason: "run `rm`" },
    { ...ok, reason: "two\nlines" },
    { ...ok, reason: "x".repeat(161) },
    { ...ok, skill: "someone-elses" },
    { from: "npm", name: "a" },
    "tsx",
  ];
  for (const item of bad) {
    expect(parseAnswer(answer(item as object), "acme", ["draw"]), JSON.stringify(item)).toEqual([]);
  }
  expect(parseAnswer(`\`\`\`json\n${answer(ok)}\n\`\`\``, "acme", ["draw"])).toHaveLength(1);
  for (const text of ["Sure!", "[]", '{"suggest":1}', '{"suggest":[],"run":"x"}']) {
    expect(parseAnswer(text, "acme", []), text).toBeUndefined();
  }
});

it("says why an account gave nothing, and goes on to the next", async () => {
  const found = await run(async ({ configDir }) =>
    configDir?.endsWith("acme") ? undefined : "Please run /login",
  );
  expect(found).toEqual({
    parts: [],
    accounts: [
      { id: "acme", state: "failed" },
      { id: "globex", state: "failed" },
    ],
  });
});

it("stops waiting after the timeout, also when the CLI does not", async () => {
  const found = await run(() => new Promise(() => {}), { accounts: ["acme"], timeoutMs: 5 });
  expect(found.accounts).toEqual([{ id: "acme", state: "timeout" }]);
});

it("can be cancelled, and then asks no further account", async () => {
  const stop = new AbortController();
  let asked = 0;
  const found = askAccounts(
    {
      setup: setup(),
      ask: () => {
        asked += 1;
        stop.abort();
        return new Promise(() => {});
      },
    },
    { accounts: ["acme", "globex"], projects: [] },
    stop.signal,
  );
  expect((await found).accounts.map((a) => a.state)).toEqual(["cancelled", "cancelled"]);
  expect(asked).toBe(1);
});
