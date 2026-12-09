import { describe, expect, it, vi } from "vitest";
import { createCallPip } from "./call-pip";
import { createSpeechRecognizer, type SpeechNative } from "./call-speech";

function timers() {
  const fns: (() => void)[] = [];
  return {
    t: {
      setInterval: (fn: () => void) => {
        fns.push(fn);
        return fns.length;
      },
      clearInterval: (h: unknown) => {
        fns[(h as number) - 1] = () => {};
      },
    },
    tick: () => {
      for (const f of fns) f();
    },
  };
}

describe("call pip", () => {
  it("is unavailable without the native module and never throws", () => {
    const p = createCallPip(undefined);
    expect(p.available()).toBe(false);
    p.arm(true);
    expect(p.isInPip()).toBe(false);
  });

  it("arms the native side and reports entering and leaving the floating window", () => {
    let inPip = false;
    const native = { pipAvailable: () => true, pipArm: vi.fn(), isInPip: () => inPip };
    const { t, tick } = timers();
    const p = createCallPip(native, t);
    const seen: boolean[] = [];
    const off = p.onChange((v) => seen.push(v));
    p.arm(true);
    expect(native.pipArm).toHaveBeenCalledWith(true);
    inPip = true;
    tick();
    inPip = false;
    tick();
    expect(seen).toEqual([true, false]);
    off();
    inPip = true;
    tick();
    expect(seen).toEqual([true, false]);
  });

  it("enters the floating window from the button, and says no without the native call", () => {
    const enterPip = vi.fn();
    const pip = createCallPip({
      pipAvailable: () => true,
      pipArm: vi.fn(),
      isInPip: () => false,
      enterPip,
    });
    expect(pip.enter()).toBe(true);
    expect(enterPip).toHaveBeenCalledTimes(1);
    expect(
      createCallPip({ pipAvailable: () => true, pipArm: vi.fn(), isInPip: () => false }).enter(),
    ).toBe(false);
    expect(createCallPip(undefined).enter()).toBe(false);
    const broken = createCallPip({
      pipAvailable: () => true,
      pipArm: vi.fn(),
      isInPip: () => false,
      enterPip: () => {
        throw new Error("no activity");
      },
    });
    expect(broken.enter()).toBe(false);
  });

  it("stops watching when disarmed", () => {
    let inPip = false;
    const native = { pipAvailable: () => true, pipArm: vi.fn(), isInPip: () => inPip };
    const { t, tick } = timers();
    const p = createCallPip(native, t);
    const seen: boolean[] = [];
    p.onChange((v) => seen.push(v));
    p.arm(true);
    p.arm(false);
    inPip = true;
    tick();
    expect(seen).toEqual([]);
  });

  it("survives a native error", () => {
    const p = createCallPip({
      pipAvailable: () => {
        throw new Error("x");
      },
      pipArm: () => {
        throw new Error("x");
      },
      isInPip: () => {
        throw new Error("x");
      },
    });
    expect(p.available()).toBe(false);
    expect(() => p.arm(true)).not.toThrow();
    expect(p.isInPip()).toBe(false);
  });
});

describe("speech recognizer adapter", () => {
  function fake(available = true) {
    const handlers: Record<string, (e: { text?: string; kind?: string }) => void> = {};
    const native: SpeechNative = {
      speechAvailable: () => available,
      speechStart: vi.fn(),
      speechStop: vi.fn(),
      addListener: (event, fn) => {
        handlers[event] = fn;
        return { remove: () => delete handlers[event] };
      },
    };
    return { native, handlers };
  }

  it("reports unavailable without a module or an on-device recognizer", async () => {
    const err = vi.fn();
    await createSpeechRecognizer(undefined).start("en-US", {
      partial: vi.fn(),
      final: vi.fn(),
      error: err,
    });
    await createSpeechRecognizer(fake(false).native).start("en-US", {
      partial: vi.fn(),
      final: vi.fn(),
      error: err,
    });
    expect(err).toHaveBeenCalledTimes(2);
    expect(err).toHaveBeenCalledWith("unavailable");
  });

  it("starts with the language ('' for auto), forwards results and errors, and stops", async () => {
    const { native, handlers } = fake();
    const on = { partial: vi.fn(), final: vi.fn(), error: vi.fn() };
    const r = createSpeechRecognizer(native);
    await r.start("ar-EG", on);
    expect(native.speechStart).toHaveBeenCalledWith("ar-EG");
    handlers["onSpeechPartial"]?.({ text: "مر" });
    handlers["onSpeechFinal"]?.({ text: "مرحبا" });
    handlers["onSpeechError"]?.({ kind: "no-language-pack" });
    handlers["onSpeechError"]?.({ kind: "weird" });
    expect(on.partial).toHaveBeenCalledWith("مر");
    expect(on.final).toHaveBeenCalledWith("مرحبا");
    expect(on.error.mock.calls).toEqual([["no-language-pack"], ["failed"]]);
    r.stop();
    expect(native.speechStop).toHaveBeenCalled();
    expect(Object.keys(handlers)).toEqual([]);
    await r.start("auto", on);
    expect(native.speechStart).toHaveBeenLastCalledWith("");
  });
});
