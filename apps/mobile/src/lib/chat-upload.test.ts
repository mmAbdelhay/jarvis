import { describe, expect, it, vi } from "vitest";
import { createChatUploader, PickDenied, type UploadState } from "./chat-upload";
import type { PickedFile } from "./document-picker";

const FILE: PickedFile = {
  uri: "file:///c/cat.jpg",
  name: "cat.jpg",
  contentType: "image/jpeg",
  bytes: 1000,
};
const ID = "a".repeat(32);

function rig(opts: { upload?: unknown; offer?: boolean; size?: number } = {}) {
  const remove = vi.fn();
  const client = {
    state: () => "open",
    upload: vi.fn(
      async (
        _c: string,
        _a: unknown[],
        _b: string,
        o?: { onProgress?(s: number, t: number): void },
      ) => {
        o?.onProgress?.(500, 1000);
        return (
          opts.upload ?? {
            ok: true,
            value: {
              ok: true,
              value: {
                fileId: ID,
                name: "cat.jpg",
                contentType: "image/jpeg",
                bytes: 1000,
                expiresAt: 1,
              },
            },
          }
        );
      },
    ),
  };
  const offer = vi.fn(async () => opts.offer ?? true);
  const up = createChatUploader({
    client: client as never,
    files: {
      readBase64: async () => "AAAA",
      size: () => opts.size ?? 1000,
      remove,
    },
    pickers: { photo: { pick: async () => FILE } },
    offer,
  });
  const seen: UploadState[] = [];
  up.subscribe((s) => seen.push(s));
  return { up, remove, offer, client, seen };
}

describe("chat uploader", () => {
  it("picks, stages on the laptop with progress, offers it, and removes the local copy", async () => {
    const r = rig();
    await r.up.start("photo");
    expect(r.client.upload).toHaveBeenCalledTimes(1);
    expect(r.offer).toHaveBeenCalledWith(ID, false);
    expect(r.seen.some((s) => s.phase === "uploading" && s.sent === 500 && s.total === 1000)).toBe(
      true,
    );
    expect(r.up.get()).toEqual({ phase: "idle" });
    expect(r.remove).toHaveBeenCalledWith(FILE.uri);
  });

  it("a voice note is offered as one", async () => {
    const r = rig();
    await r.up.start("voice", { ...FILE, name: "voice.m4a", contentType: "audio/mp4" });
    expect(r.offer).toHaveBeenCalledWith(ID, true);
  });

  it("an over-limit file fails as too big, keeps nothing sent, and Retry has no file problem", async () => {
    const r = rig({ size: 99_000_000 });
    await r.up.start("photo");
    expect(r.up.get()).toMatchObject({ phase: "failed", reason: "tooBig", name: "cat.jpg" });
    expect(r.client.upload).not.toHaveBeenCalled();
    r.up.dismiss();
    expect(r.up.get()).toEqual({ phase: "idle" });
    expect(r.remove).toHaveBeenCalledWith(FILE.uri);
  });

  it("a refusal shows the laptop's own words; Retry re-uploads the same file without a new pick", async () => {
    const r = rig({
      upload: { ok: false, error: { kind: "remote", text: "Not allowed", language: "en" } },
    });
    await r.up.start("photo");
    expect(r.up.get()).toMatchObject({ phase: "failed", reason: "refused", text: "Not allowed" });
    expect(r.remove).not.toHaveBeenCalled();
    await r.up.retry();
    expect(r.client.upload).toHaveBeenCalledTimes(2);
  });

  it("when the laptop will not offer the staged file, it is a send failure and Retry uploads again", async () => {
    const r = rig({ offer: false });
    await r.up.start("photo");
    expect(r.up.get()).toMatchObject({ phase: "failed", reason: "sendFailed" });
    await r.up.retry();
    expect(r.client.upload).toHaveBeenCalledTimes(2);
  });

  it("cancelling the picker is not a failure", async () => {
    const up = createChatUploader({
      client: { state: () => "open", upload: vi.fn() } as never,
      files: { readBase64: async () => "", size: () => 1, remove: vi.fn() },
      pickers: { file: { pick: async () => undefined } },
      offer: async () => true,
    });
    await up.start("file");
    expect(up.get()).toEqual({ phase: "idle" });
  });

  it("a refused permission is its own failure", async () => {
    const up = createChatUploader({
      client: { state: () => "open", upload: vi.fn() } as never,
      files: { readBase64: async () => "", size: () => 1, remove: vi.fn() },
      pickers: {
        camera: {
          pick: async () => {
            throw new PickDenied();
          },
        },
      },
      offer: async () => true,
    });
    await up.start("camera");
    expect(up.get()).toMatchObject({ phase: "failed", reason: "denied" });
  });

  it("starts nothing while one attachment is in flight", async () => {
    let release: (() => void) | undefined;
    const slow = rig();
    slow.client.upload.mockImplementationOnce(
      () =>
        new Promise((res) => {
          release = () =>
            res({
              ok: true,
              value: {
                ok: true,
                value: { fileId: ID, name: "a", contentType: "text/plain", bytes: 1, expiresAt: 1 },
              },
            });
        }) as never,
    );
    const first = slow.up.start("photo");
    await new Promise((r) => setTimeout(r, 0));
    await slow.up.start("photo");
    expect(slow.client.upload).toHaveBeenCalledTimes(1);
    release?.();
    await first;
  });
});
