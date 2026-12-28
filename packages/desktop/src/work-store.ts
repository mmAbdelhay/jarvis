// What "Move work" remembers on each machine: the move that is under way, where each project is
// being worked on, the changes set aside in git, and what the laptop asked the phone to carry.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { WorkAsk, WorkKept, WorkPlace } from "@jarvis/wire";

export type HeldWork = { id: string; branch: string; head: string; work: string | null };
export type KeptWork = WorkKept & { project: string; head: string; work: string };
export type StoredAsk = WorkAsk & { device?: string };

export type WorkState = {
  held: Record<string, HeldWork>;
  /** The last move that ended here, until work comes back: the app may not have heard. */
  settled: Record<string, HeldWork>;
  /** Ids of moves already put down here, newest last. */
  landed: string[];
  places: Record<string, WorkPlace>;
  kept: KeptWork[];
  asks: StoredAsk[];
};

const EMPTY: WorkState = { held: {}, settled: {}, landed: [], places: {}, kept: [], asks: [] };
const isObject = (value: unknown): value is Record<string, never> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type WorkStore = ReturnType<typeof createWorkStore>;

export function createWorkStore(path: string) {
  let state: Promise<WorkState> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  async function load(): Promise<WorkState> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(EMPTY);
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = undefined;
    }
    // The changes themselves are in git: a damaged file loses notes, not work.
    if (!isObject(raw)) return structuredClone(EMPTY);
    const { held, settled, landed, places, kept, asks } = raw as Partial<WorkState>;
    return {
      held: isObject(held) ? held : {},
      settled: isObject(settled) ? settled : {},
      landed: Array.isArray(landed) ? landed : [],
      places: isObject(places) ? places : {},
      kept: Array.isArray(kept) ? kept : [],
      asks: Array.isArray(asks) ? asks : [],
    };
  }

  const read = (): Promise<WorkState> => {
    state ??= load().catch((error: unknown) => {
      state = undefined;
      throw error;
    });
    return state;
  };

  return {
    read,
    /** Written before it counts, so what a caller goes on with survives a restart. */
    update(change: (draft: WorkState) => void): Promise<void> {
      const run = queue.then(async () => {
        const next = structuredClone(await read());
        change(next);
        await mkdir(dirname(path), { recursive: true });
        const temp = `${path}.${randomUUID()}.tmp`;
        await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
        await rename(temp, path);
        state = Promise.resolve(next);
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
