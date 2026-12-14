// What keeps every route the layout asks for behind a mounted navigator.
//
// expo-router queues `router.push` and `replace`, then runs them from an effect
// above the layout, where a route with no navigator mounted throws "Attempted
// to navigate before mounting the Root Layout" with no error boundary to catch
// it. A try around the call catches nothing. There is no navigator on the
// keyed tree's first commit, as `PushProvider` renders null until its prefs
// load, and the old `Stack` has already gone after a remount.
//
// The route effects themselves live in a child rendered after `Stack`, so React
// runs them once `Stack`'s own effects have registered it. Anything else that
// can ask for a route on its own timing (a socket's revocation, the end of a
// reconnect, a tapped notification) goes through the gate.
//
// `isReady` alone can be stale for one tick. The commit that removes the old
// `Stack` is default-lane, so its listener cleanup waits for the passive flush;
// a route asked for in that gap sees ready, the forced sync render flushes the
// cleanup first, and the router's queue then runs with no navigator. So the
// gate also asks whether a tree is mounted, which a layout effect answers: its
// cleanup runs during the commit itself.

import type { AuthView } from "./auth-session";
import { shouldConnectOnRoute } from "./dashboard-entry";
import type { MachineSessions } from "./machine-sessions";
import type { ClientState, RpcClient } from "./rpc-client";
import { shouldShowUnlock } from "./unlock-screen";

export type NavigatorGate = {
  /** A navigator is up, by the router's answer, under a tree still mounted. */
  isReady(): boolean;
  /** Off when a tree goes (from its layout effect's cleanup, and already at
   *  the publish that replaces it), on from the next tree's layout effect. */
  setMounted(mounted: boolean): void;
  /** Runs at once with a navigator up. Otherwise it waits for `flush`; only the
   *  latest waits, so it must check that it still applies when it runs.
   *  `onDropped`: a later route took its place, and it will never run. */
  navigate(action: () => void, onDropped?: () => void): void;
  /** Runs what waited, if a navigator is up by now. */
  flush(): void;
};

export function createNavigatorGate(isReady: () => boolean): NavigatorGate {
  let waiting: { action: () => void; onDropped?: () => void } | undefined;
  let mounted = false;

  function ready(): boolean {
    return mounted && isReady();
  }

  function flush(): void {
    if (waiting === undefined || !ready()) return;
    const { action } = waiting;
    waiting = undefined;
    action();
  }

  return {
    isReady: ready,
    setMounted(next) {
      mounted = next;
    },
    navigate(action, onDropped) {
      const dropped = waiting;
      waiting = { action, onDropped };
      dropped?.onDropped?.();
      flush();
    },
    flush,
  };
}

/** /pair is done, and the user goes to the machine on screen. A switch routes
 *  for itself (`prepareSwitchRoute`), then remounts the tree with this screen in
 *  it, so a screen no longer up by the time this runs asks for nothing more. */
export function leavePairScreen(deps: {
  gate: NavigatorGate;
  screenUp(): boolean;
  toDashboard(): void;
}): void {
  deps.gate.navigate(() => {
    if (deps.screenUp()) deps.toDashboard();
  });
}

export type ScopeRouting = {
  connectionChanged(state: ClientState): void;
  shouldPushUnlock(input: {
    state: ClientState;
    auth: AuthView;
    pathname: string;
    /** The tree on screen belongs to a machine being left. */
    switching: boolean;
    /** The device-owner check passed for offline todos (offline-todos-unlock.ts). */
    offlineTodosUnlocked?: boolean;
  }): boolean;
  shouldConnect(pathname: string): boolean;
};

/** One tree's route decisions. It is built per mount, so each machine's tree
 *  starts over. */
export function createScopeRouting(): ScopeRouting {
  // Set between a push and the route actually reaching /unlock, so a second
  // state change in that window can't stack a second unlock screen.
  let unlockPushPending = false;
  let launchConnectHandled = false;

  return {
    connectionChanged(state) {
      // Any move out of "locked" also clears it, so a push that never reached
      // /unlock can't block every later one.
      if (state !== "locked") unlockPushPending = false;
    },
    shouldPushUnlock({ state, auth, pathname, switching, offlineTodosUnlocked }) {
      if (pathname === "/unlock") {
        unlockPushPending = false;
        return false;
      }
      if (unlockPushPending || switching) return false;
      if (!shouldShowUnlock(state, auth, pathname, offlineTodosUnlocked === true)) return false;
      unlockPushPending = true;
      return true;
    },
    shouldConnect(pathname) {
      const connect = shouldConnectOnRoute(pathname, launchConnectHandled);
      launchConnectHandled = true;
      return connect;
    },
  };
}

/** Connects from whatever pairing is on disk, or routes to /pair when the read
 *  failed or found nothing. A tree no longer on screen routes nowhere. */
export async function reconnectOrPair(deps: {
  sessions: Pick<MachineSessions, "reconnect" | "current">;
  client: RpcClient;
  gate: NavigatorGate;
  navigateToPair(): void;
}): Promise<void> {
  const outcome = await deps.sessions.reconnect();
  if (outcome === "connected") return;
  deps.gate.navigate(() => {
    if (deps.sessions.current().client === deps.client) deps.navigateToPair();
  });
}
