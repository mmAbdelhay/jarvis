// "People on phone": one identity, one active device, and the app carrying the data between the
// laptop's core and the phone's core (@jarvis/wire's phone-people.ts).
//
// The laptop always wins: it connects as it always did. The phone holds a copy and stays off the
// relay until the relay says nothing is on our mailbox, or the user says "Use on this phone"; any
// loss of its socket makes it passive again, so it never reconnects on its own. A laptop the
// phone took the mailbox from closes its links and waits for "Use on this laptop", or for its own
// next sleep or restart.
//
// Before a laptop with a phone connects it asks whoever holds the mailbox, signed with the key the
// two share: the phone says "busy" while a call is live, or for a few seconds while its app
// carries the two copies over, so nothing already delivered is sent again.
import {
  createHash,
  createHmac,
  createPrivateKey,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  applyPeople,
  applyTasks,
  exportPeople,
  exportTasks,
  loadOrCreateDeviceKey,
  type MirrorDigests,
  type MirrorSnapshot,
  peopleDigests,
  sshFingerprint,
  wipePeople,
  wipeTasks,
  writePrivateFileAtomic,
} from "@jarvis/platform";
import {
  MAX_PEOPLE_PAYLOAD_CHARS,
  PEOPLE_CHUNK_CHARS,
  type PeopleDesktopView,
  type PeoplePhoneState,
  type PeopleRefusal,
  type PeopleTransfer,
} from "@jarvis/wire";
import type { RendezvousStatus } from "./core/collab-peer.js";
import { relayIsLocal } from "./core/collab-relays.js";
import type { CollabService } from "./core/collab-service.js";
import type { Handler, Origin } from "./dispatch.js";
import { createRelayProbe, type ProbeAnswer, type RelayProbe } from "./phone-people-probe.js";

export type PeopleChannel =
  | "people:view"
  | "people:setEnabled"
  | "people:reclaim"
  | "people:replaceIdentity"
  | "people:export"
  | "people:apply"
  | "people:read"
  | "people:write"
  | "people:state"
  | "people:merge"
  | "people:commit"
  | "people:handback"
  | "people:take"
  | "people:wipe";

type Held = {
  /** The app's id for the laptop this came from. */
  source: string;
  login: string;
  fp: string;
  relayUrl: string;
  relayLocal: boolean;
  base: MirrorDigests;
  syncedAt: number | null;
  /** The switch went off and it was handed back: off the relay until it is wiped, or switched on
   *  again. The laptop may have refused it, so it is still all here. */
  handedBack?: boolean;
};

type Saved = {
  /** Laptop. */
  enabled?: boolean;
  phone?: { id: string; name: string };
  /** Phone. */
  held?: Held;
};

export type PeopleTiming = {
  /** Between probes while the laptop answers. */
  probeMs: number;
  /** Between the probes that confirm it is gone. */
  confirmMs: number;
  /** The same, when this phone held the mailbox and only lost its network. */
  droppedMs: number;
  confirmations: number;
  beatMs: number;
  /** A gap between beats this long means the computer slept. */
  sleptMs: number;
  /** Between probes once the app is in the background and the laptop long unseen. */
  idleProbeMs: number;
  /** How long the returning laptop is held back for the app to carry things over. */
  returnMs: number;
  /** Between the returning laptop's questions, and how long it keeps asking at most. */
  busyMs: number;
  busyMaxMs: number;
};

const TIMING: PeopleTiming = {
  probeMs: 15_000,
  confirmMs: 5_000,
  droppedMs: 1_000,
  confirmations: 3,
  beatMs: 10_000,
  sleptMs: 45_000,
  idleProbeMs: 60_000,
  returnMs: 20_000,
  busyMs: 3_000,
  busyMaxMs: 4 * 3_600_000,
};
/** The app says it is on screen at least this often (people:state). */
const FOREGROUND_MS = 45_000;
/** For this long after the laptop answered, it is asked for as often as when the app is open. */
const SEEN_MS = 2 * 60_000;
const DRAIN_MS = 2_000;
const HANDOVER = "jarvis-handover";
/** A question older than this is not answered. */
const ASK_FRESH_MS = 2 * 60_000;
/** How long after waking a taken mailbox is taken back without asking. */
const WOKE_MS = 60_000;
const TRANSFER_MS = 5 * 60_000;
const TRANSFERS_MAX = 8;

