// The owner's side of collaboration: GitHub sign-in, invites, contacts.
//
// Pure orchestration over the platform pieces (device key, GitHub client,
// invite service, sqlite store) so it is testable with fakes and never
// touches Electron. dispatch.ts exposes it as the "collab:*" channels (eight
// are open to a paired phone, the rest desktop-only — remote-policy.ts); every
// change is pushed on "collab:update" (to this window and to paired phones,
// with the sign-in code stripped — remote-push-policy.ts).
import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { type Contact, decide, normalizeLogin, type Role, transition } from "@jarvis/core";
import {
  type CollabStore,
  createInviteService,
  type DeviceCode,
  type DeviceKey,
  GithubError,
  type GithubClient,
  type GithubGrant,
  type IceServer,
  type InvitePreview,
  type InviteService,
  loadOrCreateDeviceKey,
  type PeerLink,
  sshFingerprint,
  writePrivateFileAtomic,
} from "@jarvis/platform";
import { parseInviteUri } from "@jarvis/wire";
import {
  type CardPolicy,
  type ChatOutboxKind,
  type CollabPeerDeps,
  createCollabPeer,
  type IncomingRequest,
  type PeerStatusHooks,
  type Presence,
  type RendezvousStatus,
} from "./collab-peer.js";
import type { ContactStatus } from "./collab-status.js";
import {
  type CollabNetwork,
  type HomeRelayIssue,
  type NetworkSettings,
  type RelaySocketStatus,
  resolveHomeRelay,
  type TailscaleRelay,
} from "./collab-relays.js";

/** "How people reach you": the connection method, the home relay and its socket, and the
 *  contact-relay sockets open now. */
export type NetworkStatus = {
  network?: CollabNetwork | (string & {});
  home: RendezvousStatus;
  /** The home relay URL; absent when there is none (see `issue`). */
  url?: string;
  issue?: HomeRelayIssue;
  sockets: RelaySocketStatus[];
};

const DAY_MS = 86_400_000;
const TOKEN_FILE = "github-token.json";
/** A rooms revoke that takes longer is given up on (logged); the local effects already ran. */
const REVOKE_TIMEOUT_MS = 5_000;
/** Sign-out waits at most this long for the discovery gist to be deleted. */
const SIGN_OUT_CLEANUP_MS = 5_000;

export type CollabStatus =
  | { state: "unconfigured"; error?: string }
  | { state: "signed-out"; error?: string }
  | { state: "signing-in"; userCode: string; verificationUri: string }
  | {
      state: "signed-in";
      login: string;
      name?: string;
      avatarUrl: string;
      fp: string;
      keyPublished: boolean;
      rendezvous: RendezvousStatus;
      /** Our home relay, when there is one. */
      homeRelay?: string;
      /** Why there is no home relay (rendezvous is then "unconfigured"). */
      homeRelayIssue?: HomeRelayIssue;
    };

/** What "collab:update" carries. */
export type CollabUpdate =
  | CollabStatus
  | { contacts: Contact[] }
  | { requests: IncomingRequest[] }
  | { presence: Presence };

export type InviteFailure = Extract<InvitePreview, { ok: false }>;
export type AcceptResult = { ok: true; contact: Contact } | InviteFailure;

/** A discovery card already verified against its owner's GitHub keys (collab-discovery.ts). */
export type VerifiedCard = {
  /** As GitHub spells it. */
  login: string;
  fp: string;
  mbox: string;
  relay: string;
};
export type CardConnectResult =
  | { ok: true; contact: Contact }
  | { ok: false; reason: "self" | "blocked" | "already-contact" | "signed-out" };

/** The signed-in GitHub session, for "Let people find me" (main process only, never IPC). */
export type GithubSession = { login: string; token: string; scopes: string[] };

