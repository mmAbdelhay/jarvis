// `memories:*`: what Claude has written down about a project (its own `memory` folder), kept the
// same on the laptop and on the phone's own core. The phone app carries it, like the secrets.
// What may go is chosen on the laptop, by account and by the project's phone level.

/** One Markdown file of an account's memory of a project. */
export type MemoryRef = {
  project: string;
  /** The account's config folder as the phone has it, for example ".claude". */
  folder: string;
  /** Inside the memory folder. */
  path: string;
};

export type MemoryItem = MemoryRef & { sha256: string; size: number };

/** `write`: the laptop takes the phone's changes too (the project's level is above Read only). */
export type MemoryScope = { project: string; folder: string; write: boolean };

export type MemoryList = {
  scope: MemoryScope[];
  items: MemoryItem[];
  /** Left out, by name only: too large, or it looks like it holds a secret. */
  skipped: string[];
};

/** What both sides had after the last sync, per `memoryKey`. Kept on the phone. */
export type MemoryBase = Record<string, string>;

/** "changed": the file is no longer what `expected` says, so nothing was written. */
export type MemoryWriteResult = "written" | "changed";

export const memoryKey = (ref: MemoryRef): string =>
  JSON.stringify([ref.project, ref.folder, ref.path]);
