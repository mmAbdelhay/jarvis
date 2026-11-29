import type { CallEndReason, CallKind, IceCandidate } from "@jarvis/core";
import type { ScreenSource } from "../src/call-media.js";
import type { CallError, CallEvent, CallView } from "../src/core/collab-calls.js";
import type { RendererApi } from "../src/ipc.js";

// B2: the desktop's half of a call. Media runs here, in the renderer: one
// RTCPeerConnection per other participant (a full mesh of up to 4). The
// signaling goes through this laptop's daemon (call:* channels), which signs
// and checks every DTLS fingerprint; this module only ever sees verified SDP.
//
// Rules this file keeps:
// - The camera, microphone and screen are opened only from a click handler,
//   right after call:armMedia (the main process refuses them otherwise).
// - Hanging up, the call ending and the window closing stop every track.
// - Everything from the network is rendered with textContent.
// - Pair/signal events carry an owner token; only the device that accepted
//   or started the call acts on them, so the phone and the desktop never
//   both answer.

type Api = Pick<
  RendererApi,
  | "callStart"
  | "callAccept"
  | "callDecline"
  | "callHangup"
  | "callSignal"
  | "callState"
  | "callArmMedia"
  | "callScreenSources"
  | "callPickScreen"
  | "onCall"
>;

export type CallDevices = {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  getDisplayMedia(options: DisplayMediaStreamOptions): Promise<MediaStream>;
};

export type CallWindowDeps = {
  api: Api;
  devices: CallDevices;
  createPeer(config: RTCConfiguration): RTCPeerConnection;
  /** Where "pagehide"/"beforeunload" fire: the window. */
  host: Pick<EventTarget, "addEventListener" | "removeEventListener">;
};

export type CallWindow = {
  /** Places a call; call it from a click handler. */
  start(logins: string[], kind: CallKind): Promise<void>;
  dispose(): void;
};

/** R-B2-2: 720p/30 by default, 360p once the mesh has 3 or more peers. */
export const VIDEO_HD = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
} as const;
export const VIDEO_LOW = {
  width: { ideal: 640 },
  height: { ideal: 360 },
  frameRate: { ideal: 30, max: 30 },
} as const;
const LOW_AT_PEERS = 3;
/** The daemon's own cap per session; sending more would only be refused. */
const MAX_ICE = 64;
const MAX_BUFFERED = 64;
const BANNER_MS = 5_000;

const END_COPY: Record<CallEndReason, string> = {
  completed: "Call ended",
  cancelled: "Call cancelled",
  declined: "Call declined",
  missed: "Missed call",
  "no-answer": "No answer",
  busy: "Busy — they're on another call",
  failed: "Call failed — the connection couldn't be verified",
};

const ERROR_COPY: Record<CallError, string> = {
  "not-signed-in": "Sign in to GitHub in Collaboration settings to make calls.",
  "not-a-contact": "That person is not an active contact.",
  busy: "You're already in a call.",
  "unknown-call": "That call has ended.",
  "not-owner": "This call is answered on another device.",
  "bad-state": "That call can't be answered any more.",
  "unknown-session": "The connection was reset; try again.",
  "bad-sdp": "The connection couldn't be set up.",
  "ice-limit": "The connection couldn't be set up.",
  "screen-busy": "Someone else is sharing their screen.",
};

const PERMISSION_COPY =
  "Jarvis can't use the camera or microphone. Allow it in your system's privacy settings and try again.";
const PERMISSION_COPY_AUDIO =
  "Jarvis can't use the microphone. Allow it in your system's privacy settings and try again.";

type Peer = {
  with: string;
  offerer: boolean;
  sess?: string;
  pc: RTCPeerConnection;
  remoteSet: boolean;
  pendingIce: IceCandidate[];
  sentIce: number;
  /** Signals for one peer are applied strictly in order. */
  chain: Promise<void>;
  video: HTMLVideoElement;
  failed: boolean;
};

type Active = { call: string; owner: string; kind: CallKind };

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function candidateOf(c: RTCIceCandidate): IceCandidate {
  return {
    candidate: c.candidate,
    sdpMid: c.sdpMid ?? null,
    sdpMLineIndex: c.sdpMLineIndex ?? null,
    ...(c.usernameFragment ? { usernameFragment: c.usernameFragment } : {}),
  };
}

const noop = (): void => {};

