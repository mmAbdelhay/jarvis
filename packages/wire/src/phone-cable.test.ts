import { describe, expect, it } from "vitest";
import { cableFrame, parseLaptopSays, parsePhoneSays } from "./phone-cable.js";

const part = {
  name: "base",
  version: "0.6.0-beta.2",
  sha256: "a".repeat(64),
  bytes: 10,
  unpackedBytes: 20,
};
const hello = {
  t: "hello",
  protocol: 1,
  id: "x",
  model: "Phone 1",
  android: "14",
  app: "0.6.0",
  freeBytes: 5,
  linux: { version: null, packs: [] },
};

describe("what the laptop says", () => {
  it("reads its messages and drops fields it does not know", () => {
    expect(parseLaptopSays({ t: "offer", parts: [{ ...part, path: "/etc" }] })).toEqual({
      t: "offer",
      parts: [part],
    });
    expect(parseLaptopSays({ t: "file", sha256: part.sha256, at: 0 })).toBeDefined();
    expect(parseLaptopSays({ t: "cancel" })).toEqual({ t: "cancel" });
  });

  it.each([
    [[]],
    [[part, part]],
    [[{ ...part, name: "other" }]],
    [[{ ...part, sha256: "../x" }]],
    [[{ ...part, bytes: -1 }]],
    [[{ ...part, version: "a b" }]],
  ])("refuses the whole offer for one bad part", (parts) => {
    expect(parseLaptopSays({ t: "offer", parts })).toBeUndefined();
  });
});

describe("what the phone says", () => {
  it("reads a phone with and without Linux", () => {
    expect(parsePhoneSays(hello)).toEqual(hello);
    expect(parsePhoneSays({ ...hello, linux: null })).toEqual({ ...hello, linux: null });
    expect(
      parsePhoneSays({ ...hello, linux: { version: "1", packs: ["php", "later"] } }),
    ).toMatchObject({ linux: { packs: ["php"] } });
  });

  it.each([
    { ...hello, model: "two\nlines" },
    { ...hello, freeBytes: "5" },
    { t: "want", sha256: part.sha256, at: 1.5 },
    { t: "progress", part: "base", phase: "other", done: 0, total: 1 },
    { t: "failed", reason: "x".repeat(301) },
    { t: "else" },
    null,
  ])("refuses %j", (message) => {
    expect(parsePhoneSays(message)).toBeUndefined();
  });
});

it("writes a frame header", () => {
  expect([...cableFrame("D", 258)]).toEqual([68, 0, 0, 1, 2]);
});
