import { describe, expect, it } from "vitest";
import { type HostedKeyInput, hostedKeyToForward } from "./hosted-keys.js";

const key = (over: Partial<HostedKeyInput>): HostedKeyInput => ({
  type: "keyDown",
  key: "a",
  meta: false,
  control: false,
  shift: false,
  alt: false,
  ...over,
});
const editor = { kind: "editor", visible: true };
const hidden = { kind: "editor", visible: false };

describe("hostedKeyToForward", () => {
  it("forwards Cmd+Shift+A on macOS and Ctrl+Shift+A elsewhere, from a visible Editor", () => {
    expect(
      hostedKeyToForward(key({ key: "A", meta: true, shift: true }), editor, "darwin"),
    ).toMatchObject({
      key: "A",
      meta: true,
      shift: true,
    });
    expect(
      hostedKeyToForward(key({ key: "A", control: true, shift: true }), editor, "linux"),
    ).toBeDefined();
    expect(
      hostedKeyToForward(key({ key: "A", control: true, shift: true }), editor, "darwin"),
    ).toBeUndefined();
    expect(
      hostedKeyToForward(key({ key: "A", meta: true, shift: true }), editor, "win32"),
    ).toBeUndefined();
  });

  it("leaves a web page its own shortcuts, and ignores key-up", () => {
    const web = { kind: "web", visible: true };
    expect(hostedKeyToForward(key({ meta: true, shift: true }), web, "darwin")).toBeUndefined();
    expect(
      hostedKeyToForward(key({ type: "keyUp", meta: true, shift: true }), editor, "darwin"),
    ).toBeUndefined();
  });

  it("forwards accept and decline only while the view is hidden (a ringing call holds it)", () => {
    expect(hostedKeyToForward(key({ key: "Enter", meta: true }), hidden, "darwin")).toBeDefined();
    expect(hostedKeyToForward(key({ key: "Enter", control: true }), hidden, "linux")).toBeDefined();
    expect(hostedKeyToForward(key({ key: "Escape" }), hidden, "darwin")).toBeDefined();
    expect(hostedKeyToForward(key({ key: "Enter", meta: true }), editor, "darwin")).toBeUndefined();
    expect(hostedKeyToForward(key({ key: "Escape" }), editor, "darwin")).toBeUndefined();
    expect(hostedKeyToForward(key({ key: "Enter" }), hidden, "darwin")).toBeUndefined();
  });
});
