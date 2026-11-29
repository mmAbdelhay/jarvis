// Authenticated WebRTC DataChannel between two Jarvis daemons (werift).
// Signaling travels as signed envelopes through the rendezvous relay, which
// is untrusted. Trust chain: the envelope signature (device key, matched to a
// GitHub-published key) covers the SDP and the DTLS fingerprint; the SDP's
// a=fingerprint must equal the signed `dtls`; werift's DTLS layer then
// verifies the peer certificate against that SDP fingerprint
// (RTCDtlsTransport.verifyRemoteCertificateFingerprint, which fails the
// transport on mismatch). werift exposes no public remote-certificate getter,
// so that internal check is the post-connect binding.
import { randomBytes } from "node:crypto";
import {
  encodeEnvelopeBody,
  envelopeSigningInput,
  formatEnvelope,
  parseEnvelope,
  type SignalEnvelope,
  type SignalKind,
} from "@jarvis/wire";
import { RTCPeerConnection, type RTCDataChannel } from "werift";
import { type DeviceKey, sshFingerprint, sshMailbox, verifySsh } from "./device-key.js";
import type { RendezvousClient } from "./rendezvous-client.js";

export type PeerRemote = { login: string; fp: string; mbox: string; stranger?: boolean };
export type Channel = {
  send(text: string): void;
  /** Messages that arrived before the first handler are replayed to it. */
  onMessage(cb: (text: string) => void): void;
};
export type PeerLink = {
  remote: PeerRemote;
  channel(label: string): Channel;
  onClose(cb: () => void): void;
  close(): void;
};
export type ContactRef = { login: string; fp: string; publicSshKeys(): Promise<string[]> };

export type PeerLinksDeps = {
  key: DeviceKey;
  self(): { login: string } | undefined;
  rendezvous: RendezvousClient;
  resolveContact(mbox: string): ContactRef | undefined;
  /** GitHub signing keys for a non-contact login (only used for an offer). */
  resolveStranger(login: string): Promise<string[]>;
  now(): number;
  connectTimeoutMs?: number;
  /** Largest inbound DataChannel message before the link is closed (default 256 KiB). */
  maxMessageBytes?: number;
  /** Extra werift config (tests pin ICE to loopback). Merged over the defaults. */
  rtcConfig?: ConstructorParameters<typeof RTCPeerConnection>[0];
};

export type PeerLinks = {
  /** `hint` lets a caller connect to a non-contact whose keys it already knows. */
  connect(mbox: string, hint?: ContactRef): Promise<PeerLink>;
  onIncoming(cb: (link: PeerLink) => void): void;
  closeAll(): void;
};

const FRESH_MS = 120_000;
const REPLAY_MS = 10 * 60_000;
const REPLAY_MAX = 10_000;
const MAX_MESSAGE = 256 * 1024;

type Internal = {
  mbox: string;
  remote: PeerRemote;
  pc: RTCPeerConnection;
  role: "offerer" | "answerer";
  /** Signer key verified for this link; used for stranger ice/bye. */
  signerKey: string;
  state: "connecting" | "open" | "closed";
  haveRemote: boolean;
  sdpSent: boolean;
  queuedIce: { candidate: string; sdpMid?: string; sdpMLineIndex?: number }[];
  channels: Map<string, ChannelImpl>;
  closeCbs: (() => void)[];
  timer?: ReturnType<typeof setTimeout>;
  opened: Promise<PeerLink>;
  resolveOpen(): void;
  rejectOpen(e: Error): void;
  api: PeerLink;
};

type ChannelImpl = {
  api: Channel;
  bind(dc: RTCDataChannel): void;
  dc?: RTCDataChannel;
};

function fingerprintsOf(sdp: string): string[] {
  const out: string[] = [];
  for (const m of sdp.matchAll(/^a=fingerprint:(\S+) (\S+)\s*$/gim))
    out.push(`${m[1]} ${m[2]}`.toLowerCase());
  return out;
}

