import { describe, expect, it } from "vitest";
import {
  encodeNativeMessage,
  MAX_SELECTION_CHARS,
  parseFrameMessage,
  parsePageMessage,
} from "./terminal-protocol";

describe("parsePageMessage", () => {
  it("parses a valid ready message to exactly its fields", () => {
    expect(parsePageMessage(JSON.stringify({ t: "ready", cols: 80, rows: 24 }))).toEqual({
      t: "ready",
      cols: 80,
      rows: 24,
    });
  });

  it("parses a valid resize message to exactly its fields", () => {
    expect(parsePageMessage(JSON.stringify({ t: "resize", cols: 120, rows: 40 }))).toEqual({
      t: "resize",
      cols: 120,
      rows: 40,
    });
  });

  it("parses a valid modes message to exactly its fields", () => {
    expect(parsePageMessage(JSON.stringify({ t: "modes", applicationCursor: true }))).toEqual({
      t: "modes",
      applicationCursor: true,
    });
  });

  it("rejects cols: 0", () => {
    expect(parsePageMessage(JSON.stringify({ t: "ready", cols: 0, rows: 24 }))).toBeUndefined();
  });

  it("rejects cols: 1001", () => {
    expect(parsePageMessage(JSON.stringify({ t: "ready", cols: 1001, rows: 24 }))).toBeUndefined();
  });

  it('rejects cols: "80" (string, not a number)', () => {
    expect(parsePageMessage(JSON.stringify({ t: "ready", cols: "80", rows: 24 }))).toBeUndefined();
  });

  it("rebuilds an extra-field object without the extras", () => {
    expect(
      parsePageMessage(JSON.stringify({ t: "ready", cols: 80, rows: 24, evil: "<script>" })),
    ).toEqual({ t: "ready", cols: 80, rows: 24 });
  });

  it("parses a valid wheel message to exactly its fields", () => {
    expect(parsePageMessage(JSON.stringify({ t: "wheel", direction: "up" }))).toEqual({
      t: "wheel",
      direction: "up",
    });
    expect(parsePageMessage(JSON.stringify({ t: "wheel", direction: "down" }))).toEqual({
      t: "wheel",
      direction: "down",
    });
  });

  it('rejects a wheel message with a direction other than "up"/"down"', () => {
    expect(parsePageMessage(JSON.stringify({ t: "wheel", direction: "sideways" }))).toBeUndefined();
    expect(parsePageMessage(JSON.stringify({ t: "wheel" }))).toBeUndefined();
  });

  it('rejects an unknown message type ({t: "input", data: "x"})', () => {
    expect(parsePageMessage(JSON.stringify({ t: "input", data: "x" }))).toBeUndefined();
  });

  it("rejects non-string input", () => {
    expect(parsePageMessage({ t: "ready", cols: 80, rows: 24 })).toBeUndefined();
    expect(parsePageMessage(42)).toBeUndefined();
    expect(parsePageMessage(undefined)).toBeUndefined();
  });

  it("rejects strings over 256 chars", () => {
    const padding = "x".repeat(300);
    const text = JSON.stringify({ t: "ready", cols: 80, rows: 24, padding });
    expect(text.length).toBeGreaterThan(256);
    expect(parsePageMessage(text)).toBeUndefined();
  });

  it("rejects malformed JSON", () => {
    expect(parsePageMessage("{not json")).toBeUndefined();
  });

  it("rejects a JSON array", () => {
    expect(parsePageMessage("[1,2,3]")).toBeUndefined();
  });
});

describe("encodeNativeMessage", () => {
  it("round-trips a write message through JSON.parse", () => {
    const encoded = encodeNativeMessage({ t: "write", data: "hello\r\n" });
    expect(JSON.parse(encoded)).toEqual({ t: "write", data: "hello\r\n" });
  });

  it("round-trips a reset message through JSON.parse", () => {
    const encoded = encodeNativeMessage({ t: "reset" });
    expect(JSON.parse(encoded)).toEqual({ t: "reset" });
  });

  it("round-trips a fit message through JSON.parse", () => {
    const encoded = encodeNativeMessage({ t: "fit" });
    expect(JSON.parse(encoded)).toEqual({ t: "fit" });
  });

  // Bug 8: tells the page the pty's real size, so it resizes to match
  // instead of fitting to the WebView's own dimensions.
  it("round-trips a size message through JSON.parse", () => {
    const encoded = encodeNativeMessage({ t: "size", cols: 80, rows: 24 });
    expect(JSON.parse(encoded)).toEqual({ t: "size", cols: 80, rows: 24 });
  });

  it("round-trips a free message through JSON.parse", () => {
    expect(JSON.parse(encodeNativeMessage({ t: "free" }))).toEqual({ t: "free" });
  });
});

