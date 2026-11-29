// The desktop's live side of collaboration: the rendezvous connection,
// PeerLinks to contacts, the `ctl` protocol (contact handshake, presence), and
// the outbox that survives an offline peer or a restart.
//
// Everything a peer sends is untrusted: ctl messages are size-capped and
// validated field by field, and an unknown or malformed one is ignored, never
// answered. collab-service.ts owns identity and invites and delegates here.
import { type Contact, decideIncomingRequest, normalizeLogin, transition } from "@jarvis/core";
import {
  createPeerLinks,
  createRendezvousClient,
  type DeviceKey,
  type GithubClient,
  type CollabStore,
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
  SSH_FINGERPRINT_PATTERN,
} from "@jarvis/wire";

export type RendezvousStatus = "ready" | "connecting" | "offline" | "unconfigured";
export type IncomingRequest = {
  login: string;
  displayLogin: string;
  name?: string;
  fp: string;
  receivedAt: number;
};
export type Presence = Record<string, "online" | "offline">;
export type PeerUpdate =
  | { requests: IncomingRequest[] }
  | { presence: Presence }
  | { contacts: Contact[] };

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
  /** ws(s):// URL; undefined means "unconfigured" and nothing connects. */
  rendezvousUrl: string | undefined;
  now(): number;
  push(update: PeerUpdate): void;
  /** The rendezvous state changed (the status line shows it). */
  onRendezvousState?(): void;
  /** A new contact request card appeared: desktop notification and phone push. */
  notifyRequest?(displayLogin: string): void;
  log?(line: string): void;
  timers?: PeerTimers;
  /** Test seams; default to the real rendezvous client and PeerLinks. */
  createRendezvous?(opts: { url: string; key: DeviceKey }): RendezvousClient;
  createLinks?(deps: PeerLinksDeps): PeerLinks;
};

export type CollabPeer = {
  /** Connects when signed in and a rendezvous is configured. Idempotent. */
  start(): Promise<void>;
  /** Closes links and the rendezvous. Safe to call when not started. */
  stop(): void;
  rendezvousStatus(): RendezvousStatus;
  requests(): IncomingRequest[];
  approve(input: { login: string }): Promise<void>;
  decline(input: { login: string }): Promise<void>;
  presence(): Presence;
  /** Queues our contact-request to `inviter` and tries to send it right away. */
  queueRequest(inviter: Contact, invite: { nonce: string }): Promise<void>;
  /** We hold their pending request and just accepted their invite: accept it. */
  queueAccept(contact: Contact, nonce: string): Promise<void>;
  /** A contact was removed or blocked locally. */
  forget(login: string, mbox: string | undefined): void;
  /** Resolves once the current outbox pass (if any) has finished. */
  idle(): Promise<void>;
};

