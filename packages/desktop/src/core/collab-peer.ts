// The desktop's live side of collaboration: the rendezvous connection,
// PeerLinks to contacts, the `ctl` protocol (contact handshake, presence), and
// the outbox that survives an offline peer or a restart.
//
// Everything a peer sends is untrusted: ctl messages are size-capped and
// validated field by field, and an unknown or malformed one is ignored, never
// answered. collab-service.ts owns identity and invites and delegates here.
import { type Contact, decideIncomingRequest, normalizeLogin, transition } from "@jarvis/core";
import { type FixJoinResult, memberName } from "./rooms-host.js";
import { type ContactStatus, parseStatusFrame } from "./collab-status.js";
import {
  createRelayRouter,
  type HomeRelay,
  type RelayRouter,
  type RelaySocketStatus,
  relayKey,
} from "./collab-relays.js";
import {
  DISPLAY_CONTROLS,
  type ListedRoom,
  ROOM_TITLE_MAX,
  ROOMS_LISTED_MAX,
} from "./rooms-api.js";
import {
  createPeerLinks,
  createRendezvousClient,
  type DeviceKey,
  type GithubClient,
  type CollabStore,
  type IceServer,
  type PeerLink,
  type PeerLinks,
  type PeerLinksDeps,
  type PendingRequest,
  type RendezvousClient,
  sshFingerprint,
  sshMailbox,
} from "@jarvis/platform";
import {
  GITHUB_LOGIN_PATTERN,
  INVITE_NONCE_PATTERN,
  MAILBOX_PATTERN,
  parseRelayUrl,
  SSH_FINGERPRINT_PATTERN,
} from "@jarvis/wire";

/** "replaced": another Jarvis signed in with this identity took the mailbox. */
export type RendezvousStatus = "ready" | "connecting" | "offline" | "unconfigured" | "replaced";
export type IncomingRequest = {
  login: string;
  displayLogin: string;
  name?: string;
  fp: string;
  receivedAt: number;
  /** "github-card": sent from our discovery card by a GitHub follower or someone we follow. */
  source?: "github-card";
};
export type Presence = Record<string, "online" | "offline">;
export type PeerUpdate =
  | { requests: IncomingRequest[] }
  | { presence: Presence }
  | { contacts: Contact[] };

export type RoomJoinReply =
  | { ok: true; team: string; members: { name: string; token: string }[] }
  | { ok: false; reason: "no-role" | "no-project" };
export type RoomListReply =
  | { ok: true; rooms: ListedRoom[] }
  | { ok: false; reason: "no-role" | "no-project" };
export type FixReply = Extract<Ctl, { t: "fix-joined" | "fix-denied" }>;
export type RoomReply = Extract<Ctl, { t: "room-joined" | "room-denied" | "room-rooms" }>;

export type PeerTimers = {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type CollabPeerDeps = {
  store: CollabStore;
  github: Pick<GithubClient, "signingKeysOf">;
  key(): Promise<DeviceKey>;
  /** The signed-in user; undefined means collaboration is idle. */
  self(): { login: string; name?: string } | undefined;
  /** Resolves our home relay (see resolveHomeRelay): at start() and reconfigure(). No URL means
   *  "unconfigured" and nothing connects. Its URL is what the handshake and announcements carry. */
  homeRelay(): HomeRelay;
  /** Our embedded Tailscale relay's URL while it runs. When a home relay we left was that relay
   *  and it has stopped, its socket closes at once instead of reconnecting through the grace. */
  embeddedRelay?(): string | undefined;
  /** Test-only: WebRTC candidates on 127.0.0.1 only (jarvis.yaml collab.iceLoopbackOnly). */
  iceLoopbackOnly?: boolean;
  now(): number;
  push(update: PeerUpdate): void;
  /** The rendezvous state changed (the status line shows it). */
  /** "People on phone": the hand-over question on our own mailbox (phone-people.ts). */
  control?(raw: string, reply: (text: string) => void): boolean;
  onRendezvousState?(): void;
  /** A new contact request card appeared: desktop notification and phone push. */
  notifyRequest?(displayLogin: string): void;
  /** "Let people find me on GitHub" (beta 2): connect requests without an invite. Absent: a
   *  request without an invite is never accepted. */
  cards?: CardPolicy;
  log?(line: string): void;
  /** A link to an ACTIVE contact was registered or promoted (called synchronously, once per
   *  link): the rooms tunnel registers its "partyline" label here. A link to a pending or
   *  blocked contact, or one dialled on a hint, is held back until the contact is active. */
  onLink?(link: PeerLink): void;
  /** The room join exchange over ctl (rooms-host on the serving side, rooms-remote on the joining
   *  side). `join` answers a contact's room-join; `reply` hands a contact's room-joined or
   *  room-denied to the member side, which decides whether it asked for it. */
  rooms?: {
    join?(contact: Contact, project: string): Promise<RoomJoinReply>;
    /** Answers a contact's room-list: the rooms of a project they may join (role re-checked). */
    list?(contact: Contact, project: string): Promise<RoomListReply>;
    reply?(contact: Contact, msg: RoomReply): void;
    /** Answers a contact's fix-join (rooms-host fixJoin re-decides: chosen, role, room open). */
    fixJoin?(contact: Contact, team: string): Promise<FixJoinResult>;
    /** Hands a contact's fix-joined or fix-denied to the member side. */
    fixReply?(contact: Contact, msg: FixReply): void;
  };
  /** Presence statuses (collab-status.ts): what we tell contacts, and a contact's changed. */
  status?: PeerStatusHooks;
  timers?: PeerTimers;
  /** Test seams; default to the real rendezvous client and PeerLinks. */
  createRendezvous?(opts: { url: string; key: DeviceKey }): RendezvousClient;
  createLinks?(deps: PeerLinksDeps): PeerLinks;
};

export type PeerStatusHooks = {
  /** What connected contacts are told now. */
  wire(): ContactStatus;
  /** A contact's status arrived, changed or went (its last link closed). */
  onChange?(): void;
};

/** Who may send us a connect request from our discovery card (no invite). */
export type CardPolicy = {
  /** collab.discoverable is on (read live: switching it off stops card requests at once). */
  enabled(): boolean;
  /** Does `login` follow us, or do we follow them, on GitHub? Cached by the caller; a failed
   *  lookup is false. */
  related(login: string): Promise<boolean>;
  /** The answer `related` would give from its cache alone, or undefined (not known). */
  relatedCached?(login: string): boolean | undefined;
};

export type CollabPeer = {
  /** Connects when signed in and a rendezvous is configured. Idempotent. */
  start(): Promise<void>;
  /** Closes links and the rendezvous. Safe to call when not started. */
  stop(): void;
  /** Resolves when in-flight ctl and outbox work has finished (bounded), after stop(). */
  drain(): Promise<void>;
  rendezvousStatus(): RendezvousStatus;
  /** The home relay in use (started), else as it resolves now. */
  homeRelay(): HomeRelay;
  /** The home relay and every contact-relay socket open now; [] when not started. */
  relaySockets(): RelaySocketStatus[];
  /**
   * Resolves the home relay again (the settings or the Tailscale relay changed). Started: a new
   * URL moves every socket to it without closing PeerLinks and tells connected contacts (`relay`
   * ctl); no URL any more closes the relay sockets ("unconfigured") but keeps PeerLinks up. Not
   * started: only the status changes (the caller starts it).
   */
  reconfigure(): Promise<void>;
  requests(): IncomingRequest[];
  approve(input: { login: string }): Promise<void>;
  decline(input: { login: string }): Promise<void>;
  presence(): Presence;
  /** Statuses contacts sent us, for the ones shown online. A contact on an older Jarvis sends
   *  none and is not listed (plain online/offline). */
  contactStatuses(): Record<string, ContactStatus>;
  /** Our status changed: sends it to every connected contact (deduplicated per link). */
  broadcastStatus(): void;
  /** Reachable over a live link (pong-based), whatever status it shows: rooms use this, so a
   *  contact who appears offline still serves its rooms. */
  reachable(login: string): boolean;
  /** Queues our contact-request to `inviter` and tries to send it right away. A "github-card"
   *  request (their discovery card, no invite) carries our own random `nonce`. */
  queueRequest(inviter: Contact, invite: { nonce: string; source?: "github-card" }): Promise<void>;
  /** We hold their pending request and just accepted their invite: accept it. */
  queueAccept(contact: Contact, nonce: string): Promise<boolean>;
  /** Sends `{ t: "relay" }` with our current home relay to every connected contact. */
  announceRelay(): void;
  /** A contact was removed or blocked locally. */
  forget(login: string, mbox: string | undefined): void;
  /** Resolves once the current outbox pass (if any) has finished. */
  idle(): Promise<void>;
  /** The live link to a contact's mailbox, dialling when there is none. */
  link(mbox: string): Promise<PeerLink>;
  /** True when that contact answered a ping within ONLINE_MS, or its live link is under 10 s old
   *  (no ping round-trip yet). A half-open link fails this. */
  isOnline(link: PeerLink): boolean;
  /** Sends `room-join` for `project` to the contact at `mbox`, dialling when needed. */
  requestRoomJoin(mbox: string, project: string): Promise<void>;
  /** Sends `fix-join` for a fix team to the contact at `mbox`, dialling when needed. */
  requestFixJoin(mbox: string, team: string): Promise<void>;
  /** STUN/TURN servers the rendezvous handed out (calls use the same ones); [] when offline. */
  iceServers(): IceServer[];
  /** Queues a chat frame to an active contact, sent on the `chat` label. "chat:rcpt" is sent
   *  once; the others stay until the chat service drops them (the peer answered). */
  enqueueChat(toMbox: string, kind: ChatOutboxKind, payload: string): void;
  /** Drops queued chat frames of `kind` to `toMbox` that `match` selects. */
  dropChat(toMbox: string, kind: ChatOutboxKind, match: (payload: string) => boolean): void;
  /** Makes `toMbox`'s queued chat frames due now (it can take them: it just acked a group). */
  releaseChat(toMbox: string): void;
  /** A contact's device key to verify their signed chat with: the stored one, re-read from
   *  GitHub at most every 10 minutes. Undefined when there is none. */
  contactKey(contact: Contact): Promise<string | undefined>;
  /** Sends `room-list` for `project` to the contact at `mbox`, dialling when needed. */
  requestRoomList(mbox: string, project: string): Promise<void>;
  /** Tells a contact its access to `project` is gone (`room-denied`); queued when offline. */
  notifyRoomDenied(mbox: string, project: string, reason: "no-role" | "no-project"): void;
  /** Tells a contact its access to a fix team is gone (`fix-denied`); queued when offline. */
  notifyFixDenied(mbox: string, team: string, reason: "removed" | "no-role" | "closed"): void;
  /** Drops a still-queued `room-denied` for `project` to `mbox` (access was given back). */
  cancelRoomDenied(mbox: string, project: string): void;
};

export type ChatOutboxKind = "chat:msg" | "chat:conv" | "chat:rcpt" | "chat:op" | "chat:missed";
const isChatKind = (kind: string): boolean => kind.startsWith("chat:");

const CTL_MAX_BYTES = 16 * 1024;
const PING_MS = 20_000;
const ONLINE_MS = 50_000;
const SWEEP_MS = 5_000;
const OUTBOX_MS = 60_000;
const OUTBOX_MAX_AGE_MS = 7 * 86_400_000;
const STRANGER_CLOSE_MS = 30_000;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 60;
const IDLE_CLOSE_MS = 5 * 60_000;
/** Reconnect backoff of every relay socket: exponential, capped at 60 s. */
const RELAY_BACKOFF = { minMs: 1_000, maxMs: 60_000 };
const DIAL_PER_CONTACT_MS = 60_000;
const DIAL_MAX_PER_MIN = 10;
const MAX_CARDS = 20;
const MAX_CARDS_PER_NONCE = 3;
const VERIFY_CACHE_MS = 10 * 60_000;
const VERIFY_CACHE_MAX = 200;
const LOOKUPS_PER_LOGIN_MIN = 6;
const LOOKUPS_GLOBAL_MIN = 30;
const KEY_REFRESH_MS = 10 * 60_000;
const OUTBOX_BACKOFF_MIN_MS = 60_000;
const OUTBOX_BACKOFF_MAX_MS = 30 * 60_000;
const HINTS_MAX = 1000;
const DRAIN_MAX_MS = 3_000;
const LOG_EVERY_MS = 60_000;
/** Status frames per contact: a burst of STATUS_BURST, then one a second; the newest of a
 *  faster stream is applied when the second is up. */
const STATUS_BURST = 5;
const STATUS_EVERY_MS = 1_000;
/** Status changes reach the status service (and so the windows) at most every 250 ms. */
const STATUS_PUSH_MS = 250;
const JOIN_WINDOW_MS = 60_000;
const JOIN_MAX = 10;
/** room-list has its own budget, apart from joins. */
const LIST_MAX = 10;
/** room-list per minute per contact across all projects. */
const LIST_TOTAL_MAX = 30;
/** Card requests (no invite): pending at once, and offers or requests per sender and overall. */
const MAX_CARD_REQUESTS = 10;
const CARD_WINDOW_MS = 60 * 60_000;
const CARD_PER_LOGIN = 12;
const CARD_TOTAL = 60;
const declinedKey = (login: string): string => `declined:${normalizeLogin(login)}`;
/** A contact we asked from their discovery card (its relay is held to the stranger rule). */
const cardOutKey = (mbox: string): string => `cardout:${mbox}`;
/** Follow checks for offers whose login is not authenticated yet (unknown answers only). */
const RELATION_WINDOW_MS = 10 * 60_000;
const RELATION_LOOKUPS_MAX = 20;
/** A declined card request: that sender's next card requests are ignored this long. */
const CARD_DECLINED_MS = 24 * 60 * 60_000;
/** A card request nobody answered is dropped (and the sender told) after this. */
const CARD_REQUEST_TTL_MS = 7 * 86_400_000;

type Requester = {
  login: string;
  name?: string;
  fp: string;
  mbox: string;
  publicSsh: string;
};
type Ctl =
  | {
      t: "contact-request";
      /** Our invite's nonce, or (source "github-card") the requester's own correlation id. */
      nonce: string;
      /** The key the invite or card named: must be ours. */
      inviteFp: string;
      requester: Requester;
      relay?: string;
      source?: "github-card";
    }
  | { t: "contact-accept"; nonce: string; relay?: string }
  | { t: "relay"; relay: string }
  | {
      t: "contact-decline";
      nonce: string;
      reason: "replay" | "expired" | "declined";
    }
  | { t: "ack"; ref: "contact-accept" | "contact-decline"; nonce: string }
  | { t: "ping"; n: number }
  | { t: "pong"; n: number }
  | { t: "room-join"; project: string }
  | {
      t: "room-joined";
      project: string;
      team: string;
      members: { name: string; token: string }[];
    }
  | { t: "room-denied"; project: string; reason: "no-role" | "no-project" }
  | { t: "fix-join"; team: string }
  | { t: "fix-joined"; team: string; members: { name: string; token: string }[] }
  | {
      t: "fix-denied";
      team: string;
      reason: "not-member" | "no-role" | "closed" | "removed";
    }
  | { t: "room-list"; project: string }
  | { t: "room-rooms"; project: string; rooms: ListedRoom[] }
  | ({ t: "status" } & ContactStatus);

/** `host/owner/repo` as projectKeyFromRemote writes it: lowercase, no dot segments. */
const PROJECT_KEY = /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/;
const TEAM = /^j-[0-9a-f]{12}$/;
const FIX_DENIED_REASONS = ["not-member", "no-role", "closed", "removed"] as const;
const MEMBER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const ROOM_TOKEN = /^[0-9a-f]{64}$/;
/** One agent identity per contact (`<login>-agent`, all its agents post as it), plus optionally
 *  the person (`<login>-user`, R-A2-1): first the agent, then the person. */
const MAX_ROOM_MEMBERS = 2;
const ROOM_ID = /^[0-9a-f]{32}$/;

function parseProject(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 200 || !PROJECT_KEY.test(v)) return undefined;
  return v.split("/").some((seg) => seg === "." || seg === "..") ? undefined : v;
}

