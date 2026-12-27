// Removing a laptop from this app (it revoked this phone, or the owner unpaired) also removes
// what it sent to This phone. Noted in the keychain first and retried until it is done, since
// This phone's Linux may not be able to run at that moment.

import type { SecureStore } from "./secure-store";

export const WIPE_KEY = "jarvis.secrets.wipe";

export type SecretsWipe = ReturnType<typeof createSecretsWipe>;

export function createSecretsWipe(deps: {
  store: SecureStore;
  /** True once This phone has removed everything from that laptop. */
  wipe(source: string): Promise<boolean>;
  log(line: string): void;
  /** Where the note is kept, when it is not secrets being removed. */
  key?: string;
}) {
  const key = deps.key ?? WIPE_KEY;
  let queue: Promise<unknown> = Promise.resolve();
  function inTurn(work: () => Promise<void>): Promise<void> {
    const next = queue.then(work).catch(() => deps.log("secrets: noting a removal failed"));
    queue = next;
    return next;
  }

  async function marked(): Promise<string[]> {
    const text = await deps.store.get(key);
    const parsed: unknown = text === undefined ? [] : JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  }

  async function change(next: (ids: string[]) => string[]): Promise<void> {
    const ids = next(await marked());
    if (ids.length === 0) await deps.store.delete(key);
    else await deps.store.set(key, JSON.stringify(ids));
  }

  return {
    mark: (id: string) => inTurn(() => change((ids) => [...new Set([...ids, id])])),
    /** The pairing was not removed after all. */
    cancel: (id: string) => inTurn(() => change((ids) => ids.filter((other) => other !== id))),
    /** Paired again: a removal still waiting is done now or not at all, or a later one would take
     *  what the laptop sends from here on. Its next sync puts right whatever is left. */
    settle: (id: string) =>
      inTurn(async () => {
        if (!(await marked()).includes(id)) return;
        await deps.wipe(id).catch(() => false);
        await change((ids) => ids.filter((other) => other !== id));
      }),
    flush: () =>
      inTurn(async () => {
        for (const id of await marked()) {
          if (await deps.wipe(id).catch(() => false)) {
            await change((ids) => ids.filter((other) => other !== id));
          }
        }
      }),
  };
}
