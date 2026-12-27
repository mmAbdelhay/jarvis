import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { build, excluded } from "./pack.mjs";
import { addedEntries, applyPacks, mergeEntries } from "./packs.mjs";

const stanza = (name: string, version = "1") =>
  `Package: ${name}\nStatus: install ok installed\nArchitecture: arm64\nVersion: ${version}`;
// As dpkg writes it: a blank line after every entry, the last one too.
const status = (...list: string[]) => `${list.join("\n\n")}\n\n`;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tree(files: Record<string, string>, into?: string) {
  const root = into ?? mkdtempSync(join(tmpdir(), "phone-image-"));
  if (!into) made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("merging shared files", () => {
  it("adds and replaces package entries", () => {
    const before = status(stanza("libc"), stanza("ssl"));
    const fragment = addedEntries(
      before,
      status(stanza("libc"), stanza("ssl", "2"), stanza("php")),
      "package",
    );
    expect(fragment).toBe(status(stanza("ssl", "2"), stanza("php")));
    expect(mergeEntries(before, fragment, "package")).toBe(
      status(stanza("libc"), stanza("ssl", "2"), stanza("php")),
    );
  });

  it("unions group members and keeps one user of a name", () => {
    expect(mergeEntries("www:x:33:a\n", "www:x:33:b\n", "group")).toBe("www:x:33:a,b\n");
    expect(mergeEntries("root:x:0\n", "redis:x:100\n", "account")).toBe("root:x:0\nredis:x:100\n");
  });
});

describe("what a pack leaves out", () => {
  it.each([
    ["var/lib/apt/lists/x", true],
    ["usr/share/doc/git/README", true],
    ["usr/share/doc/git/copyright", false],
    ["usr/share/man/man1/a.1", true],
    ["etc/ld.so.cache", true],
    ["usr/bin/php", false],
  ])("%s", (path, out) => expect(excluded(path, true)).toBe(out));
});

describe("packs built and applied", () => {
  const shared = "var/lib/dpkg/status";

  function images() {
    const os = { [shared]: status(stanza("libc")), "etc/group": "root:x:0:\n" };
    const roots = tree({});
    const make = (name: string, files: Record<string, string>) =>
      tree({ ...os, ...files }, join(roots, name));
    make("os", {});
    make("base", { "opt/jarvis/a.js": "1" });
    make("php", { [shared]: status(stanza("libc"), stanza("php")), "usr/bin/php": "p" });
    make("go", { [shared]: status(stanza("libc"), stanza("go")), "usr/bin/go": "g" });
    return roots;
  }

  const unpack = (archive: string, into: string) =>
    execFileSync("tar", ["-xzf", archive, "-C", into]);

  // GNU tar's options are needed to build; the container test covers other hosts.
  it.runIf(process.platform === "linux")("gives the same database in either order", () => {
    const roots = images();
    const out = tree({});
    build({ roots, out, version: "v1", packs: ["php", "go"] });
    const results = [
      ["php", "go"],
      ["go", "php"],
    ].map((order) => {
      const root = tree({});
      unpack(join(out, "base.tar.gz"), root);
      for (const pack of order) unpack(join(out, `${pack}.tar.gz`), root);
      expect(applyPacks(root).applied).toEqual(["go", "php"]);
      expect(applyPacks(root).applied).toEqual([]);
      return readFileSync(join(root, shared), "utf8").split("\n\n").filter(Boolean).sort();
    });
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toHaveLength(3);
  });

  it("merges what a pack carries, and skips a pack of another base", () => {
    const root = tree({
      "var/lib/jarvis-phone/base.json": '{"baseId":"b1"}',
      [shared]: status(stanza("libc")),
      "var/lib/jarvis-phone/packs/php/pack.json": '{"baseId":"b1","version":"v1"}',
      "var/lib/jarvis-phone/packs/php/merge/var/lib/dpkg/status": status(stanza("php")),
      "var/lib/jarvis-phone/packs/old/pack.json": '{"baseId":"b0","version":"v1"}',
      "var/lib/jarvis-phone/packs/old/merge/var/lib/dpkg/status": status(stanza("old")),
    });
    let refreshed = 0;
    expect(applyPacks(root, () => refreshed++)).toEqual({
      installed: ["php"],
      applied: ["php"],
      mismatched: ["old"],
    });
    expect(readFileSync(join(root, shared), "utf8")).toBe(status(stanza("libc"), stanza("php")));
    expect(existsSync(join(root, `${shared}.new`))).toBe(false);
    applyPacks(root, () => refreshed++);
    expect(refreshed).toBe(1);
  });
});