class Refused extends Error {
  constructor(readonly reason: PeopleRefusal) {
    super(reason);
  }
}

export type PhonePeopleDeps = {
  isPhone: boolean;
  /** `~/.config/jarvis/collab`: the key, the profile and this service's own state. */
  dir: string;
  dbPath: string;
  todosDbPath: string;
  /** Where files and pictures from contacts land; on the phone a wipe removes it. */
  receivedDir?: string;
  collab: () => Pick<
    CollabService,
    | "status"
    | "networkStatus"
    | "setNetwork"
    | "pause"
    | "resume"
    | "reload"
    | "replaceIdentity"
    | "deviceKey"
    | "selfLogin"
    | "releaseChat"
  >;
  /** Messages and operations waiting for an acknowledgement. */
  waiting(): number;
  devices(): readonly { id: string; name: string; client?: "web" }[];
  /** A call is ringing or running on this core. */
  inCall?(): boolean;
  /** Rows changed underneath the services: tell the windows and paired apps. */
  changed(): void;
  /** This phone removed its copy of People: the alerts grants go with it. */
  wiped?(): void | Promise<void>;
  now(): number;
  log(line: string): void;
  probe?: RelayProbe;
  timing?: Partial<PeopleTiming>;
};

export type PhonePeople = ReturnType<typeof createPhonePeople>;

