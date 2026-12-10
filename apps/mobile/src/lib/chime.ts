// The notification chime's volume (Settings → Chat), 0..100, read where the app decides whether
// a notification that arrives while it is open makes a sound. The phone's chime is the system's
// notification sound, so the system's volume sets how loud it is; 0 here keeps the app silent.
import { DEFAULT_SOUND_VOLUME } from "./chat-local";

let volume = DEFAULT_SOUND_VOLUME;

export function setChimeVolume(v: number): void {
  volume = v;
}

export const chimeVolume = (): number => volume;

/** Whether a notification shown while the app is open may play its sound. */
export const chimeOn = (): boolean => volume > 0;
