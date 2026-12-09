// Tests for the phone's call store: a real RpcClient over the fake transport
// (same infrastructure as collab-store.test.ts) and a fake WebRTC module.

import { PROTOCOL_VERSION, encodeMessage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import {
  type CallMedia,
  createCallStore,
  type IceServerConfig,
  MAX_ICE,
  parseCallEvent,
  parseCallStatus,
  type RtcPeer,
  type RtcStream,
  type RtcTrack,
  screenShareSupported,
  VIDEO_HD,
  VIDEO_LOW,
} from "./call-store";
import type { ExtChannel } from "./call-extras-store";
import { createFakeClock } from "./clock";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };

const CALL = "C".repeat(22);
const OWNER = "O".repeat(22);
const OTHER_OWNER = "X".repeat(22);
const SESS = "S".repeat(22);
const SDP = "v=0\r\na=fingerprint:sha-256 AA\r\n";

function createEnv() {
  const transport = createFakeTransport();
  const clock = createFakeClock();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock,
    random: () => 0.5,
    client: "jarvis-mobile-test",
    log: () => {},
  });
  client.connect(ENDPOINT, CREDENTIAL);
  const socket = transport.sockets[transport.sockets.length - 1] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["call:event"] }),
  });
  return { client, socket, transport, clock };
}

/** Drops the bridge, lets the client back off, and completes a new handshake. */
function reconnect(env: ReturnType<typeof createEnv>): FakeSocket {
  env.socket.emit({ kind: "close", code: 1006, reason: "drop" });
  env.clock.advance(1_000);
  const socket = env.transport.sockets.at(-1) as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["call:event"] }),
  });
  return socket;
}

type Req = { t: string; id?: number; ch?: string; a?: unknown[] };
function reqs(socket: FakeSocket, ch?: string): Req[] {
  return socket.sent
    .map((text) => JSON.parse(text) as Req)
    .filter((f) => f.t === "req" && (ch === undefined || f.ch === ch));
}
const argOf = (r: Req | undefined): Record<string, unknown> =>
  (r?.a?.[0] ?? {}) as Record<string, unknown>;

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function answer(socket: FakeSocket, ch: string, value: unknown, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch: "call:event", seq, p: payload }),
  });
  await flush();
}

// ---- Fake WebRTC ----

type FakeTrack = RtcTrack & { stopped: boolean; constraints: unknown[] };
function track(kind: "audio" | "video"): FakeTrack {
  return {
    kind,
    enabled: true,
    stopped: false,
    constraints: [],
    stop() {
      this.stopped = true;
    },
    applyConstraints(c) {
      this.constraints.push(c);
      return Promise.resolve();
    },
  };
}

let streamId = 0;
function stream(tracks: RtcTrack[]): RtcStream & { tracks: RtcTrack[] } {
  const id = ++streamId;
  const s = {
    tracks: [...tracks],
    getTracks: () => [...s.tracks],
    getAudioTracks: () => s.tracks.filter((t) => t.kind === "audio"),
    getVideoTracks: () => s.tracks.filter((t) => t.kind === "video"),
    addTrack: (t: RtcTrack) => {
      s.tracks.push(t);
    },
    removeTrack: (t: RtcTrack) => {
      s.tracks = s.tracks.filter((x) => x !== t);
    },
    toURL: () => `stream-${id}`,
  };
  return s;
}

type FakeTransceiver = {
  kind: string;
  direction: string;
  track: RtcTrack | null | undefined;
  setSendRecv(): void;
  replaceTrack(t: RtcTrack | null): Promise<void>;
};
type FakePeer = RtcPeer & {
  iceServers: IceServerConfig[];
  list: FakeTransceiver[];
  local: { type: string; sdp: string }[];
  remote: { type: string; sdp: string }[];
  ice: unknown[];
  closed: boolean;
  fireIce(candidate: string): void;
  fireTrack(t: RtcTrack, s?: RtcStream): void;
  fireState(s: string): void;
  ext?: FakeExt;
  level: number | undefined;
};

class FakeExt implements ExtChannel {
  open = true;
  sent: string[] = [];
  closed = false;
  msg: ((d: unknown) => void) | undefined;
  send(t: string): void {
    this.sent.push(t);
  }
  onMessage(fn: (d: unknown) => void): void {
    this.msg = fn;
  }
  onOpen(): void {}
  close(): void {
    this.closed = true;
    this.open = false;
  }
}

