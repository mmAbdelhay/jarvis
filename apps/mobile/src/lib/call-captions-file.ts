// The caption settings' store: call-captions.json under the document directory (this phone only,
// never sent anywhere). Thin and untested, like prefs-file.ts; call-captions.ts carries the logic.
import { File, Paths } from "expo-file-system";
import type { KeyValueStore } from "./call-captions";

const file = new File(Paths.document, "call-captions.json");

export const fileCaptionStore: KeyValueStore = {
  async read() {
    return file.exists ? file.text() : undefined;
  },
  async write(text: string) {
    file.write(text);
  },
};