export type CollabService = {
  status(): Promise<CollabStatus>;
  signIn(): Promise<CollabStatus>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<void>;
  createInvite(opts: { ttlDays?: number }): Promise<{ uri: string; exp: number }>;
  previewInvite(input: { uri: string }): Promise<InvitePreview>;
  acceptInvite(input: { uri: string }): Promise<AcceptResult>;
  /** "Connect" from someone's discovery card: a request without an invite (source
   *  "github-card"). Someone who already asked us is approved instead. */
  connectFromCard(card: VerifiedCard): Promise<CardConnectResult>;
  /** The signed-in session (token and granted scopes); undefined when signed out. */
  githubSession(): Promise<GithubSession | undefined>;
  /** Takes a token granted with more scopes (the `gist` grant) for the same account: false
   *  when it belongs to another GitHub account (nothing changes then). */
  adoptGrant(grant: GithubGrant): Promise<boolean>;
  contacts(): Promise<Contact[]>;
  setRole(input: { login: string; projectId: string; role: Role | null }): Promise<void>;
  removeContact(input: { login: string }): Promise<void>;
  block(input: { login: string }): Promise<void>;
  /** A contact blocked from `active` goes back to active. One blocked while pending, or before
   *  the prior state was recorded, is removed (block already dropped its request/outbox/nonce).
   *  A contact that is not blocked is a no-op. */
  unblock(input: { login: string }): Promise<void>;
  requests(): Promise<IncomingRequest[]>;
  approve(input: { login: string }): Promise<void>;
  decline(input: { login: string }): Promise<void>;
  presence(): Promise<Presence>;
  /** See CollabPeer.contactStatuses. */
  contactStatuses(): Record<string, ContactStatus>;
  /** See CollabPeer.broadcastStatus. */
  broadcastStatus(): void;
  /** See CollabPeer.reachable. */
  reachable(login: string): boolean;
  /** Connects to the rendezvous when already signed in (daemon startup). */
  start(): Promise<void>;
  /** Closes the rendezvous client and every PeerLink, then waits (bounded) for in-flight work. */
  stop(): Promise<void>;
  /** Resolves when no sign-in attempt is in flight. */
  settled(): Promise<void>;
  /** The live PeerLink to a contact's mailbox, dialling when needed (rooms member proxy). */
  link(mbox: string): Promise<PeerLink>;
  /** Tells every connected contact our current home relay (call after it changes). */
  announceRelay(): void;
  /**
   * Switches the connection method at runtime (Settings): the home relay is resolved from
   * `next`, every relay socket moves to it without a restart and connected contacts are told
   * (`relay` ctl). Writing jarvis.yaml is the caller's job.
   */
  setNetwork(next: NetworkSettings): Promise<NetworkStatus>;
  /** Resolves the home relay again with the same settings (the Tailscale relay started, stopped
   *  or moved to another address). */
  refreshNetwork(): Promise<NetworkStatus>;
  networkStatus(): NetworkStatus;
  /** "People on phone": closes the relay sockets and every PeerLink; `resume` reconnects. */
  pause(): void;
  resume(): Promise<void>;
  /** Reads the key and the profile from disk again (they were copied in, or wiped). */
  reload(): Promise<void>;
  /** A new device key in place of this one; contacts have to accept it again. */
  replaceIdentity(): Promise<void>;
  /** See CollabPeer.isOnline. */
  isOnline(link: PeerLink): boolean;
  /** Sends room-join to a contact's Jarvis (the member side of the join exchange). */
  requestRoomJoin(mbox: string, project: string): Promise<void>;
  requestFixJoin(mbox: string, team: string): Promise<void>;
  /** The signed-in login (lowercase) and a signer with the device key (call fingerprints). */
  identity(): Promise<{ login: string; sign(data: string): string } | undefined>;
  /** See CollabPeer.iceServers. */
  iceServers(): IceServer[];
  /** The signed-in login, or undefined (chat is idle while signed out). */
  selfLogin(): string | undefined;
  /** This device's key (chat signs with it). */
  deviceKey(): Promise<DeviceKey>;
  /** See CollabPeer.enqueueChat / dropChat. */
  enqueueChat(toMbox: string, kind: ChatOutboxKind, payload: string): void;
  dropChat(toMbox: string, kind: ChatOutboxKind, match: (payload: string) => boolean): void;
  releaseChat(toMbox: string): void;
  contactKey(contact: Contact): Promise<string | undefined>;
  requestRoomList(mbox: string, project: string): Promise<void>;
  notifyRoomDenied(mbox: string, project: string, reason: "no-role" | "no-project"): void;
  notifyFixDenied(mbox: string, team: string, reason: "removed" | "no-role" | "closed"): void;
};

