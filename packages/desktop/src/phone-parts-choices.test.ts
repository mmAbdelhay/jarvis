import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Origin } from "./dispatch.js";
import { createPartsChoices } from "./phone-parts-choices.js";
import { planSetup, type SetupDeps } from "./phone-setup-source.js";

const WINDOW = { kind: "window" } as unknown as Origin;
let home: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};
const setup = (): SetupDeps => ({
  home,
  env: () => ({ SHELL: "/bin/zsh" }),
  agents: () => ({
    shop: { command: "claude-shop", configDir: join(home, ".claude-shop"), vendor: "anthropic" },
  }),
  run: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
  projects: () => ({ api: join(home, "api") }),
});
const store = (isPhone = false) =>
  createPartsChoices({
    isPhone,
    path: join(home, "phone-parts.json"),
    setup,
    projects: () => ["api", "client"],
  });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "choices-"));
  put(".claude-shop/CLAUDE.md", "Be brief.\n");
  put(".claude-shop/skills/start/SKILL.md", "Run `docker compose up`, then `jq . a.json`.");
  put("api/composer.json", "{}");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const chosen = async () => {
  const found = await store().find(WINDOW, { accounts: ["shop"], projects: ["api"] });
  return {
    found,
    choices: {
      accounts: ["shop"],
      projects: ["api"],
      parts: found.parts,
      ticked: ["pack:php", "docker"],
      guides: { shop: (found.guides["shop"] as { guide: object }).guide },
    },
  };
};

it("shows what may be looked at", async () => {
  expect(await store().view(WINDOW)).toEqual({
    accounts: [{ id: "shop", cli: "claude" }],
    projects: [
      { name: "api", held: true },
      { name: "client", held: false },
    ],
    saved: null,
  });
});

it("sends the chosen parts, and the guide only in the phone's copy", async () => {
  const { found, choices } = await chosen();
  expect(found.fresh).toEqual(["pack:php", "apt:jq", "docker"]);
  expect(await store().save(WINDOW, choices)).toEqual({ ok: true });

  const parts = await store().outcome();
  const plan = await planSetup(
    { ...setup(), ...(parts === undefined ? {} : { parts }) },
    { on: true, agents: ["shop"], shell: [], folders: { shop: ["instructions"] }, git: false },
  );
  const sent = Object.fromEntries(plan.items.map((i) => [i.target, i.content.toString("utf8")]));

  expect(JSON.parse(sent[".config/jarvis/terminal-setup/parts.json"] as string)).toEqual({
    packs: ["php"],
    own: [],
  });
  const text = sent[".config/claude-accounts/shop/CLAUDE.md"] as string;
  expect(text).toMatch(/^Be brief\.\n\n# Working on the phone/);
  expect(text).toMatch(/\*\*start\*\* — docker: There is no Docker/);
  expect(readFileSync(join(home, ".claude-shop/CLAUDE.md"), "utf8")).toBe("Be brief.\n");
});

it("remembers what was not wanted, and suggests only what is new", async () => {
  const { choices } = await chosen();
  await store().save(WINDOW, { ...choices, ticked: ["pack:php"] });
  put(".claude-shop/skills/notes/SKILL.md", "Run `pandoc a -o b`.");

  const again = await store().find(WINDOW, { accounts: ["shop"], projects: ["api"] });

  expect(again.fresh).toEqual(["apt:pandoc"]);
  expect(again.guides["shop"]?.guide.lines.find((l) => l.id === "own")?.text).toContain("pandoc");
  expect(again.guides["shop"]?.guide.lines.find((l) => l.id === "own")?.text).not.toContain("jq");
});

it("refuses the phone, a secret in a guide, and a package that is not a plain name", async () => {
  const { choices } = await chosen();
  const remote = { kind: "remote" } as unknown as Origin;
  await expect(store().view(remote)).rejects.toThrow("not allowed");
  await expect(store(true).view(WINDOW)).rejects.toThrow("not allowed");
  const line = { id: "x", text: `token ghp_${"a1B2".repeat(9)}` };
  expect(await store().save(WINDOW, { ...choices, guides: { shop: { lines: [line] } } })).toEqual({
    ok: false,
    reason: "secret",
  });
  const bad = { id: "b", kind: "own", package: { from: "apt", name: "-o x" }, uses: [] };
  await store().save(WINDOW, { ...choices, parts: [bad], ticked: ["b"] });
  expect((await store().outcome())?.list).toEqual({ packs: [], own: [] });
});

it("keeps a suggestion unticked until ticked, out of the guide, and remembers it once ticked", async () => {
  const suggested = {
    id: "apt:graphviz",
    kind: "own" as const,
    package: { from: "apt" as const, name: "graphviz" },
    uses: [
      { by: "skill" as const, account: "shop", name: "start", sign: "graphviz", reason: "Draws" },
    ],
  };
  const asked = { accounts: ["shop"], projects: ["api"] };
  const found = await store().find(WINDOW, { ...asked, extra: [suggested] });
  expect(found.parts.map((part) => part.id)).toContain("apt:graphviz");
  expect(JSON.stringify(found.guides)).not.toContain("graphviz");

  const { choices } = await chosen();
  await store().save(WINDOW, { ...choices, parts: found.parts, ticked: ["apt:graphviz"] });
  const again = await store().find(WINDOW, asked);
  expect(again.parts.find((part) => part.id === "apt:graphviz")).toEqual(suggested);
  expect(JSON.stringify(again.guides)).toContain("graphviz");
});

it("asks only from this computer's window, and can be stopped", async () => {
  let signal: AbortSignal | undefined;
  const asking = createPartsChoices({
    isPhone: false,
    path: join(home, "phone-parts.json"),
    setup,
    projects: () => ["api"],
    ask: (o) => {
      signal = o.signal;
      return new Promise(() => {});
    },
  });
  const remote = { kind: "remote" } as unknown as Origin;
  const input = { accounts: ["shop"], projects: ["api"] };
  await expect(asking.ask(remote, input)).rejects.toThrow("not allowed");
  expect(() => asking.cancel(remote)).toThrow("not allowed");
  const answer = asking.ask(WINDOW, input);
  await expect.poll(() => signal).toBeDefined();
  asking.cancel(WINDOW);
  expect((await answer).accounts).toEqual([{ id: "shop", state: "cancelled" }]);
  expect(signal?.aborted).toBe(true);
});