function parseListedRooms(v: unknown): ListedRoom[] | undefined {
  if (!Array.isArray(v) || v.length > ROOMS_LISTED_MAX) return undefined;
  const out: ListedRoom[] = [];
  for (const r of v) {
    if (!isObject(r)) return undefined;
    const keys = Object.keys(r).sort().join(",");
    if (
      keys !== "closed,id,lastActivity,lastSeq" &&
      keys !== "closed,id,lastActivity,lastSeq,title"
    ) {
      return undefined;
    }
    const { id, lastSeq, closed, lastActivity, title } = r;
    if (typeof id !== "string" || !ROOM_ID.test(id)) return undefined;
    if (typeof lastSeq !== "number" || !Number.isSafeInteger(lastSeq) || lastSeq < 0) {
      return undefined;
    }
    if (typeof closed !== "boolean") return undefined;
    if (typeof lastActivity !== "string" || lastActivity.length > 40) return undefined;
    if (Number.isNaN(Date.parse(lastActivity))) return undefined;
    if (title !== undefined && (typeof title !== "string" || title.length > ROOM_TITLE_MAX)) {
      return undefined;
    }
    const clean = typeof title === "string" ? title.replace(DISPLAY_CONTROLS, "").trim() : "";
    out.push({ id, lastSeq, closed, lastActivity, ...(clean !== "" ? { title: clean } : {}) });
  }
  return out;
}

