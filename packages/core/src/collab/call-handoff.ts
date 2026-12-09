// Beta 2: moving a live call between one person's own devices (the laptop and the phone).
//
// The model: a person has ONE daemon (the laptop's jarvisd); the phone is another device of that
// daemon, reaching it over the paired bridge (call origin `remote:<deviceId>`). The other members
// of the call only ever talk to that daemon over the signed PeerLink `call` label. So a handoff
// is the daemon changing which of its devices holds the media, and re-pairing every peer.
//
// Flow (all of it inside call:* requests and `call:event` pushes):
//   1. The device that wants the call (B) asks `call:handoff {call}`. The daemon checks it (see
//      `authorizeHandoff`): B must be a device of this daemon (the desktop, or a bridge device
//      that is connected and owner-unlocked, which is what the phone's delegation cert gives),
//      the call must be connected and held by another device, and no handoff may be pending.
//      It answers with a candidate owner token and the media state to carry over.
//   2. The daemon sends each joined member a `handoff` frame. That frame is authenticated like
//      every other frame (it arrives on the contact's PeerLink), so it can only come from that
//      member's login, i.e. the same GitHub identity as the existing leg. The member's daemon
//      resets its session with us (a fresh `sess`, fresh SDP/ICE budgets) and pushes a new pair
//      to its device. No ring, no new member, no history row.
//   3. B receives pair events carrying the candidate token and builds fresh peer connections;
//      the offers/answers are signed by this daemon's key and checked by the remote one exactly as
//      for any leg (fingerprint signature, same login key): a leg that is not verified as the
//      same member is dropped (1:1: the call fails as today).
//   4. When all B's legs are connected B calls `call:handoffDone {call, ok:true}`; the daemon
//      moves the owner token to B and tells the old device `moved` (it closes its legs without
//      hanging up). Mic/camera state is carried by B opening the same; a screen share does not move.
//   5. If B does not finish within HANDOFF_TIMEOUT_MS, or says ok:false, or its bridge goes away,
//      the daemon tells B `handoff-failed`, re-pairs every member with the OLD owner and the call
//      goes on there. (Members swap their session twice, so there is a short media blip.)
//
// A group call swaps every leg the same way: each member receives its own `handoff` frame.
// Pure helpers here; the relay is in desktop/src/core/collab-calls.ts.

/** The refusals a handoff request can get (a subset of the desktop CallError). */
export type HandoffError = "bad-state" | "busy" | "rate-limited" | "not-owner";

/** How long a new device has to connect all its legs before the old one keeps the call. */
export const HANDOFF_TIMEOUT_MS = 15_000;
/** Handoff frames a member accepts per call (each swap costs two: there and back on failure). */
export const HANDOFF_PER_MEMBER_MAX = 6;
/** Handoffs a device may start per call (the cap also stops ping-pong). */
export const HANDOFF_PER_CALL_MAX = 4;

export type DeviceKind = "desktop" | "phone";

/** The call origin of a device: "desktop" for this laptop's window, else `remote:<id>`. */
export const deviceKind = (origin: string): DeviceKind =>
  origin.startsWith("remote:") ? "phone" : "desktop";

export type HandoffCheck = {
  /** The call is connected (a ringing or ended call is never moved). */
  connected: boolean;
  /** The device holding it now; undefined before any device has it. */
  owner?: { origin: string };
  pending: boolean;
  /** Handoffs already started for this call. */
  started: number;
  /** The requesting device's origin. */
  origin: string;
  /** For a bridge device: its authenticated, owner-unlocked connection is up. */
  deviceConnected: boolean;
};

/** Why a handoff may not start, or undefined when it may. Only this daemon's own devices pass. */
export function authorizeHandoff(c: HandoffCheck): HandoffError | undefined {
  if (!c.connected || c.owner === undefined) return "bad-state";
  if (c.owner.origin === c.origin) return "bad-state";
  if (c.pending) return "busy";
  if (c.started >= HANDOFF_PER_CALL_MAX) return "rate-limited";
  // A bridge device must be connected and owner-unlocked right now; the desktop window is
  // this daemon's own.
  if (deviceKind(c.origin) === "phone" && !c.deviceConnected) return "not-owner";
  return undefined;
}
