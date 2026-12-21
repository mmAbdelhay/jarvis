import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A tracker test's afterEach or afterAll that removes its temp folder (rm or rmSync) must remove
// it even when its setup failed (a timeout leaves `service`, `server` or `database` unset, and
// calling them throws): either the rm is the hook's only step, or it sits in the hook's `finally`.
// Otherwise the temp git repo stays in the system temp folder.

const TRACKER = fileURLToPath(new URL(".", import.meta.url));

const testFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : testFiles(path);
    }
    return entry.name.endsWith(".test.ts") ? [path] : [];
  });

// An afterEach or afterAll callback up to the line that closes it at the hook's own indentation.
const AFTER_HOOK = /^([ ]*)after(?:Each|All)\((?:async )?\(\) => \{\n([\s\S]*?)^\1\}/gmu;
const REMOVES = /\brm(?:Sync)?\(/u;

/** The after-hook bodies in a source that call rm() or rmSync() other than alone or in a finally. */
const unguardedCleanups = (source: string): string[] =>
  [...source.matchAll(AFTER_HOOK)]
    .map(([, , body = ""]) => body)
    .filter((body) => REMOVES.test(body))
    .filter((body) => {
      const steps = body
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("//"));
      const onlyRm = steps.length === 1 && /^(?:await rm|rmSync)\(/u.test(steps[0] ?? "");
      const inFinally = /\}\s*finally\s*\{[^}]*\brm(?:Sync)?\(/u.test(body);
      return !onlyRm && !inFinally;
    });

describe("tracker test cleanup", () => {
  it("removes each afterEach's and afterAll's temp folder even when setup failed", () => {
    const offenders = testFiles(TRACKER).flatMap((path) =>
      unguardedCleanups(readFileSync(path, "utf8")).map(
        (body) => `${relative(TRACKER, path)}: ${body.trim().split("\n")[0]}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("tells a guarded hook from one that skips its rm when a step throws", () => {
    const hook = (body: string) => `  afterEach(async () => {\n${body}\n  });\n`;
    expect(
      unguardedCleanups(hook("    await rm(root, { recursive: true, force: true });")),
    ).toEqual([]);
    expect(
      unguardedCleanups(
        hook(
          "    try {\n      service?.close();\n    } finally {\n      await rm(root, { recursive: true, force: true });\n    }",
        ),
      ),
    ).toEqual([]);
    expect(
      unguardedCleanups(
        hook("    service.close();\n    await rm(root, { recursive: true, force: true });"),
      ),
    ).toHaveLength(1);
    const allHook = (body: string) => `  afterAll(async () => {\n${body}\n  });\n`;
    expect(
      unguardedCleanups(
        allHook(
          "    await source.dispose();\n    await rm(root, { recursive: true, force: true });",
        ),
      ),
    ).toHaveLength(1);
    expect(
      unguardedCleanups(
        allHook(
          "    try {\n      await source?.dispose();\n    } finally {\n      await rm(root, { recursive: true, force: true });\n    }",
        ),
      ),
    ).toEqual([]);
    expect(
      unguardedCleanups(hook("    service.close();\n    rmSync(root, { recursive: true });")),
    ).toHaveLength(1);
    expect(
      unguardedCleanups(allHook("    rmSync(root, { recursive: true, force: true });")),
    ).toEqual([]);
    expect(
      unguardedCleanups(
        hook(
          "    try {\n      service.close();\n    } finally {\n      rmSync(root, { recursive: true, force: true });\n    }",
        ),
      ),
    ).toEqual([]);
    // And the scan reads real hooks: this folder has many.
    const scanned = testFiles(TRACKER).filter((path) =>
      [...readFileSync(path, "utf8").matchAll(AFTER_HOOK)].some(([, , body = ""]) =>
        REMOVES.test(body),
      ),
    );
    expect(scanned.length).toBeGreaterThanOrEqual(20);
  });
});