const CTL_MAX_BYTES = 16 * 1024;
const PING_MS = 20_000;
const ONLINE_MS = 50_000;
const SWEEP_MS = 5_000;
const OUTBOX_MS = 60_000;
const OUTBOX_MAX_AGE_MS = 7 * 86_400_000;
const STRANGER_CLOSE_MS = 30_000;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 60;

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
      nonce: string;
      inviteFp: string;
      requester: Requester;
    }
  | { t: "contact-accept"; nonce: string }
  | {
      t: "contact-decline";
      nonce: string;
      reason: "replay" | "expired" | "declined";
    }
  | { t: "ping"; n: number }
  | { t: "pong"; n: number };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function parseRequester(v: unknown): Requester | undefined {
  if (!isObject(v)) return undefined;
  const { login, name, fp, mbox, publicSsh } = v;
  if (typeof login !== "string" || !GITHUB_LOGIN_PATTERN.test(login)) return undefined;
  if (name !== undefined && (typeof name !== "string" || name.length > 100)) return undefined;
  if (typeof fp !== "string" || !SSH_FINGERPRINT_PATTERN.test(fp)) return undefined;
  if (typeof mbox !== "string" || !MAILBOX_PATTERN.test(mbox)) return undefined;
  if (typeof publicSsh !== "string" || publicSsh.length > 1024) return undefined;
  return {
    login,
    ...(name === undefined ? {} : { name }),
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
      const { nonce, inviteFp } = j;
      if (keys !== "inviteFp,nonce,requester,t") return undefined;
      if (typeof nonce !== "string" || !INVITE_NONCE_PATTERN.test(nonce)) return undefined;
      if (typeof inviteFp !== "string" || !SSH_FINGERPRINT_PATTERN.test(inviteFp)) return undefined;
      const requester = parseRequester(j["requester"]);
      if (!requester) return undefined;
      return { t: "contact-request", nonce, inviteFp, requester };
    }
    case "contact-accept":
      if (keys !== "nonce,t") return undefined;
      if (typeof j["nonce"] !== "string" || !INVITE_NONCE_PATTERN.test(j["nonce"]))
        return undefined;
      return { t: "contact-accept", nonce: j["nonce"] };
    case "contact-decline": {
      if (keys !== "nonce,reason,t") return undefined;
      const { nonce, reason } = j;
      if (typeof nonce !== "string" || !INVITE_NONCE_PATTERN.test(nonce)) return undefined;
      if (reason !== "replay" && reason !== "expired" && reason !== "declined") return undefined;
      return { t: "contact-decline", nonce, reason };
    }
    case "ping":
    case "pong": {
      if (keys !== "n,t") return undefined;
      const n = j["n"];
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return undefined;
      return { t: j["t"], n };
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

  let rv: RendezvousClient | undefined;
  let links: PeerLinks | undefined;
  let rvState: RendezvousStatus = deps.rendezvousUrl === undefined ? "unconfigured" : "offline";
  let startPromise: Promise<void> | undefined;
  let generation = 0;
  let handles: unknown[] = [];

  const live = new Map<string, PeerLink>();
  const connecting = new Map<string, Promise<PeerLink>>();
  const wired = new WeakSet<PeerLink>();
  const lastPong = new Map<string, number>();
  const strangerTimers = new Set<unknown>();
  /** Keys for a peer that is no longer a contact (a decline we still owe). */
  const hints = new Map<string, { login: string; fp: string; publicSsh: string }>();
  let pingN = 0;
  let lastPresence = "{}";
  let serial: Promise<void> = Promise.resolve();
  let flushing: Promise<void> | undefined;
  let again = false;

  const contactByMbox = (mbox: string): Contact | undefined =>
    store.contacts().find((c) => c.mbox === mbox && c.state !== "blocked");

  const toCard = (r: PendingRequest): IncomingRequest => ({
    login: r.login,
    displayLogin: r.displayLogin,
    ...(r.name ? { name: r.name } : {}),
    fp: r.fp,
    receivedAt: r.receivedAt,
  });
  const requests = (): IncomingRequest[] => store.pendingRequests().map(toCard);
  const pushRequests = (): void => deps.push({ requests: requests() });
  const pushContacts = (): void => deps.push({ contacts: store.contacts() });

  const presence = (): Presence => {
    const out: Presence = {};
    const now = deps.now();
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      const at = lastPong.get(c.login);
      out[c.login] = at !== undefined && now - at < ONLINE_MS ? "online" : "offline";
    }
    return out;
  };
  const pushPresenceIfChanged = (): void => {
    const p = presence();
    const s = JSON.stringify(p);
    if (s === lastPresence) return;
    lastPresence = s;
    deps.push({ presence: p });
  };

  const sendOn = (link: PeerLink, msg: Ctl): void => {
    link.channel("ctl").send(JSON.stringify(msg));
  };

  // ---- links -----------------------------------------------------------

  function register(link: PeerLink): void {
    if (wired.has(link)) return;
    wired.add(link);
    if (!link.remote.stranger) live.set(link.remote.mbox, link);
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
      void handle(link, msg).catch((e: unknown) => log(`collab ctl: ${String(e)}`));
    });
    link.onClose(() => {
      if (live.get(link.remote.mbox) === link) live.delete(link.remote.mbox);
      const c = contactByMbox(link.remote.mbox);
      if (c && lastPong.delete(c.login)) pushPresenceIfChanged();
    });
  }

  function getLink(mbox: string): Promise<PeerLink> {
    const existing = live.get(mbox);
    if (existing) return Promise.resolve(existing);
    const pending = connecting.get(mbox);
    if (pending) return pending;
    if (!links) return Promise.reject(new Error("not-started"));
    const hint = hints.get(mbox);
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
        return link;
      })
      .finally(() => connecting.delete(mbox));
    connecting.set(mbox, p);
    return p;
  }

  // ---- outbox ----------------------------------------------------------

  async function pass(): Promise<void> {
    const failed = new Set<string>();
    for (const e of store.outbox()) {
      if (deps.now() - e.createdAt > OUTBOX_MAX_AGE_MS) {
        store.removeOutbox(e.id);
        continue;
      }
      if (failed.has(e.toMbox)) continue;
      try {
        const link = await getLink(e.toMbox);
        link.channel("ctl").send(e.payload);
        store.removeOutbox(e.id);
        if (e.kind !== "contact-request") hints.delete(e.toMbox);
      } catch {
        store.bumpOutboxAttempts(e.id);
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
    flushing = (async () => {
      do {
        again = false;
        await pass();
      } while (again && rvState === "ready");
    })()
      .catch((e: unknown) => log(`collab outbox: ${String(e)}`))
      .finally(() => {
        flushing = undefined;
      });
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

  function pingAll(): void {
    if (rvState !== "ready") return;
    for (const c of store.contacts()) {
      if (c.state !== "active") continue;
      const n = ++pingN;
      void getLink(c.mbox)
        .then((link) => sendOn(link, { t: "ping", n }))
        .catch(() => undefined);
    }
  }

  // ---- ctl handling ----------------------------------------------------

  async function handle(link: PeerLink, msg: Ctl): Promise<void> {
    // A stranger link carries a contact-request and nothing else.
    if (link.remote.stranger && msg.t !== "contact-request") return;
    switch (msg.t) {
      case "contact-request":
        return queued(() => onRequest(link, msg));
      case "contact-accept":
      case "contact-decline": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "pending-outgoing") return;
        if (msg.t === "contact-accept") {
          store.upsertContact({ ...c, state: "active" });
          store.removeOutboxFor(c.mbox, "contact-request");
        } else {
          store.removeContact(c.login);
          store.removeOutboxFor(c.mbox);
        }
        pushContacts();
        pushPresenceIfChanged();
        return;
      }
      case "ping": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state === "active") sendOn(link, { t: "pong", n: msg.n });
        return;
      }
      case "pong": {
        const c = contactByMbox(link.remote.mbox);
        if (c?.state !== "active") return;
        lastPong.set(c.login, deps.now());
        pushPresenceIfChanged();
        return;
      }
    }
  }

  function queued(fn: () => Promise<void>): Promise<void> {
    const run = serial.then(fn);
    serial = run.catch(() => undefined);
    return run;
  }

  async function verifyRequester(link: PeerLink, req: Extract<Ctl, { t: "contact-request" }>) {
    const r = req.requester;
    if (r.mbox !== link.remote.mbox || r.fp !== link.remote.fp) return false;
    if (normalizeLogin(r.login) !== normalizeLogin(link.remote.login)) return false;
    if ((await deps.key()).fp !== req.inviteFp) return false;
    try {
      if (sshFingerprint(r.publicSsh) !== r.fp || sshMailbox(r.publicSsh) !== r.mbox) return false;
      const listed = await deps.github.signingKeysOf(r.login, { fresh: true });
      return listed.some((k) => keyCore(k) === keyCore(r.publicSsh));
    } catch {
      return false;
    }
  }

  async function onRequest(
    link: PeerLink,
    req: Extract<Ctl, { t: "contact-request" }>,
  ): Promise<void> {
    if (link.remote.stranger) {
      const h = timers.setTimeout(() => {
        strangerTimers.delete(h);
        link.close();
      }, STRANGER_CLOSE_MS);
      strangerTimers.add(h);
    }
    const self = deps.self();
    if (!self) return;
    const r = req.requester;
    if (store.contact(r.login)?.state === "blocked") return;
    if (!(await verifyRequester(link, req))) return;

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
        // The same device, or a rotated one is a stranger to this contact.
        if (!existing || existing.fp !== r.fp || existing.mbox !== r.mbox) return;
        if (existing.state === "pending-outgoing") {
          const next = transition(existing.state, "receive-request");
          if (next !== "active") return;
          store.upsertContact({ ...existing, state: "active" });
          store.removeOutboxFor(existing.mbox, "contact-request");
          pushContacts();
          void pingSoon();
        }
        sendOn(link, { t: "contact-accept", nonce: req.nonce });
        return;
      }
      case "card": {
        const known = store.pendingRequest(r.login);
        store.putPendingRequest({
          login: normalizeLogin(r.login),
          displayLogin: r.login,
          ...(r.name ? { name: r.name } : {}),
          fp: r.fp,
          mbox: r.mbox,
          publicSsh: r.publicSsh,
          nonce: req.nonce,
          receivedAt: known?.receivedAt ?? deps.now(),
        });
        if (!existing) {
          store.upsertContact({
            login: normalizeLogin(r.login),
            displayLogin: r.login,
            ...(r.name ? { name: r.name } : {}),
            fp: r.fp,
            mbox: r.mbox,
            state: "pending-incoming",
            roles: {},
            addedAt: deps.now(),
          });
          pushContacts();
        }
        pushRequests();
        if (!known) deps.notifyRequest?.(r.login);
        return;
      }
    }
  }

  const pingSoon = async (): Promise<void> => {
    pingAll();
  };

  async function decideOwed(
    req: PendingRequest,
    reason: "replay" | "expired" | "declined",
  ): Promise<void> {
    hints.set(req.mbox, {
      login: req.login,
      fp: req.fp,
      publicSsh: req.publicSsh,
    });
    store.deletePendingRequest(req.login);
    const c = store.contact(req.login);
    if (c?.state === "pending-incoming") store.removeContact(c.login);
    enqueue(req.mbox, { t: "contact-decline", nonce: req.nonce, reason });
    pushRequests();
    pushContacts();
  }

  // ---- lifecycle -------------------------------------------------------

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
    connecting.clear();
    lastPong.clear();
    rvState = deps.rendezvousUrl === undefined ? "unconfigured" : "offline";
    pushPresenceIfChanged();
  }

  async function startNow(gen: number): Promise<void> {
    const url = deps.rendezvousUrl;
    if (url === undefined || !deps.self()) return;
    const key = await deps.key();
    if (gen !== generation) return;
    const client = (deps.createRendezvous ?? ((o) => createRendezvousClient(o)))({ url, key });
    rv = client;
    rvState = "connecting";
    const create = deps.createLinks ?? ((d) => createPeerLinks(d));
    const peerLinks = create({
      key,
      self: () => deps.self(),
      rendezvous: client,
      resolveContact: (mbox) => {
        const c = contactByMbox(mbox);
        if (!c) return undefined;
        return {
          login: c.login,
          fp: c.fp,
          publicSshKeys: () => deps.github.signingKeysOf(c.login),
        };
      },
      resolveStranger: (login) => deps.github.signingKeysOf(login, { fresh: false }),
      now: deps.now,
    });
    links = peerLinks;
    peerLinks.onIncoming((link) => register(link));
    const apply = (s: "connecting" | "ready" | "offline"): void => {
      if (gen !== generation) return;
      rvState = s;
      deps.onRendezvousState?.();
      if (s === "ready") {
        void flush();
        pingAll();
      }
    };
    client.onState((s) => apply(s));
    handles.push(
      timers.setInterval(() => {
        pingAll();
        pushPresenceIfChanged();
      }, PING_MS),
      timers.setInterval(pushPresenceIfChanged, SWEEP_MS),
      timers.setInterval(() => void flush(), OUTBOX_MS),
    );
    apply(client.state().state);
  }

  return {
    start() {
      startPromise ??= startNow(generation).catch((e: unknown) => {
        startPromise = undefined;
        log(`collab peer: start failed: ${String(e)}`);
      });
      return startPromise;
    },
    stop,
    rendezvousStatus: () => rvState,
    requests,
    presence,
    idle: () => flushing ?? Promise.resolve(),

    async approve({ login }) {
      const req = store.pendingRequest(login);
      if (!req) throw new Error("No pending request from that person");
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
      const existing = store.contact(req.login);
      store.upsertContact({
        login: req.login,
        displayLogin: req.displayLogin,
        ...(req.name ? { name: req.name } : {}),
        fp: req.fp,
        mbox: req.mbox,
        state: "active",
        roles: {},
        addedAt: existing?.addedAt ?? deps.now(),
      });
      store.deletePendingRequest(req.login);
      enqueue(req.mbox, { t: "contact-accept", nonce: req.nonce });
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
      });
    },

    async queueAccept(contact, nonce) {
      const card = store.pendingRequest(contact.login);
      if (card) {
        // Accepting their invite is the approval of their request: spend our nonce.
        store.consumeIssuedInvite(card.nonce, deps.now());
        store.deletePendingRequest(card.login);
        pushRequests();
      }
      enqueue(contact.mbox, {
        t: "contact-accept",
        nonce: card?.nonce ?? nonce,
      });
    },

    forget(login, mbox) {
      store.deletePendingRequest(login);
      if (mbox !== undefined) {
        store.removeOutboxFor(mbox, "contact-request");
        live.get(mbox)?.close();
        live.delete(mbox);
      }
      lastPong.delete(normalizeLogin(login));
      pushRequests();
      pushPresenceIfChanged();
    },
  };
}
