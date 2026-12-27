// recipe.mjs, the release-time writer of the recipes: what it reads out of its inputs.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Found = { kind: string; urls: string[]; sha256: string };
const { dockerfileSources, loadedBytes } = (await import(
  new URL("../recipe-sources.mjs", import.meta.url).href
)) as {
  dockerfileSources(text: string): Found[];
  loadedBytes(header: Buffer): number;
};

describe("the Dockerfile's downloads", () => {
  it("pairs each address with the checksum that follows it, and leaves keys out", () => {
    const [a, b] = ["a".repeat(64), "b".repeat(64)];
    const text = [
      `RUN curl -fsSLo /key.gpg https://maker.test/key.gpg && echo '${a}  /key.gpg' | sha256sum -c`,
      `RUN curl -fsSLo /x.tgz https://maker.test/x.tgz \\`,
      ` && echo '${b}  /x.tgz' | sha256sum -c`,
    ].join("\n");
    expect(dockerfileSources(text)).toEqual([
      { kind: "tar", urls: ["https://maker.test/x.tgz"], sha256: b },
    ]);
  });

  it("finds a different checksum for every one of the real file", async () => {
    const path = fileURLToPath(new URL("../Dockerfile", import.meta.url));
    const found = dockerfileSources(await readFile(path, "utf8"));
    expect(found.length).toBeGreaterThan(5);
    expect(new Set(found.map(({ sha256 }) => sha256)).size).toBe(found.length);
  });
});

describe("where a program's loaded bytes end", () => {
  const elf = (segments: [offset: number, size: number][]) => {
    const header = Buffer.alloc(4_096);
    header.writeBigUInt64LE(64n, 32);
    header.writeUInt16LE(56, 54);
    header.writeUInt16LE(segments.length, 56);
    segments.forEach(([offset, size], i) => {
      header.writeBigUInt64LE(BigInt(offset), 64 + i * 56 + 8);
      header.writeBigUInt64LE(BigInt(size), 64 + i * 56 + 32);
    });
    return header;
  };

  it("is the end of the last segment, in whatever order they are", () => {
    expect(
      loadedBytes(
        elf([
          [9_000, 500],
          [0, 4_000],
        ]),
      ),
    ).toBe(9_500);
  });

  it("is never inside the program headers", () => {
    expect(loadedBytes(elf([[0, 10]]))).toBe(120);
  });
});
