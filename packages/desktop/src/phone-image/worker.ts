// Puts one part together away from the core's own thread: unpacking takes a minute of steady work.
import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import { assemble } from "./assemble.js";
import { readRecipe } from "./recipe.js";
import type { AssembleJob, AssembleNews } from "./assemble-job.js";

const { recipe, ...paths } = workerData as AssembleJob;
const tell = (news: AssembleNews) => parentPort?.postMessage(news);
const EVERY_MS = 200;
let wrote = 0;
let told = 0;
try {
  const built = await assemble(readRecipe(await readFile(recipe)), paths, {
    signal: new AbortController().signal,
    wrote: (bytes) => {
      wrote += bytes;
      if (Date.now() - told < EVERY_MS) return;
      told = Date.now();
      tell({ wrote });
    },
  });
  tell({ built });
} catch (error) {
  tell({ failed: error instanceof Error ? error.message : String(error) });
}
