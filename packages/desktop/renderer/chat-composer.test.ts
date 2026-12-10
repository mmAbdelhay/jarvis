// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { type ComposerOpts, createComposer } from "./chat-composer.js";

const opts = (over: Partial<ComposerOpts> = {}): ComposerOpts => ({
  api: {
    chatGifStatus: vi.fn(async () => ({ configured: false })),
    chatGifSearch: vi.fn(async () => ({ ok: false, reason: "no-key" })),
    chatGifMedia: vi.fn(async () => undefined),
    chatArmClip: vi.fn(async () => false),
  } as unknown as ComposerOpts["api"],
  placeholder: () => "",
  mentions: () => [],
  commands: () => [],
  laterOnline: () => undefined,
  send: vi.fn(async () => true),
  schedule: vi.fn(async () => true),
  runCommand: vi.fn(),
  attach: vi.fn(),
  clipTarget: () => undefined,
  clip: vi.fn(),
  typing: vi.fn(),
  openSettings: vi.fn(),
  fail: vi.fn(),
  ...over,
});

describe("composer dispose", () => {
  it("removes its document listener", () => {
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const c = createComposer(opts());
    const added = add.mock.calls.find(([t]) => t === "mousedown");
    expect(added).toBeDefined();
    c.dispose();
    expect(remove).toHaveBeenCalledWith("mousedown", added?.[1]);
    add.mockRestore();
    remove.mockRestore();
  });
});

describe("composer edit mode", () => {
  it("saves on Enter, cancels on Esc, never sends typing frames", async () => {
    const send = vi.fn(async () => true);
    const onCancel = vi.fn();
    const typing = vi.fn();
    const c = createComposer(opts({ mode: "edit", send, onCancel, typing }));
    document.body.append(c.el);
    c.setDraft("hello");
    c.input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(typing).not.toHaveBeenCalled();
    // A "/" is text here, not a command.
    c.setDraft("/call");
    c.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    expect(send).toHaveBeenCalledWith("/call");
    c.input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(onCancel).toHaveBeenCalledOnce();
    c.dispose();
  });
});
