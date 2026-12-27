// "Move work" pressed at a laptop: the two machines cannot reach each other, so the laptop notes it
// and this app, whenever it is open and both answer, puts it in its own queue.

import { type Preview, readAsks, readPreview } from "./move-replies";
import { recentChats } from "./phone-projects";
import { type TransferDeps, TransferFailed, askCore } from "./transfer";
import type { QueuedMove } from "./transfer-queue";

/** A laptop that answered is asked again this soon; one that did not, or cannot, later. Not much
 *  later: the first look may come before the fingerprint, and an ask made since then waits for it. */
export const NEXT_MS = 30_000;
export const LATER_MS = 60_000;

type Deps = Pick<TransferDeps, "core" | "sleep">;

export function createAskCarrier(deps: {
  laptops(): Promise<{ id: string; name: string }[]>;
  running(): boolean;
  /** Connections that never ask for a fingerprint. */
  sides(laptopId: string): Deps;
  release(): void;
  add(jobs: QueuedMove[]): Promise<void>;
  now(): number;
}) {
  const notBefore = new Map<string, number>();
  let looking: Promise<void> | undefined;

  async function lookAt(laptop: { id: string; name: string }): Promise<void> {
    const both = deps.sides(laptop.id);
    let wait = LATER_MS;
    try {
      // Straight to the channel: askCore would wait out a laptop that is off.
      const core = await both.core("laptop");
      const reply = await core.call("move:asked", [], { whenNotOpen: "reject" });
      const parsed = reply.ok ? readAsks(reply.value) : undefined;
      if (parsed?.ok !== true) return;
      wait = NEXT_MS;
      const jobs: QueuedMove[] = [];
      for (const ask of parsed.asks) {
        const from = ask.to === "phone" ? "laptop" : "phone";
        const chats =
          ask.chats ??
          recentChats(
            await askCore(both, from, "move:preview", [ask.project], readPreview).then(
              (shown: Preview) => shown.chats,
              (error: unknown) => {
                // The move itself says what is wrong with the project.
                if (error instanceof TransferFailed && error.reason !== "interrupted") return [];
                throw error;
              },
            ),
            deps.now(),
          );
        jobs.push({
          kind: "move",
          project: ask.project,
          from,
          deviceName: laptop.name,
          laptopId: laptop.id,
          chats,
          asked: ask.id,
          open: parsed.asks.length === 1,
          ...(ask.beside ? { beside: true } : {}),
        });
      }
      if (jobs.length > 0) await deps.add(jobs);
    } catch {
      // Off, locked or out of reach: it keeps the ask.
    } finally {
      notBefore.set(laptop.id, deps.now() + wait);
    }
  }

  async function look(laptopId?: string, due = false): Promise<void> {
    if (looking !== undefined) return looking;
    if (!deps.running()) return;
    looking = (async () => {
      try {
        for (const laptop of await deps.laptops()) {
          if (laptopId !== undefined && laptop.id !== laptopId) continue;
          if (due && deps.now() < (notBefore.get(laptop.id) ?? 0)) continue;
          await lookAt(laptop);
        }
      } finally {
        deps.release();
        looking = undefined;
      }
    })();
    return looking;
  }

  return { look, tick: () => look(undefined, true) };
}
