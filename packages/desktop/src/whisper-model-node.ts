// The Node/Electron bindings of whisper-model.ts: real files and a streamed fetch.
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import {
  createWhisperModels,
  type ModelFs,
  type ModelProgress,
  sha256File,
  type Transfer,
  type WhisperModels,
} from "./whisper-model.js";

const nodeFs: ModelFs = {
  mkdir: async (p) => void (await mkdir(p, { recursive: true })),
  size: async (p) => {
    try {
      return (await stat(p)).size;
    } catch {
      return undefined;
    }
  },
  readText: async (p) => {
    try {
      return await readFile(p, "utf8");
    } catch {
      return undefined;
    }
  },
  writeText: (p, t) => writeFile(p, t, "utf8"),
  rename,
  rm: (p) => rm(p, { recursive: true, force: true }),
  sha256: sha256File,
};

/** Only https://huggingface.co/... (and the CDN it redirects to) is ever fetched. */
export const fetchTransfer: Transfer = async (url, dest, onBytes, signal) => {
  if (!url.startsWith("https://huggingface.co/")) throw new Error("host");
  const res = await fetch(url, { signal, redirect: "follow" });
  if (!res.ok || res.body === null) throw new Error(`status ${res.status}`);
  const body = Readable.fromWeb(res.body as never);
  body.on("data", (c: Buffer) => onBytes(c.length));
  await pipeline(body, createWriteStream(dest), { signal });
};

export function createNodeWhisperModels(
  root: string,
  onProgress: (p: ModelProgress) => void,
  log: (token: string) => void,
): WhisperModels {
  return createWhisperModels({
    root,
    fs: nodeFs,
    transfer: fetchTransfer,
    toFileUrl: (p) => pathToFileURL(p).href,
    join,
    onProgress,
    log,
  });
}
