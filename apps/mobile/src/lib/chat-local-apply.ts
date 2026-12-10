// Pushes the chat-local choices that other code reads synchronously (the clock's format, the
// chat message sound) out of the store, whenever it loads or changes.
import { type ChatLocal, messageSoundOn, textSizeOf } from "./chat-local";
import { setChatTextSize } from "./chat-text-size";
import { setMessageSoundOn } from "./chime";
import { setTimeFormat } from "./collab-ui";

export function applyChatLocal(local: ChatLocal): void {
  setTimeFormat(local.timeFormat ?? "auto");
  setMessageSoundOn(messageSoundOn(local));
  setChatTextSize(textSizeOf(local));
}
