// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createComposer, type ComposerOpts } from "./chat-composer.js";

function make(over: Partial<ComposerOpts> = {}) {
  const opts: ComposerOpts = {
    api: {} as ComposerOpts["api"],
    placeholder: () => "",
    mentions: () => [],
    commands: () => [],
    laterOnline: () => undefined,
    send: async () => true,
    schedule: async () => true,
    runCommand: () => undefined,
    attach: () => undefined,
    clipTarget: () => ({ conv: "c1" }),
    clip: () => undefined,
    typing: () => undefined,
    openSettings: () => undefined,
    fail: vi.fn(),
    pasteFiles: vi.fn(),
    ...over,
  };
  const composer = createComposer(opts);
  document.body.append(composer.el);
  return { composer, opts };
}

function paste(input: HTMLElement, files: File[]): Event {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", { value: { files } });
  input.dispatchEvent(e);
  return e;
}

describe("pasting into the composer", () => {
  it("sends pasted files to the composer's target and keeps the text out", () => {
    const { composer, opts } = make({ clipTarget: () => ({ conv: "c1", thread: "m1" }) });
    const file = new File([new Uint8Array([1])], "image.png", { type: "image/png" });
    const e = paste(composer.input, [file]);
    expect(e.defaultPrevented).toBe(true);
    expect(opts.pasteFiles).toHaveBeenCalledWith([file], { conv: "c1", thread: "m1" });
  });

  it("leaves a plain text paste to the textarea", () => {
    const { composer, opts } = make();
    const e = paste(composer.input, []);
    expect(e.defaultPrevented).toBe(false);
    expect(opts.pasteFiles).not.toHaveBeenCalled();
  });

  it("says so when there is nowhere to send to", () => {
    const { composer, opts } = make({ clipTarget: () => undefined });
    const e = paste(composer.input, [new File(["x"], "a.txt")]);
    expect(e.defaultPrevented).toBe(true);
    expect(opts.fail).toHaveBeenCalledTimes(1);
    expect(opts.pasteFiles).not.toHaveBeenCalled();
  });
});

describe("pastedName", () => {
  it("dates a clipboard screenshot and keeps a real file name", async () => {
    const { pastedName } = await import("./people-thread.js");
    const at = new Date(2026, 11, 10, 9, 5, 7);
    expect(pastedName(new File([], "image.png", { type: "image/png" }), at)).toBe(
      "pasted-20261210-090507.png",
    );
    expect(pastedName(new File([], "", { type: "image/jpeg" }), at)).toBe(
      "pasted-20261210-090507.jpeg",
    );
    expect(pastedName(new File([], "report.pdf"), at)).toBe("report.pdf");
  });
});