function fakeMedia(opts: { deny?: boolean; screen?: boolean; screenFails?: boolean } = {}) {
  const peers: FakePeer[] = [];
  const opened: Array<{ audio: boolean; video: unknown }> = [];
  const streams: Array<RtcStream & { tracks: RtcTrack[] }> = [];
  const ended = new Map<RtcTrack, () => void>();
  const media: CallMedia = {
    async getUserMedia(c) {
      opened.push(c);
      if (opts.deny) throw new Error("NotAllowedError");
      const tracks: RtcTrack[] = [];
      if (c.audio) tracks.push(track("audio"));
      if (c.video !== false) tracks.push(track("video"));
      const s = stream(tracks);
      streams.push(s);
      return s;
    },
    async getDisplayMedia() {
      if (opts.screenFails) throw new Error("denied");
      const s = stream([track("video")]);
      streams.push(s);
      return s;
    },
    canShareScreen: () => opts.screen === true,
    newStream: (tracks) => stream(tracks),
    onEnded: (t, fn) => {
      ended.set(t, fn);
    },
    createPeer(iceServers) {
      let iceFn: (c: {
        candidate: string;
        sdpMid: string | null;
        sdpMLineIndex: number | null;
      }) => void = () => {};
      let trackFn: (t: RtcTrack, s: RtcStream | undefined) => void = () => {};
      let stateFn: (s: string) => void = () => {};
      const p: FakePeer = {
        iceServers,
        list: [],
        local: [],
        remote: [],
        ice: [],
        closed: false,
        level: undefined,
        openExt() {
          p.ext = new FakeExt();
          return p.ext;
        },
        localAudioLevel: async () => p.level,
        addTransceiver(kind, t) {
          p.list.push(transceiver(kind, t));
        },
        transceivers: () => p.list,
        createOffer: async () => "offer-sdp",
        createAnswer: async () => "answer-sdp",
        async setLocal(type, sdp) {
          p.local.push({ type, sdp });
        },
        async setRemote(type, sdp) {
          p.remote.push({ type, sdp });
          // An offer creates the transceivers on the answerer side.
          if (type === "offer" && p.list.length === 0)
            p.list.push(transceiver("audio", undefined), transceiver("video", undefined));
        },
        async addIce(c) {
          p.ice.push(c);
        },
        close() {
          p.closed = true;
        },
        onIce(fn) {
          iceFn = fn;
        },
        onTrack(fn) {
          trackFn = fn;
        },
        onState(fn) {
          stateFn = fn;
        },
        fireIce: (candidate) => iceFn({ candidate, sdpMid: "0", sdpMLineIndex: 0 }),
        fireTrack: (t, s) => trackFn(t, s),
        fireState: (s) => stateFn(s),
      };
      peers.push(p);
      return p;
    },
  };
  return { media, peers, opened, streams, ended };
}

function transceiver(kind: string, t: RtcTrack | undefined): FakeTransceiver {
  const x: FakeTransceiver = {
    kind,
    direction: t === undefined ? "recvonly" : "sendrecv",
    track: t,
    setSendRecv() {
      x.direction = "sendrecv";
    },
    async replaceTrack(nt) {
      x.track = nt;
    },
  };
  return x;
}

// ---- Fixtures ----

function view(over: Record<string, unknown> = {}) {
  return {
    call: CALL,
    kind: "video",
    direction: "in",
    self: "me",
    caller: "gaber",
    members: ["gaber", "me"],
    status: { gaber: "joined", me: "ringing" },
    phase: "ringing",
    startedAt: 1,
    media: {},
    ...over,
  };
}
const STATUS = { dnd: false, calls: [], history: [] };
const CONTACT = {
  login: "gaber",
  displayLogin: "Gaber",
  fp: "x",
  mbox: "a".repeat(32),
  state: "active",
  roles: {},
  addedAt: 1,
};
const pair = (over: Record<string, unknown> = {}) => ({
  type: "pair",
  call: CALL,
  owner: OWNER,
  with: "gaber",
  offerer: true,
  sess: SESS,
  iceServers: [{ urls: "stun:stun.example.org:3478" }],
  peers: 1,
  ...over,
});
const signalEvent = (signal: unknown, over: Record<string, unknown> = {}) => ({
  type: "signal",
  call: CALL,
  owner: OWNER,
  sess: SESS,
  from: "gaber",
  signal,
  ...over,
});

function appStateFake() {
  let handler: ((s: string) => void) | undefined;
  return {
    addEventListener: (_: "change", fn: (s: string) => void) => {
      handler = fn;
      return { remove: () => (handler = undefined) };
    },
    fire: (s: string) => handler?.(s),
  };
}

async function openLoaded(
  opts: Parameters<typeof fakeMedia>[0] = {},
  status: unknown = STATUS,
  extra: Partial<Parameters<typeof createCallStore>[0]> = {},
) {
  const env = createEnv();
  const fm = fakeMedia(opts);
  const appState = appStateFake();
  const timers: Array<() => void> = [];
  const cleared = new Set<unknown>();
  const callActive: boolean[] = [];
  const confirmed = { n: 0 };
  const beforeLock = new Set<() => void>();
  const store = createCallStore({
    client: env.client,
    media: fm.media,
    appState,
    setTimeout: (fn) => {
      const t = () => {
        if (!cleared.has(t)) fn();
      };
      timers.push(t);
      return t;
    },
    clearTimeout: (h) => cleared.add(h),
    onCallActive: (on) => callActive.push(on),
    onCallConfirmed: () => {
      confirmed.n++;
    },
    onBeforeLock: (fn) => {
      beforeLock.add(fn);
      return () => beforeLock.delete(fn);
    },
    ...extra,
  });
  store.open();
  await flush();
  await answer(env.socket, "call:status", status);
  await answer(env.socket, "collab:contacts", [CONTACT]);
  return { ...env, ...fm, store, appState, timers, callActive, confirmed, beforeLock };
}

/** Rings, accepts, and answers call:accept with the owner token. */
async function inCall(
  opts: Parameters<typeof fakeMedia>[0] = {},
  extra: Partial<Parameters<typeof createCallStore>[0]> = {},
) {
  const env = await openLoaded(opts, STATUS, extra);
  await push(env.socket, { type: "update", call: view() });
  const accepting = env.store.accept(CALL);
  await flush();
  await answer(env.socket, "call:accept", { ok: true, call: CALL, owner: OWNER });
  await accepting;
  return env;
}

describe("screenShareSupported", () => {
  it("is Android, or iOS only when the build turned the ReplayKit extension on", () => {
    expect(screenShareSupported("android", undefined)).toBe(true);
    expect(screenShareSupported("ios", undefined)).toBe(false);
    expect(screenShareSupported("ios", { collab: { iosScreenShare: false } })).toBe(false);
    expect(screenShareSupported("ios", { collab: { iosScreenShare: "true" } })).toBe(false);
    expect(screenShareSupported("ios", { collab: { iosScreenShare: true } })).toBe(true);
    expect(screenShareSupported("web", { collab: { iosScreenShare: true } })).toBe(false);
  });
});

