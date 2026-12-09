// Beta 2 captions: the speech model, downloaded once on first use and kept under the app's
// userData/models. The renderer's worker reads it from there (a file:// URL); nothing is fetched
// by a renderer. The download is the main process's: a fixed repository at a pinned revision, a
// fixed allow-list of file names, a size and a sha256 for every file, written to a ".part" file and
// renamed only once it checks out. Nothing here knows Electron: fs and the transfer are injected.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

export type ModelFile = { path: string; size: number; sha256: string };

/**
 * whisper-base, 8-bit quantized (encoder + merged decoder), multilingual, from Xenova's
 * transformers.js ports. Pinned to one commit; every hash below was taken from that commit
 * (Hugging Face's own LFS hash for the two onnx files, our own sha256 of the small ones).
 */
export const WHISPER_MODEL = {
  /** The folder name under userData/models, and the id the worker loads. */
  name: "whisper-base",
  repo: "Xenova/whisper-base",
  rev: "64da57285918e20ea79ea5c88eed7197933abaa8",
  files: [
    {
      path: "added_tokens.json",
      size: 2082,
      sha256: "ce949fe720c14311cb6c446e69cfe340dc669d7b006077a6feed6ae571dd7e88",
    },
    {
      path: "config.json",
      size: 2248,
      sha256: "d1d347fdb422e6347c2f843a90d375aa67ea3f4b3e20d2c3075f9a9f6243685b",
    },
    {
      path: "generation_config.json",
      size: 3776,
      sha256: "3bba359e33fdd6dc1c10f71846a477d339b0242f462f70ea1dd73274caa38d05",
    },
    {
      path: "merges.txt",
      size: 493869,
      sha256: "2df2990a395e35e8dfbc7511e08c12d56018d8d04691e0133e5d63b21e154dc6",
    },
    {
      path: "normalizer.json",
      size: 52666,
      sha256: "bf1c507dc8724ca9cf9903640dacfb69dae2f00edee4f21ceba106a7392f26dd",
    },
    {
      path: "onnx/decoder_model_merged_quantized.onnx",
      size: 53707539,
      sha256: "a6beb6baabb66f00b6a686d828c95ffca6146d51900cbad0266cad38f64cf861",
    },
    {
      path: "onnx/encoder_model_quantized.onnx",
      size: 23200850,
      sha256: "3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9",
    },
    {
      path: "preprocessor_config.json",
      size: 339,
      sha256: "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
    },
    {
      path: "special_tokens_map.json",
      size: 2194,
      sha256: "e67ae3a0aaa99abcd9f187138e12db1f65c16a14761c50ef10eef2c174a7a691",
    },
    {
      path: "tokenizer.json",
      size: 2480466,
      sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
    },
    {
      path: "tokenizer_config.json",
      size: 282683,
      sha256: "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
    },
    {
      path: "vocab.json",
      size: 1036584,
      sha256: "50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a",
    },
  ] satisfies ModelFile[],
} as const;

export type WhisperManifest = {
  name: string;
  repo: string;
  rev: string;
  files: readonly ModelFile[];
};

export const MODEL_TOTAL_BYTES = WHISPER_MODEL.files.reduce((n, f) => n + f.size, 0);
const MARKER = ".jarvis-model.json";
const HOST = "https://huggingface.co";

export type ModelStatus = {
  /** Every file is there, the right size, and was verified when it was downloaded. */
  installed: boolean;
  name: string;
  /** Bytes the model takes (installed or about to). */
  totalBytes: number;
  /** The models folder as a file:// URL, for the worker's env.localModelPath. */
  rootUrl: string;
  downloading: boolean;
};

export type ModelProgress =
  | { state: "downloading"; done: number; total: number }
  | { state: "installed" }
  | { state: "cancelled" }
  | { state: "failed"; reason: "network" | "size" | "hash" | "disk" | "busy" };

