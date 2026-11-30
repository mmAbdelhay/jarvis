// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallKind } from "@jarvis/core";
import type { CallEvent, CallView } from "../src/core/collab-calls.js";
import { createCallWindow, VIDEO_HD, VIDEO_LOW, type CallWindowDeps } from "./call-window.js";

const CALL = "c".repeat(22);
const SESS = "s".repeat(22);
const OWNER = "o".repeat(22);
const ICE = [{ urls: "stun:stun.example:3478" }];

class FakeTrack {
  enabled = true;
  stopped = false;
  readonly applyConstraints = vi.fn(async (_c: unknown) => {});
  private readonly ended: (() => void)[] = [];
  constructor(readonly kind: "audio" | "video") {}
  stop(): void {
    this.stopped = true;
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "ended") this.ended.push(fn);
  }
  /** The browser's own "Stop sharing" bar. */
  end(): void {
    this.stopped = true;
    for (const fn of this.ended) fn();
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  addTrack(t: FakeTrack) {
    this.tracks.push(t);
  }
  removeTrack(t: FakeTrack) {
    this.tracks.splice(this.tracks.indexOf(t), 1);
  }
}

type FakeSender = {
  track: FakeTrack | null;
  replaceTrack: ReturnType<typeof vi.fn>;
  setStreams: ReturnType<typeof vi.fn>;
};
type FakeTransceiver = {
  direction: string;
  sender: FakeSender;
  receiver: { track: { kind: string } };
};

