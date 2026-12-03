// The new-message sound (beta 5): two short soft notes, made with Web Audio (no audio file, so
// nothing for the CSP to allow). The window is never background-throttled (main.ts), so it plays
// when the window is hidden or minimised too.

export type SoundContext = Pick<
  AudioContext,
  "currentTime" | "destination" | "createOscillator" | "createGain" | "state" | "resume"
>;

/** At most one message sound in this window (a burst of messages is one sound). */
export const MESSAGE_SOUND_GAP_MS = 1_500;
const GAIN = 0.06;
const NOTES: readonly [number, number][] = [
  [880, 0],
  [1320, 0.09],
];

export type ChatSound = { message(): boolean };

export function createChatSound(
  context: () => SoundContext | undefined,
  now: () => number = Date.now,
): ChatSound {
  let last: number | undefined;
  let ctx: SoundContext | undefined;
  return {
    message() {
      const t = now();
      if (last !== undefined && t - last < MESSAGE_SOUND_GAP_MS) return false;
      ctx ??= context();
      if (ctx === undefined) return false;
      last = t;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      const start = ctx.currentTime;
      for (const [freq, at] of NOTES) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, start + at);
        gain.gain.linearRampToValueAtTime(GAIN, start + at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + at + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start + at);
        osc.stop(start + at + 0.2);
      }
      return true;
    },
  };
}

export const browserChatSound = (): ChatSound =>
  createChatSound(() => {
    try {
      return typeof AudioContext === "function" ? new AudioContext() : undefined;
    } catch {
      return undefined;
    }
  });
