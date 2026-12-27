import { isOwnPackage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { findParts, type WorkText } from "./phone-parts.js";

const skill = (name: string, text: string, path = "SKILL.md") => ({
  name,
  files: [{ path, text }],
});
const work = (
  over: Partial<WorkText["accounts"][number]> = {},
  projects: WorkText["projects"] = [],
) =>
  findParts({
    accounts: [{ id: "claude-shop", cli: "claude", skills: [], tools: [], hooks: [], ...over }],
    projects,
  });
const ids = (parts: ReturnType<typeof work>) => parts.map((part) => part.id);

describe("what the phone needs", () => {
  it("knows a project by its files, and gives one part for several signs", () => {
    const parts = work({}, [
      { name: "shop", files: ["composer.json", "artisan", "docker-compose.yml"] },
    ]);
    expect(parts).toEqual([
      {
        id: "pack:php",
        kind: "ready",
        pack: "php",
        uses: [
          { by: "project", project: "shop", sign: "composer.json" },
          { by: "project", project: "shop", sign: "artisan" },
        ],
      },
      {
        id: "docker",
        kind: "replaced",
        uses: [{ by: "project", project: "shop", sign: "docker-compose.yml" }],
      },
    ]);
  });

  it("reads the commands of a skill, in blocks and in sentences", () => {
    const text = [
      "Run `pandoc notes.md -o notes.pdf` first.",
      "```bash",
      "$ FOO=1 sudo jq .name package.json | sqlite3 x.db   # psql is not used",
      "docker compose up -d && pdftotext a.pdf",
      "```",
    ].join("\n");
    expect(ids(work({ skills: [skill("release", text)] }))).toEqual([
      "apt:jq",
      "apt:pandoc",
      "apt:poppler-utils",
      "apt:sqlite3",
      "docker",
    ]);
  });

  it("does not take a word in a sentence, or another language's block, for a command", () => {
    const text = "Please make sure to open the `docker` page.\n```php\nconvert $x;\n```\n";
    expect(work({ skills: [skill("words", text)] })).toEqual([]);
  });

  it("reads scripts, their Python modules, tools and hooks", () => {
    const parts = work({
      skills: [
        skill("sheet", "import openpyxl\nfrom docx import Document\nimport json\n", "scripts/a.py"),
      ],
      tools: [{ name: "notes", command: "/opt/homebrew/bin/osascript" }],
      hooks: ["afplay done.aiff; prettier --write ."],
    });
    expect(ids(parts)).toEqual(["npm:prettier", "pypi:openpyxl", "pypi:python-docx", "mac"]);
    expect(parts.at(-1)?.uses).toEqual([
      { by: "tool", account: "claude-shop", name: "notes", sign: "osascript" },
      { by: "hook", account: "claude-shop", sign: "afplay" },
    ]);
  });

  it("brings the CLI of a ticked account", () => {
    expect(ids(work({ cli: "copilot" }))).toEqual(["pack:copilot"]);
  });
});

describe("an own package", () => {
  it("is a plain name from one of three places", () => {
    expect(isOwnPackage({ from: "apt", name: "jq" })).toBe(true);
    expect(isOwnPackage({ from: "npm", name: "@acme/tool" })).toBe(true);
    for (const name of ["-o", "../x", "https://x.example/a.deb", "jq; id", "a b", "jq=1", ""]) {
      for (const from of ["apt", "npm", "pypi"]) expect(isOwnPackage({ from, name })).toBe(false);
    }
    expect(isOwnPackage({ from: "curl", name: "jq" })).toBe(false);
  });
});