export function createPhonePeople(deps: PhonePeopleDeps) {
  const timing = { ...TIMING, ...deps.timing };
  const statePath = join(deps.dir, "phone-people.json");
  const tokenPath = join(deps.dir, "github-token.json");
  const keyPath = join(deps.dir, "device-key.pem");
  const probe = deps.probe ?? createRelayProbe();

  let saved: Saved = {};
  try {
    saved = JSON.parse(readFileSync(statePath, "utf8")) as Saved;
  } catch {
    // Never switched on.
  }
  const save = async (): Promise<void> => {
    await mkdir(deps.dir, { recursive: true, mode: 0o700 });
    await writePrivateFileAtomic(statePath, JSON.stringify(saved));
  };

  // ---- who is on the relay ----------------------------------------------

  let closed = false;
  /** Phone: whether People runs here. */
  let active = false;
  /** Laptop: the phone took the mailbox. */
  let yielded = false;
  let laptop: Exclude<ProbeAnswer, "silent"> = "unknown";
  let misses = 0;
  /** Phone: it stopped because its own connection went, not because the laptop took over. */
  let dropped = false;
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Phone: when the app last looked, and when the laptop last answered. */
  let appAt = Number.NEGATIVE_INFINITY;
  let seenAt = Number.NEGATIVE_INFINITY;
  /** Phone: the returning laptop's first question, while the mailbox is still ours. */
  let askedAt: number | undefined;
  let draining: ReturnType<typeof setInterval> | undefined;
  /** Laptop: asking before connecting; a new number cancels the one asking. */
  let waiting = false;
  let asking = 0;
  let lastBeat = deps.now();
  let wokeAt: number | undefined;

  const run = (work: Promise<unknown> | undefined): void => {
    void work?.catch((e: unknown) =>
      deps.log(`people on phone: ${e instanceof Error ? e.message : "failed"}`),
    );
  };

  const held = (): "passive" | "replaced" | undefined => {
    if (deps.isPhone) return saved.held && !active ? "passive" : undefined;
    if (waiting) return "passive";
    return yielded && saved.enabled ? "replaced" : undefined;
  };

  const probeDelay = (): number => {
    const t = deps.now();
    return t - appAt < FOREGROUND_MS || t - seenAt < SEEN_MS ? timing.probeMs : timing.idleProbeMs;
  };
  let probeDue = 0;

  function stopProbing(): void {
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = undefined;
    misses = 0;
  }

  function probeIn(ms: number): void {
    if (probeTimer) clearTimeout(probeTimer);
    probeDue = deps.now() + ms;
    probeTimer = setTimeout(() => run(ask()), ms);
    probeTimer.unref?.();
  }

  async function ask(): Promise<void> {
    const mine = saved.held;
    if (closed || !mine || mine.handedBack || active) return;
    let answer: ProbeAnswer = "unknown";
    try {
      const key = await deps.collab().deviceKey();
      const nonce = randomBytes(12).toString("base64url");
      answer = await probe.ask(
        mine.relayUrl,
        key.mbox,
        signed("here", nonce, deps.now()),
        (raw) => {
          const said = verified(raw);
          return said?.kind === "laptop" && said.nonce === nonce;
        },
      );
    } finally {
      // Whatever happened meanwhile, the next question must be planned: a sync puts a new
      // `held` in place, and this is the only thing that ever finds the laptop gone.
      settle(mine, answer);
    }
  }

  function settle(asked: Held, answer: ProbeAnswer): void {
    const mine = saved.held;
    if (closed || !mine || mine.handedBack || active) return;
    const same = mine.source === asked.source && mine.relayUrl === asked.relayUrl;
    // "silent" is most often this phone's own last socket, which the relay has not noticed is
    // dead. A laptop too busy to answer in time looks the same, so it takes twice as many, but only
    // two in all when this phone has just lost the network while it held the mailbox.
    const miss = answer === "silent" ? (dropped ? timing.confirmations / 2 : 0.5) : 1;
    laptop = !same ? "unknown" : answer === "silent" ? "offline" : answer;
    if (laptop === "online") {
      seenAt = deps.now();
      dropped = false;
    }
    misses = laptop === "offline" ? misses + miss : 0;
    if (misses >= timing.confirmations) run(activate());
    // The network is most often back within seconds. After that, asking this often costs battery.
    else if (dropped && deps.now() - seenAt < SEEN_MS) {
      probeIn(misses > 0 ? timing.droppedMs : timing.droppedMs * 3);
    } else if (dropped) probeIn(misses > 0 ? timing.droppedMs : timing.probeMs);
    else probeIn(misses > 0 ? timing.confirmMs : probeDelay());
  }

  async function activate(): Promise<void> {
    stopProbing();
    probe.close();
    askedAt = undefined;
    active = true;
    dropped = false;
    await deps.collab().resume();
    deps.changed();
  }

  function stopDraining(): void {
    if (draining) clearInterval(draining);
    draining = undefined;
  }

  function goPassive(): void {
    stopDraining();
    askedAt = undefined;
    seenAt = deps.now();
    active = false;
    misses = 0;
    deps.collab().pause();
    if (saved.held?.handedBack) stopProbing();
    else probeIn(dropped ? timing.droppedMs : timing.probeMs);
    deps.changed();
  }

  function reclaim(): void {
    asking += 1;
    waiting = false;
    yielded = false;
    deps.collab().pause();
    run(deps.collab().resume());
  }

  // ---- the hand-over ----------------------------------------------------

  /** Both ends hold the same private key: only they can ask or answer. */
  const mac = (parts: string): string => {
    const secret = createHash("sha256").update(readFileSync(keyPath)).digest();
    return createHmac("sha256", secret).update(parts).digest("base64url");
  };
  const signed = (kind: string, nonce: string, at: number): string =>
    `${HANDOVER}:${kind}:${nonce}:${at}:${mac(`${kind}:${nonce}:${at}`)}`;
  function verified(raw: string): { kind: string; nonce: string; at: number } | undefined {
    const [tag, kind, nonce, at, given] = raw.split(":");
    if (tag !== HANDOVER || !kind || !nonce || !at || !given) return undefined;
    try {
      const want = Buffer.from(mac(`${kind}:${nonce}:${at}`));
      const got = Buffer.from(given);
      if (want.length !== got.length || !timingSafeEqual(want, got)) return undefined;
    } catch {
      return undefined;
    }
    return { kind, nonce, at: Number(at) };
  }

  /** The phone's answer to the returning laptop, and whether it is still carrying things over. */
  function busy(): boolean {
    const t = deps.now();
    if (askedAt === undefined || t - askedAt > 2 * timing.returnMs) askedAt = t;
    if (deps.inCall?.()) return true;
    return t - askedAt < timing.returnMs && (saved.held?.syncedAt ?? 0) < askedAt;
  }

  /** A message on our mailbox that is not for the peer links (collab-peer's `control`). */
  function control(raw: string, reply: (text: string) => void): boolean {
    if (!raw.startsWith(`${HANDOVER}:`)) return false;
    if (!deps.isPhone) {
      // No clock check: the two may disagree on the time, and saying "here" gives nothing away.
      const asked = verified(raw);
      if (asked?.kind === "here") reply(signed("laptop", asked.nonce, deps.now()));
      return true;
    }
    const question = saved.held && active ? verified(raw) : undefined;
    if (question?.kind === "ask" && Math.abs(deps.now() - question.at) < ASK_FRESH_MS) {
      reply(signed(busy() ? "busy" : "free", question.nonce, deps.now()));
    }
    return true;
  }

  /** The laptop connects only once nobody is in the middle of something on its mailbox. */
  async function handOver(): Promise<void> {
    asking += 1;
    const mine = asking;
    waiting = true;
    yielded = false;
    deps.collab().pause();
    const stop = deps.now() + timing.busyMaxMs;
    try {
      const url = deps.collab().networkStatus().url;
      const key = await deps.collab().deviceKey();
      while (url !== undefined && mine === asking && !closed && deps.now() < stop) {
        const nonce = randomBytes(12).toString("base64url");
        const raw = await probe.handover(url, key.mbox, signed("ask", nonce, deps.now()));
        const answer = raw === undefined ? undefined : verified(raw);
        if (answer?.kind !== "busy" || answer.nonce !== nonce) break;
        await new Promise((done) => setTimeout(done, timing.busyMs).unref?.());
      }
    } finally {
      probe.close();
      if (mine === asking && !closed) {
        waiting = false;
        await deps.collab().resume();
        deps.changed();
      }
    }
  }

  const justWoke = (): boolean => {
    const t = deps.now();
    if (t - lastBeat > timing.sleptMs) wokeAt = t;
    lastBeat = t;
    return wokeAt !== undefined && t - wokeAt < WOKE_MS;
  };

  /** The home relay socket's state (collab-service's `onRendezvous`). */
  function rendezvous(status: RendezvousStatus): void {
    if (deps.isPhone) {
      if (!saved.held || !active || (status !== "replaced" && status !== "offline")) return;
      if (deps.inCall?.()) {
        // The links already open carry the call to its end; the laptop has the mailbox.
        if (status === "replaced" && !draining) {
          draining = setInterval(() => {
            if (!deps.inCall?.()) goPassive();
          }, DRAIN_MS);
          draining.unref?.();
        }
        return;
      }
      active = false;
      dropped = status === "offline";
      // Not from inside the socket's own callback.
      queueMicrotask(goPassive);
      return;
    }
    if (status !== "replaced" || !saved.enabled || yielded) return;
    if (justWoke()) {
      // Once per wake: a later take-over is the user's own press.
      wokeAt = undefined;
      queueMicrotask(() => run(handOver()));
      return;
    }
    yielded = true;
    queueMicrotask(() => {
      if (!yielded) return;
      deps.collab().pause();
      deps.changed();
    });
  }

  let beat: ReturnType<typeof setInterval> | undefined;
  /** Call once the collab service exists. */
  async function start(): Promise<void> {
    if (deps.isPhone) {
      if (!saved.held) return;
      await deps.collab().setNetwork({ network: "custom", rendezvousUrl: saved.held.relayUrl });
      if (!saved.held.handedBack) probeIn(timing.confirmMs);
      return;
    }
    let slept = lastBeat;
    beat = setInterval(() => {
      const t = deps.now();
      const woke = t - slept > timing.sleptMs;
      slept = t;
      if (justWoke() && yielded) wokeAt = undefined;
      else if (!woke) return;
      if (saved.enabled && saved.phone) run(handOver());
    }, timing.beatMs);
    beat.unref?.();
    // Held back before the collab service connects (compose starts this first).
    if (saved.enabled && saved.phone) run(handOver());
  }

  // ---- payloads ---------------------------------------------------------

  const transfers = new Map<string, { chunks: string[]; total: number; at: number }>();

  function sweep(): void {
    for (const [id, t] of transfers) {
      if (deps.now() - t.at > TRANSFER_MS) transfers.delete(id);
    }
    while (transfers.size >= TRANSFERS_MAX) {
      transfers.delete(transfers.keys().next().value as string);
    }
  }

  function offer(payload: unknown): PeopleTransfer {
    sweep();
    const text = JSON.stringify(payload);
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += PEOPLE_CHUNK_CHARS) {
      chunks.push(text.slice(i, i + PEOPLE_CHUNK_CHARS));
    }
    const id = randomBytes(16).toString("base64url");
    transfers.set(id, { chunks, total: chunks.length, at: deps.now() });
    return { id, parts: chunks.length };
  }

  function write(id: unknown, index: unknown, total: unknown, chunk: unknown): object {
    const max = Math.ceil(MAX_PEOPLE_PAYLOAD_CHARS / PEOPLE_CHUNK_CHARS);
    if (
      typeof id !== "string" ||
      !/^[A-Za-z0-9_-]{16,32}$/.test(id) ||
      typeof chunk !== "string" ||
      chunk.length > PEOPLE_CHUNK_CHARS ||
      !Number.isInteger(total) ||
      (total as number) < 1 ||
      (total as number) > max ||
      !Number.isInteger(index) ||
      (index as number) < 0 ||
      (index as number) >= (total as number)
    ) {
      throw new Refused("bad-payload");
    }
    let t = transfers.get(id);
    if (!t) {
      sweep();
      t = { chunks: [], total: total as number, at: deps.now() };
      transfers.set(id, t);
    }
    t.chunks[index as number] = chunk;
    return {};
  }

  /** A written payload, read once. */
  function received(id: unknown): Record<string, unknown> {
    const t = typeof id === "string" ? transfers.get(id) : undefined;
    if (!t || t.chunks.filter((c) => c !== undefined).length !== t.total) {
      throw new Refused("bad-payload");
    }
    transfers.delete(id as string);
    try {
      const value = JSON.parse(t.chunks.join("")) as Record<string, unknown>;
      const snapshot = value["snapshot"] as MirrorSnapshot | undefined;
      if (snapshot?.v === 1 && snapshot.rows && Array.isArray(snapshot.tasks)) return value;
    } catch {
      // Refused below.
    }
    throw new Refused("bad-payload");
  }

  const self = (): string => {
    const login = deps.isPhone ? saved.held?.login : deps.collab().selfLogin();
    if (!login) throw new Refused("signed-out");
    return login.toLowerCase();
  };

  const snapshot = (): MirrorSnapshot => ({
    ...exportPeople(deps.dbPath, self()),
    tasks: exportTasks(deps.todosDbPath),
  });

  function apply(
    incoming: MirrorSnapshot,
    base: MirrorDigests,
    prefer: "incoming" | "local",
  ): void {
    const mine = exportPeople(deps.dbPath, self());
    if (incoming.schema > mine.schema) throw new Refused("version");
    const options = { incoming, base, prefer, self: self() };
    applyPeople(deps.dbPath, options);
    applyTasks(deps.todosDbPath, options);
  }

  /** What is newly owed to a contact goes out without waiting for the next pass. */
  function kick(incoming: MirrorSnapshot): void {
    const mboxes = new Set((incoming.rows["outbox"] ?? []).map((r) => String(r["toMbox"])));
    for (const mbox of mboxes) deps.collab().releaseChat(mbox);
    deps.changed();
  }

  // ---- the laptop -------------------------------------------------------

  function relayNow(): { url?: string; local: boolean } {
    const status = deps.collab().networkStatus();
    const url = status.url;
    return {
      ...(url === undefined ? {} : { url }),
      local: url !== undefined && (status.network === "tailscale" || relayIsLocal(url)),
    };
  }

  async function view(): Promise<PeopleDesktopView> {
    const relay = relayNow();
    return {
      enabled: saved.enabled === true,
      ...(saved.phone ? { phone: saved.phone.name } : {}),
      phones: apps().map((d) => ({ id: d.id, name: d.name })),
      relay: relay.url === undefined ? "none" : relay.local ? "local" : "public",
      signedIn: (await deps.collab().status()).state === "signed-in",
      replaced: held() === "replaced",
    };
  }

  const apps = () => deps.devices().filter((d) => d.client !== "web");

  async function setEnabled(on: boolean, deviceId: unknown): Promise<void> {
    if (on) {
      if ((await deps.collab().status()).state !== "signed-in") throw new Refused("signed-out");
      const phone = apps().find((d) => d.id === deviceId);
      if (!phone) throw new Error("people: choose a paired phone");
      saved = { enabled: true, phone: { id: phone.id, name: phone.name } };
    } else {
      // The phone's id stays: it may still hand back what it did before it wipes.
      saved = { ...saved, enabled: false };
      if (yielded) reclaim();
    }
    await save();
  }

  /** The one phone that may hold the identity: the one the switch names. */
  function pin(origin: Origin): void {
    if (origin.kind !== "remote" || saved.phone?.id !== origin.deviceId) {
      throw new Refused("other-phone");
    }
  }

  async function exportFromLaptop(origin: Origin): Promise<object> {
    if (!saved.enabled) throw new Refused("off");
    pin(origin);
    const relay = relayNow();
    if (relay.url === undefined) throw new Refused("no-relay");
    const status = await deps.collab().status();
    if (status.state !== "signed-in") throw new Refused("signed-out");
    const payload = {
      snapshot: snapshot(),
      identity: {
        pem: await readFile(keyPath, "utf8"),
        fp: status.fp,
        login: status.login,
        name: status.name,
        avatarUrl: status.avatarUrl,
      },
      relay: { url: relay.url, local: relay.local },
    };
    return offer(payload);
  }

  function applyOnLaptop(origin: Origin, id: unknown): object {
    // Accepted after the switch went off too: it is what the phone did before wiping.
    if (saved.phone === undefined) throw new Refused("off");
    pin(origin);
    const payload = received(id);
    const incoming = payload["snapshot"] as MirrorSnapshot;
    apply(incoming, (payload["seen"] ?? {}) as MirrorDigests, "local");
    kick(incoming);
    return {};
  }

  // ---- the phone --------------------------------------------------------

  /** The phone's own GitHub collaboration account is never written over. */
  async function ownIdentity(): Promise<boolean> {
    try {
      const token = JSON.parse(await readFile(tokenPath, "utf8")) as { token?: unknown };
      return token.token !== "";
    } catch {
      return false;
    }
  }

  async function wipeHeld(): Promise<void> {
    active = false;
    stopProbing();
    probe.close();
    deps.collab().pause();
    await rm(keyPath, { force: true });
    await rm(tokenPath, { force: true });
    wipePeople(deps.dbPath);
    wipeTasks(deps.todosDbPath);
    await rm(join(deps.dir, "..", "phone-avatars"), { recursive: true, force: true });
    if (deps.receivedDir) await rm(deps.receivedDir, { recursive: true, force: true });
    delete saved.held;
    transfers.clear();
    await save();
    await deps.collab().reload();
    await deps.wiped?.();
    deps.changed();
  }

  async function install(
    source: string,
    identity: Record<string, unknown>,
    relay: Record<string, unknown>,
  ): Promise<Held> {
    const { pem, fp, login, name, avatarUrl } = identity;
    const url = relay["url"];
    if (
      typeof pem !== "string" ||
      typeof fp !== "string" ||
      typeof login !== "string" ||
      typeof avatarUrl !== "string" ||
      typeof url !== "string"
    ) {
      throw new Refused("bad-payload");
    }
    if (saved.held && saved.held.source !== source) throw new Refused("other-laptop");
    // The laptop replaced its identity: nothing of the old one stays.
    if (saved.held && saved.held.fp !== fp) await wipeHeld();
    const local = relay["local"] === true;
    if (saved.held) {
      const moved = saved.held.relayUrl !== url;
      saved.held = { ...saved.held, relayUrl: url, relayLocal: local };
      if (moved) await deps.collab().setNetwork({ network: "custom", rendezvousUrl: url });
      return saved.held;
    }
    if (await ownIdentity()) throw new Refused("own-identity");
    try {
      if (createPrivateKey(pem).asymmetricKeyType !== "ed25519") throw new Error("type");
    } catch {
      throw new Refused("bad-payload");
    }
    // Whatever a signed-out account left here must not travel to the laptop.
    wipePeople(deps.dbPath);
    wipeTasks(deps.todosDbPath);
    // Held (and so passive) before there is a key to connect with.
    const mine: Held = {
      source,
      login,
      fp,
      relayUrl: url,
      relayLocal: local,
      base: {},
      syncedAt: null,
    };
    saved.held = mine;
    await save();
    await rm(keyPath, { force: true });
    await writePrivateFileAtomic(keyPath, pem);
    const key = await loadOrCreateDeviceKey(deps.dir);
    if (sshFingerprint(key.publicSsh) !== fp) {
      await wipeHeld();
      throw new Refused("bad-payload");
    }
    // No token: key lookups on the phone are GitHub's public, unauthenticated ones.
    await writePrivateFileAtomic(
      tokenPath,
      JSON.stringify({
        token: "",
        login,
        ...(typeof name === "string" ? { name } : {}),
        avatarUrl,
        keyPublished: true,
      }),
    );
    await deps.collab().setNetwork({ network: "custom", rendezvousUrl: url });
    await deps.collab().reload();
    return mine;
  }

  /** The last hand-back, to tell whether anything was written here after it. */
  let handed: { id: string; digest: string } | undefined;
  const digestOf = (value: MirrorSnapshot): string =>
    createHash("sha256").update(JSON.stringify(value)).digest("base64url");

  let pendingBase: { id: string; base: MirrorDigests } | undefined;

  async function merge(source: unknown, id: unknown): Promise<object> {
    if (typeof source !== "string" || source === "") throw new Refused("bad-payload");
    const payload = received(id);
    const incoming = payload["snapshot"] as MirrorSnapshot;
    const first = saved.held === undefined;
    const mine = await install(
      source,
      (payload["identity"] ?? {}) as Record<string, unknown>,
      (payload["relay"] ?? {}) as Record<string, unknown>,
    );
    apply(incoming, mine.base, "incoming");
    // Switched on again.
    const { handedBack, ...kept } = saved.held ?? mine;
    saved.held = kept;
    const merged = snapshot();
    const out = offer({ snapshot: merged, seen: peopleDigests(incoming) });
    pendingBase = { id: out.id, base: peopleDigests(merged) };
    await save();
    if (first || handedBack) probeIn(timing.confirmMs);
    kick(merged);
    return out;
  }

  /** The laptop took the merged payload: that is now what the two agree on. */
  async function commit(id: unknown): Promise<object> {
    const pending = pendingBase;
    if (!saved.held || !pending || pending.id !== id) throw new Refused("bad-payload");
    saved.held = { ...saved.held, base: pending.base, syncedAt: deps.now() };
    pendingBase = undefined;
    await save();
    return {};
  }

  /** The switch went off: what happened here goes back before it is wiped. From now on this phone
   *  sends nothing: the laptop has the same messages waiting. */
  async function handback(source: unknown): Promise<object> {
    if (!saved.held || saved.held.source !== source) throw new Refused("off");
    if (!saved.held.handedBack) {
      saved.held = { ...saved.held, handedBack: true };
      dropped = false;
      goPassive();
      probe.close();
      await save();
    }
    const mine = snapshot();
    const out = offer({ snapshot: mine, seen: saved.held.base });
    handed = { id: out.id, digest: digestOf(mine) };
    return out;
  }

  async function state(): Promise<PeoplePhoneState> {
    const mine = saved.held;
    return {
      held: mine !== undefined,
      active: mine !== undefined && active,
      laptop: active ? "offline" : laptop,
      ...(mine ? { login: mine.login, source: mine.source } : {}),
      waiting: mine ? deps.waiting() : 0,
      relayLocal: mine?.relayLocal === true,
      syncedAt: mine?.syncedAt ?? null,
      returning: active && askedAt !== undefined && (mine?.syncedAt ?? 0) < askedAt,
      ...(mine?.handedBack ? { handedBack: true } : {}),
    };
  }

  // ---- channels ----------------------------------------------------------

  const answer = async (work: () => object | Promise<object>): Promise<object> => {
    try {
      return { ok: true, ...(await work()) };
    } catch (error) {
      return { ok: false, reason: error instanceof Refused ? error.reason : "failed" };
    }
  };

  /** A signed-in paired app, never a browser or this computer's window. */
  const app = (origin: Origin): void => {
    const device =
      origin.kind === "remote"
        ? deps.devices().find((entry) => entry.id === origin.deviceId)
        : undefined;
    if (device === undefined || device.client === "web") throw new Error("people: not allowed");
  };

  type Work = (args: readonly unknown[], origin: Origin) => object | Promise<object>;
  const appOnly =
    (side: "laptop" | "phone" | "both", work: Work): Handler =>
    (args, origin) => {
      app(origin);
      if (side !== "both" && (side === "phone") !== deps.isPhone) {
        throw new Error("people: not allowed");
      }
      return answer(() => work(args, origin));
    };

  /** This computer's own window, on the laptop's core. */
  const desktopOnly =
    (work: (args: readonly unknown[]) => Promise<unknown>): Handler =>
    async (args, origin) => {
      if (deps.isPhone || origin.kind !== "desktop")
        throw new Error("people: only on this computer");
      await work(args);
      return view();
    };

  const handlers: Record<PeopleChannel, Handler> = {
    "people:view": desktopOnly(async () => undefined),
    "people:setEnabled": desktopOnly(([on, phone]) => setEnabled(on === true, phone)),
    "people:reclaim": desktopOnly(async () => reclaim()),
    "people:replaceIdentity": desktopOnly(async () => {
      // The lost phone holds the old key: it gets nothing more, and nothing is left queued
      // under a signature contacts will no longer accept.
      saved = {};
      yielded = false;
      if (waiting) reclaim();
      await save();
      await deps.collab().replaceIdentity();
      const db = exportPeople(deps.dbPath, self());
      applyPeople(deps.dbPath, {
        incoming: { ...db, tasks: [], rows: { ...db.rows, outbox: [], issued_invites: [] } },
        base: peopleDigests({ ...db, tasks: [] }),
        prefer: "incoming",
        self: self(),
      });
      deps.changed();
    }),
    "people:export": appOnly("laptop", (_args, origin) => exportFromLaptop(origin)),
    "people:apply": appOnly("laptop", ([id], origin) => applyOnLaptop(origin, id)),
    "people:read": appOnly("both", ([id, index]) => {
      const chunk = typeof id === "string" ? transfers.get(id)?.chunks[index as number] : undefined;
      if (typeof chunk !== "string") throw new Refused("bad-payload");
      return { chunk };
    }),
    "people:write": appOnly("both", ([id, index, total, chunk]) => write(id, index, total, chunk)),
    // The app asks while it is on screen: the laptop is then looked for more often.
    "people:state": appOnly("phone", () => {
      appAt = deps.now();
      if (saved.held && !active && probeTimer && probeDue - appAt > timing.probeMs) {
        probeIn(timing.confirmMs);
      }
      return state();
    }),
    "people:merge": appOnly("phone", ([source, id]) => merge(source, id)),
    "people:commit": appOnly("phone", ([id]) => commit(id)),
    "people:handback": appOnly("phone", ([source]) => handback(source)),
    "people:take": appOnly("phone", async () => {
      if (!saved.held || saved.held.handedBack) throw new Refused("off");
      if (!active) await activate();
      return state();
    }),
    // Without a hand-back's id (an unpaired laptop, an older app) it all goes.
    "people:wipe": appOnly("phone", async ([source, id]) => {
      if (!saved.held || saved.held.source !== source) return {};
      if (id !== undefined && (handed?.id !== id || handed.digest !== digestOf(snapshot()))) {
        throw new Refused("changed");
      }
      await wipeHeld();
      return {};
    }),
  };

  return {
    handlers,
    held,
    rendezvous,
    control,
    start,
    /** A revoked phone is forgotten, and the switch goes off. */
    deviceRevoked(deviceId: string): void {
      if (deps.isPhone || saved.phone?.id !== deviceId) return;
      saved = {};
      if (yielded || waiting) reclaim();
      run(save());
    },
    close(): void {
      closed = true;
      stopProbing();
      stopDraining();
      if (beat) clearInterval(beat);
      probe.close();
    },
  };
}
