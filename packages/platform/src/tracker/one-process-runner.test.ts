import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Tracker git must run only through git/run.ts (isolated from the user's git config, never
// prompting), and every other command through process/run-command.ts. Nothing else in the
// tracker may spawn a process or use simple-git (architecture.md, "A second git runner").
const TRACKER_ROOT = fileURLToPath(new URL("./", import.meta.url));
const RUNNERS = new Set(["git/run.ts", "process/run-command.ts"]);
const FORBIDDEN = /["'](?:node:)?child_process["']|["']simple-git["']/u;

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      // The test kit keeps its own isolated git runner, on purpose (it must not use the one it tests).
      return entry.name === "__fixtures__" ? [] : sourceFiles(path);
    }
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });

describe("tracker process runners", () => {
  it("are the only tracker files that spawn processes", () => {
    const offenders = sourceFiles(TRACKER_ROOT)
      .map((path) => relative(TRACKER_ROOT, path).split("\\").join("/"))
      .filter((path) => !RUNNERS.has(path))
      .filter((path) => FORBIDDEN.test(readFileSync(join(TRACKER_ROOT, path), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("recognises both forbidden imports, so the scan is not empty", () => {
    expect(FORBIDDEN.test(readFileSync(join(TRACKER_ROOT, "git/run.ts"), "utf8"))).toBe(true);
    expect(FORBIDDEN.test('import simpleGit from "simple-git";')).toBe(true);
  });
});
