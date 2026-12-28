// The two connections a move between machines needs: the one on screen, and a borrowed one to the
// other. Both stay behind the app's lock: the other is its machine's own session, unlocked by the
// same device check, and let go the moment the screen's own session locks.

import type { AuthSession, UnlockOutcome } from "./auth-session";
import type { MachineId } from "./machine-index";
import type { Borrowed } from "./machine-sessions";
import type { RpcClient } from "./rpc-client";
import { TransferFailed } from "./transfer";

/** Long enough for a connect and a resume of the login. */
const OPEN_LIMIT_MS = 30_000;
/** A locked welcome resumes by itself within this when the session holds a login. */
const RESUME_GRACE_MS = 2_000;
const STEP_MS = 250;

export type CoreProviderDeps = {
  activeId(): MachineId | null;
  current(): { client: RpcClient; authSession: AuthSession };
  borrow(id: MachineId): Promise<Borrowed | undefined>;
  /** This phone's Linux is started before anything is asked of it. */
  prepare(id: MachineId): Promise<void>;
  signIn(id: MachineId, auth: AuthSession): Promise<UnlockOutcome>;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** How long a machine may take to answer, when nobody waits on the result. */
  openLimitMs?: number;
};

export type CoreProvider = ReturnType<typeof createCoreProvider>;

export function createCoreProvider(deps: CoreProviderDeps) {
  const openLimitMs = deps.openLimitMs ?? OPEN_LIMIT_MS;
  const borrowed = new Map<MachineId, Borrowed>();

  function release(): void {
    for (const other of borrowed.values()) other.release();
    borrowed.clear();
  }

  async function open(id: MachineId): Promise<RpcClient> {
    if (deps.current().authSession.get().lockedLocally) {
      release();
      throw new TransferFailed("interrupted");
    }
    const onScreen = deps.activeId() === id;
    let scope: { client: RpcClient; authSession: AuthSession } | undefined = onScreen
      ? deps.current()
      : borrowed.get(id);
    if (scope?.client.state() !== "open") {
      await deps.prepare(id);
      if (!onScreen) {
        const other = await deps.borrow(id);
        if (other === undefined) throw new TransferFailed("unpaired");
        // One hold per machine: the one before goes back first.
        borrowed.get(id)?.release();
        borrowed.set(id, other);
        scope = other;
      }
    }
    if (scope === undefined) throw new TransferFailed("unpaired");
    const start = deps.now();
    let asked = false;
    for (;;) {
      const state = scope.client.state();
      if (state === "open") break;
      if (state === "unpaired" || state === "incompatible") throw new TransferFailed("unpaired");
      // The screen's own machine has its unlock screen; the other is asked for here.
      if (state === "locked" && !onScreen && !asked && deps.now() - start >= RESUME_GRACE_MS) {
        asked = true;
        if ((await deps.signIn(id, scope.authSession)) !== "unlocked") {
          throw new TransferFailed("sign-in");
        }
        continue;
      }
      if (deps.now() - start >= openLimitMs) throw new TransferFailed("interrupted");
      await deps.sleep(STEP_MS);
    }
    // In use, so its idle window does not close under a long copy; the screen's own still rules.
    if (!onScreen) scope.authSession.touch();
    return scope.client;
  }

  return { core: open, release };
}
