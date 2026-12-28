// Brings one source of a recipe here. The address does not have to be trusted: only bytes with the
// recipe's checksum are kept.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Source } from "./recipe.js";

const STALLED_MS = 45_000;
const ROUNDS = 3;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Nobody has the file any more, or nothing could be reached. */
export class SourceUnavailable extends Error {
  constructor(
    readonly source: Source,
    readonly offline: boolean,
    detail: string,
  ) {
    super(`Could not download ${fileName(source)}: ${detail}`);
  }
}

export const fileName = (source: Source): string =>
  decodeURIComponent(source.urls[0]?.split("/").pop() ?? "").replace(/\?.*$/, "");

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** `oci://host/repository@sha256:…`: public registries want a token, which anyone may ask for. */
async function openUrl(fetcher: Fetch, url: string, signal: AbortSignal): Promise<Response> {
  const layer = /^oci:\/\/([^/]+)\/(.+)@(sha256:[0-9a-f]{64})$/.exec(url);
  if (layer === null) return fetcher(url, { signal });
  const [, host, repository, digest] = layer;
  const address = `https://${host}/v2/${repository}/blobs/${digest}`;
  const first = await fetcher(address, { signal });
  if (first.status !== 401) return first;
  await first.body?.cancel();
  const wanted = first.headers.get("www-authenticate") ?? "";
  const part = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(wanted)?.[1];
  const realm = part("realm");
  if (realm === undefined || !realm.startsWith("https://")) return first;
  const query = new URLSearchParams({
    service: part("service") ?? "",
    scope: part("scope") ?? `repository:${repository}:pull`,
  });
  const answer = (await (await fetcher(`${realm}?${query}`, { signal })).json()) as {
    token?: unknown;
  };
  return fetcher(address, { signal, headers: { authorization: `Bearer ${String(answer.token)}` } });
}

/** The path of the checked file. `got` is told the size of each piece, and takes back failed ones. */
export async function fetchSource(
  source: Source,
  folder: string,
  o: { fetch: Fetch; signal: AbortSignal; got(bytes: number): void; waitMs?: number },
): Promise<string> {
  const path = join(folder, source.sha256);
  // Only a checked file ever has this name, but the disk may have been touched since.
  if ((await stat(path).catch(() => undefined))?.size === source.bytes) {
    if ((await sha256Of(path)) === source.sha256) {
      o.got(source.bytes);
      return path;
    }
  }
  const part = `${path}.part`;
  let last = "no address";
  let answered = false;
  for (let round = 0; round < ROUNDS; round++) {
    if (round > 0) await new Promise((done) => setTimeout(done, (o.waitMs ?? 1_000) * round));
    for (const url of source.urls) {
      o.signal.throwIfAborted();
      const stalled = new AbortController();
      let timer = setTimeout(() => stalled.abort(), STALLED_MS);
      const signal = AbortSignal.any([o.signal, stalled.signal]);
      let received = 0;
      try {
        const response = await openUrl(o.fetch, url, signal);
        answered = true;
        if (!response.ok || response.body === null) throw new Error(`answer ${response.status}`);
        const hash = createHash("sha256");
        const file = await open(part, "w");
        try {
          for await (const chunk of response.body) {
            clearTimeout(timer);
            timer = setTimeout(() => stalled.abort(), STALLED_MS);
            received += chunk.length;
            if (received > source.bytes) throw new Error("not the expected file");
            hash.update(chunk);
            await file.write(chunk);
            o.got(chunk.length);
          }
        } finally {
          await file.close();
        }
        if (hash.digest("hex") !== source.sha256) throw new Error("not the expected file");
        await rename(part, path);
        return path;
      } catch (error) {
        o.got(-received);
        await rm(part, { force: true });
        o.signal.throwIfAborted();
        last = error instanceof Error ? error.message : String(error);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  throw new SourceUnavailable(source, !answered, last);
}
