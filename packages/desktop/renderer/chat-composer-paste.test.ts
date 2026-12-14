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
    sendFiles: vi.fn(async () => true),
    ...over,
  };
  const composer = createComposer(opts);
  document.body.append(composer.el);
  return { composer, opts };
}

function paste(input: HTMLElement, files: File[], text = "", html = ""): Event {
  const e = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "clipboardData", {
    value: {
      files,
      getData: (t: string) => (t === "text/plain" ? text : t === "text/html" ? html : ""),
    },
  });
  input.dispatchEvent(e);
  return e;
}

const png = () => new File([new Uint8Array([1])], "image.png", { type: "image/png" });
const key = (input: HTMLElement, k: string) =>
  input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

describe("pasting into the composer", () => {
  it("shows a pasted file as a chip and sends nothing yet", () => {
    const { composer, opts } = make();
    const e = paste(composer.input, [png()]);
    expect(e.defaultPrevented).toBe(true);
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(1);
    expect(opts.sendFiles).not.toHaveBeenCalled();
  });

  it("sends the chips with the text on Enter, to the composer's target (thread too)", async () => {
    const send = vi.fn(async () => true);
    const { composer, opts } = make({ send, clipTarget: () => ({ conv: "c1", thread: "m1" }) });
    const file = png();
    paste(composer.input, [file]);
    composer.input.value = "look";
    key(composer.input, "Enter");
    await tick();
    expect(opts.sendFiles).toHaveBeenCalledWith(
      [file],
      { conv: "c1", thread: "m1" },
      expect.any(Function),
    );
    expect(send).toHaveBeenCalledWith("look");
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(0);
  });

  it("sends the files alone when the text is empty", async () => {
    const send = vi.fn(async () => true);
    const { composer, opts } = make({ send });
    paste(composer.input, [png()]);
    key(composer.input, "Enter");
    await tick();
    expect(opts.sendFiles).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the chips and the text when the files fail", async () => {
    const send = vi.fn(async () => true);
    const { composer } = make({ send, sendFiles: vi.fn(async () => false) });
    paste(composer.input, [png()]);
    composer.input.value = "hi";
    key(composer.input, "Enter");
    await tick();
    expect(send).not.toHaveBeenCalled();
    expect(composer.input.value).toBe("hi");
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(1);
  });

  it("removes one chip with its x, and clears all with Esc", () => {
    const { composer } = make();
    composer.addFiles([png(), new File(["x"], "a.txt")]);
    const chips = () => composer.el.querySelectorAll(".chat-pending-chip");
    expect(chips()).toHaveLength(2);
    chips()[0]?.querySelector("button")?.click();
    expect(chips()).toHaveLength(1);
    key(composer.input, "Escape");
    expect(chips()).toHaveLength(0);
  });

  it("pastes text when the clipboard has text and only an image rendering of it", () => {
    const { composer } = make();
    const e = paste(composer.input, [png()], "a\tb");
    expect(e.defaultPrevented).toBe(false);
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(0);
  });

  it("attaches a browser's copied image: html is only an <img>, text empty or that URL", () => {
    for (const [text, html] of [
      ["", '<meta charset="utf-8"><img src="https://x.test/a.png">'],
      ["https://x.test/a.png", '<img src="https://x.test/a.png">'],
    ] as const) {
      const { composer } = make();
      const e = paste(composer.input, [png()], text, html);
      expect(e.defaultPrevented).toBe(true);
      expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(1);
    }
  });

  it("compares the image URL after decoding entities (&amp; in the html)", () => {
    const { composer } = make();
    const e = paste(
      composer.input,
      [png()],
      "https://x.test/a.png?a=1&b=2",
      '<img src="https://x.test/a.png?a=1&amp;b=2">',
    );
    expect(e.defaultPrevented).toBe(true);
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(1);
  });

  it("pastes a spreadsheet's html text instead of its picture", () => {
    const { composer } = make();
    const e = paste(composer.input, [png()], "", "<table><tr><td>a</td></tr></table>");
    expect(e.defaultPrevented).toBe(false);
  });

  it("never sends pending files to another conversation or thread", async () => {
    let target: { conv: string; thread?: string } = { conv: "c1" };
    const send = vi.fn(async () => true);
    const { composer, opts } = make({ send, clipTarget: () => target });
    paste(composer.input, [png()]);
    target = { conv: "c2" };
    composer.input.value = "hi";
    key(composer.input, "Enter");
    await tick();
    expect(opts.sendFiles).not.toHaveBeenCalled();
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(0);
    expect(opts.fail).toHaveBeenCalledWith("1 file was for another chat and wasn't sent.");
    // And clearPending() empties them on a switch.
    paste(composer.input, [png()]);
    composer.clearPending();
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(0);
  });

  it("still attaches copied files (not images) even when the clipboard has text", () => {
    const { composer } = make();
    const e = paste(composer.input, [new File(["x"], "report.pdf")], "report.pdf");
    expect(e.defaultPrevented).toBe(true);
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(1);
  });

  it("leaves a plain text paste to the textarea", () => {
    const { composer } = make();
    expect(paste(composer.input, [], "hello").defaultPrevented).toBe(false);
  });

  it("refuses empty and oversize files with a message", () => {
    const { composer, opts } = make();
    composer.addFiles([new File([], "empty.txt")]);
    const big = new File(["x"], "big.bin");
    Object.defineProperty(big, "size", { value: 26 * 1024 * 1024 });
    composer.addFiles([big]);
    expect(opts.fail).toHaveBeenCalledTimes(2);
    expect(composer.el.querySelectorAll(".chat-pending-chip")).toHaveLength(0);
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
