// The phone's Collaboration store (C0b Task 7): the phone acts through its
// paired laptop over the bridge — status, contacts, requests, presence, and
// previewing/accepting an invite. Sign-in, sign-out, createInvite, setRole,
// remove and block stay desktop-only (packages/desktop/src/remote-policy.ts).
//
// The phone imports no desktop/platform/remote code: the shapes below mirror
// packages/desktop/src/core/collab-service.ts and collab-peer.ts
// structurally and are parsed defensively field by field. Names and logins
// come from other people's invites and cards (attacker-controlled display
// text), so they are cleaned here, once, at the parse boundary — the same
// regexes as packages/desktop/renderer/collab-settings.ts.

import type { Contact } from "@jarvis/core";
import type { MessageKey } from "./i18n";
import type { RpcClient, RpcResult } from "./rpc-client";

export type RendezvousStatus = "ready" | "connecting" | "offline" | "unconfigured" | "replaced";

export type CollabStatus =
  | { state: "unconfigured"; error?: string }
  | { state: "signed-out"; error?: string }
  // The laptop sends no code or URL to a phone; sign-in happens on the laptop.
  | { state: "signing-in" }
  | {
      state: "signed-in";
      login: string;
      fp: string;
      keyPublished: boolean;
      rendezvous: RendezvousStatus;
    };

export type IncomingRequest = {
  login: string;
  displayLogin: string;
  name?: string;
  fp: string;
  receivedAt: number;
};

export type Presence = Record<string, "online" | "offline">;

// Every user-facing string lives in i18n.ts (collab.* keys, en and ar); the
// store carries keys, never text. The English copy there is identical to
// packages/desktop/renderer/collab-settings.ts (FAILURE_COPY and the
// rendezvous labels) — keep the two in step.
export type PreviewState =
  | { kind: "idle" }
  | { kind: "ok"; uri: string; login: string; name?: string }
  /** `who` is "@login" when the invite claims one, else undefined ("that person"). */
  | { kind: "failed"; key: MessageKey; who?: string };

export type CollabState = {
  phase: "idle" | "loading" | "ready";
  status?: CollabStatus;
  contacts: Contact[];
  requests: IncomingRequest[];
  presence: Presence;
  /** Logins whose Approve/Decline is in flight. */
  busy: string[];
  /** Inline error for the Requests list. */
  requestError?: MessageKey;
  /** Inline error for everything else (reads, Check, Add). */
  error?: MessageKey;
  preview: PreviewState;
  /** An accept (Add) is in flight. */
  adding: boolean;
  /** A preview check is in flight. */
  checking: boolean;
};

