// A call's sound, done with Web Audio only (no audio files, nothing for the CSP to allow):
// - the live level of a microphone track (mine and each peer's), for the meter beside the
//   mic button, the speaking ring on tiles and the voice dot in the top-bar pill;
// - the ringtone (incoming, looping), the ringback (outgoing, looping) and the short
//   end-of-call cue. All quiet and short.
//
// The level → meter/speaking logic is pure (nextLevel, meterBars) so it is testable without
// an AudioContext; jsdom has none, and the call window works without this module at all.

/** Level (0–1) at which someone starts counting as speaking, and below which they stop. */
export const SPEAK_ON = 0.12;
export const SPEAK_OFF = 0.06;
/** A speaker stays "speaking" through pauses this short (between words). */
export const SPEAK_HOLD_MS = 350;
/** How often a watched track's level is sampled. */
export const LEVEL_MS = 80;
/** Each step of the decay keeps this much of the previous level (fast attack, slow fall). */
const DECAY = 0.7;
/** The four bars of the meter light at these levels. */
const BAR_AT = [0.04, 0.12, 0.25, 0.45] as const;
/** Peak gain of every tone: subtle. */
export const TONE_GAIN = 0.08;

export type LevelState = { level: number; speaking: boolean; quietSince?: number };

export const SILENT: LevelState = { level: 0, speaking: false };

