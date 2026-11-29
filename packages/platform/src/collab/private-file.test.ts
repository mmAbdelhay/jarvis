import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writePrivateFileAtomic } from "./private-file.js";

describe("writePrivateFileAtomic", () => {
  it("creates the parent, writes, overwrites, leaves no temp file", async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-pf-"));
    const file = join(root, "sub", "secret");
    await writePrivateFileAtomic(file, "one");
    await writePrivateFileAtomic(file, "two");
    expect(await readFile(file, "utf8")).toBe("two");
    expect(await readdir(join(root, "sub"))).toEqual(["secret"]);
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(root, "sub"))).mode & 0o777).toBe(0o700);
    }
  });
});
