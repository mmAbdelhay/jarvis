import { describe, expect, it, vi } from "vitest";
import { createChatSound, MESSAGE_SOUND_GAP_MS, type SoundContext } from "./chat-sound.js";

function fakeContext() {
  const started: number[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const ctx = {
    currentTime: 10,
    destination: {},
    state: "suspended",
    resume: vi.fn(async () => undefined),
    createOscillator: () => ({
      type: "sine",
      frequency: param(),
      connect: vi.fn(),
      start: (t: number) => started.push(t),
      stop: vi.fn(),
    }),
    createGain: () => ({ gain: param(), connect: vi.fn() }),
  };
  return { ctx: ctx as unknown as SoundContext, started, resume: ctx.resume };
}

describe("chat message sound", () => {
  it("plays two short notes, resuming a suspended context, at most once per burst", () => {
    const f = fakeContext();
    let t = 1_000;
    const sound = createChatSound(
      () => f.ctx,
      () => t,
    );
    expect(sound.message()).toBe(true);
    expect(f.started).toHaveLength(2);
    expect(f.resume).toHaveBeenCalled();
    t += 100;
    expect(sound.message()).toBe(false);
    t += MESSAGE_SOUND_GAP_MS;
    expect(sound.message()).toBe(true);
    expect(f.started).toHaveLength(4);
  });
  it("is silent without Web Audio", () => {
    expect(createChatSound(() => undefined).message()).toBe(false);
  });
});
