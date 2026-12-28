// One fingerprint for both machines shown side by side: while the machine on screen is unlocked,
// the other's saved login may be used without asking again. The lock stays one lock: the moment the
// screen's own session locks, every session opened this way locks with it.
import type { AuthSession, UnlockOutcome } from "./auth-session";
import type { ClientState } from "./rpc-client";

type Scope = {
  client: { state(): ClientState; onState(listener: () => void): () => void };
  authSession: AuthSession;
};

export function createWithScreen(sessions: {
  current(): Scope;
  subscribe(listener: () => void): () => void;
  /** The machine on screen just became unlocked. */
  onUnlocked?(): void;
}) {
  const opened = new Set<AuthSession>();
  let unwatch = (): void => {};
  let wasUnlocked = false;

  const unlocked = (): boolean => {
    const { client, authSession } = sessions.current();
    return client.state() === "open" && !authSession.get().lockedLocally;
  };

  function lockOthers(): void {
    const { authSession } = sessions.current();
    if (!authSession.get().lockedLocally) return;
    for (const other of opened) if (other !== authSession) other.lock();
    opened.clear();
  }

  function changed(): void {
    lockOthers();
    const before = wasUnlocked;
    wasUnlocked = unlocked();
    if (wasUnlocked && !before) sessions.onUnlocked?.();
  }

  function watch(): void {
    unwatch();
    const { client, authSession } = sessions.current();
    const stops = [authSession.subscribe(changed), client.onState(changed)];
    unwatch = () => {
      for (const stop of stops) stop();
    };
    changed();
  }
  sessions.subscribe(watch);
  watch();

  return {
    unlocked,
    async unlock(auth: AuthSession): Promise<UnlockOutcome> {
      if (!unlocked()) return "cancelled";
      opened.add(auth);
      const outcome = await auth.unlockWithStoredRefresh({ checked: true });
      // It locked while the other was answering.
      if (sessions.current().authSession.get().lockedLocally) {
        auth.lock();
        return "cancelled";
      }
      return outcome;
    },
  };
}
