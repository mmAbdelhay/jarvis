import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildVsix, zip } from "./zip.js";

const hasUnzip = existsSync("/usr/bin/unzip");

describe.skipIf(!hasUnzip)("zip", () => {
  it("writes an archive unzip reads back byte for byte", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-zip-"));
    try {
      const big = Buffer.from("abc\n".repeat(5000));
      const bytes = zip([
        { name: "a.txt", data: Buffer.from("hello") },
        { name: "dir/b.js", data: big },
        { name: "empty", data: Buffer.alloc(0) },
      ]);
      const file = join(dir, "x.zip");
      await writeFile(file, bytes);
      execFileSync("/usr/bin/unzip", ["-tq", file]);
      const list = execFileSync("/usr/bin/unzip", ["-Z1", file]).toString().trim().split("\n");
      expect(list).toEqual(["a.txt", "dir/b.js", "empty"]);
      expect(execFileSync("/usr/bin/unzip", ["-p", file, "dir/b.js"]).equals(big)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("packs a vsix with the manifest under extension/", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jarvis-vsix-"));
    try {
      const file = join(dir, "x.vsix");
      await writeFile(
        file,
        buildVsix({
          manifest: {
            name: "jarvis-coedit",
            publisher: "jarvis",
            version: "1.2.3",
            displayName: "Jarvis <live>",
            description: "d",
            engines: { vscode: "^1.90.0" },
          },
          files: [{ name: "extension.js", data: Buffer.from("module.exports={}") }],
        }),
      );
      const list = execFileSync("/usr/bin/unzip", ["-Z1", file]).toString().trim().split("\n");
      expect(list).toEqual([
        "[Content_Types].xml",
        "extension.vsixmanifest",
        "extension/package.json",
        "extension/extension.js",
      ]);
      const xml = execFileSync("/usr/bin/unzip", ["-p", file, "extension.vsixmanifest"]).toString();
      expect(xml).toContain('Id="jarvis-coedit" Version="1.2.3" Publisher="jarvis"');
      expect(xml).toContain("Jarvis &lt;live&gt;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("zip names", () => {
  it.each(["/abs", "../up", "a\\b", ""])("refuses %j", (name) => {
    expect(() => zip([{ name, data: Buffer.alloc(0) }])).toThrow();
  });
});
