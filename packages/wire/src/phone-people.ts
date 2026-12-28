// "People on phone" (`people:*`): chat, shared todos and calls on the phone's own core, with one
// identity and one active device. Off until switched on at the laptop. The two cores cannot reach
// each other: the phone app reads a payload from one (`people:export`, `people:read`) and writes
// it into the other (`people:write`, `people:merge`, `people:apply`). The private key is inside
// the laptop's payload only, over the signed-in bridge.

/** A payload's chunk, in characters: well inside one text frame whatever the script. */
export const PEOPLE_CHUNK_CHARS = 200_000;
/** A whole payload is at most this many characters. */
export const MAX_PEOPLE_PAYLOAD_CHARS = 64 * 1024 * 1024;

/** Where a payload waits to be read, chunk by chunk. */
export type PeopleTransfer = { id: string; parts: number };

export type PeopleRefusal =
  | "off"
  | "other-phone"
  | "other-laptop"
  | "own-identity"
  | "signed-out"
  | "no-relay"
  | "bad-payload"
  | "version"
  /** Something was written on the phone after the hand-back: it goes back once more. */
  | "changed"
  | "failed";

/** Desktop only: the Settings switch. */
export type PeopleDesktopView = {
  enabled: boolean;
  /** The one phone the switch is for, by name. */
  phone?: string;
  /** Paired apps the switch can name (never a browser). */
  phones: { id: string; name: string }[];
  /** "local": a LAN or Tailscale relay, which a phone elsewhere cannot use. */
  relay: "public" | "local" | "none";
  signedIn: boolean;
  /** The phone took over: this computer is off the relay until "Use on this laptop". */
  replaced: boolean;
};

/** What the phone's own core says about People. */
export type PeoplePhoneState = {
  held: boolean;
  /** People runs on this phone now. */
  active: boolean;
  /** The laptop, as the relay last answered. */
  laptop: "online" | "offline" | "unknown";
  login?: string;
  /** Messages and operations not yet acknowledged. */
  waiting: number;
  relayLocal: boolean;
  source?: string;
  syncedAt: number | null;
  /** The laptop is back and waiting for the app to carry the two over before it connects. */
  returning: boolean;
  /** The switch went off at the laptop: off the relay until the laptop took everything back. */
  handedBack?: boolean;
};