class FakePeer {
  readonly transceivers: FakeTransceiver[] = [];
  remoteDescription: { type: string; sdp: string } | null = null;
  localDescription: { type: string; sdp: string } | null = null;
  connectionState = "new";
  closed = false;
  onicecandidate: ((ev: { candidate: unknown }) => void) | null = null;
  ontrack: ((ev: { track: FakeTrack; streams: FakeStream[] }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  readonly addIceCandidate = vi.fn(async (_c: unknown) => {});
  constructor(readonly config: { iceServers?: unknown }) {}
  private transceiver(kind: string, track: FakeTrack | null): FakeTransceiver {
    const sender: FakeSender = {
      track,
      replaceTrack: vi.fn(async (t: FakeTrack | null) => {
        sender.track = t;
      }),
      setStreams: vi.fn(),
    };
    const tr = { direction: "recvonly", sender, receiver: { track: { kind } } };
    this.transceivers.push(tr);
    return tr;
  }
  addTransceiver(trackOrKind: FakeTrack | string, init: { direction: string }) {
    const tr =
      typeof trackOrKind === "string"
        ? this.transceiver(trackOrKind, null)
        : this.transceiver(trackOrKind.kind, trackOrKind);
    tr.direction = init.direction;
    return tr;
  }
  getTransceivers() {
    return this.transceivers;
  }
  async createOffer() {
    return { type: "offer", sdp: "offer-sdp" };
  }
  async createAnswer() {
    return { type: "answer", sdp: "answer-sdp" };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remoteDescription = d;
    if (d.type === "offer" && this.transceivers.length === 0) {
      this.transceiver("audio", null);
      this.transceiver("video", null);
    }
  }
  close() {
    this.closed = true;
  }
  videoSender(): FakeSender {
    return this.transceivers.find((t) => t.receiver.track.kind === "video")!.sender;
  }
}

function view(over: Partial<CallView> = {}): CallView {
  return {
    call: CALL,
    kind: "video",
    direction: "in",
    self: "me",
    caller: "alice",
    members: ["alice", "me"],
    status: { alice: "joined", me: "ringing" },
    phase: "ringing",
    startedAt: 1,
    media: {},
    ...over,
  };
}

const windows: { dispose(): void }[] = [];

function setup() {
  return setupWith({ dnd: false, calls: [], history: [] });
}

function setupWith(status: { dnd: boolean; calls: CallView[]; history: [] }) {
  let push: ((e: CallEvent) => void) | undefined;
  const api = {
    callStart: vi.fn(async (_i: { logins: string[]; kind: CallKind }) => ({
      ok: true as const,
      call: CALL,
      owner: OWNER,
    })),
    callAccept: vi.fn(async (_i: { call: string }) => ({
      ok: true as const,
      call: CALL,
      owner: OWNER,
    })),
    callDecline: vi.fn(async () => ({ ok: true as const })),
    callHangup: vi.fn(async () => ({ ok: true as const })),
    callSignal: vi.fn(async () => ({ ok: true as const })),
    callState: vi.fn(async () => ({ ok: true as const })),
    callArmMedia: vi.fn(async () => true),
    callScreenSources: vi.fn(async () => [
      { id: "screen:1", name: "Entire screen", thumbnail: "data:image/png;base64,AA" },
      { id: "window:2", name: "<b>Editor</b>", thumbnail: "" },
    ]),
    callPickScreen: vi.fn(async () => true),
    callStatus: vi.fn(async () => status),
    onCall: vi.fn((cb: (e: CallEvent) => void) => {
      push = cb;
    }),
  };
  const tracks: FakeTrack[] = [];
  const devices = {
    getUserMedia: vi.fn(async (c: { audio?: unknown; video?: unknown }) => {
      const list: FakeTrack[] = [];
      if (c.audio) list.push(new FakeTrack("audio"));
      if (c.video) list.push(new FakeTrack("video"));
      tracks.push(...list);
      return new FakeStream(list);
    }),
    getDisplayMedia: vi.fn(async () => {
      const t = new FakeTrack("video");
      tracks.push(t);
      return new FakeStream([t]);
    }),
  };
  const peers: FakePeer[] = [];
  const host = new EventTarget();
  const root = document.createElement("div");
  document.body.append(root);
  const pill = document.createElement("button");
  pill.id = "call-pill";
  pill.hidden = true;
  document.body.append(pill);
  const hold = vi.fn();
  const deps = {
    pill,
    setHold: hold,
    api,
    devices,
    createPeer: (config: { iceServers?: unknown }) => {
      const p = new FakePeer(config);
      peers.push(p);
      return p;
    },
    host,
  } as unknown as CallWindowDeps;
  const win = createCallWindow(root, deps);
  windows.push(win);
  const emit = (e: CallEvent) => push!(e);
  const click = (label: string) => {
    const b = [...root.querySelectorAll("button")].find(
      (x) => x.textContent === label || x.getAttribute("aria-label") === label,
    );
    if (b === undefined) throw new Error(`no "${label}" button in: ${root.textContent}`);
    b.click();
  };
  return { api, devices, tracks, peers, host, root, win, emit, click, pill, hold };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** Rings, accepts, and returns once the accept resolved. */
async function accepted(kind: CallKind = "video") {
  const t = setup();
  t.emit({ type: "update", call: view({ kind }) });
  t.click("Accept");
  await flush();
  return t;
}

function pair(peers: number, withLogin = "alice", offerer = true): CallEvent {
  return {
    type: "pair",
    call: CALL,
    owner: OWNER,
    with: withLogin,
    offerer,
    ...(offerer ? { sess: SESS } : {}),
    iceServers: ICE,
    peers,
  };
}

beforeEach(() => {
  document.body.replaceChildren();
});
afterEach(() => {
  for (const w of windows.splice(0)) w.dispose();
  vi.useRealTimers();
});

describe("incoming call toast", () => {
  it("shows the caller and never touches media until a click", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    expect(t.root.textContent).toContain("@alice");
    expect(t.root.textContent).toContain("Incoming video call");
    expect(t.api.callArmMedia).not.toHaveBeenCalled();
    expect(t.devices.getUserMedia).not.toHaveBeenCalled();
    // Pairing events for someone else's device are no reason to open media either.
    t.emit(pair(1));
    await flush();
    expect(t.devices.getUserMedia).not.toHaveBeenCalled();
    expect(t.peers).toHaveLength(0);
  });

  it("declines without opening media", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    t.click("Decline");
    await flush();
    expect(t.api.callDecline).toHaveBeenCalledWith({ call: CALL });
    expect(t.devices.getUserMedia).not.toHaveBeenCalled();
  });

  it("hides once another of my devices answered", () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    t.emit({ type: "update", call: view({ owner: "x".repeat(22) }) });
    expect(t.root.textContent).not.toContain("is calling");
  });

  it("renders a group's members as text", () => {
    const t = setup();
    t.emit({
      type: "update",
      call: view({ members: ["alice", "bob", "me"], kind: "audio" }),
    });
    expect(t.root.textContent).toContain("Incoming voice call");
    expect(t.root.textContent).toContain("@bob");
    expect(t.root.querySelector("b")).toBeNull();
  });
});

