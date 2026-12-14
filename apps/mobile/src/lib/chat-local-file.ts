// The real chat-local.json (document directory, via expo-file-system) and the app's one store.
import { File, Paths } from "expo-file-system";
import { createChatLocalStore } from "./chat-local";
import { applyChatLocal } from "./chat-local-apply";
import type { PrefsStore } from "./prefs";

const file = new File(Paths.document, "chat-local.json");
const fileStore: PrefsStore = {
  async read() {
    return file.exists ? file.text() : undefined;
  },
  async write(text) {
    file.write(text);
  },
};

export const chatLocal = createChatLocalStore(fileStore);
chatLocal.subscribe(applyChatLocal);
