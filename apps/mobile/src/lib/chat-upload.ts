// Sending a photo, file, video clip or voice note from the phone: stage it on the laptop with the
// existing blob upload (remote:uploadFile: size-checked, chunked, cancellable, with progress),
// then ask the laptop to offer the staged file to the conversation (files:offerUpload). One
// attachment at a time. A failed one keeps its file so Retry needs no new pick; the file is
// removed when it is sent, dismissed, or replaced.
import type { FilePicker, PickedFile } from "./document-picker";
import {
  createFileUploadController,
  type FileUploadController,
  type UploadFiles,
} from "./file-upload-controller";
import type { RpcClient } from "./rpc-client";

/** A picker throws this when the person refused the permission it needs. */
export class PickDenied extends Error {}

export type UploadKind = "photo" | "camera" | "file" | "video" | "voice";
export type UploadFailure = "tooBig" | "offline" | "refused" | "failed" | "denied" | "sendFailed";

export type UploadState =
  | { phase: "idle" }
  | { phase: "uploading"; kind: UploadKind; name: string; sent: number; total: number }
  | { phase: "failed"; kind: UploadKind; name: string; reason: UploadFailure; text?: string };

export type ChatUploader = {
  get(): UploadState;
  subscribe(fn: (s: UploadState) => void): () => void;
  /** Picks (or records) and sends one attachment. */
  start(kind: UploadKind, source?: FilePicker | PickedFile): Promise<void>;
  /** Tries the failed attachment again with the file already picked. */
  retry(): Promise<void>;
  cancel(): void;
  dismiss(): void;
  dispose(): void;
};

export type ChatUploaderDeps = {
  client: RpcClient;
  files: UploadFiles;
  /** The pickers by kind (the photo library, the camera, documents, videos). */
  pickers: Partial<Record<UploadKind, FilePicker>>;
  /** files:offerUpload for the staged id; true when it went out. */
  offer(uploadId: string, voice: boolean): Promise<boolean>;
};

export function createChatUploader(deps: ChatUploaderDeps): ChatUploader {
  let state: UploadState = { phase: "idle" };
  const listeners = new Set<(s: UploadState) => void>();
  let controller: FileUploadController | undefined;
  /** The file picked for the attachment in flight or failed, kept for Retry. */
  let kept: { kind: UploadKind; file: PickedFile } | undefined;
  let disposed = false;

  const set = (s: UploadState) => {
    state = s;
    for (const l of [...listeners]) l(s);
  };
  const dropKept = () => {
    if (kept !== undefined) deps.files.remove(kept.file.uri);
    kept = undefined;
  };

  async function run(kind: UploadKind, picker: FilePicker): Promise<void> {
    if (disposed || state.phase === "uploading") return;
    // The wrapper remembers what was picked, and keeps the file instead of deleting it.
    let picked: PickedFile | undefined;
    let denied = false;
    const remembering: FilePicker = {
      async pick() {
        try {
          picked = await picker.pick();
        } catch (error) {
          denied = error instanceof PickDenied;
          picked = undefined;
        }
        return picked;
      },
    };
    const files: UploadFiles = { ...deps.files, remove: () => undefined };
    const c = createFileUploadController({ client: deps.client, files, picker: remembering });
    controller = c;
    set({ phase: "uploading", kind, name: "", sent: 0, total: 0 });
    const result = await c.pickAndUpload((sent, total) => {
      set({ phase: "uploading", kind, name: picked?.name ?? "", sent, total });
    });
    controller = undefined;
    if (picked !== undefined) {
      if (kept !== undefined && kept.file.uri !== picked.uri) dropKept();
      kept = { kind, file: picked };
    }
    const name = picked?.name ?? "";
    const fail = (reason: UploadFailure, text?: string) =>
      set({ phase: "failed", kind, name, reason, ...(text === undefined ? {} : { text }) });
    switch (result.kind) {
      case "cancelled":
        // A cancelled pick is the user backing out: nothing to retry.
        if (picked !== undefined) dropKept();
        if (denied) return fail("denied");
        set({ phase: "idle" });
        return;
      case "busy":
        return;
      case "overLimit":
        return fail("tooBig");
      case "offline":
        return fail("offline");
      case "refused":
        return fail("refused", result.text);
      case "failed":
        return fail("failed");
      case "ok": {
        const sent = await deps.offer(result.file.fileId, kind === "voice");
        if (!sent) return fail("sendFailed");
        dropKept();
        set({ phase: "idle" });
      }
    }
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async start(kind, source) {
      if (state.phase === "uploading") return;
      dropKept();
      const picker =
        source === undefined
          ? deps.pickers[kind]
          : "pick" in source
            ? source
            : { pick: async () => source };
      if (picker === undefined) return;
      await run(kind, picker);
    },
    async retry() {
      if (state.phase !== "failed" || kept === undefined) return;
      const { kind, file } = kept;
      await run(kind, { pick: async () => file });
    },
    cancel() {
      controller?.cancel();
    },
    dismiss() {
      if (state.phase === "uploading") return;
      dropKept();
      set({ phase: "idle" });
    },
    dispose() {
      disposed = true;
      controller?.dispose();
      dropKept();
      listeners.clear();
    },
  };
}