describe("accepting", () => {
  it("arms, then opens 720p/30 media, then accepts", async () => {
    const t = await accepted();
    expect(t.api.callArmMedia).toHaveBeenCalledWith({ audio: true, video: true });
    expect(t.devices.getUserMedia).toHaveBeenCalledWith({ audio: true, video: VIDEO_HD });
    expect(t.api.callAccept).toHaveBeenCalledWith({ call: CALL });
    const order = [
      t.api.callArmMedia.mock.invocationCallOrder[0]!,
      t.devices.getUserMedia.mock.invocationCallOrder[0]!,
      t.api.callAccept.mock.invocationCallOrder[0]!,
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t.root.querySelector(".call-overlay")).not.toBeNull();
  });

  it("asks for the microphone only on a voice call", async () => {
    const t = await accepted("audio");
    expect(t.api.callArmMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(t.devices.getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
  });

  it("shows an error, keeps ringing and does not accept when permission is refused", async () => {
    const t = setup();
    t.api.callArmMedia.mockResolvedValueOnce(false);
    t.emit({ type: "update", call: view() });
    t.click("Accept");
    await flush();
    expect(t.devices.getUserMedia).not.toHaveBeenCalled();
    expect(t.api.callAccept).not.toHaveBeenCalled();
    expect(t.root.textContent).toContain("can't use the camera or microphone");
    expect(t.root.textContent).toContain("Incoming video call");
  });

  it("survives getUserMedia rejecting", async () => {
    const t = setup();
    t.devices.getUserMedia.mockRejectedValueOnce(new Error("NotAllowedError"));
    t.emit({ type: "update", call: view() });
    t.click("Accept");
    await flush();
    expect(t.api.callAccept).not.toHaveBeenCalled();
    expect(t.root.textContent).toContain("can't use the camera or microphone");
  });

  it("stops the tracks when the accept itself fails", async () => {
    const t = setup();
    t.api.callAccept.mockResolvedValueOnce({ ok: false, error: "bad-state" } as never);
    t.emit({ type: "update", call: view() });
    t.click("Accept");
    await flush();
    expect(t.tracks.every((x) => x.stopped)).toBe(true);
    expect(t.root.querySelector(".call-overlay")).toBeNull();
  });

  it("replays pairing that arrived before the accept resolved", async () => {
    const t = setup();
    let resolve!: (v: { ok: true; call: string; owner: string }) => void;
    t.api.callAccept.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    t.emit({ type: "update", call: view() });
    t.click("Accept");
    await flush();
    t.emit(pair(1));
    expect(t.peers).toHaveLength(0);
    resolve({ ok: true, call: CALL, owner: OWNER });
    await flush();
    expect(t.peers).toHaveLength(1);
  });
});

describe("peer connections", () => {
  it("shows a peer's stream, and gathers stream-less tracks (a phone's) into one", async () => {
    vi.stubGlobal("MediaStream", FakeStream);
    try {
      const t = await accepted();
      t.emit(pair(1));
      await flush();
      const pc = t.peers[0]!;
      const remote = () =>
        [...t.root.querySelectorAll("video")].map(
          (v) => (v as unknown as { srcObject: FakeStream | null }).srcObject,
        );
      const audio = new FakeTrack("audio");
      const video = new FakeTrack("video");
      pc.ontrack!({ track: audio, streams: [] });
      pc.ontrack!({ track: video, streams: [] });
      const gathered = remote().find((s) => s?.tracks.includes(audio));
      expect(gathered?.tracks).toEqual([audio, video]);
      const own = new FakeStream([new FakeTrack("video")]);
      pc.ontrack!({ track: own.tracks[0]!, streams: [own] });
      expect(remote()).toContain(own);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("as offerer sends a signed-by-daemon offer and relays ICE", async () => {
    const t = await accepted();
    t.emit(pair(1));
    await flush();
    const pc = t.peers[0]!;
    expect(pc.config.iceServers).toEqual(ICE);
    expect(pc.transceivers.map((x) => x.receiver.track.kind)).toEqual(["audio", "video"]);
    expect(t.api.callSignal).toHaveBeenCalledWith({
      call: CALL,
      sess: SESS,
      payload: { type: "offer", sdp: "offer-sdp" },
    });
    pc.onicecandidate!({
      candidate: {
        candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host",
        sdpMid: "0",
        sdpMLineIndex: 0,
      },
    });
    expect(t.api.callSignal).toHaveBeenLastCalledWith({
      call: CALL,
      sess: SESS,
      payload: {
        type: "ice",
        candidate: {
          candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host",
          sdpMid: "0",
          sdpMLineIndex: 0,
        },
      },
    });
    // ICE that arrives before the answer waits for it.
    const cand = { candidate: "candidate:2", sdpMid: "0", sdpMLineIndex: 0 };
    t.emit({
      type: "signal",
      call: CALL,
      owner: OWNER,
      sess: SESS,
      from: "alice",
      signal: { type: "ice", candidate: cand },
    });
    await flush();
    expect(pc.addIceCandidate).not.toHaveBeenCalled();
    t.emit({
      type: "signal",
      call: CALL,
      owner: OWNER,
      sess: SESS,
      from: "alice",
      signal: { type: "answer", sdp: "answer-sdp" },
    });
    await flush();
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "answer-sdp" });
    expect(pc.addIceCandidate).toHaveBeenCalledWith(cand);
  });

  it("as answerer answers the offer under its session", async () => {
    const t = await accepted();
    t.emit(pair(1, "alice", false));
    await flush();
    expect(t.api.callSignal).not.toHaveBeenCalled();
    t.emit({
      type: "signal",
      call: CALL,
      owner: OWNER,
      sess: SESS,
      from: "alice",
      signal: { type: "offer", sdp: "offer-sdp" },
    });
    await flush();
    const pc = t.peers[0]!;
    expect(pc.transceivers.every((x) => x.direction === "sendrecv")).toBe(true);
    expect(pc.videoSender().track?.kind).toBe("video");
    expect(t.api.callSignal).toHaveBeenCalledWith({
      call: CALL,
      sess: SESS,
      payload: { type: "answer", sdp: "answer-sdp" },
    });
  });

  it("ignores another device's pairing and signals", async () => {
    const t = await accepted();
    t.emit({ ...pair(1), owner: "z".repeat(22) } as CallEvent);
    await flush();
    expect(t.peers).toHaveLength(0);
  });

  it("drops to 360p once the call has three people (two remote peers)", async () => {
    const t = await accepted();
    const cam = t.tracks.find((x) => x.kind === "video")!;
    t.emit(pair(1, "alice"));
    await flush();
    expect(cam.applyConstraints).not.toHaveBeenCalled();
    t.emit(pair(2, "bob"));
    await flush();
    expect(cam.applyConstraints).toHaveBeenCalledWith(VIDEO_LOW);
  });

  it("reports a failed or closed connection to the daemon, but not one it closed itself", async () => {
    const t = await accepted();
    t.emit(pair(2, "alice"));
    t.emit(pair(2, "bob", false));
    await flush();
    const [a, b] = t.peers;
    a!.connectionState = "failed";
    a!.onconnectionstatechange!();
    expect(t.api.callSignal).toHaveBeenLastCalledWith({
      call: CALL,
      sess: SESS,
      payload: { type: "state", state: "failed" },
    });
    expect(t.root.textContent).toContain("connection failed");
    t.api.callSignal.mockClear();
    t.emit({ type: "unpair", call: CALL, owner: OWNER, with: "alice" });
    a!.connectionState = "closed";
    a!.onconnectionstatechange!();
    // bob's answerer session id is not known yet: nothing to report under.
    b!.connectionState = "closed";
    b!.onconnectionstatechange!();
    expect(t.api.callSignal).not.toHaveBeenCalled();
  });

  it("keeps the others going when one peer leaves", async () => {
    const t = await accepted();
    t.emit(pair(3, "alice"));
    t.emit(pair(3, "bob"));
    t.emit(pair(3, "carol"));
    await flush();
    t.emit({ type: "unpair", call: CALL, owner: OWNER, with: "bob" });
    await flush();
    expect(t.peers.map((p) => p.closed)).toEqual([false, true, false]);
    expect(t.tracks.some((x) => x.stopped)).toBe(false);
  });
});

describe("controls", () => {
  it("mutes the microphone and reports it", async () => {
    const t = await accepted();
    t.click("Mute");
    await flush();
    expect(t.tracks.find((x) => x.kind === "audio")!.enabled).toBe(false);
    expect(t.api.callState).toHaveBeenLastCalledWith({
      call: CALL,
      mic: false,
      cam: true,
      screen: false,
    });
  });

  it("turns the camera off and back on only through a click-armed request", async () => {
    const t = await accepted();
    t.emit(pair(1));
    await flush();
    t.click("Camera off");
    await flush();
    const first = t.tracks.find((x) => x.kind === "video")!;
    expect(first.stopped).toBe(true);
    expect(t.peers[0]!.videoSender().track).toBeNull();
    t.click("Camera on");
    await flush();
    expect(t.api.callArmMedia).toHaveBeenLastCalledWith({ audio: false, video: true });
    expect(t.peers[0]!.videoSender().track?.stopped).toBe(false);
  });

  it("hang up stops every track and closes every connection", async () => {
    const t = await accepted();
    t.emit(pair(2, "alice"));
    t.emit(pair(2, "bob"));
    await flush();
    t.click("Hang up");
    await flush();
    expect(t.api.callHangup).toHaveBeenCalledWith({ call: CALL });
    expect(t.tracks.length).toBeGreaterThan(0);
    expect(t.tracks.every((x) => x.stopped)).toBe(true);
    expect(t.peers.every((p) => p.closed)).toBe(true);
    expect(t.root.querySelector(".call-overlay")).toBeNull();
  });

  it("closing the window stops every track and hangs up", async () => {
    const t = await accepted();
    t.host.dispatchEvent(new Event("pagehide"));
    await flush();
    expect(t.tracks.every((x) => x.stopped)).toBe(true);
    expect(t.api.callHangup).toHaveBeenCalledWith({ call: CALL });
  });

  it("an ended call stops the tracks and says why", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.emit({ type: "ended", call: CALL, reason: "failed" });
    expect(t.tracks.every((x) => x.stopped)).toBe(true);
    expect(t.pill.textContent).toContain("Call failed — couldn't be verified");
    expect(t.root.textContent).not.toContain("Call failed");
    vi.advanceTimersByTime(10_000);
    expect(t.pill.hidden).toBe(true);
  });

  it("sends a heartbeat every 10 s while it holds a call", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    const n = t.api.callState.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.api.callState.mock.calls.length - n).toBe(3);
    t.click("Hang up");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.api.callState.mock.calls.length - n).toBe(3);
  });

  it("drops media and connections when the daemon stops answering", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.emit(pair(1));
    await flush();
    t.api.callState.mockRejectedValueOnce(new Error("disconnected"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.tracks.every((x) => x.stopped)).toBe(true);
    expect(t.peers.every((p) => p.closed)).toBe(true);
    expect(t.root.querySelector(".call-overlay")).toBeNull();
    expect(t.pill.textContent).toContain("lost the connection");
  });

  it("drops media when the daemon no longer knows the call", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.api.callState.mockResolvedValueOnce({ ok: false, error: "unknown-call" } as never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.tracks.every((x) => x.stopped)).toBe(true);
  });
});

