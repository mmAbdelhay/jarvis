import type { CallKind, IceCandidate } from "@jarvis/core";
import type { ScreenSource } from "../src/call-media.js";
import type { CallError, CallEvent, CallView } from "../src/core/collab-calls.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { EXT_CHANNEL_ID, EXT_CHANNEL_LABEL } from "../src/call-ext.js";
import { type CallAudio, type LevelState, meterBars, nextLevel, SILENT } from "./call-audio.js";
import {
  type BackgroundController,
  type BackgroundEngine,
  browserBackgroundEngine,
  createBackgroundController,
} from "./call-background.js";
import { crossfade, inboundBytes, type LegWatch, watchLeg } from "./call-leg-swap.js";
import { type CallExtras, createCallExtras } from "./call-extras.js";
import { type Captions, createCaptions } from "./call-captions.js";
import {
  type CallWin,
  createPresenter,
  type PresentMode,
  type Presenter,
  readPipPrefs,
} from "./call-popout.js";
import { createPipView } from "./call-pip.js";
import { hasOpenModal } from "./collab-modal.js";
import { icon, type IconName } from "./collab-icons.js";
import { avatar } from "./collab-ui.js";
import { DND_EVENT } from "./dnd.js";
import { hostPlatform } from "./keys.js";
import { setHostedOverlay } from "./views.js";

// B2: the desktop's half of a call. Media runs here, in the renderer: one
// RTCPeerConnection per other participant (a full mesh of up to 4). The
// signaling goes through this laptop's daemon (call:* channels), which signs
// and checks every DTLS fingerprint; this module only ever sees verified SDP.
//
// Rules this file keeps:
// - The camera, microphone and screen are opened only from a click handler,
//   right after call:armMedia, and only while a call is live (the main process
//   refuses them otherwise) — so placing a call starts it first, then opens media.
// - While it holds a call this window sends call:state every 10 s; when that
//   fails (the daemon went away) it drops its media and connections at once.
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
  | "callHandoff"
  | "callHandoffDone"
  | "callMoveRequest"
  | "callArmMedia"
  | "callScreenSources"
  | "callPickScreen"
  | "callCaptionModelStatus"
  | "callCaptionModelDownload"
  | "callCaptionModelCancel"
  | "callCaptionModelDelete"
  | "callTranslateCaption"
  | "onCallCaptionModel"
  | "callStatus"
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
  /** The top-bar pill (`#call-pill`); looked up by id when omitted. */
  pill?: HTMLElement | null;
  /** Holds the native workspace view hidden (views.ts `setHostedOverlay("call", open)`). */
  setHold?: (open: boolean) => void;
  /** Mic levels and the ring/ringback/end tones (call-audio.ts); silent and meterless without it. */
  audio?: CallAudio;
  /** window.open("about:blank", name) for the pop-out and the PiP; null when refused (default: the window's own). */
  openWindow?: (name: string) => CallWin | null;
  /** Whether leaving Jarvis floats the call (default: the saved setting). */
  autoPip?: () => boolean;
  /** The app's route (views.ts): moving to another one minimizes the call to the pill. */
  route?: { current(): string; onChange(listener: (name: string) => void): () => void };
  /** Camera background effects (call-background.ts); the real one where the window supports it. */
  background?: BackgroundEngine | null;
};

export type CallWindow = {
  /** Places a call; call it from a click handler. */
  start(logins: string[], kind: CallKind): Promise<void>;
  /** Main says the app lost or regained the keyboard (picture-in-picture follows it). */
  appFocus(focused: boolean): void;
  /** The pop-out and PiP buttons, callable from elsewhere (tests). */
  popOut(): void;
  pip(): void;
  /** Accept or Decline pressed on an incoming call's native notification (beta 5): the same
   *  as the toast's buttons, for a call that is still ringing here. */
  answer(call: string, action: "accept" | "decline"): void;
  dispose(): void;
};

/** R-B2-2: 720p/30 by default, 360p once the call has 3 or more people (2+ remote peers). */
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
const LOW_AT_PEERS = 2;
/** The daemon ends a call whose owning device has been silent for 30 s. */
const HEARTBEAT_MS = 10_000;
/** The daemon's own cap per session; sending more would only be refused. */
const MAX_ICE = 64;
const MAX_BUFFERED = 64;
const BANNER_MS = 5_000;
/** The new device gives up on a handoff after this long (the daemon's own limit is 15 s). */
const HANDOFF_WAIT_MS = 14_000;
const ERROR_MS = 8_000;

const T = MESSAGES.callUi(PRIMARY_LANGUAGE);
const X = MESSAGES.callExtrasUi(PRIMARY_LANGUAGE);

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
  /** The peer's voice. Never the <video>: while the camera is off its video track has no
   *  frames, and Chromium holds such an element short of playing — the voice with it. */
  audio: HTMLAudioElement;
  failed: boolean;
  /** A replacement leg (a handoff): runs when it takes over from the old one. */
  promote?: () => void;
  watch?: LegWatch;
  /** We closed it ourselves: its "closed" state is not news for the daemon. */
  closing: boolean;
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

/** Starts playback, ignoring a refusal (autoplay, a detached element, jsdom). */
function play(media: HTMLMediaElement): void {
  try {
    const p = media.play() as Promise<void> | undefined;
    if (p !== undefined && typeof p.catch === "function") p.catch(noop);
  } catch {
    // Not implemented here (tests) or refused.
  }
}

/** My own level's key (peers are keyed by login, which never has a NUL). */
const SELF = "\u0000self";

/** What getUserMedia's failure means for the person, by DOMException name. */
function mediaFailure(e: unknown, video: boolean): string {
  const name = (e as { name?: unknown } | null)?.name;
  if (name === "NotFoundError" || name === "OverconstrainedError") return T.noDevice;
  if (name === "NotReadableError" || name === "AbortError") return T.deviceBusy;
  return permissionCopy(video);
}

