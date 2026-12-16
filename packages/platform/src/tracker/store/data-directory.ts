import { join } from "node:path";

/**
 * The tracker's folder inside Jarvis's own config folder. Built from the home folder the entry
 * point passes in, so a dev run with its own HOME gets its own store.
 */
export const trackerDataDirectory = (home: string): string =>
  join(home, ".config", "jarvis", "tracker");