describe("calls held elsewhere", () => {
  it("offers to hang up a call another device holds", async () => {
    const t = setup();
    const live = view({
      owner: "x".repeat(22),
      phase: "connected",
      status: { alice: "joined", me: "joined" },
    });
    t.emit({ type: "update", call: live });
    expect(t.pill.hidden).toBe(false);
    expect(t.pill.textContent).toContain("On another device");
    expect(t.pill.textContent).toContain("Hang up");
    expect(t.root.textContent).not.toContain("another device");
    t.pill.click();
    await flush();
    // One click only asks.
    expect(t.api.callHangup).not.toHaveBeenCalled();
    expect(t.pill.textContent).toContain("Hang up the call on your other device?");
    t.pill.click();
    await flush();
    expect(t.api.callHangup).toHaveBeenCalledWith({ call: CALL });
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    expect(t.pill.textContent).not.toContain("another device");
  });

  it("Cancel on the pill's question keeps the call", async () => {
    const t = setup();
    t.emit({
      type: "update",
      call: view({
        owner: "x".repeat(22),
        phase: "connected",
        status: { alice: "joined", me: "joined" },
      }),
    });
    t.pill.click();
    (t.pill.querySelector(".call-pill-cancel") as HTMLElement).click();
    await flush();
    expect(t.api.callHangup).not.toHaveBeenCalled();
    expect(t.pill.textContent).toContain("On another device");
  });

  it("shows a call that was live before the window opened", async () => {
    document.body.replaceChildren();
    const live = view({
      owner: "x".repeat(22),
      phase: "connected",
      status: { alice: "joined", me: "joined" },
    });
    const t = setupWith({ dnd: false, calls: [live], history: [] });
    await flush();
    expect(t.api.callStatus).toHaveBeenCalledOnce();
    expect(t.pill.textContent).toContain("On another device");
  });
});