function permissionCopy(video: boolean): string {
  if (hostPlatform() === "darwin") return video ? T.permissionVideoMac : T.permissionAudioMac;
  return video ? T.permissionVideo : T.permissionAudio;
}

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
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  /** The in-call window is minimized to the top-bar pill. */
  let minimized = false;
  /** When this window joined the live call (the elapsed clock counts from here). */
  let activeSince: number | undefined;
  /** When each ringing call first showed up here (the ringing clock; no clock-skew with the peer). */
  const ringStart = new Map<string, number>();
  /** Calls I declined: gone from the toast at once, whatever the daemon's push says. */
  const declined = new Set<string>();
  let held = false;
  /** Do Not Disturb: no ringtone (the daemon already declines new calls while it is on). */
  let dnd = false;
  /** Each speaker's level (SELF for me); written by the meters, read when painting. */
  const levels = new Map<string, LevelState>();
  const watchers = new Map<string, () => void>();
  const mainDoc = root.ownerDocument;
  /** Where the live call is shown: docked here, popped out, or a picture-in-picture. */
  let mode: PresentMode = "docked";
  const names = (): string => {
    const v = active !== undefined ? views.get(active.call) : undefined;
    return (v !== undefined ? others(v) : []).map((m) => `@${m}`).join(", ");
  };
  const presenter: Presenter = createPresenter({
    root,
    open:
      deps.openWindow ??
      ((name) =>
        typeof window.open === "function"
          ? (window.open("about:blank", name) as CallWin | null)
          : null),
    autoPip: deps.autoPip ?? (() => readPipPrefs().auto),
    inCall: () => active !== undefined,
    title: () => X.popout.windowTitle(names()),
    makePip: () =>
      createPipView(X.pip, {
        speaker: pipSpeaker,
        self: () => ({ stream: local ?? null, showVideo: cam }),
        caption: () => captions.latestCaption(),
        mic: () => mic,
        cam: () => cam,
        labels: {
          mute: T.mute,
          unmute: T.unmute,
          cameraOff: T.cameraOffAction,
          cameraOn: T.cameraOn,
          hangUp: T.hangUp,
        },
        toggleMic,
        toggleCam: () => void toggleCam(),
        hangup: () => hangup(),
        dock: () => presenter.dock(),
      }),
    onChange: (st) => {
      mode = st.mode;
      for (const p of peers.values()) play(p.video);
      play(localVideo);
      render();
    },
    onRefused: () => setError(X.popout.failed),
  });
  /** Whoever is talking now, else whoever spoke last, else the first peer. */
  let lastSpeaker: string | undefined;
  function pipSpeaker():
    | { label: string; stream: MediaStream | null; showVideo: boolean }
    | undefined {
    const live = [...peers.keys()].filter((k) => levelOf(k).speaking);
    const loudest = live.sort((a, b) => levelOf(b).level - levelOf(a).level)[0];
    if (loudest !== undefined) lastSpeaker = loudest;
    const key =
      loudest ??
      (lastSpeaker !== undefined && peers.has(lastSpeaker)
        ? lastSpeaker
        : peers.keys().next().value);
    const p = key === undefined ? undefined : peers.get(key);
    if (p === undefined) return undefined;
    const media = active !== undefined ? views.get(active.call)?.media[p.with] : undefined;
    const shows = media === undefined ? true : media.cam || media.screen;
    return {
      label: `@${p.with}`,
      stream: (p.video.srcObject as MediaStream | null) ?? null,
      showVideo: shows,
    };
  }
  /** Reactions, raised hands and caption segments over the peers' data channels (call-extras.ts). */
  const extras: CallExtras = createCallExtras({
    strings: X,
    render: () => render(),
    onCaption: (login, seg) => captions.receive(login, seg),
    ...(deps.audio !== undefined ? { audio: deps.audio } : {}),
  });
  /** Live captions: my own microphone on-device, everyone's lines, translation (call-captions.ts). */
  const captions: Captions = createCaptions({
    api,
    strings: X.captions,
    broadcast: (m) => extras.broadcast(m),
    mic: () => local?.getAudioTracks()[0],
    micOn: () => mic,
    render: () => render(),
  });
  // The twin harness (scripts/twin-test.mjs) sets <html data-jarvis-twin="1"> and drives the call
  // from here: it injects caption lines instead of downloading the model, and starts calls.
  Object.defineProperty(window, "__jarvisCallDebug", {
    configurable: true,
    get: () =>
      document.documentElement.dataset["jarvisTwin"] === "1"
        ? {
            injectCaption: (c: {
              login: string;
              id: number;
              final: boolean;
              text: string;
              lang: string;
            }) => {
              captions.forceOn();
              captions.receive(c.login, {
                t: "cap",
                id: c.id,
                final: c.final,
                text: c.text,
                lang: c.lang,
              });
            },
            latestCaption: () => captions.latestCaption(),
            start: (logins: string[], kind: CallKind) => handle.start(logins, kind),
            react: (e: string) => extras.react(e),
            hand: () => extras.toggleHand(),
            popOut: () => presenter.popOut(),
            pip: () => presenter.pip(false),
            dock: () => presenter.dock(),
            appFocus: (f: boolean) => presenter.appFocus(f),
            mode: () => mode,
            // Twin harness only: a daemon event as if it had been pushed (e.g. "my phone holds a call").
            inject: (e: CallEvent) => onEvent(e),
          }
        : undefined,
  });
  /** Nodes that follow a level, registered by render() the way clocks are. */
  let meters: { key: string; el: HTMLElement; kind: "bars" | "ring" | "label" }[] = [];
  /** The looping tone now playing. */
  let tone: { kind: "ringtone" | "ringback"; stop: () => void } | undefined;
  /** The peers' <audio> elements live here, outside the re-rendered tree, so they never move. */
  const sinks = el("div");
  sinks.hidden = true;
  mainDoc.body.append(sinks);
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let clocks: { el: HTMLElement; since: number; fmt: (t: string) => string }[] = [];
  const setHold = deps.setHold ?? ((open: boolean) => setHostedOverlay("call", open));
  const pillEl = (): HTMLElement | null =>
    deps.pill !== undefined ? deps.pill : mainDoc.getElementById("call-pill");
  const localVideo = el("video", "call-video call-video--self");
  localVideo.autoplay = true;
  localVideo.muted = true;
  localVideo.playsInline = true;

  // Camera background (call-background.ts): the processed track, when an effect is on, is what
  // goes to the peers and to my own tile; the raw camTrack stays for constraints and stop.
  const bgEngine = deps.background === undefined ? browserBackgroundEngine() : deps.background;
  const bg: BackgroundController | undefined =
    bgEngine === undefined || bgEngine === null
      ? undefined
      : createBackgroundController({
          engine: bgEngine,
          strings: X.bg,
          raw: () => camTrack,
          render: () => render(),
          notice: (text) => setError(text),
          onTrack: () => {
            if (screenTrack === undefined) sendVideo(outgoingCam() ?? null);
            selfView();
          },
        });
  /** What the peers get of my camera: the processed track while an effect is on. */
  function outgoingCam(): MediaStreamTrack | undefined {
    return bg?.track() ?? camTrack;
  }
  function selfView(): void {
    const t = bg?.track();
    localVideo.srcObject =
      t !== undefined && typeof MediaStream !== "undefined"
        ? new MediaStream([t])
        : (local ?? null);
    play(localVideo);
  }

  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  const setError = (text: string | undefined): void => {
    error = text;
    if (errorTimer !== undefined) clearTimeout(errorTimer);
    errorTimer = undefined;
    // An error over the workspace holds the native view hidden, so it must not linger.
    if (text !== undefined) {
      errorTimer = setTimeout(() => {
        errorTimer = undefined;
        error = undefined;
        render();
      }, ERROR_MS);
    }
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
    const copy = permissionCopy(video);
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
    let stream: MediaStream;
    try {
      stream = await devices.getUserMedia({
        audio,
        video: video ? (low ? VIDEO_LOW : VIDEO_HD) : false,
      });
    } catch (e) {
      setError(mediaFailure(e, video));
      return undefined;
    }
    // A voice call must carry a microphone from the start; a stream without one is a failure.
    if (audio && stream.getAudioTracks().length === 0) {
      stopStream(stream);
      setError(T.noDevice);
      return undefined;
    }
    return stream;
  }

  // ---- levels: the meter, the speaking ring, the pill's voice dot ----

  function isMuted(key: string): boolean {
    if (key === SELF) return !mic;
    const v = active !== undefined ? views.get(active.call) : undefined;
    return v?.media[key]?.mic === false;
  }

  function levelOf(key: string): LevelState {
    return isMuted(key) ? SILENT : (levels.get(key) ?? SILENT);
  }

  function watchLevel(key: string, track: MediaStreamTrack | undefined): void {
    unwatch(key);
    if (track === undefined || deps.audio === undefined) return;
    watchers.set(
      key,
      deps.audio.watch(track, (raw) => {
        if (!watchers.has(key)) return;
        const before = levels.get(key) ?? SILENT;
        const next = nextLevel(before, raw, isMuted(key), Date.now());
        levels.set(key, next);
        extras.speech(key, next.speaking);
        if (next.speaking !== before.speaking || meterBars(next.level) !== meterBars(before.level))
          paintLevels(key);
      }),
    );
  }

  function unwatch(key: string): void {
    watchers.get(key)?.();
    watchers.delete(key);
    levels.delete(key);
  }

  /** Writes the level into the registered nodes directly: a render() here would drop focus. */
  function paintLevels(only?: string): void {
    if (mode === "pip") presenter.refresh();
    for (const m of meters) {
      if (only !== undefined && m.key !== only) continue;
      const muted = isMuted(m.key);
      const state = levelOf(m.key);
      if (m.kind === "bars") {
        m.el.dataset["bars"] = String(muted ? 0 : meterBars(state.level));
        m.el.classList.toggle("call-meter--muted", muted);
      } else if (m.kind === "label") {
        m.el.hidden = muted || !state.speaking;
      } else {
        m.el.classList.toggle("call-speaking", !muted && state.speaking);
      }
    }
  }

  /** The four-bar meter for `key` (mine beside the mic button, and in the pill). */
  function meter(key: string, extra = ""): HTMLElement {
    const node = el("span", `call-meter${extra}`);
    node.setAttribute("role", "img");
    const muted = isMuted(key);
    node.setAttribute("aria-label", muted ? T.micOff : T.micLevel);
    for (let i = 0; i < 4; i++) node.append(el("span", "call-meter-bar"));
    meters.push({ key, el: node, kind: "bars" });
    return node;
  }

  /** A node that shows the speaking ring while `key` speaks. */
  function ring<E extends HTMLElement>(key: string, node: E): E {
    meters.push({ key, el: node, kind: "ring" });
    return node;
  }

  // ---- tones ----

  function outgoingRinging(): boolean {
    if (active === undefined) return false;
    const v = views.get(active.call);
    return v?.direction === "out" && v.phase === "ringing" && peers.size === 0;
  }

  function syncTone(): void {
    const want: "ringtone" | "ringback" | undefined =
      active === undefined
        ? pending === 0 && !dnd && incoming() !== undefined
          ? "ringtone"
          : undefined
        : outgoingRinging()
          ? "ringback"
          : undefined;
    if (tone?.kind === want) return;
    tone?.stop();
    tone = undefined;
    if (want !== undefined && deps.audio !== undefined && !disposed)
      tone = { kind: want, stop: deps.audio.loop(want) };
  }

  function endCue(): void {
    deps.audio?.cue("end");
  }

  function sendState(): void {
    if (active === undefined) return;
    void api
      .callState({ call: active.call, mic, cam, screen: screenTrack !== undefined })
      .catch(noop);
  }

  /** The daemon is gone or no longer knows our call: drop the media and connections now. */
  function lost(): void {
    if (active === undefined) return;
    teardown();
    endCue();
    showBanner(T.lost);
    render();
  }

  /** The call this window owns, from the moment the daemon created it (media may follow). */
  let beatCall: string | undefined;

  function startHeartbeat(call: string): void {
    if (beatCall === call && heartbeat !== undefined) return;
    stopHeartbeat();
    beatCall = call;
    heartbeat = setInterval(beat, HEARTBEAT_MS);
  }

  function stopHeartbeat(): void {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    heartbeat = undefined;
    beatCall = undefined;
  }

  function beat(): void {
    const id = beatCall;
    if (id === undefined) return;
    const a = active;
    api
      .callState({ call: id, mic, cam, screen: screenTrack !== undefined })
      .then((r) => {
        if (beatCall !== id || active !== a) return;
        if (!r.ok && (r.error === "unknown-call" || r.error === "not-owner")) {
          if (a === undefined) stopHeartbeat();
          else lost();
        }
      })
      .catch(() => {
        if (beatCall !== id || active !== a) return;
        if (a === undefined) stopHeartbeat();
        else lost();
      });
  }

  function join(call: string, owner: string, kind: CallKind, stream: MediaStream): void {
    local = stream;
    camTrack = stream.getVideoTracks()[0];
    mic = stream.getAudioTracks().length > 0;
    cam = camTrack !== undefined;
    localVideo.srcObject = stream;
    active = { call, owner, kind };
    watchLevel(SELF, stream.getAudioTracks()[0]);
    minimized = false;
    activeSince = Date.now();
    const queued = buffered;
    buffered = [];
    for (const e of queued) onEvent(e);
    startHeartbeat(call);
    sendState();
    if (camTrack !== undefined) void bg?.attach();
  }

  // ---- moving a call between my own devices (core/collab/call-handoff.ts) ----

  /** The handoff this window is completing: it reports done once every leg is connected. */
  let handoff: { call: string; expect: number; timer: ReturnType<typeof setTimeout> } | undefined;

  function finishHandoff(ok: boolean): void {
    const h = handoff;
    if (h === undefined) return;
    clearTimeout(h.timer);
    handoff = undefined;
    void api.callHandoffDone({ call: h.call, ok }).catch(noop);
  }

  /** Every leg of the moved call is connected: the daemon may move the call here. */
  function checkHandoff(): void {
    const h = handoff;
    if (h === undefined || active?.call !== h.call) return;
    const all = [...peers.values()];
    if (all.length >= h.expect && all.every((p) => p.pc.connectionState === "connected")) {
      finishHandoff(true);
    }
  }

  /** "Join here": take a live call that my other device holds. Media opens after the daemon
   *  starts the handoff (it tells us what to carry over); the daemon falls back after 15 s. */
  async function moveHere(v: CallView): Promise<void> {
    if (active !== undefined || pending > 0 || disposed) return;
    pending++;
    error = undefined;
    render();
    let stream: MediaStream | undefined;
    try {
      const r = await api.callHandoff({ call: v.call }).catch(() => undefined);
      if (r === undefined || !r.ok) {
        buffered = [];
        setError(X.handoff.failed);
        return;
      }
      stream = await openMedia(true, r.media.cam);
      if (stream === undefined || disposed) {
        stopStream(stream);
        buffered = [];
        void api.callHandoffDone({ call: v.call, ok: false }).catch(noop);
        return;
      }
      handoff = {
        call: v.call,
        expect: others(v).filter((m) => v.status[m] === "joined").length,
        timer: setTimeout(() => {
          // Never connected: let go of what we opened; the other device keeps the call.
          if (handoff?.call !== v.call) return;
          finishHandoff(false);
          if (active?.call === v.call) {
            teardown();
            setError(X.handoff.failed);
          }
        }, HANDOFF_WAIT_MS),
      };
      join(r.call, r.owner, r.kind, stream);
      // The state the other device had: a muted microphone stays muted.
      if (!r.media.mic) {
        const t = local?.getAudioTracks()[0];
        if (t !== undefined) {
          t.enabled = false;
          mic = false;
          sendState();
        }
      }
      checkHandoff();
    } finally {
      pending--;
      if (pending === 0) buffered = [];
      render();
    }
  }

  type Run = () => Promise<
    { ok: true; call: string; owner: string } | { ok: false; error: CallError }
  >;

  async function daemonCall(run: Run): Promise<Awaited<ReturnType<Run>>> {
    try {
      return await run();
    } catch {
      return { ok: false, error: "bad-state" };
    }
  }

  /**
   * Accept: media first (from the click; the ringing call is already live), then accept.
   * Start: the call first (media may only be armed while one is live), then media; a refused
   * camera or microphone hangs the new call up.
   */
  async function begin(kind: CallKind, run: Run, mediaFirst: boolean): Promise<void> {
    if (active !== undefined || pending > 0) return;
    pending++;
    error = undefined;
    render();
    try {
      if (mediaFirst) {
        const stream = await openMedia(true, kind === "video");
        if (stream === undefined) return;
        const r = await daemonCall(run);
        if (!r.ok || disposed) {
          stopStream(stream);
          buffered = [];
          if (!r.ok) setError(T.errors[r.error]);
          return;
        }
        join(r.call, r.owner, kind, stream);
        return;
      }
      const r = await daemonCall(run);
      if (!r.ok) {
        buffered = [];
        setError(T.errors[r.error]);
        return;
      }
      // The call exists now: the daemon's liveness check starts once it connects, which may
      // happen while the user is still in the camera/microphone prompt.
      if (!disposed) startHeartbeat(r.call);
      const stream = disposed ? undefined : await openMedia(true, kind === "video");
      if (stream === undefined || disposed) {
        stopStream(stream);
        stopHeartbeat();
        buffered = [];
        void api.callHangup({ call: r.call }).catch(noop);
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
    stopHeartbeat();
    for (const login of [...staging.keys()]) dropStaged(login);
    for (const p of peers.values()) closePeer(p);
    peers.clear();
    stopStream(local);
    camTrack?.stop();
    screenTrack?.stop();
    local = undefined;
    camTrack = undefined;
    screenTrack = undefined;
    localVideo.srcObject = null;
    for (const key of [...watchers.keys()]) unwatch(key);
    levels.clear();
    extras.reset();
    captions.reset();
    presenter.callEnded();
    bg?.detach();
    mic = false;
    cam = false;
    low = false;
    picker = undefined;
    active = undefined;
    minimized = false;
    activeSince = undefined;
    buffered = [];
  }

  function hangup(cue = true): void {
    if (active === undefined) return;
    const { call } = active;
    teardown();
    if (cue) endCue();
    render();
    void api.callHangup({ call }).catch(noop);
  }

  /**
   * Make-before-break: a replacement leg for a person (their other device took the call over) is
   * built beside the old one, here, and only takes its place once media flows (call-leg-swap.ts).
   */
  const staging = new Map<string, Peer>();

  function dropStaged(login: string): void {
    const s = staging.get(login);
    if (s === undefined) return;
    staging.delete(login);
    s.watch?.stop();
    closePeer(s, true);
  }

  function closePeer(p: Peer, keepShared = false): void {
    p.closing = true;
    p.watch?.stop();
    try {
      p.pc.close();
    } catch {
      // Already closed.
    }
    if (!keepShared) extras.detach(p.with);
    p.video.srcObject = null;
    p.audio.srcObject = null;
    p.audio.remove();
    if (!keepShared && watchers.has(p.with)) unwatch(p.with);
  }

  /** The staged leg flows: cross-fade the voices, switch the picture, close the old leg. */
  function promoteStaged(p: Peer): void {
    if (staging.get(p.with) !== p) return;
    staging.delete(p.with);
    const old = peers.get(p.with);
    peers.set(p.with, p);
    p.promote?.();
    const track = (p.audio.srcObject as MediaStream | null)?.getAudioTracks?.()[0];
    if (track !== undefined) watchLevel(p.with, track);
    play(p.video);
    const finish = (): void => {
      if (old !== undefined) closePeer(old, true);
      p.audio.volume = 1;
    };
    if (old !== undefined) crossfade(old.audio, p.audio, finish);
    else finish();
    render();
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
    dropStaged(e.with);
    // A handoff leg replaces a working one without a gap; anything else replaces it at once.
    const replace = e.handoff === true && old !== undefined && !old.failed;
    if (old !== undefined && !replace) closePeer(old);
    const pc = deps.createPeer({ iceServers: e.iceServers });
    const video = el("video", "call-video");
    video.autoplay = true;
    video.playsInline = true;
    // Picture only: the voice plays from `audio` below.
    video.muted = true;
    const audio = el("audio");
    audio.autoplay = true;
    sinks.append(audio);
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
      audio,
      failed: false,
      closing: false,
    };
    if (replace) {
      staging.set(e.with, p);
      audio.volume = 0;
    } else peers.set(e.with, p);
    const holds = (): boolean =>
      replace ? staging.get(e.with) === p || peers.get(e.with) === p : peers.get(e.with) === p;
    // The extras channel: negotiated with a fixed id on both sides, so it is in the first offer.
    // A peer that does not create it (the phone) leaves it closed, which only silences the extras.
    if (typeof pc.createDataChannel === "function") {
      try {
        const channel = pc.createDataChannel(EXT_CHANNEL_LABEL, {
          negotiated: true,
          id: EXT_CHANNEL_ID,
        });
        if (replace) p.promote = () => extras.attach(e.with, channel);
        else extras.attach(e.with, channel);
      } catch {
        // No data channels here: calls work without the extras.
      }
    }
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
      if (ev.track.kind === "audio") {
        // The voice on its own stream: it plays whether or not any video frame ever arrives.
        audio.srcObject = typeof MediaStream === "undefined" ? stream : new MediaStream([ev.track]);
        play(audio);
        if (peers.get(p.with) === p) watchLevel(p.with, ev.track);
      }
      ev.track.addEventListener?.("unmute", () => p.watch?.unmuted());
    };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      // While a replacement leg is being built the old one may die (its device let go): that is
      // not news for the daemon, the new leg is on its way.
      if (
        (state === "failed" || state === "closed") &&
        !p.closing &&
        holds() &&
        !(staging.has(p.with) && staging.get(p.with) !== p)
      ) {
        // Tell the daemon: it drops this peer from the call (a 1:1 ends).
        signal(p, { type: "state", state });
        failPeer(p);
      } else {
        render();
        if (state === "connected") checkHandoff();
      }
    };
    setQuality(Math.max(e.peers, peers.size));
    if (replace) {
      p.watch = watchLeg(
        async () =>
          typeof pc.getStats === "function" ? inboundBytes(await pc.getStats()) : undefined,
        () => promoteStaged(p),
        () => {
          if (staging.get(e.with) === p) dropStaged(e.with);
        },
      );
    }
    if (e.offerer) {
      const streams = local !== undefined ? [local] : [];
      const audio = local?.getAudioTracks()[0];
      const video = screenTrack ?? outgoingCam();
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
    const video = screenTrack ?? outgoingCam();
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
    const cur = peers.get(e.from);
    const staged = staging.get(e.from);
    // Signals of the replacement leg's session go to it; everything else to the live leg.
    const p =
      staged !== undefined &&
      (staged.sess === e.sess || (staged.sess === undefined && cur?.sess !== e.sess))
        ? staged
        : cur;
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
        } else if (s.type === "answer") {
          if (!p.offerer || p.remoteSet || e.sess !== p.sess) return;
          await p.pc.setRemoteDescription({ type: "answer", sdp: s.sdp });
          p.remoteSet = true;
          await flushIce(p);
        }
      })
      .catch(() => failPeer(p));
  }

  function onUnpair(e: Extract<CallEvent, { type: "unpair" }>): void {
    dropStaged(e.with);
    const p = peers.get(e.with);
    if (p === undefined) return;
    closePeer(p);
    peers.delete(e.with);
    setQuality(peers.size);
    render();
  }

  function forget(call: string): void {
    views.delete(call);
    ringStart.delete(call);
    declined.delete(call);
  }

  function onEvent(e: CallEvent): void {
    if (disposed) return;
    switch (e.type) {
      case "update":
        // A push carries no DND flag and DND may change elsewhere (the phone): re-read it.
        readDnd();
        if (e.call.phase === "ended") forget(e.call.call);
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
        forget(e.call);
        if (active?.call === e.call) {
          teardown();
          endCue();
          showBanner(T.ended[e.reason]);
        }
        render();
        return;
      case "moved":
        // My other device now holds the call: let go of the legs without hanging up.
        if (active !== undefined && e.owner === active.owner) {
          handoff = undefined;
          teardown();
          showBanner(X.handoff.movedTo(e.to));
          render();
        }
        return;
      case "handoff-failed":
        // The move to this window did not complete: the other device keeps the call.
        if (active !== undefined && e.owner === active.owner) {
          if (handoff !== undefined) clearTimeout(handoff.timer);
          handoff = undefined;
          teardown();
          setError(X.handoff.failed);
        }
        return;
      case "move-request":
        // My other device asks this one to take the call: the pill already says "Join here".
        if (e.to === "desktop") readDnd();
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
      bg?.detach();
      selfView();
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
    void bg?.attach();
  }

  function toggleMic(): void {
    const t = local?.getAudioTracks()[0];
    if (t === undefined) return;
    mic = !mic;
    t.enabled = mic;
    if (!mic) levels.set(SELF, SILENT);
    sendState();
    render();
  }

  function stopScreen(): void {
    if (screenTrack === undefined) return;
    screenTrack.stop();
    screenTrack = undefined;
    sendVideo(outgoingCam() ?? null);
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
      const r = await api.callScreenSources();
      if (!r.ok) {
        picker = undefined;
        setError(r.reason === "screen-permission" ? T.screenPermission : T.noScreens);
        return;
      }
      picker = r.sources;
    } catch {
      picker = undefined;
      setError(T.listFailed);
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
      setError(hostPlatform() === "darwin" ? T.screenPermission : T.shareFailedLinux);
      return;
    }
    if (active === undefined) {
      track.stop();
      return;
    }
    const a = active;
    const r = await api
      .callState({ call: a.call, mic, cam, screen: true })
      .catch(() => ({ ok: false as const, error: "bad-state" as const }));
    // The call may have ended (or another begun) while the state was on its way.
    if (active !== a) {
      track.stop();
      return;
    }
    if (!r.ok) {
      track.stop();
      setError(T.errors[r.error]);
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

  const iso = (name: string): string => `⁨${name}⁩`;
  const handles = (logins: string[]): string => logins.map((m) => `@${m}`).join(", ");

  /** m:ss, or h:mm:ss past an hour. */
  const clockText = (ms: number): string => {
    const total = Math.max(0, Math.floor(ms / 1000));
    const sec = String(total % 60).padStart(2, "0");
    const min = Math.floor(total / 60);
    if (min < 60) return `${min}:${sec}`;
    return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}:${sec}`;
  };

  /** A text node that follows the clock: registered so the one interval can update it. */
  const clockEl = (
    className: string,
    since: number,
    fmt: (t: string) => string = (t) => t,
  ): HTMLElement => {
    const node = el("span", className, fmt(clockText(Date.now() - since)));
    clocks.push({ el: node, since, fmt });
    return node;
  };

  const button = (label: string, onClick: () => void, extra = ""): HTMLButtonElement => {
    const b = el("button", `call-btn${extra}`, label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  };

  /** A round icon-only control; its name is the aria-label (and tooltip). */
  const control = (
    glyph: IconName,
    label: string,
    onClick: () => void,
    extra = "",
  ): HTMLButtonElement => {
    const b = el("button", `call-ctl${extra}`);
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.append(icon(glyph, 18));
    b.addEventListener("click", onClick);
    return b;
  };

  const others = (v: CallView): string[] => v.members.filter((m) => m !== v.self);

  /** Live calls held by another of my devices (or a window that crashed): offer a hang-up. */
  function elsewhere(): CallView[] {
    if (active !== undefined || pending > 0) return [];
    return [...views.values()].filter((v) => v.phase !== "ended" && v.owner !== undefined);
  }

  function strandedBox(v: CallView): HTMLElement {
    const box = el("div", "call-toast");
    box.setAttribute("role", "status");
    box.append(el("bdi", "call-toast-title", T.elsewhere));
    box.append(el("bdi", "call-note", handles(others(v))));
    const actions = el("div", "call-actions");
    actions.append(
      button(
        T.hangUp,
        () => void api.callHangup({ call: v.call }).catch(noop),
        " call-btn--danger",
      ),
    );
    box.append(actions);
    return box;
  }

  function incoming(): CallView | undefined {
    for (const v of views.values()) {
      if (v.direction !== "in" || v.phase !== "ringing" || v.owner !== undefined) continue;
      if (v.status[v.self] !== "ringing" || v.call === active?.call) continue;
      if (declined.has(v.call)) continue;
      return v;
    }
    return undefined;
  }

  const busy = (): boolean => pending > 0 || active !== undefined;
  const acceptCall = (v: CallView): void => {
    if (busy()) return;
    void begin(v.kind, () => api.callAccept({ call: v.call }), true);
  };
  const declineCall = (v: CallView): void => {
    declined.add(v.call);
    void api.callDecline({ call: v.call }).catch(noop);
    render();
  };

  function toast(v: CallView): HTMLElement {
    const box = el("section", "call-toast call-toast--ring");
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-label", T.toastLabel(iso(`@${v.caller}`)));
    const head = el("div", "call-toast-head");
    const av = avatar(v.caller, { size: "lg" });
    av.classList.add("call-ring");
    const text = el("div", "call-toast-text");
    text.append(el("bdi", "call-toast-title", `@${v.caller}`));
    text.append(el("div", "call-note", v.kind === "video" ? T.incomingVideo : T.incomingVoice));
    const rest = others(v).filter((m) => m !== v.caller);
    if (rest.length > 0) text.append(el("bdi", "call-note", handles(rest)));
    const since = ringStart.get(v.call) ?? Date.now();
    ringStart.set(v.call, since);
    text.append(clockEl("call-note call-clock", since, T.ringing));
    head.append(av, text);
    const accept = button(T.accept, () => acceptCall(v), " call-btn--primary");
    accept.disabled = busy();
    const decline = button(T.decline, () => declineCall(v), " call-btn--danger");
    const actions = el("div", "call-actions call-actions--two");
    actions.append(decline, accept);
    const mod = hostPlatform() === "darwin" ? "⌘" : "Ctrl+";
    box.append(head, actions, el("div", "call-hint", T.keyHint(mod)));
    return box;
  }

  /** One participant: the video element stays in the tile (it carries the audio) but is hidden while the camera is off. */
  function tile(
    login: string,
    video: HTMLVideoElement,
    label: string,
    opts: { showVideo: boolean; notes: string[]; muted: boolean; extra?: string; level?: string },
  ): HTMLElement {
    const t = el(
      "div",
      `call-tile${opts.extra ?? ""}${opts.showVideo ? "" : " call-tile--novideo"}`,
    );
    if (opts.level !== undefined) {
      ring(opts.level, t);
      if (!isMuted(opts.level) && levelOf(opts.level).speaking) t.classList.add("call-speaking");
    }
    video.classList.toggle("call-video--off", !opts.showVideo);
    t.append(video);
    if (!opts.showVideo) t.append(avatar(login, { size: "lg" }));
    const name = el("span", "call-tile-label");
    name.append(el("bdi", undefined, label));
    if (opts.level !== undefined) {
      // Spelled out, not colour alone (design/collab/Calls.dc.html).
      const words = el("span", "call-speaking-label", T.speaking);
      words.hidden = isMuted(opts.level) || !levelOf(opts.level).speaking;
      meters.push({ key: opts.level, el: words, kind: "label" });
      name.append(words);
    }
    if (opts.muted) {
      const m = icon("mic-off", 12);
      m.classList.add("call-muted-icon");
      m.setAttribute("aria-hidden", "false");
      m.setAttribute("aria-label", T.muted);
      name.append(m);
    }
    t.append(name);
    if (opts.level !== undefined) extras.decorate(t, opts.level, label);
    if (opts.notes.length > 0) t.append(el("span", "call-note", opts.notes.join(" · ")));
    return t;
  }

  /** The sharer's side tile has no media of its own; one hidden element is reused. */
  const sideVideo = el("video", "call-video call-video--off");

  /** A chip whose sentence holds a login: the login goes in a <bdi>. */
  function chip(sentence: (name: string) => string, login: string): HTMLElement {
    const node = el("span", "call-chip");
    const [before = "", after = ""] = sentence("\u0000").split("\u0000");
    node.append(
      document.createTextNode(before),
      el("bdi", undefined, login),
      document.createTextNode(after),
    );
    return node;
  }

  function overlay(a: Active): HTMLElement {
    const v = views.get(a.call);
    const box = el("section", "call-overlay");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", T.windowLabel);
    box.hidden = minimized;
    const list = v !== undefined ? others(v) : [];
    const sharer = list.find((l) => v?.media[l]?.screen === true && peers.has(l));

    const head = el("div", "call-head");
    const title = el("span", "call-title", `${T.windowLabel} · `);
    list.forEach((m, i) => {
      if (i > 0) title.append(document.createTextNode(", "));
      title.append(el("bdi", undefined, `@${m}`));
    });
    head.append(title, clockEl("call-clock", activeSince ?? Date.now()), el("span", "call-spacer"));
    if (sharer !== undefined) {
      head.append(chip(T.sharing, `@${sharer}`));
    } else if (screenTrack !== undefined) {
      head.append(el("span", "call-chip", T.youSharing));
    }
    if (mode !== "popped")
      head.append(
        control(
          "minimize",
          T.minimize,
          () => {
            minimized = true;
            render();
          },
          " call-ctl--ghost",
        ),
      );
    box.append(head);

    const body = el("div", sharer !== undefined ? "call-body call-body--stage" : "call-body");
    const tiles: HTMLElement[] = [];
    const me = v?.self ?? "";
    tiles.push(
      tile(me, localVideo, bg?.tag() === undefined ? T.you : `${T.you} · ${bg.tag()}`, {
        showVideo: cam,
        notes: [],
        muted: !mic,
        level: SELF,
      }),
    );
    for (const login of list) {
      const p = peers.get(login);
      const state = v?.status[login];
      if (p !== undefined) {
        const media = v?.media[login];
        const shows = media === undefined ? true : media.cam || media.screen;
        const isSharer = login === sharer;
        const notes = [p.failed ? T.connectionFailed : undefined].filter(
          (x): x is string => x !== undefined,
        );
        if (!shows && !isSharer) notes.push(T.cameraOff);
        if (isSharer) {
          // The sharer's one video element carries the screen: it goes on the stage.
          const stage = tile(login, p.video, T.screenOf(`@${login}`), {
            showVideo: true,
            notes,
            muted: false,
            extra: " call-tile--stage",
          });
          body.append(stage);
          const side = tile(login, sideVideo, `@${login}`, {
            showVideo: false,
            notes: [],
            muted: media?.mic === false,
            level: login,
          });
          tiles.push(side);
        } else {
          tiles.push(
            tile(login, p.video, `@${login}`, {
              showVideo: shows,
              notes,
              muted: media?.mic === false,
              level: login,
            }),
          );
        }
      } else if (state === "ringing") {
        tiles.push(el("bdi", "call-member", `@${login} — ${T.ringingMember}`));
      } else if (state === "joined") {
        tiles.push(el("bdi", "call-member", `@${login} — ${T.connecting}`));
      }
    }
    const side = el("div", sharer !== undefined ? "call-side" : "call-grid");
    side.append(...tiles);
    body.append(side);
    box.append(body);

    const blocked = sharer !== undefined && screenTrack === undefined;
    const share = control(
      "screen",
      blocked
        ? T.shareBlocked(iso(`@${sharer}`))
        : screenTrack !== undefined
          ? T.stopSharing
          : T.shareScreen,
      () => void openPicker(),
      screenTrack !== undefined ? " call-ctl--on" : "",
    );
    share.disabled = blocked;
    const controls = el("div", "call-controls");
    const micGroup = el("span", "call-mic");
    micGroup.append(
      control(
        mic ? "mic" : "mic-off",
        mic ? T.mute : T.unmute,
        toggleMic,
        mic ? "" : " call-ctl--off",
      ),
      meter(SELF),
    );
    controls.append(
      micGroup,
      control(
        cam ? "camera" : "camera-off",
        cam ? T.cameraOffAction : T.cameraOn,
        () => void toggleCam(),
        cam ? "" : " call-ctl--off",
      ),
      ...(bg !== undefined && cam ? [bg.button()] : []),
      share,
      el("span", "call-sep"),
      ...extras.toolbar(),
      el("span", "call-sep"),
      control(
        "popout",
        mode === "popped" ? X.popout.dock : X.popout.open,
        () => {
          if (mode === "popped") presenter.dock();
          else presenter.popOut();
        },
        mode === "popped" ? " call-ctl--on" : "",
      ),
      captions.toolbar(),
      control("phone", X.handoff.toPhone, () => {
        if (active !== undefined) {
          void api.callMoveRequest({ call: active.call }).then((r) => {
            if (r.ok) showBanner(X.handoff.asked);
            render();
          });
        }
      }),
      control("pip", X.pip.open, () => presenter.pip(false), mode === "pip" ? " call-ctl--on" : ""),
      control("phone-off", T.hangUp, hangup, " call-ctl--danger"),
    );
    const handNote = extras.note();
    if (handNote !== undefined) box.append(handNote);
    const captionBar = captions.bar();
    if (captionBar !== undefined) box.append(captionBar);
    box.append(controls);
    if (picker !== undefined) box.append(pickerBox(picker));
    return box;
  }

  function pickerBox(sources: ScreenSource[]): HTMLElement {
    const box = el("div", "call-picker");
    box.append(el("div", "lbl", T.choose));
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
      button(T.cancel, () => {
        picker = undefined;
        render();
      }),
    );
    return box;
  }

  // ---- the top-bar pill ----

  /** The "On another device" pill asked "Hang up?" and waits for the second click. */
  let confirmingElsewhere = false;
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;
  const setConfirming = (on: boolean): void => {
    confirmingElsewhere = on;
    if (confirmTimer !== undefined) clearTimeout(confirmTimer);
    confirmTimer = undefined;
    if (on) {
      confirmTimer = setTimeout(() => {
        confirmTimer = undefined;
        confirmingElsewhere = false;
        render();
      }, ERROR_MS);
    }
    render();
  };

  const onPillClick = (e?: Event): void => {
    if (active === undefined) {
      // A call held by my phone or another window: one click moves it here.
      const held = elsewhere().find((v) => v.device !== undefined);
      if (held !== undefined && pillNote() === undefined) {
        void moveHere(held);
        return;
      }
      // The "On another device" state: never a hang-up on a single click.
      if (pillNote() !== undefined || elsewhere().length === 0) return;
      const cancel = (e?.target as Element | null)?.closest?.(".call-pill-cancel");
      if (!confirmingElsewhere) setConfirming(true);
      else if (cancel) setConfirming(false);
      else {
        setConfirming(false);
        for (const v of elsewhere()) void api.callHangup({ call: v.call }).catch(noop);
      }
      return;
    }
    if (mode === "popped") {
      presenter.focusWindow();
      return;
    }
    if (!minimized) return;
    minimized = false;
    render();
    root.querySelector<HTMLElement>(".call-overlay button")?.focus();
  };

  /** The brief text the pill shows: the ended/lost banner, or an error while the window is minimized. */
  function pillNote(): { text: string; error: boolean } | undefined {
    if (banner !== undefined) return { text: banner, error: false };
    if (error !== undefined && active !== undefined && minimized)
      return { text: error, error: true };
    return undefined;
  }

  function renderPill(): void {
    const pill = pillEl();
    if (pill === null) return;
    const note = pillNote();
    if (note !== undefined) {
      pill.hidden = false;
      pill.className = note.error
        ? "call-pill call-pill--note call-pill--bad"
        : "call-pill call-pill--note";
      pill.setAttribute("aria-label", note.text);
      pill.replaceChildren(el("bdi", "call-pill-text", note.text));
    } else if (active !== undefined && (minimized || mode === "popped")) {
      const v = views.get(active.call);
      const list = v !== undefined ? others(v) : [];
      const since = activeSince ?? Date.now();
      const now = clockText(Date.now() - since);
      pill.hidden = false;
      pill.className = "call-pill";
      pill.setAttribute(
        "aria-label",
        mode === "popped"
          ? X.popout.pillLabel(iso(handles(list)), now)
          : T.pillLabel(iso(handles(list)), now),
      );
      const stack = el("span", "call-pill-avatars");
      for (const m of list.slice(0, 3)) stack.append(ring(m, avatar(m, { size: "sm" })));
      const clock = el("span", "call-pill-clock", now);
      clocks.push({ el: clock, since, fmt: (t) => t });
      const mark = icon(mic ? "mic" : "mic-off", 14);
      mark.classList.add("call-pill-mic");
      if (!mic) mark.classList.add("call-pill-off");
      mark.setAttribute("aria-hidden", "false");
      mark.setAttribute("aria-label", mic ? T.micOn : T.micOff);
      const camMark = icon(cam ? "camera" : "camera-off", 14);
      camMark.classList.add("call-pill-cam");
      if (!cam) camMark.classList.add("call-pill-off");
      camMark.setAttribute("aria-hidden", "false");
      camMark.setAttribute("aria-label", cam ? T.camOnState : T.camOffState);
      pill.replaceChildren(
        icon("phone", 14),
        stack,
        ...(mode === "popped"
          ? [el("bdi", "call-pill-text", X.popout.pillName(handles(list)))]
          : []),
        clock,
        mark,
        meter(SELF, " call-meter--pill"),
        camMark,
      );
    } else if (elsewhere().length > 0) {
      pill.hidden = false;
      pill.className = "call-pill call-pill--note";
      if (confirmingElsewhere) {
        pill.setAttribute("aria-label", `${T.pillConfirm} ${T.hangUp}`);
        pill.replaceChildren(
          el("bdi", "call-pill-text", T.pillConfirm),
          el("span", "call-pill-act", T.hangUp),
          el("span", "call-pill-cancel", T.pillCancel),
        );
      } else if (elsewhere()[0]?.device !== undefined) {
        const held = elsewhere()[0] as CallView;
        const device = held.device as "desktop" | "phone";
        pill.className = "call-pill";
        pill.setAttribute("aria-label", X.handoff.pillLabel(iso(handles(others(held))), device));
        pill.replaceChildren(
          icon("phone", 14),
          el("bdi", "call-pill-text", X.handoff.elsewhere(iso(handles(others(held))), device)),
          el("span", "call-pill-act call-pill-join", X.handoff.here),
        );
      } else {
        pill.setAttribute("aria-label", T.pillElsewhere);
        pill.replaceChildren(icon("phone", 14), el("bdi", "call-pill-text", T.pillElsewhere));
      }
    } else {
      pill.hidden = true;
      pill.replaceChildren();
    }
  }

  function tick(): void {
    for (const c of clocks) c.el.textContent = c.fmt(clockText(Date.now() - c.since));
  }

  function render(): void {
    if (disposed) return;
    clocks = [];
    meters = [];
    const children: HTMLElement[] = [];
    if (active !== undefined) children.push(overlay(active));
    else {
      const v = incoming();
      if (v !== undefined) children.push(toast(v));
      // The native view paints over the DOM, so with a pill these live in the pill instead.
      if (pillEl() === null) for (const s of elsewhere()) children.push(strandedBox(s));
    }
    // An error while minimized is the pill's (the overlay is hidden and the view is released).
    if (error !== undefined && (pillEl() === null || !(active !== undefined && minimized)))
      children.push(el("div", "call-error", error));
    if (banner !== undefined && pillEl() === null) children.push(el("div", "call-banner", banner));
    const focused = root.ownerDocument.activeElement;
    const fid = root.contains(focused)
      ? (focused as HTMLElement | null)?.dataset?.["fid"]
      : undefined;
    root.replaceChildren(...children);
    if (fid !== undefined) root.querySelector<HTMLElement>(`[data-fid="${fid}"]`)?.focus();
    renderPill();
    paintLevels();
    syncTone();
    // The native view paints over the DOM: hide it while the toast, the window or an error is up (banners and the other-device state live in the pill).
    const want =
      active !== undefined
        ? !minimized && mode !== "popped"
        : incoming() !== undefined || error !== undefined;
    if (want !== held) {
      held = want;
      setHold(want);
    }
    // One interval while anything on screen counts time; none otherwise.
    if (clocks.length > 0 && clockTimer === undefined) clockTimer = setInterval(tick, 1000);
    else if (clocks.length === 0 && clockTimer !== undefined) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  }

  /** Focus is inside some other dialog (not the call's own UI). */
  const inOtherDialog = (n: Element | null): boolean => {
    const d = n?.closest('[role="dialog"], [role="alertdialog"]');
    return d !== null && d !== undefined && !root.contains(d);
  };

  /** Any visible alertdialog outside the call UI (the pairing confirm) owns Enter/Esc. */
  const alertOpen = (): boolean =>
    [...mainDoc.querySelectorAll('[role="alertdialog"]:not([hidden])')].some(
      (d) => !root.contains(d),
    );

  const typing = (n: Element | null): boolean =>
    n instanceof HTMLElement &&
    (n.isContentEditable ||
      n.tagName === "INPUT" ||
      n.tagName === "TEXTAREA" ||
      n.tagName === "SELECT");

  /** While ringing: Cmd/Ctrl+Enter accepts, Esc declines (never while typing or under a modal). */
  const onKey = (e: KeyboardEvent): void => {
    if (disposed || active !== undefined || e.defaultPrevented) return;
    const v = incoming();
    const focus = root.ownerDocument.activeElement;
    if (v === undefined || hasOpenModal() || typing(focus) || inOtherDialog(focus) || alertOpen())
      return;
    const mod = hostPlatform() === "darwin" ? e.metaKey : e.ctrlKey;
    if (e.key === "Enter" && mod) {
      e.preventDefault();
      acceptCall(v);
    } else if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      declineCall(v);
    }
  };

  const onUnload = (): void => hangup(false);
  function readDnd(): void {
    void api
      .callStatus()
      .then((s) => {
        if (disposed || s.dnd === dnd) return;
        dnd = s.dnd;
        render();
      })
      .catch(noop);
  }
  const onDnd = (e: Event): void => {
    dnd = (e as CustomEvent<boolean>).detail === true;
    render();
  };
  /** Moving to another route while the call window is open tucks it into the pill. */
  let route = deps.route?.current();
  const stopRoute = deps.route?.onChange((name) => {
    const moved = name !== route;
    route = name;
    if (!moved || active === undefined || minimized || mode === "popped") return;
    minimized = true;
    render();
  });
  mainDoc.addEventListener(DND_EVENT, onDnd);
  const onOutside = (e: Event): void => {
    const target = e.target as Element | null;
    if (bg?.open() && target?.closest?.(".call-bgwrap") === null) bg.close();
    if (captions.popoverOpen() && target?.closest?.(".call-caps") === null) captions.closePopover();
    if (!extras.pickerOpen()) return;
    if (target?.closest?.(".call-react") === null) extras.closePicker();
  };
  root.addEventListener("click", onOutside);
  mainDoc.addEventListener("keydown", onKey);
  pillEl()?.addEventListener("click", onPillClick);
  deps.host.addEventListener("pagehide", onUnload);
  deps.host.addEventListener("beforeunload", onUnload);
  api.onCall(onEvent);
  // Calls already live when this window opened (a reload, another device's call).
  void api
    .callStatus()
    .then((s) => {
      if (disposed) return;
      dnd = s.dnd;
      for (const v of s.calls) if (!views.has(v.call) && v.phase !== "ended") views.set(v.call, v);
      render();
    })
    .catch(noop);

  const handle: CallWindow = {
    start: (logins, kind) => begin(kind, () => api.callStart({ logins, kind }), false),
    answer(call, action) {
      const v = incoming();
      if (v === undefined || v.call !== call) return;
      if (action === "accept") acceptCall(v);
      else declineCall(v);
    },
    appFocus: (focused) => presenter.appFocus(focused),
    popOut: () => presenter.popOut(),
    pip: () => presenter.pip(false),
    dispose() {
      hangup(false);
      presenter.dispose();
      disposed = true;
      tone?.stop();
      tone = undefined;
      stopRoute?.();
      mainDoc.removeEventListener(DND_EVENT, onDnd);
      sinks.remove();
      stopHeartbeat();
      if (bannerTimer !== undefined) clearTimeout(bannerTimer);
      if (clockTimer !== undefined) clearInterval(clockTimer);
      clockTimer = undefined;
      if (errorTimer !== undefined) clearTimeout(errorTimer);
      if (confirmTimer !== undefined) clearTimeout(confirmTimer);
      clocks = [];
      if (held) {
        held = false;
        setHold(false);
      }
      extras.dispose();
      bg?.dispose();
      root.removeEventListener("click", onOutside);
      mainDoc.removeEventListener("keydown", onKey);
      pillEl()?.removeEventListener("click", onPillClick);
      const pill = pillEl();
      if (pill) {
        pill.hidden = true;
        pill.replaceChildren();
      }
      deps.host.removeEventListener("pagehide", onUnload);
      deps.host.removeEventListener("beforeunload", onUnload);
      root.replaceChildren();
    },
  };
  return handle;
}
