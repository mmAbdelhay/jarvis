import { describe, expect, it, vi } from "vitest";
import {
  MESSAGE_SOUND_GAP_MS,
  PREVIEW_SOUND_GAP_MS,
  type SoundContext,
  createChatSound,
} from "./chat-sound.js";

function fakeContext(state = "suspended") {
  const started: number[] = [];
  const masters: number[] = [];
  const levels: number[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn((v: number) => levels.push(v)),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const ctx = {
    currentTime: 10,
    destination: {},
    state,
    resume: vi.fn(async () => undefined),
    createOscillator: () => ({
      type: "sine",
      frequency: param(),
      connect: vi.fn(),
      start: (t: number) => started.push(t),
      stop: vi.fn(),
    }),
    createGain: () => {
      const g = { gain: param(), connect: vi.fn() };
      masters.push(0);
      return g;
    },
  };
  return { ctx: ctx as unknown as SoundContext, started, resume: ctx.resume, levels };
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("chat message sound", () => {
  it("plays a two-tone chime after resuming a suspended context, at most once per burst", async () => {
    const f = fakeContext();
    let t = 1_000;
    const sound = createChatSound(
      () => f.ctx,
      () => t,
    );
    expect(sound.message()).toBe(true);
    // Nothing is scheduled until the context has resumed.
    expect(f.started).toHaveLength(0);
    await tick();
    expect(f.resume).toHaveBeenCalled();
    // Two notes, each a fundamental and an octave.
    expect(f.started).toHaveLength(4);
    expect(Math.max(...f.started) - Math.min(...f.started)).toBeCloseTo(0.09);
    t += 100;
    expect(sound.message()).toBe(false);
    t += MESSAGE_SOUND_GAP_MS;
    expect(sound.message()).toBe(true);
    await tick();
    expect(f.started).toHaveLength(8);
  });

  it("the settings preview uses a short gap, so dragging the slider is heard", async () => {
    const f = fakeContext("running");
    let t = 1_000;
    const sound = createChatSound(
      () => f.ctx,
      () => t,
    );
    expect(sound.message(PREVIEW_SOUND_GAP_MS)).toBe(true);
    t += 100;
    expect(sound.message(PREVIEW_SOUND_GAP_MS)).toBe(false);
    t += PREVIEW_SOUND_GAP_MS;
    expect(sound.message(PREVIEW_SOUND_GAP_MS)).toBe(true);
  });

  it("scales the chime with the volume, and is silent at 0", () => {
    const peaks: number[] = [];
    const make = (v: number) => {
      const f = fakeContext("running");
      const gains: { gain: { value: number } }[] = [];
      const create = f.ctx.createGain.bind(f.ctx);
      (f.ctx as { createGain: () => unknown }).createGain = () => {
        const g = create() as { gain: { value: number } };
        gains.push(g);
        return g;
      };
      const sound = createChatSound(
        () => f.ctx,
        () => 0,
        () => v,
      );
      const played = sound.message();
      peaks.push(played ? (gains[0]?.gain.value ?? 0) : -1);
    };
    make(100);
    make(80);
    make(40);
    make(0);
    // 80 is about -6 dBFS (0.5); louder and quieter move with the setting.
    expect(peaks[1]).toBeCloseTo(0.5, 2);
    expect(peaks[0]).toBeGreaterThan(peaks[1] as number);
    expect(peaks[2]).toBeCloseTo((peaks[1] as number) / 2, 2);
    expect(peaks[3]).toBe(-1);
  });

  it("is silent without Web Audio", () => {
    expect(createChatSound(() => undefined).message()).toBe(false);
  });
});