export type CollabStore = {
  get(): CollabState;
  subscribe(fn: (state: CollabState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  approve(login: string): Promise<void>;
  decline(login: string): Promise<void>;
  /** "Check": previews a pasted invite link. */
  check(uri: string): Promise<void>;
  /** "Add": accepts the link last checked OK. */
  add(): Promise<void>;
  /** The paste box was edited: a checked link must not stay addable. */
  clearPreview(): void;
};

export const PRESENCE_REFRESH_MS = 60_000;

const MAX_NAME_LENGTH = 64;
const MAX_ERROR_LENGTH = 300;
const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const FOLD_PATTERN = /[\x00-\x1F\x7F-\x9F\s]+/g;

/** Display-safe text: bidi/invisible marks dropped, control runs folded to a
 *  single space, trimmed and capped. */
export function clean(raw: string, max = MAX_NAME_LENGTH): string {
  const folded = raw.replace(DROP_PATTERN, "").replace(FOLD_PATTERN, " ").trim();
  return [...folded].slice(0, max).join("").trim();
}

// Copied from @jarvis/wire (GITHUB_LOGIN_PATTERN), as the desktop panel does.
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export const RENDEZVOUS_KEY: Record<RendezvousStatus, MessageKey> = {
  ready: "collab.rv.ready",
  connecting: "collab.rv.connecting",
  offline: "collab.rv.offline",
  unconfigured: "collab.rv.unconfigured",
  replaced: "collab.rv.replaced",
};

const FAILURE_KEY: Record<string, MessageKey> = {
  malformed: "collab.fail.malformed",
  expired: "collab.fail.expired",
  "too-long": "collab.fail.too-long",
  self: "collab.fail.self",
  "already-contact": "collab.fail.already-contact",
  blocked: "collab.fail.blocked",
  "unknown-key": "collab.fail.unknown-key",
  "bad-signature": "collab.fail.bad-signature",
  "github-unreachable": "collab.fail.github-unreachable",
};

/** A failed preview carries no login, so the one the invite itself claims is
 *  read (best effort, display only) for the "@login" in the copy. */
function claimedLogin(uri: string): string | undefined {
  try {
    const body = uri.slice(uri.indexOf("#") + 1).split(".")[0] ?? "";
    const b64 = body.replace(/-/g, "+").replace(/_/g, "/");
    const parsed: unknown = JSON.parse(atob(b64));
    if (typeof parsed === "object" && parsed !== null && "login" in parsed) {
      const login = (parsed as { login: unknown }).login;
      if (typeof login === "string" && GITHUB_LOGIN_PATTERN.test(login)) return `@${login}`;
    }
  } catch {
    // Unreadable: fall through to the generic wording.
  }
  return undefined;
}

function failed(reason: unknown, who: string | undefined): PreviewState {
  const key = typeof reason === "string" ? FAILURE_KEY[reason] : undefined;
  return {
    kind: "failed",
    key: key ?? "collab.fail.generic",
    ...(who === undefined ? {} : { who }),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

const RENDEZVOUS = new Set<string>(["ready", "connecting", "offline", "unconfigured", "replaced"]);
const CONTACT_STATES = new Set<string>([
  "pending-outgoing",
  "pending-incoming",
  "active",
  "blocked",
]);

export function parseStatus(v: unknown): CollabStatus | undefined {
  if (!isRecord(v) || typeof v.state !== "string") return undefined;
  const error = typeof v.error === "string" ? clean(v.error, MAX_ERROR_LENGTH) : undefined;
  switch (v.state) {
    case "unconfigured":
    case "signed-out":
      return error === undefined ? { state: v.state } : { state: v.state, error };
    case "signing-in":
      return { state: "signing-in" };
    case "signed-in":
      if (
        typeof v.login !== "string" ||
        typeof v.fp !== "string" ||
        typeof v.keyPublished !== "boolean" ||
        typeof v.rendezvous !== "string" ||
        !RENDEZVOUS.has(v.rendezvous)
      )
        return undefined;
      return {
        state: "signed-in",
        login: clean(v.login),
        fp: clean(v.fp, 80),
        keyPublished: v.keyPublished,
        rendezvous: v.rendezvous as RendezvousStatus,
      };
    default:
      return undefined;
  }
}

// Contact roles are not parsed on the phone: it shows no role UI, and roles
// are only ever changed on the laptop (collab:setRole is desktop-only).
export function parseContacts(v: unknown): Contact[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Contact[] = [];
  for (const c of v) {
    if (
      !isRecord(c) ||
      typeof c.login !== "string" ||
      typeof c.displayLogin !== "string" ||
      typeof c.state !== "string" ||
      !CONTACT_STATES.has(c.state)
    )
      return undefined;
    const name = typeof c.name === "string" ? clean(c.name) : undefined;
    out.push({
      login: c.login,
      displayLogin: clean(c.displayLogin),
      ...(name === undefined || name === "" ? {} : { name }),
      fp: typeof c.fp === "string" ? c.fp : "",
      mbox: typeof c.mbox === "string" ? c.mbox : "",
      state: c.state as Contact["state"],
      roles: {},
      addedAt: typeof c.addedAt === "number" ? c.addedAt : 0,
    });
  }
  return out;
}

export function parseRequests(v: unknown): IncomingRequest[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: IncomingRequest[] = [];
  for (const r of v) {
    if (!isRecord(r) || typeof r.login !== "string" || typeof r.displayLogin !== "string")
      return undefined;
    const name = typeof r.name === "string" ? clean(r.name) : undefined;
    out.push({
      login: r.login,
      displayLogin: clean(r.displayLogin),
      ...(name === undefined || name === "" ? {} : { name }),
      fp: typeof r.fp === "string" ? r.fp : "",
      receivedAt: typeof r.receivedAt === "number" ? r.receivedAt : 0,
    });
  }
  return out;
}

export function parsePresence(v: unknown): Presence | undefined {
  if (!isRecord(v) || Array.isArray(v)) return undefined;
  const out: Presence = Object.create(null) as Presence;
  for (const [login, value] of Object.entries(v)) {
    if (value === "online" || value === "offline") out[login] = value;
  }
  return out;
}

/** The slice of react-native's AppState the store needs (injected for tests). */
export type AppStateLike = {
  addEventListener(type: "change", handler: (next: string) => void): { remove(): void };
};

export function createCollabStore(deps: {
  client: RpcClient;
  appState?: AppStateLike;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}): CollabStore {
  const startTimer = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const stopTimer =
    deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  const listeners = new Set<(state: CollabState) => void>();
  let state: CollabState = {
    phase: "idle",
    contacts: [],
    requests: [],
    presence: {},
    busy: [],
    preview: { kind: "idle" },
    adding: false,
    checking: false,
  };
  let visible = false;
  let generation = 0;
  let timer: unknown;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;
  let attached = false;

  /** Subscriptions, the presence timer and the first load: live only while
   *  the screen is open AND the app is in the foreground. */
  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("collab:update", (payload) => applyUpdate(payload));
    deps.client.subscribe("collab:update");
    unsubscribeState = deps.client.onState((s) => {
      if (s === "open") loadAll();
    });
    timer = startTimer(refreshPresence, PRESENCE_REFRESH_MS);
    loadAll();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    deps.client.unsubscribe("collab:update");
    unsubscribePush?.();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
    stopTimer(timer);
    timer = undefined;
  }

  function setState(patch: Partial<CollabState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  function applyUpdate(payload: unknown): void {
    if (!attached || !isRecord(payload)) return;
    if ("contacts" in payload) {
      const contacts = parseContacts(payload.contacts);
      if (contacts) setState({ contacts });
    } else if ("requests" in payload) {
      const requests = parseRequests(payload.requests);
      if (requests) setState({ requests });
    } else if ("presence" in payload) {
      const presence = parsePresence(payload.presence);
      if (presence) setState({ presence });
    } else {
      const status = parseStatus(payload);
      if (status) setState({ status });
    }
  }

  async function read(
    channel: string,
    apply: (value: unknown) => boolean,
    failure: MessageKey,
    gen: number,
  ): Promise<void> {
    const result = await deps.client.call(channel, [], { whenNotOpen: "reject" });
    if (!attached || gen !== generation) return;
    if (!result.ok || !apply(result.value)) setState({ error: failure });
  }

  function loadAll(): void {
    const gen = generation;
    setState({ error: undefined });
    void Promise.all([
      read(
        "collab:status",
        (v) => {
          const s = parseStatus(v);
          if (s) setState({ status: s });
          return s !== undefined;
        },
        "collab.err.status",
        gen,
      ),
      read(
        "collab:contacts",
        (v) => {
          const c = parseContacts(v);
          if (c) setState({ contacts: c });
          return c !== undefined;
        },
        "collab.err.contacts",
        gen,
      ),
      read(
        "collab:requests",
        (v) => {
          const r = parseRequests(v);
          if (r) setState({ requests: r });
          return r !== undefined;
        },
        "collab.err.requests",
        gen,
      ),
    ]).then(() => {
      if (attached && gen === generation) setState({ phase: "ready" });
    });
    refreshPresence();
  }

  // The presence call is also what triggers the laptop's on-demand dials.
  function refreshPresence(): void {
    const gen = generation;
    void deps.client.call("collab:presence", [], { whenNotOpen: "reject" }).then((result) => {
      if (!attached || gen !== generation || !result.ok) return;
      const presence = parsePresence(result.value);
      if (presence) setState({ presence });
    });
  }

  async function decide(channel: string, login: string): Promise<void> {
    if (state.busy.includes(login)) return;
    setState({ busy: [...state.busy, login], requestError: undefined });
    const result: RpcResult = await deps.client.call(channel, [{ login }], {
      whenNotOpen: "reject",
    });
    setState({
      busy: state.busy.filter((b) => b !== login),
      ...(result.ok ? {} : { requestError: "collab.err.request" }),
    });
    // The laptop's collab:update push may be missing or late (the phone could be
    // reconnecting), so read both lists again: the card disappears and the new
    // contact appears without waiting for it.
    if (result.ok && attached) {
      const gen = generation;
      void Promise.all([
        read(
          "collab:requests",
          (v) => applyList(parseRequests(v), (requests) => ({ requests })),
          "collab.err.requests",
          gen,
        ),
        read(
          "collab:contacts",
          (v) => applyList(parseContacts(v), (contacts) => ({ contacts })),
          "collab.err.contacts",
          gen,
        ),
      ]);
    }
  }
  function applyList<T>(value: T | undefined, patch: (v: T) => Partial<CollabState>): boolean {
    if (value !== undefined) setState(patch(value));
    return value !== undefined;
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    open() {
      if (visible) return;
      visible = true;
      setState({ phase: "loading" });
      // Navigation focus is not enough: a backgrounded app (or a hidden web
      // tab) must stop polling presence, and resume when it returns.
      appStateSub = deps.appState?.addEventListener("change", (next) => {
        if (next === "active") attach();
        else detach();
      });
      attach();
    },
    close() {
      if (!visible) return;
      detach();
      visible = false;
      appStateSub?.remove();
      appStateSub = undefined;
      setState({ phase: "idle", busy: [], adding: false, checking: false });
    },
    refresh() {
      if (attached) loadAll();
    },
    approve: (login) => decide("collab:approve", login),
    decline: (login) => decide("collab:decline", login),
    async check(raw) {
      const uri = raw.trim();
      setState({ checking: true, error: undefined, preview: { kind: "idle" } });
      const result = await deps.client.call("collab:previewInvite", [{ uri }], {
        whenNotOpen: "reject",
      });
      if (!result.ok || !isRecord(result.value) || typeof result.value.ok !== "boolean") {
        setState({ checking: false, error: "collab.err.check" });
        return;
      }
      const v = result.value;
      if (v.ok === true && typeof v.displayLogin === "string") {
        const name = typeof v.name === "string" ? clean(v.name) : undefined;
        setState({
          checking: false,
          preview: {
            kind: "ok",
            uri,
            login: clean(v.displayLogin),
            ...(name === undefined || name === "" ? {} : { name }),
          },
        });
      } else {
        setState({
          checking: false,
          preview: failed(v.reason, claimedLogin(uri)),
        });
      }
    },
    async add() {
      const p = state.preview;
      if (p.kind !== "ok" || state.adding) return;
      setState({ adding: true, error: undefined });
      const result = await deps.client.call("collab:acceptInvite", [{ uri: p.uri }], {
        whenNotOpen: "reject",
      });
      if (!result.ok || !isRecord(result.value) || typeof result.value.ok !== "boolean") {
        setState({ adding: false, error: "collab.err.add" });
        return;
      }
      const v = result.value;
      if (v.ok === true) {
        const parsed = parseContacts([v.contact])?.[0];
        if (!parsed) {
          setState({ adding: false, error: "collab.err.add" });
          return;
        }
        setState({
          adding: false,
          contacts: [...state.contacts.filter((c) => c.login !== parsed.login), parsed],
          preview: { kind: "idle" },
        });
      } else {
        setState({
          adding: false,
          preview: failed(v.reason, `@${p.login}`),
        });
      }
    },
    clearPreview() {
      if (state.preview.kind !== "idle") setState({ preview: { kind: "idle" } });
    },
  };
}
