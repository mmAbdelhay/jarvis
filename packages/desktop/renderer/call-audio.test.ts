import { describe, expect, it, vi } from "vitest";
import {
  type AudioContextLike,
  createCallAudio,
  LEVEL_MS,
  meterBars,
  nextLevel,
  rmsLevel,
  SILENT,
  SPEAK_HOLD_MS,
  TONE_GAIN,
  TONES,
} from "./call-audio.js";

describe("level state machine", () => {
  it("is silent for silence and loud for a loud signal", () => {
    expect(rmsLevel(new Float32Array(256))).toBe(0);
    expect(rmsLevel([])).toBe(0);
    expect(rmsLevel(new Float32Array(256).fill(0.5))).toBe(1);
    expect(rmsLevel(new Float32Array(256).fill(0.05))).toBeCloseTo(0.2);
  });

  it("starts speaking above the threshold and holds through a short pause", () => {
    let s = nextLevel(SILENT, 0.05, false, 0);
    expect(s.speaking).toBe(false);
    s = nextLevel(s, 0.3, false, 100);
    expect(s.speaking).toBe(true);
    // Falls (slowly), stays speaking through a pause shorter than the hold.
    for (let t = 180; t < 1500; t += 80) {
      s = nextLevel(s, 0, false, t);
      if (s.level < 0.06) break;
    }
    const quietAt = s.quietSince ?? 0;
    expect(s.speaking).toBe(true);
    s = nextLevel(s, 0, false, quietAt + SPEAK_HOLD_MS + 1);
    expect(s.speaking).toBe(false);
  });

  it("decays rather than dropping to zero at once", () => {
    const loud = nextLevel(SILENT, 0.5, false, 0);
    const next = nextLevel(loud, 0, false, LEVEL_MS);
    expect(next.level).toBeGreaterThan(0);
    expect(next.level).toBeLessThan(loud.level);
  });

  it("is silent whenever muted, whatever the level", () => {
    const loud = nextLevel(SILENT, 0.9, false, 0);
    expect(nextLevel(loud, 0.9, true, 10)).toEqual(SILENT);
  });

  it("lights 0–4 bars", () => {
    expect(meterBars(0)).toBe(0);
    expect(meterBars(0.05)).toBe(1);
    expect(meterBars(0.2)).toBe(2);
    expect(meterBars(0.3)).toBe(3);
    expect(meterBars(1)).toBe(4);
  });
});

function fakeContext() {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  });
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  const oscillators: { freq: number; start: ReturnType<typeof vi.fn> }[] = [];
  const gains: { gain: ReturnType<typeof param>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  const ctx = {
    currentTime: 0,
    destination: {},
    state: "running",
    resume: vi.fn(async () => undefined),
    createGain: vi.fn(() => {
      const g = { ...node(), gain: param() };
      gains.push(g);
      return g;
    }),
    createOscillator: vi.fn(() => {
      const o = { ...node(), type: "", frequency: param(), start: vi.fn(), stop: vi.fn() };
      oscillators.push({
        get freq() {
          return o.frequency.value;
        },
        start: o.start,
      });
      return o;
    }),
    createAnalyser: vi.fn(() => ({
      ...node(),
      fftSize: 0,
      getFloatTimeDomainData: (buf: Float32Array) => buf.fill(0.1),
    })),
    createMediaStreamSource: vi.fn(() => node()),
  };
  return { ctx: ctx as unknown as AudioContextLike, oscillators, gains };
}

function setup() {
  const f = fakeContext();
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const audio = createCallAudio({
    makeContext: () => f.ctx,
    makeStream: (tracks) => ({ tracks }) as unknown as MediaStream,
    setInterval: (fn, ms) => {
      timers.push({ fn, ms, live: true });
      return (timers.length - 1) as unknown as ReturnType<typeof setInterval>;
    },
    clearInterval: (id) => {
      const t = timers[id as unknown as number];
      if (t) t.live = false;
    },
  });
  return { ...f, audio, timers };
}

describe("tones", () => {
  it("loops the ringtone until stopped, quietly", () => {
    const t = setup();
    const stop = t.audio.loop("ringtone");
    const first = t.oscillators.length;
    expect(first).toBe(TONES.ringtone.notes.length);
    const timer = t.timers[0]!;
    expect(timer.ms).toBe(TONES.ringtone.period! * 1000);
    timer.fn();
    expect(t.oscillators.length).toBe(first * 2);
    for (const g of t.gains)
      for (const [v] of g.gain.linearRampToValueAtTime.mock.calls)
        expect(v as number).toBeLessThanOrEqual(TONE_GAIN);
    stop();
    expect(timer.live).toBe(false);
    // The master output is cut, so notes already scheduled are silenced too.
    expect(t.gains[0]!.disconnect).toHaveBeenCalled();
  });

  it("plays the ringback as 440 + 480 Hz", () => {
    const t = setup();
    t.audio.loop("ringback")();
    expect(t.oscillators.map((o) => o.freq).sort()).toEqual([440, 480]);
  });

  it("plays the end cue once, without a loop", () => {
    const t = setup();
    t.audio.cue("end");
    expect(t.oscillators).toHaveLength(TONES.end.notes.length);
    expect(t.timers).toHaveLength(0);
  });
});

describe("level watch", () => {
  it("samples the track until stopped", () => {
    const t = setup();
    const levels: number[] = [];
    const stop = t.audio.watch({ kind: "audio" } as MediaStreamTrack, (l) => levels.push(l));
    const timer = t.timers[0]!;
    expect(timer.ms).toBe(LEVEL_MS);
    timer.fn();
    expect(levels[0]).toBeCloseTo(0.4);
    stop();
    expect(timer.live).toBe(false);
    timer.fn();
    expect(levels).toHaveLength(1);
  });
});
