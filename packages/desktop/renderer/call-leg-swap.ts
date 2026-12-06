// Beta 2: make-before-break for a handed-off call leg. When another of the remote person's
// devices takes their call over, a fresh peer connection is built for them while the old one keeps
// playing; the new leg replaces it only once media is actually flowing on it, the voices
// cross-fade for ~150 ms, and only then does the old leg close. If the new leg never flows
// within LEG_TIMEOUT_MS it is dropped and the old leg stays.

/** How often a staged leg's inbound byte count is sampled. */
export const LEG_POLL_MS = 250;
/** A staged leg that has not flowed by now is dropped (the daemon's own handoff timeout is 15 s). */
export const LEG_TIMEOUT_MS = 20_000;
/** The audio cross-fade between the old and the new leg. */
export const CROSSFADE_MS = 150;
export const CROSSFADE_STEPS = 6;

/** Sum of bytesReceived over the inbound-rtp entries (audio and video) of a stats report. */
export function inboundBytes(report: Iterable<unknown>): number {
  let total = 0;
  for (const r of report) {
    const s = r as { type?: unknown; bytesReceived?: unknown };
    if (s.type === "inbound-rtp" && typeof s.bytesReceived === "number") total += s.bytesReceived;
  }
  return total;
}

/**
 * The switching rule: the new leg flows once its inbound bytes have grown past what the first
 * sample saw (or past zero when the first sample was the first byte), or one of its tracks
 * unmuted. A leg whose connection never opened, or that carries nothing, never qualifies.
 */
export function legFlowing(
  baseline: number | undefined,
  current: number,
  unmuted: boolean,
): boolean {
  if (unmuted) return true;
  if (baseline === undefined) return false;
  return current > baseline && current > 0;
}

/** Volume pairs for each step of the cross-fade, ending at exactly (0, 1). */
export function crossfadeVolumes(steps: number = CROSSFADE_STEPS): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    out.push({ from: Math.round((1 - t) * 1000) / 1000, to: Math.round(t * 1000) / 1000 });
  }
  return out;
}

export type LegTimers = {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};

const realTimers: LegTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export type LegWatch = {
  /** A track of the staged leg unmuted. */
  unmuted(): void;
  stop(): void;
};

/** Watches a staged leg; calls `onFlowing` once, or `onTimeout` once, never both. */
export function watchLeg(
  sample: () => Promise<number | undefined>,
  onFlowing: () => void,
  onTimeout: () => void,
  timers: LegTimers = realTimers,
): LegWatch {
  let baseline: number | undefined;
  let unmuted = false;
  let done = false;
  let busy = false;
  const finish = (): void => {
    done = true;
    timers.clearInterval(poll);
    timers.clearTimeout(limit);
  };
  const check = (current: number | undefined): void => {
    if (done) return;
    if (current !== undefined) {
      if (legFlowing(baseline, current, unmuted)) {
        finish();
        onFlowing();
        return;
      }
      baseline ??= current;
    } else if (unmuted) {
      finish();
      onFlowing();
    }
  };
  const poll = timers.setInterval(() => {
    if (busy || done) return;
    busy = true;
    sample()
      .then(check, () => check(undefined))
      .finally(() => {
        busy = false;
      });
  }, LEG_POLL_MS);
  const limit = timers.setTimeout(() => {
    if (done) return;
    finish();
    onTimeout();
  }, LEG_TIMEOUT_MS);
  return {
    unmuted() {
      unmuted = true;
      check(undefined);
    },
    stop() {
      if (!done) finish();
    },
  };
}

/** Fades `from` out and `to` in over CROSSFADE_MS, then calls `done`. */
export function crossfade(
  from: { volume: number },
  to: { volume: number },
  done: () => void,
  timers: LegTimers = realTimers,
): void {
  const steps = crossfadeVolumes();
  const gap = CROSSFADE_MS / steps.length;
  const run = (i: number): void => {
    const s = steps[i];
    if (s === undefined) {
      done();
      return;
    }
    from.volume = s.from;
    to.volume = s.to;
    timers.setTimeout(() => run(i + 1), gap);
  };
  run(0);
}