describe("parseFrameMessage (web iframe, Task 13)", () => {
  const frameWindow = { name: "terminal-frame" };
  const ready = JSON.stringify({ t: "ready", cols: 80, rows: 24 });

  it("parses a message whose source is the terminal iframe's own window", () => {
    expect(parseFrameMessage({ source: frameWindow, data: ready }, frameWindow)).toEqual({
      t: "ready",
      cols: 80,
      rows: 24,
    });
  });

  it("drops a well-formed message from any other source", () => {
    expect(
      parseFrameMessage({ source: { name: "other" }, data: ready }, frameWindow),
    ).toBeUndefined();
    expect(parseFrameMessage({ source: null, data: ready }, frameWindow)).toBeUndefined();
  });

  it("drops everything while the iframe has no window yet (null/undefined never match)", () => {
    expect(parseFrameMessage({ source: null, data: ready }, null)).toBeUndefined();
    expect(parseFrameMessage({ source: undefined, data: ready }, undefined)).toBeUndefined();
  });

  it("still runs the field-by-field parse on a message from the iframe", () => {
    expect(
      parseFrameMessage({ source: frameWindow, data: JSON.stringify({ t: "evil" }) }, frameWindow),
    ).toBeUndefined();
    expect(
      parseFrameMessage({ source: frameWindow, data: { t: "ready" } }, frameWindow),
    ).toBeUndefined();
  });
});

describe("parsePageMessage: selection (wide layout, fix round 1)", () => {
  it("accepts a selection's text, including a long one up to the limit", () => {
    expect(parsePageMessage(JSON.stringify({ t: "selection", text: "ls -la" }))).toEqual({
      t: "selection",
      text: "ls -la",
    });
    expect(parsePageMessage(JSON.stringify({ t: "selection", text: "" }))).toEqual({
      t: "selection",
      text: "",
    });
    const long = "z".repeat(MAX_SELECTION_CHARS);
    expect(parsePageMessage(JSON.stringify({ t: "selection", text: long }))).toEqual({
      t: "selection",
      text: long,
    });
  });

  it("rejects a selection over the limit, or without string text", () => {
    const over = "z".repeat(MAX_SELECTION_CHARS + 1);
    expect(parsePageMessage(JSON.stringify({ t: "selection", text: over }))).toBeUndefined();
    expect(parsePageMessage(JSON.stringify({ t: "selection", text: 5 }))).toBeUndefined();
    expect(parsePageMessage(JSON.stringify({ t: "selection" }))).toBeUndefined();
  });

  it("keeps every other message type under 256 chars", () => {
    const text = JSON.stringify({ t: "wheel", direction: "up", pad: "x".repeat(300) });
    expect(parsePageMessage(text)).toBeUndefined();
  });

  it("encodes clearSelection for the page", () => {
    expect(encodeNativeMessage({ t: "clearSelection" })).toBe('{"t":"clearSelection"}');
  });
});

describe("parsePageMessage: links and the view's hints", () => {
  it("takes only web links, long ones included", () => {
    const url = `https://claude.ai/oauth?x=${"a".repeat(600)}`;
    expect(parsePageMessage(JSON.stringify({ t: "link", url, long: true }))).toEqual({
      t: "link",
      url,
      long: true,
    });
    for (const bad of ["file:///x", "intent://x", "https://a b", 4]) {
      expect(parsePageMessage(JSON.stringify({ t: "link", url: bad }))).toBeUndefined();
    }
  });

  it("takes a known hint and drops an unknown one", () => {
    const view = { t: "view", back: false, commands: true };
    expect(parsePageMessage(JSON.stringify({ ...view, hint: "code", failed: true }))).toEqual({
      ...view,
      hint: "code",
      failed: true,
    });
    expect(parsePageMessage(JSON.stringify({ ...view, hint: "secret text" }))).toEqual(view);
  });
});
