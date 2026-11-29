// The real react-native-webrtc adapter for call-store.ts (B2 Task 3) — the
// same "load inside a function" rule as native-notifications.ts: nothing
// native is reached at module top level, so a type-only import of this file
// never loads the native module in a Vitest run. Not unit-tested (it needs the
// native build); every decision lives in call-store.ts, which is.
import type {
  MediaStream as RnMediaStream,
  MediaStreamTrack as RnMediaStreamTrack,
  RTCPeerConnection as RnPeerConnection,
} from "react-native-webrtc";
import type { CallMedia, RtcPeer, RtcStream, RtcTrack } from "./call-store";

declare function require(id: string): unknown;

type WebRtcModule = typeof import("react-native-webrtc");

function load(): WebRtcModule {
  return require("react-native-webrtc") as WebRtcModule;
}

// Every RtcTrack/RtcStream this adapter hands out is a react-native-webrtc
// object, so the casts back are safe.
const native = (t: RtcTrack): RnMediaStreamTrack => t as unknown as RnMediaStreamTrack;
const nativeStream = (s: RtcStream): RnMediaStream => s as unknown as RnMediaStream;

// react-native-webrtc's classes extend event-target-shim's EventTarget, whose
// typings it imports as "event-target-shim/index" — a path that package's
// exports map does not allow, so `addEventListener` is missing from the types.
// These are the event shapes it actually dispatches (lib/typescript/*Event.d.ts).
type IceEvent = {
  candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null;
};
type TrackEvent = { track: RnMediaStreamTrack | null; streams: RnMediaStream[] };
type Listenable = { addEventListener(type: string, listener: (e: never) => void): void };
const on = <E>(target: unknown, type: string, listener: (e: E) => void): void =>
  (target as Listenable).addEventListener(type, listener as (e: never) => void);

function wrapPeer(pc: RnPeerConnection): RtcPeer {
  return {
    addTransceiver(kind, track, stream) {
      pc.addTransceiver(track === undefined ? kind : native(track), {
        direction: "sendrecv",
        streams: stream === undefined ? [] : [nativeStream(stream)],
      });
    },
    transceivers() {
      return pc.getTransceivers().map((t) => ({
        kind: t.receiver.track?.kind ?? "",
        setSendRecv() {
          t.direction = "sendrecv";
        },
        replaceTrack: (track) => t.sender.replaceTrack(track === null ? null : native(track)),
      }));
    },
    async createOffer() {
      const offer = (await pc.createOffer({})) as { sdp?: string };
      return offer.sdp ?? "";
    },
    async createAnswer() {
      const ans = (await pc.createAnswer()) as { sdp?: string };
      return ans.sdp ?? "";
    },
    setLocal: (type, sdp) => pc.setLocalDescription({ type, sdp }),
    setRemote: (type, sdp) => pc.setRemoteDescription({ type, sdp }),
    addIce: (c) =>
      pc.addIceCandidate({
        candidate: c.candidate,
        sdpMid: c.sdpMid,
        sdpMLineIndex: c.sdpMLineIndex,
      }),
    close: () => pc.close(),
    onIce(fn) {
      on<IceEvent>(pc, "icecandidate", (e) => {
        const c = e.candidate;
        if (c === null) return;
        fn({
          candidate: c.candidate,
          sdpMid: c.sdpMid ?? null,
          sdpMLineIndex: c.sdpMLineIndex ?? null,
        });
      });
    },
    onTrack(fn) {
      on<TrackEvent>(pc, "track", (e) => {
        if (e.track === null) return;
        const s = e.streams[0];
        fn(e.track as unknown as RtcTrack, s as unknown as RtcStream | undefined);
      });
    },
    onState(fn) {
      on(pc, "connectionstatechange", () => fn(pc.connectionState));
    },
  };
}

/** `platform` is react-native's Platform.OS. Screen share is Android only for
 *  now; iOS needs the ReplayKit extension (Task 4, behind collab.iosScreenShare). */
export function createNativeCallMedia(platform: string): CallMedia {
  return {
    async getUserMedia(c) {
      const video = c.video === false ? false : { ...c.video, facingMode: "user" };
      return (await load().mediaDevices.getUserMedia({
        audio: c.audio,
        video,
      })) as unknown as RtcStream;
    },
    async getDisplayMedia() {
      return (await load().mediaDevices.getDisplayMedia()) as unknown as RtcStream;
    },
    canShareScreen: () => platform === "android",
    createPeer(iceServers) {
      const { RTCPeerConnection } = load();
      return wrapPeer(new RTCPeerConnection({ iceServers }));
    },
    newStream(tracks) {
      const { MediaStream } = load();
      return new MediaStream(tracks.map(native)) as unknown as RtcStream;
    },
    onEnded(track, fn) {
      on(native(track), "ended", () => fn());
    },
  };
}