describe("parsing", () => {
  it("drops malformed events and caps SDP and ICE sizes", () => {
    expect(parseCallEvent({ type: "nope" })).toBeUndefined();
    expect(parseCallEvent(pair({ owner: "short" }))).toBeUndefined();
    expect(parseCallEvent(pair({ with: "Bad Login" }))).toBeUndefined();
    expect(parseCallEvent(pair({ iceServers: [{ urls: "http://evil" }] }))).toBeUndefined();
    expect(parseCallEvent(pair({ peers: 9 }))).toBeUndefined();
    expect(
      parseCallEvent(signalEvent({ type: "offer", sdp: "x".repeat(64 * 1024 + 1) })),
    ).toBeUndefined();
    expect(
      parseCallEvent(
        signalEvent({
          type: "ice",
          candidate: { candidate: "x".repeat(2049), sdpMid: "0", sdpMLineIndex: 0 },
        }),
      ),
    ).toBeUndefined();
    expect(parseCallEvent({ type: "ended", call: CALL, reason: "exploded" })).toBeUndefined();
    expect(parseCallEvent(pair())).toMatchObject({ type: "pair", with: "gaber" });
  });

  it("keeps a status whose rows are partly malformed, dropping only the bad rows", () => {
    const row = {
      call: CALL,
      direction: "in",
      peer: "gaber",
      members: "gaber,me",
      kind: "audio",
      outcome: "missed",
      startedAt: 1,
      endedAt: 2,
    };
    const s = parseCallStatus({
      dnd: true,
      calls: [view(), view({ members: ["a", "b", "c", "d", "e"] })],
      history: [row, { ...row, outcome: "<script>" }],
    });
    expect(s?.dnd).toBe(true);
    expect(s?.calls).toHaveLength(1);
    expect(s?.history).toEqual([
      {
        call: CALL,
        direction: "in",
        peer: "gaber",
        kind: "audio",
        outcome: "missed",
        startedAt: 1,
        endedAt: 2,
      },
    ]);
    expect(parseCallStatus({ dnd: "yes", calls: [] })).toBeUndefined();
  });
});