describe("screen share", () => {
  it("lists sources only after a click, then shares the picked one", async () => {
    const t = await accepted();
    t.emit(pair(1));
    await flush();
    expect(t.api.callScreenSources).not.toHaveBeenCalled();
    t.click("Share screen");
    await flush();
    expect(t.api.callScreenSources).toHaveBeenCalledOnce();
    // A window title is text, never markup.
    expect(t.root.querySelector(".call-picker b")).toBeNull();
    expect(t.root.textContent).toContain("<b>Editor</b>");
    expect(t.devices.getDisplayMedia).not.toHaveBeenCalled();
    t.click("Entire screen");
    await flush();
    expect(t.api.callPickScreen).toHaveBeenCalledWith({ id: "screen:1" });
    expect(t.devices.getDisplayMedia).toHaveBeenCalledOnce();
    const screen = t.tracks.at(-1)!;
    expect(t.peers[0]!.videoSender().track).toBe(screen);
    expect(t.api.callState).toHaveBeenLastCalledWith({
      call: CALL,
      mic: true,
      cam: true,
      screen: true,
    });
    // The system "Stop sharing" bar puts the camera back.
    screen.end();
    await flush();
    expect(t.peers[0]!.videoSender().track?.kind).toBe("video");
    expect(t.peers[0]!.videoSender().track).not.toBe(screen);
  });

  it("stops the screen when the call ends while the share claim is on its way", async () => {
    const t = await accepted();
    t.emit(pair(1));
    await flush();
    let answer!: (r: { ok: true }) => void;
    t.api.callState.mockImplementationOnce(
      () => new Promise<{ ok: true }>((r) => (answer = r)) as never,
    );
    t.click("Share screen");
    await flush();
    t.click("Entire screen");
    await flush();
    const screen = t.tracks.at(-1)!;
    expect(screen.stopped).toBe(false);
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    answer({ ok: true });
    await flush();
    expect(screen.stopped).toBe(true);
  });

  it("cancelling the picker shares nothing", async () => {
    const t = await accepted();
    t.click("Share screen");
    await flush();
    t.click("Cancel");
    await flush();
    expect(t.api.callPickScreen).not.toHaveBeenCalled();
    expect(t.devices.getDisplayMedia).not.toHaveBeenCalled();
  });

  it("says the call host was unreachable when the share claim timed out", async () => {
    const t = await accepted();
    t.api.callState.mockResolvedValueOnce({ ok: false, error: "share-unreachable" } as never);
    t.click("Share screen");
    await flush();
    t.click("Entire screen");
    await flush();
    expect(t.tracks.at(-1)!.stopped).toBe(true);
    expect(t.root.textContent).toContain("Couldn't reach the call host to start sharing");
    expect(t.root.textContent).not.toContain("Someone else is sharing");
  });

  it("stops the screen when someone else is already sharing", async () => {
    const t = await accepted();
    t.api.callState.mockResolvedValueOnce({ ok: false, error: "screen-busy" } as never);
    t.click("Share screen");
    await flush();
    t.click("Entire screen");
    await flush();
    expect(t.tracks.at(-1)!.stopped).toBe(true);
    expect(t.root.textContent).toContain("Someone else is sharing");
  });
});

