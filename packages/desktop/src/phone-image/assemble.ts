// Puts one part of the phone's Linux together from checked sources. Nothing of them is run: files
// are copied from archive to archive as the recipe says, and the result must have its checksum.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { createGunzip, createGzip } from "node:zlib";
import type { ReadableStream } from "node:stream/web";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import xz from "xz-decompress";
import type { Recipe, RecipeFile, Source } from "./recipe.js";
import { ByteReader, padding, readTar, TAR_END, tarHeader } from "./tar.js";

type Bytes = AsyncIterable<Uint8Array>;
/** One file inside a source; Debian's own control files are under `control/`. */
export type Member = { name: string; type: string; size: number; body: Bytes };

async function* joined(first: Uint8Array, rest: Bytes): Bytes {
  yield first;
  yield* rest;
}

/** Gzip or xz, told by the first bytes. */
export async function* unpacked(source: Bytes): AsyncGenerator<Uint8Array> {
  const pieces = source[Symbol.asyncIterator]();
  const first = await pieces.next();
  if (first.done) return;
  const all = joined(first.value, { [Symbol.asyncIterator]: () => pieces });
  if (first.value[0] === 0x1f && first.value[1] === 0x8b) {
    const from = Readable.from(all, { objectMode: false });
    const gunzip = createGunzip();
    from.on("error", (error) => gunzip.destroy(error));
    yield* from.pipe(gunzip) as Bytes;
  } else if (first.value[0] === 0xfd && first.value[1] === 0x37) {
    const web = Readable.toWeb(Readable.from(all, { objectMode: false })) as ReadableStream;
    yield* new xz.XzReadableStream(web as never) as unknown as Bytes;
  } else {
    yield* all;
  }
}

/** A .deb is an `ar` archive with two tars: what the package is told by, and its files. */
async function* debMembers(source: Bytes): AsyncGenerator<Member> {
  const reader = new ByteReader(source);
  if ((await reader.take(8))?.toString("latin1") !== "!<arch>\n") throw new Error("Not a .deb");
  for (;;) {
    const header = (await reader.take(60))?.toString("latin1");
    if (header === undefined) return;
    const name = header.slice(0, 16).trim();
    const size = Number(header.slice(48, 58));
    const body = reader.stream(size);
    const control = name.startsWith("control.tar");
    if (control || name.startsWith("data.tar")) {
      for await (const entry of readTar(unpacked(body))) {
        yield control ? { ...entry, name: `control/${entry.name}` } : entry;
      }
    }
    for await (const _ of body) {
      // The end of the tar may leave bytes of the compressed stream unread.
    }
    if (size % 2) await reader.take(1);
  }
}

export async function* members(kind: Source["kind"], file: Bytes): AsyncGenerator<Member> {
  if (kind === "file") yield { name: "", type: "0", size: Number.MAX_SAFE_INTEGER, body: file };
  else if (kind === "deb") yield* debMembers(file);
  else yield* readTar(unpacked(file));
}

/** An ELF file without its section table, which nothing needs to run it. */
export function trimHeader(header: Buffer): Buffer {
  if (header.length < 64 || header.toString("latin1", 0, 4) !== "\x7fELF" || header[4] !== 2) {
    throw new Error("Only a 64-bit ELF file can be cut");
  }
  const out = Buffer.from(header);
  out.fill(0, 40, 48);
  out.fill(0, 60, 64);
  return out;
}

async function* firstBytes(body: Bytes, file: RecipeFile): AsyncGenerator<Buffer> {
  const reader = new ByteReader(body);
  let left = file.size;
  if (file.trim) {
    yield trimHeader((await reader.take(64)) ?? Buffer.alloc(0));
    left -= 64;
  }
  yield* reader.stream(left);
}

export async function* recipeTar(
  recipe: Recipe,
  paths: { sources: readonly string[]; carried: string },
): AsyncGenerator<Buffer> {
  const { mtime } = recipe;
  for (const [path, mode] of recipe.folders) yield tarHeader({ path, type: "5", mode, mtime });
  const wanted = new Map<number, Map<string, RecipeFile[]>>();
  for (const file of recipe.files) {
    const members = wanted.get(file.from) ?? new Map<string, RecipeFile[]>();
    wanted.set(file.from, members.set(file.member, [...(members.get(file.member) ?? []), file]));
  }
  for (const [from, left] of [...wanted].sort(([a], [b]) => a - b)) {
    const kind = from === -1 ? "tar" : recipe.sources[from]?.kind;
    const path = from === -1 ? paths.carried : paths.sources[from];
    if (kind === undefined || path === undefined)
      throw new Error("The recipe names no such source");
    const file = createReadStream(path, { highWaterMark: 1 << 20 });
    try {
      // Always to the end: the xz library has room for a few streams, and one that is left early
      // keeps its place for good.
      for await (const member of members(kind, file)) {
        const files = left.get(member.name);
        if (files === undefined || member.type !== "0") continue;
        left.delete(member.name);
        const [only] = files;
        if (files.length === 1 && only !== undefined) {
          yield tarHeader({ ...only, type: "0", mtime });
          yield* firstBytes(member.body, only);
          yield padding(only.size);
        } else {
          const body: Uint8Array[] = [];
          for await (const piece of member.body) body.push(piece);
          for (const file of files) {
            yield tarHeader({ ...file, type: "0", mtime });
            yield* firstBytes(Readable.from(body), file);
            yield padding(file.size);
          }
        }
      }
    } finally {
      file.destroy();
    }
    const [missing] = left.keys();
    if (missing !== undefined) throw new Error(`Not in its source: ${missing}`);
  }
  // Last, so nothing is ever written through one.
  for (const [path, link] of recipe.links) {
    yield tarHeader({ path, type: "2", mode: 0o777, mtime, link });
  }
  yield TAR_END;
}

/** Writes the .tar.gz and answers its checksum and size. Throws when it is not the tested image. */
export async function assemble(
  recipe: Recipe,
  paths: { sources: readonly string[]; carried: string; out: string },
  o: {
    signal: AbortSignal;
    wrote(bytes: number): void;
    /** Release time only: told the checksum instead of being held to the recipe's. */
    learn?(sha256: string): void;
  },
): Promise<{ sha256: string; bytes: number }> {
  const inner = createHash("sha256");
  const outer = createHash("sha256");
  let bytes = 0;
  const file = await open(paths.out, "w");
  await pipeline(
    recipeTar(recipe, paths),
    async function* (tar) {
      // Small headers one by one would cost more than the files.
      let held: Buffer[] = [];
      let size = 0;
      for await (const piece of tar) {
        held.push(piece);
        size += piece.length;
        if (size < 1 << 20) continue;
        const block = Buffer.concat(held);
        held = [];
        size = 0;
        inner.update(block);
        o.wrote(block.length);
        yield block;
      }
      const block = Buffer.concat(held);
      inner.update(block);
      o.wrote(block.length);
      yield block;
    },
    createGzip({ level: 3, chunkSize: 1 << 18 }),
    async function* (packed: AsyncIterable<Buffer>) {
      for await (const chunk of packed) {
        outer.update(chunk);
        bytes += chunk.length;
        yield chunk;
      }
    },
    file.createWriteStream(),
    { signal: o.signal },
  );
  const sum = inner.digest("hex");
  if (o.learn) o.learn(sum);
  else if (sum !== recipe.tar.sha256) {
    throw new Error(`${recipe.manifest.name} is not the image that was tested`);
  }
  return { sha256: outer.digest("hex"), bytes };
}