describe("createCallStore", () => {
  it("loads status and active contacts, subscribes to call:event, and shows a ring", async () => {
    const { store, socket } = await openLoaded();
    expect(store.get().phase).toBe("ready");
    expect(store.get().contacts).toEqual([{ login: "gaber", displayLogin: "Gaber" }]);
    expect(socket.sent.some((s) => s.includes('"sub"') && s.includes("call:event"))).toBe(true);
    await push(socket, { type: "update", call: view() });
    expect(store.get().incoming).toEqual([
      { call: CALL, kind: "video", caller: "gaber", others: [] },
    ]);
    // Answered on another device: the ring disappears here.
    await push(socket, { type: "update", call: view({ owner: OTHER_OWNER }) });
    expect(store.get().incoming).toEqual([]);
  });

  it("accept opens camera and mic (720p) before call:accept, then the offerer sends a signed-path offer", async () => {
    const env = await inCall();
    expect(env.opened).toEqual([{ audio: true, video: VIDEO_HD }]);
    expect(argOf(reqs(env.socket, "call:accept")[0])).toEqual({ call: CALL });
    expect(argOf(reqs(env.socket, "call:state")[0])).toEqual({
      call: CALL,
      mic: true,
      cam: true,
      screen: false,
    });
    expect(env.store.get().active).toMatchObject({ call: CALL, mic: true, cam: true });

    await push(env.socket, pair());
    const peer = env.peers[0] as FakePeer;
    expect(peer.iceServers).toEqual([{ urls: "stun:stun.example.org:3478" }]);
    expect(peer.list.map((t) => [t.kind, t.direction])).toEqual([
      ["audio", "sendrecv"],
      ["video", "sendrecv"],
    ]);
    expect(peer.local).toEqual([{ type: "offer", sdp: "offer-sdp" }]);
    expect(argOf(reqs(env.socket, "call:signal")[0])).toEqual({
      call: CALL,
      sess: SESS,
      payload: { type: "offer", sdp: "offer-sdp" },
    });

    // ICE before the answer is queued, then applied once it lands.
    const cand = { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 };
    await push(env.socket, signalEvent({ type: "ice", candidate: cand }));
    expect(peer.ice).toEqual([]);
    await push(env.socket, signalEvent({ type: "answer", sdp: SDP }));
    expect(peer.remote).toEqual([{ type: "answer", sdp: SDP }]);
    expect(peer.ice).toEqual([cand]);

    peer.fireState("connected");
    const remote = stream([track("video")]);
    peer.fireTrack(track("video"), remote);
    expect(env.store.get().active?.peers).toEqual([
      { login: "gaber", url: remote.toURL(), state: "connected" },
    ]);
  });

  it("as answerer, answers the offer with its tracks and the offer's session", async () => {
    const env = await inCall();
    await push(env.socket, pair({ offerer: false, sess: undefined }));
    const peer = env.peers[0] as FakePeer;
    expect(peer.local).toEqual([]);
    await push(env.socket, signalEvent({ type: "offer", sdp: SDP }));
    expect(peer.remote).toEqual([{ type: "offer", sdp: SDP }]);
    expect(peer.list.every((t) => t.direction === "sendrecv" && t.track)).toBe(true);
    expect(argOf(reqs(env.socket, "call:signal")[0])).toEqual({
      call: CALL,
      sess: SESS,
      payload: { type: "answer", sdp: "answer-sdp" },
    });
    // Tracks with no stream ids are gathered into one stream per peer.
    peer.fireTrack(track("audio"), undefined);
    peer.fireTrack(track("video"), undefined);
    const url = env.store.get().active?.peers[0]?.url;
    expect(url).toMatch(/^stream-/);
    expect(env.store.get().active?.peers[0]?.url).toBe(url);
  });

  it("ignores pairing for another device and caps ICE it sends", async () => {
    const env = await inCall();
    await push(env.socket, pair({ owner: OTHER_OWNER }));
    expect(env.peers).toHaveLength(0);
    await push(env.socket, pair());
    const peer = env.peers[0] as FakePeer;
    for (let i = 0; i < MAX_ICE + 5; i++) peer.fireIce(`candidate:${i}`);
    peer.fireIce("");
    await flush();
    const ice = reqs(env.socket, "call:signal").filter(
      (r) => (argOf(r).payload as { type: string }).type === "ice",
    );
    expect(ice).toHaveLength(MAX_ICE);
  });

  it("buffers pairing that arrives while accept is in flight and replays it", async () => {
    const env = await openLoaded();
    await push(env.socket, { type: "update", call: view() });
    const accepting = env.store.accept(CALL);
    await flush();
    await push(env.socket, pair());
    expect(env.peers).toHaveLength(0);
    await answer(env.socket, "call:accept", { ok: true, call: CALL, owner: OWNER });
    await accepting;
    expect(env.peers).toHaveLength(1);
  });

  it("a refused permission shows the error and never sends call:accept", async () => {
    const env = await openLoaded({ deny: true });
    await push(env.socket, { type: "update", call: view({ kind: "audio" }) });
    await env.store.accept(CALL);
    expect(env.store.get().error).toBe("call.err.permissionAudio");
    expect(reqs(env.socket, "call:accept")).toHaveLength(0);
    expect(env.store.get().active).toBeUndefined();
  });

  it("a refused accept stops the tracks it opened", async () => {
    const env = await openLoaded();
    await push(env.socket, { type: "update", call: view() });
    const accepting = env.store.accept(CALL);
    await flush();
    await answer(env.socket, "call:accept", { ok: false, error: "not-owner" });
    await accepting;
    expect(env.store.get().error).toBe("call.err.not-owner");
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
    expect(env.store.get().active).toBeUndefined();
  });

  it("ended stops every track, closes every peer and shows the reason", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    await push(env.socket, { type: "ended", call: CALL, reason: "completed" });
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
    expect(env.peers[0]?.closed).toBe(true);
    expect(env.store.get().active).toBeUndefined();
    expect(env.store.get().banner).toBe("call.end.completed");
    env.timers.at(-1)?.();
    expect(env.store.get().banner).toBeUndefined();
  });

  it("hangup tears down and sends call:hangup", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    env.store.hangup();
    await flush();
    expect(argOf(reqs(env.socket, "call:hangup")[0])).toEqual({ call: CALL });
    expect(env.peers[0]?.closed).toBe(true);
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
  });

  it("going to the background hangs up and stops the media; 'inactive' does not", async () => {
    const env = await inCall();
    env.appState.fire("inactive");
    expect(env.store.get().active).toBeDefined();
    env.appState.fire("background");
    await flush();
    expect(reqs(env.socket, "call:hangup")).toHaveLength(1);
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
    expect(socketHas(env.socket, '"drop"')).toBe(true);
  });

  it("keeps the call in the background while the screen is shared", async () => {
    const env = await inCall({ screen: true });
    await push(env.socket, pair());
    const sharing = env.store.toggleScreen();
    await flush();
    await answer(env.socket, "call:state", { ok: true }, reqs(env.socket, "call:state").length - 1);
    await sharing;
    env.appState.fire("background");
    await flush();
    expect(reqs(env.socket, "call:hangup")).toHaveLength(0);
    expect(env.store.get().active?.screen).toBe(true);
    expect(socketHas(env.socket, '"drop"')).toBe(false);
    // Sharing stopped, the next trip to the background hangs up as before.
    await env.store.toggleScreen();
    env.appState.fire("active");
    env.appState.fire("background");
    await flush();
    expect(reqs(env.socket, "call:hangup")).toHaveLength(1);
  });

  it("closing the screen hangs up", async () => {
    const env = await inCall();
    env.store.close();
    await flush();
    expect(reqs(env.socket, "call:hangup")).toHaveLength(1);
    expect(env.store.get().phase).toBe("idle");
  });

  it("start calls exactly one person with audio only for a voice call", async () => {
    const env = await openLoaded();
    const starting = env.store.start("Gaber", "audio");
    await flush();
    expect(env.opened).toEqual([{ audio: true, video: false }]);
    expect(argOf(reqs(env.socket, "call:start")[0])).toEqual({ logins: ["gaber"], kind: "audio" });
    await answer(env.socket, "call:start", { ok: true, call: CALL, owner: OWNER });
    await starting;
    expect(env.store.get().active?.cam).toBe(false);
  });

  it("mute and camera off send call:state and stop the camera track", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    env.store.toggleMic();
    await env.store.toggleCam();
    await flush();
    const states = reqs(env.socket, "call:state").map(argOf);
    expect(states.at(-2)).toEqual({ call: CALL, mic: false, cam: true, screen: false });
    expect(states.at(-1)).toEqual({ call: CALL, mic: false, cam: false, screen: false });
    const video = env.peers[0]?.list.find((t) => t.kind === "video") as FakeTransceiver;
    expect(video.track).toBeNull();
    expect(env.streams[0]!.getAudioTracks()[0]!.enabled).toBe(false);
  });

  it("drops to 360p once the call has three people (two remote peers)", async () => {
    const env = await inCall();
    await push(env.socket, pair({ peers: 1 }));
    const cam = env.streams[0]?.getVideoTracks()[0] as FakeTrack;
    expect(cam.constraints).toEqual([]);
    await push(env.socket, pair({ peers: 2, with: "carol" }));
    expect(cam.constraints).toEqual([VIDEO_LOW]);
  });

  it("sends a heartbeat every 10 s and drops the media when the laptop forgot the call", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    const n = reqs(env.socket, "call:state").length;
    env.timers.at(-1)?.();
    await flush();
    expect(reqs(env.socket, "call:state")).toHaveLength(n + 1);
    // Re-armed for the next beat.
    env.timers.at(-1)?.();
    await flush();
    expect(reqs(env.socket, "call:state")).toHaveLength(n + 2);
    await answer(env.socket, "call:state", { ok: false, error: "unknown-call" }, n + 1);
    expect(env.store.get().active).toBeUndefined();
    expect(env.peers[0]?.closed).toBe(true);
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
    expect(env.store.get().banner).toBe("call.end.lost");
  });

  it("confirms the live call on heartbeat replies, its events and a re-sync — not on a refusal", async () => {
    const env = await inCall();
    const start = env.confirmed.n;
    await push(env.socket, pair());
    expect(env.confirmed.n).toBe(start + 1);
    // Another call's event is no confirmation of ours.
    await push(env.socket, { type: "update", call: view({ call: "c".repeat(22) }) });
    expect(env.confirmed.n).toBe(start + 1);
    env.timers.at(-1)?.();
    await flush();
    await answer(env.socket, "call:state", { ok: true }, reqs(env.socket, "call:state").length - 1);
    expect(env.confirmed.n).toBe(start + 2);
    env.timers.at(-1)?.();
    await flush();
    await answer(
      env.socket,
      "call:state",
      { ok: false, error: "unknown-call" },
      reqs(env.socket, "call:state").length - 1,
    );
    expect(env.confirmed.n).toBe(start + 2);
    expect(env.store.get().active).toBeUndefined();
  });

  it("hangs up through the before-lock hook while the bridge is still open", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    expect(env.beforeLock.size).toBe(1);
    for (const fn of env.beforeLock) fn();
    env.client.lock();
    await flush();
    expect(reqs(env.socket, "call:hangup").map(argOf)).toEqual([{ call: CALL }]);
    expect(env.store.get().active).toBeUndefined();
    env.store.close();
    expect(env.beforeLock.size).toBe(0);
  });

  it("a dropped bridge gets a 10 s grace before the media goes; a lost beat meanwhile is not the end", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    // A heartbeat in flight when the socket drops is rejected offline: the grace decides.
    env.timers.at(-1)?.();
    await flush();
    env.socket.emit({ kind: "close", code: 1006, reason: "drop" });
    await flush();
    expect(env.store.get().active).toBeDefined();
    expect(env.peers[0]?.closed).toBe(false);
    env.timers.at(-1)?.(); // the grace runs out
    await flush();
    expect(env.store.get().active).toBeUndefined();
    expect(env.peers[0]?.closed).toBe(true);
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
    expect(env.store.get().banner).toBe("call.end.lost");
  });

  it("drops the media at once when the phone is unpaired", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    env.socket.emit({ kind: "close", code: 4401, reason: "revoked" });
    await flush();
    expect(env.client.state()).toBe("unpaired");
    expect(env.store.get().active).toBeUndefined();
    expect(env.peers[0]?.closed).toBe(true);
  });

  it("a locked connection is not a lost bridge: the call stays and resyncs on unlock", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    env.client.lock();
    await flush();
    expect(env.store.get().active).toBeDefined();
    expect(env.timers.at(-1)).toBeDefined();
    const n = reqs(env.socket, "call:status").length;
    env.client.unlock();
    await flush();
    expect(reqs(env.socket, "call:status")).toHaveLength(n + 1);
  });

  it("back within the grace: the call stays, re-syncs, and asks for the pairs it missed", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    const grace = () => env.timers.at(-1);
    const socket = reconnect(env);
    const pending = grace();
    await flush();
    const joined = view({
      members: ["carol", "gaber", "me"],
      status: { carol: "joined", gaber: "joined", me: "joined" },
      phase: "connected",
      owner: OWNER,
    });
    await answer(socket, "call:status", { ...STATUS, calls: [joined] });
    await answer(socket, "collab:contacts", [CONTACT]);
    pending?.(); // cancelled by the reconnect
    expect(env.store.get().active).toBeDefined();
    const repair = reqs(socket, "call:state").map(argOf).at(-1);
    expect(repair).toEqual({ call: CALL, mic: true, cam: true, screen: false, repair: ["carol"] });
    // The re-pushed pair arrives; a repair for a peer we already have is ignored.
    await push(socket, pair({ with: "carol", repair: true, peers: 2 }));
    await push(socket, pair({ repair: true }));
    expect(env.peers).toHaveLength(2);
    expect(env.peers[0]?.closed).toBe(false);
  });

  it("a call that ended while the bridge was down is dropped on resync", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    const socket = reconnect(env);
    await flush();
    await answer(socket, "call:status", STATUS);
    await answer(socket, "collab:contacts", [CONTACT]);
    expect(env.store.get().active).toBeUndefined();
    expect(env.peers[0]?.closed).toBe(true);
    expect(env.store.get().banner).toBe("call.end.lost");
  });

  it("keeps call:event on the wire through a backgrounded screen share and resyncs on resume", async () => {
    const env = await inCall({ screen: true });
    await push(env.socket, pair());
    expect(env.callActive).toEqual([true]);
    const sharing = env.store.toggleScreen();
    await flush();
    await answer(env.socket, "call:state", { ok: true }, reqs(env.socket, "call:state").length - 1);
    await sharing;
    env.appState.fire("background");
    env.client.setAppActive(false);
    await flush();
    expect(socketHas(env.socket, '"drop"')).toBe(false);
    // Signals still arrive and heartbeats still go out.
    await push(env.socket, { type: "unpair", call: CALL, owner: OWNER, with: "gaber" });
    expect(env.peers[0]?.closed).toBe(true);
    const n = reqs(env.socket, "call:status").length;
    env.client.setAppActive(true);
    env.appState.fire("active");
    await flush();
    expect(reqs(env.socket, "call:status")).toHaveLength(n + 1);
    env.store.hangup();
    expect(env.callActive).toEqual([true, false]);
    env.client.setAppActive(false);
    expect(socketHas(env.socket, '"drop"')).toBe(true);
  });

  it("reports a failed or closed peer connection, but not one it closed itself", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    const peer = env.peers[0] as FakePeer;
    peer.fireState("failed");
    await flush();
    expect(argOf(reqs(env.socket, "call:signal").at(-1))).toEqual({
      call: CALL,
      sess: SESS,
      payload: { type: "state", state: "failed" },
    });
    expect(env.store.get().active?.peers[0]?.state).toBe("failed");
    const n = reqs(env.socket, "call:signal").length;
    await push(env.socket, { type: "unpair", call: CALL, owner: OWNER, with: "gaber" });
    peer.fireState("closed");
    await flush();
    expect(reqs(env.socket, "call:signal")).toHaveLength(n);
  });

  it("lists a call another device holds and can hang it up", async () => {
    const env = await openLoaded(
      {},
      {
        ...STATUS,
        calls: [
          view({
            owner: OTHER_OWNER,
            phase: "connected",
            status: { gaber: "joined", me: "joined" },
          }),
        ],
      },
    );
    expect(env.store.get().elsewhere).toEqual([{ call: CALL, members: ["gaber"] }]);
    const hanging = env.store.hangupCall(CALL);
    await flush();
    expect(argOf(reqs(env.socket, "call:hangup")[0])).toEqual({ call: CALL });
    await answer(env.socket, "call:hangup", { ok: true });
    await hanging;
    await push(env.socket, { type: "ended", call: CALL, reason: "completed" });
    expect(env.store.get().elsewhere).toEqual([]);
  });

  it("screen share is a no-op where unsupported (iOS without the extension)", async () => {
    const env = await inCall({ screen: false });
    await env.store.toggleScreen();
    expect(env.store.get().active?.screen).toBe(false);
    expect(env.store.get().canShareScreen).toBe(false);
  });

  it("Android screen share replaces the video track, and screen-busy stops it", async () => {
    const env = await inCall({ screen: true });
    await push(env.socket, pair());
    const sharing = env.store.toggleScreen();
    await flush();
    const n = reqs(env.socket, "call:state").length;
    await answer(env.socket, "call:state", { ok: false, error: "screen-busy" }, n - 1);
    await sharing;
    expect(env.store.get().error).toBe("call.err.screen-busy");
    const screen = env.streams[1]?.tracks[0] as FakeTrack;
    expect(screen.stopped).toBe(true);

    const again = env.store.toggleScreen();
    await flush();
    await answer(env.socket, "call:state", { ok: true }, reqs(env.socket, "call:state").length - 1);
    await again;
    const shared = env.streams[2]?.tracks[0] as FakeTrack;
    const video = env.peers[0]?.list.find((t) => t.kind === "video") as FakeTransceiver;
    expect(video.track).toBe(shared);
    expect(env.store.get().active?.screen).toBe(true);
    // The OS ending the capture restores the camera.
    env.ended.get(shared)?.();
    expect(video.track).toBe(env.streams[0]?.getVideoTracks()[0]);
  });

  it("a share request the call host never answered says so, not that someone else shares", async () => {
    const env = await inCall({ screen: true });
    await push(env.socket, pair());
    const sharing = env.store.toggleScreen();
    await flush();
    const n = reqs(env.socket, "call:state").length;
    await answer(env.socket, "call:state", { ok: false, error: "share-unreachable" }, n - 1);
    await sharing;
    expect(env.store.get().error).toBe("call.err.share-unreachable");
  });

  it("setDnd stores the laptop's answer", async () => {
    const env = await openLoaded();
    const setting = env.store.setDnd(true);
    await flush();
    expect(argOf(reqs(env.socket, "call:setDnd")[0])).toEqual({ on: true });
    await answer(env.socket, "call:setDnd", { ...STATUS, dnd: true });
    await setting;
    expect(env.store.get().dnd).toBe(true);
  });
});