describe("placing a call", () => {
  it("starts the call, then arms and opens media (arming needs a live call)", async () => {
    const t = setup();
    await t.win.start(["alice"], "audio");
    expect(t.api.callArmMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(t.api.callStart).toHaveBeenCalledWith({ logins: ["alice"], kind: "audio" });
    expect(t.api.callStart.mock.invocationCallOrder[0]!).toBeLessThan(
      t.api.callArmMedia.mock.invocationCallOrder[0]!,
    );
    t.emit({
      type: "update",
      call: view({
        direction: "out",
        caller: "me",
        kind: "audio",
        status: { me: "joined", alice: "ringing" },
      }),
    });
    expect(t.root.textContent).toContain("@alice");
    expect(t.root.textContent).toContain("ringing");
  });

  it("beats for the new call while the camera prompt is still open", async () => {
    vi.useFakeTimers();
    const t = setup();
    let grant: (s: FakeStream) => void = () => {};
    t.devices.getUserMedia.mockImplementationOnce(
      () => new Promise<FakeStream>((resolve) => (grant = resolve)),
    );
    const starting = t.win.start(["alice"], "audio");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(
      (t.api.callState.mock.calls as unknown as [{ call: string }][]).map((c) => c[0].call),
    ).toEqual([CALL, CALL]);
    grant(new FakeStream([new FakeTrack("audio")]));
    await starting;
  });

  it("stops beating when the camera is refused and the new call is hung up", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.api.callArmMedia.mockResolvedValueOnce(false);
    await t.win.start(["alice"], "video");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.api.callState).not.toHaveBeenCalled();
  });

  it("opens no media and explains a refused start", async () => {
    const t = setup();
    t.api.callStart.mockResolvedValueOnce({ ok: false, error: "not-a-contact" } as never);
    await t.win.start(["alice"], "video");
    expect(t.devices.getUserMedia).not.toHaveBeenCalled();
    expect(t.root.textContent).toContain("not an active contact");
  });

  it("hangs the new call up when the camera or microphone is refused", async () => {
    const t = setup();
    t.api.callArmMedia.mockResolvedValueOnce(false);
    await t.win.start(["alice"], "video");
    expect(t.api.callHangup).toHaveBeenCalledWith({ call: CALL });
    expect(t.root.textContent).toContain("can't use the camera or microphone");
    expect(t.root.querySelector(".call-overlay")).toBeNull();
  });
});

/** What the daemon pushes once the accept went through. */
const live = () =>
  view({ phase: "connected", owner: OWNER, status: { alice: "joined", me: "joined" } });

