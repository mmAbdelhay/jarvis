import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Every GitHub write follows plan → confirm (P4): only the client itself and the action executors
// under actions/ may name its write methods; the service, IPC and renderer never call them.
const WRITE_METHODS = ["createPullRequest", "mergePullRequest", "updatePullRequestBase"];

const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
// Every package's src plus the renderer: all the code that ships, so a write called from another
// package (or through the tracker's index) is caught as surely as one in the tracker.
const ROOTS = [
  ...readdirSync(join(REPO_ROOT, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/src`),
  "packages/desktop/renderer",
].filter((root) => existsSync(join(REPO_ROOT, root)));
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs"];
const CLIENT = "packages/platform/src/tracker/github/client.ts";
const ACTIONS = "packages/platform/src/tracker/actions/";
const isAllowed = (path: string) => path === CLIENT || path.startsWith(ACTIONS);

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return ["node_modules", "dist", "vendor", "__fixtures__"].includes(entry.name)
        ? []
        : sourceFiles(path);
    }
    return SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension)) &&
      !/\.test\./u.test(entry.name)
      ? [path]
      : [];
  });

describe("GitHub writes", () => {
  it("are named nowhere but the client and the action executors", () => {
    const offenders = ROOTS.flatMap((root) => sourceFiles(join(REPO_ROOT, root)))
      .map((path) => relative(REPO_ROOT, path).split("\\").join("/"))
      .filter((path) => !isAllowed(path))
      .flatMap((path) => {
        const code = readFileSync(join(REPO_ROOT, path), "utf8");
        return WRITE_METHODS.filter((name) => new RegExp(`\\b${name}\\b`, "u").test(code)).map(
          (name) => `${path} -> ${name}`,
        );
      });
    expect(offenders).toEqual([]);
  });

  it("finds the client's own write methods, so the scan is not empty", () => {
    expect(ROOTS).toEqual(
      expect.arrayContaining([
        "packages/platform/src",
        "packages/core/src",
        "packages/desktop/src",
        "packages/desktop/renderer",
      ]),
    );
    const client = readFileSync(join(REPO_ROOT, CLIENT), "utf8");
    for (const name of WRITE_METHODS) {
      expect(client).toMatch(new RegExp(`\\b${name}\\b`, "u"));
    }
  });
});
