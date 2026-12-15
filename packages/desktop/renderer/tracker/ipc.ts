// The tracker screens' shared bridge helpers: one IPC wrapper and one error comparison, so every
// screen reads a rejected call and a repeated error the same way.
import type { TrackerError, TrackerResult } from "@jarvis/core/tracker";

/** A bridge call that rejected (IPC itself failed) reads as a failed TrackerResult. */
export async function call<T>(run: () => Promise<TrackerResult<T>>): Promise<TrackerResult<T>> {
  try {
    return await run();
  } catch (caught) {
    return {
      ok: false,
      error: { kind: "other", message: caught instanceof Error ? caught.message : String(caught) },
    };
  }
}

/**
 * Whether two errors say the same thing (both absent counts): a screen keeps its role="alert"
 * box while the same error stands, so a screen reader doesn't announce it again on every reload.
 */
export const sameError = (
  left: TrackerError | undefined,
  right: TrackerError | undefined,
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.kind === right.kind &&
    left.message === right.message &&
    left.entity === right.entity &&
    left.id === right.id &&
    left.field === right.field &&
    left.reason === right.reason);