export function createCallWindow(root: HTMLElement, deps: CallWindowDeps): CallWindow {
  const { api, devices } = deps;
  const views = new Map<string, CallView>();
  const peers = new Map<string, Peer>();
  let active: Active | undefined;
  /** Accept/start calls in flight; pairing events are held until they resolve. */
  let pending = 0;
  let buffered: CallEvent[] = [];
  let local: MediaStream | undefined;
  let camTrack: MediaStreamTrack | undefined;
  let screenTrack: MediaStreamTrack | undefined;
  let mic = false;
  let cam = false;
  let low = false;
  let picker: ScreenSource[] | undefined;
  let error: string | undefined;
  let banner: string | undefined;
  let bannerTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const localVideo = el("video", "call-video call-video--self");
  localVideo.autoplay = true;
  localVideo.muted = true;
  localVideo.playsInline = true;

  const setError = (text: string | undefined): void => {
    error = text;
    render();
  };

  const showBanner = (text: string): void => {
    banner = text;
    if (bannerTimer !== undefined) clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => {
      banner = undefined;
      bannerTimer = undefined;
      render();
    }, BANNER_MS);
  };

  const stopStream = (s: MediaStream | undefined): void => {
    for (const t of s?.getTracks() ?? []) t.stop();
  };

  async function openMedia(audio: boolean, video: boolean): Promise<MediaStream | undefined> {
    const copy = video ? PERMISSION_COPY : PERMISSION_COPY_AUDIO;
    let armed = false;
    try {
      armed = await api.callArmMedia({ audio, video });
    } catch {
      armed = false;
    }
    if (!armed) {
      setError(copy);
      return undefined;
    }
    try {
      return await devices.getUserMedia({
        audio,
        video: video ? (low ? VIDEO_LOW : VIDEO_HD) : false,
      });
    } catch {
      setError(copy);
      return undefined;
    }
  }

  function sendState(): void {
    if (active === undefined) return;
    void api
      .callState({ call: active.call, mic, cam, screen: screenTrack !== undefined })
      .catch(noop);
  }

  function join(call: string, owner: string, kind: CallKind, stream: MediaStream): void {
    local = stream;
    camTrack = stream.getVideoTracks()[0];
    mic = stream.getAudioTracks().length > 0;
    cam = camTrack !== undefined;
    localVideo.srcObject = stream;
    active = { call, owner, kind };
    const held = buffered;
    buffered = [];
    for (const e of held) onEvent(e);
    sendState();
  }

  /** Accept or start: media first (from the click), then the daemon call. */
  async function begin(
    kind: CallKind,
    run: () => Promise<{ ok: true; call: string; owner: string } | { ok: false; error: CallError }>,
  ): Promise<void> {
    if (active !== undefined || pending > 0) return;
    pending++;
    error = undefined;
    render();
    try {
      const stream = await openMedia(true, kind === "video");
      if (stream === undefined) return;
      let r: Awaited<ReturnType<typeof run>>;
      try {
        r = await run();
      } catch {
        r = { ok: false, error: "bad-state" };
      }
      if (!r.ok || disposed) {
        stopStream(stream);
        buffered = [];
        if (!r.ok) setError(ERROR_COPY[r.error]);
        return;
      }
      join(r.call, r.owner, kind, stream);
    } finally {
      pending--;
      if (pending === 0) buffered = [];
      render();
    }
  }

  function teardown(): void {
    for (const p of peers.values()) closePeer(p);
    peers.clear();
    stopStream(local);
    camTrack?.stop();
    screenTrack?.stop();
    local = undefined;
    camTrack = undefined;
    screenTrack = undefined;
    localVideo.srcObject = null;
    mic = false;
    cam = false;
    low = false;
    picker = undefined;
    active = undefined;
    buffered = [];
  }

  function hangup(): void {
    if (active === undefined) return;
    const { call } = active;
    teardown();
    render();
    void api.callHangup({ call }).catch(noop);
  }

  function closePeer(p: Peer): void {
    try {
      p.pc.close();
    } catch {
      // Already closed.
    }
    p.video.srcObject = null;
  }

  function videoSenders(pc: RTCPeerConnection): RTCRtpSender[] {
    return pc
      .getTransceivers()
      .filter((t) => t.receiver.track.kind === "video")
      .map((t) => t.sender);
  }

  function sendVideo(track: MediaStreamTrack | null): void {
    for (const p of peers.values()) {
      for (const s of videoSenders(p.pc)) void s.replaceTrack(track).catch(noop);
    }
  }

  function setQuality(count: number): void {
    const want = count >= LOW_AT_PEERS;
    if (want === low) return;
    low = want;
    void camTrack?.applyConstraints(low ? VIDEO_LOW : VIDEO_HD).catch(noop);
  }

  function failPeer(p: Peer): void {
    p.failed = true;
    render();
  }

  function signal(p: Peer, payload: Parameters<Api["callSignal"]>[0]["payload"]): void {
    if (active === undefined || p.sess === undefined) return;
    void api.callSignal({ call: active.call, sess: p.sess, payload }).catch(noop);
  }

  async function flushIce(p: Peer): Promise<void> {
    const queued = p.pendingIce;
    p.pendingIce = [];
    for (const c of queued) await p.pc.addIceCandidate(c);
  }

  function onPair(e: Extract<CallEvent, { type: "pair" }>): void {
    const old = peers.get(e.with);
    if (old !== undefined) closePeer(old);
    const pc = deps.createPeer({ iceServers: e.iceServers });
    const video = el("video", "call-video");
    video.autoplay = true;
    video.playsInline = true;
    const p: Peer = {
      with: e.with,
      offerer: e.offerer,
      ...(e.sess !== undefined ? { sess: e.sess } : {}),
      pc,
      remoteSet: false,
      pendingIce: [],
      sentIce: 0,
      chain: Promise.resolve(),
      video,
      failed: false,
    };
    peers.set(e.with, p);
    pc.onicecandidate = (ev) => {
      const c = ev.candidate;
      if (c === null || c.candidate === "" || p.sentIce >= MAX_ICE) return;
      p.sentIce++;
      signal(p, { type: "ice", candidate: candidateOf(c) });
    };
    // A track with no stream (react-native-webrtc sends no msid on its answer):
    // gather this peer's tracks into one stream of our own.
    let gathered: MediaStream | undefined;
    pc.ontrack = (ev) => {
      let stream = ev.streams[0];
      if (stream === undefined) {
        if (typeof MediaStream === "undefined") return;
        if (gathered === undefined) gathered = new MediaStream([ev.track]);
        else if (!gathered.getTracks().includes(ev.track)) gathered.addTrack(ev.track);
        stream = gathered;
      }
      if (video.srcObject !== stream) video.srcObject = stream;
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") failPeer(p);
      else render();
    };
    setQuality(Math.max(e.peers, peers.size));
    if (e.offerer) {
      const streams = local !== undefined ? [local] : [];
      const audio = local?.getAudioTracks()[0];
      const video = screenTrack ?? camTrack;
      pc.addTransceiver(audio ?? "audio", { direction: "sendrecv", streams });
      pc.addTransceiver(video ?? "video", { direction: "sendrecv", streams });
      p.chain = p.chain
        .then(async () => {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          signal(p, { type: "offer", sdp: offer.sdp ?? "" });
        })
        .catch(() => failPeer(p));
    }
    render();
  }

  async function answer(p: Peer, sdp: string): Promise<void> {
    await p.pc.setRemoteDescription({ type: "offer", sdp });
    p.remoteSet = true;
    const audio = local?.getAudioTracks()[0];
    const video = screenTrack ?? camTrack;
    for (const t of p.pc.getTransceivers()) {
      const kind = t.receiver.track.kind;
      t.direction = "sendrecv";
      const track = kind === "audio" ? audio : kind === "video" ? video : undefined;
      if (track !== undefined) await t.sender.replaceTrack(track);
      if (local !== undefined) t.sender.setStreams?.(local);
    }
    const ans = await p.pc.createAnswer();
    await p.pc.setLocalDescription(ans);
    signal(p, { type: "answer", sdp: ans.sdp ?? "" });
    await flushIce(p);
  }

  function onSignal(e: Extract<CallEvent, { type: "signal" }>): void {
    const p = peers.get(e.from);
    if (p === undefined) return;
    const s = e.signal;
    p.chain = p.chain
      .then(async () => {
        if (s.type === "ice") {
          if (p.sess !== undefined && e.sess !== p.sess) return;
          if (p.remoteSet) await p.pc.addIceCandidate(s.candidate);
          else if (p.pendingIce.length < MAX_ICE) p.pendingIce.push(s.candidate);
        } else if (s.type === "offer") {
          if (p.offerer || p.remoteSet) return;
          p.sess = e.sess;
          await answer(p, s.sdp);
        } else {
          if (!p.offerer || p.remoteSet || e.sess !== p.sess) return;
          await p.pc.setRemoteDescription({ type: "answer", sdp: s.sdp });
          p.remoteSet = true;
          await flushIce(p);
        }
      })
      .catch(() => failPeer(p));
  }

  function onUnpair(e: Extract<CallEvent, { type: "unpair" }>): void {
    const p = peers.get(e.with);
    if (p === undefined) return;
    closePeer(p);
    peers.delete(e.with);
    setQuality(peers.size);
    render();
  }

  function onEvent(e: CallEvent): void {
    if (disposed) return;
    switch (e.type) {
      case "update":
        if (e.call.phase === "ended") views.delete(e.call.call);
        else views.set(e.call.call, e.call);
        render();
        return;
      case "pair":
      case "unpair":
      case "signal":
        if (active === undefined || e.owner !== active.owner || e.call !== active.call) {
          if (pending > 0 && buffered.length < MAX_BUFFERED) buffered.push(e);
          return;
        }
        if (e.type === "pair") onPair(e);
        else if (e.type === "unpair") onUnpair(e);
        else onSignal(e);
        return;
      case "ended":
        views.delete(e.call);
        if (active?.call === e.call) {
          teardown();
          showBanner(END_COPY[e.reason]);
        }
        render();
        return;
      case "history":
        return;
    }
  }

  async function toggleCam(): Promise<void> {
    if (active === undefined) return;
    if (cam && camTrack !== undefined) {
      const t = camTrack;
      t.stop();
      local?.removeTrack(t);
      camTrack = undefined;
      cam = false;
      if (screenTrack === undefined) sendVideo(null);
      sendState();
      render();
      return;
    }
    const s = await openMedia(false, true);
    const t = s?.getVideoTracks()[0];
    if (t === undefined) return;
    if (active === undefined) {
      t.stop();
      return;
    }
    camTrack = t;
    local?.addTrack(t);
    cam = true;
    error = undefined;
    if (screenTrack === undefined) sendVideo(t);
    sendState();
    render();
  }

  function toggleMic(): void {
    const t = local?.getAudioTracks()[0];
    if (t === undefined) return;
    mic = !mic;
    t.enabled = mic;
    sendState();
    render();
  }

  function stopScreen(): void {
    if (screenTrack === undefined) return;
    screenTrack.stop();
    screenTrack = undefined;
    sendVideo(camTrack ?? null);
    sendState();
    render();
  }

  async function openPicker(): Promise<void> {
    if (active === undefined) return;
    if (screenTrack !== undefined) {
      stopScreen();
      return;
    }
    error = undefined;
    try {
      picker = await api.callScreenSources();
    } catch {
      picker = undefined;
      setError("Couldn't list your screens and windows.");
      return;
    }
    render();
  }

  async function pick(id: string): Promise<void> {
    picker = undefined;
    render();
    if (active === undefined) return;
    let ok = false;
    try {
      ok = await api.callPickScreen({ id });
    } catch {
      ok = false;
    }
    let track: MediaStreamTrack | undefined;
    if (ok) {
      try {
        track = (await devices.getDisplayMedia({ video: true, audio: false })).getVideoTracks()[0];
      } catch {
        track = undefined;
      }
    }
    if (track === undefined) {
      setError("Couldn't share that screen. Check screen-recording permission.");
      return;
    }
    if (active === undefined) {
      track.stop();
      return;
    }
    const r = await api
      .callState({ call: active.call, mic, cam, screen: true })
      .catch(() => ({ ok: false as const, error: "bad-state" as const }));
    if (!r.ok) {
      track.stop();
      setError(ERROR_COPY[r.error]);
      return;
    }
    const shared = track;
    screenTrack = shared;
    shared.addEventListener("ended", () => {
      if (screenTrack === shared) stopScreen();
    });
    sendVideo(shared);
    render();
  }

  // ---- rendering (textContent only) ----

  const button = (label: string, onClick: () => void, extra = ""): HTMLButtonElement => {
    const b = el("button", `call-btn${extra}`, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  };

  const others = (v: CallView): string[] => v.members.filter((m) => m !== v.self);

  function incoming(): CallView | undefined {
    for (const v of views.values()) {
      if (v.direction !== "in" || v.phase !== "ringing" || v.owner !== undefined) continue;
      if (v.status[v.self] !== "ringing" || v.call === active?.call) continue;
      return v;
    }
    return undefined;
  }

  function toast(v: CallView): HTMLElement {
    const box = el("div", "call-toast");
    box.setAttribute("role", "alertdialog");
    box.append(el("bdi", "call-toast-title", `@${v.caller} is calling`));
    const rest = others(v).filter((m) => m !== v.caller);
    const kind = v.kind === "video" ? "Video call" : "Voice call";
    box.append(
      el(
        "div",
        "call-note",
        rest.length > 0 ? `${kind} with ${rest.map((m) => `@${m}`).join(", ")}` : kind,
      ),
    );
    const busy = pending > 0 || active !== undefined;
    const accept = button(
      "Accept",
      () => void begin(v.kind, () => api.callAccept({ call: v.call })),
    );
    accept.disabled = busy;
    const decline = button(
      "Decline",
      () => void api.callDecline({ call: v.call }).catch(noop),
      " call-btn--danger",
    );
    const actions = el("div", "call-actions");
    actions.append(accept, decline);
    box.append(actions);
    return box;
  }

  function tile(video: HTMLVideoElement, label: string, note?: string): HTMLElement {
    const t = el("div", "call-tile");
    t.append(video, el("bdi", "call-tile-label", label));
    if (note !== undefined) t.append(el("span", "call-note", note));
    return t;
  }

  function overlay(a: Active): HTMLElement {
    const v = views.get(a.call);
    const box = el("div", "call-overlay");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Call");
    const list = v !== undefined ? others(v) : [];
    box.append(el("bdi", "call-title", list.map((m) => `@${m}`).join(", ")));
    const grid = el("div", "call-grid");
    grid.append(tile(localVideo, "You", screenTrack !== undefined ? "sharing screen" : undefined));
    for (const login of list) {
      const p = peers.get(login);
      const state = v?.status[login];
      if (p !== undefined) {
        const media = v?.media[login];
        const notes = [
          p.failed ? "connection failed" : undefined,
          media?.mic === false ? "muted" : undefined,
          media?.screen === true ? "sharing screen" : undefined,
        ].filter((x): x is string => x !== undefined);
        grid.append(tile(p.video, `@${login}`, notes.length > 0 ? notes.join(" · ") : undefined));
      } else if (state === "ringing") {
        grid.append(el("bdi", "call-member", `@${login} — ringing…`));
      } else if (state === "joined") {
        grid.append(el("bdi", "call-member", `@${login} — connecting…`));
      }
    }
    box.append(grid);
    const controls = el("div", "call-actions");
    controls.append(
      button(mic ? "Mute" : "Unmute", toggleMic),
      button(cam ? "Camera off" : "Camera on", () => void toggleCam()),
      button(screenTrack !== undefined ? "Stop sharing" : "Share screen", () => void openPicker()),
      button("Hang up", hangup, " call-btn--danger"),
    );
    box.append(controls);
    if (picker !== undefined) box.append(pickerBox(picker));
    return box;
  }

  function pickerBox(sources: ScreenSource[]): HTMLElement {
    const box = el("div", "call-picker");
    box.append(el("div", "lbl", "Choose what to share"));
    for (const s of sources) {
      const b = el("button", "call-source");
      b.type = "button";
      b.addEventListener("click", () => void pick(s.id));
      if (s.thumbnail.startsWith("data:image/")) {
        const img = el("img");
        img.src = s.thumbnail;
        img.alt = "";
        b.append(img);
      }
      b.append(document.createTextNode(s.name));
      box.append(b);
    }
    box.append(
      button("Cancel", () => {
        picker = undefined;
        render();
      }),
    );
    return box;
  }

  function render(): void {
    if (disposed) return;
    const children: HTMLElement[] = [];
    if (active !== undefined) children.push(overlay(active));
    else {
      const v = incoming();
      if (v !== undefined) children.push(toast(v));
    }
    if (error !== undefined) children.push(el("div", "call-error", error));
    if (banner !== undefined) children.push(el("div", "call-banner", banner));
    root.replaceChildren(...children);
  }

  const onUnload = (): void => hangup();
  deps.host.addEventListener("pagehide", onUnload);
  deps.host.addEventListener("beforeunload", onUnload);
  api.onCall(onEvent);

  return {
    start: (logins, kind) => begin(kind, () => api.callStart({ logins, kind })),
    dispose() {
      hangup();
      disposed = true;
      if (bannerTimer !== undefined) clearTimeout(bannerTimer);
      deps.host.removeEventListener("pagehide", onUnload);
      deps.host.removeEventListener("beforeunload", onUnload);
      root.replaceChildren();
    },
  };
}
