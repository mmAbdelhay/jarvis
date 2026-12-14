import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Until the write actions arrive (P4, plan → confirm), the tracker must stay read-only on
// GitHub: only the client itself may name its write methods. Remove this guard in P4.
const WRITE_METHODS = ["createPullRequest", "mergePullRequest", "updatePullRequestBase"];

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const ROOTS = [
  "packages/platform/src/tracker",
  "packages/desktop/src",
  "packages/desktop/renderer",
];
const ALLOWED = new Set(["packages/platform/src/tracker/github/client.ts"]);

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return ["node_modules", "dist", "vendor", "__fixtures__"].includes(entry.name)
        ? []
        : sourceFiles(path);
    }
    return /\.(ts|cts|mts)$/u.test(entry.name) && !/\.test\.ts$/u.test(entry.name) ? [path] : [];
  });

describe("GitHub writes before the actions phase", () => {
  it("are named nowhere but the client", () => {
    const offenders = ROOTS.flatMap((root) => sourceFiles(join(REPO_ROOT, root)))
      .map((path) => relative(REPO_ROOT, path).split("\\").join("/"))
      .filter((path) => !ALLOWED.has(path))
      .flatMap((path) => {
        const code = readFileSync(join(REPO_ROOT, path), "utf8");
        return WRITE_METHODS.filter((name) => new RegExp(`\\b${name}\\b`, "u").test(code)).map(
          (name) => `${path} -> ${name}`,
        );
      });
    expect(offenders).toEqual([]);
  });

  it("finds the client's own write methods, so the scan is not empty", () => {
    const client = readFileSync(
      join(REPO_ROOT, "packages/platform/src/tracker/github/client.ts"),
      "utf8",
    );
    for (const name of WRITE_METHODS) {
      expect(client).toMatch(new RegExp(`\\b${name}\\b`, "u"));
    }
  });
});
