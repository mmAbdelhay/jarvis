import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createWhisperModels,
  fileUrl,
  type ModelFs,
  type ModelProgress,
  type Transfer,
  type WhisperManifest,
  WHISPER_MODEL,
} from "./whisper-model.js";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const join = (...p: string[]): string => p.join("/").replace(/\/[^/]+\/\.\./g, "");

function manifest(): WhisperManifest {
  return {
    name: "m",
    repo: "Org/m",
    rev: "abc",
    files: [
      { path: "a.json", size: 3, sha256: sha("aaa") },
      { path: "onnx/b.onnx", size: 4, sha256: sha("bbbb") },
    ],
  };
}

function memFs(): ModelFs & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    mkdir: async () => {},
    size: async (p) => files.get(p)?.length,
    readText: async (p) => files.get(p),
    writeText: async (p, t) => void files.set(p, t),
    rename: async (a, b) => {
      files.set(b, files.get(a) as string);
      files.delete(a);
    },
    rm: async (p) => {
      for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k);
    },
    sha256: async (p) => sha(files.get(p) ?? ""),
  };
}

function setup(content: Record<string, string>, over: Partial<{ transfer: Transfer }> = {}) {
  const fs = memFs();
  const events: ModelProgress[] = [];
  const urls: string[] = [];
  const transfer: Transfer =
    over.transfer ??
    (async (url, dest, onBytes) => {
      urls.push(url);
      const body = content[url.split("/resolve/abc/")[1] as string] as string;
      fs.files.set(dest, body);
      onBytes(body.length);
    });
  const m = createWhisperModels({
    root: "root",
    fs,
    transfer,
    toFileUrl: (p) => `file:///x/${p}`,
    join,
    onProgress: (p) => events.push(p),
    log: () => {},
    manifest: manifest(),
  });
  const settled = async (): Promise<void> => {
    for (let i = 0; i < 50 && events.at(-1)?.state === "downloading"; i++)
      await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 5));
  };
  return { m, fs, events, urls, settled };
}

describe("whisper model download", () => {
  it("pins one repo and revision, and the real manifest lists only json/txt/onnx names", () => {
    expect(WHISPER_MODEL.rev).toMatch(/^[0-9a-f]{40}$/);
    for (const f of WHISPER_MODEL.files) {
      expect(f.path).toMatch(/^(onnx\/)?[a-z_]+\.(json|txt|onnx)$/);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(fileUrl(manifest(), manifest().files[1] as never)).toBe(
      "https://huggingface.co/Org/m/resolve/abc/onnx/b.onnx",
    );
  });

  it("downloads, verifies and marks installed", async () => {
    const t = setup({ "a.json": "aaa", "onnx/b.onnx": "bbbb" });
    expect((await t.m.status()).installed).toBe(false);
    expect(t.m.download()).toBe(true);
    expect(t.m.download()).toBe(false);
    await t.settled();
    expect(t.events.at(-1)).toEqual({ state: "installed" });
    expect(t.events.some((e) => e.state === "downloading" && e.done === 7 && e.total === 7)).toBe(
      true,
    );
    const s = await t.m.status();
    expect(s.installed).toBe(true);
    expect(s.rootUrl).toBe("file:///x/root/");
    expect(s.totalBytes).toBe(7);
    expect(t.urls).toEqual([
      "https://huggingface.co/Org/m/resolve/abc/a.json",
      "https://huggingface.co/Org/m/resolve/abc/onnx/b.onnx",
    ]);
  });

  it("refuses a file whose hash is wrong and leaves nothing half installed", async () => {
    const t = setup({ "a.json": "aaa", "onnx/b.onnx": "XXXX" });
    t.m.download();
    await t.settled();
    expect(t.events.at(-1)).toEqual({ state: "failed", reason: "hash" });
    expect((await t.m.status()).installed).toBe(false);
    expect([...t.fs.files.keys()].some((k) => k.endsWith(".part"))).toBe(false);
  });

  it("refuses a file of the wrong size", async () => {
    const t = setup({ "a.json": "aa", "onnx/b.onnx": "bbbb" });
    t.m.download();
    await t.settled();
    expect(t.events.at(-1)).toEqual({ state: "failed", reason: "size" });
  });

  it("stops a transfer that sends more than the pinned size", async () => {
    const t = setup(
      {},
      {
        transfer: async (_u, dest, onBytes) => {
          onBytes(2);
          onBytes(2);
          t.fs.files.set(dest, "aaaa");
        },
      },
    );
    t.m.download();
    await t.settled();
    expect(t.events.at(-1)).toEqual({ state: "failed", reason: "size" });
  });

  it("reports a network failure and a cancel", async () => {
    const down = setup(
      {},
      {
        transfer: async () => {
          throw new Error("x");
        },
      },
    );
    down.m.download();
    await down.settled();
    expect(down.events.at(-1)).toEqual({ state: "failed", reason: "network" });

    const slow = setup(
      {},
      {
        transfer: (_u, _d, _b, signal) =>
          new Promise((_res, rej) =>
            signal.addEventListener("abort", () => rej(new Error("aborted"))),
          ),
      },
    );
    slow.m.download();
    slow.m.cancel();
    await slow.settled();
    expect(slow.events.at(-1)).toEqual({ state: "cancelled" });
  });

  it("is not installed when the revision changed, and delete removes it", async () => {
    const t = setup({ "a.json": "aaa", "onnx/b.onnx": "bbbb" });
    t.m.download();
    await t.settled();
    t.fs.files.set("root/m/.jarvis-model.json", '{"rev":"old"}');
    expect((await t.m.status()).installed).toBe(false);
    t.fs.files.set("root/m/.jarvis-model.json", '{"rev":"abc"}');
    expect((await t.m.status()).installed).toBe(true);
    await t.m.delete();
    expect((await t.m.status()).installed).toBe(false);
  });
});
