// Beta 2: Android picture-in-picture for a live call. The native side (modules/call-native +
// plugins/android-call-pip.cjs) arms the activity to shrink into the floating window when the user
// leaves the app (API 31+); this file is the JS adapter call-store.ts uses so a call is not hung up
// by the "app went to the background" rule while the floating window is up. The floating window
// leaving (closed, not expanded) is noticed by polling isInPip while armed.

export type PipNative = {
  pipAvailable(): boolean;
  pipArm(on: boolean): void;
  isInPip(): boolean;
  /** Shrinks into the floating window now (the PiP button); the native module has it from API 26. */
  enterPip?(): void;
};

export const PIP_POLL_MS = 1_000;

export type CallPip = {
  available(): boolean;
  arm(on: boolean): void;
  isInPip(): boolean;
  /** The PiP button: true when the system accepted the request. */
  enter(): boolean;
  onChange(fn: (inPip: boolean) => void): () => void;
};

export function createCallPip(
  native: PipNative | undefined,
  timers: {
    setInterval(fn: () => void, ms: number): unknown;
    clearInterval(h: unknown): void;
  } = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  },
): CallPip {
  const safe = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const listeners = new Set<(inPip: boolean) => void>();
  let poll: unknown;
  let last = false;
  let armed = false;
  const sync = (): void => {
    const want = armed && listeners.size > 0;
    if (want && poll === undefined) {
      last = pip.isInPip();
      poll = timers.setInterval(() => {
        const now = pip.isInPip();
        if (now === last) return;
        last = now;
        for (const fn of [...listeners]) fn(now);
      }, PIP_POLL_MS);
    } else if (!want && poll !== undefined) {
      timers.clearInterval(poll);
      poll = undefined;
    }
  };
  const pip: CallPip = {
    available: () => native !== undefined && safe(() => native.pipAvailable(), false),
    arm(on) {
      armed = on;
      if (native !== undefined) safe(() => native.pipArm(on), undefined);
      sync();
    },
    isInPip: () => native !== undefined && safe(() => native.isInPip(), false),
    enter: () =>
      native?.enterPip !== undefined &&
      safe(() => {
        native.enterPip?.();
        return true;
      }, false),
    onChange(fn) {
      listeners.add(fn);
      sync();
      return () => {
        listeners.delete(fn);
        sync();
      };
    },
  };
  return pip;
}

declare function require(id: string): unknown;

export function loadPipNative(platform: string): PipNative | undefined {
  if (platform !== "android") return undefined;
  try {
    return (require("../../modules/call-native") as { default: PipNative }).default;
  } catch {
    return undefined;
  }
}