function parseRoomMembers(v: unknown): { name: string; token: string }[] | undefined {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_ROOM_MEMBERS) return undefined;
  const out: { name: string; token: string }[] = [];
  for (const m of v) {
    if (!isObject(m) || Object.keys(m).sort().join(",") !== "name,token") return undefined;
    const { name, token } = m;
    if (typeof name !== "string" || !MEMBER_NAME.test(name)) return undefined;
    if (typeof token !== "string" || !ROOM_TOKEN.test(token)) return undefined;
    if (out.some((o) => o.name === name || o.token === token)) return undefined;
    out.push({ name, token });
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseRequester(v: unknown): Requester | undefined {
  if (!isObject(v)) return undefined;
  const { login, name, fp, mbox, publicSsh } = v;
  if (typeof login !== "string" || !GITHUB_LOGIN_PATTERN.test(login)) return undefined;
  if (name !== undefined && (typeof name !== "string" || name.length > 100)) return undefined;
  const cleanName =
    typeof name === "string" ? name.replace(DISPLAY_CONTROLS, "").trim() : undefined;
  if (typeof fp !== "string" || !SSH_FINGERPRINT_PATTERN.test(fp)) return undefined;
  if (typeof mbox !== "string" || !MAILBOX_PATTERN.test(mbox)) return undefined;
  if (typeof publicSsh !== "string" || publicSsh.length > 1024) return undefined;
  return {
    login,
    ...(cleanName ? { name: cleanName } : {}),
    fp,
    mbox,
    publicSsh,
  };
}

/** Strict: unknown `t`, a wrong field, or an extra field gives undefined. */
export function parseCtl(text: string): Ctl | undefined {
  if (Buffer.byteLength(text, "utf8") > CTL_MAX_BYTES) return undefined;
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(j)) return undefined;
  const keys = Object.keys(j).sort().join(",");
  switch (j["t"]) {
    case "contact-request": {
      const { nonce, inviteFp, relay, source } = j;
      if (
        keys !== "inviteFp,nonce,requester,t" &&
        keys !== "inviteFp,nonce,relay,requester,t" &&
        keys !== "inviteFp,nonce,requester,source,t" &&
        keys !== "inviteFp,nonce,relay,requester,source,t"
      )
        return undefined;
      if (source !== undefined && source !== "github-card") return undefined;
      if (relay !== undefined && parseRelayUrl(relay) === undefined) return undefined;
      if (typeof nonce !== "string" || !INVITE_NONCE_PATTERN.test(nonce)) return undefined;
      if (typeof inviteFp !== "string" || !SSH_FINGERPRINT_PATTERN.test(inviteFp)) return undefined;
      const requester = parseRequester(j["requester"]);
      if (!requester) return undefined;
      return {
        t: "contact-request",
        nonce,
        inviteFp,
        requester,
        ...(typeof relay === "string" ? { relay } : {}),
        ...(source === "github-card" ? { source } : {}),
      };
    }
    case "contact-accept": {
      if (keys !== "nonce,t" && keys !== "nonce,relay,t") return undefined;
      if (typeof j["nonce"] !== "string" || !INVITE_NONCE_PATTERN.test(j["nonce"]))
        return undefined;
      const relay = j["relay"];
      if (relay !== undefined && parseRelayUrl(relay) === undefined) return undefined;
      return {
        t: "contact-accept",
        nonce: j["nonce"],
        ...(typeof relay === "string" ? { relay } : {}),
      };
    }
    case "relay": {
      if (keys !== "relay,t") return undefined;
      const relay = parseRelayUrl(j["relay"]);
      return relay === undefined ? undefined : { t: "relay", relay };
    }
    case "contact-decline": {
      if (keys !== "nonce,reason,t") return undefined;
      const { nonce, reason } = j;
      if (typeof nonce !== "string" || !INVITE_NONCE_PATTERN.test(nonce)) return undefined;
      if (reason !== "replay" && reason !== "expired" && reason !== "declined") return undefined;
      return { t: "contact-decline", nonce, reason };
    }
    case "ack": {
      if (keys !== "nonce,ref,t") return undefined;
      const { nonce, ref } = j;
      if (typeof nonce !== "string" || !INVITE_NONCE_PATTERN.test(nonce)) return undefined;
      if (ref !== "contact-accept" && ref !== "contact-decline") return undefined;
      return { t: "ack", ref, nonce };
    }
    case "ping":
    case "pong": {
      if (keys !== "n,t") return undefined;
      const n = j["n"];
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return undefined;
      return { t: j["t"], n };
    }
    case "room-join": {
      if (keys !== "project,t") return undefined;
      const project = parseProject(j["project"]);
      return project === undefined ? undefined : { t: "room-join", project };
    }
    case "room-list": {
      if (keys !== "project,t") return undefined;
      const project = parseProject(j["project"]);
      return project === undefined ? undefined : { t: "room-list", project };
    }
    case "room-rooms": {
      if (keys !== "project,rooms,t") return undefined;
      const project = parseProject(j["project"]);
      const rooms = parseListedRooms(j["rooms"]);
      return project === undefined || rooms === undefined
        ? undefined
        : { t: "room-rooms", project, rooms };
    }
    case "room-joined": {
      if (keys !== "members,project,t,team") return undefined;
      const project = parseProject(j["project"]);
      const team = j["team"];
      const members = parseRoomMembers(j["members"]);
      if (project === undefined || members === undefined) return undefined;
      if (typeof team !== "string" || !TEAM.test(team)) return undefined;
      return { t: "room-joined", project, team, members };
    }
    case "status": {
      const st = parseStatusFrame(j);
      return st === undefined ? undefined : { t: "status", ...st };
    }
    case "fix-join": {
      if (keys !== "t,team") return undefined;
      const team = j["team"];
      return typeof team === "string" && TEAM.test(team) ? { t: "fix-join", team } : undefined;
    }
    case "fix-joined": {
      if (keys !== "members,t,team") return undefined;
      const team = j["team"];
      const members = parseRoomMembers(j["members"]);
      if (members === undefined || typeof team !== "string" || !TEAM.test(team)) return undefined;
      return { t: "fix-joined", team, members };
    }
    case "fix-denied": {
      if (keys !== "reason,t,team") return undefined;
      const { team, reason } = j;
      if (typeof team !== "string" || !TEAM.test(team)) return undefined;
      const known = FIX_DENIED_REASONS.find((r) => r === reason);
      if (known === undefined) return undefined;
      return { t: "fix-denied", team, reason: known };
    }
    case "room-denied": {
      if (keys !== "project,reason,t") return undefined;
      const project = parseProject(j["project"]);
      const reason = j["reason"];
      if (project === undefined) return undefined;
      if (reason !== "no-role" && reason !== "no-project") return undefined;
      return { t: "room-denied", project, reason };
    }
    default:
      return undefined;
  }
}

/** The key line GitHub lists, without a trailing comment. */
const keyCore = (line: string): string => line.trim().split(/\s+/).slice(0, 2).join(" ");