describe("call hold on the native view", () => {
  const last = (t: ReturnType<typeof setup>) => t.hold.mock.calls.at(-1)?.[0];
  /** Lets the ended-banner and error holds expire. */
  const settle = () => vi.advanceTimersByTimeAsync(9_000);

  it("holds while ringing and releases on decline", () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    expect(last(t)).toBe(true);
    t.click("Decline");
    expect(last(t)).toBe(false);
    expect(t.hold).toHaveBeenCalledTimes(2);
  });

  it("holds through accept, releases on minimize, holds again on restore, releases on hang up", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.emit({ type: "update", call: live() });
    expect(last(t)).toBe(true);
    t.click("Minimize to top bar");
    expect(last(t)).toBe(false);
    t.pill.click();
    expect(last(t)).toBe(true);
    t.click("Hang up");
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    await settle();
    expect(last(t)).toBe(false);
  });

  it("releases when the call ends", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    await settle();
    expect(last(t)).toBe(false);
  });

  it("releases when the caller gives up while ringing", () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    t.emit({ type: "ended", call: CALL, reason: "cancelled" });
    expect(last(t)).toBe(false);
  });

  it("releases when the daemon is lost mid-call", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.emit({ type: "update", call: live() });
    t.api.callState.mockRejectedValueOnce(new Error("gone"));
    await vi.advanceTimersByTimeAsync(10_000);
    t.emit({ type: "ended", call: CALL, reason: "failed" });
    await settle();
    expect(last(t)).toBe(false);
  });

  it("keeps holding while a failed accept leaves the toast up, then releases on decline", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.api.callArmMedia.mockResolvedValueOnce(false);
    t.emit({ type: "update", call: view() });
    t.click("Accept");
    await flush();
    expect(last(t)).toBe(true);
    t.click("Decline");
    await settle();
    expect(last(t)).toBe(false);
  });

  it("releases when the window is disposed during a call", async () => {
    const t = await accepted();
    t.win.dispose();
    expect(last(t)).toBe(false);
  });
});

describe("top-bar pill", () => {
  it("shows only while minimized during a call, and restores on click", async () => {
    const t = await accepted();
    expect(t.pill.hidden).toBe(true);
    t.click("Minimize to top bar");
    expect(t.pill.hidden).toBe(false);
    expect(t.root.querySelector<HTMLElement>(".call-overlay")?.hidden).toBe(true);
    expect(t.pill.textContent).toMatch(/\d:\d\d/);
    expect(t.pill.getAttribute("aria-label")).toContain("alice");
    t.pill.click();
    expect(t.pill.hidden).toBe(true);
    expect(t.root.querySelector<HTMLElement>(".call-overlay")?.hidden).toBe(false);
  });

  it("is hidden while ringing and after the call ends", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    expect(t.pill.hidden).toBe(true);
    t.click("Accept");
    await flush();
    t.click("Minimize to top bar");
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    // The ended banner is brief text in the pill; it clears after BANNER_MS.
    expect(t.pill.textContent).toContain("Call ended");
  });

  it("keeps remote video elements mounted while minimized (their audio keeps playing)", async () => {
    const t = await accepted();
    t.emit(pair(1));
    await flush();
    t.click("Minimize to top bar");
    expect(t.root.querySelectorAll("video").length).toBe(2);
  });
});

