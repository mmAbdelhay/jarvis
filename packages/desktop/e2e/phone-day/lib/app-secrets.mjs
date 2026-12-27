// The phone app's own "Secrets on phone" sync (which also carries the terminal setup).
import { syncMemories } from "../app/memory-sync.mjs";
import { syncSecrets } from "../app/secrets-sync.mjs";
import { sides } from "./app-sync.mjs";

export const syncMemoriesBetween = (laptop, phone) =>
  syncMemories(sides(laptop, phone), "laptop-1");
export const syncSecretsBetween = (laptop, phone) => syncSecrets(sides(laptop, phone), "laptop-1");
