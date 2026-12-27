import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { PhonePartState } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunJob } from "./assemble-job.js";
import { createImageBuilder, NoSpace, type PartName } from "./build.js";
import type { Recipe, Source } from "./recipe.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const source = (name: string): Source => ({
  kind: "file",
  urls: [`https://maker.test/${name}`],
  sha256: sha(name),
  bytes: name.length,
});

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "phone-build-"));
  await mkdir(join(folder, "recipes"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

async function recipe(name: PartName, sources: Source[], tar: string = name): Promise<void> {
  const body: Recipe = {
    format: 1,
    manifest: { name, version: "1", arch: "arm64", entries: 1, unpackedBytes: 500 },
    tar: { sha256: sha(tar), bytes: 1_000 },
    packedBytes: 100,
    mtime: 1,
    sources,
    folders: [],
    files: [],
    links: [],
  };
  await writeFile(
    join(folder, "recipes", `${name}.recipe.json.gz`),
    gzipSync(JSON.stringify(body)),
  );
}

function setup(over: { down?: Set<string>; free?: number; run?: RunJob } = {}) {
  const asked: string[] = [];
  const run = vi.fn<RunJob>(
    over.run ??
      (async (job, o) => {
        o.wrote(1_000);
        const all = await Promise.all(job.sources.map((path) => readFile(path, "utf8")));
        await writeFile(job.out, all.join("+"));
        return { sha256: sha(all.join("+")), bytes: all.join("+").length };
      }),
  );
  const builder = createImageBuilder({
    recipes: join(folder, "recipes"),
    work: join(folder, "work"),
    fetch: async (url) => {
      const name = url.split("/").pop() ?? "";
      asked.push(name);
      return over.down?.has(name) ? new Response("", { status: 503 }) : new Response(name);
    },
    run,
    freeBytes: async () => over.free ?? 1e12,
    waitMs: 1,
  });
  const told: [PartName, PhonePartState][] = [];
  const build = (names: PartName[], signal = new AbortController().signal) =>
    builder.build(names, { signal, told: (name, state) => told.push([name, state]) });
  const last = (name: PartName) => told.filter(([n]) => n === name).at(-1)?.[1];
  return { builder, build, told, last, asked, run };
}

describe("building a phone's image", () => {
  it("has nothing to offer without recipes", async () => {
    expect(await setup().builder.catalog()).toEqual([]);
  });

  it("brings a download two parts share once, and tidies up after", async () => {
    await recipe("base", [source("node"), source("git")]);
    await recipe("go", [source("git"), source("golang")]);
    const w = setup();
    const parts = await w.build(["go", "base"]);
    expect(parts.map(({ name, bytes }) => [name, bytes])).toEqual([
      ["base", 8],
      ["go", 10],
    ]);
    expect(await readFile(parts[0]?.path ?? "", "utf8")).toBe("node+git");
    expect(w.asked.sort()).toEqual(["git", "golang", "node"]);
    expect(w.told).toContainEqual(["base", { state: "downloading", done: 7, total: 7 }]);
    expect(w.told).toContainEqual(["go", { state: "building", done: 1_000, total: 1_000 }]);
    expect(await readdir(join(folder, "work"))).toEqual(["parts"]);
  });

  it("takes a part it has built before", async () => {
    await recipe("base", [source("node")]);
    const first = await setup().build(["base"]);
    const again = setup();
    expect(await again.build(["base"])).toEqual(first);
    expect(again.asked).toEqual([]);
    expect((await again.builder.catalog())[0]).toMatchObject({ name: "base", built: true });
  });

  it("builds again, and drops the old one, when a new Jarvis has another recipe", async () => {
    await recipe("base", [source("node")]);
    await setup().build(["base"]);
    await recipe("base", [source("newer")], "other");
    await setup().build(["base"]);
    expect(await readdir(join(folder, "work", "parts"))).toHaveLength(2);
  });

  it("goes on with the others when one download fails, and brings only that one next time", async () => {
    await recipe("base", [source("node")]);
    await recipe("php", [source("php"), source("mysql")]);
    const down = new Set(["mysql"]);
    const w = setup({ down });
    expect((await w.build(["base", "php"])).map(({ name }) => name)).toEqual(["base"]);
    expect(w.last("php")).toEqual({ state: "failed", file: "mysql", offline: false });
    const again = setup();
    expect(await again.build(["base", "php"])).toHaveLength(2);
    expect(again.asked).toEqual(["mysql"]);
  });

  it("does not begin without enough space", async () => {
    await recipe("base", [source("node")]);
    const w = setup({ free: 1e6 });
    await expect(w.build(["base"])).rejects.toThrow(NoSpace);
    expect(w.asked).toEqual([]);
  });

  it("stops when it is cancelled and leaves no half part", async () => {
    await recipe("base", [source("node")]);
    const stop = new AbortController();
    const w = setup({
      run: async (job, o) => {
        await writeFile(job.out, "half");
        stop.abort();
        o.signal.throwIfAborted();
        return { sha256: "", bytes: 0 };
      },
    });
    await expect(w.build(["base"], stop.signal)).rejects.toThrow();
    expect(await readdir(join(folder, "work", "parts"))).toEqual([]);
  });
});