function socketHas(socket: FakeSocket, needle: string): boolean {
  return socket.sent.some((s) => s.includes(needle) && s.includes("call:event"));
}

describe("moving a call between my own devices", () => {
  const held = (over: Record<string, unknown> = {}) =>
    view({
      owner: OTHER_OWNER,
      device: "desktop",
      direction: "out",
      caller: "me",
      phase: "connected",
      status: { gaber: "joined", me: "joined" },
      ...over,
    });
  const HANDOFF_OK = {
    ok: true,
    call: CALL,
    owner: OWNER,
    kind: "video",
    media: { mic: false, cam: true, screen: false },
  };

  it("parses the device and the new events", () => {
    expect(parseCallEvent({ type: "moved", call: CALL, owner: OWNER, to: "phone" })).toEqual({
      type: "moved",
      call: CALL,
      owner: OWNER,
      to: "phone",
    });
    expect(
      parseCallEvent({ type: "moved", call: CALL, owner: OWNER, to: "tablet" }),
    ).toBeUndefined();
    expect(parseCallEvent({ type: "handoff-failed", call: CALL, owner: OWNER })).toBeDefined();
    expect(parseCallEvent({ type: "move-request", call: CALL, to: "phone" })).toBeDefined();
    expect(parseCallEvent({ type: "move-request", call: CALL, to: "x" })).toBeUndefined();
    expect(parseCallEvent({ type: "update", call: held() })).toMatchObject({
      call: { device: "desktop" },
    });
    expect(parseCallEvent({ type: "update", call: held({ device: "watch" }) })).toBeUndefined();
  });

  it("lists the device that holds the call, and Join here asks the laptop, opens media and joins with the carried state", async () => {
    const env = await openLoaded({}, { ...STATUS, calls: [held()] });
    expect(env.store.get().elsewhere).toEqual([
      { call: CALL, members: ["gaber"], device: "desktop" },
    ]);
    const moving = env.store.moveHere(CALL);
    await flush();
    expect(argOf(reqs(env.socket, "call:handoff")[0])).toEqual({ call: CALL });
    await answer(env.socket, "call:handoff", HANDOFF_OK);
    await moving;
    // Camera on, microphone muted: carried over from the laptop.
    expect(env.opened[0]).toMatchObject({ audio: true });
    expect(env.store.get().active).toMatchObject({ call: CALL, mic: false });
    expect(argOf(reqs(env.socket, "call:state").at(-1))).toMatchObject({ mic: false });
    // The pair for the candidate token builds a peer; done goes out once it connects.
    await push(env.socket, pair());
    expect(reqs(env.socket, "call:handoffDone")).toHaveLength(0);
    (env.peers[0] as FakePeer).fireState("connected");
    await flush();
    expect(argOf(reqs(env.socket, "call:handoffDone")[0])).toEqual({ call: CALL, ok: true });
    // ...and only once.
    (env.peers[0] as FakePeer).fireState("connected");
    await flush();
    expect(reqs(env.socket, "call:handoffDone")).toHaveLength(1);
  });

  it("buffers the new device's pair events that arrive while the handoff is in flight", async () => {
    const env = await openLoaded({}, { ...STATUS, calls: [held()] });
    const moving = env.store.moveHere(CALL);
    await flush();
    await push(env.socket, pair());
    expect(env.peers).toHaveLength(0);
    await answer(env.socket, "call:handoff", HANDOFF_OK);
    await moving;
    expect(env.peers).toHaveLength(1);
  });

  it("a refused handoff shows an error and opens no media", async () => {
    const env = await openLoaded({}, { ...STATUS, calls: [held()] });
    const moving = env.store.moveHere(CALL);
    await flush();
    await answer(env.socket, "call:handoff", { ok: false, error: "busy" });
    await moving;
    expect(env.store.get().error).toBe("call.err.handoff");
    expect(env.opened).toHaveLength(0);
    expect(env.store.get().active).toBeUndefined();
  });

  it("refused camera permission tells the laptop to keep the call", async () => {
    const env = await openLoaded({ deny: true }, { ...STATUS, calls: [held()] });
    const moving = env.store.moveHere(CALL);
    await flush();
    await answer(env.socket, "call:handoff", HANDOFF_OK);
    await moving;
    expect(argOf(reqs(env.socket, "call:handoffDone")[0])).toEqual({ call: CALL, ok: false });
  });

  it("gives up after the wait: tells the laptop it failed, lets go, never hangs up", async () => {
    const env = await openLoaded({}, { ...STATUS, calls: [held()] });
    const moving = env.store.moveHere(CALL);
    await flush();
    await answer(env.socket, "call:handoff", HANDOFF_OK);
    await moving;
    await push(env.socket, pair());
    // The handoff timer is the last one armed (after the heartbeat's).
    for (const t of env.timers.splice(0)) t();
    await flush();
    expect(argOf(reqs(env.socket, "call:handoffDone")[0])).toEqual({ call: CALL, ok: false });
    expect(reqs(env.socket, "call:hangup")).toHaveLength(0);
    expect(env.store.get().active).toBeUndefined();
  });

  it("when the call moves to the laptop the phone lets go without hanging up", async () => {
    const env = await inCall();
    await push(env.socket, { type: "moved", call: CALL, owner: OWNER, to: "desktop" });
    expect(reqs(env.socket, "call:hangup")).toHaveLength(0);
    expect(env.store.get().active).toBeUndefined();
    expect(env.store.get().banner).toBe("call.moved.laptop");
    expect(env.streams[0]?.tracks.every((t) => (t as FakeTrack).stopped)).toBe(true);
  });

  it("a handoff-failed event for this phone's token drops it quietly", async () => {
    const env = await openLoaded({}, { ...STATUS, calls: [held()] });
    const moving = env.store.moveHere(CALL);
    await flush();
    await answer(env.socket, "call:handoff", HANDOFF_OK);
    await moving;
    await push(env.socket, { type: "handoff-failed", call: CALL, owner: OWNER });
    expect(env.store.get().active).toBeUndefined();
    expect(env.store.get().error).toBe("call.err.handoff");
    expect(reqs(env.socket, "call:hangup")).toHaveLength(0);
  });

  it("Move to laptop asks the laptop and says so", async () => {
    const env = await inCall();
    env.store.moveToLaptop();
    await flush();
    expect(argOf(reqs(env.socket, "call:moveRequest")[0])).toEqual({ call: CALL });
    await answer(env.socket, "call:moveRequest", { ok: true });
    expect(env.store.get().banner).toBe("call.moved.asked");
  });
});

