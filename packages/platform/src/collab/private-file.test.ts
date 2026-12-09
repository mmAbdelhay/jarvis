import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { writeFileAtomic, writePrivateFileAtomic } from "./private-file.js";

const failWrite = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const fh = await real.open(...args);
      if (failWrite.on) {
        fh.writeFile = async () => {
          throw new Error("ENOSPC");
        };
      }
      return fh;
    },
  };
});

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

describe("writeFileAtomic", () => {
  it("replaces a file in place with the given mode and leaves no temp file", async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-wfa-"));
    const file = join(root, "a.ts");
    await writeFile(file, "old");
    await writeFileAtomic(file, "new", 0o640);
    expect(await readFile(file, "utf8")).toBe("new");
    expect(await readdir(root)).toEqual(["a.ts"]);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o640);
  });

  it("never creates a missing directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-wfa-"));
    await expect(writeFileAtomic(join(root, "gone", "a.ts"), "x", 0o644)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
});

describe("atomic write failures", () => {
  it("removes the temp file when the write itself fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "jarvis-wfa-"));
    const file = join(root, "a.ts");
    await writeFile(file, "old");
    failWrite.on = true;
    try {
      await expect(writeFileAtomic(file, "new", 0o644)).rejects.toThrow("ENOSPC");
    } finally {
      failWrite.on = false;
    }
    expect(await readdir(root)).toEqual(["a.ts"]);
    expect(await readFile(file, "utf8")).toBe("old");
  });
});
