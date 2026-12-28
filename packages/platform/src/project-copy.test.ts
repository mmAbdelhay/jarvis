import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBundle, localBranches, openSafeGit } from "./project-copy.js";

vi.setConfig({ testTimeout: 60_000 });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "copy-bundle-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("createBundle", () => {
  it("writes the same bytes again, so an interrupted copy can carry on", async () => {
    const run = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: dir,
      });
    run("init", "-q", "-b", "main");
    // Loose and similar, so each bundle computes its own deltas.
    for (let commit = 0; commit < 4; commit += 1) {
      for (let file = 0; file < 150; file += 1) {
        const lines = Array.from(
          { length: 80 },
          (_, line) => `${file % 7} ${line * file} ${commit}`,
        );
        writeFileSync(join(dir, `f${file}.txt`), lines.join("\n"));
      }
      run("add", "-A");
      run("commit", "-qm", `c${commit}`);
    }
    // Several threads may cut deltas differently from run to run. That is rare, so this also passes
    // without createBundle's single thread on most machines: it guards the result, not the setting.
    run("config", "pack.threads", "8");
    const git = await openSafeGit(dir, process.env);
    if (git === undefined) throw new Error("no repository");
    const branches = await localBranches(git);
    const hashes = new Set<string>();
    for (let round = 0; round < 6; round += 1) {
      const file = join(dir, `.git/b${round}`);
      expect(await createBundle(git, file, branches, [], [])).toBe(true);
      hashes.add(createHash("sha256").update(readFileSync(file)).digest("hex"));
    }
    expect(hashes.size).toBe(1);
  });
});
