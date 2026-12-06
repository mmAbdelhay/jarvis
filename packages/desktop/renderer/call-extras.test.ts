// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { createCallExtras, SELF_KEY } from "./call-extras.js";

class FakeChannel {
  readyState: RTCDataChannelState = "open";
  sent: string[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  send(t: string): void {
    this.sent.push(t);
  }
  close(): void {
    this.readyState = "closed";
  }
  deliver(data: unknown): void {
    this.onmessage?.({ data });
  }
}

function setup(over: { reduced?: boolean } = {}) {
  let t = 0;
  const render = vi.fn();
  const cue = vi.fn();
  const x = createCallExtras({
    strings: MESSAGES.callExtrasUi("en"),
    render,
    audio: { cue, loop: vi.fn(), watch: vi.fn() } as never,
    reducedMotion: () => over.reduced === true,
    rng: () => 0.5,
    now: () => t,
  });
  const ch = new FakeChannel();
  x.attach("alice", ch as unknown as RTCDataChannel);
  return { x, ch, render, cue, at: (ms: number) => (t = ms) };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("reactions", () => {
  it("floats a received reaction over the sender's tile", () => {
    const { x, ch } = setup();
    const tile = document.createElement("div");
    x.decorate(tile, "alice", "@alice");
    ch.deliver('{"t":"react","e":"👍"}');
    expect(tile.querySelector(".call-float")?.textContent).toBe("👍");
    expect(tile.querySelector(".call-float--still")).toBeNull();
  });

  it("uses a still fade under reduced motion", () => {
    const { x, ch } = setup({ reduced: true });
    const tile = document.createElement("div");
    x.decorate(tile, "alice", "@alice");
    ch.deliver('{"t":"react","e":"❤️"}');
    expect(tile.querySelector(".call-float--still")).not.toBeNull();
  });

  it("sends mine, floats it, and stops after 5 in 3 s", () => {
    const { x, ch, at } = setup();
    const tile = document.createElement("div");
    x.decorate(tile, SELF_KEY, "You");
    for (let i = 0; i < 7; i++) x.react("🎉");
    expect(ch.sent).toHaveLength(5);
    expect(JSON.parse(ch.sent[0] as string)).toEqual({ t: "react", e: "🎉" });
    expect(tile.querySelectorAll(".call-float")).toHaveLength(5);
    at(3_000);
    expect(x.react("🎉")).toBe(true);
  });

  it("drops a flood from a peer and anything that is not a reaction", () => {
    const { x, ch } = setup();
    const tile = document.createElement("div");
    x.decorate(tile, "alice", "@alice");
    for (let i = 0; i < 20; i++) ch.deliver('{"t":"react","e":"😮"}');
    ch.deliver('{"t":"react","e":"💣"}');
    ch.deliver("not json");
    ch.deliver(new ArrayBuffer(4));
    expect(tile.querySelectorAll(".call-float")).toHaveLength(5);
  });

  it("refuses an emoji outside the picker", () => {
    const { x, ch } = setup();
    expect(x.react("💣")).toBe(false);
    expect(ch.sent).toEqual([]);
  });
});

describe("raise hand", () => {
  it("shows a badge and a note and chimes once for a peer's hand", () => {
    const { x, ch, cue, render } = setup();
    ch.deliver('{"t":"hand","up":true}');
    ch.deliver('{"t":"hand","up":true}');
    expect(cue).toHaveBeenCalledTimes(1);
    expect(cue).toHaveBeenCalledWith("chime");
    expect(render).toHaveBeenCalled();
    const tile = document.createElement("div");
    x.decorate(tile, "alice", "@alice");
    expect(tile.querySelector(".call-hand-badge")).not.toBeNull();
    expect(x.note()?.textContent).toContain("@alice raised their hand");
    ch.deliver('{"t":"hand","up":false}');
    const again = document.createElement("div");
    x.decorate(again, "alice", "@alice");
    expect(again.querySelector(".call-hand-badge")).toBeNull();
  });

  it("toggles mine, tells the peers, and lowers by itself after 1.5 s of speech", () => {
    const { x, ch, at } = setup();
    x.toggleHand();
    expect(JSON.parse(ch.sent.at(-1) as string)).toEqual({ t: "hand", up: true });
    expect(x.handUp(SELF_KEY)).toBe(true);
    at(10);
    x.speech(SELF_KEY, true);
    at(1_000);
    x.speech(SELF_KEY, true);
    expect(x.handUp(SELF_KEY)).toBe(true);
    at(1_600);
    x.speech(SELF_KEY, true);
    expect(x.handUp(SELF_KEY)).toBe(false);
    expect(JSON.parse(ch.sent.at(-1) as string)).toEqual({ t: "hand", up: false });
  });

  it("clicking the toggle again lowers it", () => {
    const { x, ch } = setup();
    x.toggleHand();
    x.toggleHand();
    expect(JSON.parse(ch.sent.at(-1) as string)).toEqual({ t: "hand", up: false });
  });

  it("tells a late joiner's channel when it opens", () => {
    const { x } = setup();
    x.toggleHand();
    const late = new FakeChannel();
    late.readyState = "connecting";
    x.attach("bob", late as unknown as RTCDataChannel);
    expect(late.sent).toEqual([]);
    late.readyState = "open";
    late.onopen?.();
    expect(JSON.parse(late.sent[0] as string)).toEqual({ t: "hand", up: true });
  });

  it("drops a peer's hand when they leave", () => {
    const { x, ch } = setup();
    ch.deliver('{"t":"hand","up":true}');
    x.detach("alice");
    expect(x.handUp("alice")).toBe(false);
  });
});

describe("toolbar", () => {
  it("opens the picker with six keyboard-reachable emoji and sends on keys 1-6", () => {
    const { x, ch, render } = setup();
    const [wrap] = x.toolbar();
    document.body.append(wrap as HTMLElement);
    (wrap?.querySelector("button") as HTMLButtonElement).click();
    expect(render).toHaveBeenCalled();
    expect(x.pickerOpen()).toBe(true);
    const [opened] = x.toolbar();
    const pop = opened?.querySelector(".call-emoji") as HTMLElement;
    expect(pop.querySelectorAll("button")).toHaveLength(6);
    expect(pop.querySelector("button")?.getAttribute("aria-label")).toBe("React with 👍");
    pop.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
    expect(JSON.parse(ch.sent.at(-1) as string)).toEqual({ t: "react", e: "😂" });
    pop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(x.pickerOpen()).toBe(false);
  });

  it("names the hand button by its state", () => {
    const { x } = setup();
    expect(x.toolbar()[1]?.getAttribute("aria-label")).toBe("Raise hand");
    x.toggleHand();
    const hand = x.toolbar()[1];
    expect(hand?.getAttribute("aria-label")).toBe("Lower hand");
    expect(hand?.getAttribute("aria-pressed")).toBe("true");
  });
});
