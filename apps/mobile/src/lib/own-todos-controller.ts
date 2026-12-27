// The todo sync between This phone and its laptops as the app's triggers and the Sync screen use
// it: one at a time. "quiet" never prompts and never starts Linux.
import { type OwnTodosDeps, syncOwnTodos } from "./own-todos-sync";

/** `round` grows with every sync; `refused` is what the laptops did not take in the last one. */
export type OwnTodosView = { round: number; refused: number };
export type OwnTodosController = ReturnType<typeof createOwnTodosController>;

export function createOwnTodosController(deps: {
  sides(mode: "quiet" | "asking", laptopId: string): OwnTodosDeps;
  /** Lets go of the connections this borrowed. */
  release(mode: "quiet" | "asking"): void;
}) {
  const listeners = new Set<(view: OwnTodosView) => void>();
  let view: OwnTodosView = { round: 0, refused: 0 };
  let queue: Promise<unknown> = Promise.resolve();
  return {
    get: () => view,
    subscribe(listener: (next: OwnTodosView) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Whether every one of these laptops was reached and agreed; false for none. */
    sync(laptopIds: readonly string[], mode: "quiet" | "asking" = "quiet"): Promise<boolean> {
      const next = queue.then(async () => {
        let done = laptopIds.length > 0;
        let refused = 0;
        for (const id of laptopIds) {
          try {
            refused += await syncOwnTodos(deps.sides(mode, id), id);
          } catch {
            done = false;
          } finally {
            deps.release(mode);
          }
        }
        view = { round: view.round + 1, refused };
        for (const listener of [...listeners]) listener(view);
        return done;
      });
      queue = next;
      return next;
    },
  };
}
