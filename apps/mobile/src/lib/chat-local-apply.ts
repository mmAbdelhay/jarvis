// Pushes the chat-local choices that other code reads synchronously (the clock's format, the
// chime) out of the store, whenever it loads or changes.
import { type ChatLocal, volumeOf } from "./chat-local";
import { setChimeVolume } from "./chime";
import { setTimeFormat } from "./collab-ui";

export function applyChatLocal(local: ChatLocal): void {
  setTimeFormat(local.timeFormat ?? "auto");
  setChimeVolume(volumeOf(local));
}
