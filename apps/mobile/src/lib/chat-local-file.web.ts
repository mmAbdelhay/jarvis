// The browser build's chat-local store: localStorage (expo-file-system has no web implementation),
// as prefs-file.web.ts does for the prefs.
import { createChatLocalStore } from "./chat-local";
import { applyChatLocal } from "./chat-local-apply";
import type { PrefsStore } from "./prefs";

const KEY = "jarvis.chat-local";

const store: PrefsStore = {
  async read() {
    return window.localStorage.getItem(KEY) ?? undefined;
  },
  async write(text) {
    window.localStorage.setItem(KEY, text);
  },
};

export const chatLocal = createChatLocalStore(store);
chatLocal.subscribe(applyChatLocal);
