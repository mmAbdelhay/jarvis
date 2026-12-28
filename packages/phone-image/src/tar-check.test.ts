import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkArchive, problems } from "./tar-check.mjs";

const work = mkdtempSync(join(tmpdir(), "tar-check-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const file = (name: string, type = "0", link = "") => ({ name, type, link, size: 0 });

describe("an entry", () => {
  it.each([
    [file("usr/bin/a"), 0],
    [file("usr/bin/b", "2", "../lib/b"), 0],
    [file("etc/x", "2", "/usr/share/x"), 0],
    [file("../x"), 1],
    [file("/etc/passwd"), 1],
    [file("a/b", "2", "../../x"), 1],
    [file("a", "2", "x".repeat(101)), 1],
    [file("a", "1", "../x"), 1],
  ])("%o", (entry, count) => expect(problems(entry, new Set())).toHaveLength(count as number));

  it("may not be written through a link seen before", () => {
    const links = new Set<string>();
    problems(file("lib", "2", "usr/lib"), links);
    expect(problems(file("lib/x"), links)).toHaveLength(1);
  });
});

describe("an archive", () => {
  it("is read with its long names and links", async () => {
    const root = join(work, "root");
    const long = "n".repeat(90);
    mkdirSync(join(root, long, long), { recursive: true });
    writeFileSync(join(root, long, long, "f"), "12345");
    symlinkSync("t".repeat(101), join(root, "bad"));
    const archive = join(work, "a.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", root, "."], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    const result = await checkArchive(archive);
    expect(result.unpackedBytes).toBeGreaterThanOrEqual(5);
    expect(result.problems).toEqual(["bad: link target longer than 100 characters"]);
  });
});
