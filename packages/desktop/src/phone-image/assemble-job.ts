import { Worker } from "node:worker_threads";

/** All paths, `sources` in the recipe's order. */
export type AssembleJob = { recipe: string; sources: string[]; carried: string; out: string };
export type Built = { sha256: string; bytes: number };
export type AssembleNews = { wrote: number } | { built: Built } | { failed: string };

export type RunJob = (
  job: AssembleJob,
  o: { signal: AbortSignal; wrote(total: number): void },
) => Promise<Built>;

/** In a worker thread, which an abort ends at once. */
export const runInWorker: RunJob = (job, { signal, wrote }) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: job });
    const end = (settle: () => void) => {
      signal.removeEventListener("abort", stop);
      settle();
      void worker.terminate();
    };
    const stop = () => end(() => reject(signal.reason as Error));
    signal.addEventListener("abort", stop, { once: true });
    worker.on("message", (news: AssembleNews) => {
      if ("wrote" in news) wrote(news.wrote);
      else if ("built" in news) end(() => resolve(news.built));
      else end(() => reject(new Error(news.failed)));
    });
    worker.on("error", (error) => end(() => reject(error)));
    worker.on("exit", (code) => end(() => reject(new Error(`The worker ended (${code})`))));
  });