export function createPeerLinks(deps: PeerLinksDeps): PeerLinks {
  const { key, rendezvous } = deps;
  const timeoutMs = deps.connectTimeoutMs ?? 20_000;
  const maxMessage = deps.maxMessageBytes ?? MAX_MESSAGE;
  const links = new Map<string, Internal>();
  const incomingCbs: ((l: PeerLink) => void)[] = [];
  const seen = new Map<string, number>();
  let closedAll = false;

  const sweepSeen = (): void => {
    const cutoff = deps.now() - REPLAY_MS;
    for (const [id, ts] of seen) {
      if (ts < cutoff || seen.size > REPLAY_MAX) seen.delete(id);
      else break; // insertion order is chronological
    }
  };

  const sendEnv = async (
    to: string,
    kind: SignalKind,
    body: Record<string, unknown>,
  ): Promise<"sent" | "offline" | "failed"> => {
    const me = deps.self();
    if (!me) return "failed";
    const env: SignalEnvelope = {
      v: 1,
      kind,
      from: { login: me.login, fp: key.fp, mbox: key.mbox },
      to,
      id: randomBytes(16).toString("base64url"),
      ts: deps.now(),
      body,
    };
    const b64 = encodeEnvelopeBody(env);
    const text = formatEnvelope(b64, key.sign(envelopeSigningInput(b64)));
    try {
      return await rendezvous.send(to, text);
    } catch {
      return "failed";
    }
  };

  const pendingHints = new Map<string, ContactRef>();

  const teardown = (l: Internal, reason?: Error): void => {
    if (l.state === "closed") return;
    const was = l.state;
    l.state = "closed";
    if (l.timer) clearTimeout(l.timer);
    if (links.get(l.mbox) === l) links.delete(l.mbox);
    if (links.get(l.mbox) === undefined) pendingHints.delete(l.mbox);
    if (was === "connecting") l.rejectOpen(reason ?? new Error("closed"));
    try {
      void l.pc.close().catch(() => {});
    } catch {
      // already closed
    }
    for (const cb of l.closeCbs.splice(0)) {
      try {
        cb();
      } catch {
        // subscriber error
      }
    }
  };

  const markOpen = (l: Internal): void => {
    if (l.state !== "connecting") return;
    l.state = "open";
    if (l.timer) clearTimeout(l.timer);
    l.resolveOpen();
    if (l.role === "answerer") {
      for (const cb of incomingCbs) {
        try {
          cb(l.api);
        } catch {
          // subscriber error
        }
      }
    }
  };

  const bindChannel = (l: Internal, dc: RTCDataChannel): void => {
    let ch = l.channels.get(dc.label);
    if (!ch) ch = makeChannel(l, dc.label);
    ch.bind(dc);
    if (dc.label === "ctl") {
      if (dc.readyState === "open") markOpen(l);
      else dc.stateChanged.subscribe((s) => s === "open" && markOpen(l));
    }
  };

  const makeChannel = (l: Internal, label: string): ChannelImpl => {
    let handler: ((t: string) => void) | undefined;
    const backlog: string[] = [];
    const outbox: string[] = [];
    const impl: ChannelImpl = {
      api: {
        send(text) {
          if (impl.dc?.readyState === "open") impl.dc.send(text);
          else outbox.push(text);
        },
        onMessage(cb) {
          handler = cb;
          for (const m of backlog.splice(0)) cb(m);
        },
      },
      bind(dc) {
        impl.dc = dc;
        dc.onMessage.subscribe((data) => {
          const size = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
          if (size > maxMessage) {
            teardown(l);
            return;
          }
          const text = typeof data === "string" ? data : data.toString("utf8");
          if (handler) handler(text);
          else backlog.push(text);
        });
        const flush = (): void => {
          for (const m of outbox.splice(0)) dc.send(m);
        };
        if (dc.readyState === "open") flush();
        dc.stateChanged.subscribe((s) => {
          if (s === "open") flush();
          if (s === "closed") teardown(l);
        });
      },
    };
    l.channels.set(label, impl);
    return impl;
  };

  const newLink = (
    mbox: string,
    remote: PeerRemote,
    role: "offerer" | "answerer",
    signerKey: string,
    lifetimeMs: number,
  ): Internal => {
    const pc = new RTCPeerConnection({
      iceServers: rendezvous.iceServers().map((s) => ({ ...s })),
      // Never fall back to werift's built-in public STUN server: only relay-provided ICE.
      iceUseDefaultStunServer: false,
      maxMessageSize: MAX_MESSAGE,
      ...deps.rtcConfig,
    });
    let resolveOpen!: () => void;
    let rejectOpen!: (e: Error) => void;
    const opened = new Promise<PeerLink>((resolve, reject) => {
      resolveOpen = () => resolve(l.api);
      rejectOpen = reject;
    });
    opened.catch(() => {}); // surfaced through connect()
    const l: Internal = {
      mbox,
      remote,
      pc,
      role,
      signerKey,
      state: "connecting",
      haveRemote: false,
      sdpSent: false,
      queuedIce: [],
      channels: new Map(),
      closeCbs: [],
      opened,
      resolveOpen,
      rejectOpen,
      api: undefined as unknown as PeerLink,
    };
    l.api = {
      remote,
      channel(label) {
        let ch = l.channels.get(label);
        if (!ch) {
          ch = makeChannel(l, label);
          // The answerer receives "ctl" from the offerer; any other label is ours to create.
          if (l.state !== "closed" && (l.role === "offerer" || label !== "ctl"))
            bindChannel(l, pc.createDataChannel(label));
        }
        return ch.api;
      },
      onClose(cb) {
        if (l.state === "closed") queueMicrotask(cb);
        else l.closeCbs.push(cb);
      },
      close() {
        if (l.state === "closed") return;
        void sendEnv(mbox, "bye", {});
        teardown(l);
      },
    };
    l.timer = setTimeout(() => teardown(l, new Error("connect-timeout")), lifetimeMs);
    pc.connectionStateChange.subscribe((s) => {
      if (s === "failed" || s === "closed" || s === "disconnected") teardown(l);
    });
    pc.onDataChannel.subscribe((dc) => bindChannel(l, dc));
    pc.onIceCandidate.subscribe((c) => {
      // Candidates already inside the SDP we sent are not trickled again.
      if (!c || !l.sdpSent) return;
      void sendEnv(mbox, "ice", { candidate: c.toJSON() });
    });
    links.set(mbox, l);
    return l;
  };

  const localDtls = (sdp: string): string | undefined => fingerprintsOf(sdp)[0];

  const flushIce = async (l: Internal): Promise<void> => {
    l.haveRemote = true;
    for (const c of l.queuedIce.splice(0)) await l.pc.addIceCandidate(c).catch(() => {});
  };

  const attemptConnect = async (
    mbox: string,
    contact: ContactRef,
    lifetimeMs: number,
  ): Promise<PeerLink> => {
    const l = newLink(
      mbox,
      { login: contact.login, fp: contact.fp, mbox },
      "offerer",
      "",
      lifetimeMs,
    );
    try {
      l.api.channel("ctl");
      const offer = await l.pc.createOffer();
      await l.pc.setLocalDescription(offer);
      const sdp = l.pc.localDescription?.sdp ?? offer.sdp;
      const dtls = localDtls(sdp);
      if (!dtls) throw new Error("no-fingerprint");
      const res = await sendEnv(mbox, "offer", { sdp, dtls });
      l.sdpSent = true;
      if (res !== "sent") throw new Error(res === "offline" ? "peer-offline" : "send-failed");
    } catch (e) {
      teardown(l, e instanceof Error ? e : new Error(String(e)));
    }
    return l.opened;
  };

  const connecting = new Map<string, Promise<PeerLink>>();

  const connect = (mbox: string, hint?: ContactRef): Promise<PeerLink> => {
    if (closedAll) return Promise.reject(new Error("closed"));
    const existing = links.get(mbox);
    if (existing && existing.state === "open") return existing.opened;
    const inflight = connecting.get(mbox);
    if (inflight) return inflight;
    if (existing && existing.state === "connecting") return existing.opened;
    if (!deps.self()) return Promise.reject(new Error("no-identity"));
    const contact = deps.resolveContact(mbox) ?? hint;
    if (!contact) return Promise.reject(new Error("unknown-contact"));
    if (!deps.resolveContact(mbox)) pendingHints.set(mbox, contact);
    // ICE over a freshly negotiated pair occasionally stalls (the answerer starts
    // checking before the offerer has the answer), so retry with a new offer
    // inside the overall deadline.
    const deadline = Date.now() + timeoutMs;
    const attemptMs = Math.max(500, Math.floor(timeoutMs / 3));
    const run = (async (): Promise<PeerLink> => {
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0 || closedAll) throw new Error("connect-timeout");
        try {
          return await attemptConnect(mbox, contact, Math.min(attemptMs, left));
        } catch (e) {
          const msg = e instanceof Error ? e.message : "";
          if (msg === "glare") {
            // We lost the glare tie-break; the peer's offer is being answered.
            const winner = links.get(mbox);
            if (winner) return await winner.opened;
          }
          if (msg !== "connect-timeout" && msg !== "closed") throw e;
          if (closedAll) throw e;
        }
      }
    })();
    connecting.set(mbox, run);
    const clear = (): void => {
      if (connecting.get(mbox) === run) connecting.delete(mbox);
    };
    run.then(clear, clear);
    return run;
  };

  const handle = async (raw: string, fromMbox: string): Promise<void> => {
    const parsed = parseEnvelope(raw);
    if (!parsed) return;
    const { env, b64, sig } = parsed;
    if (fromMbox !== env.from.mbox) return;
    if (env.to !== key.mbox) return;
    const now = deps.now();
    if (Math.abs(now - env.ts) > FRESH_MS) return;
    sweepSeen();
    if (seen.has(env.id)) return;

    const link = links.get(env.from.mbox);
    // Resolve candidate signer keys.
    let keys: string[];
    let stranger = false;
    let login = env.from.login;
    const contact = deps.resolveContact(env.from.mbox) ?? pendingHints.get(env.from.mbox);
    if (contact) {
      if (contact.login.toLowerCase() !== env.from.login.toLowerCase()) return;
      keys = await contact.publicSshKeys();
      login = contact.login;
    } else if (env.kind === "offer") {
      keys = await deps.resolveStranger(env.from.login).catch(() => []);
      stranger = true;
    } else if (link?.signerKey && (env.kind === "ice" || env.kind === "bye")) {
      keys = [link.signerKey]; // key verified when this stranger link started
      stranger = link.remote.stranger === true;
    } else return;

    const signer = keys.find(
      (k) => sshFingerprint(k) === env.from.fp && sshMailbox(k) === env.from.mbox,
    );
    if (!signer) return;
    if (!verifySsh(signer, envelopeSigningInput(b64), sig)) return;
    if (seen.has(env.id)) return; // raced while awaiting keys
    seen.set(env.id, env.ts > now ? now : env.ts);
    if (seen.size > REPLAY_MAX) {
      const oldest = seen.keys().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    const remote: PeerRemote = { login, fp: env.from.fp, mbox: env.from.mbox };
    if (stranger) remote.stranger = true;

    if (env.kind === "bye") {
      if (link) teardown(link);
      return;
    }
    if (env.kind === "ice") {
      if (!link) return;
      const c = env.body.candidate;
      if (typeof c !== "object" || c === null) return;
      const cand = c as { candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown };
      if (typeof cand.candidate !== "string") return;
      const init = {
        candidate: cand.candidate,
        sdpMid: typeof cand.sdpMid === "string" ? cand.sdpMid : undefined,
        sdpMLineIndex: typeof cand.sdpMLineIndex === "number" ? cand.sdpMLineIndex : undefined,
      };
      if (!link.haveRemote) link.queuedIce.push(init);
      else await link.pc.addIceCandidate(init).catch(() => {});
      return;
    }

    const { sdp, dtls } = env.body;
    if (typeof sdp !== "string" || typeof dtls !== "string") return;
    const fps = fingerprintsOf(sdp);
    const signed = dtls.toLowerCase();
    if (fps.length === 0 || fps.some((f) => f !== signed)) return;

    if (env.kind === "answer") {
      if (link?.role !== "offerer" || link.state !== "connecting" || link.haveRemote) return;
      link.signerKey = signer;
      try {
        await link.pc.setRemoteDescription({ type: "answer", sdp });
        await flushIce(link);
      } catch {
        teardown(link);
      }
      return;
    }

    // offer
    if (link && link.role === "offerer" && link.state === "connecting") {
      // Glare: the smaller mbox keeps its offer.
      if (key.mbox < env.from.mbox) return;
      teardown(link, new Error("glare"));
    } else if (link) {
      teardown(link);
    }
    const l = newLink(env.from.mbox, remote, "answerer", signer, timeoutMs);
    try {
      await l.pc.setRemoteDescription({ type: "offer", sdp });
      await flushIce(l);
      const answer = await l.pc.createAnswer();
      await l.pc.setLocalDescription(answer);
      const asdp = l.pc.localDescription?.sdp ?? answer.sdp;
      const adtls = localDtls(asdp);
      if (!adtls) throw new Error("no-fingerprint");
      const res = await sendEnv(env.from.mbox, "answer", { sdp: asdp, dtls: adtls });
      l.sdpSent = true;
      if (res !== "sent") teardown(l);
    } catch {
      teardown(l);
    }
  };

  const unsubscribe = rendezvous.onDeliver((raw, fromMbox) => {
    void handle(raw, fromMbox).catch(() => {});
  });

  return {
    connect,
    onIncoming(cb) {
      incomingCbs.push(cb);
    },
    closeAll() {
      closedAll = true;
      unsubscribe();
      for (const l of [...links.values()]) teardown(l);
    },
  };
}
