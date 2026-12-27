// Builds the chosen parts of a phone's image on this laptop out of the recipes the app came with:
// brings the makers' downloads, puts each part together, and keeps the finished parts, so another
// phone or a changed choice needs only what is new.
import { mkdir, readFile, rename, rm, statfs, writeFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { PHONE_PACKS, type PhoneImagePart, type PhonePartState } from "@jarvis/wire";
import { type RunJob, runInWorker } from "./assemble-job.js";
import { type Fetch, fetchSource, fileName, SourceUnavailable } from "./fetch.js";
import { readRecipe, type Recipe, type Source } from "./recipe.js";

export type PartName = PhoneImagePart["name"];
export type FinishedPart = {
  name: PartName;
  version: string;
  sha256: string;
  bytes: number;
  unpackedBytes: number;
  path: string;
};

const NAMES: readonly PartName[] = ["base", ...PHONE_PACKS];
const AT_ONCE = 4;
/** For the system and what else runs meanwhile. */
const SPARE_BYTES = 1024 ** 3;

export class NoSpace extends Error {
  constructor(readonly needs: number) {
    super("Not enough free space to build the image");
  }
}

export type ImageBuilder = ReturnType<typeof createImageBuilder>;

export function createImageBuilder(deps: {
  /** Where the app's recipes are; a build from source has none. */
  recipes: string;
  work: string;
  fetch: Fetch;
  run?: RunJob;
  freeBytes?: () => Promise<number>;
  waitMs?: number;
}) {
  const run = deps.run ?? runInWorker;
  const sourcesFolder = join(deps.work, "downloads");
  const partsFolder = join(deps.work, "parts");
  const freeBytes =
    deps.freeBytes ??
    (async () => {
      const disk = await statfs(deps.work);
      return disk.bavail * disk.bsize;
    });
  let read: Promise<Map<PartName, Recipe>> | undefined;

  const recipePath = (name: PartName) => join(deps.recipes, `${name}.recipe.json.gz`);
  const recipes = () =>
    (read ??= (async () => {
      const found = new Map<PartName, Recipe>();
      for (const name of NAMES) {
        const packed = await readFile(recipePath(name)).catch(() => undefined);
        if (packed !== undefined) found.set(name, readRecipe(packed));
      }
      return found;
    })());

  const recordOf = (name: PartName, recipe: Recipe) =>
    join(partsFolder, `${name}-${recipe.tar.sha256}`);

  /** A part built before, from this very recipe. */
  async function finished(name: PartName, recipe: Recipe): Promise<FinishedPart | undefined> {
    const at = recordOf(name, recipe);
    try {
      const { sha256, bytes } = JSON.parse(await readFile(`${at}.json`, "utf8")) as {
        sha256: string;
        bytes: number;
      };
      const path = `${at}.tar.gz`;
      if ((await stat(path)).size !== bytes) return undefined;
      const { version, unpackedBytes } = recipe.manifest;
      return { name, version, sha256, bytes, unpackedBytes: Number(unpackedBytes), path };
    } catch {
      return undefined;
    }
  }

  /** Parts of an older Jarvis go; those of this one stay. */
  async function tidy(all: Map<PartName, Recipe>): Promise<void> {
    const keep = [...all].map(([name, recipe]) => `${name}-${recipe.tar.sha256}`);
    for (const file of await readdir(partsFolder).catch(() => [])) {
      if (!keep.some((name) => file.startsWith(name))) {
        await rm(join(partsFolder, file), { force: true });
      }
    }
  }

  return {
    /** What this Jarvis can build; empty when it came without recipes. */
    async catalog(): Promise<PhoneImagePart[]> {
      const all = await recipes();
      return Promise.all(
        [...all].map(async ([name, recipe]) => ({
          name,
          version: recipe.manifest.version,
          downloadBytes: recipe.sources.reduce((n, source) => n + source.bytes, 0),
          packedBytes: recipe.packedBytes,
          unpackedBytes: Number(recipe.manifest["unpackedBytes"]),
          built: (await finished(name, recipe)) !== undefined,
        })),
      );
    },

    /**
     * Every part that could be built. One that failed is told as such, and the others go on;
     * building again brings only what is missing.
     */
    async build(
      names: readonly PartName[],
      o: { signal: AbortSignal; told(name: PartName, state: PhonePartState): void },
    ): Promise<FinishedPart[]> {
      const all = await recipes();
      await mkdir(sourcesFolder, { recursive: true });
      await mkdir(partsFolder, { recursive: true });
      await tidy(all);
      const done = new Map<PartName, FinishedPart>();
      const todo: { name: PartName; recipe: Recipe }[] = [];
      for (const name of NAMES.filter((entry) => names.includes(entry))) {
        const recipe = all.get(name);
        if (recipe === undefined) throw new Error(`No recipe for ${name}`);
        const before = await finished(name, recipe);
        if (before === undefined) {
          todo.push({ name, recipe });
          o.told(name, { state: "waiting" });
        } else {
          done.set(name, before);
          o.told(name, { state: "ready", bytes: before.bytes });
        }
      }

      const wanted = new Map<string, Source>();
      for (const { recipe } of todo) {
        for (const source of recipe.sources) wanted.set(source.sha256, source);
      }
      const here = new Set(await readdir(sourcesFolder));
      const missing = [...wanted.values()].filter((source) => !here.has(source.sha256));
      const needs =
        missing.reduce((n, source) => n + source.bytes, 0) +
        todo.reduce((n, { recipe }) => n + recipe.packedBytes * 1.1, 0) +
        SPARE_BYTES;
      if (todo.length > 0 && (await freeBytes()) < needs) throw new NoSpace(needs);

      // One download at a time per file, however many parts take something from it.
      const brought = new Map<string, Promise<string>>();
      const got = new Map<string, number>();
      const watchers = new Set<() => void>();
      let running = 0;
      const queue: (() => void)[] = [];
      const bring = (source: Source): Promise<string> => {
        const known = brought.get(source.sha256);
        if (known !== undefined) return known;
        const path = (async () => {
          if (running >= AT_ONCE) await new Promise<void>((next) => queue.push(next));
          running++;
          try {
            return await fetchSource(source, sourcesFolder, {
              fetch: deps.fetch,
              signal: o.signal,
              got: (bytes) => {
                got.set(source.sha256, (got.get(source.sha256) ?? 0) + bytes);
                for (const watcher of watchers) watcher();
              },
              ...(deps.waitMs === undefined ? {} : { waitMs: deps.waitMs }),
            });
          } finally {
            running--;
            queue.shift()?.();
          }
        })();
        path.catch(() => undefined);
        brought.set(source.sha256, path);
        return path;
      };

      let failed = false;
      for (const { name, recipe } of todo) {
        const total = recipe.sources.reduce((n, source) => n + source.bytes, 0);
        let last = -1;
        const watch = () => {
          const have = recipe.sources.reduce((n, { sha256 }) => n + (got.get(sha256) ?? 0), 0);
          // A hundred steps are enough for a bar.
          const step = Math.floor((have / Math.max(1, total)) * 100);
          if (step === last) return;
          last = step;
          o.told(name, { state: "downloading", done: have, total });
        };
        watchers.add(watch);
        try {
          watch();
          const settled = await Promise.allSettled(recipe.sources.map(bring));
          watchers.delete(watch);
          o.signal.throwIfAborted();
          const problem = settled.find((entry) => entry.status === "rejected");
          if (problem !== undefined) throw problem.reason;
          const sources = settled.map((entry) => (entry.status === "fulfilled" ? entry.value : ""));
          const at = recordOf(name, recipe);
          o.told(name, { state: "building", done: 0, total: recipe.tar.bytes });
          const built = await run(
            {
              recipe: recipePath(name),
              sources,
              carried: join(deps.recipes, `${name}.carry.tar.gz`),
              out: `${at}.part`,
            },
            {
              signal: o.signal,
              wrote: (bytes) =>
                o.told(name, { state: "building", done: bytes, total: recipe.tar.bytes }),
            },
          );
          await rename(`${at}.part`, `${at}.tar.gz`);
          await writeFile(`${at}.json`, JSON.stringify(built));
          const part = await finished(name, recipe);
          if (part === undefined) throw new Error("The finished part is not on the disk");
          done.set(name, part);
          o.told(name, { state: "ready", bytes: part.bytes });
        } catch (error) {
          await rm(`${recordOf(name, recipe)}.part`, { force: true });
          o.signal.throwIfAborted();
          failed = true;
          o.told(name, {
            state: "failed",
            ...(error instanceof SourceUnavailable
              ? { file: fileName(error.source), offline: error.offline }
              : { detail: error instanceof Error ? error.message.slice(0, 300) : "" }),
          });
        } finally {
          watchers.delete(watch);
        }
      }
      // The parts are kept, what they were made from is not needed again.
      if (!failed) await rm(sourcesFolder, { recursive: true, force: true });
      return NAMES.flatMap((name) => done.get(name) ?? []);
    },
  };
}