export type ModelFs = {
  mkdir(path: string): Promise<void>;
  /** Size of a file, or undefined when it is missing. */
  size(path: string): Promise<number | undefined>;
  readText(path: string): Promise<string | undefined>;
  writeText(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Removes a file or folder tree; a missing one is fine. */
  rm(path: string): Promise<void>;
  sha256(path: string): Promise<string>;
};

/** Streams `url` into `dest`, reporting bytes as they arrive; rejects on a bad status or abort. */
export type Transfer = (
  url: string,
  dest: string,
  onBytes: (n: number) => void,
  signal: AbortSignal,
) => Promise<void>;

export type WhisperModelsDeps = {
  /** userData/models */
  root: string;
  fs: ModelFs;
  transfer: Transfer;
  toFileUrl(path: string): string;
  join(...parts: string[]): string;
  onProgress(p: ModelProgress): void;
  log(token: string): void;
  manifest?: WhisperManifest;
};

export type WhisperModels = {
  status(): Promise<ModelStatus>;
  /** Starts the download unless one runs; false when one already does. */
  download(): boolean;
  cancel(): void;
  delete(): Promise<void>;
};

/** The URL of one file of a manifest, and nothing else is ever fetched. */
export function fileUrl(m: WhisperManifest, f: ModelFile): string {
  return `${HOST}/${m.repo}/resolve/${m.rev}/${f.path}`;
}

export function createWhisperModels(deps: WhisperModelsDeps): WhisperModels {
  const m: WhisperManifest = deps.manifest ?? WHISPER_MODEL;
  const dir = deps.join(deps.root, m.name);
  const total = m.files.reduce((n, f) => n + f.size, 0);
  let abort: AbortController | undefined;

  async function installed(): Promise<boolean> {
    const marker = await deps.fs.readText(deps.join(dir, MARKER));
    if (marker === undefined) return false;
    try {
      const v = JSON.parse(marker) as { rev?: unknown };
      if (v.rev !== m.rev) return false;
    } catch {
      return false;
    }
    for (const f of m.files) {
      if ((await deps.fs.size(deps.join(dir, f.path))) !== f.size) return false;
    }
    return true;
  }

  async function run(signal: AbortSignal): Promise<void> {
    let done = 0;
    let lastReport = 0;
    const report = (force = false): void => {
      const now = Date.now();
      if (!force && now - lastReport < 150) return;
      lastReport = now;
      deps.onProgress({ state: "downloading", done: Math.min(done, total), total });
    };
    try {
      await deps.fs.mkdir(dir);
      // A re-download starts clean: the marker goes first so a half install never reads as whole.
      await deps.fs.rm(deps.join(dir, MARKER));
      report(true);
      for (const f of m.files) {
        if (signal.aborted) throw new Error("aborted");
        const dest = deps.join(dir, f.path);
        const part = `${dest}.part`;
        await deps.fs.mkdir(deps.join(dest, ".."));
        if ((await deps.fs.size(dest)) === f.size && (await deps.fs.sha256(dest)) === f.sha256) {
          done += f.size;
          report();
          continue;
        }
        let got = 0;
        try {
          await deps.transfer(
            fileUrl(m, f),
            part,
            (n) => {
              got += n;
              done += n;
              // A server that sends more than the pinned size is refused before it fills the disk.
              if (got > f.size) throw new Error("size");
              report();
            },
            signal,
          );
        } catch (e) {
          done -= got;
          await deps.fs.rm(part);
          if (signal.aborted) throw e;
          if ((e as Error).message === "size") throw new ModelError("size");
          throw new ModelError("network");
        }
        if ((await deps.fs.size(part)) !== f.size) {
          await deps.fs.rm(part);
          throw new ModelError("size");
        }
        if ((await deps.fs.sha256(part)) !== f.sha256) {
          await deps.fs.rm(part);
          throw new ModelError("hash");
        }
        await deps.fs.rename(part, dest);
      }
      report(true);
      await deps.fs.writeText(deps.join(dir, MARKER), JSON.stringify({ rev: m.rev }));
      deps.log("captions-model-installed");
      deps.onProgress({ state: "installed" });
    } catch (e) {
      if (signal.aborted) {
        deps.log("captions-model-cancelled");
        deps.onProgress({ state: "cancelled" });
      } else {
        const reason = e instanceof ModelError ? e.reason : "disk";
        deps.log(`captions-model-failed-${reason}`);
        deps.onProgress({ state: "failed", reason });
      }
    } finally {
      abort = undefined;
    }
  }

  return {
    async status() {
      return {
        installed: await installed(),
        name: m.name,
        totalBytes: total,
        rootUrl: deps.toFileUrl(deps.root).replace(/\/?$/, "/"),
        downloading: abort !== undefined,
      };
    },
    download() {
      if (abort !== undefined) return false;
      abort = new AbortController();
      void run(abort.signal);
      return true;
    },
    cancel() {
      abort?.abort();
    },
    async delete() {
      abort?.abort();
      await deps.fs.rm(dir);
    },
  };
}

class ModelError extends Error {
  constructor(readonly reason: "network" | "size" | "hash" | "disk") {
    super(reason);
  }
}

/** sha256 of a file, streamed (the model files are far too big to read whole). */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    const s = createReadStream(path);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });
}
