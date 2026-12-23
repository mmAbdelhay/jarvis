// Phone push through the laptop's own Firebase: the phone asks the laptop whether it has one,
// and when it does (and no other laptop got there first) starts Firebase from the options the
// laptop sends, then registers this phone's FCM token and push key with that laptop.
//
// Security: registration only goes over the authenticated bridge, and nothing is sent to a
// laptop that is not this phone's push owner (first laptop wins). The push key is read from the
// native module at the moment of registration and is never kept in JS state or logged; neither
// is the token. Log lines carry error kinds only.
import {
  PUSH_FIREBASE_CHANGED,
  PUSH_FIREBASE_CHANNEL,
  PUSH_REGISTER_FCM_CHANNEL,
  PUSH_UNREGISTER_CHANNEL,
  parsePushFirebaseOffer,
  parsePushRegisterResult,
} from "@jarvis/wire";
import type { Language } from "./i18n";
import type { MachineId } from "./machine-index";
import type { PushNative } from "./push-native";
import { PUSH_REGISTER_TIMEOUT_MS } from "./push-registration";
import type { RpcClient } from "./rpc-client";

export type FirebaseMode =
  | { mode: "unsupported" } // the laptop lacks PUSH_FIREBASE_CHANGED, or there is no native module
  | { mode: "none" } // the laptop has no Firebase
  | { mode: "push"; projectId: string }
  | { mode: "elsewhere"; owner: MachineId }
  | { mode: "error" };

export type FirebasePush = {
  get(): FirebaseMode;
  subscribe(cb: (m: FirebaseMode) => void): () => void;
  sync(): Promise<void>;
  disable(): Promise<void>;
  dispose(): void;
};

export function createFirebasePush(deps: {
  client: Pick<
    RpcClient,
    "call" | "onState" | "state" | "capabilities" | "onPush" | "subscribe" | "unsubscribe"
  >;
  native: PushNative;
  machineId: MachineId;
  language(): Language;
  enabled(): boolean;
  log(line: string): void;
}): FirebasePush {
  const { client, native, machineId } = deps;
  let mode: FirebaseMode = { mode: "unsupported" };
  const listeners = new Set<(m: FirebaseMode) => void>();
  let running: Promise<void> | undefined;
  let again = false;
  let subscribed = false;
  let disposed = false;

  function setMode(next: FirebaseMode): void {
    mode = next;
    for (const l of [...listeners]) l(mode);
  }
  const kind = (e: unknown): string => (e instanceof Error ? e.name || "Error" : typeof e);
  const call = (channel: string, args: unknown[]) =>
    client.call(channel, args, { whenNotOpen: "reject", timeoutMs: PUSH_REGISTER_TIMEOUT_MS });

  /** Drops this phone's registration: the native token, options and owner, and the laptop's copy. */
  async function undo(): Promise<void> {
    try {
      await native.deleteToken();
    } catch (e) {
      deps.log(`firebase-push: deleting the token failed kind=${kind(e)}`);
    }
    await call(PUSH_UNREGISTER_CHANNEL, []);
  }

  async function once(): Promise<void> {
    if (!deps.enabled() || disposed) return;
    if (!native.available() || !client.capabilities().includes(PUSH_FIREBASE_CHANGED)) {
      setMode({ mode: "unsupported" });
      return;
    }
    if (!subscribed) {
      subscribed = client.subscribe(PUSH_FIREBASE_CHANGED).ok;
    }
    const answer = await call(PUSH_FIREBASE_CHANNEL, []);
    const offer = answer.ok ? parsePushFirebaseOffer(answer.value) : undefined;
    if (offer === undefined) {
      deps.log("firebase-push: no usable answer from the laptop");
      setMode({ mode: "error" });
      return;
    }
    const owner = native.owner();
    if (offer.kind === "none") {
      if (owner === machineId) {
        try {
          await native.deleteToken();
        } catch (e) {
          deps.log(`firebase-push: deleting the token failed kind=${kind(e)}`);
        }
        await call(PUSH_UNREGISTER_CHANNEL, []);
      }
      setMode({ mode: "none" });
      return;
    }
    // First laptop wins: native init overwrites the owner, so this check lives here.
    if (owner !== null && owner !== machineId) {
      setMode({ mode: "elsewhere", owner: owner as MachineId });
      return;
    }
    try {
      const { options } = offer;
      const project = native.project();
      if (project !== null && project !== options.projectId) await native.deleteToken();
      if (!native.init(options, machineId)) {
        deps.log("firebase-push: Firebase could not start");
        setMode({ mode: "error" });
        return;
      }
      const token = await native.token();
      // Switched off while the token was pending: send nothing, and drop what init set up.
      if (!deps.enabled()) {
        if (native.owner() === machineId) await undo();
        setMode({ mode: "none" });
        return;
      }
      // Only unmounted (a machine switch): the registration is wanted; the next instance re-syncs.
      if (disposed) return;
      // Read at the call, never kept.
      const result = await call(PUSH_REGISTER_FCM_CHANNEL, [
        { token, pushKey: native.key(), projectId: options.projectId, language: deps.language() },
      ]);
      const parsed = result.ok ? parsePushRegisterResult(result.value) : undefined;
      // Switched off while the registration was in flight: the laptop may hold it, so undo it.
      if (!deps.enabled()) {
        if (native.owner() === machineId) await undo();
        setMode({ mode: "none" });
        return;
      }
      if (disposed) return;
      setMode(
        parsed?.registered === true
          ? { mode: "push", projectId: options.projectId }
          : { mode: "error" },
      );
    } catch (e) {
      deps.log(`firebase-push: registering failed kind=${kind(e)}`);
      setMode({ mode: "error" });
    }
  }

  /** Runs once at a time; a request that arrives mid-run reruns once more afterwards. */
  function sync(): Promise<void> {
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await once();
        } while (again && !disposed);
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  const offPush = client.onPush(PUSH_FIREBASE_CHANGED, () => void sync());
  const offToken = native.onToken(() => void sync());

  return {
    get: () => mode,
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    sync,
    async disable() {
      if (native.owner() === machineId) {
        try {
          await native.deleteToken();
        } catch (e) {
          deps.log(`firebase-push: deleting the token failed kind=${kind(e)}`);
        }
        await call(PUSH_UNREGISTER_CHANNEL, []);
      }
      setMode({ mode: "none" });
    },
    dispose() {
      disposed = true;
      offPush();
      offToken();
      if (subscribed) client.unsubscribe(PUSH_FIREBASE_CHANGED);
      listeners.clear();
    },
  };
}

/** Forgetting a machine: when it owned this phone's push, drop the native token, options and key. */
export async function releasePushIfOwner(
  native: PushNative,
  forgotten: MachineId,
  log: (line: string) => void,
): Promise<void> {
  if (native.owner() !== forgotten) return;
  try {
    await native.deleteToken();
  } catch (e) {
    log(
      `firebase-push: releasing the forgotten owner failed kind=${e instanceof Error ? e.name || "Error" : typeof e}`,
    );
  }
}
