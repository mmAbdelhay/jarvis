import { afterEach, describe, expect, it, vi } from "vitest";
import { type ExtChannel, createCallExtrasStore, FLOAT_MS, SELF_KEY } from "./call-extras-store";

class FakeChannel implements ExtChannel {
  open = true;
  sent: string[] = [];
  msg: ((d: unknown) => void) | undefined;
  opened: (() => void) | undefined;
  send(t: string): void {
    this.sent.push(t);
  }
  onMessage(fn: (d: unknown) => void): void {
    this.msg = fn;
  }
  onOpen(fn: () => void): void {
    this.opened = fn;
  }
  close(): void {
    this.open = false;
  }
}

function setup() {
  let t = 0;
  const onHandRaised = vi.fn();
  const onCaption = vi.fn();
  const store = createCallExtrasStore({ now: () => t, rng: () => 0.5, onHandRaised, onCaption });
  const ch = new FakeChannel();
  store.attach("alice", ch);
  return { store, ch, onHandRaised, onCaption, at: (ms: number) => (t = ms) };
}

afterEach(() => vi.useRealTimers());

describe("reactions", () => {
  it("floats a received reaction and removes it after 3 s", () => {
    vi.useFakeTimers();
    const { store, ch } = setup();
    ch.msg?.('{"t":"react","e":"👍"}');
    expect(store.get().floats).toMatchObject([{ key: "alice", emoji: "👍" }]);
    vi.advanceTimersByTime(FLOAT_MS + 1);
    expect(store.get().floats).toEqual([]);
  });

  it("sends mine, floats it, and stops after 5 in 3 s", () => {
    vi.useFakeTimers();
    const { store, ch, at } = setup();
    for (let i = 0; i < 7; i++) store.react("🎉");
    expect(ch.sent).toHaveLength(5);
    expect(JSON.parse(ch.sent[0] as string)).toEqual({ t: "react", e: "🎉" });
    expect(store.get().floats.filter((f) => f.key === SELF_KEY)).toHaveLength(5);
    at(3_000);
    expect(store.react("🎉")).toBe(true);
  });

  it("drops a flood from a peer and anything that is not a reaction", () => {
    vi.useFakeTimers();
    const { store, ch } = setup();
    for (let i = 0; i < 20; i++) ch.msg?.('{"t":"react","e":"😮"}');
    ch.msg?.('{"t":"react","e":"💣"}');
    ch.msg?.("nope");
    ch.msg?.(new ArrayBuffer(3));
    expect(store.get().floats).toHaveLength(5);
  });

  it("refuses an emoji outside the picker", () => {
    const { store, ch } = setup();
    expect(store.react("💣")).toBe(false);
    expect(ch.sent).toEqual([]);
  });
});

describe("raise hand", () => {
  it("notes, signals once and lowers on the peer's message", () => {
    vi.useFakeTimers();
    const { store, ch, onHandRaised } = setup();
    ch.msg?.('{"t":"hand","up":true}');
    ch.msg?.('{"t":"hand","up":true}');
    expect(onHandRaised).toHaveBeenCalledTimes(1);
    expect(store.get().hands).toEqual(["alice"]);
    expect(store.get().note).toEqual({ login: "alice" });
    vi.advanceTimersByTime(5_001);
    expect(store.get().note).toBeUndefined();
    ch.msg?.('{"t":"hand","up":false}');
    expect(store.get().hands).toEqual([]);
  });

  it("toggles mine, tells peers, auto-lowers after 1.5 s of speech", () => {
    const { store, ch, at } = setup();
    store.toggleHand();
    expect(JSON.parse(ch.sent.at(-1) as string)).toEqual({ t: "hand", up: true });
    at(10);
    store.speech(true);
    at(1_000);
    store.speech(true);
    expect(store.get().hands).toEqual([SELF_KEY]);
    at(1_600);
    store.speech(true);
    expect(store.get().hands).toEqual([]);
    expect(JSON.parse(ch.sent.at(-1) as string)).toEqual({ t: "hand", up: false });
  });

  it("tells a late channel when it opens, and drops a peer's hand on detach", () => {
    const { store, ch } = setup();
    store.toggleHand();
    const late = new FakeChannel();
    late.open = false;
    store.attach("bob", late);
    expect(late.sent).toEqual([]);
    late.open = true;
    late.opened?.();
    expect(JSON.parse(late.sent[0] as string)).toEqual({ t: "hand", up: true });
    ch.msg?.('{"t":"hand","up":true}');
    store.detach("alice");
    expect(store.get().hands).toEqual([SELF_KEY]);
  });
});

describe("captions", () => {
  it("shows a peer's segment, hands it to the screen and expires it", () => {
    vi.useFakeTimers();
    let t = 0;
    const onCaption = vi.fn();
    const store = createCallExtrasStore({ now: () => t, onCaption });
    const ch = new FakeChannel();
    store.attach("alice", ch);
    ch.msg?.('{"t":"cap","id":1,"final":true,"text":"hello there","lang":"en"}');
    expect(store.get().captions).toMatchObject([
      { login: "alice", text: "hello there", final: true },
    ]);
    expect(onCaption).toHaveBeenCalled();
    t = 7_000;
    vi.advanceTimersByTime(6_200);
    expect(store.get().captions).toEqual([]);
  });

  it("sends my own segment to every open channel and rejects a bad one", () => {
    const { store, ch } = setup();
    store.sendCaption({ t: "cap", id: 1, final: false, text: "hi", lang: "ar" });
    expect(JSON.parse(ch.sent[0] as string)).toMatchObject({ t: "cap", text: "hi" });
    expect(store.get().captions[0]?.login).toBe(SELF_KEY);
    store.sendCaption({ t: "cap", id: 2, final: true, text: "   ", lang: "ar" });
    expect(ch.sent).toHaveLength(1);
  });

  it("ignores a caption whose channel was replaced", () => {
    const { store, ch } = setup();
    store.attach("alice", new FakeChannel());
    ch.msg?.('{"t":"cap","id":1,"final":true,"text":"x","lang":"en"}');
    expect(store.get().captions).toEqual([]);
  });
});