export type CollabServiceDeps = {
  /** `~/.config/jarvis/collab`: device-key.pem and github-token.json. */
  dir: string;
  store: CollabStore;
  /** Absent when there is no GitHub app: no collab.githubClientId and no built-in one. */
  github: GithubClient | undefined;
  /** Unauthenticated key lookup; works without a client id so Check still verifies. */
  lookup?: Pick<GithubClient, "signingKeysOf">;
  /** The rooms host: told to remove a contact's room members when access is withdrawn. */
  rooms?: {
    revoke(login: string, projectKey?: string): Promise<void>;
    /** Drops room members whose contact or role no longer allows them. */
    reconcile?(): Promise<void>;
  };
  /** A non-stranger PeerLink appeared (registered or promoted). */
  onLink?(link: PeerLink): void;
  /** A contact's role changed (on `projectId`), or it was blocked or removed (no project):
   *  live co-editing re-checks that contact's seats at once. */
  onRoleChanged?(login: string, projectId?: string): void;
  /** The ctl room join exchange; see CollabPeerDeps.rooms. */
  roomsCtl?: CollabPeerDeps["rooms"];
  log?(line: string): void;
  /** Set when the collab database could not be opened. */
  startupError?: string;
  hostname(): string;
  now(): number;
  randomNonce(): string;
  push(update: CollabUpdate): void;
  /** jarvis.yaml collab.network / relayUrl / rendezvousUrl / tailscalePort: where our home relay
   *  is (resolveHomeRelay). No home relay: no PeerLink ("unconfigured"). */
  network?: NetworkSettings;
  /** The embedded Tailscale relay, for tailscale mode; absent = never running. */
  tailscaleRelay?: TailscaleRelay;
  /** Test-only: WebRTC candidates on 127.0.0.1 only. */
  iceLoopbackOnly?: boolean;
  /** "People on phone": why this core must not be on the relay now (the other device is). */
  held?(): "passive" | "replaced" | undefined;
  /** The home relay socket's state changed. */
  onRendezvous?(status: RendezvousStatus): void;
  control?(raw: string, reply: (text: string) => void): boolean;
  /** A contact request card arrived: desktop notification and phone push. */
  notifyRequest?(displayLogin: string): void;
  /** "Let people find me on GitHub": who may send a request without an invite. */
  cards?: CardPolicy;
  /** Runs before sign-out removes the token (the discovery gist is deleted with it). Bounded:
   *  a hung call never holds sign-out up. */
  beforeSignOut?(session: GithubSession): Promise<void>;
  /** Presence statuses (collab-status.ts), handed to the peer. */
  status?: PeerStatusHooks;
  /** Test seams for the peer (timers, fake rendezvous and links). */
  peer?: Pick<CollabPeerDeps, "timers" | "createRendezvous" | "createLinks" | "log">;
};

type Profile = {
  token: string;
  login: string;
  name?: string;
  avatarUrl: string;
  keyPublished: boolean;
  /** The scopes GitHub granted the token; absent for a token from before beta 2 (sign-in's). */
  scopes?: string[];
};

export const randomInviteNonce = (): string => randomBytes(16).toString("base64url");

