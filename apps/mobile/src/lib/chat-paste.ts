// "Paste image" in the chat's ＋ menu: the picture on the phone's clipboard (a screenshot, a copied
// photo) becomes a cache file and goes the way a picked photo does. Expo's clipboard module and
// the file writer are injected so the logic is tested without a device.
import { type MediaFiles, nativeMediaFiles } from "./chat-media";
import type { UploadState } from "./chat-upload";
import type { FilePicker, PickedFile } from "./document-picker";

export type ClipboardImages = {
  has(): Promise<boolean>;
  /** The image as a `data:image/png;base64,…` string, or null. */
  read(): Promise<string | null>;
};

const DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/;

/** Decoded size of a base64 string. */
function base64Bytes(b64: string): number {
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

function stamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

export function buildClipboardImagePicker(deps: {
  clipboard: ClipboardImages;
  files: MediaFiles;
  now?: () => Date;
}): FilePicker & { available(): Promise<boolean> } {
  return {
    available: () => deps.clipboard.has().catch(() => false),
    async pick(): Promise<PickedFile | undefined> {
      const data = await deps.clipboard.read();
      const b64 = data === null ? undefined : DATA_URL.exec(data)?.[1];
      if (b64 === undefined) return undefined;
      const name = `pasted-${stamp((deps.now ?? (() => new Date()))())}.png`;
      const uri = deps.files.write(name, b64);
      return { uri, name, contentType: "image/png", bytes: base64Bytes(b64) };
    },
  };
}

declare function require(id: string): unknown;

/** The real thing, loading expo-clipboard only when used. */
export const clipboardImagePicker = buildClipboardImagePicker({
  clipboard: {
    has: () => (require("expo-clipboard") as typeof import("expo-clipboard")).hasImageAsync(),
    read: async () =>
      (
        await (require("expo-clipboard") as typeof import("expo-clipboard")).getImageAsync({
          format: "png",
        })
      )?.data ?? null,
  },
  files: nativeMediaFiles,
});

/** Uploads the pasted image through the chat uploader. "busy": another upload is running, nothing
 *  was started (the caller keeps the image and says so); "failed": the uploader shows its Retry. */
export async function sendPastedImage(
  uploader: { get(): UploadState; start(kind: "photo", file: PickedFile): Promise<void> },
  file: PickedFile,
): Promise<"busy" | "failed" | "ok"> {
  if (uploader.get().phase === "uploading") return "busy";
  await uploader.start("photo", file);
  return uploader.get().phase === "failed" ? "failed" : "ok";
}
