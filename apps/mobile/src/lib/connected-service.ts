// The Android foreground service that keeps the bridge connection alive in the background
// ("Jarvis is connected"), and the incoming-call actions. A thin typed facade over the native
// module so the rest of the app (and the tests) never touch it directly.
declare function require(id: string): unknown;

/** accept: the Accept button; decline: the Decline button; open: the notification itself (tap or
 *  full-screen) was opened. All three bring up or answer through the call screen. */
export type CallAction = { action: "accept" | "decline" | "open"; call: string };

export type ConnectedNative = {
  startService(title: string, text: string): boolean;
  stopService(): void;
  canUseFullScreenIntent(): boolean;
  openFullScreenIntentSettings(): void;
  takePendingAction(): CallAction | null;
  addListener(event: "onCallAction", listener: (event: CallAction) => void): { remove(): void };
};

export type ConnectedService = {
  /** False on iOS, the browser, and a build without the native module. */
  available(): boolean;
  /** Starts the service; false when Android refused (the app was not in the foreground). */
  start(title: string, text: string): boolean;
  stop(): void;
  canFullScreen(): boolean;
  openFullScreenSettings(): void;
  onCallAction(listener: (event: CallAction) => void): () => void;
  /** An Accept/Decline made while JS was not listening, once. */
  takePending(): CallAction | undefined;
};

const isAction = (v: unknown): v is CallAction =>
  typeof v === "object" &&
  v !== null &&
  ((v as CallAction).action === "accept" ||
    (v as CallAction).action === "decline" ||
    (v as CallAction).action === "open") &&
  typeof (v as CallAction).call === "string" &&
  /^[A-Za-z0-9_-]{1,64}$/.test((v as CallAction).call);

export function buildConnectedService(get: () => ConnectedNative | null): ConnectedService {
  const safe = <T>(fn: (n: ConnectedNative) => T, fallback: T): T => {
    try {
      const n = get();
      return n === null ? fallback : fn(n);
    } catch {
      return fallback;
    }
  };
  return {
    available: () => safe(() => true, false),
    start: (title, text) => safe((n) => n.startService(title, text) === true, false),
    stop: () => safe((n) => n.stopService(), undefined),
    canFullScreen: () => safe((n) => n.canUseFullScreenIntent() === true, false),
    openFullScreenSettings: () => safe((n) => n.openFullScreenIntentSettings(), undefined),
    onCallAction(listener) {
      const sub = safe(
        (n) =>
          n.addListener("onCallAction", (e) => {
            if (isAction(e)) listener(e);
          }),
        undefined,
      );
      return () => sub?.remove();
    },
    takePending() {
      const pending = safe((n) => n.takePendingAction(), null);
      return isAction(pending) ? pending : undefined;
    },
  };
}

function loadNative(): ConnectedNative | null {
  const mod = require("../../modules/jarvis-connected") as { default: ConnectedNative | null };
  return mod.default;
}

/** The real service (Android with the module built in); everything is a no-op elsewhere. */
export const connectedService: ConnectedService = buildConnectedService(loadNative);