function parseProfile(text: string): Profile | undefined {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (
      typeof j["token"] !== "string" ||
      typeof j["login"] !== "string" ||
      typeof j["avatarUrl"] !== "string"
    )
      return undefined;
    return {
      token: j["token"],
      login: j["login"],
      ...(typeof j["name"] === "string" ? { name: j["name"] } : {}),
      avatarUrl: j["avatarUrl"],
      keyPublished: j["keyPublished"] === true,
      ...(Array.isArray(j["scopes"]) && j["scopes"].every((x) => typeof x === "string")
        ? { scopes: j["scopes"] as string[] }
        : {}),
    };
  } catch {
    return undefined;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createCollabService(deps: CollabServiceDeps): CollabService {
  const tokenPath = join(deps.dir, TOKEN_FILE);

  // The device key is loaded exactly once, never concurrently.
  let keyPromise: Promise<DeviceKey> | undefined;
  const key = (): Promise<DeviceKey> => {
    if (!keyPromise) {
      const loading = loadOrCreateDeviceKey(deps.dir);
      keyPromise = loading;
      // A failed load must not be remembered forever.
      loading.catch(() => {
        if (keyPromise === loading) keyPromise = undefined;
      });
    }
    return keyPromise;
  };

  let profile: Profile | undefined;
  let profileLoaded: Promise<void> | undefined;
  const ready = (): Promise<void> => {
    profileLoaded ??= readFile(tokenPath, "utf8").then(
      (text) => {
        profile = parseProfile(text);
      },
      () => undefined,
    );
    return profileLoaded;
  };

  // Key lookups carry the signed-in user's token (authenticated quota). The
  // token reaches GithubClient, which sends it only to its own API base.
  const rawLookup: Pick<GithubClient, "signingKeysOf"> = deps.github ??
    deps.lookup ?? { signingKeysOf: async () => [] };
  // A revoked token answers 401 to every authenticated call: retry once without
  // it, then stop sending it until the next sign-in.
  let tokenRevoked = false;
  const lookup: Pick<GithubClient, "signingKeysOf"> = {
    signingKeysOf: async (login, o) => {
      if (!profile?.token || tokenRevoked) return rawLookup.signingKeysOf(login, { ...o });
      try {
        return await rawLookup.signingKeysOf(login, { ...o, token: profile.token });
      } catch (e) {
        if (!(e instanceof GithubError) || !/HTTP 401/.test(e.message)) throw e;
        tokenRevoked = true;
        return rawLookup.signingKeysOf(login, { ...o });
      }
    },
  };

  let invites: Promise<InviteService> | undefined;
  const inviteService = (): Promise<InviteService> => {
    invites ??= key().then((k) =>
      createInviteService({
        key: k,
        store: deps.store,
        github: lookup,
        self: () =>
          profile
            ? { login: profile.login, ...(profile.name ? { name: profile.name } : {}) }
            : undefined,
        // Our home relay as it is now (a later change is announced to contacts, not to invites).
        homeRelayUrl: () => peer.homeRelay().url,
        now: deps.now,
        randomNonce: deps.randomNonce,
      }),
    );
    return invites;
  };

  type Attempt = {
    abort: AbortController;
    /** Set once startDeviceFlow has answered. */
    code?: { userCode: string; verificationUri: string };
    /** Settles when startDeviceFlow has answered, failed, or the attempt was dropped. */
    started: Promise<void>;
    begin(): void;
    /** Ordinal of this attempt; a later one supersedes it. */
    gen: number;
    done: Promise<void>;
  };
  let attempt: Attempt | undefined;
  let generation = 0;
  /** Slice-1 I2: set by stop() (daemon shutdown); nothing signs in or connects after it. */
  let stopped = false;

  // Any contact or role change may take someone's right to a room away.
  const reconcileRooms = (): void => {
    void deps.rooms?.reconcile?.().catch((e: unknown) => {
      deps.log?.(`rooms reconcile failed: ${e instanceof Error ? e.message : "error"}`);
    });
  };
  const pushContacts = (): void => {
    reconcileRooms();
    deps.push({ contacts: deps.store.contacts() });
  };
  /**
   * Slice-1 I3: rooms.revoke runs AFTER the local effects of a block/remove/role change (links
   * closed, features told, contacts pushed), bounded, and never throws: a hung or failing
   * partyline must not leave a blocked contact connected.
   */
  /** Features drop the contact's access; one that throws must not stop the rest. */
  const roleChanged = (login: string, projectId?: string): void => {
    try {
      if (projectId === undefined) deps.onRoleChanged?.(login);
      else deps.onRoleChanged?.(login, projectId);
    } catch (e) {
      deps.log?.(`collab role change failed: ${e instanceof Error ? e.message : "error"}`);
    }
  };
  const revokeRooms = async (login: string, projectId?: string): Promise<void> => {
    const rooms = deps.rooms;
    if (!rooms) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        projectId === undefined ? rooms.revoke(login) : rooms.revoke(login, projectId),
        new Promise<void>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out")), REVOKE_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } catch (e) {
      deps.log?.(`rooms revoke failed: ${e instanceof Error ? e.message : "error"}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  let network: NetworkSettings | undefined = deps.network;
  const networkStatus = (): NetworkStatus => {
    const home = peer.homeRelay();
    return {
      ...(network?.network === undefined ? {} : { network: network.network }),
      ...(network?.tailscalePort === undefined ? {} : { tailscalePort: network.tailscalePort }),
      home: peer.rendezvousStatus(),
      ...(home.url === undefined ? { issue: home.issue } : { url: home.url }),
      sockets: peer.relaySockets(),
    };
  };
  /** Applies the current settings: sockets move, then status is pushed; starts when it can. */
  const connect = async (): Promise<void> => {
    if (profile && !stopped && deps.held?.() === undefined) await peer.start();
  };
  const reconfigure = async (): Promise<NetworkStatus> => {
    await peer.reconfigure();
    await ready();
    await connect();
    deps.push(await currentStatus());
    return networkStatus();
  };

  const peer = createCollabPeer({
    store: deps.store,
    github: lookup,
    key,
    self: () =>
      profile
        ? { login: profile.login, ...(profile.name ? { name: profile.name } : {}) }
        : undefined,
    homeRelay: () => resolveHomeRelay(network, deps.tailscaleRelay),
    embeddedRelay: () => deps.tailscaleRelay?.()?.url,
    ...(deps.iceLoopbackOnly ? { iceLoopbackOnly: true } : {}),
    now: deps.now,
    push: (update) => {
      if ("contacts" in update) reconcileRooms();
      deps.push(update);
    },
    ...(deps.control ? { control: deps.control } : {}),
    onRendezvousState: () => {
      deps.onRendezvous?.(peer.rendezvousStatus());
      void currentStatus().then((s) => deps.push(s));
    },
    ...(deps.notifyRequest ? { notifyRequest: deps.notifyRequest } : {}),
    ...(deps.cards ? { cards: deps.cards } : {}),
    ...(deps.onLink ? { onLink: deps.onLink } : {}),
    ...(deps.roomsCtl ? { rooms: deps.roomsCtl } : {}),
    ...(deps.status ? { status: deps.status } : {}),
    ...deps.peer,
  });

  function shownStatus(): RendezvousStatus {
    const held = deps.held?.();
    if (held === undefined) return peer.rendezvousStatus();
    return held === "replaced" ? "replaced" : "offline";
  }

  async function currentStatus(): Promise<CollabStatus> {
    if (!deps.github) {
      return deps.startupError
        ? { state: "unconfigured", error: deps.startupError }
        : { state: "unconfigured" };
    }
    if (attempt?.code) {
      return {
        state: "signing-in",
        userCode: attempt.code.userCode,
        verificationUri: attempt.code.verificationUri,
      };
    }
    await ready();
    if (!profile) return { state: "signed-out" };
    const k = await key();
    const home = peer.homeRelay();
    return {
      state: "signed-in",
      login: profile.login,
      ...(profile.name ? { name: profile.name } : {}),
      avatarUrl: profile.avatarUrl,
      fp: k.fp,
      keyPublished: profile.keyPublished,
      rendezvous: shownStatus(),
      ...(home.url === undefined ? { homeRelayIssue: home.issue } : { homeRelay: home.url }),
    };
  }

  async function run(github: GithubClient, mine: Attempt, device: DeviceCode): Promise<void> {
    const cancelled = (): boolean => mine.abort.signal.aborted;
    let wroteToken = false;
    // Only the attempt that still owns the token file may delete it: a
    // newer attempt's token must survive an older one's cleanup.
    const removeToken = async (): Promise<void> => {
      // Not once a later attempt has started: the file may now be its token.
      if (generation === mine.gen) {
        await rm(tokenPath, { force: true }).catch(() => undefined);
      }
    };
    try {
      const grant = await github.pollForGrant(device, mine.abort.signal);
      const token = grant.token;
      // The signal is not forwarded to fetch: a cancel can land while the
      // poll is resolving, so re-check before anything touches disk.
      if (cancelled()) return;
      await writePrivateFileAtomic(tokenPath, JSON.stringify({ token }));
      wroteToken = true;
      const user = await github.me(token);
      const k = await key();
      const outcome = await github.publishSigningKey(
        token,
        `Jarvis ${deps.hostname()} ${k.mbox.slice(0, 8)}`,
        k.publicSsh,
      );
      // "already-published" can mean the key sits on another GitHub account:
      // read back what this account actually lists.
      // A confirmed "published" is trusted: GitHub's list can lag by a minute.
      let keyPublished = outcome === "published";
      if (!keyPublished) {
        try {
          const listed = await github.signingKeysOf(user.login, { fresh: true });
          keyPublished = listed.some((line) => {
            try {
              return sshFingerprint(line) === k.fp;
            } catch {
              return false;
            }
          });
        } catch {
          // Unreachable read-back: keep what the publish call told us.
        }
      }
      if (cancelled()) {
        await removeToken();
        return;
      }
      const next: Profile = {
        token,
        login: user.login,
        ...(user.name ? { name: user.name } : {}),
        avatarUrl: user.avatarUrl,
        keyPublished,
        ...(grant.scopes.length > 0 ? { scopes: grant.scopes } : {}),
      };
      await writePrivateFileAtomic(tokenPath, JSON.stringify(next));
      // A cancel or sign-out may have landed during that write.
      if (cancelled()) {
        await removeToken();
        return;
      }
      profile = next;
      tokenRevoked = false;
      attempt = undefined;
      if (!stopped && deps.held?.() === undefined) void peer.start();
      deps.push(await currentStatus());
    } catch (error) {
      if (wroteToken) await removeToken();
      if (cancelled()) return;
      attempt = undefined;
      deps.push({ state: "signed-out", error: message(error) });
    }
  }

  return {
    status: currentStatus,

    async signIn() {
      if (!deps.github) return { state: "unconfigured" };
      if (stopped) return { state: "signed-out" };
      const github = deps.github;
      if (attempt) {
        await attempt.started;
        return currentStatus();
      }
      // Claim the attempt before any await so concurrent calls cannot both start a flow.
      const abort = new AbortController();
      let begun!: () => void;
      const mine: Attempt = {
        abort,
        started: new Promise<void>((resolve) => {
          begun = resolve;
        }),
        begin: () => begun(),
        gen: ++generation,
        done: Promise.resolve(),
      };
      attempt = mine;
      await ready();
      // Already signed in: a second device flow would leave memory and disk disagreeing.
      if (profile) {
        if (attempt === mine) attempt = undefined;
        begun();
        return currentStatus();
      }
      let code: DeviceCode;
      try {
        code = await github.startDeviceFlow();
      } catch (error) {
        if (attempt === mine) attempt = undefined;
        begun();
        const failed: CollabStatus = { state: "signed-out", error: message(error) };
        if (!abort.signal.aborted) deps.push(failed);
        return failed;
      }
      if (abort.signal.aborted) {
        begun();
        return { state: "signed-out" };
      }
      mine.code = { userCode: code.userCode, verificationUri: code.verificationUri };
      // Status is captured and pushed before the poll can push anything.
      const status: CollabStatus = {
        state: "signing-in",
        userCode: code.userCode,
        verificationUri: code.verificationUri,
      };
      deps.push(status);
      begun();
      mine.done = run(github, mine, code).finally(() => {
        if (attempt === mine) attempt = undefined;
      });
      return status;
    },

    async cancelSignIn() {
      const mine = attempt;
      if (!mine) return;
      mine.abort.abort();
      attempt = undefined;
      mine.begin();
      deps.push({ state: "signed-out" });
    },

    async signOut() {
      attempt?.abort.abort();
      attempt?.begin();
      attempt = undefined;
      await ready();
      if (profile && deps.beforeSignOut) {
        const session: GithubSession = {
          login: profile.login,
          token: profile.token,
          scopes: profile.scopes ?? [],
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          deps.beforeSignOut(session).catch((e: unknown) => {
            deps.log?.(`sign-out cleanup failed: ${message(e)}`);
          }),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, SIGN_OUT_CLEANUP_MS);
            timer.unref?.();
          }),
        ]);
        if (timer) clearTimeout(timer);
      }
      await rm(tokenPath, { force: true });
      profile = undefined;
      profileLoaded = Promise.resolve();
      peer.stop();
      deps.push({ state: "signed-out" });
    },

    async createInvite({ ttlDays }) {
      await ready();
      const service = await inviteService();
      const uri = service.issue(ttlDays === undefined ? undefined : ttlDays * DAY_MS);
      const signed = parseInviteUri(uri);
      if (!signed) throw new Error("Could not build a valid invite");
      return { uri, exp: signed.payload.exp };
    },

    async previewInvite({ uri }) {
      await ready();
      return (await inviteService()).preview(uri, { fresh: true });
    },

    async acceptInvite({ uri }) {
      // The throwaway in-memory store would silently lose the contact.
      if (deps.startupError) throw new Error(deps.startupError);
      await ready();
      // Re-verify: the preview the user saw is not trusted.
      const preview = await (await inviteService()).preview(uri, { fresh: true });
      if (!preview.ok) return preview;
      // Signed out there is no identity to send a request as: a pending-outgoing
      // contact would sit forever with nothing queued.
      if (!profile) throw new Error("Sign in to GitHub before adding a contact");
      const existing = deps.store.contact(preview.login);
      const outcome = transition(existing?.state, "accept-invite");
      if (outcome !== "pending-outgoing" && outcome !== "active") {
        return { ok: false, reason: "already-contact" };
      }
      const relay = preview.relay ?? existing?.relay;
      const contact: Contact = {
        login: preview.login,
        displayLogin: preview.displayLogin,
        ...(preview.name ? { name: preview.name } : {}),
        fp: preview.fp,
        mbox: preview.mbox,
        ...(relay === undefined ? {} : { relay }),
        state: outcome,
        roles: existing?.roles ?? {},
        addedAt: deps.now(),
      };
      deps.store.upsertContact(contact);
      pushContacts();
      if (outcome === "active") {
        // We already hold their request: accepting their invite is the approval.
        const accepted = await peer.queueAccept(contact, preview.nonce);
        if (!accepted) {
          // Their request was made with an invite that is already spent: no contact.
          pushContacts();
          return { ok: false, reason: "expired" };
        }
      } else {
        await peer.queueRequest(contact, { nonce: preview.nonce });
      }
      return { ok: true, contact };
    },

    async connectFromCard(card) {
      if (deps.startupError) throw new Error(deps.startupError);
      await ready();
      if (!profile) return { ok: false, reason: "signed-out" };
      const login = normalizeLogin(card.login);
      if (login === normalizeLogin(profile.login)) return { ok: false, reason: "self" };
      const existing = deps.store.contact(login);
      if (existing?.state === "blocked") return { ok: false, reason: "blocked" };
      if (existing?.state === "active" || existing?.state === "pending-outgoing")
        return { ok: false, reason: "already-contact" };
      // They asked us already: Connect is the approval of their request.
      if (existing?.state === "pending-incoming" && deps.store.pendingRequest(login)) {
        await peer.approve({ login });
        const now = deps.store.contact(login);
        return now ? { ok: true, contact: now } : { ok: false, reason: "already-contact" };
      }
      const contact: Contact = {
        login,
        displayLogin: card.login,
        fp: card.fp,
        mbox: card.mbox,
        relay: card.relay,
        state: "pending-outgoing",
        roles: existing?.roles ?? {},
        addedAt: deps.now(),
      };
      deps.store.upsertContact(contact);
      pushContacts();
      await peer.queueRequest(contact, { nonce: deps.randomNonce(), source: "github-card" });
      return { ok: true, contact };
    },

    async githubSession() {
      await ready();
      return profile
        ? { login: profile.login, token: profile.token, scopes: profile.scopes ?? [] }
        : undefined;
    },

    async adoptGrant(grant) {
      await ready();
      const github = deps.github;
      const before = profile;
      if (!before || !github) return false;
      const user = await github.me(grant.token);
      if (normalizeLogin(user.login) !== normalizeLogin(before.login)) return false;
      // Signed out (or in again) while GitHub answered: this grant is for nobody now.
      if (profile !== before) return false;
      const next: Profile = {
        ...before,
        token: grant.token,
        // GitHub names the token's scopes; when it does not, the old ones still hold.
        scopes:
          grant.scopes.length > 0
            ? grant.scopes
            : [...new Set([...(before.scopes ?? []), "read:user", "write:ssh_signing_key"])],
      };
      await writePrivateFileAtomic(tokenPath, JSON.stringify(next));
      if (profile !== before) return false;
      profile = next;
      tokenRevoked = false;
      return true;
    },

    async contacts() {
      return deps.store.contacts();
    },

    async setRole({ login, projectId, role }) {
      deps.store.setRole(login, projectId, role ?? undefined);
      const allowed = decide(role ?? undefined, "join-room") === "allow";
      if (allowed) {
        // Access given back before an earlier denial went out: it must not arrive late.
        const c = deps.store.contact(login);
        if (c) peer.cancelRoomDenied(c.mbox, projectId);
      }
      roleChanged(normalizeLogin(login), projectId);
      pushContacts();
      if (!allowed) await revokeRooms(login, projectId);
    },

    async removeContact({ login }) {
      const existing = deps.store.contact(login);
      deps.store.removeContact(login);
      roleChanged(normalizeLogin(login));
      peer.forget(login, existing?.mbox);
      pushContacts();
      await revokeRooms(login);
    },

    async block({ login }) {
      const existing = deps.store.contact(normalizeLogin(login));
      if (!existing) return;
      const outcome = transition(existing.state, "block");
      if (outcome === "blocked") {
        // Remember what it was, so unblock never grants more (re-blocking keeps the first record).
        const blockedFrom = existing.state === "blocked" ? existing.blockedFrom : existing.state;
        deps.store.upsertContact({
          ...existing,
          state: "blocked",
          ...(blockedFrom ? { blockedFrom } : {}),
        });
      }
      roleChanged(normalizeLogin(login));
      peer.forget(login, existing.mbox);
      pushContacts();
      await revokeRooms(login);
    },

    async unblock({ login }) {
      const existing = deps.store.contact(normalizeLogin(login));
      if (existing?.state !== "blocked") return;
      const { blockedFrom, ...rest } = existing;
      if (blockedFrom === "active") {
        deps.store.upsertContact({ ...rest, state: "active" });
      } else {
        // Pending (block dropped the request, outbox entry and sent nonce, so it cannot be
        // revived) or unknown (blocked before the state was recorded): core says removed.
        const outcome = transition("blocked", "unblock");
        if (outcome === "removed") deps.store.removeContact(login);
      }
      pushContacts();
    },

    async requests() {
      return peer.requests();
    },
    approve: (input) => peer.approve(input),
    decline: (input) => peer.decline(input),
    async presence() {
      return peer.presence();
    },
    contactStatuses: () => peer.contactStatuses(),
    broadcastStatus: () => peer.broadcastStatus(),
    reachable: (login) => peer.reachable(login),
    async start() {
      await ready();
      await connect();
    },
    pause: () => peer.stop(),
    async resume() {
      await ready();
      await connect();
    },
    async reload() {
      await ready();
      peer.stop();
      await peer.drain();
      keyPromise = undefined;
      invites = undefined;
      profile = undefined;
      profileLoaded = undefined;
      tokenRevoked = false;
      await ready();
      await connect();
      deps.push(await currentStatus());
    },
    async replaceIdentity() {
      await ready();
      const github = deps.github;
      if (!profile || !github) throw new Error("signed-out");
      const { token, login } = profile;
      peer.stop();
      await peer.drain();
      await rm(join(deps.dir, "device-key.pem"), { force: true });
      keyPromise = undefined;
      invites = undefined;
      const k = await key();
      let keyPublished = false;
      try {
        const title = `Jarvis ${deps.hostname()} ${k.mbox.slice(0, 8)}`;
        keyPublished = (await github.publishSigningKey(token, title, k.publicSsh)) === "published";
      } catch (e) {
        deps.log?.(`publishing the new key for ${login} failed: ${message(e)}`);
      }
      profile = { ...profile, keyPublished };
      await writePrivateFileAtomic(tokenPath, JSON.stringify(profile));
      await connect();
      deps.push(await currentStatus());
    },
    link: (mbox) => peer.link(mbox),
    isOnline: (link) => peer.isOnline(link),
    announceRelay: () => peer.announceRelay(),
    setNetwork(next) {
      network = { ...next };
      return reconfigure();
    },
    refreshNetwork: () => reconfigure(),
    networkStatus,
    requestRoomJoin: (mbox, project) => peer.requestRoomJoin(mbox, project),
    requestFixJoin: (mbox, team) => peer.requestFixJoin(mbox, team),
    async identity() {
      await ready();
      if (!profile) return undefined;
      const k = await key();
      return { login: profile.login.toLowerCase(), sign: (data: string) => k.sign(data) };
    },
    iceServers: () => peer.iceServers(),
    selfLogin: () => profile?.login,
    deviceKey: key,
    enqueueChat: (toMbox, kind, payload) => peer.enqueueChat(toMbox, kind, payload),
    dropChat: (toMbox, kind, match) => peer.dropChat(toMbox, kind, match),
    releaseChat: (toMbox) => peer.releaseChat(toMbox),
    contactKey: (contact) => peer.contactKey(contact),
    requestRoomList: (mbox, project) => peer.requestRoomList(mbox, project),
    notifyRoomDenied: (mbox, project, reason) => peer.notifyRoomDenied(mbox, project, reason),
    notifyFixDenied: (mbox, team, reason) => peer.notifyFixDenied(mbox, team, reason),
    async stop() {
      stopped = true;
      // An in-flight sign-in must not finish (and connect) after shutdown.
      const mine = attempt;
      attempt = undefined;
      mine?.abort.abort();
      mine?.begin();
      peer.stop();
      await peer.drain();
    },

    async settled() {
      while (attempt) await attempt.done;
    },
  };
}
