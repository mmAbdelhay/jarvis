// The new-message sound: a short two-tone chime made with Web Audio (no audio file, so nothing
// for the CSP to allow). The window is never background-throttled (main.ts), so it plays when
// the window is hidden or minimised too. Settings → Collaboration sets the volume (0..100);
// at the default 80 the peak is about -6 dBFS. Calls ring on their own (call-audio.ts).

export type SoundContext = Pick<
  AudioContext,
  "currentTime" | "destination" | "createOscillator" | "createGain" | "state" | "resume"
>;

/** At most one message sound in this window (a burst of messages is one sound). */
export const MESSAGE_SOUND_GAP_MS = 1_500;
/** Peak of the summed chime at volume 100: 0.625 x 0.8 (the default volume) = 0.5, -6 dBFS. */
const MAX_PEAK = 0.625;
/** One note's partials as a share of full scale: the fundamental and an octave above it. */
const PARTIALS: readonly { ratio: number; level: number; type: OscillatorType }[] = [
  { ratio: 1, level: 0.7, type: "sine" },
  { ratio: 2, level: 0.25, type: "triangle" },
];
/** A short rise, then an exponential fall: the whole chime is about 0.35 s. */
const ATTACK_S = 0.008;
const NOTE_S = 0.26;
const NOTES: readonly [number, number][] = [
  [880, 0],
  [1320, 0.09],
];

/** `gapMs` is the quiet time after the last chime (a message chime uses 1.5 s; the settings
 *  preview, which is played on purpose while dragging the slider, a short one). */
export type ChatSound = { message(gapMs?: number): boolean };
export const PREVIEW_SOUND_GAP_MS = 300;

export function createChatSound(
  context: () => SoundContext | undefined,
  now: () => number = Date.now,
  /** 0..100; read at each chime. */
  volume: () => number = () => 80,
): ChatSound {
  let last: number | undefined;
  let ctx: SoundContext | undefined;
  /** A chime waiting for the context to resume: later ones are dropped, not stacked. */
  let waiting = false;
  const play = (c: SoundContext, peak: number): void => {
    const start = c.currentTime;
    const master = c.createGain();
    master.gain.value = peak;
    master.connect(c.destination);
    for (const [freq, at] of NOTES) {
      for (const p of PARTIALS) {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = p.type;
        osc.frequency.value = freq * p.ratio;
        gain.gain.setValueAtTime(0, start + at);
        gain.gain.linearRampToValueAtTime(p.level, start + at + ATTACK_S);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + at + NOTE_S - 0.01);
        osc.connect(gain);
        gain.connect(master);
        osc.start(start + at);
        osc.stop(start + at + NOTE_S);
      }
    }
  };
  return {
    message(gapMs = MESSAGE_SOUND_GAP_MS) {
      const level = Math.max(0, Math.min(100, volume()));
      if (level === 0) return false;
      const t = now();
      if (last !== undefined && t - last < gapMs) return false;
      ctx ??= context();
      if (ctx === undefined) return false;
      last = t;
      const c = ctx;
      const peak = (level / 100) * MAX_PEAK;
      // A suspended context (no gesture yet) plays nothing until it is resumed: wait for it.
      if (c.state === "suspended") {
        if (waiting) return false;
        waiting = true;
        c.resume().then(
          () => {
            waiting = false;
            play(c, peak);
          },
          () => {
            waiting = false;
          },
        );
      } else play(c, peak);
      return true;
    },
  };
}

export const browserChatSound = (volume?: () => number): ChatSound =>
  createChatSound(
    () => {
      try {
        return typeof AudioContext === "function" ? new AudioContext() : undefined;
      } catch {
        return undefined;
      }
    },
    Date.now,
    volume,
  );