/** RMS of time-domain samples, scaled so ordinary speech reaches the upper half (0–1). */
export function rmsLevel(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

/** The next meter state from a raw level. Muted is always silent: a muted mic never moves. */
export function nextLevel(prev: LevelState, raw: number, muted: boolean, now: number): LevelState {
  if (muted) return SILENT;
  const level = Math.max(Math.min(1, Math.max(0, raw)), prev.level * DECAY);
  if (level >= SPEAK_ON) return { level, speaking: true };
  if (!prev.speaking) return { level, speaking: false };
  if (level >= SPEAK_OFF) return { level, speaking: true };
  const quietSince = prev.quietSince ?? now;
  return now - quietSince < SPEAK_HOLD_MS
    ? { level, speaking: true, quietSince }
    : { level, speaking: false };
}

/** How many of the meter's four bars are lit. */
export function meterBars(level: number): number {
  return BAR_AT.filter((at) => level >= at).length;
}

type Note = { freq: readonly number[]; at: number; dur: number };
type Tone = { notes: readonly Note[]; period?: number };

/** The three tones. Seconds; `period` makes it loop. */
export const TONES: Record<"ringtone" | "ringback" | "end" | "chime", Tone> = {
  // Two soft rising pairs, then a pause.
  ringtone: {
    period: 2.6,
    notes: [
      { freq: [659.25], at: 0, dur: 0.16 },
      { freq: [880], at: 0.2, dur: 0.22 },
      { freq: [659.25], at: 0.62, dur: 0.16 },
      { freq: [880], at: 0.82, dur: 0.22 },
    ],
  },
  // The familiar 440 + 480 Hz ring, shorter and quieter.
  ringback: { period: 4, notes: [{ freq: [440, 480], at: 0, dur: 1.2 }] },
  // A short falling pair.
  end: {
    notes: [
      { freq: [587.33], at: 0, dur: 0.12 },
      { freq: [392], at: 0.15, dur: 0.22 },
    ],
  },
  // A soft rising pair: someone raised a hand.
  chime: {
    notes: [
      { freq: [783.99], at: 0, dur: 0.1 },
      { freq: [1046.5], at: 0.12, dur: 0.18 },
    ],
  },
};

export type CallAudio = {
  /** Samples `track`'s level every LEVEL_MS; returns the stop. */
  watch(track: MediaStreamTrack, onLevel: (raw: number) => void): () => void;
  /** Starts a looping tone; returns the stop. */
  loop(tone: "ringtone" | "ringback"): () => void;
  /** Plays one short cue. */
  cue(tone: "end" | "chime"): void;
};

/** The slice of AudioContext this uses (a fake one in tests). */
export type AudioContextLike = Pick<
  AudioContext,
  | "currentTime"
  | "destination"
  | "state"
  | "resume"
  | "createGain"
  | "createOscillator"
  | "createAnalyser"
  | "createMediaStreamSource"
>;

export type CallAudioDeps = {
  makeContext(): AudioContextLike;
  makeStream(tracks: MediaStreamTrack[]): MediaStream;
  setInterval(fn: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval(id: ReturnType<typeof setInterval>): void;
};

export function createCallAudio(deps: CallAudioDeps): CallAudio {
  let ctx: AudioContextLike | undefined;
  const context = (): AudioContextLike => {
    ctx ??= deps.makeContext();
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    return ctx;
  };

  /** Schedules one pass of `tone` at `start` into `out`. */
  const schedule = (c: AudioContextLike, out: AudioNode, tone: Tone, start: number): void => {
    for (const note of tone.notes) {
      const t0 = start + note.at;
      const t1 = t0 + note.dur;
      const env = c.createGain();
      env.gain.setValueAtTime(0, t0);
      env.gain.linearRampToValueAtTime(TONE_GAIN / note.freq.length, t0 + 0.012);
      env.gain.setValueAtTime(TONE_GAIN / note.freq.length, Math.max(t0 + 0.012, t1 - 0.05));
      env.gain.linearRampToValueAtTime(0, t1);
      env.connect(out);
      for (const f of note.freq) {
        const osc = c.createOscillator();
        osc.type = "sine";
        osc.frequency.value = f;
        osc.connect(env);
        osc.start(t0);
        osc.stop(t1 + 0.02);
      }
    }
  };

  return {
    watch(track, onLevel) {
      let stopped = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      const nodes: AudioNode[] = [];
      try {
        const c = context();
        const source = c.createMediaStreamSource(deps.makeStream([track]));
        const analyser = c.createAnalyser();
        analyser.fftSize = 512;
        // Pulled through a silent gain to the destination: an analyser on its own is not
        // always processed.
        const sink = c.createGain();
        sink.gain.value = 0;
        source.connect(analyser);
        analyser.connect(sink);
        sink.connect(c.destination);
        nodes.push(source, analyser, sink);
        const buf = new Float32Array(analyser.fftSize);
        timer = deps.setInterval(() => {
          if (stopped) return;
          analyser.getFloatTimeDomainData(buf);
          onLevel(rmsLevel(buf));
        }, LEVEL_MS);
      } catch {
        // No Web Audio: no meter, the call itself is unaffected.
      }
      return () => {
        stopped = true;
        if (timer !== undefined) deps.clearInterval(timer);
        for (const n of nodes) {
          try {
            n.disconnect();
          } catch {
            // Already disconnected.
          }
        }
      };
    },
    loop(name) {
      const tone = TONES[name];
      let out: GainNode | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        const c = context();
        const master = c.createGain();
        master.gain.value = 1;
        master.connect(c.destination);
        out = master;
        schedule(c, master, tone, c.currentTime + 0.05);
        timer = deps.setInterval(
          () => schedule(c, master, tone, c.currentTime + 0.05),
          (tone.period ?? 1) * 1000,
        );
      } catch {
        // No Web Audio: silent.
      }
      return () => {
        if (timer !== undefined) deps.clearInterval(timer);
        timer = undefined;
        try {
          // Notes already scheduled are cut off with their output.
          out?.disconnect();
        } catch {
          // Already disconnected.
        }
        out = undefined;
      };
    },
    cue(name) {
      try {
        const c = context();
        const master = c.createGain();
        master.connect(c.destination);
        schedule(c, master, TONES[name], c.currentTime + 0.02);
      } catch {
        // No Web Audio: silent.
      }
    },
  };
}

/** The real one, or undefined where there is no Web Audio. */
export function browserCallAudio(): CallAudio | undefined {
  if (typeof AudioContext === "undefined" || typeof MediaStream === "undefined") return undefined;
  return createCallAudio({
    makeContext: () => new AudioContext(),
    makeStream: (tracks) => new MediaStream(tracks),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
  });
}
