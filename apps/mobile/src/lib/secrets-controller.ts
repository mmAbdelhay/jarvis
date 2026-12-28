// The secrets sync as the screens and the app's triggers use it: one operation at a time, and
// what each laptop's last one found. "quiet" never prompts and never starts Linux.

import { syncMemories } from "./memory-sync";
import {
  type Conflict,
  type SecretsDeps,
  type SecretsSummary,
  readSshKey,
  resolveConflict,
  secretsSummary,
  syncSecrets,
} from "./secrets-sync";
import { askCore } from "./transfer";

export type SecretsView = {
  busy: boolean;
  byLaptop: Record<string, SecretsSummary>;
  failed: boolean;
};

export type SecretsController = ReturnType<typeof createSecretsController>;

export function createSecretsController(deps: {
  sides(mode: "quiet" | "asking", laptopId: string): SecretsDeps;
  /** Lets go of the connections this borrowed. */
  release(mode: "quiet" | "asking"): void;
}) {
  const listeners = new Set<(view: SecretsView) => void>();
  let view: SecretsView = { busy: false, byLaptop: {}, failed: false };
  let queue: Promise<unknown> = Promise.resolve();

  function set(patch: Partial<SecretsView>): void {
    view = { ...view, ...patch };
    for (const listener of [...listeners]) listener(view);
  }

  function run(
    mode: "quiet" | "asking",
    laptopId: string,
    work: (sides: SecretsDeps) => Promise<SecretsSummary>,
  ): Promise<void> {
    const next = queue.then(async () => {
      set({ busy: true, failed: false });
      try {
        const summary = await work(deps.sides(mode, laptopId));
        const memories = summary.memories ?? view.byLaptop[laptopId]?.memories;
        const known = { ...summary, ...(memories === undefined ? {} : { memories }) };
        set({ byLaptop: { ...view.byLaptop, [laptopId]: known } });
      } catch {
        // An automatic one that could not is not news: the next one tries again.
        if (mode === "asking") set({ failed: true });
      } finally {
        deps.release(mode);
        set({ busy: false });
      }
    });
    queue = next;
    return next;
  }

  return {
    get: () => view,
    subscribe(listener: (next: SecretsView) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update: (laptopId: string, mode: "quiet" | "asking" = "asking") =>
      run(mode, laptopId, async (sides) => {
        const summary = await syncSecrets(sides, laptopId);
        // A laptop from before memories does not know the question: the rest still counts.
        const memories = await syncMemories(sides, laptopId).catch((error: unknown) => {
          if ((error as { reason?: string }).reason === "interrupted") throw error;
          return undefined;
        });
        return { ...summary, ...(memories === undefined ? {} : { memories }) };
      }),
    /** What This phone already holds, for the screen before anything is pressed. */
    glance: (laptopId: string) =>
      run("quiet", laptopId, (sides) => secretsSummary(sides, laptopId)),
    resolve: (laptopId: string, conflict: Conflict, choice: "phone" | "laptop") =>
      run("asking", laptopId, (sides) => resolveConflict(sides, laptopId, conflict, choice)),
    /** This phone's public key, to add at GitHub. */
    async sshKey(laptopId: string): Promise<string | undefined> {
      try {
        const sides = deps.sides("asking", laptopId);
        return (await askCore(sides, "phone", "secrets:sshKey", [], readSshKey)).key;
      } catch {
        return undefined;
      } finally {
        deps.release("asking");
      }
    },
  };
}
