// A copy that lost its connection goes on by itself once the laptop answers again, while the app is
// open. It looks over a connection that never asks for a fingerprint: with one needed, the copy stays
// paused and its Carry on button asks.

import type { QueueState } from "./transfer-queue";

/** After a laptop that did not answer. */
export const AGAIN_MS = 15_000;

export function createResumeWatch(deps: {
  state(): Pick<QueueState, "paused" | "queued">;
  /** Resolves once both machines answer; rejects when they cannot be asked as things are. */
  reach(laptopId: string): Promise<void>;
  resume(): Promise<void>;
  now(): number;
}) {
  let looking = false;
  let notBefore = 0;
  return {
    async tick(): Promise<void> {
      const { paused, queued } = deps.state();
      const next = queued[0];
      if (looking || !paused || next === undefined || deps.now() < notBefore) return;
      looking = true;
      try {
        await deps.reach(next.laptopId);
        // Cancelled or carried on by hand while this was looking.
        if (deps.state().paused) await deps.resume();
      } catch {
        // Still off, or locked.
      } finally {
        notBefore = deps.now() + AGAIN_MS;
        looking = false;
      }
    },
  };
}