const extOf = (env: { peers: FakePeer[] }): FakeExt => env.peers[0]?.ext as FakeExt;

describe("phone call extras", () => {
  it("opens the data channel on every peer connection and drops it with the peer", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    const ext = env.peers[0]?.ext as FakeExt;
    expect(ext).toBeDefined();
    ext.msg?.('{"t":"hand","up":true}');
    expect(env.store.extras.get().hands).toEqual(["gaber"]);
    await push(env.socket, { type: "unpair", call: CALL, owner: OWNER, with: "gaber" });
    expect(ext.closed).toBe(true);
    expect(env.store.extras.get().hands).toEqual([]);
  });

  it("answerers open the channel too, and a fake without one still calls", async () => {
    const env = await inCall();
    await push(env.socket, pair({ offerer: false, sess: undefined }));
    expect(env.peers[0]?.ext).toBeDefined();
  });

  it("sends my reaction and hand to the peer and clears everything when the call ends", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    env.store.extras.react("🎉");
    env.store.extras.toggleHand();
    const ext = env.peers[0]?.ext as FakeExt;
    expect(ext.sent.map((m) => JSON.parse(m))).toEqual([
      { t: "react", e: "🎉" },
      { t: "hand", up: true },
    ]);
    env.store.hangup();
    expect(env.store.extras.get().hands).toEqual([]);
    expect(env.store.extras.get().floats).toEqual([]);
  });

  it("lowers my raised hand after sustained speech reported by the stats", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    const peer = env.peers[0] as FakePeer;
    peer.level = 0.5;
    env.store.extras.toggleHand();
    expect(env.store.extras.get().hands).toHaveLength(1);
    // The watch ticks every 250 ms; the tracker needs 1.5 s of speech on the real clock.
    const t0 = Date.now();
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => t0 + skew;
    try {
      for (let i = 0; i < 12; i++) {
        skew += 250;
        for (const fire of env.timers.splice(0)) fire();
        await flush();
      }
    } finally {
      Date.now = realNow;
    }
    expect(env.store.extras.get().hands).toEqual([]);
    expect(JSON.parse((peer.ext as FakeExt).sent.at(-1) as string)).toEqual({
      t: "hand",
      up: false,
    });
  });

  it("asks the laptop to translate a final caption and shows the original when it refuses", async () => {
    const env = await inCall();
    await push(env.socket, pair());
    env.store.captions.setTranslateTo("en");
    env.store.captions.setOn(true);
    extOf(env).msg?.('{"t":"cap","id":1,"final":true,"text":"مرحبا","lang":"ar-EG"}');
    await flush();
    expect(argOf(reqs(env.socket, "call:translate")[0])).toEqual({
      text: "مرحبا",
      from: "ar",
      to: "en",
    });
    await answer(env.socket, "call:translate", { ok: true, text: "Hello" });
    expect(env.store.captions.get().translations["gaber:1"]).toBe("Hello");
    extOf(env).msg?.('{"t":"cap","id":2,"final":true,"text":"شكرا","lang":"ar-EG"}');
    await flush();
    await answer(env.socket, "call:translate", { ok: false, reason: "unavailable" }, 1);
    expect(env.store.captions.get().translations["gaber:2"]).toBeUndefined();
  });

  it("flips the camera through the track", async () => {
    const env = await inCall();
    const cam = env.streams[0]?.getVideoTracks()[0] as RtcTrack;
    const flip = { n: 0 };
    cam._switchCamera = () => {
      flip.n++;
    };
    env.store.flipCamera();
    expect(flip.n).toBe(1);
  });

  it("muting the mic stops my captions", async () => {
    const stops = { n: 0, starts: 0 };
    const env = await inCall(
      {},
      {
        recognizer: {
          start: async () => {
            stops.starts++;
          },
          stop: () => {
            stops.n++;
          },
        },
      },
    );
    env.store.captions.setOn(true);
    await flush();
    expect(stops.starts).toBe(1);
    env.store.toggleMic();
    expect(stops.n).toBeGreaterThan(0);
  });
});