export function createCollabPeer(deps: CollabPeerDeps): CollabPeer {
  const { store } = deps;
  const timers: PeerTimers = deps.timers ?? {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const log = deps.log ?? (() => undefined);

  let rv: RelayRouter | undefined;
  let links: PeerLinks | undefined;
  let home: HomeRelay = deps.homeRelay();
  /** Embedded-relay URLs we have used as home; dropped from the router once that relay stops. */
  const embeddedHomes = new Set<string>();
  /** Notes the embedded relay when it is the home now; closes left-behind ones that stopped. */
  const sweepEmbedded = (r: RelayRouter): void => {
    const running = relayKey(deps.embeddedRelay?.());
    const now = relayKey(home.url);
    if (running !== undefined && running === now) embeddedHomes.add(running);
    for (const url of [...embeddedHomes]) {
      if (url === running) continue;
      embeddedHomes.delete(url);
      if (r.dropPrevious(url)) log("collab: our Tailscale relay stopped; its socket closed");
    }
  };
  let rvState: RendezvousStatus = home.url === undefined ? "unconfigured" : "offline";
  let startPromise: Promise<void> | undefined;
  let generation = 0;
  let handles: unknown[] = [];

  const live = new Map<string, PeerLink>();
  const connecting = new Map<string, Promise<PeerLink>>();
  const wired = new WeakSet<PeerLink>();
  const released = new WeakSet<PeerLink>();
  /** Open links we dialled on a hint (stranger links, so not in `live`): reused for retries. */
  const hintedOut = new Map<string, PeerLink>();
  /** Links already handed to onLink (Slice-1 I1: only once their peer is an active contact). */
  const notified = new WeakSet<PeerLink>();
  const lastPong = new Map<string, number>();
  /** Statuses contacts sent (validated), by login; gone with their last link. */
  const peerStatus = new Map<string, ContactStatus>();
  /** Contacts whose Jarvis sends statuses (it understands ours). */
  const statusCapable = new Set<string>();
  /** The status frame last sent on each link: a change is sent once. */
  const sentStatus = new WeakMap<PeerLink, string>();
  /** Links whose peer pinged us, so it holds us as an active contact and keeps what we send:
   *  a status sent before that (mid-handshake) may have been dropped, so the first ping's
   *  answer carries it again. */
  const statusHeard = new WeakSet<PeerLink>();
  const strangerTimers = new Set<unknown>();
  /** Keys for a peer that is no longer a contact (a decline we still owe). */
  type Hint = { login: string; fp: string; publicSsh: string; relay?: string };
  const hints = new Map<string, Hint>();
  const setHint = (mbox: string, h: Hint): void => {
    hints.delete(mbox);
    hints.set(mbox, h);
    // LRU: the oldest hint goes first.
    if (hints.size > HINTS_MAX) hints.delete(hints.keys().next().value as string);
  };
  const inflight = new Set<Promise<unknown>>();
  const track = <T>(p: Promise<T>): Promise<T> => {
    inflight.add(p);
    const done = (): void => {
      inflight.delete(p);
    };
    p.then(done, done);
    return p;
  };
  const keyChecked = new Map<string, number>();
  const lastLog = new Map<string, number>();
  const logLimited = (key: string, line: string): void => {
    const t = deps.now();
    const last = lastLog.get(key);
    if (last !== undefined && t - last < LOG_EVERY_MS) return;
    lastLog.delete(key);
    lastLog.set(key, t);
    if (lastLog.size > 100) lastLog.delete(lastLog.keys().next().value as string);
    log(line);
  };

  const closedLinks = new WeakSet<PeerLink>();
  const lastUse = new WeakMap<PeerLink, number>();
  const openedAt = new WeakMap<PeerLink, number>();
  const verifiedLinks = new WeakSet<PeerLink>();
  const verifyCache = new Map<string, number>();
  const lookupTimes = new Map<string, number[]>();
  let lookupAll: number[] = [];
  const lastDial = new Map<string, number>();
  let dials: number[] = [];
  let pingN = 0;
  let lastPresence = "{}";
  let serial: Promise<void> = Promise.resolve();
  let flushing: Promise<void> | undefined;
  let again = false;

  const contactByMbox = (mbox: string): Contact | undefined =>
    store.contacts().find((c) => c.mbox === mbox && c.state !== "blocked");

  /** Keys we can dial with when the peer is not (or no longer) a resolvable contact. */
  const hintFor = (mbox: string): Hint | undefined => {
    const h = hints.get(mbox);
    if (h) return h;
    const card = store.pendingRequests().find((r) => r.mbox === mbox);
    return card
      ? {
          login: card.login,
          fp: card.fp,
          publicSsh: card.publicSsh,
          ...(card.relay === undefined ? {} : { relay: card.relay }),
        }
      : undefined;
  };
  /** The relay a contact we answered or approved listens on: tried first. */
  const relayOf = (mbox: string): string | undefined => {
    const c = contactByMbox(mbox);
    if (c?.state === "pending-outgoing" && store.githubData(cardOutKey(mbox)) !== undefined) {
      // A relay from a discovery card, not yet answered: wss:// only (or our own home), like a
      // stranger's. Their invite we chose to accept may name ws://; a public card may not.
      return strangerRelay(c.relay);
    }
    return c?.state === "active" || c?.state === "pending-outgoing" ? c.relay : undefined;
  };
  /** Someone only asking us (card, hint, pending-incoming contact): their offer reached us on our
   *  home relay, so that goes first and the relay they named is the fallback. */
  const fallbackRelayOf = (mbox: string): string | undefined => {
    const c = contactByMbox(mbox);
    return strangerRelay(
      (c?.state === "pending-incoming" ? c.relay : undefined) ?? hintFor(mbox)?.relay,
    );
  };
  /** A relay named by someone we have not approved: `wss://` only (or our own home relay). The
   *  `ws://` LAN/tailnet exception is for active contacts and our home, never for a stranger,
   *  who could otherwise point our socket at any host on our network. */
  const strangerRelay = (url: string | undefined): string | undefined => {
    const key = relayKey(url);
    if (key === undefined) return undefined;
    if (key.startsWith("wss://")) return key;
    return key === relayKey(rv?.home() ?? home.url) ? key : undefined;
  };

  function expireCards(): void {
    for (const card of store.pendingRequests()) {
      if (card.source === "github-card") {
        // No invite behind it: it lapses on its own clock.
        if (deps.now() - card.receivedAt > CARD_REQUEST_TTL_MS) void decideOwed(card, "expired");
        continue;
      }
      const issued = store.issuedInvite(card.nonce);
      if (issued && issued.consumedAt === undefined && deps.now() < issued.exp) continue;
      // The requester is told why, so its pending contact does not linger.
      const reason = issued?.consumedAt !== undefined ? "replay" : "expired";
      void decideOwed(card, reason);
    }
  }

  const toCard = (r: PendingRequest): IncomingRequest => ({
    login: r.login,
    displayLogin: r.displayLogin,
    ...(r.name ? { name: r.name } : {}),
    fp: r.fp,
    receivedAt: r.receivedAt,
    ...(r.source === "github-card" ? { source: r.source } : {}),
  });
  const requests = (): IncomingRequest[] => {
    expireCards();
    return store.pendingRequests().map(toCard);
  };
  const pushRequests = (): void => deps.push({ requests: requests() });
  const pushContacts = (): void => deps.push({ contacts: store.contacts() });

  const reachableLogin = (login: string): boolean => {
    const at = lastPong.get(login);
    return at !== undefined && deps.now() - at < ONLINE_MS;
  };
  const presenceMap = (): Presence => {
    const out: Presence = {};
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      // Appear offline: reachable, shown offline.
      const shown = reachableLogin(c.login) && peerStatus.get(c.login)?.status !== "offline";
      out[c.login] = shown ? "online" : "offline";
    }
    return out;
  };
  const contactStatuses = (): Record<string, ContactStatus> => {
    const out: Record<string, ContactStatus> = {};
    const now = deps.now();
    for (const c of store.contacts()) {
      if (c.state !== "active" || !reachableLogin(c.login)) continue;
      const st = peerStatus.get(c.login);
      if (st === undefined || st.status === "offline") continue;
      // Their "clear after" passed on our clock: the message goes, the status stays until
      // they send the next one.
      out[c.login] = st.until !== undefined && st.until <= now ? { status: st.status } : { ...st };
    }
    return out;
  };
  const fireStatusChanged = (): void => {
    try {
      deps.status?.onChange?.();
    } catch (e) {
      log(`collab status: ${String(e)}`);
    }
  };
  // Leading and trailing: the first change goes at once, a burst after it as one more.
  let statusPushedAt: number | undefined;
  let statusPushTimer: unknown;
  const statusChanged = (): void => {
    const now = deps.now();
    if (statusPushedAt === undefined || now - statusPushedAt >= STATUS_PUSH_MS) {
      statusPushedAt = now;
      fireStatusChanged();
      return;
    }
    if (statusPushTimer !== undefined) return;
    statusPushTimer = timers.setTimeout(() => {
      statusPushTimer = undefined;
      statusPushedAt = deps.now();
      fireStatusChanged();
    }, STATUS_PUSH_MS);
  };
  const statusBucket = new Map<string, { tokens: number; at: number }>();
  const statusPending = new Map<string, ContactStatus>();
  const statusTimers = new Map<string, unknown>();
  /** A status frame may be applied now (token bucket per contact). */
  const statusAllowed = (login: string): boolean => {
    const now = deps.now();
    const b = statusBucket.get(login) ?? { tokens: STATUS_BURST, at: now };
    b.tokens = Math.min(STATUS_BURST, b.tokens + (now - b.at) / STATUS_EVERY_MS);
    b.at = now;
    statusBucket.set(login, b);
    if (statusBucket.size > 500) statusBucket.delete(statusBucket.keys().next().value as string);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
  const applyPeerStatus = (login: string, st: ContactStatus): void => {
    const before = JSON.stringify(peerStatus.get(login) ?? null);
    peerStatus.set(login, st);
    if (JSON.stringify(st) !== before) statusChanged();
    pushPresenceIfChanged();
  };
  const dropPeerStatus = (login: string): void => {
    if (peerStatus.delete(login)) statusChanged();
  };
  const pushPresenceIfChanged = (): void => {
    const p = presenceMap();
    const s = JSON.stringify(p);
    if (s === lastPresence) return;
    lastPresence = s;
    deps.push({ presence: p });
    // Statuses are listed for contacts shown online: theirs come and go with presence.
    statusChanged();
  };

  /** Our home relay for the handshake and announcements: the one we listen on. */
  const ownRelay = (): string | undefined => parseRelayUrl(rv?.home() ?? home.url);
  const relayField = (): { relay: string } | Record<string, never> => {
    const relay = ownRelay();
    return relay === undefined ? {} : { relay };
  };

  const sendOn = (link: PeerLink, msg: Ctl): void => {
    link.channel("ctl").send(JSON.stringify(msg));
  };
  /** Our status to the contact on `link`, when it differs from what that link last got. */
  const sendStatus = (link: PeerLink, onPing = false): void => {
    if (!deps.status || closedLinks.has(link)) return;
    if (onPing && !statusHeard.has(link)) {
      statusHeard.add(link);
      sentStatus.delete(link);
    }
    if (contactByMbox(link.remote.mbox)?.state !== "active") return;
    let text: string;
    try {
      text = JSON.stringify({ t: "status", ...deps.status.wire() });
    } catch (e) {
      log(`collab status: ${String(e)}`);
      return;
    }
    if (sentStatus.get(link) === text) return;
    try {
      link.channel("ctl").send(text);
      sentStatus.set(link, text);
    } catch {
      // the link is going away
    }
  };
  /** Appear offline hides us from a contact whose Jarvis does not know statuses by not
   *  answering its pings; one that sent a status gets the pong and our "offline". */
  const hideFrom = (login: string): boolean =>
    deps.status !== undefined &&
    !statusCapable.has(login) &&
    deps.status.wire().status === "offline";

  // ---- contact keys ----------------------------------------------------

  const keyMatches = (k: string, c: Contact): boolean => {
    try {
      return sshFingerprint(k) === c.fp && sshMailbox(k) === c.mbox;
    } catch {
      return false;
    }
  };

  /** Re-reads the contact's keys from GitHub. A failed lookup (rate limit,
   *  offline) says nothing about revocation: the stored key is kept. */
  async function refreshKey(c: Contact): Promise<"listed" | "revoked" | "unknown"> {
    keyChecked.set(c.login, deps.now());
    let listed: string[];
    try {
      listed = await deps.github.signingKeysOf(c.login, { fresh: true });
    } catch {
      return "unknown";
    }
    const match = listed.find((k) => keyMatches(k, c));
    if (!match) {
      store.setContactKey(c.login, undefined);
      return "revoked";
    }
    store.setContactKey(c.login, match);
    return "listed";
  }

  /** Keys a contact's signaling may be verified against: the stored key, which
   *  GitHub is asked about at most every 10 minutes. */
  async function contactKeys(c: Contact): Promise<string[]> {
    const stored = store.contactKey(c.login);
    const checked = keyChecked.get(c.login);
    if (stored && checked !== undefined && deps.now() - checked < KEY_REFRESH_MS) return [stored];
    await refreshKey(c);
    // GitHub unreachable on a first verification: nothing to verify against.
    const key = store.contactKey(c.login);
    return key ? [key] : [];
  }

  async function refreshLiveKeys(): Promise<void> {
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      const link = live.get(c.mbox);
      if (!link || closedLinks.has(link)) continue;
      if ((await refreshKey(c)) === "revoked") {
        logLimited(
          `revoked:${c.login}`,
          `collab peer: ${c.login}'s key is no longer on GitHub; link closed`,
        );
        link.close();
      }
    }
  }

  // ---- links -----------------------------------------------------------

  /** A link opened by someone who was a stranger at the time (their request
   *  card) is the same authenticated key once they are an active contact:
   *  treat it as a contact link from then on, so pings, pongs and presence work
   *  on it and it is not closed as a stranger link. */
  function isStranger(link: PeerLink): boolean {
    return link.remote.stranger === true && contactByMbox(link.remote.mbox)?.state !== "active";
  }
  function promote(link: PeerLink): void {
    if (isStranger(link) || closedLinks.has(link)) return;
    if (link.remote.stranger) {
      if (!live.has(link.remote.mbox)) live.set(link.remote.mbox, link);
      // The peer is an active contact now: the link may carry any channel from here on.
      links?.promote(link.remote.mbox);
    }
    // Slice-1 I1: feature channels only for an active contact (a pending or blocked one, or
    // a link dialled for a decline, carries ctl alone).
    if (notified.has(link) || contactByMbox(link.remote.mbox)?.state !== "active") return;
    notified.add(link);
    notifyLink(link);
  }
  function notifyLink(link: PeerLink): void {
    if (!released.has(link)) {
      // A contact is reachable again: chat owed to it need not wait out its back-off.
      released.add(link);
      if (store.outbox().some((e) => e.toMbox === link.remote.mbox && isChatKind(e.kind))) {
        store.releaseOutboxFor(link.remote.mbox, "chat:");
        void flush();
      }
    }
    sendRelay(link);
    // Our status first, so a contact's Jarvis knows we speak statuses before its first ping.
    sendStatus(link);
    try {
      deps.onLink?.(link);
    } catch (e) {
      log(`collab onLink: ${String(e)}`);
    }
  }
  /** Tells the contact on `link` our home relay; nothing when we have none. */
  function sendRelay(link: PeerLink): void {
    const relay = ownRelay();
    if (relay === undefined) return;
    try {
      sendOn(link, { t: "relay", relay });
    } catch {
      // the link is going away
    }
  }

  function register(link: PeerLink): void {
    if (wired.has(link)) return;
    wired.add(link);
    if (!link.remote.stranger) {
      live.set(link.remote.mbox, link);
      promote(link);
    }
    lastUse.set(link, deps.now());
    openedAt.set(link, deps.now());
    if (link.remote.stranger) {
      // A stranger link is for one request: it never outlives 30 s.
      const h = timers.setTimeout(() => {
        strangerTimers.delete(h);
        if (!isStranger(link)) {
          promote(link);
          return;
        }
        link.close();
      }, STRANGER_CLOSE_MS);
      strangerTimers.add(h);
      link.onClose(() => {
        timers.clearTimeout(h);
        strangerTimers.delete(h);
      });
    }
    const channel = link.channel("ctl");
    let windowStart = deps.now();
    let count = 0;
    channel.onMessage((text) => {
      const now = deps.now();
      if (now - windowStart > RATE_WINDOW_MS) {
        windowStart = now;
        count = 0;
      }
      if (++count > RATE_MAX) {
        link.close();
        return;
      }
      const msg = parseCtl(text);
      if (!msg) return;
      void track(handle(link, msg)).catch((e: unknown) => log(`collab ctl: ${String(e)}`));
    });
    link.onClose(() => {
      closedLinks.add(link);
      if (live.get(link.remote.mbox) === link) live.delete(link.remote.mbox);
      // Another live link to the same contact keeps their presence.
      if (live.has(link.remote.mbox)) return;
      const c = contactByMbox(link.remote.mbox);
      if (!c) return;
      const had = lastPong.delete(c.login);
      dropPeerStatus(c.login);
      if (had) pushPresenceIfChanged();
    });
  }

  function getLink(mbox: string): Promise<PeerLink> {
    const existing = live.get(mbox);
    if (existing) return Promise.resolve(existing);
    const out = hintedOut.get(mbox);
    if (out && !closedLinks.has(out) && isStranger(out)) return Promise.resolve(out);
    const pending = connecting.get(mbox);
    if (pending) return pending;
    if (!links) return Promise.reject(new Error("not-started"));
    const hint = hintFor(mbox);
    const p = links
      .connect(
        mbox,
        hint
          ? {
              login: hint.login,
              fp: hint.fp,
              publicSshKeys: async () => [hint.publicSsh],
            }
          : undefined,
      )
      .then((link) => {
        register(link);
        promote(link);
        if (isStranger(link) && !closedLinks.has(link)) {
          hintedOut.set(mbox, link);
          link.onClose(() => {
            if (hintedOut.get(mbox) === link) hintedOut.delete(mbox);
          });
        }
        lastUse.set(link, deps.now());
        return link;
      })
      .finally(() => connecting.delete(mbox));
    connecting.set(mbox, p);
    return p;
  }

  // ---- outbox ----------------------------------------------------------

  const retryDelay = (attempts: number): number =>
    Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_MIN_MS * 2 ** Math.min(attempts, 10));

  async function pass(): Promise<void> {
    const failed = new Set<string>();
    for (const e of store.outbox()) {
      if (deps.now() - e.createdAt > OUTBOX_MAX_AGE_MS) {
        store.removeOutbox(e.id);
        // A request nobody answered in a week is given up: no contact left pending forever.
        if (e.kind === "contact-request") {
          const c = contactByMbox(e.toMbox);
          if (c?.state === "pending-outgoing") {
            store.removeContact(c.login);
            store.deleteSentNonce(c.mbox);
            pushContacts();
          }
        }
        continue;
      }
      const chat = isChatKind(e.kind);
      // Chat goes to active contacts only; one removed or blocked since is owed nothing.
      if (chat && contactByMbox(e.toMbox)?.state !== "active") {
        store.removeOutbox(e.id);
        continue;
      }
      if (e.nextAttemptAt > deps.now() || failed.has(e.toMbox)) continue;
      // An entry stays until the peer answers (accept/decline) or acks: a link can
      // look open while the peer has restarted, so "sent" is not "delivered".
      const next = deps.now() + retryDelay(e.attempts);
      try {
        const link = await getLink(e.toMbox);
        // Only an open link counts as sent: a closed one buffers silently.
        if (closedLinks.has(link)) throw new Error("closed");
        link.channel(chat ? "chat" : "ctl").send(e.payload);
        lastUse.set(link, deps.now());
        // Sent once: a receipt (re-sent on the next message anyway), and a room-denied or
        // fix-denied, which is a notice, not a request (the member also learns it on its next
        // read or join).
        if (e.kind === "chat:rcpt" || e.kind === "room-denied" || e.kind === "fix-denied") {
          store.removeOutbox(e.id);
        } else store.scheduleOutboxRetry(e.id, next);
      } catch {
        store.scheduleOutboxRetry(e.id, next);
        failed.add(e.toMbox);
      }
    }
  }

  function flush(): Promise<void> {
    if (rvState !== "ready" || !links) return flushing ?? Promise.resolve();
    if (flushing) {
      again = true;
      return flushing;
    }
    flushing = track(
      (async () => {
        try {
          do {
            again = false;
            await pass();
          } while (again && rvState === "ready");
        } finally {
          // Cleared in the same tick as the last `again` check: a flush that lands between the
          // two would set `again` for a loop that has ended, and wait out the 60 s back-off.
          flushing = undefined;
        }
      })(),
    ).catch((e: unknown) => log(`collab outbox: ${String(e)}`));
    return flushing;
  }

  function enqueue(toMbox: string, msg: Ctl): void {
    store.enqueueOutbox({
      toMbox,
      kind: msg.t,
      payload: JSON.stringify(msg),
      createdAt: deps.now(),
    });
    void flush();
  }

  // ---- presence --------------------------------------------------------

  /** Pings only links that are already up; it never dials. */
  function pingAll(): void {
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      const link = live.get(c.mbox);
      if (!link || closedLinks.has(link)) continue;
      try {
        sendOn(link, { t: "ping", n: ++pingN });
      } catch {
        // the link is going away; its onClose handles presence
      }
    }
  }

  /** The panel (or a phone) asked for presence: keep live links warm and
   *  dial the contacts that have none, at most once a minute each and 10/min. */
  function presenceDemand(): void {
    if (rvState !== "ready" || !links) return;
    const now = deps.now();
    dials = dials.filter((t) => now - t < 60_000);
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      const link = live.get(c.mbox);
      if (link && !closedLinks.has(link)) {
        lastUse.set(link, now);
        continue;
      }
      const last = lastDial.get(c.mbox);
      if (last !== undefined && now - last < DIAL_PER_CONTACT_MS) continue;
      if (dials.length >= DIAL_MAX_PER_MIN) break;
      lastDial.set(c.mbox, now);
      dials.push(now);
      const n = ++pingN;
      void getLink(c.mbox)
        .then((l) => sendOn(l, { t: "ping", n }))
        .catch(() => undefined);
    }
  }

  function closeIdleLinks(): void {
    const now = deps.now();
    for (const [mbox, link] of [...live]) {
      if (now - (lastUse.get(link) ?? 0) > IDLE_CLOSE_MS) {
        live.delete(mbox);
        link.close();
      }
    }
  }

  // ---- ctl handling ----------------------------------------------------

  async function handle(link: PeerLink, msg: Ctl): Promise<void> {
    // A stranger link carries a contact-request and nothing else, except the ack of what we sent
    // over it (a decline dialled on a hint): an ack only clears our outbox to that same mailbox.
    if (isStranger(link) && msg.t !== "contact-request" && msg.t !== "ack") return;
    promote(link);
    // Anything a contact sends keeps the link warm: the side that never polls
    // presence must not close it from under the one that does.
    if (!isStranger(link)) lastUse.set(link, deps.now());
    switch (msg.t) {
      case "contact-request":
        return queued(() => onRequest(link, msg));
      case "contact-accept":
      case "contact-decline": {
        const c = contactByMbox(link.remote.mbox);
        if (!c) {
          // A repeat after the contact is gone: ack so the sender stops retrying.
          ackTo(link, msg);
          return;
        }
        if (c.state !== "pending-outgoing") {
          // A repeat (our ack was lost): acknowledge again, change nothing.
          ackTo(link, msg);
          return;
        }
        // The reply must echo the nonce of the request we sent. A contact written
        // before sent nonces were stored (schema v2) has none: its reply is accepted.
        const sent = store.sentNonce(c.mbox);
        if (sent !== undefined && msg.nonce !== sent) return;
        lastUse.set(link, deps.now());
        store.deleteSentNonce(c.mbox);
        if (msg.t === "contact-accept") {
          store.upsertContact({
            ...c,
            state: "active",
            ...(msg.relay === undefined ? {} : { relay: msg.relay }),
          });
          store.removeOutboxFor(c.mbox, "contact-request");
          promote(link);
        } else {
          store.removeContact(c.login);
          store.removeOutboxFor(c.mbox);
        }
        ackTo(link, msg);
        pushContacts();
        pushPresenceIfChanged();
        return;
      }
      case "relay": {
        // A contact's new home relay. Only a known, unblocked contact (connected or pending)
        // is stored; a stranger link never reaches here (see the guard above).
        const c = contactByMbox(link.remote.mbox);
        if (!c || c.state === "blocked" || c.relay === msg.relay) return;
        store.upsertContact({ ...c, relay: msg.relay });
        pushContacts();
        return;
      }
      case "ack": {
        // Ours was delivered and acted on: stop re-sending it.
        for (const e of store.outbox()) {
          if (e.toMbox !== link.remote.mbox || e.kind !== msg.ref) continue;
          if (nonceOf(e.payload) === msg.nonce) store.removeOutbox(e.id);
        }
        if (!store.outbox().some((e) => e.toMbox === link.remote.mbox)) {
          hints.delete(link.remote.mbox);
        }
        return;
      }
      case "ping": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active") return;
        if (!hideFrom(c.login)) sendOn(link, { t: "pong", n: msg.n });
        sendStatus(link, true);
        return;
      }
      case "pong": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active") return;
        lastPong.set(c.login, deps.now());
        sendStatus(link);
        pushPresenceIfChanged();
        return;
      }
      case "status": {
        // Contacts only (a stranger link never gets here), active ones.
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active") return;
        statusCapable.add(c.login);
        const { t: _t, ...st } = msg;
        if (statusAllowed(c.login)) {
          statusPending.delete(c.login);
          applyPeerStatus(c.login, st);
          return;
        }
        // Too fast: keep only the newest, applied once the contact's second is up.
        statusPending.set(c.login, st);
        if (!statusTimers.has(c.login)) {
          const login = c.login;
          statusTimers.set(
            login,
            timers.setTimeout(() => {
              statusTimers.delete(login);
              const next = statusPending.get(login);
              statusPending.delete(login);
              if (next !== undefined && store.contact(login)?.state === "active") {
                applyPeerStatus(login, next);
              }
            }, STATUS_EVERY_MS),
          );
        }
        return;
      }
      case "room-join": {
        // Contacts only (a stranger link never gets here), active, and not a flood.
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active" || !joinAllowed(c.login)) return;
        let reply: Ctl;
        try {
          const r = await deps.rooms?.join?.(c, msg.project);
          if (r === undefined) return;
          reply = r.ok
            ? { t: "room-joined", project: msg.project, team: r.team, members: r.members }
            : { t: "room-denied", project: msg.project, reason: r.reason };
        } catch {
          // Rooms are off or closing. Never log: nothing here may carry a token.
          reply = { t: "room-denied", project: msg.project, reason: "no-project" };
        }
        try {
          sendOn(link, reply);
        } catch {
          // the link is going away; the member asks again
        }
        return;
      }
      case "fix-join": {
        // Same gate and budget as room-join; rooms-host decides membership, role and room state.
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active" || !joinAllowed(c.login)) return;
        let reply: Ctl;
        try {
          const r = await deps.rooms?.fixJoin?.(c, msg.team);
          if (r === undefined) return;
          reply = r.ok
            ? { t: "fix-joined", team: msg.team, members: r.members }
            : { t: "fix-denied", team: msg.team, reason: r.reason };
        } catch {
          // Rooms are off or closing. Never log: nothing here may carry a token.
          reply = { t: "fix-denied", team: msg.team, reason: "closed" };
        }
        try {
          sendOn(link, reply);
        } catch {
          // the link is going away; the member asks again
        }
        return;
      }
      case "fix-joined":
      case "fix-denied": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active") return;
        if (msg.t === "fix-joined" && !roomMembersOk(msg.members)) return;
        deps.rooms?.fixReply?.(c, msg);
        return;
      }
      case "room-list": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active" || !listAllowed(c.login, msg.project)) return;
        let reply: Ctl;
        try {
          const r = await deps.rooms?.list?.(c, msg.project);
          if (r === undefined) return;
          reply = r.ok
            ? { t: "room-rooms", project: msg.project, rooms: r.rooms.slice(0, ROOMS_LISTED_MAX) }
            : { t: "room-denied", project: msg.project, reason: r.reason };
        } catch {
          reply = { t: "room-denied", project: msg.project, reason: "no-project" };
        }
        try {
          sendOn(link, reply);
        } catch {
          // the link is going away; the member asks again
        }
        return;
      }
      case "room-joined":
      case "room-rooms":
      case "room-denied": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active") return;
        if (msg.t === "room-joined" && !roomMembersOk(msg.members)) return;
        deps.rooms?.reply?.(c, msg);
        return;
      }
    }
  }

  /** Exactly our `<login>-agent` first, then optionally our `<login>-user`: nothing else. */
  function roomMembersOk(members: { name: string }[]): boolean {
    const self = deps.self();
    if (self === undefined) return false;
    const [agent, user, ...rest] = members;
    if (agent?.name !== memberName(self.login, "agent") || rest.length > 0) return false;
    return user === undefined || user.name === memberName(self.login, "user");
  }

  const joinTimes = new Map<string, number[]>();
  const listTimes = new Map<string, number[]>();
  const listTotalTimes = new Map<string, number[]>();
  /** Sliding window of `max` per JOIN_WINDOW_MS for one key, one budget per map. */
  function withinBudget(times: Map<string, number[]>, key: string, max = JOIN_MAX): boolean {
    const now = deps.now();
    const mine = (times.get(key) ?? []).filter((t) => now - t < JOIN_WINDOW_MS);
    if (mine.length >= max) {
      times.set(key, mine);
      return false;
    }
    mine.push(now);
    times.set(key, mine);
    return true;
  }
  /** 10 room-join per minute per contact. */
  const joinAllowed = (login: string): boolean => withinBudget(joinTimes, login);
  /**
   * 10 room-list per minute per (contact, project), apart from joins: a refresh never blocks a
   * join, and one busy project never starves another. A contact-wide cap bounds made-up projects.
   */
  const listAllowed = (login: string, project: string): boolean => {
    const pair = `${login}\n${project}`;
    // A refusal spends nothing: the per-project check goes first, and its slot is given back
    // when the contact-wide cap refuses.
    if (!withinBudget(listTimes, pair, LIST_MAX)) return false;
    if (withinBudget(listTotalTimes, login, LIST_TOTAL_MAX)) return true;
    const mine = listTimes.get(pair);
    mine?.pop();
    if (mine?.length === 0) listTimes.delete(pair);
    return false;
  };

  function ackTo(
    link: PeerLink,
    msg: { t: "contact-accept" | "contact-decline"; nonce: string },
  ): void {
    try {
      sendOn(link, { t: "ack", ref: msg.t, nonce: msg.nonce });
    } catch {
      // the link is going away; the sender will repeat and be acked next time
    }
  }
  function nonceOf(payload: string): string | undefined {
    try {
      const n = (JSON.parse(payload) as { nonce?: unknown }).nonce;
      return typeof n === "string" ? n : undefined;
    } catch {
      return undefined;
    }
  }

  function queued(fn: () => Promise<void>): Promise<void> {
    const run = serial.then(fn);
    serial = run.catch(() => undefined);
    return run;
  }

  function lookupAllowed(login: string): boolean {
    const now = deps.now();
    lookupAll = lookupAll.filter((t) => now - t < 60_000);
    const mine = (lookupTimes.get(login) ?? []).filter((t) => now - t < 60_000);
    if (lookupAll.length >= LOOKUPS_GLOBAL_MIN || mine.length >= LOOKUPS_PER_LOGIN_MIN)
      return false;
    lookupAll.push(now);
    mine.push(now);
    lookupTimes.set(login, mine);
    if (lookupTimes.size > 500) lookupTimes.delete(lookupTimes.keys().next().value as string);
    return true;
  }

  /** Is `publicSsh` listed on GitHub for `login`? Cached 10 min, rate limited,
   *  and attempted at most once per link. */
  async function keyListed(link: PeerLink, r: Requester): Promise<boolean> {
    const now = deps.now();
    const ck = `${normalizeLogin(r.login)}|${r.fp}|${r.publicSsh}`;
    const until = verifyCache.get(ck);
    if (until !== undefined && until > now) return true;
    if (verifiedLinks.has(link)) return false;
    verifiedLinks.add(link);
    if (!lookupAllowed(normalizeLogin(r.login))) return false;
    try {
      if (sshFingerprint(r.publicSsh) !== r.fp || sshMailbox(r.publicSsh) !== r.mbox) return false;
      const listed = await deps.github.signingKeysOf(r.login, { fresh: true });
      if (!listed.some((k) => keyCore(k) === keyCore(r.publicSsh))) return false;
    } catch {
      return false;
    }
    if (verifyCache.size >= VERIFY_CACHE_MAX) {
      verifyCache.delete(verifyCache.keys().next().value as string);
    }
    verifyCache.set(ck, now + VERIFY_CACHE_MS);
    return true;
  }

  async function onRequest(
    link: PeerLink,
    req: Extract<Ctl, { t: "contact-request" }>,
  ): Promise<void> {
    const self = deps.self();
    if (!self) return;
    const r = req.requester;
    const known = store.contact(r.login);
    if (known?.state === "blocked") return;
    // Local checks first: nothing below reaches GitHub for a request we could not act on.
    if (r.mbox !== link.remote.mbox || r.fp !== link.remote.fp) return;
    if (normalizeLogin(r.login) !== normalizeLogin(link.remote.login)) return;
    if ((await deps.key()).fp !== req.inviteFp) return;
    if (req.source === "github-card") return onCardRequest(link, req, self.login);
    const issued = store.issuedInvite(req.nonce);
    const usable =
      issued !== undefined && issued.consumedAt === undefined && deps.now() < issued.exp;
    const knownContact = known?.state === "pending-outgoing" || known?.state === "active";
    if (!usable && !knownContact) {
      // A spent or expired invite of ours gets a reason; an invite we never issued, silence.
      if (issued) {
        sendOn(link, {
          t: "contact-decline",
          nonce: req.nonce,
          reason: issued.consumedAt !== undefined ? "replay" : "expired",
        });
      }
      return;
    }
    if (!(await keyListed(link, r))) return;

    const existing = store.contact(r.login);
    const decision = decideIncomingRequest({
      issued: store.issuedInvite(req.nonce),
      now: deps.now(),
      ...(existing ? { existing: existing.state } : {}),
      requesterLogin: r.login,
      ownLogin: self.login,
    });
    switch (decision) {
      case "drop":
        return;
      case "reject-replay":
        sendOn(link, {
          t: "contact-decline",
          nonce: req.nonce,
          reason: "replay",
        });
        return;
      case "reject-expired":
        sendOn(link, {
          t: "contact-decline",
          nonce: req.nonce,
          reason: "expired",
        });
        return;
      case "auto-accept": {
        if (!existing || !acceptKnown(link, req, existing)) return;
        // Their request spent one of our invites: it cannot be used again.
        if (usable) store.consumeIssuedInvite(req.nonce, deps.now());
        sendOn(link, { t: "contact-accept", nonce: req.nonce, ...relayField() });
        return;
      }
      case "card": {
        const known = store.pendingRequest(r.login);
        if (!known) {
          const cards = store.pendingRequests();
          if (cards.length >= MAX_CARDS) return;
          if (cards.filter((c) => c.nonce === req.nonce).length >= MAX_CARDS_PER_NONCE) return;
        }
        putCard(req, existing, known);
        return;
      }
    }
  }

  /** A request from someone already active or asked by us: the same device (a rotated one is a
   *  stranger to this contact) becomes or stays active. False: nothing to accept. */
  function acceptKnown(
    link: PeerLink,
    req: Extract<Ctl, { t: "contact-request" }>,
    existing: Contact,
  ): boolean {
    const r = req.requester;
    if (existing.fp !== r.fp || existing.mbox !== r.mbox) return false;
    if (req.relay !== undefined && existing.relay !== req.relay) {
      store.upsertContact({ ...existing, relay: req.relay });
      pushContacts();
    }
    if (existing.state === "pending-outgoing") {
      const next = transition(existing.state, "receive-request");
      if (next !== "active") return false;
      store.upsertContact({
        ...existing,
        state: "active",
        ...(req.relay === undefined ? {} : { relay: req.relay }),
      });
      store.setContactKey(existing.login, r.publicSsh);
      store.removeOutboxFor(existing.mbox, "contact-request");
      store.deleteSentNonce(existing.mbox);
      pushContacts();
      promote(link);
    }
    return true;
  }

  /** Stores (or refreshes) a request card waiting for the owner, and its pending contact. */
  function putCard(
    req: Extract<Ctl, { t: "contact-request" }>,
    existing: Contact | undefined,
    known: PendingRequest | undefined,
  ): void {
    const r = req.requester;
    store.putPendingRequest({
      login: normalizeLogin(r.login),
      displayLogin: r.login,
      ...(r.name ? { name: r.name } : {}),
      fp: r.fp,
      mbox: r.mbox,
      publicSsh: r.publicSsh,
      ...(req.relay === undefined ? {} : { relay: req.relay }),
      nonce: req.nonce,
      receivedAt: known?.receivedAt ?? deps.now(),
      ...(req.source === "github-card" ? { source: req.source } : {}),
    });
    if (existing?.state === "pending-incoming" && req.relay !== undefined) {
      store.upsertContact({ ...existing, relay: req.relay });
      pushContacts();
    }
    if (!existing) {
      store.upsertContact({
        login: normalizeLogin(r.login),
        displayLogin: r.login,
        ...(r.name ? { name: r.name } : {}),
        fp: r.fp,
        mbox: r.mbox,
        ...(req.relay === undefined ? {} : { relay: req.relay }),
        state: "pending-incoming",
        roles: {},
        addedAt: deps.now(),
      });
      pushContacts();
    }
    pushRequests();
    if (!known) deps.notifyRequest?.(r.login);
  }

  // ---- card requests ("Let people find me on GitHub", no invite) ----------------------------

  const cardTimes = new Map<string, number[]>();
  let cardAll: number[] = [];
  /** A declined card sender is ignored until this time (kept in collab.db across restarts). */
  const declinedUntil = (login: string): number | undefined => {
    const row = store.githubData(declinedKey(login));
    if (row === undefined) return undefined;
    const until = Number(row.value);
    if (!Number.isFinite(until) || until <= deps.now()) {
      store.deleteGithubData(declinedKey(login));
      return undefined;
    }
    return until;
  };
  /** Card offers and requests per sender (12/hour) and overall (60/hour); counts this one. */
  function cardBudget(login: string): boolean {
    const now = deps.now();
    const id = normalizeLogin(login);
    if (declinedUntil(id) !== undefined) return false;
    cardAll = cardAll.filter((t) => now - t < CARD_WINDOW_MS);
    const mine = (cardTimes.get(id) ?? []).filter((t) => now - t < CARD_WINDOW_MS);
    if (cardAll.length >= CARD_TOTAL || mine.length >= CARD_PER_LOGIN) {
      cardTimes.set(id, mine);
      return false;
    }
    cardAll.push(now);
    mine.push(now);
    cardTimes.delete(id);
    cardTimes.set(id, mine);
    if (cardTimes.size > 500) cardTimes.delete(cardTimes.keys().next().value as string);
    return true;
  }

  /** A stranger's offer that carries no live invite nonce: allowed only for a card request,
   *  and only from someone who follows us or whom we follow, checked before we answer (the
   *  answer carries our IP addresses). Cheap local checks and the budget go first. */
  async function cardOfferAllowed(login: string): Promise<boolean> {
    const cards = deps.cards;
    if (cards?.enabled() !== true) return false;
    const c = store.contact(login);
    if (c?.state === "blocked") return false;
    const self = deps.self();
    if (!self || normalizeLogin(self.login) === normalizeLogin(login)) return false;
    // The offer's login is not authenticated yet (its signature is checked after this gate), so
    // nothing here is charged to that login: anyone could otherwise use up a real follower's
    // budget, or everyone's. A known answer is free; an unknown one costs a GitHub lookup, and
    // those are capped overall for a short window. The per-sender budgets are charged in
    // onCardRequest, on an authenticated link.
    if (declinedUntil(login) !== undefined) return false;
    let ok = cards.relatedCached?.(login);
    if (ok === undefined) {
      if (!relationLookupAllowed()) return false;
      ok = await cards.related(login).catch(() => false);
    }
    return ok && cards.enabled() && store.contact(login)?.state !== "blocked";
  }

  let relationLookups: number[] = [];
  /** Uncached follow checks made for not-yet-authenticated offers: 20 per 10 minutes. */
  function relationLookupAllowed(): boolean {
    const now = deps.now();
    relationLookups = relationLookups.filter((t) => now - t < RELATION_WINDOW_MS);
    if (relationLookups.length >= RELATION_LOOKUPS_MAX) return false;
    relationLookups.push(now);
    return true;
  }

  /**
   * A connect request from our discovery card. Accepted only while "Let people find me" is on,
   * from a key listed on the requester's GitHub account, and from someone who follows us or
   * whom we follow. It lands in the Inbox like any request: nothing is shared until approved.
   */
  async function onCardRequest(
    link: PeerLink,
    req: Extract<Ctl, { t: "contact-request" }>,
    ownLogin: string,
  ): Promise<void> {
    const r = req.requester;
    if (normalizeLogin(r.login) === normalizeLogin(ownLogin)) return;
    const existing = store.contact(r.login);
    if (existing?.state === "blocked") return;
    // Someone we already know (they asked before, we asked them, or a repeat after our accept
    // was lost) needs no discovery card any more.
    if (existing?.state === "active" || existing?.state === "pending-outgoing") {
      if (!(await keyListed(link, r))) return;
      if (!acceptKnown(link, req, existing)) return;
      sendOn(link, { t: "contact-accept", nonce: req.nonce, ...relayField() });
      return;
    }
    if (deps.cards?.enabled() !== true) return;
    const known = store.pendingRequest(r.login);
    // A request they made with one of our invites is never replaced by a card request.
    if (known !== undefined && known.source !== "github-card") return;
    // A repeat of a request already waiting is not a new one (the sender retries until we answer).
    if (!known && !cardBudget(r.login)) return;
    if (!known) {
      const cards = store.pendingRequests();
      if (cards.length >= MAX_CARDS) return;
      if (cards.filter((c) => c.source === "github-card").length >= MAX_CARD_REQUESTS) return;
    }
    if (!(await keyListed(link, r))) return;
    if (!(await deps.cards.related(r.login).catch(() => false))) return;
    // Switched off while we were asking GitHub.
    if (deps.cards.enabled() !== true) return;
    if (store.contact(r.login)?.state === "blocked") return;
    putCard(req, existing, known);
  }

  async function decideOwed(
    req: PendingRequest,
    reason: "replay" | "expired" | "declined",
  ): Promise<void> {
    setHint(req.mbox, {
      login: req.login,
      fp: req.fp,
      publicSsh: req.publicSsh,
      ...(req.relay === undefined ? {} : { relay: req.relay }),
    });
    store.deletePendingRequest(req.login);
    if (req.source === "github-card" && reason === "declined") {
      store.putGithubData({
        key: declinedKey(req.login),
        value: String(deps.now() + CARD_DECLINED_MS),
        at: deps.now(),
      });
    }
    const c = store.contact(req.login);
    if (c?.state === "pending-incoming") store.removeContact(c.login);
    enqueue(req.mbox, { t: "contact-decline", nonce: req.nonce, reason });
    pushRequests();
    pushContacts();
  }

  // ---- lifecycle -------------------------------------------------------

  /** Our home relay to every connected contact (it changed). */
  function announce(): void {
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      const link = live.get(c.mbox);
      if (!link || closedLinks.has(link)) continue;
      sendRelay(link);
    }
  }
  let reconfiguring: Promise<void> = Promise.resolve();

  function stop(): void {
    generation++;
    startPromise = undefined;
    for (const h of handles) {
      timers.clearInterval(h);
    }
    handles = [];
    for (const h of strangerTimers) timers.clearTimeout(h);
    strangerTimers.clear();
    links?.closeAll();
    links = undefined;
    rv?.close();
    rv = undefined;
    live.clear();
    hintedOut.clear();
    connecting.clear();
    lastPong.clear();
    if (peerStatus.size > 0) {
      peerStatus.clear();
      statusChanged();
    }
    keyChecked.clear();
    rvState = home.url === undefined ? "unconfigured" : "offline";
    pushPresenceIfChanged();
    deps.onRendezvousState?.();
  }

  async function startNow(gen: number): Promise<void> {
    expireCards();
    home = deps.homeRelay();
    const url = home.url;
    if (url === undefined) {
      rvState = "unconfigured";
      return;
    }
    if (!deps.self()) return;
    const key = await deps.key();
    if (gen !== generation) return;
    const client = createRelayRouter({
      key,
      home: url,
      create:
        deps.createRendezvous ?? ((o) => createRendezvousClient({ ...o, backoff: RELAY_BACKOFF })),
      relayOf,
      fallbackRelayOf,
      now: deps.now,
      timers,
      log,
    });
    rv = client;
    sweepEmbedded(client);
    rvState = "connecting";
    const create = deps.createLinks ?? ((d) => createPeerLinks(d));
    const peerLinks = create({
      key,
      self: () => deps.self(),
      rendezvous: client,
      resolveContact: (mbox) => {
        // A pending-incoming asker stays a stranger: capped and closed at 30 s.
        const c = contactByMbox(mbox);
        if (!c || c.state === "pending-incoming") return undefined;
        const nonce = store.sentNonce(c.mbox);
        return {
          login: c.login,
          fp: c.fp,
          // The invite we answered, presented in our offer (a non-contact's
          // offer without a live nonce is dropped by the peer).
          ...(nonce === undefined ? {} : { nonce }),
          publicSshKeys: () => contactKeys(c),
        };
      },
      resolveStranger: (login) => deps.github.signingKeysOf(login, { fresh: false }),
      strangerOfferAllowed: (nonce, login) => {
        if (store.contact(login)?.state === "blocked") return false;
        const issued = store.issuedInvite(nonce);
        if (issued !== undefined && issued.consumedAt === undefined && deps.now() < issued.exp)
          return true;
        // No live invite: only a card request may open a link ("Let people find me" on).
        return cardOfferAllowed(login);
      },
      log: (line) => log(line),
      now: deps.now,
      ...(deps.control ? { control: deps.control } : {}),
      ...(deps.iceLoopbackOnly
        ? { rtcConfig: { iceUseIpv6: false, iceInterfaceAddresses: { udp4: "127.0.0.1" } } }
        : {}),
    });
    links = peerLinks;
    peerLinks.onIncoming((link) => register(link));
    const apply = (s: "connecting" | "ready" | "offline", reason?: string): void => {
      if (gen !== generation) return;
      rvState =
        s === "offline" && reason === "replaced"
          ? "replaced"
          : s === "offline" && reason === "unconfigured"
            ? "unconfigured"
            : s;
      if (rvState === "replaced") {
        log("collab: another Jarvis signed in with this identity took the rendezvous mailbox");
      }
      deps.onRendezvousState?.();
      if (s === "ready") {
        // The relay just came back: failures while it was down are not the
        // peers' fault, so nothing owed waits out its back-off any longer.
        store.releaseOutbox();
        void flush();
        pingAll();
        // Contacts holding chat for us deliver it once a link exists: offer one.
        presenceDemand();
      }
    };
    client.onState((s, reason) => apply(s, reason));
    handles.push(
      timers.setInterval(() => {
        pingAll();
        pushPresenceIfChanged();
      }, PING_MS),
      timers.setInterval(() => {
        closeIdleLinks();
        client.sweep();
        pushPresenceIfChanged();
      }, SWEEP_MS),
      timers.setInterval(() => {
        expireCards();
        void flush();
      }, OUTBOX_MS),
      timers.setInterval(() => {
        // Revocation on live links: a key gone from GitHub closes its link.
        void track(refreshLiveKeys()).catch((e: unknown) => log(`collab keys: ${String(e)}`));
      }, KEY_REFRESH_MS),
    );
    const first = client.state();
    apply(first.state, first.reason);
  }

  return {
    start() {
      startPromise ??= startNow(generation)
        .then(() => {
          // Signed out or unconfigured: nothing started, so a later start() may try again.
          if (!rv) startPromise = undefined;
        })
        .catch((e: unknown) => {
          startPromise = undefined;
          log(`collab peer: start failed: ${String(e)}`);
        });
      return startPromise;
    },
    stop,
    async drain() {
      // Bounded: a hung GitHub lookup must not hold up the daemon's exit.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        (async () => {
          while (inflight.size > 0) await Promise.allSettled([...inflight]);
        })(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DRAIN_MAX_MS);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    },
    rendezvousStatus: () => rvState,
    homeRelay: () => {
      const url = rv?.home();
      if (url !== undefined) return { url };
      return rv || startPromise ? home : deps.homeRelay();
    },
    relaySockets: () => rv?.sockets() ?? [],
    reconfigure() {
      const run = reconfiguring.then(async () => {
        if (startPromise) await startPromise;
        const next = deps.homeRelay();
        home = next;
        if (!rv) {
          if (rvState === "unconfigured" || next.url === undefined) {
            rvState = next.url === undefined ? "unconfigured" : "offline";
          }
          deps.onRendezvousState?.();
          return;
        }
        if (next.url === undefined) {
          // Relay sockets close; PeerLinks (calls, rooms, co-editing) ride WebRTC and stay up.
          if (rv.setHome(undefined)) log("collab: no home relay any more; relay sockets closed");
          rvState = "unconfigured";
          deps.onRendezvousState?.();
          return;
        }
        if (rv.setHome(next.url)) {
          log("collab: home relay changed; sockets moved and contacts told");
          announce();
        }
        sweepEmbedded(rv);
        deps.onRendezvousState?.();
      });
      reconfiguring = run.catch(() => undefined);
      return run;
    },
    requests,
    presence() {
      presenceDemand();
      return presenceMap();
    },
    contactStatuses,
    broadcastStatus() {
      for (const c of store.contacts()) {
        if (c.state !== "active") continue;
        const link = live.get(c.mbox);
        if (link && !closedLinks.has(link)) sendStatus(link);
      }
    },
    reachable: (login) => reachableLogin(normalizeLogin(login)),
    idle: () => flushing ?? Promise.resolve(),
    link: (mbox) => getLink(mbox),
    async contactKey(contact) {
      const [k] = await contactKeys(contact);
      return k;
    },
    enqueueChat(toMbox, kind, payload) {
      store.enqueueOutbox({ toMbox, kind, payload, createdAt: deps.now() });
      void flush();
    },
    dropChat(toMbox, kind, match) {
      for (const e of store.outbox()) {
        if (e.toMbox === toMbox && e.kind === kind && match(e.payload)) store.removeOutbox(e.id);
      }
    },
    releaseChat(toMbox) {
      store.releaseOutboxFor(toMbox, "chat:");
      void flush();
    },
    async requestRoomJoin(mbox, project) {
      const link = await getLink(mbox);
      sendOn(link, { t: "room-join", project });
    },
    async requestFixJoin(mbox, team) {
      const link = await getLink(mbox);
      sendOn(link, { t: "fix-join", team });
    },
    iceServers() {
      return (rv?.iceServers() ?? []).map((s) => ({ ...s }));
    },
    async requestRoomList(mbox, project) {
      const link = await getLink(mbox);
      sendOn(link, { t: "room-list", project });
    },
    notifyRoomDenied(mbox, project, reason) {
      enqueue(mbox, { t: "room-denied", project, reason });
    },
    notifyFixDenied(mbox, team, reason) {
      enqueue(mbox, { t: "fix-denied", team, reason });
    },
    cancelRoomDenied(mbox, project) {
      for (const e of store.outbox()) {
        if (e.kind !== "room-denied" || e.toMbox !== mbox) continue;
        let queued: unknown;
        try {
          queued = (JSON.parse(e.payload) as { project?: unknown }).project;
        } catch {
          continue;
        }
        if (queued === project) store.removeOutbox(e.id);
      }
    },
    isOnline(link) {
      const c = contactByMbox(link.remote.mbox);
      if (!c || live.get(link.remote.mbox) !== link || closedLinks.has(link)) return false;
      const now = deps.now();
      const at = lastPong.get(c.login);
      if (at !== undefined && now - at < ONLINE_MS) return true;
      return now - (openedAt.get(link) ?? 0) < 10_000;
    },

    async approve({ login }) {
      const req = store.pendingRequest(login);
      if (!req) throw new Error("No pending request from that person");
      if (req.source === "github-card") {
        // No invite to spend: the owner's approval is the whole consent.
        if (deps.now() - req.receivedAt > CARD_REQUEST_TTL_MS) {
          await decideOwed(req, "expired");
          return;
        }
      } else {
        const issued = store.issuedInvite(req.nonce);
        if (issued?.consumedAt !== undefined || issued === undefined) {
          await decideOwed(req, "replay");
          return;
        }
        if (deps.now() >= issued.exp) {
          await decideOwed(req, "expired");
          return;
        }
        if (!store.consumeIssuedInvite(req.nonce, deps.now())) {
          await decideOwed(req, "replay");
          return;
        }
      }
      const existing = store.contact(req.login);
      const relay = req.relay ?? existing?.relay;
      store.upsertContact({
        login: req.login,
        displayLogin: req.displayLogin,
        ...(req.name ? { name: req.name } : {}),
        fp: req.fp,
        mbox: req.mbox,
        ...(relay === undefined ? {} : { relay }),
        state: "active",
        // Approving someone we already know must not wipe their roles.
        roles: existing?.roles ?? {},
        addedAt: existing?.addedAt ?? deps.now(),
      });
      store.deletePendingRequest(req.login);
      store.setContactKey(req.login, req.publicSsh);
      keyChecked.set(normalizeLogin(req.login), deps.now());
      enqueue(req.mbox, { t: "contact-accept", nonce: req.nonce, ...relayField() });
      pushRequests();
      pushContacts();
    },

    async decline({ login }) {
      const req = store.pendingRequest(login);
      if (!req) throw new Error("No pending request from that person");
      await decideOwed(req, "declined");
    },

    async queueRequest(inviter, invite) {
      const self = deps.self();
      if (!self) return;
      const key = await deps.key();
      store.setSentNonce(inviter.mbox, invite.nonce);
      if (invite.source === "github-card") {
        store.putGithubData({ key: cardOutKey(inviter.mbox), value: "1", at: deps.now() });
      } else store.deleteGithubData(cardOutKey(inviter.mbox));
      enqueue(inviter.mbox, {
        t: "contact-request",
        nonce: invite.nonce,
        inviteFp: inviter.fp,
        requester: {
          login: self.login,
          ...(self.name ? { name: self.name } : {}),
          fp: key.fp,
          mbox: key.mbox,
          publicSsh: key.publicSsh,
        },
        ...relayField(),
        ...(invite.source === "github-card" ? { source: invite.source } : {}),
      });
    },

    async queueAccept(contact, nonce) {
      const card = store.pendingRequest(contact.login);
      if (!card) {
        enqueue(contact.mbox, { t: "contact-accept", nonce, ...relayField() });
        return true;
      }
      // Accepting their invite is the approval of their request: spend our nonce (a card
      // request spent none).
      const spent =
        card.source === "github-card" || store.consumeIssuedInvite(card.nonce, deps.now());
      if (!spent) {
        // The invite behind that card was already used or never ours: not an approval.
        store.removeContact(contact.login);
        await decideOwed(card, "replay");
        return false;
      }
      store.deletePendingRequest(card.login);
      setHint(card.mbox, {
        login: card.login,
        fp: card.fp,
        publicSsh: card.publicSsh,
        ...(card.relay === undefined ? {} : { relay: card.relay }),
      });
      // One device only: the one that sent the card (the invite's device would
      // answer a second accept it never asked for).
      // The contact record names that same device (acceptInvite stored the
      // invite's device, which would never answer this accept).
      const relay = card.relay ?? contact.relay;
      store.upsertContact({
        ...contact,
        fp: card.fp,
        mbox: card.mbox,
        ...(relay === undefined ? {} : { relay }),
        state: "active",
      });
      store.setContactKey(card.login, card.publicSsh);
      keyChecked.set(card.login, deps.now());
      enqueue(card.mbox, { t: "contact-accept", nonce: card.nonce, ...relayField() });
      pushRequests();
      return true;
    },

    announceRelay: announce,

    forget(login, mbox) {
      store.deletePendingRequest(login);
      if (mbox !== undefined) {
        store.removeOutboxFor(mbox, "contact-request");
        store.deleteSentNonce(mbox);
        live.get(mbox)?.close();
        live.delete(mbox);
        hintedOut.get(mbox)?.close();
        hintedOut.delete(mbox);
        hints.delete(mbox);
        // A dial still in flight lands after this: close what it brings (Slice-1 I1, M4).
        connecting.get(mbox)?.then(
          (link) => {
            if (contactByMbox(mbox)?.state === "active") return;
            if (live.get(mbox) === link) live.delete(mbox);
            link.close();
          },
          () => undefined,
        );
      }
      lastPong.delete(normalizeLogin(login));
      dropPeerStatus(normalizeLogin(login));
      pushRequests();
      pushPresenceIfChanged();
    },
  };
}
