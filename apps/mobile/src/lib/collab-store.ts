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
import type { RpcClient, RpcResult } from "./rpc-client";

export type RendezvousStatus = "ready" | "connecting" | "offline" | "unconfigured";

export type CollabStatus =
  | { state: "unconfigured"; error?: string }
  | { state: "signed-out"; error?: string }
  | { state: "signing-in"; userCode: string; verificationUri: string }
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

export type PreviewState =
  | { kind: "idle" }
  | { kind: "ok"; uri: string; login: string; name?: string }
  | { kind: "failed"; text: string };

export type CollabState = {
  phase: "idle" | "loading" | "ready";
  status?: CollabStatus;
  contacts: Contact[];
  requests: IncomingRequest[];
  presence: Presence;
  /** Logins whose Approve/Decline is in flight. */
  busy: string[];
  /** Inline error for the Requests list. */
  requestError?: string;
  /** Inline error for everything else (reads, Check, Add). */
  error?: string;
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

// Failure copy: copied from packages/desktop/renderer/collab-settings.ts
// (FAILURE_COPY). Keep the two in step.
const FAILURE_COPY: Record<string, (who: string) => string> = {
  malformed: () => "That isn't a complete Jarvis invite link.",
  expired: () => "This invite has expired; ask for a new one.",
  "too-long": () => "This invite's expiry is too far away; ask for a new one.",
  self: () => "That's your own invite.",
  "already-contact": () => "Already in your contacts.",
  blocked: () => "You blocked this person.",
  "unknown-key": (who) => `This invite's key isn't on ${who}'s GitHub account any more.`,
  "bad-signature": (who) => `This invite was not signed by ${who} — don't trust it.`,
  "github-unreachable": () => "Couldn't reach GitHub to check this invite; try again.",
};

// Copied from the same file (the "RENDEZVOUS_LABEL" table).
export const RENDEZVOUS_LABEL: Record<RendezvousStatus, string> = {
  ready: "Online",
  connecting: "Connecting…",
  offline: "Offline — can't reach the rendezvous",
  unconfigured: "No rendezvous configured",
};

/** A failed preview carries no login, so the one the invite itself claims is
 *  read (best effort, display only) for the "@login" in the copy. */
function claimedLogin(uri: string): string {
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
  return "that person";
}

export function failureText(reason: unknown, who: string): string {
  const text = typeof reason === "string" ? FAILURE_COPY[reason]?.(who) : undefined;
  return text ?? "That invite can't be used.";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

const RENDEZVOUS = new Set<string>(["ready", "connecting", "offline", "unconfigured"]);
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
      if (typeof v.userCode !== "string" || typeof v.verificationUri !== "string") return undefined;
      return {
        state: "signing-in",
        userCode: clean(v.userCode, 32),
        verificationUri: clean(v.verificationUri, 200),
      };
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

export function createCollabStore(deps: {
  client: RpcClient;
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

  function setState(patch: Partial<CollabState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  function applyUpdate(payload: unknown): void {
    if (!visible || !isRecord(payload)) return;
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
    failure: string,
    gen: number,
  ): Promise<void> {
    const result = await deps.client.call(channel, [], { whenNotOpen: "reject" });
    if (!visible || gen !== generation) return;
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
        "Couldn't read collaboration status.",
        gen,
      ),
      read(
        "collab:contacts",
        (v) => {
          const c = parseContacts(v);
          if (c) setState({ contacts: c });
          return c !== undefined;
        },
        "Couldn't read contacts.",
        gen,
      ),
      read(
        "collab:requests",
        (v) => {
          const r = parseRequests(v);
          if (r) setState({ requests: r });
          return r !== undefined;
        },
        "Couldn't read requests.",
        gen,
      ),
    ]).then(() => {
      if (visible && gen === generation) setState({ phase: "ready" });
    });
    refreshPresence();
  }

  // The presence call is also what triggers the laptop's on-demand dials.
  function refreshPresence(): void {
    const gen = generation;
    void deps.client.call("collab:presence", [], { whenNotOpen: "reject" }).then((result) => {
      if (!visible || gen !== generation || !result.ok) return;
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
      ...(result.ok ? {} : { requestError: "Couldn't update that request." }),
    });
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
      generation += 1;
      setState({ phase: "loading" });
      unsubscribePush = deps.client.onPush("collab:update", (payload) => applyUpdate(payload));
      deps.client.subscribe("collab:update");
      unsubscribeState = deps.client.onState((s) => {
        if (s === "open") loadAll();
      });
      timer = startTimer(refreshPresence, PRESENCE_REFRESH_MS);
      loadAll();
    },
    close() {
      if (!visible) return;
      visible = false;
      generation += 1;
      deps.client.unsubscribe("collab:update");
      unsubscribePush?.();
      unsubscribeState?.();
      unsubscribePush = undefined;
      unsubscribeState = undefined;
      stopTimer(timer);
      timer = undefined;
      setState({ phase: "idle", busy: [], adding: false, checking: false });
    },
    refresh() {
      if (visible) loadAll();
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
        setState({ checking: false, error: "Couldn't check that invite." });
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
          preview: { kind: "failed", text: failureText(v.reason, claimedLogin(uri)) },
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
        setState({ adding: false, error: "Couldn't add that contact." });
        return;
      }
      const v = result.value;
      if (v.ok === true) {
        const parsed = parseContacts([v.contact])?.[0];
        if (!parsed) {
          setState({ adding: false, error: "Couldn't add that contact." });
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
          preview: { kind: "failed", text: failureText(v.reason, `@${p.login}`) },
        });
      }
    },
    clearPreview() {
      if (state.preview.kind !== "idle") setState({ preview: { kind: "idle" } });
    },
  };
}