describe("clock", () => {
  it("counts the ring and the call, with a single interval cleared at the end", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.emit({ type: "update", call: view() });
    expect(t.root.textContent).toContain("ringing · 0:00");
    vi.advanceTimersByTime(7000);
    expect(t.root.textContent).toContain("ringing · 0:07");
    expect(vi.getTimerCount()).toBe(1);
    t.click("Accept");
    await vi.advanceTimersByTimeAsync(65_000);
    expect(t.root.querySelector(".call-head .call-clock")?.textContent).toBe("1:05");
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    // only the 5 s banner timer may remain; the clock interval is gone
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the interval when disposed", async () => {
    vi.useFakeTimers();
    const t = await accepted();
    t.win.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("keyboard while ringing", () => {
  const key = (init: KeyboardEventInit) => {
    const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    document.dispatchEvent(e);
    return e;
  };

  it("Cmd+Enter accepts and Esc declines", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    key({ key: "Escape" });
    await flush();
    expect(t.api.callDecline).toHaveBeenCalledWith({ call: CALL });
    const u = setup();
    u.emit({ type: "update", call: view() });
    key({ key: "Enter", metaKey: true });
    await flush();
    expect(u.api.callAccept).toHaveBeenCalledWith({ call: CALL });
  });

  it("ignores the keys while a text input has focus", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    key({ key: "Escape" });
    key({ key: "Enter", metaKey: true });
    await flush();
    expect(t.api.callDecline).not.toHaveBeenCalled();
    expect(t.api.callAccept).not.toHaveBeenCalled();
  });

  it("ignores the keys while a collab modal is open", async () => {
    const { createModal } = await import("./collab-modal.js");
    const host = document.createElement("div");
    const dialog = document.createElement("div");
    host.append(dialog);
    document.body.append(host);
    const modal = createModal({ host, dialog, hostKey: "test" });
    const t = setup();
    t.emit({ type: "update", call: view() });
    modal.show();
    key({ key: "Enter", metaKey: true });
    await flush();
    expect(t.api.callAccept).not.toHaveBeenCalled();
    modal.hide();
  });

  it("uses Ctrl+Enter on linux, and darwin ignores Ctrl+Enter", async () => {
    const g = globalThis as { jarvis?: { platform?: string } };
    g.jarvis = { platform: "linux" };
    try {
      const t = setup();
      t.emit({ type: "update", call: view() });
      key({ key: "Enter", metaKey: true });
      await flush();
      expect(t.api.callAccept).not.toHaveBeenCalled();
      key({ key: "Enter", ctrlKey: true });
      await flush();
      expect(t.api.callAccept).toHaveBeenCalled();
    } finally {
      g.jarvis = { platform: "darwin" };
    }
    const u = setup();
    u.emit({ type: "update", call: view() });
    key({ key: "Enter", ctrlKey: true });
    await flush();
    expect(u.api.callAccept).not.toHaveBeenCalled();
    delete g.jarvis;
  });

  it("ignores the keys while a visible alertdialog is open elsewhere, even with focus on body", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    const pairing = document.createElement("div");
    pairing.setAttribute("role", "alertdialog");
    document.body.append(pairing);
    key({ key: "Escape" });
    key({ key: "Enter", metaKey: true });
    await flush();
    expect(t.api.callDecline).not.toHaveBeenCalled();
    expect(t.api.callAccept).not.toHaveBeenCalled();
    pairing.hidden = true;
    key({ key: "Escape" });
    expect(t.api.callDecline).toHaveBeenCalled();
  });

  it("ignores the keys while a textarea or another dialog has focus", async () => {
    const t = setup();
    t.emit({ type: "update", call: view() });
    const ta = document.createElement("textarea");
    document.body.append(ta);
    ta.focus();
    key({ key: "Escape" });
    ta.remove();
    const dlg = document.createElement("div");
    dlg.setAttribute("role", "dialog");
    const b = document.createElement("button");
    dlg.append(b);
    document.body.append(dlg);
    b.focus();
    key({ key: "Escape" });
    key({ key: "Enter", metaKey: true });
    await flush();
    expect(t.api.callDecline).not.toHaveBeenCalled();
    expect(t.api.callAccept).not.toHaveBeenCalled();
  });

  it("does nothing when nothing is ringing, or during a call", async () => {
    const t = setup();
    key({ key: "Escape" });
    const u = await accepted();
    key({ key: "Escape" });
    await flush();
    expect(t.api.callDecline).not.toHaveBeenCalled();
    expect(u.api.callDecline).not.toHaveBeenCalled();
  });
});

describe("in-call window", () => {
  it("titles the call, shows an avatar when the camera is off and the sharer's stage", async () => {
    const t = await accepted("audio");
    t.emit(pair(1));
    await flush();
    t.emit({
      type: "update",
      call: view({
        phase: "connected",
        owner: OWNER,
        status: { alice: "joined", me: "joined" },
        media: { alice: { mic: true, cam: false, screen: false } },
      }),
    });
    expect(t.root.querySelector(".call-title")?.textContent).toBe("Call · @alice");
    expect(t.root.querySelector(".call-tile--novideo .collab-av")).not.toBeNull();
    t.emit({
      type: "update",
      call: view({
        phase: "connected",
        owner: OWNER,
        status: { alice: "joined", me: "joined" },
        media: { alice: { mic: true, cam: false, screen: true } },
      }),
    });
    expect(t.root.querySelector(".call-tile--stage")).not.toBeNull();
    expect(t.root.querySelector(".call-chip")?.textContent).toContain("is sharing their screen");
  });
});

describe("hold for the other-device box, errors and banners", () => {
  const last = (t: ReturnType<typeof setup>) => t.hold.mock.calls.at(-1)?.[0];

  it("does not hold the view for a call on another device; the pill carries it", () => {
    const t = setup();
    t.emit({ type: "update", call: view({ phase: "connected", owner: "x".repeat(22) }) });
    expect(t.pill.textContent).toContain("On another device");
    expect(t.hold).not.toHaveBeenCalledWith(true);
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    expect(last(t)).not.toBe(true);
  });

  it("releases once the banner and error expire", async () => {
    vi.useFakeTimers();
    const t = setup();
    t.api.callStart.mockResolvedValueOnce({ ok: false, error: "busy" } as never);
    await t.win.start(["bob"], "audio");
    expect(t.root.textContent).toContain("already in a call");
    expect(last(t)).toBe(true);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(t.root.querySelector(".call-error")).toBeNull();
    expect(last(t)).toBe(false);
  });

  it("releases at once when the call ends (the banner takes no hold)", async () => {
    const t = await accepted();
    t.emit({ type: "update", call: live() });
    t.emit({ type: "ended", call: CALL, reason: "completed" });
    expect(t.pill.textContent).toContain("Call ended");
    expect(t.root.querySelector(".call-banner")).toBeNull();
    expect(last(t)).toBe(false);
  });
});
