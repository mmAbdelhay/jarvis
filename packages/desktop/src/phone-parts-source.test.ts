import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findParts } from "./phone-parts.js";
import { readWork } from "./phone-parts-source.js";
import type { SetupDeps } from "./phone-setup-source.js";

let home: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};
const deps = (): SetupDeps => ({
  home,
  env: () => ({ SHELL: "/bin/zsh" }),
  agents: () => ({
    shop: { command: "claude-shop", configDir: join(home, ".claude-shop"), vendor: "anthropic" },
    other: { command: "claude-other", configDir: join(home, ".claude-other"), vendor: "anthropic" },
  }),
  run: () => Promise.resolve({ code: 0, stdout: "", stderr: "" }),
  projects: () => ({ api: join(home, "api") }),
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "parts-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("reads only the ticked accounts and projects", async () => {
  put(".claude-shop/skills/notes/SKILL.md", "Run `pandoc a.md -o a.pdf`.");
  put(".claude-shop/.claude.json", JSON.stringify({ mcpServers: { x: { command: "/a/jq" } } }));
  put(
    ".claude-shop/settings.json",
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "afplay x" }] }] } }),
  );
  put(".claude-other/skills/secret-client/SKILL.md", "Run `tesseract a.png b`.");
  put("api/composer.json", "{}");
  put("private/go.mod", "");

  const work = await readWork(deps(), { accounts: ["shop"], projects: ["api", "private"] });

  expect(JSON.stringify(work)).not.toMatch(/secret-client|private/);
  expect(findParts(work).map((part) => part.id)).toEqual([
    "pack:php",
    "apt:jq",
    "apt:pandoc",
    "mac",
  ]);
});

it("leaves out what looks secret and what a link brings from outside", async () => {
  put(".claude-shop/skills/a/.env", "X=1");
  put(".claude-shop/skills/a/key.md", `Run \`jq . x\` with ghp_${"a1B2".repeat(9)}`);
  put("elsewhere/SKILL.md", "Run `pandoc a b`.");
  symlinkSync(join(home, "elsewhere"), join(home, ".claude-shop/skills/linked"));

  const work = await readWork(deps(), { accounts: ["shop"], projects: [] });

  expect(work.accounts[0]?.skills).toEqual([]);
});