describe("picture-in-picture", () => {
  function pipFake(inPip: boolean) {
    const state = { inPip, armed: [] as boolean[], listeners: new Set<(v: boolean) => void>() };
    return {
      state,
      pip: {
        available: () => true,
        arm: (on: boolean) => state.armed.push(on),
        isInPip: () => state.inPip,
        onChange: (fn: (v: boolean) => void) => {
          state.listeners.add(fn);
          return () => state.listeners.delete(fn);
        },
      },
    };
  }

  it("arms while a call is live and disarms at its end", async () => {
    const p = pipFake(false);
    const env = await inCall({}, { pip: p.pip });
    expect(p.state.armed).toEqual([true]);
    env.store.hangup();
    expect(p.state.armed).toEqual([true, false]);
  });

  it("keeps the call when leaving the app puts it into the floating window", async () => {
    const p = pipFake(true);
    const env = await inCall({}, { pip: p.pip });
    env.appState.fire("background");
    for (const fire of env.timers.splice(0)) fire();
    await flush();
    expect(env.store.get().active).toBeDefined();
    expect(reqs(env.socket, "call:hangup")).toHaveLength(0);
  });

  it("hangs up when the system did not enter picture-in-picture", async () => {
    const p = pipFake(false);
    const env = await inCall({}, { pip: p.pip });
    env.appState.fire("background");
    for (const fire of env.timers.splice(0)) fire();
    await flush();
    expect(env.store.get().active).toBeUndefined();
  });

  it("hangs up when the floating window is closed instead of expanded", async () => {
    const p = pipFake(true);
    const env = await inCall({}, { pip: p.pip });
    env.appState.fire("background");
    for (const fire of env.timers.splice(0)) fire();
    for (const fn of p.state.listeners) fn(false);
    await flush();
    expect(env.store.get().active).toBeUndefined();
  });

  it("coming back to the app cancels the pending check", async () => {
    const p = pipFake(false);
    const env = await inCall({}, { pip: p.pip });
    env.appState.fire("background");
    env.appState.fire("active");
    for (const fire of env.timers.splice(0)) fire();
    await flush();
    expect(env.store.get().active).toBeDefined();
  });
});
