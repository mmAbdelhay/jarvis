import { afterEach, describe, expect, it } from "vitest";
import { setMessageSoundOn, soundFor } from "./chime";

afterEach(() => setMessageSoundOn(true));

describe("soundFor", () => {
  it("silences chat messages only, when the switch is off", () => {
    setMessageSoundOn(false);
    expect(soundFor({ kind: "chat", conv: "c" })).toBe(false);
    for (const kind of ["inbox", "call", "home"]) expect(soundFor({ kind })).toBe(true);
    expect(soundFor(undefined)).toBe(true);
    setMessageSoundOn(true);
    expect(soundFor({ kind: "chat" })).toBe(true);
  });
});
